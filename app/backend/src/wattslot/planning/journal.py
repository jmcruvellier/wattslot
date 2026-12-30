"""Journal des cycles des équipements, profils de cycle sur 30 jours, cycles réels du jour.

Chaque journée complète est inscrite une fois par équipement à cycles (chauffe-eau, linge,
lave-vaisselle) : cycles détectés sur la puissance et mesurés au compteur (``appliances.py``,
méthode de la v1). Source :

- **brut** (``raw``) quand la journée y est entière : la précision de la v1 ;
- sinon **agrégats au quart d'heure** (``quarters``) : puissance moyenne tenue sur chaque quart
  d'heure, compteur reconstitué par les énergies des quarts d'heure. C'est le cas des journées
  reprises de l'historique de HA ; un cycle y est connu au quart d'heure près.

Le brut n'étant gardé que 3 jours, le journal garde les cycles au-delà : le profil sur 30 jours
devient entièrement précis un mois après la mise en service. Un cycle coupé par minuit (déjà
en marche au début de la journée, ou encore en marche à la fin) est écarté, comme les cycles
coupés par la fenêtre en v1. L'historique le garde quand même, mesuré d'un bout à l'autre, dans une
table à part (``record_nights``) que le plan et l'habitude ne lisent pas ; à défaut de mesure fine,
il le relit sur les heures (``night_cycles``).

Une journée plus ancienne que les quarts d'heure gardés, et jamais inscrite, est reconstruite sur
les **heures** du compteur (``hours``), pour l'historique seulement : ``cycles`` ne les rend pas,
le profil et l'habitude n'en apprennent rien. Une journée sans aucune mesure n'est pas inscrite :
elle est inconnue, pas sans cycle. Une journée inscrite n'est jamais effacée ; elle n'est
remplacée que par une mesure plus fine.
"""

import json
import sqlite3
from bisect import bisect_left, bisect_right
from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from wattslot import configuration as config
from wattslot.aggregation import HOUR, QUARTER
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, sensor_iri
from wattslot.planning.appliances import (
    DEFAULT_RULES,
    PARASITIC_KWH,
    RULES,
    SHORT_GAP_MIN,
    Cycle,
    Observation,
    Profile,
    activity_segments,
    apply_counter,
    cycle_shape,
    measure_cycles,
    pauses_of,
    profile_from_cycles,
    significant,
    split_at,
)
from wattslot.planning.cycles import Segment
from wattslot.planning.past import AggregateReader
from wattslot.planning.reference import task_key
from wattslot.planning.segmentation import Habit, habit_of, separate
from wattslot.storage.raw import RawStores

PROFILE_DAYS = 30
DRAWN = "equipements_reels_horaire"  # marche réelle des équipements, dans un plan gardé
HABIT_BEFORE, HABIT_AFTER = 2, 1  # mois autour d'un cycle, d'où vient l'habitude qui le juge
HABIT_CYCLES = 12  # au moins : sinon les cycles suivants, puis les précédents
CYCLE_KINDS = frozenset(
    {DeviceKind.WATER_HEATER, DeviceKind.WASHING_MACHINE, DeviceKind.DRYER, DeviceKind.DISHWASHER}
)
ALL_KINDS = frozenset(DeviceKind)
QUARTER_STEP = timedelta(minutes=15)
ENDED_MARGIN = timedelta(minutes=10)  # « Fait » cliqué pendant les dernières minutes d'un cycle
HOUR_STEP = timedelta(hours=1)
# Un appareil déjà en marche n'envoie rien tant que sa puissance ne change pas : après minuit, sa
# dernière valeur de la veille tient ce temps-là, pas toute la journée (capteur débranché).
HELD_OVER_MIDNIGHT = timedelta(hours=1)
# Sources d'une journée. ``recheck`` : mesurée sur des quarts d'heure peut-être incomplets, à
# refaire si les quarts d'heure sont encore là, gardée telle quelle sinon.
RAW, QUARTERS, HOURS, RECHECK = "raw", "quarters", "hours", "recheck"
HOUR_KWH = 0.02  # au-dessus : une heure de marche ; en dessous, la veille d'un appareil branché
HOURS_KNOWN = 20  # heures mesurées d'une journée, au moins, pour dire ce que l'appareil a fait


@dataclass(frozen=True)
class Appliance:
    key: str
    name: str
    kind: DeviceKind
    power: tuple[tuple[str, str], ...]  # (entité, IRI du capteur) de puissance
    counter: tuple[tuple[str, str], ...]  # compteurs d'énergie


def _sensors(device: HomeDevice, role: Role) -> tuple[tuple[str, str], ...]:
    return tuple(
        (s.entity_id, sensor_iri(device.key, s.entity_id)) for s in device.sensors if s.role is role
    )


def cycle_appliances(model: HomeModel, configuration: Configuration | None) -> list[Appliance]:
    """Équipements à cycles : ceux que la configuration règle en cycle à démarrer ou en
    besoin d'énergie, quel que soit leur type (lot 3.4) ; sans configuration, comme en phase 2
    (``CYCLE_KINDS``)."""
    if configuration is None:
        return appliances(model)
    keys = config.keys_with(model, configuration, config.CYCLES)
    return [a for a in appliances(model, ALL_KINDS) if a.key in keys]


