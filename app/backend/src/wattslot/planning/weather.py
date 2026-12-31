"""Météo de HA (issue 454, lot 1) : prévisions d'une entité ``weather.*`` choisie dans les
réglages, lues à chaque calcul et gardées avec le plan du jour (clé ``WEATHER_KEY``).

Lecture par le service ``weather.get_forecasts`` (réponse ``{entité: {"forecast": [...]}}``),
type ``hourly`` puis ``daily`` : une intégration qui ne donne pas l'un des deux garde l'autre ;
sans prévision journalière, les jours sont tirés des heures (températures extrêmes, cumul de
pluie, temps le plus fréquent de la journée). Les états du temps sont ceux de HA (``sunny``,
``rainy``, ``snowy``…), traduits par l'interface.

Jusqu'ici, le ciel des vues n'était déduit que de la production solaire prévue (ensoleillée,
mitigée ou couverte) : une journée de pluie ou de neige n'était que « couverte ». La température
heure par heure sert aussi au chauffe-eau thermodynamique (issue 455). Sans entité choisie, rien
ne change.
"""

import logging
from collections import Counter
from collections.abc import Mapping
from datetime import date, datetime, timedelta
from itertools import pairwise
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import BaseModel

from wattslot.daylight import CLEAR_NIGHT, Position, matched, night_hour
from wattslot.home_assistant import HomeAssistantClient
from wattslot.planning.open_meteo import position as house_position

logger = logging.getLogger(__name__)

WEATHER_KEY = "meteo"  # clé du plan du jour
# Heures qui donnent le temps d'une journée tirée des heures, quand la position de la maison n'est
# pas connue ; sinon, celles où le soleil est levé.
DAYTIME = range(8, 20)
MAX_GAP_H = 6  # au-delà, pas d'interpolation de la température entre deux points
NEAREST_CONDITION_H = 3  # temps d'une heure : le point le plus proche, à 3 h près


class WeatherHour(BaseModel):
    """Prévision d'une heure, heure locale de la maison."""

    at: datetime
    condition: str | None = None
    temperature: float | None = None  # °C
    precipitation: float | None = None  # mm
    precipitation_probability: float | None = None  # %


class WeatherDay(BaseModel):
    """Prévision d'une journée locale."""

    day: date
    condition: str | None = None
    temperature_max: float | None = None
    temperature_min: float | None = None
    precipitation: float | None = None
    precipitation_probability: float | None = None


class WeatherForecast(BaseModel):
    entity: str
    read_at: datetime
    # Unités de l'entité (attributs ``temperature_unit`` et ``precipitation_unit``) : chaque
    # intégration, et chaque maison, a les siennes (°F, pouces).
    temperature_unit: str = "°C"
    precipitation_unit: str = "mm"
    hours: list[WeatherHour] = []
    days: list[WeatherDay] = []

    def hourly_temperatures(self, day: date) -> dict[int, float]:
        """Température prévue à chaque heure locale de ``day`` qui en a une."""
        return {
            h.at.hour: h.temperature
            for h in self.hours
            if h.at.date() == day and h.temperature is not None
        }

    def day(self, day: date) -> WeatherDay | None:
        return next((d for d in self.days if d.day == day), None)

    def temperature_at(self, moment: datetime) -> float | None:
        """Température à ``moment``, interpolée entre les deux points qui l'encadrent : le pas
        de la prévision dépend de l'intégration et s'allonge avec l'échéance (1, 3 puis 6 h
        chez Météo-France). Hors de la prévision ou entre deux points trop éloignés
        (``MAX_GAP_H``) : None."""
        known = sorted((h.at, h.temperature) for h in self.hours if h.temperature is not None)
        for (before, low), (after, high) in pairwise(known):
            if before <= moment <= after:
                span = (after - before).total_seconds()
                if span > MAX_GAP_H * 3600:
                    return None
                part = (moment - before).total_seconds() / span if span else 0.0
                return round(low + (high - low) * part, 1)
        return next((t for at, t in known if at == moment), None)

    def condition_at(self, moment: datetime) -> str | None:
        """Temps du point le plus proche de ``moment``, à ``NEAREST_CONDITION_H`` près."""
        found = [h for h in self.hours if h.condition]
        best = min(found, key=lambda h: abs((h.at - moment).total_seconds()), default=None)
        if best is None or abs((best.at - moment).total_seconds()) > NEAREST_CONDITION_H * 3600:
            return None
        return best.condition

    def rate_at(self, moment: datetime) -> float | None:
        """Pluie ou neige prévue à ``moment``, en mm d'eau par heure : le cumul du point qui
        couvre cet instant, divisé par son pas (1, 3 ou 6 h). ``None`` si elle n'est pas donnée."""
        points = sorted(self.hours, key=lambda h: h.at)
        for index, point in enumerate(points):
            after = points[index + 1].at if index + 1 < len(points) else None
            span = (after - point.at).total_seconds() / 3600 if after else 1.0
            if not 0 < span <= MAX_GAP_H:
                span = 1.0
            # La prévision peut ne commencer qu'à l'heure suivante.
            begin = point.at - timedelta(hours=1) if index == 0 else point.at
            if begin <= moment < point.at + timedelta(hours=span):
                if point.precipitation is None:
                    return None
                inches = self.precipitation_unit.strip().lower() in ("in", "inch")
                return round(point.precipitation * (25.4 if inches else 1.0) / span, 2)
        return None


