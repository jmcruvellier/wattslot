"""Intensité carbone du réseau, gardée heure par heure pour les bilans.

L'entité choisie dans l'objectif (``co2_entity``) ne donne que sa valeur du moment et, au mieux, une
prévision : sans trace, le CO₂ des achats d'un jour passé ne pourrait pas être calculé. Trois
sources, jamais confondues :

- **relevé** (``observed``) : moyenne des valeurs que l'entité avait pendant l'heure, lues dans
  l'historique de Home Assistant (dix jours par défaut) ;
- **prévision** (``forecast``) : la dernière que l'entité ait donnée pour cette heure ; elle ne
  remplace jamais un relevé ;
- **valeur prolongée** (``assumed``) : sans prévision, le calcul du plan prolonge la valeur du
  moment sur les heures à venir. Elle chiffre le reste de la journée comme lui, et est oubliée une
  fois l'heure passée.

Une heure sans rien de tout cela n'a pas d'intensité : son CO₂ est inconnu, pas nul.
"""

import json
import logging
import sqlite3
from collections.abc import Mapping, Sequence
from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from wattslot.day_weather import State, read_states
from wattslot.home_assistant import HomeAssistantClient
from wattslot.planning.co2_sources import Co2Context

logger = logging.getLogger(__name__)

Source = Literal["observed", "forecast", "assumed"]
Intensity = tuple[float, Source]  # g/kWh
MIN_COVER = 0.5  # part de l'heure relevée, au moins, pour en faire la moyenne


def _load(database: sqlite3.Connection, day: date) -> dict[int, Intensity]:
    row = database.execute(
        "SELECT hours FROM day_carbon WHERE day = ?", (day.isoformat(),)
    ).fetchone()
    return _hours(row[0]) if row else {}


def _hours(text: str) -> dict[int, Intensity]:
    return {int(hour): (float(grams), source) for hour, (grams, source) in json.loads(text).items()}


def _save(database: sqlite3.Connection, day: date, hours: Mapping[int, Intensity]) -> None:
    with database:
        database.execute(
            "INSERT INTO day_carbon (day, hours) VALUES (?, ?) "
            "ON CONFLICT(day) DO UPDATE SET hours = excluded.hours",
            (day.isoformat(), json.dumps(dict(sorted(hours.items())))),
        )


def _grams(state: State) -> float | None:
    try:
        value = float(state[1]) if state[1] is not None else None
    except ValueError:
        return None
    return value if value is not None and value >= 0 else None


def hour_mean(states: Sequence[State], start: datetime, end: datetime) -> float | None:
    """Moyenne des valeurs tenues de ``start`` à ``end`` ; ``None`` si l'entité s'est tue plus de
    la moitié de ce temps."""
    total = held = 0.0
    for index, state in enumerate(states):
        until = states[index + 1][0] if index + 1 < len(states) else end
        seconds = (min(until, end) - max(state[0], start)).total_seconds()
        value = _grams(state)
        if seconds > 0 and value is not None:
            total += value * seconds
            held += seconds
    return total / held if held >= MIN_COVER * (end - start).total_seconds() else None


def missing_since(database: sqlite3.Connection, now: datetime, zone: ZoneInfo) -> datetime | None:
    """Première heure close d'hier ou d'aujourd'hui sans relevé."""
    today = now.astimezone(zone).date()
    for day in (today - timedelta(days=1), today):
        hours = _load(database, day)
        for hour in range(24):
            moment = datetime.combine(day, time(hour), zone)
            if moment + timedelta(hours=1) > now:
                return None
            if hour not in hours or hours[hour][1] != "observed":
                return moment
    return None


def record(
    database: sqlite3.Connection,
    context: Co2Context,
    states: Sequence[State],
    now: datetime,
    zone: ZoneInfo,
) -> None:
    """Garde les relevés des heures closes (hier, aujourd'hui) et l'intensité attendue des
    autres (aujourd'hui, demain)."""
    today = now.astimezone(zone).date()
    for day in (today - timedelta(days=1), today, today + timedelta(days=1)):
        before = _load(database, day)
        hours = dict(before)
        foreseen = context.by_day.get(day, {})
        for hour in range(24):
            start = datetime.combine(day, time(hour), zone)
            end = start + timedelta(hours=1)
            if end <= now:
                mean = hour_mean(states, start, end)
                if mean is not None:
                    hours[hour] = (round(mean, 1), "observed")
                elif hour in hours and hours[hour][1] == "assumed":
                    del hours[hour]
            elif hour in foreseen:
                hours[hour] = (round(foreseen[hour], 1), "forecast")
            elif context.current is not None and (
                hour not in hours or hours[hour][1] != "forecast"
            ):
                hours[hour] = (round(context.current, 1), "assumed")
        if hours != before:
            _save(database, day, hours)


async def follow(
    database: sqlite3.Connection,
    client: HomeAssistantClient,
    entity_id: str | None,
    context: Co2Context,
    now: datetime,
    zone: ZoneInfo,
) -> None:
    """À chaque calcul : complète l'intensité gardée. Un échec ne gêne pas le calcul."""
    if not entity_id:
        return
    try:
        since = missing_since(database, now, zone)
        states = await read_states(client, entity_id, since, now) if since is not None else []
        record(database, context, states, now, zone)
    except Exception:
        logger.exception("Intensité carbone du jour non gardée")


def recorded_carbon(database: sqlite3.Connection) -> dict[date, dict[int, Intensity]]:
    """Intensité de chaque heure gardée, par jour."""
    found: dict[date, dict[int, Intensity]] = {}
    for day, text in database.execute("SELECT day, hours FROM day_carbon"):
        found[date.fromisoformat(day)] = _hours(text)
    return found
