"""Historique consultable des cycles : la même liste, le même compte et la même façon de dire ce
qui manque pour la frise, les bilans, les fiches d'appareil et l'assistant.

À ne pas confondre avec l'**apprentissage** (profil sur 30 jours, habitude, température du
chauffe-eau, alertes), qui ne lit que les cycles mesurés au quart d'heure ou plus fin
(``CycleJournal.cycles``). L'historique, lui, remonte aussi loin que les heures gardées : une
journée sans quart d'heure est reconstruite sur les heures du compteur (``CycleJournal.complete``).
Un tel cycle est connu à l'heure près et deux charges enchaînées y comptent pour une : le compte
est alors un minimum (``at_least``). Un cycle qui passe minuit, écarté de la mesure de ses deux
journées, garde ici la sienne (``Cycle.night``) ; à défaut, il est relu sur les heures.

Une journée absente du journal n'est pas une journée sans cycle : elle est inconnue.
"""

from bisect import bisect_left, bisect_right
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from wattslot.aggregation import HOUR
from wattslot.ontology import BASE
from wattslot.planning.appliances import CYCLE_FRACTION, MIN_CYCLE_KWH, Cycle
from wattslot.planning.journal import HOURS, Appliance, CycleJournal, DayUnderWay

Knowledge = Literal["complete", "partial", "unknown"]
# Un cycle se juge à la taille de ceux de la même saison : sur quinze mois, un chauffe-eau
# d'hiver ferait passer ceux de l'été pour de petites mises en marche.
AROUND = timedelta(days=45)


@dataclass(frozen=True)
class Tally:
    """Cycles terminés d'une période, et ce que le journal en sait."""

    count: int
    kwh: float
    known: int  # journées connues
    days: int  # journées passées de la période
    since: date | None  # première journée connue
    until: date | None  # dernière journée connue
    rebuilt_days: int  # journées connues par leurs heures seulement
    rebuilt: int  # cycles reconstitués sur ces heures : comptés, jamais mesurés un par un

    @property
    def at_least(self) -> bool:
        """Compte minimum : deux charges enchaînées n'y font qu'un cycle."""
        return self.rebuilt_days > 0

    @property
    def knowledge(self) -> Knowledge:
        if not self.known:
            return "unknown"
        return "complete" if self.known >= self.days else "partial"


@dataclass(frozen=True)
class CycleLog:
    cycles: tuple[Cycle, ...] = ()  # cycles montrés, du plus ancien au plus récent
    # Tous ceux mesurés au quart d'heure ou plus fin, dont vient l'habitude : sans ceux qui
    # passent minuit, mesurés aussi mais dans ``cycles`` seulement (``Cycle.night``).
    measured: tuple[Cycle, ...] = ()
    sources: Mapping[date, str] = field(default_factory=dict)
    # Journée en cours : déjà dans ``cycles`` et ``measured`` pour ses cycles établis.
    under_way: DayUnderWay = field(default_factory=DayUnderWay)

    def between(self, first: date, last: date, zone: ZoneInfo) -> list[Cycle]:
        return [c for c in self.cycles if first <= c.start.astimezone(zone).date() <= last]

    def tally(self, first: date, last: date, today: date, zone: ZoneInfo) -> Tally:
        """``last`` compris ; aujourd'hui n'est pas fini : il ne compte que par ses cycles établis,
        et n'est pas dit sans cycle tant qu'il n'en a pas."""
        begun = first <= today <= last and any(
            c.start.astimezone(zone).date() == today for c in self.cycles
        )
        last = min(last, today if begun else today - timedelta(days=1))
        known = sorted({*(d for d in self.sources if first <= d <= last), *([today] * begun)})
        cycles = self.between(first, last, zone) if known else []
        return Tally(
            count=len(cycles),
            kwh=round(sum(c.energy_kwh for c in cycles), 3),
            known=len(known),
            days=max(0, (last - first).days + 1),
            since=known[0] if known else None,
            until=known[-1] if known else None,
            rebuilt_days=sum(self.sources.get(day) == HOURS for day in known),
            rebuilt=sum(c.hourly for c in cycles),
        )