def _number(value: Any) -> float | None:
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _moment(value: Any, zone: ZoneInfo) -> datetime | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).astimezone(zone)
    except ValueError:
        return None


def hours_of(points: list[Any], zone: ZoneInfo) -> list[WeatherHour]:
    """Heures d'une prévision ``hourly`` ; un point illisible est ignoré."""
    found = []
    for point in points:
        if not isinstance(point, Mapping):
            continue
        at = _moment(point.get("datetime"), zone)
        if at is None:
            continue
        found.append(
            WeatherHour(
                at=at.replace(minute=0, second=0, microsecond=0),
                condition=point.get("condition") or None,
                temperature=_number(point.get("temperature")),
                precipitation=_number(point.get("precipitation")),
                precipitation_probability=_number(point.get("precipitation_probability")),
            )
        )
    return found


def days_of(points: list[Any], zone: ZoneInfo) -> list[WeatherDay]:
    """Jours d'une prévision ``daily`` (``temperature`` : maximale, ``templow`` : minimale)."""
    found = []
    for point in points:
        if not isinstance(point, Mapping):
            continue
        at = _moment(point.get("datetime"), zone)
        if at is None:
            continue
        found.append(
            WeatherDay(
                day=at.date(),
                condition=point.get("condition") or None,
                temperature_max=_number(point.get("temperature")),
                temperature_min=_number(point.get("templow")),
                precipitation=_number(point.get("precipitation")),
                precipitation_probability=_number(point.get("precipitation_probability")),
            )
        )
    return found


def _by_day(hour: WeatherHour, position: Position | None) -> bool:
    night = night_hour(hour.at, position)
    return hour.at.hour in DAYTIME if night is None else not night


def days_from_hours(hours: list[WeatherHour], position: Position | None = None) -> list[WeatherDay]:
    """Jours tirés des heures, sans prévision journalière : températures extrêmes, cumul de
    pluie, plus forte probabilité, et le temps le plus fréquent des heures de jour (la nuit
    si elle seule est prévue)."""
    by_day: dict[date, list[WeatherHour]] = {}
    for hour in hours:
        by_day.setdefault(hour.at.date(), []).append(hour)
    found = []
    for day, items in sorted(by_day.items()):
        temperatures = [h.temperature for h in items if h.temperature is not None]
        rain = [h.precipitation for h in items if h.precipitation is not None]
        chances = [
            h.precipitation_probability for h in items if h.precipitation_probability is not None
        ]
        words = [
            (matched(h.condition, night_hour(h.at, position)), _by_day(h, position))
            for h in items
            if h.condition
        ]
        conditions = [word for word, by_day in words if by_day] or [word for word, _ in words]
        found.append(
            WeatherDay(
                day=day,
                condition=Counter(conditions).most_common(1)[0][0] if conditions else None,
                temperature_max=max(temperatures) if temperatures else None,
                temperature_min=min(temperatures) if temperatures else None,
                precipitation=round(sum(rain), 1) if rain else None,
                precipitation_probability=max(chances) if chances else None,
            )
        )
    return found


def day_condition(
    daily: WeatherDay, forecast: WeatherForecast | None, position: Position | None
) -> str | None:
    """Temps d'une journée entière : « nuit claire » n'en est pas un, sauf quand la prévision n'a
    plus que des heures de nuit pour ce jour-là (le soir même)."""
    if daily.condition != CLEAR_NIGHT or position is None:
        return daily.condition
    hours = [h for h in forecast.hours if h.at.date() == daily.day] if forecast is not None else []
    only_night = bool(hours) and not any(_by_day(h, position) for h in hours)
    return matched(daily.condition, only_night)


async def _forecast(client: HomeAssistantClient, entity_id: str, kind: str) -> list[Any]:
    """Points ``forecast`` d'un type de prévision ; liste vide si l'intégration ne le donne pas."""
    try:
        result = await client.command(
            "call_service",
            domain="weather",
            service="get_forecasts",
            service_data={"type": kind},
            target={"entity_id": entity_id},
            return_response=True,
        )
    except Exception:  # noqa: BLE001 — type non pris en charge, entité absente : l'autre type
        logger.info("Prévision météo %s de %s indisponible", kind, entity_id)
        return []
    response = ((result or {}).get("response") or {}).get(entity_id) or {}
    points = response.get("forecast") if isinstance(response, Mapping) else None
    return points if isinstance(points, list) else []


async def read_weather(
    client: HomeAssistantClient, entity_id: str | None, zone: ZoneInfo, now: datetime
) -> WeatherForecast | None:
    """Prévision de l'entité choisie ; None sans entité, ou si HA ne donne rien."""
    if not entity_id:
        return None
    hours = hours_of(await _forecast(client, entity_id, "hourly"), zone)
    days = days_of(await _forecast(client, entity_id, "daily"), zone)
    if not hours and not days:
        return None
    attributes = (client.snapshot.states.get(entity_id) or {}).get("attributes") or {}
    return WeatherForecast(
        entity=entity_id,
        read_at=now,
        temperature_unit=str(attributes.get("temperature_unit") or "°C"),
        precipitation_unit=str(attributes.get("precipitation_unit") or "mm"),
        hours=hours,
        days=days or days_from_hours(hours, house_position(client)),
    )


def stored(content: Mapping[str, Any] | None) -> WeatherForecast | None:
    """Prévision gardée avec un plan ; None sans, ou illisible."""
    raw = (content or {}).get(WEATHER_KEY)
    if not raw:
        return None
    try:
        return WeatherForecast.model_validate(raw)
    except ValueError:
        return None
