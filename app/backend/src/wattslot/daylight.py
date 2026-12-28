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
from datetime import UTC, datetime, timedelta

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


def matched(condition: str | None, night: bool | None) -> str | None:
    """Le temps, avec le mot du ciel dégagé accordé au soleil. Tout autre temps est inchangé."""
    if night is None or condition not in (CLEAR_DAY, CLEAR_NIGHT):
        return condition
    return CLEAR_NIGHT if night else CLEAR_DAY
