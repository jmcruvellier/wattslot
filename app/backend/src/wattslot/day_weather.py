"""Temps de chaque heure, gardé jour par jour.

La prévision de Home Assistant ne porte que sur l'avenir et chaque calcul remplace la précédente :
dès qu'une heure passait, sa température disparaissait de l'écran. Deux sources sont gardées, et
jamais confondues :

- **relevé** (``observed``) : l'état que l'entité météo avait à l'heure juste, lu dans l'historique
  de Home Assistant (dix jours par défaut) ;
- **prévision** (``forecast``) : la dernière reçue pour cette heure avant qu'elle ne passe ; elle ne
  remplace jamais un relevé.

Une heure sans l'un ni l'autre reste vide : rien n'est reconstitué. Ce qui est gardé est
tel que reçu ; le mot du ciel dégagé, de jour ou de nuit, est accordé au soleil à la lecture
(``daylight.py``).
"""

import json
import logging
import sqlite3
from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel

from wattslot.daylight import Position, matched, night_at, night_hour
from wattslot.home_assistant import HomeAssistantClient
from wattslot.planning.weather import WeatherForecast, WeatherHour, day_condition, days_from_hours

logger = logging.getLogger(__name__)

NO_STATE = frozenset({"", "unknown", "unavailable"})
MIN_HOURS = 6  # en dessous, le temps d'une journée passée ne se résume pas

Source = Literal["observed", "forecast"]
State = tuple[datetime, str | None, float | None]  # instant, temps, température


class HourWeather(BaseModel):
    hour: int
    condition: str | None = None  # état de HA (« sunny », « rainy »…)
    temperature: float | None = None
    source: Source
    past: bool = False  # heure passée : une prévision y est une ancienne prévision
    night: bool | None = None  # soleil couché toute l'heure ; None sans position de la maison


class CurrentWeather(BaseModel):
    """Dernier relevé de l'entité météo : poussé par HA, sinon lu au dernier calcul."""

    condition: str | None = None
    temperature: float | None = None
    at: datetime
    night: bool | None = None
    wind_kmh: float | None = None  # vent moyen, si l'entité le donne
    # Pluie ou neige PRÉVUE en ce moment (mm d'eau par heure) : aucune mesure n'en existe.
    rate_mm_h: float | None = None


class DayWeather(BaseModel):
    condition: str | None = None
    temperature_min: float | None = None
    temperature_max: float | None = None
    temperature_unit: str = "°C"
    hours: list[HourWeather] = []
    midnight: HourWeather | None = None  # fin de la journée : 0 h du lendemain, si connue
    now: CurrentWeather | None = None  # aujourd'hui seulement


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) else None


def _load(database: sqlite3.Connection, day: date) -> tuple[str | None, dict[int, dict[str, Any]]]:
    row = database.execute(
        "SELECT unit, hours FROM day_weather WHERE day = ?", (day.isoformat(),)
    ).fetchone()
    return (row[0], {int(h): v for h, v in json.loads(row[1]).items()}) if row else (None, {})


def _latest(database: sqlite3.Connection, day: date) -> CurrentWeather | None:
    row = database.execute(
        "SELECT latest FROM day_weather WHERE day = ?", (day.isoformat(),)
    ).fetchone()
    return CurrentWeather.model_validate_json(row[0]) if row and row[0] else None


def _save(
    database: sqlite3.Connection, day: date, unit: str, hours: Mapping[int, dict[str, Any]]
) -> None:
    with database:
        database.execute(
            "INSERT INTO day_weather (day, unit, hours) VALUES (?, ?, ?) ON CONFLICT(day) DO "
            "UPDATE SET unit = excluded.unit, hours = excluded.hours",
            (day.isoformat(), unit, json.dumps(dict(sorted(hours.items())))),
        )


def _entry(condition: str | None, temperature: float | None, source: Source) -> dict[str, Any]:
    return {"condition": condition, "temperature": temperature, "source": source}


def missing_since(database: sqlite3.Connection, now: datetime, zone: ZoneInfo) -> datetime | None:
    """Première heure passée d'hier ou d'aujourd'hui sans relevé."""
    today = now.astimezone(zone).date()
    for day in (today - timedelta(days=1), today):
        _, hours = _load(database, day)
        for hour in range(24):
            moment = datetime.combine(day, time(hour), zone)
            if moment > now:
                return None
            if hours.get(hour, {}).get("source") != "observed":
                return moment
    return None


async def read_states(
    client: HomeAssistantClient, entity_id: str, start: datetime, end: datetime
) -> list[State]:
    """États de l'entité météo gardés par HA, du plus ancien au plus récent."""
    try:
        found = await client.command(
            "history/history_during_period",
            start_time=start.astimezone(UTC).isoformat(),
            end_time=end.astimezone(UTC).isoformat(),
            entity_ids=[entity_id],
            include_start_time_state=True,
            significant_changes_only=False,
            minimal_response=False,
            no_attributes=False,
        )
    except Exception:  # noqa: BLE001 — historique indisponible : les prévisions gardées restent
        logger.info("Historique de l'entité météo %s indisponible", entity_id)
        return []
    states: list[State] = []
    rows = (found or {}).get(entity_id) if isinstance(found, Mapping) else None
    for row in rows or []:
        at = row.get("lu", row.get("lc"))
        if not isinstance(at, int | float):
            continue
        state = str(row.get("s") or "")
        known = state not in NO_STATE
        states.append(
            (
                datetime.fromtimestamp(at, UTC),
                state if known else None,
                _number((row.get("a") or {}).get("temperature")) if known else None,
            )
        )
    return sorted(states, key=lambda item: item[0])


