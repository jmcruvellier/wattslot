"""Cycles d'aujourd'hui relus au moment de la lecture.

Le plan gardé n'est complété de ses mesures que toutes les quinze minutes, alors que la fiche d'un
appareil les relit chaque minute : à 13 h 12 un même séchage valait 0,46 kWh sur la frise et 0,48
sur sa fiche, et un appareil arrêté y était « en marche » jusqu'à la relecture suivante
(28/12/2026).
Toutes les vues, et l'assistant, lisent désormais les cycles jusqu'au même instant.

Mêmes règles de détection que le plan (``journal.real_cycles``) ; rien n'est calculé ni écrit.
"""

from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, cast
from zoneinfo import ZoneInfo

from wattslot.configuration import Configuration
from wattslot.home_model import HomeModel
from wattslot.planning.cycles import Segment
from wattslot.planning.journal import CycleJournal, cycle_appliances, real_cycles
from wattslot.storage.raw import RawStores

DRAWN = "equipements_reels_horaire"


class Readings:
    """Le brut vu par quelques capteurs : la journée de toute la maison n'est pas parcourue."""

    def __init__(self, raw: RawStores, sensors: Iterable[str], start: datetime, end: datetime):
        self.zone: ZoneInfo = raw.zone
        self._found = [
            (iri, moment, value)
            for iri, points in raw.readings_of(sensors, start, end).items()
            for moment, value in points
        ]

    def readings(self, start: datetime, end: datetime) -> list[tuple[str, datetime, float]]:
        return [item for item in self._found if start <= item[1] < end]


def heard_until(state: Any, moment: datetime) -> datetime | None:
    """Instant jusqu'où la maison a été entendue : pendant une coupure, son dernier relevé. Rien
    n'y prouve qu'un appareil s'est arrêté, ni qu'il a repris. ``None`` : aucun relevé reçu."""
    ingestor = getattr(state, "ingestor", None)
    if ingestor is None:
        return None
    heard = [
        last
        for entity in ingestor.status().entities
        if (last := getattr(entity, "last_time", None)) is not None
    ]
    # Juste après lui : une lecture s'arrête avant sa borne, elle manquerait le dernier relevé.
    return min(moment, max(heard) + timedelta(microseconds=1)) if heard else None


def as_drawn(cycles: Sequence[Segment], zone: ZoneInfo) -> list[dict[str, Any]]:
    """Cycles mesurés, au format gardé avec le plan."""
    return [
        {
            "debut_iso": s.start.astimezone(zone).isoformat(),
            "fin_iso": s.end.astimezone(zone).isoformat(),
            "energie_kwh": s.energy_kwh,
            **({"en_cours": True} if s.running else {}),
            **({"fin_a_confirmer": True} if s.waiting else {}),
        }
        for s in cycles
    ]


def cycles_until(
    model: HomeModel,
    configuration: Configuration | None,
    raw: RawStores,
    journal: CycleJournal,
    until: datetime,
    declared: Mapping[str, datetime],
    ended: Mapping[str, datetime],
) -> dict[str, list[dict[str, Any]]]:
    """Cycles du jour de ``until``, par équipement. Un équipement sans relevé aujourd'hui n'y est
    pas : ce que le plan en garde reste. Sauf s'il tournait déjà à minuit (``journal``)."""
    appliances = cycle_appliances(model, configuration)
    zone = raw.zone
    midnight = datetime.combine(until.astimezone(zone).date(), time(), zone)
    sensors = {iri for a in appliances for _, iri in (*a.power, *a.counter[:1])}
    # Comme le plan : le compteur depuis la veille, pour l'énergie d'un cycle parti tôt.
    seen = Readings(raw, sorted(sensors), midnight - timedelta(days=1), until)
    today = {iri for iri, _, _ in seen.readings(midnight, until)}
    found = real_cycles(
        model, cast(RawStores, seen), until, configuration, None, declared, journal, ended
    )
    known = {a.name for a in appliances if any(iri in today for _, iri in a.power)}
    return {
        name: as_drawn(cycles, zone) for name, cycles in found.items() if cycles or name in known
    }


def counted_since(
    raw: RawStores, counters: Mapping[str, Sequence[str]], start: datetime, until: datetime
) -> dict[str, float]:
    """Énergie de chaque équipement (clé → IRI de ses compteurs) entre ``start`` et ``until``, lue
    au compteur : de quoi compléter les heures closes jusqu'au dernier relevé."""
    iris = sorted({iri for own in counters.values() for iri in own})
    read = raw.readings_of(iris, start - timedelta(days=1), until)
    found = {}
    for key, own in counters.items():
        total, known = 0.0, False
        for iri in own:
            # Comme les agrégats : un relevé à l'heure pile compte dans l'heure qui commence.
            before = [value for moment, value in read[iri] if moment < start]
            after = [value for moment, value in read[iri] if moment >= start]
            last = before[-1] if before else None
            known = known or bool(before or after)
            for value in after:
                if last is not None and value > last:
                    total += value - last
                last = value  # baisse : compteur remis à zéro, l'énergie d'avant est déjà comptée
        if known:
            found[key] = round(total, 3)
    return found


def with_cycles(
    content: Mapping[str, Any], cycles: Mapping[str, list[dict[str, Any]]]
) -> dict[str, Any]:
    """Plan gardé dont les cycles mesurés sont ceux relus à l'instant ; le reste ne change pas."""
    actual = content.get("donnees_reelles_cache")
    if not cycles or not isinstance(actual, Mapping):
        return dict(content)
    drawn = {**(actual.get(DRAWN) or {}), **cycles}
    return {**content, "donnees_reelles_cache": {**actual, DRAWN: drawn}}


def is_today(moment: datetime, day: date, zone: ZoneInfo) -> bool:
    return moment.astimezone(UTC).astimezone(zone).date() == day
