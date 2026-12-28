"""Temps d'un jour d'après l'entité météo de HA (issue 454, lot 2) : la journée (temps,
températures extrêmes, pluie), six heures repères (6 h à 21 h) et l'heure en cours.

La prévision est celle gardée avec le plan du jour (``planning/weather.py``). Chaque intégration
a sa forme : pas d'une heure, de trois ou de six, ou prévision journalière seule, champs
absents, unités de la maison (°F, pouces). Une heure repère prend la température interpolée
entre les points qui l'encadrent et le temps du point le plus proche ; sans l'un ni l'autre,
elle n'est pas montrée. Sans entité météo, aucun temps : les vues gardent ensoleillée, mitigée
ou couverte, tirés de la production.
"""

from datetime import date, datetime, timedelta, tzinfo

from pydantic import BaseModel

from wattslot.daylight import Position, matched, night_at, night_hour
from wattslot.planning.weather import WeatherForecast, day_condition, days_from_hours

MARK_HOURS = (6, 9, 12, 15, 18, 21)  # bande de la tuile « Soleil prévu »
NIGHT_HOURS = range(21, 32)  # de 21 h au lendemain 7 h : la nuit qui suit le jour
# États de HA où il tombe de l'eau, de la neige ou de la grêle.
WET = frozenset({"rainy", "pouring", "lightning-rainy", "snowy", "snowy-rainy", "hail"})


class SkyHour(BaseModel):
    hour: int  # heure repère, ou heure en cours
    condition: str | None = None  # état de HA (« sunny », « rainy », « clear-night »…)
    temperature: float | None = None
    night: bool | None = None  # soleil couché ; None sans la position de la maison


class SkyDay(BaseModel):
    condition: str | None = None
    temperature_min: float | None = None
    temperature_max: float | None = None
    precipitation: float | None = None  # s'il est donné
    temperature_unit: str = "°C"
    precipitation_unit: str = "mm"
    hours: list[SkyHour] = []  # heures repères qui ont un temps ou une température
    now: SkyHour | None = None  # aujourd'hui : l'heure en cours
    # Heure la plus froide de la nuit qui suit (21 h à 7 h), ``hour`` de 21 à 31 : l'assistant
    # ne voyait que les heures repères jusqu'à 21 h pour « fera-t-il froid cette nuit ? »
    # (18/12/2026).
    night: SkyHour | None = None
    # Plages de précipitations [début, fin[, en heures de la journée : déduites des six heures
    # repères, les modèles annonçaient la pluie dès 6 h quand elle commence à 15 h (18/12/2026).
    wet: list[tuple[int, int]] = []


def _hour(
    forecast: WeatherForecast, moment: datetime, hour: int, night: bool | None
) -> SkyHour | None:
    condition = forecast.condition_at(moment)
    temperature = forecast.temperature_at(moment)
    if condition is None and temperature is None:
        return None
    return SkyHour(
        hour=hour, condition=matched(condition, night), temperature=temperature, night=night
    )


def _wet(forecast: WeatherForecast, start: datetime) -> list[tuple[int, int]]:
    """Plages de précipitations du jour qui commence à ``start`` ; une heure sans pluie entre
    deux averses ne les sépare pas."""
    found: list[tuple[int, int]] = []
    for hour in range(24):
        if forecast.condition_at(start + timedelta(hours=hour)) not in WET:
            continue
        if found and hour - found[-1][1] <= 1:
            found[-1] = (found[-1][0], hour + 1)
        else:
            found.append((hour, hour + 1))
    return found


def sky_of(
    forecast: WeatherForecast | None,
    day: date,
    zone: tzinfo,
    now: datetime | None = None,
    position: Position | None = None,
) -> SkyDay | None:
    """Temps de ``day`` (heures locales de ``zone``) ; ``now`` : l'heure en cours, si c'est ce
    jour-là ; ``position`` : celle de la maison, pour le lever et le coucher du soleil. None sans
    prévision de ce jour."""
    if forecast is None:
        return None
    of_day = [h for h in forecast.hours if h.at.astimezone(zone).date() == day]
    daily = forecast.day(day) or next(iter(days_from_hours(of_day, position)), None)
    if daily is None:
        return None
    marks = []
    for hour in MARK_HOURS:
        moment = datetime(day.year, day.month, day.day, hour, tzinfo=zone)
        found = _hour(forecast, moment, hour, night_hour(moment, position))
        if found is not None:
            marks.append(found)
    start = datetime(day.year, day.month, day.day, tzinfo=zone)
    night = [
        found
        for hour in NIGHT_HOURS
        if (moment := start + timedelta(hours=hour))
        and (found := _hour(forecast, moment, hour, night_hour(moment, position))) is not None
        and found.temperature is not None
    ]
    current = None
    if now is not None and now.astimezone(zone).date() == day:
        local = now.astimezone(zone)
        current = _hour(forecast, local, local.hour, night_at(local, position))
    return SkyDay(
        condition=day_condition(daily, forecast, position),
        temperature_min=daily.temperature_min,
        temperature_max=daily.temperature_max,
        precipitation=daily.precipitation or None,
        temperature_unit=forecast.temperature_unit,
        precipitation_unit=forecast.precipitation_unit,
        hours=marks,
        now=current,
        night=min(night, key=lambda h: h.temperature or 0.0) if night else None,
        wet=_wet(forecast, start),
    )