def shown(cycles: Sequence[Cycle]) -> tuple[Cycle, ...]:
    """Cycles à montrer : au moins ``CYCLE_FRACTION`` du plus gros de la même saison, comme le
    profil le fait sur ses 30 jours. Ceux reconstruits sur les heures se comparent entre eux :
    deux charges réunies y pèsent double."""
    kept: list[Cycle] = []
    for hourly in (False, True):
        same = sorted((c for c in cycles if c.hourly is hourly), key=lambda c: c.start)
        starts = [c.start for c in same]
        for cycle in same:
            low = bisect_left(starts, cycle.start - AROUND)
            high = bisect_right(starts, cycle.start + AROUND)
            biggest = max(c.energy_kwh for c in same[low:high])
            # Le plus gros bloc d'heures peut réunir deux charges : la moitié en est une.
            share = CYCLE_FRACTION / 2 if hourly else CYCLE_FRACTION
            if cycle.energy_kwh >= max(MIN_CYCLE_KWH, biggest * share):
                kept.append(cycle)
    return tuple(sorted(kept, key=lambda c: c.start))


def with_today(log: CycleLog, under_way: DayUnderWay) -> CycleLog:
    """L'historique avec les cycles établis d'aujourd'hui. Un cycle relu sur les heures cède la
    place à celui que la journée en cours mesure."""
    done = under_way.done
    measured = (*log.measured, *done)
    kept = set(shown(measured)) if done else set()
    nights = apart(as_big_as(under_way.nights, measured), measured)
    older = apart(log.cycles, [*done, *nights])
    return replace(
        log,
        cycles=tuple(
            sorted([*older, *nights, *(d for d in done if d in kept)], key=lambda c: c.start)
        ),
        measured=measured,
        under_way=under_way,
    )


def apart(cycles: Sequence[Cycle], others: Sequence[Cycle]) -> list[Cycle]:
    """Ceux qui n'ont aucun moment commun avec ``others`` : une marche ne compte qu'une fois."""
    return [c for c in cycles if not any(c.start < o.end and o.start < c.end for o in others)]


def as_big_as(cycles: Sequence[Cycle], measured: Sequence[Cycle]) -> list[Cycle]:
    """Ceux qui passeraient la règle des cycles mesurés de la même saison : une résistance tenue
    à 88 W toute une nuit (0,8 kWh) n'est pas une chauffe de 3 kWh."""
    return [
        cycle
        for cycle in cycles
        if cycle.energy_kwh
        >= max(
            MIN_CYCLE_KWH,
            CYCLE_FRACTION
            * max(
                (m.energy_kwh for m in measured if abs(m.start - cycle.start) <= AROUND),
                default=0.0,
            ),
        )
    ]


def first_hour_day(graph: Any) -> date | None:
    """Premier mois dont l'application garde des heures."""
    names = graph.named_graphs(f"{BASE}/graph/aggregates/{HOUR}/")
    months = [name.rsplit("/", 1)[-1] for name in names]
    return min((date.fromisoformat(f"{m}-01") for m in months), default=None)


def cycle_log(state: Any, journal: CycleJournal, appliance: Appliance) -> CycleLog:
    """Tout ce que le journal sait d'un équipement, ses journées manquantes inscrites au besoin.
    Rien n'est effacé ni remplacé par moins précis. Une journée sans aucune mesure est retentée
    une fois par jour, et après chaque reprise de l'historique de HA, qui peut la remplir."""
    today = datetime.now(UTC).astimezone(journal.zone).date()
    journal.record_recent(appliance, today)
    journal.record_nights(appliance, today)
    tried: dict[str, tuple[Any, ...]] | None = getattr(state, "cycles_completed", None)
    if tried is None:
        tried = state.cycles_completed = {}
    first = first_hour_day(state.graph)
    imports = state.database.execute(
        "SELECT MAX(imported_at), SUM(hours) FROM history_import"
    ).fetchone()
    done = (first, today, *imports)
    if first is not None and tried.get(appliance.key) != done:
        journal.complete(appliance, first, today - timedelta(days=1))
        tried[appliance.key] = done
    begin = date(2000, 1, 1)
    measured = journal.cycles(appliance, begin, today)
    rebuilt = journal.hourly_cycles(appliance, begin, today)
    nights = apart(as_big_as(journal.nights(appliance), measured), measured)
    rebuilt += as_big_as(
        journal.night_cycles(appliance, begin, today, [*measured, *nights]), measured
    )
    kept = shown([*measured, *apart(rebuilt, nights)])
    return CycleLog(
        cycles=tuple(sorted([*kept, *nights], key=lambda c: c.start)),
        measured=tuple(measured),
        sources=journal.known_days(appliance),
    )
