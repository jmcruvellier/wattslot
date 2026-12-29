"""Fins confirmées à la main (« Fait » dans « Mes demandes », api/requests/{id}/done).

« Fait » ne fermait que la demande : l'appareil restait « en marche » jusqu'à trente minutes après
son dernier relevé actif, le temps que la détection attend pour ne pas couper un programme en
pause (``journal._paused_as_running``). Lave-linge fini à 11 h 32, « Fait » à 11 h 35, encore dit
« en marche » à 11 h 40 (constaté le 28/12/2026).

Trois états distincts :
- la demande : faite, tout de suite ;
- l'appareil : à l'arrêt dès que sa puissance du moment le confirme. S'il consomme encore, il reste
  en marche et la vue dit sa puissance (``DeviceStatus.still_w``) ;
- la collecte du cycle : inchangée. L'heure confirmée ne coupe, ne termine et ne crée aucun cycle :
  elle dispense seulement d'attendre la fin de la pause. Si l'appareil repart, ses mesures
  rejoignent le même cycle, comme sans elle.

Aucune commande n'est envoyée à l'appareil. Gardées pour la journée.
"""

import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Any

from pydantic import BaseModel

from wattslot import home_model
from wattslot.detection import Role
from wattslot.planning.appliances import DEFAULT_RULES, RULES
from wattslot.planning.choices import cycle_of
from wattslot.planning.declared import Launch
from wattslot.planning.journal import ENDED_MARGIN
from wattslot.views.display import Context
from wattslot.views.timeline import DeviceStatus, Timeline

DRAWN = "equipements_reels_horaire"
RUNNING = ("en_cours", "fin_a_confirmer")
# Au-delà, un relevé ne dit plus le moment (capteur muet) : il ne contredit pas l'utilisateur.
FRESH = timedelta(hours=2)

Drawing = Callable[[str], int | None]


class End(BaseModel):
    request: str  # uid de la demande
    device: str  # nom de l'équipement
    at: datetime


def record(database: sqlite3.Connection, day: date, end: End) -> None:
    """Garde la fin confirmée ; répétée, la première reste. Les jours passés sont oubliés."""
    with database:
        database.execute("DELETE FROM confirmed_ends WHERE day < ?", (day.isoformat(),))
        database.execute(
            "INSERT OR IGNORE INTO confirmed_ends (request, day, device, ended_at) "
            "VALUES (?, ?, ?, ?)",
            (end.request, day.isoformat(), end.device, end.at.astimezone(UTC).isoformat()),
        )


def load(database: sqlite3.Connection, day: date) -> list[End]:
    rows = database.execute(
        "SELECT request, device, ended_at FROM confirmed_ends WHERE day = ? ORDER BY ended_at",
        (day.isoformat(),),
    )
    return [
        End(request=str(uid), device=str(device), at=datetime.fromisoformat(str(at)))
        for uid, device, at in rows
    ]


def moments(ends: Iterable[End]) -> dict[str, datetime]:
    """Dernière fin confirmée de chaque équipement."""
    found: dict[str, datetime] = {}
    for end in ends:
        found[end.device] = max(end.at, found.get(end.device, end.at))
    return found


def cycles(planning: Sequence[Mapping[str, object]], ends: Iterable[End]) -> set[str]:
    """Identités, dans un plan gardé, des cycles dont la fin est confirmée."""
    found = (cycle_of(planning, end.request) for end in ends)
    return {cycle for cycle in found if cycle is not None}


def drawing_of(state: Any, now: datetime) -> Drawing:
    """Puissance du moment d'un équipement (son nom), en watts, si elle dépasse le seuil de la
    détection ; ``None`` à l'arrêt, sans capteur ou sans relevé récent."""

    def drawing(name: str) -> int | None:
        if getattr(state, "ingestor", None) is None:
            return None
        home = home_model.load(state.graph)
        device = next((d for d in home.devices if d.name == name), None)
        if device is None:
            return None
        ids = {s.entity_id for s in device.sensors if s.role is Role.POWER_CONSUMED}
        watts = sum(
            entity.last_value
            for entity in state.ingestor.status().entities
            if entity.entity_id in ids
            and entity.last_value is not None
            and entity.last_time is not None
            and now - entity.last_time <= FRESH
        )
        threshold = RULES.get(device.kind, DEFAULT_RULES).threshold_w
        return round(watts) if watts >= threshold else None

    return drawing


def settled(content: Mapping[str, Any], ends: Iterable[End], drawing: Drawing) -> dict[str, Any]:
    """Plan gardé dont les activités dites en cours ne le sont plus : fin confirmée après leur
    départ, et plus de consommation. Début, fin et énergie mesurés ne changent pas."""
    actual = content.get("donnees_reelles_cache")
    confirmed = moments(ends)
    if not confirmed or not isinstance(actual, Mapping) or not actual.get(DRAWN):
        return dict(content)
    drawn = dict(actual[DRAWN])
    for name, at in confirmed.items():
        segments = drawn.get(name) or []
        if not any(_covered(s, at) for s in segments) or drawing(name) is not None:
            continue
        drawn[name] = [
            {k: v for k, v in s.items() if k not in RUNNING} if _covered(s, at) else s
            for s in segments
        ]
    return {**content, "donnees_reelles_cache": {**actual, DRAWN: drawn}}


def _covered(segment: Mapping[str, Any], at: datetime) -> bool:
    if not segment.get("en_cours"):
        return False
    start = datetime.fromisoformat(segment["debut_iso"])
    end = datetime.fromisoformat(segment["fin_iso"])
    return start <= at and end <= at + ENDED_MARGIN  # reparti depuis : c'est une autre marche


def marked(
    timeline: Timeline,
    planning: Sequence[Mapping[str, object]],
    ends: Sequence[End],
    launches: Sequence[Launch],
    drawing: Drawing,
    context: Context,
) -> Timeline:
    """Frise dont les cycles disent leur fin confirmée, et la puissance qui la contredit."""
    by_cycle = {cycle: end for end in ends if (cycle := cycle_of(planning, end.request))}
    if not by_cycle:
        return timeline

    def of(status: DeviceStatus) -> DeviceStatus:
        end = by_cycle.get(status.device)
        if end is None:
            return status
        local = end.at.astimezone(context.zone)
        # Une autre charge confirmée depuis : c'est elle qui consomme.
        again = any(
            launch.at > end.at and launch.device.partition(" #")[0] == end.device
            for launch in launches
        )
        return status.model_copy(
            update={
                "ended_min": local.hour * 60 + local.minute,
                "still_w": drawing(end.device) if status.running and not again else None,
            }
        )

    return timeline.model_copy(update={"statuses": [of(status) for status in timeline.statuses]})
