"""Jour et nuit d'après le soleil, et le mot du temps qui leur correspond.

Home Assistant a deux mots pour un ciel dégagé : ``sunny`` le jour, ``clear-night`` la nuit. Celui
de l'entité météo suit la source, pas le soleil : constaté le 28/12/2026, un relevé restait
``clear-night`` à 9 h quand les panneaux produisaient déjà, et ``sunny`` à 18 h après le coucher,
alors que sa température, elle, changeait bien toutes les heures. Une prévision au pas de trois ou
six heures donne le même écart : l'heure prend le mot du point le plus proche.

Le temps lui-même est juste (ciel dégagé) : seul son mot est accordé au soleil, ici et nulle part
ailleurs, pour les écrans comme pour l'assistant. Rien n'est réécrit dans ce qui est gardé. Sans
la position de la maison (celle de Home Assistant), le mot reçu reste tel quel.
"""

import math
from datetime import UTC, date, datetime, time, timedelta, tzinfo

from pydantic import BaseModel

Position = tuple[float, float]  # latitude, longitude

HORIZON = -0.833  # degrés : bord supérieur du soleil à l'horizon, réfraction comprise
CLEAR_DAY, CLEAR_NIGHT = "sunny", "clear-night"


def sun_elevation(moment: datetime, position: Position) -> float:
    """Hauteur du soleil en degrés (formules de la NOAA, à quelques centièmes de degré près)."""
    latitude, longitude = math.radians(position[0]), position[1]
    utc = moment.astimezone(UTC)
    days = (utc - datetime(2000, 1, 1, 12, tzinfo=UTC)).total_seconds() / 86400
    anomaly = math.radians((357.529 + 0.98560028 * days) % 360)
    ecliptic = math.radians(
        (280.459 + 0.98564736 * days + 1.915 * math.sin(anomaly) + 0.020 * math.sin(2 * anomaly))
        % 360
    )
    tilt = math.radians(23.439 - 0.00000036 * days)
    declination = math.asin(math.sin(tilt) * math.sin(ecliptic))
    ascension = math.atan2(math.cos(tilt) * math.sin(ecliptic), math.cos(ecliptic))
    sidereal = math.radians(((18.697374558 + 24.06570982441908 * days) % 24) * 15 + longitude)
    return math.degrees(
        math.asin(
            math.sin(latitude) * math.sin(declination)
            + math.cos(latitude) * math.cos(declination) * math.cos(sidereal - ascension)
        )
    )


def night_at(moment: datetime, position: Position | None) -> bool | None:
    """Le soleil est-il couché à cet instant ? ``None`` sans la position de la maison."""
    return None if position is None else sun_elevation(moment, position) < HORIZON


def night_hour(start: datetime, position: Position | None) -> bool | None:
    """L'heure qui commence à ``start`` est-elle de nuit ? Dès que le soleil s'y montre, elle est
    de jour : une heure où les panneaux produisent n'est jamais « de nuit »."""
    if position is None:
        return None
    utc = start.astimezone(UTC)  # en heures réelles, changement d'heure compris
    return all(
        sun_elevation(utc + timedelta(minutes=minutes), position) < HORIZON
        for minutes in (0, 30, 60)
    )


class Daylight(BaseModel):
    """Lever et coucher du soleil d'un jour ; ``None`` quand il ne se lève pas, ou ne se couche
    pas (près des pôles) : ``up`` dit alors s'il est resté levé."""

    sunrise: datetime | None = None
    sunset: datetime | None = None
    up: bool = False


def daylight_of(day: date, zone: tzinfo, position: Position | None) -> Daylight | None:
    """Lever et coucher à la minute près ; ``None`` sans la position de la maison."""
    if position is None:
        return None
    where = position

    def up(moment: datetime) -> bool:
        return sun_elevation(moment, where) >= HORIZON

    start = datetime.combine(day, time(), zone).astimezone(UTC)
    end = datetime.combine(day + timedelta(days=1), time(), zone).astimezone(UTC)
    found = Daylight(up=up(start))
    step = timedelta(minutes=20)
    before = start
    while before < end:
        after = min(before + step, end)
        if up(before) != up(after):
            low, high = before, after
            while high - low > timedelta(seconds=30):
                middle = low + (high - low) / 2
                low, high = (middle, high) if up(middle) == up(before) else (low, middle)
            if up(after):
                found.sunrise = high.astimezone(zone)
            else:
                found.sunset = high.astimezone(zone)
        before = after
    return found


def matched(condition: str | None, night: bool | None) -> str | None:
    """Le temps, avec le mot du ciel dégagé accordé au soleil. Tout autre temps est inchangé."""
    if night is None or condition not in (CLEAR_DAY, CLEAR_NIGHT):
        return condition
    return CLEAR_NIGHT if night else CLEAR_DAY
