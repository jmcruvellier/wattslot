"""Équipements branchés derrière un autre, d'après le tableau Énergie de Home Assistant.

HA appelle « appareil en amont » celui dont la mesure compte déjà un autre (un onduleur et
l'ordinateur branché dessus) : ``included_in_stat`` de chaque appareil. Sans ce lien, la même
énergie est comptée deux fois dans le total des équipements, et la consommation que rien
n'explique est trop faible d'autant (30/12/2026).

Rien n'est à régler dans WattSlot. Le dernier lien connu est gardé : HA absent, les bilans ne
changent pas. HA ne garde pas les liens d'avant : les jours passés suivent le lien actuel.
"""

import json
import sqlite3
from collections.abc import Hashable, Mapping
from typing import Any, TypeVar

from wattslot.detection import Role
from wattslot.home_model import HomeModel, counted_sensors

SETTINGS_KEY = "home.upstream"

M = TypeVar("M", bound=Hashable)  # une heure, ou un jour et une heure


def declared(preferences: Mapping[str, Any]) -> dict[str, str]:
    """Statistique de chaque appareil → celle de son appareil en amont."""
    found = {}
    for device in preferences.get("device_consumption") or []:
        own, above = device.get("stat_consumption"), device.get("included_in_stat")
        if own and above:
            found[str(own)] = str(above)
    return found


def _kept(database: sqlite3.Connection) -> dict[str, str]:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    try:
        return {str(k): str(v) for k, v in json.loads(row[0]).items()} if row else {}
    except (AttributeError, ValueError):
        return {}


def current(preferences: Mapping[str, Any] | None, database: sqlite3.Connection) -> dict[str, str]:
    """Liens déclarés dans HA, gardés pour quand il ne répond pas (``preferences`` absentes)."""
    kept = _kept(database)
    if preferences is None:
        return kept
    found = declared(preferences)
    if found != kept:
        with database:
            database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (SETTINGS_KEY, json.dumps(found, sort_keys=True)),
            )
    return found


def links(home: HomeModel, stats: Mapping[str, str]) -> dict[str, str]:
    """Équipement → équipement en amont le plus proche que WattSlot connaît.

    Un appareil de HA absent de WattSlot est traversé : l'équipement est rattaché à celui
    d'au-dessus. Une boucle ne rattache rien. Un équipement à plusieurs compteurs n'est rattaché
    que s'ils sont tous derrière le même."""
    owners = {
        sensor.entity_id: device.key
        for device in home.devices
        for sensor in counted_sensors(device)
        if sensor.role is Role.ENERGY_CONSUMED
    }

    def above(key: str, stat: str) -> str | None:
        seen = {stat}
        while (stat := stats.get(stat, "")) and stat not in seen:
            seen.add(stat)
            if owners.get(stat, key) != key:
                return owners[stat]
        return None

    parents: dict[str, set[str | None]] = {}
    for stat, key in owners.items():
        parents.setdefault(key, set()).add(above(key, stat))
    found = {
        key: parent
        for key, wanted in parents.items()
        if len(wanted) == 1 and (parent := next(iter(wanted))) is not None
    }
    return {key: parent for key, parent in found.items() if key not in ancestors(key, found)}


def ancestors(key: str, upstream: Mapping[str, str]) -> list[str]:
    """Du plus proche au plus lointain. Dans une boucle, ``key`` en fait partie."""
    found: list[str] = []
    while (above := upstream.get(key)) is not None and above not in found:
        found.append(above)
        key = above
    return found


def descendants(key: str, upstream: Mapping[str, str]) -> list[str]:
    return [other for other in upstream if key in ancestors(other, upstream)]


def counted(
    measured: Mapping[str, Mapping[M, float]], upstream: Mapping[str, str]
) -> dict[str, Mapping[M, float]]:
    """Ce que chaque équipement ajoute à un total, heure par heure : rien quand un équipement en
    amont est mesuré à la même heure, sinon sa propre mesure."""
    found: dict[str, Mapping[M, float]] = {}
    for key, hours in measured.items():
        above = [measured[k] for k in ancestors(key, upstream) if measured.get(k)]
        found[key] = (
            {m: kwh for m, kwh in hours.items() if not any(m in own for own in above)}
            if above
            else hours
        )
    return found


def attached(
    home: HomeModel, preferences: Mapping[str, Any] | None, database: sqlite3.Connection
) -> HomeModel:
    """La maison avec ses liens (``HomeModel.upstream``)."""
    found = links(home, current(preferences, database))
    return home.model_copy(update={"upstream": found}) if found else home