def appliances(model: HomeModel, kinds: frozenset[DeviceKind] = CYCLE_KINDS) -> list[Appliance]:
    found = []
    for device in model.devices:
        if device.kind not in kinds:
            continue
        power = _sensors(device, Role.POWER_CONSUMED)
        counter = _sensors(device, Role.ENERGY_CONSUMED)
        if power or counter:
            found.append(Appliance(device.key, device.name, device.kind, power, counter))
    return found


def _bounds(day: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    return (
        datetime.combine(day, time(), zone),
        datetime.combine(day + timedelta(days=1), time(), zone),
    )


def _raw_observations(
    raw: RawStores, appliance: Appliance, start: datetime, end: datetime
) -> tuple[list[Observation], list[Observation]]:
    readings = raw.readings(start, end)
    power_iris = {iri for _, iri in appliance.power}
    counter_iris = {iri for _, iri in appliance.counter[:1]}
    power = sorted((t, v) for iri, t, v in readings if iri in power_iris)
    counter = sorted((t, v) for iri, t, v in readings if iri in counter_iris)
    return power, counter


def held_over_midnight(
    power: Sequence[Observation], midnight: datetime, now: datetime, threshold_w: float
) -> list[Observation]:
    """Marche déjà en cours à ``midnight``, tant qu'aucun relevé du jour ne la dit (29/12/2026 :
    un cycle parti à 22 h n'était plus « en cours » à 0 h 01). ``power`` : relevés de la veille.
    Rien pour un appareil arrêté, ni pour une valeur trop ancienne."""
    if not power:
        return []
    moment, value = max(power)
    if value < threshold_w or now - moment > HELD_OVER_MIDNIGHT:
        return []
    return [(midnight, value)]


def quarter_observations(
    reader: AggregateReader, appliance: Appliance, start: datetime, end: datetime
) -> tuple[list[Observation], list[Observation]]:
    """Relevés reconstitués depuis les agrégats au quart d'heure : la puissance moyenne tenue
    sur le quart d'heure (ou, sans capteur de puissance, l'énergie du quart d'heure ramenée en
    W), et un compteur cumulé en fin de chaque quart d'heure."""
    energy: dict[datetime, float] = defaultdict(float)
    for entity_id, _ in appliance.counter[:1]:
        for aggregate in reader.read(entity_id, QUARTER, start, end):
            if aggregate.energy_kwh is not None:
                energy[aggregate.start] += aggregate.energy_kwh
    mean: dict[datetime, float] = defaultdict(float)
    for entity_id, _ in appliance.power[:1]:
        for aggregate in reader.read(entity_id, QUARTER, start, end):
            if aggregate.mean is not None:
                mean[aggregate.start] += aggregate.mean
    if not mean:
        mean = {quarter: kwh * 4000 for quarter, kwh in energy.items()}
    power = sorted(mean.items())
    counter: list[Observation] = []
    total = 0.0
    for quarter in sorted(energy):
        if not counter:
            counter.append((quarter, total))
        total += energy[quarter]
        counter.append((quarter + QUARTER_STEP, total))
    return power, counter


def hour_energies(
    reader: AggregateReader, appliance: Appliance, start: datetime, end: datetime
) -> dict[datetime, float]:
    """Énergie de chaque heure mesurée du compteur (début en UTC)."""
    entity_id = appliance.counter[0][0]
    fast = getattr(reader, "hour_energy", None)  # sans relire les mois terminés
    if fast is not None:
        found: dict[datetime, float] = fast(entity_id, start, end)
        return found
    return {
        a.start.astimezone(UTC): a.energy_kwh
        for a in reader.read(entity_id, HOUR, start, end)
        if a.energy_kwh is not None
    }


def cycles_of_hours(hours: Mapping[datetime, float]) -> list[Cycle]:
    """Une marche par suite d'heures où l'appareil a consommé. Bornes à l'heure, énergie exacte ;
    deux charges enchaînées n'en font qu'une. Mesuré le 27/12/2026 sur 144 cycles connus de
    quatre appareils : au plus un manqué par appareil sur trois mois, énergie à 0,1 kWh près. À
    10 Wh au lieu de 20, la veille d'un sèche-linge reliait 491 heures en un seul cycle."""
    runs: list[list[datetime]] = []
    for moment in sorted(m for m, kwh in hours.items() if kwh >= HOUR_KWH):
        if runs and moment - runs[-1][-1] == HOUR_STEP:
            runs[-1].append(moment)
        else:
            runs.append([moment])
    return [
        Cycle(
            run[0],
            run[-1] + HOUR_STEP,
            round(sum(hours[moment] for moment in run), 3),
            from_counter=True,
        )
        for run in runs
    ]


def _encode(cycles: Sequence[Cycle]) -> str:
    return json.dumps(
        [
            {
                "start": c.start.isoformat(),
                "end": c.end.isoformat(),
                "energy_kwh": c.energy_kwh,
                "from_counter": c.from_counter,
                "shape": list(c.shape),
                "pauses": [[a.isoformat(), b.isoformat()] for a, b in c.pauses],
            }
            for c in cycles
        ]
    )


def _decode(text: str) -> list[Cycle]:
    return [
        Cycle(
            datetime.fromisoformat(c["start"]),
            datetime.fromisoformat(c["end"]),
            c["energy_kwh"],
            from_counter=c["from_counter"],
            shape=tuple(c["shape"]),
            pauses=tuple(
                (datetime.fromisoformat(a), datetime.fromisoformat(b))
                for a, b in c.get("pauses", [])
            ),
        )
        for c in json.loads(text)
    ]


@dataclass(frozen=True)
class DayUnderWay:
    """Journée en cours d'un équipement : ses cycles établis, et celui qui ne l'est pas encore."""

    done: tuple[Cycle, ...] = ()
    latest: Cycle | None = None  # en marche, ou arrêté et à confirmer : bornes provisoires
    state: Literal["running", "pending"] = "pending"
    since_yesterday: bool = False  # déjà en marche à minuit : parti la veille
    until: datetime | None = None  # instant jusqu'où la maison a été mesurée
    # Énergie de ``latest`` d'après sa seule puissance, pour sa courbe : un compteur qui n'avance
    # que par paliers est en retard sur un cycle en cours, et l'aplatirait.
    power_kwh: float | None = None
    # Parti la veille et fini pour de bon : mesuré entier, pour l'historique seulement.
    nights: tuple[Cycle, ...] = ()


class CycleJournal:
    def __init__(
        self,
        database: sqlite3.Connection,
        raw: RawStores,
        reader: AggregateReader,
    ) -> None:
        self._database = database
        self._raw = raw
        self._reader = reader

    @property
    def zone(self) -> ZoneInfo:
        return self._raw.zone

    def _recorded(
        self, key: str, first: date, last: date, table: str = "appliance_days"
    ) -> dict[date, str]:
        rows = self._database.execute(
            f"SELECT day, source FROM {table} WHERE device_key = ? AND day BETWEEN ? AND ?",
            (key, first.isoformat(), last.isoformat()),
        )
        return {date.fromisoformat(day): source for day, source in rows}

    def record(self, appliance: Appliance, days: Sequence[date]) -> None:
        """Inscrit les journées absentes du journal (ou connues seulement au quart d'heure alors
        que le brut est là) ; ne touche à aucune autre."""
        if not days:
            return
        zone = self._raw.zone
        raw_days = self._raw.days()
        complete_raw = set(raw_days[1:])  # la première journée du brut est partielle
        known = self._recorded(appliance.key, min(days), max(days))
        missing = [
            d
            for d in days
            if known.get(d) != RAW and (known.get(d) != QUARTERS or d in complete_raw)
        ]
        if not missing:
            return
        rows = []
        quarter_days = [d for d in missing if d not in complete_raw]
        if quarter_days:
            start, end = _bounds(min(quarter_days), zone)[0], _bounds(max(quarter_days), zone)[1]
            power, counter = quarter_observations(self._reader, appliance, start, end)
            measured = {t.astimezone(zone).date() for t, _ in power}
            for day in quarter_days:
                if day not in measured:
                    continue  # aucune mesure : inconnue, pas sans cycle
                low, high = _bounds(day, zone)
                rows.append((day, QUARTERS, self._measure(appliance, power, counter, low, high)))
        for day in missing:
            if day in complete_raw:
                low, high = _bounds(day, zone)
                power, counter = _raw_observations(self._raw, appliance, low, high)
                state = self._power_before(appliance, low)
                if state is not None:
                    power.insert(0, (low - timedelta(seconds=1), state))
                rows.append((day, RAW, self._measure(appliance, power, counter, low, high)))
        self._write(appliance, rows)

    def record_nights(self, appliance: Appliance, today: date) -> None:
        """Inscrit au besoin les cycles qui passaient minuit, les ``PROFILE_DAYS`` derniers jours :
        une fois leurs deux journées complètes, sur le brut s'il est là, sinon sur les quarts
        d'heure. D'ici là, ``under_way`` donne celui de la nuit passée. Sans mesure des deux
        côtés de minuit, rien n'est inscrit : l'historique garde ses heures (``night_cycles``)."""
        days = [today - timedelta(days=k) for k in range(PROFILE_DAYS, 1, -1)]
        known = self._recorded(appliance.key, days[0], days[-1], "appliance_nights")
        raw = set(self._raw.days()[1:])
        fine = {d for d in days if d in raw and d + timedelta(days=1) in raw}
        missing = [
            d for d in days if known.get(d) != RAW and (known.get(d) != QUARTERS or d in fine)
        ]
        if not missing:
            return
        zone, rows = self._raw.zone, []
        coarse = [d for d in missing if d not in fine]
        if coarse:
            start = _bounds(coarse[0], zone)[0]
            end = _bounds(coarse[-1] + timedelta(days=1), zone)[1]
            power, counter = quarter_observations(self._reader, appliance, start, end)
            seen = {t.astimezone(zone).date() for t, _ in power}
            for day in coarse:
                if day in seen and day + timedelta(days=1) in seen:
                    rows.append((day, QUARTERS, self._crossing(appliance, power, counter, day)))
        for day in missing:
            if day in fine:
                low, high = _bounds(day, zone)[0], _bounds(day + timedelta(days=1), zone)[1]
                power, counter = _raw_observations(self._raw, appliance, low, high)
                state = self._power_before(appliance, low)
                if state is not None:
                    power.insert(0, (low - timedelta(seconds=1), state))
                rows.append((day, RAW, self._crossing(appliance, power, counter, day)))
        self._write(appliance, rows, "appliance_nights")

    def _crossing(
        self,
        appliance: Appliance,
        power: list[Observation],
        counter: list[Observation],
        day: date,
    ) -> list[Cycle]:
        """Cycle parti le jour ``day`` et fini le lendemain, mesuré comme ceux d'une journée. Celui
        dont le départ ou la fin sort de ces deux jours n'est pas entier : écarté."""
        zone = self._raw.zone
        low, midnight = _bounds(day, zone)
        high = _bounds(day + timedelta(days=1), zone)[1]
        found = self._measure(appliance, power, counter, low, high)
        return [c for c in found if c.start < midnight <= c.end]

    def nights(self, appliance: Appliance) -> list[Cycle]:
        """Cycles inscrits qui passent minuit, pour l'historique (``cycle_history``)."""
        rows = self._database.execute(
            "SELECT cycles FROM appliance_nights WHERE device_key = ? AND cycles != '[]' "
            "ORDER BY day",
            (appliance.key,),
        )
        return self._separated_nights(appliance, [c for (text,) in rows for c in _decode(text)])

    def _separated_nights(self, appliance: Appliance, cycles: Sequence[Cycle]) -> list[Cycle]:
        """Leurs charges enchaînées séparées d'après l'habitude, comme les autres cycles."""
        habit = self.habits(appliance) if cycles else None
        return [
            replace(load, night=True)
            for cycle in cycles
            for load in (separate(cycle, habit(cycle.start)).cycles if habit else (cycle,))
        ]

    def _write(
        self,
        appliance: Appliance,
        rows: Sequence[tuple[date, str, list[Cycle]]],
        table: str = "appliance_days",
    ) -> None:
        if not rows:
            return
        with self._database:
            self._database.executemany(
                f"INSERT INTO {table} VALUES (?, ?, ?, ?) ON CONFLICT(device_key, day) "
                "DO UPDATE SET source = excluded.source, cycles = excluded.cycles",
                [(appliance.key, day.isoformat(), source, _encode(c)) for day, source, c in rows],
            )

    def record_recent(self, appliance: Appliance, today: date) -> None:
        """Inscrit au besoin les ``PROFILE_DAYS`` derniers jours complets."""
        self.record(appliance, [today - timedelta(days=k) for k in range(PROFILE_DAYS, 0, -1)])

    def complete(self, appliance: Appliance, first: date, last: date) -> None:
        """Inscrit les journées de ``first`` à ``last`` que le journal ne connaît pas : sur les
        quarts d'heure s'ils sont encore gardés, sinon sur les heures du compteur. Les autres
        journées ne changent pas, sauf une journée vide à refaire (``RECHECK``)."""
        known = self._recorded(appliance.key, first, last)
        empty = {
            date.fromisoformat(row[0])
            for row in self._database.execute(
                "SELECT day FROM appliance_days WHERE device_key = ? AND source = ? "
                "AND cycles = '[]'",
                (appliance.key, RECHECK),
            )
        }
        span = [first + timedelta(days=k) for k in range((last - first).days + 1)]
        missing = [day for day in span if day not in known or day in empty]
        if not missing:
            return
        self.record(appliance, missing)
        recorded = self._recorded(appliance.key, first, last)
        missing = [day for day in missing if recorded.get(day, RECHECK) == RECHECK]
        if not missing or not appliance.counter:
            return
        zone = self._raw.zone
        low, high = _bounds(min(missing), zone)[0], _bounds(max(missing), zone)[1]
        hours = hour_energies(self._reader, appliance, low - HOUR_STEP, high + timedelta(days=1))
        counts: dict[date, int] = defaultdict(int)
        for moment in hours:
            counts[moment.astimezone(zone).date()] += 1
        found: dict[date, list[Cycle]] = defaultdict(list)
        for cycle in cycles_of_hours(hours):
            found[cycle.start.astimezone(zone).date()].append(cycle)
        self._write(
            appliance,
            [(day, HOURS, found.get(day, [])) for day in missing if counts[day] >= HOURS_KNOWN],
        )

    def known_days(self, appliance: Appliance) -> dict[date, str]:
        """Journées connues et leur source ; une journée absente est inconnue."""
        return self._recorded(appliance.key, date(1970, 1, 1), date(9999, 12, 31))

    def _power_before(self, appliance: Appliance, low: datetime) -> float | None:
        """Puissance à l'entrée de la journée : celle du dernier quart d'heure de la veille,
        où l'agrégation reporte la valeur tenue. Une prise n'envoie rien tant que sa puissance
        ne change pas : le brut de la journée commence alors au démarrage du cycle, que
        ``_measure`` prenait pour un cycle déjà en marche à minuit et écartait (chauffe-eau
        lancé sept fois en 30 jours, deux cycles au journal, 20/11/2026). ``None`` sans
        agrégat : rien n'est supposé."""
        for entity_id, _ in appliance.power[:1]:
            found = self._reader.read(entity_id, QUARTER, low - QUARTER_STEP, low)
            for aggregate in reversed(found):
                value = aggregate.last if aggregate.last is not None else aggregate.mean
                if value is not None:
                    return value
        return None

    @staticmethod
    def _measure(
        appliance: Appliance,
        power: list[Observation],
        counter: list[Observation],
        low: datetime,
        high: datetime,
    ) -> list[Cycle]:
        day_power = [(t, v) for t, v in power if low <= t < high]
        before = [(t, v) for t, v in power if t < low]
        if before:  # état au début de la journée : le dernier relevé de la veille
            day_power.insert(0, (low, before[-1][1]))
        day_counter = [(t, v) for t, v in counter if t < high + timedelta(hours=1)]
        return measure_cycles(appliance.kind, day_power, day_counter, high, window_start=low)

    def habits(self, appliance: Appliance) -> Callable[[datetime], Habit | None]:
        """Charge ordinaire de l'équipement au moment d'un cycle : d'après les cycles des mois
        voisins (``HABIT_BEFORE``, ``HABIT_AFTER``), la même pour tous les écrans. Passé le mois
        suivant, elle ne change plus : un cycle ancien ne se coupe pas autrement parce que
        l'équipement a vieilli, été remplacé ou changé de programme."""
        rows = self._database.execute(
            "SELECT cycles FROM appliance_days WHERE device_key = ? AND source != ? ORDER BY day",
            (appliance.key, HOURS),
        )
        known = list(significant([cycle for (text,) in rows for cycle in _decode(text)]))
        zone = self._raw.zone
        months = [_month(c.start.astimezone(zone)) for c in known]
        found: dict[int, Habit | None] = {}

        def at(moment: datetime) -> Habit | None:
            month = _month(moment.astimezone(zone))
            if month not in found:
                first = bisect_left(months, month - HABIT_BEFORE)
                last = bisect_right(months, month + HABIT_AFTER)
                last = max(last, min(len(known), first + HABIT_CYCLES))
                first = max(0, min(first, last - HABIT_CYCLES))
                found[month] = habit_of(known[first:last])
            return found[month]

        return at

    def cycles(self, appliance: Appliance, first: date, last: date) -> list[Cycle]:
        """Cycles du journal, les charges enchaînées séparées (``segmentation``). Le journal
        lui-même garde ce qui a été mesuré : la séparation est refaite à chaque lecture."""
        recorded = self.recorded_cycles(appliance, first, last)
        habit = self.habits(appliance) if recorded else None
        return [
            load
            for cycle in recorded
            for load in (separate(cycle, habit(cycle.start)).cycles if habit else (cycle,))
        ]

    def recorded_cycles(self, appliance: Appliance, first: date, last: date) -> list[Cycle]:
        """Cycles tels que mesurés, sans séparation ni ceux reconstruits sur les heures."""
        rows = self._database.execute(
            "SELECT cycles FROM appliance_days WHERE device_key = ? AND source != ? "
            "AND day BETWEEN ? AND ? ORDER BY day",
            (appliance.key, HOURS, first.isoformat(), last.isoformat()),
        )
        return [cycle for (text,) in rows for cycle in _decode(text)]

    def hourly_cycles(self, appliance: Appliance, first: date, last: date) -> list[Cycle]:
        """Cycles reconstruits sur les heures, pour l'historique (``cycle_history``)."""
        rows = self._database.execute(
            "SELECT cycles FROM appliance_days WHERE device_key = ? AND source = ? "
            "AND day BETWEEN ? AND ? ORDER BY day",
            (appliance.key, HOURS, first.isoformat(), last.isoformat()),
        )
        return [replace(cycle, hourly=True) for (text,) in rows for cycle in _decode(text)]

    def night_cycles(
        self, appliance: Appliance, first: date, last: date, detailed: Sequence[Cycle]
    ) -> list[Cycle]:
        """Cycles coupés par minuit, que la mesure d'une journée écarte (``_measure``) : relus
        sur les heures du compteur, pour l'historique seulement, comptés le jour de leur départ.
        Aucun n'est ajouté là où ``detailed`` (cycles mesurés) connaît déjà une marche, ni tant
        que l'heure qui le suit n'est pas mesurée : il tourne peut-être encore."""
        sources = self._recorded(appliance.key, first, last)
        days = [day for day, source in sources.items() if source != HOURS]
        if not days or not appliance.counter:
            return []
        zone = self._raw.zone
        low, high = _bounds(min(days), zone)[0], _bounds(max(days), zone)[1]
        hours = hour_energies(self._reader, appliance, low, high + timedelta(days=1))
        measured = sorted(detailed, key=lambda c: c.start)
        ends = [c.end for c in measured]  # dans le même ordre : deux cycles ne se croisent pas
        wanted, found = set(days), []
        for cycle in cycles_of_hours(hours):
            start, end = cycle.start.astimezone(zone), cycle.end.astimezone(zone)
            if start.date() not in wanted or cycle.end.astimezone(UTC) not in hours:
                continue
            if start.date() == end.date() and start.time() != time():
                continue  # ne touche pas minuit : la mesure de la journée fait foi
            after = bisect_right(ends, cycle.start)
            if after == len(measured) or measured[after].start >= cycle.end:
                found.append(replace(cycle, hourly=True))
        return found

    def under_way(
        self, appliance: Appliance, now: datetime, ended: datetime | None = None
    ) -> "DayUnderWay":
        """Cycles de la journée en cours, mesurés comme elle le sera une fois complète (mêmes
        relevés, même règle : l'inscription de la nuit donne les mêmes). Rien n'est inscrit.

        Un cycle arrêté n'est rendu qu'après la fenêtre de fusion de l'équipement : avant, une
        reprise le continuerait. Une coupure courte (``_briefly_paused``) le laisse en marche.
        ``ended`` : fin confirmée par l'utilisateur (« Fait »), qui en dispense. ``now`` : instant
        jusqu'où la maison a été mesurée ; pendant une coupure, rien ne prouve qu'il n'a pas
        repris."""
        rules = RULES.get(appliance.kind, DEFAULT_RULES)
        zone = self._raw.zone
        low = datetime.combine(now.astimezone(zone).date(), time(), zone)
        counters = [iri for _, iri in appliance.counter[:1]]
        read = self._raw.readings_of([iri for _, iri in appliance.power] + counters, low, now)
        power = sorted(point for _, iri in appliance.power for point in read[iri])
        counter = [point for iri in counters for point in read[iri]]
        if not power:
            iris = [iri for _, iri in appliance.power]
            before = self._raw.readings_of(iris, low - HELD_OVER_MIDNIGHT, low)
            yesterday = [point for iri in iris for point in before[iri]]
            power = held_over_midnight(yesterday, low, now, rules.threshold_w)
            if not power:
                return DayUnderWay()
        elif (state := self._power_before(appliance, low)) is not None:
            power.insert(0, (low, state))
        activity = activity_segments(power, now, rules.threshold_w, rules.merge_min, PARASITIC_KWH)
        if not activity:
            return DayUnderWay()
        since_yesterday = power[0][1] >= rules.threshold_w  # comme ``measure_cycles``
        nights: tuple[Cycle, ...] = ()
        if since_yesterday:
            nights = self._last_night(appliance, activity[0], low, now, rules.merge_min, ended)
        latest = activity[-1]
        latest = replace(
            latest,
            shape=cycle_shape(power, latest.start, latest.end),
            pauses=pauses_of(power, latest, rules.threshold_w),
        )
        alone = since_yesterday and len(activity) == 1
        power_kwh = latest.energy_kwh
        if alone:
            latest, whole = self._across_midnight(appliance, latest, low, now)
            power_kwh = latest.energy_kwh
            if whole:
                latest = apply_counter([latest], whole)[0]
        found = self._measure(appliance, power, counter, low, now)
        habit = self.habits(appliance)(now) if found else None
        cycles = [
            load
            for cycle in found
            for load in (separate(cycle, habit).cycles if habit is not None else (cycle,))
        ]
        if latest.running:
            if habit is None and not alone:
                habit = self.habits(appliance)(now)
            if habit is not None and not alone:  # la charge en cours, pas celle qui la précède
                latest = separate(latest, habit).cycles[-1]
                power_kwh = latest.energy_kwh
            running = latest
            if counter and not alone:  # parti la veille : déjà lu au compteur
                running = apply_counter([latest], counter)[0]
            return DayUnderWay(tuple(cycles), running, "running", alone, now, power_kwh, nights)
        if _confirmed(latest, ended) or now - latest.end > timedelta(minutes=rules.merge_min):
            # Parti la veille : mesuré entier, il n'attend plus rien ; sinon, ses heures.
            kept = latest if alone and not nights else None
            return DayUnderWay(tuple(cycles), kept, "pending", alone, now, nights=nights)
        waiting = latest if alone or not cycles else cycles.pop()
        if _briefly_paused(waiting, now):
            # Une des charges de l'activité seulement : la courbe suit alors sa propre énergie.
            own_kwh = power_kwh if waiting.start == latest.start else None
            waiting = replace(waiting, running=True)
            return DayUnderWay(tuple(cycles), waiting, "running", alone, now, own_kwh, nights)
        return DayUnderWay(tuple(cycles), waiting, "pending", alone, now, nights=nights)

    def _last_night(
        self,
        appliance: Appliance,
        first: Cycle,
        low: datetime,
        now: datetime,
        merge_min: float,
        ended: datetime | None,
    ) -> tuple[Cycle, ...]:
        """Le cycle de la nuit passée (``first`` : sa part d'aujourd'hui), entier, une fois sa fin
        établie. Rien si son départ n'est plus gardé."""
        if first.running:
            return ()
        if now - first.end <= timedelta(minutes=merge_min) and not _confirmed(first, ended):
            return ()
        whole, counter = self._across_midnight(appliance, first, low, now)
        if whole.start >= low:
            return ()
        if counter:
            whole = apply_counter([whole], counter)[0]
        return tuple(self._separated_nights(appliance, [whole]))

    def _across_midnight(
        self, appliance: Appliance, latest: Cycle, low: datetime, now: datetime
    ) -> tuple[Cycle, list[tuple[datetime, float]]]:
        """Le cycle déjà en marche à minuit (``low``), depuis son vrai départ la veille, et les
        relevés de son compteur. Tel quel si la veille n'est plus gardée."""
        rules = RULES.get(appliance.kind, DEFAULT_RULES)
        counters = [iri for _, iri in appliance.counter[:1]]
        read = self._raw.readings_of(
            [iri for _, iri in appliance.power] + counters, low - timedelta(days=1), now
        )
        power = sorted(point for _, iri in appliance.power for point in read[iri])
        activity = activity_segments(power, now, rules.threshold_w, rules.merge_min, PARASITIC_KWH)
        whole = next((c for c in activity if c.start < low and c.end >= latest.end), None)
        if whole is None:
            return latest, []
        counter = [point for iri in counters for point in read[iri]]
        whole = replace(
            whole,
            shape=cycle_shape(power, whole.start, whole.end),
            pauses=pauses_of(power, whole, rules.threshold_w),
        )
        return whole, counter

    def profile(self, appliance: Appliance, today: date) -> Profile:
        """Profil de cycle sur les 30 derniers jours complets (journal complété au besoin)."""
        days = [today - timedelta(days=k) for k in range(PROFILE_DAYS, 0, -1)]
        self.record(appliance, days)
        return profile_from_cycles(self.cycles(appliance, days[0], days[-1]))

    def measured(self, appliance: Appliance, today: date) -> list[Cycle]:
        """Tous les cycles du journal sur la fenêtre du profil, retenus ou non par lui."""
        days = [today - timedelta(days=k) for k in range(PROFILE_DAYS, 0, -1)]
        self.record(appliance, days)
        return self.cycles(appliance, days[0], days[-1])

    def last_cycle_day(self, appliance: Appliance, today: date) -> date | None:
        """Jour (local) du dernier cycle réel avant aujourd'hui, sur les 30 derniers jours."""
        days = [today - timedelta(days=k) for k in range(PROFILE_DAYS, 0, -1)]
        self.record(appliance, days)
        found = self.cycles(appliance, days[0], days[-1])
        zone = self._raw.zone
        return max((c.start.astimezone(zone).date() for c in found), default=None)

    def sources(self, appliance: Appliance, today: date) -> dict[str, int]:
        first = today - timedelta(days=PROFILE_DAYS)
        counts: dict[str, int] = defaultdict(int)
        for source in self._recorded(appliance.key, first, today - timedelta(days=1)).values():
            counts[source] += 1
        return dict(counts)


def _month(moment: datetime) -> int:
    return moment.year * 12 + moment.month


def separated_actual(
    content: Mapping[str, Any],
    journal: CycleJournal,
    model: HomeModel,
    configuration: Configuration | None,
    day: date,
) -> dict[str, Any]:
    """Plan archivé d'un jour passé, ses cycles réels tels que le journal les sépare aujourd'hui.
    L'archive n'est pas réécrite : elle garde ce qui était mesuré ce jour-là, la correction se
    fait à la lecture, comme pour le journal. Un cycle que le journal ne connaît pas (coupé par
    minuit) reste celui de l'archive."""
    actual = content.get("donnees_reelles_cache")
    if not isinstance(actual, Mapping) or not isinstance(actual.get(DRAWN), Mapping):
        return dict(content)
    zone, near = journal.zone, timedelta(minutes=2)
    drawn = dict(actual[DRAWN])
    for appliance in cycle_appliances(model, configuration):
        segments = drawn.get(appliance.name)
        loads = journal.cycles(appliance, day, day) if segments else []
        if not segments or not loads:
            continue
        shown: list[Any] = []
        for segment in segments:
            start = datetime.fromisoformat(segment["debut_iso"])
            end = datetime.fromisoformat(segment["fin_iso"])
            inside = [c for c in loads if start - near <= c.start and c.end <= end + near]
            if len(inside) < 2 and not (inside and end - inside[0].end > near):
                shown.append(segment)
                continue
            shown += [
                {
                    "debut_iso": c.start.astimezone(zone).isoformat(),
                    "fin_iso": c.end.astimezone(zone).isoformat(),
                    "energie_kwh": round(c.energy_kwh, 3),
                }
                for c in inside
            ]
        drawn[appliance.name] = shown
    return {**content, "donnees_reelles_cache": {**actual, DRAWN: drawn}}


def begun_the_day_before(
    journal: CycleJournal,
    model: HomeModel,
    configuration: Configuration | None,
    day: date,
) -> dict[str, dict[str, Any]]:
    """Cycles entiers partis la veille de ``day``, un jour passé, et finis ce jour-là, par
    équipement, au format des mesures d'un plan : la vue Hier disait « 0h01 à 2h04, 1,6 kWh »
    pour un chauffe-eau parti la veille à 22 h (30/12/2026). Le plan de l'avant-veille n'est plus
    gardé : ils sont relus dans l'historique."""
    zone, found = journal.zone, {}
    for appliance in cycle_appliances(model, configuration):
        for cycle in journal.nights(appliance):
            start, end = cycle.start.astimezone(zone), cycle.end.astimezone(zone)
            if start.date() == day - timedelta(days=1) and end.date() == day:
                found[appliance.name] = {
                    "debut_iso": start.isoformat(),
                    "fin_iso": end.isoformat(),
                    "entier_kwh": round(cycle.energy_kwh, 3),
                }
    return found


def _confirmed(cycle: Cycle, ended: datetime | None) -> bool:
    """La fin confirmée est celle de ce cycle : il s'est arrêté avant elle, ou presque. Reparti
    ensuite, il retrouve l'attente ordinaire à sa pause suivante."""
    return ended is not None and cycle.start <= ended and cycle.end <= ended + ENDED_MARGIN


def _briefly_paused(cycle: Cycle, now: datetime) -> bool:
    """Sous le seuil depuis ``SHORT_GAP_MIN`` minutes au plus : une coupure courte, pas encore un
    arrêt. Un lave-linge s'arrête quelques dizaines de secondes entre deux brassages ; un seul
    relevé sous 15 W le disait « vient de s'arrêter » (constaté le 29/12/2026)."""
    return now - cycle.end <= timedelta(minutes=SHORT_GAP_MIN)


def _paused_as_running(
    cycles: list[Cycle], now: datetime, merge_min: float, ended: datetime | None = None
) -> list[Cycle]:
    """Dernier cycle encore « en marche » s'il est en pause depuis moins que la fenêtre de
    fusion de l'équipement : un programme marque des pauses sous le seuil (trempage, entre deux
    phases) et une reprise serait fusionnée au même cycle. Sans cela, un relevé tombé dans une
    pause donnait un cycle fini à l'heure du calcul. Sa fin confirmée par l'utilisateur
    (``ended``, « Fait »), il n'y a plus rien à attendre."""
    if cycles and _confirmed(cycles[-1], ended):
        return cycles
    if not cycles or cycles[-1].running or now - cycles[-1].end > timedelta(minutes=merge_min):
        return cycles
    return [*cycles[:-1], replace(cycles[-1], running=True)]


def _later_launches(declared: Mapping[str, datetime] | None, name: str) -> list[datetime]:
    """Instants où l'utilisateur a déclaré lancé (« C'est lancé ») un cycle de l'équipement
    ``name`` qui n'est pas son premier de la journée (« Sèche-linge #2 »)."""
    found = []
    for cycle, moment in (declared or {}).items():
        device, _, rank = cycle.rpartition(" #")
        if device and rank.isdigit() and int(rank) >= 2 and task_key(device) == task_key(name):
            found.append(moment)
    return found


def real_cycles(
    model: HomeModel,
    raw: RawStores,
    now: datetime,
    configuration: Configuration | None = None,
    day: date | None = None,
    declared: Mapping[str, datetime] | None = None,
    journal: CycleJournal | None = None,
    ended: Mapping[str, datetime] | None = None,
) -> dict[str, tuple[Segment, ...]]:
    """Cycles réels du jour (depuis minuit, heure locale) par équipement, sur le brut : mêmes
    règles que la v1 (``donnees_reelles_du_jour``), compteur relu depuis la veille. Instants en
    heure locale de la maison : le calcul en tire l'heure et la minute du démarrage réel.
    ``day`` : la journée à lire quand ``now`` est sa fin (minuit du lendemain, à l'archivage
    de la veille) ; sans lui, minuit tombait sur le lendemain et la veille n'avait aucun
    cycle (« aucun cycle » dans la vue Hier pour un appareil pourtant lancé).

    ``declared`` : lancements déclarés du jour (``declared.moments``, identité du cycle →
    instant). Une seconde charge lancée juste derrière la première est mesurée avec elle comme
    une seule activité (pause plus courte que la fenêtre de fusion) : le second cycle demandé
    restait à lancer, replanifié d'heure en heure, alors qu'il tournait (constaté le
    20/11/2026). Rien dans les mesures ne dit qu'il y a deux charges ; le « C'est lancé » du
    second cycle le dit : l'activité est coupée à la pause mesurée juste avant
    (``appliances.split_at``). ``journal`` : l'habitude de l'équipement, qui permet de les
    reconnaître sans déclaration (``segmentation``). ``ended`` : fins confirmées du jour, par
    équipement (``ended.moments``) ; elles ne changent ni les bornes ni l'énergie d'un cycle."""
    zone = raw.zone
    midnight = datetime.combine(day or now.astimezone(zone).date(), time(), zone)
    found: dict[str, tuple[Segment, ...]] = {}
    for appliance in cycle_appliances(model, configuration):
        power, _ = _raw_observations(raw, appliance, midnight, now)
        rules = RULES.get(appliance.kind)
        if rules is not None and not power:
            before, _ = _raw_observations(raw, appliance, midnight - HELD_OVER_MIDNIGHT, midnight)
            power = held_over_midnight(before, midnight, now, rules.threshold_w)
        if rules is None or not power:
            found[appliance.name] = ()
            continue
        cycles = activity_segments(power, now, rules.threshold_w, rules.merge_min, PARASITIC_KWH)
        cycles = split_at(
            cycles, _later_launches(declared, appliance.name), power, rules.threshold_w
        )
        habit = journal.habits(appliance)(now) if journal is not None and cycles else None
        if habit is not None:
            points = sorted(power)
            cycles = [
                load
                for c in cycles
                for load in separate(
                    replace(
                        c,
                        shape=cycle_shape(points, c.start, c.end),
                        pauses=pauses_of(points, c, rules.threshold_w),
                    ),
                    habit,
                ).cycles
            ]
        if cycles and appliance.counter:
            _, counter = _raw_observations(raw, appliance, midnight - timedelta(days=1), now)
            cycles = apply_counter(cycles, counter)
        stopped = bool(cycles) and not cycles[-1].running and not _briefly_paused(cycles[-1], now)
        cycles = _paused_as_running(cycles, now, rules.merge_min, (ended or {}).get(appliance.name))
        found[appliance.name] = tuple(
            Segment(
                c.start.astimezone(zone),
                c.end.astimezone(zone),
                round(c.energy_kwh, 3),
                c.running,
                stopped and c.running,
            )
            for c in cycles
        )
    return found


def cycles_summary(
    cycles: Sequence[Cycle], profile: Profile, zone: ZoneInfo
) -> list[dict[str, Any]]:
    """Cycles mesurés d'un équipement, pour le diagnostic : début (heure de la maison), durée,
    énergie, et si le profil le retient. Le profil ne dit que le nombre de cycles retenus : un
    appareil lancé plusieurs fois restait « insuffisant » sans qu'on voie pourquoi (20/11/2026).
    Les cycles coupés par minuit n'y sont pas : le journal les écarte à la mesure."""
    kept = {(c.start, c.end) for c in profile.cycles}
    return [
        {
            "start": c.start.astimezone(zone).isoformat(timespec="minutes"),
            "minutes": round(c.minutes),
            "energy_kwh": round(c.energy_kwh, 3),
            "from_counter": c.from_counter,
            "kept": (c.start, c.end) in kept,
            "split": c.split,
            "uncertain": c.uncertain,
        }
        for c in cycles
    ]


def profile_summary(profile: Profile) -> dict[str, Any]:
    return {
        "ok": profile.ok,
        "cycles": len(profile.cycles),
        "energy_kwh": profile.energy_kwh,
        "duration_min": profile.duration_min,
        "shape": profile.shape,
    }