def record(
    database: sqlite3.Connection,
    forecast: WeatherForecast | None,
    states: Sequence[State],
    unit: str,
    now: datetime,
    zone: ZoneInfo,
) -> None:
    """Garde les relevés des heures passées (hier et aujourd'hui) et la prévision des heures à
    venir (aujourd'hui et demain)."""
    today = now.astimezone(zone).date()
    for day in (today - timedelta(days=1), today, today + timedelta(days=1)):
        _, hours = _load(database, day)
        before = dict(hours)
        for hour in range(24):
            moment = datetime.combine(day, time(hour), zone)
            if moment <= now:
                held = [s for s in states if s[0] <= moment]
                if held and (held[-1][1] is not None or held[-1][2] is not None):
                    hours[hour] = _entry(held[-1][1], held[-1][2], "observed")
            elif forecast is not None and hours.get(hour, {}).get("source") != "observed":
                condition = forecast.condition_at(moment)
                temperature = forecast.temperature_at(moment)
                if condition is not None or temperature is not None:
                    hours[hour] = _entry(condition, temperature, "forecast")
        if hours != before:
            _save(database, day, unit, hours)
    # Le dernier état tient jusqu'à maintenant : HA n'en écrit un nouveau que s'il change.
    if states and (states[-1][1] is not None or states[-1][2] is not None):
        latest = CurrentWeather(condition=states[-1][1], temperature=states[-1][2], at=now)
        with database:
            database.execute(
                "INSERT INTO day_weather (day, unit, hours, latest) VALUES (?, ?, '{}', ?) "
                "ON CONFLICT(day) DO UPDATE SET latest = excluded.latest",
                (today.isoformat(), unit, latest.model_dump_json()),
            )


async def follow(
    database: sqlite3.Connection,
    client: HomeAssistantClient,
    entity_id: str | None,
    forecast: WeatherForecast | None,
    now: datetime,
    zone: ZoneInfo,
) -> None:
    """À chaque calcul : complète le temps gardé. Un échec ne gêne pas le calcul."""
    if not entity_id:
        return
    try:
        since = min(missing_since(database, now, zone) or now, now - timedelta(minutes=5))
        states = await read_states(client, entity_id, since, now)
        attributes = (client.snapshot.states.get(entity_id) or {}).get("attributes") or {}
        unit = str(attributes.get("temperature_unit") or "°C")
        record(database, forecast, states, unit, now, zone)
    except Exception:
        logger.exception("Temps du jour non gardé")


def weather_of(
    database: sqlite3.Connection,
    forecast: WeatherForecast | None,
    day: date,
    now: datetime,
    zone: ZoneInfo,
    position: Position | None = None,
    live: CurrentWeather | None = None,
) -> DayWeather | None:
    """Temps d'un jour, heure par heure : ce qui est gardé pour les heures passées, la dernière
    prévision pour les autres ; ``live`` : dernier état poussé par HA. ``None`` quand rien n'est
    connu de ce jour."""
    unit, kept = _load(database, day)

    def at(moment: datetime, entry: dict[str, Any] | None) -> HourWeather | None:
        past = moment <= now
        if not past and forecast is not None:
            condition = forecast.condition_at(moment)
            temperature = forecast.temperature_at(moment)
            if condition is not None or temperature is not None:
                entry = _entry(condition, temperature, "forecast")
        if entry is None:
            return None
        night = night_hour(moment, position)
        entry = {**entry, "condition": matched(entry["condition"], night)}
        return HourWeather(hour=moment.hour, past=past, night=night, **entry)

    found = [at(datetime.combine(day, time(hour), zone), kept.get(hour)) for hour in range(24)]
    hours = [item for item in found if item is not None]
    following = day + timedelta(days=1)
    midnight = at(datetime.combine(following, time(), zone), _load(database, following)[1].get(0))
    today = now.astimezone(zone).date()
    # Poussé par HA depuis (``live``) ; sinon le relevé du dernier calcul.
    present = (live or _latest(database, day)) if day == today else None
    if present is not None:
        night = night_at(present.at, position)
        present = present.model_copy(
            update={
                "condition": matched(present.condition, night),
                "night": night,
                "rate_mm_h": forecast.rate_at(now) if forecast is not None else None,
            }
        )
    daily = forecast.day(day) if forecast is not None and day >= today else None
    if daily is None and len(hours) >= MIN_HOURS:
        points = [
            WeatherHour(
                at=datetime.combine(day, time(h.hour), zone),
                condition=h.condition,
                temperature=h.temperature,
            )
            for h in hours
        ]
        daily = next(iter(days_from_hours(points, position)), None)
    if not hours and daily is None and present is None:
        return None
    return DayWeather(
        condition=day_condition(daily, forecast, position) if daily else None,
        temperature_min=daily.temperature_min if daily else None,
        temperature_max=daily.temperature_max if daily else None,
        temperature_unit=forecast.temperature_unit if forecast is not None else unit or "°C",
        hours=hours,
        midnight=midnight,
        now=present,
    )
