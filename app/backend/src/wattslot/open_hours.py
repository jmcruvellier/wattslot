"""Heures d'un jour pas encore closes : ce que les capteurs y ont déjà mesuré.

L'agrégation n'écrit une heure qu'une fois finie. Le bilan du jour donnait donc à l'heure entamée
les seules valeurs du plan, et les courbes passaient au pointillé à la dernière heure pleine :
jusqu'à une heure de retard, alors que les relevés étaient déjà là (28/12/2026).

Ici, les mêmes compteurs que l'historique, lus dans le brut puis prolongés par les relevés gardés
en mémoire (``instant.Recent``) : rien n'est demandé à Home Assistant, ni écrit, ni recalculé.
C'est la même grandeur que celle des heures closes, une énergie comptée, et non une puissance de
l'instant : la courbe garde son échelle et son lissage.

Ces valeurs sont provisoires : elles ne servent qu'au dessin. Les bilans, les coûts et les
statistiques ne comptent toujours que les heures closes.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from itertools import pairwise
from statistics import median
from zoneinfo import ZoneInfo

from pydantic import BaseModel

from wattslot import home_model
from wattslot.aggregation import CounterState
from wattslot.configuration import Configuration, battery_line
from wattslot.daylight import night_at
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import LINES, HomeDevice, HomeModel, sensor_iri
from wattslot.instant import Recent
from wattslot.storage.raw import RawStores

HOUR = timedelta(hours=1)
# Une moyenne plus courte suivrait les pas du compteur : au début d'une heure, elle porte sur le
# quart d'heure écoulé.
SHORTEST = timedelta(minutes=15)
LOOK_BACK = timedelta(days=1)  # relevé d'avant : le point de départ d'un compteur
QUIET_KW = (
    0.05  # énergie peut-être en attente au compteur : en dessous, son silence vaut une mesure
)
COARSE_KW = 0.1  # un pas de compteur sur la durée lue
SLICE = timedelta(minutes=1)
STEPS = 6  # derniers pas, pour son rythme

Point = tuple[datetime, float]

SIGNS: dict[Role, tuple[str, int]] = {
    Role.ENERGY_PRODUCED: ("production", 1),
    Role.ENERGY_IMPORTED: ("bought", 1),
    Role.ENERGY_EXPORTED: ("sold", -1),
    Role.ENERGY_CHARGED: ("charged", -1),
    Role.ENERGY_DISCHARGED: ("discharged", 1),
}


class OpenMean(BaseModel):
    """Part mesurée d'une heure, en heures du jour."""

    kwh: float  # depuis le début de l'heure
    kw: float  # puissance moyenne, posée à ``at``
    at: float
    last_kw: float  # dernier quart d'heure, posé à ``until`` : le bout du trait est mesuré aussi
    until: float


class OpenLevel(BaseModel):
    percent: float
    until: float


class OpenHour(BaseModel):
    hour: int
    production: OpenMean | None = None
    consumption: OpenMean | None = None
    bought: OpenMean | None = None
    sold: OpenMean | None = None
    soc: OpenLevel | None = None


class BatteryLevels(BaseModel):
    """Niveaux mesurés d'une batterie, ou d'un groupe (``phase`` seule), pas encore dans le plan."""

    key: str | None = None
    phase: int | None = None
    hours: dict[int, float] = {}  # heures closes, à leur fin
    now: OpenLevel | None = None


@dataclass(frozen=True)
class Counter:
    """Avance d'un compteur, chaque pas réparti depuis le relevé d'avant."""

    steps: tuple[tuple[datetime, datetime, float], ...]
    known: datetime  # premier relevé : rien n'est mesuré avant
    heard: datetime  # jusqu'où il a parlé, ou la maison pour lui

    def between(self, start: datetime, end: datetime) -> float:
        total = 0.0
        for earlier, moment, kwh in self.steps:
            shared = (min(moment, end) - max(earlier, start)) / (moment - earlier)
            if shared > 0:
                total += kwh * shared
        return total

    def until(self, start: datetime) -> datetime:
        """Fin de ce qui est mesuré. Home Assistant ne renvoie pas une valeur inchangée : après
        le dernier pas, l'énergie peut être nulle ou attendre le pas suivant."""
        rises = [step for step in self.steps if step[2] > 0][-STEPS:]
        if not rises:
            return self.heard
        # Après un long repos (index des heures creuses à 22 h), son rythme est celui d'après : le
        # pas de la reprise, réparti sur 16 heures, le faisait croire presque arrêté, et l'attente
        # du pas suivant se lisait comme une maison à 0 W (29/12/2026).
        rests = [i for i, (earlier, moment, _) in enumerate(rises) if moment - earlier > HOUR]
        if rests and rests[-1] < len(rises) - 1:
            rises = rises[rests[-1] + 1 :]
        last = rises[-1][1]
        silence = self.heard - last
        length = max(SHORTEST, self.heard - start)
        pace = sum(kwh for *_, kwh in rises) / ((last - rises[0][0]) / HOUR)
        # Sur un quart d'heure, comme le bout du trait : rapportée à l'heure entamée, l'attente d'un
        # gros pas passait inaperçue et ce bout fléchissait.
        pending = pace * (min(silence, SHORTEST) / SHORTEST)
        if pending <= QUIET_KW or silence >= HOUR:
            return self.heard
        usual = median((moment - earlier) / HOUR for earlier, moment, _ in rises)
        if silence / HOUR <= 2 * usual:
            return last
        grain = min(kwh for *_, kwh in rises)
        return self.heard if grain / (length / HOUR) <= COARSE_KW else last

    def last_rise(self) -> float:
        """Énergie de son dernier pas."""
        return next((kwh for *_, kwh in reversed(self.steps) if kwh > 0), 0.0)

    def over(self, start: datetime, end: datetime) -> "Counter":
        """Les seuls pas qui touchent [start, end]."""
        steps = tuple(step for step in self.steps if step[1] > start and step[0] < end)
        return Counter(steps, self.known, self.heard)


def counter_of(points: Sequence[Point], heard: datetime) -> Counter | None:
    """Mêmes règles que les agrégats : remise à zéro, coupure et saut d'index."""
    if not points:
        return None
    first = points[0]
    state = CounterState(first[1], last=first[0])
    steps = []
    for (before, _), (moment, value) in pairwise(points):
        earlier = state.last_counted or before
        kwh = state.step(moment, value)
        if kwh and moment > earlier:
            steps.append((earlier, moment, kwh))
    return Counter(tuple(steps), first[0], heard)


def _take_turns(group: Sequence[Counter], other: Counter) -> bool:
    """Index d'un même compteur (heures creuses, heures pleines) : l'un avance pendant que l'autre
    se repose. Deux phases avancent ensemble, et leurs pas s'entremêlent."""
    first = [moment for one in group for _, moment, kwh in one.steps if kwh > 0]
    second = [moment for _, moment, kwh in other.steps if kwh > 0]
    order = sorted([(moment, 0) for moment in first] + [(moment, 1) for moment in second])
    turns = sum(before[1] != after[1] for before, after in pairwise(order))
    return turns <= min(len(first), len(second))


@dataclass(frozen=True)
class _Step:
    since: datetime
    moment: datetime
    kwh: float
    index: int


def _turned_yesterday(steps: Sequence[_Step], own: _Step) -> bool:
    """La veille, dans l'heure qui suivait, c'est l'autre index qui comptait."""
    day = own.moment - LOOK_BACK
    after = [step for step in steps if day < step.moment <= day + HOUR]
    return any(step.index != own.index for step in after) and not any(
        step.index == own.index and step.moment > day + HOUR / 3 for step in after
    )


def _as_one(group: Sequence[Counter]) -> Counter:
    """Index qui se relaient, comme le seul compteur qu'ils sont : le premier pas de celui qui
    reprend date du dernier pas de l'autre, pas du début de son repos.

    Celui qui s'arrête envoie son reste, plus petit que ses pas et jusqu'à un quart d'heure en
    retard : l'autre compte déjà. Les deux n'en font donc qu'un. 31/12/2026 : le reste de 22 h,
    reçu à 22 h 07, donnait 0,2 kW, puis le premier pas des heures creuses 0,5 kW, pour une maison
    à 0,43 kW."""
    steps: list[_Step] = []
    seen: list[list[float]] = [[] for _ in group]
    rest = False  # le dernier pas est petit : un reste, peut-être
    heard = min(one.heard for one in group)
    rises = [(step, i) for i, one in enumerate(group) for step in one.steps if step[2] > 0]
    for (earlier, moment, kwh), index in sorted(rises, key=lambda item: item[0][1]):
        last = steps[-1] if steps else None
        since = max(earlier, last.moment) if last else earlier
        small = len(seen[index]) > 1 and kwh < 0.9 * median(seen[index][-STEPS:])
        seen[index].append(kwh)
        if last is not None and last.index != index:
            turn = next((i for i in range(len(steps), 0, -1) if steps[i - 1].index == index), 0)
            if small and turn and moment - steps[turn].since <= HOUR:
                # L'autre a compté avant l'arrivée de ce reste, qui se joint à son premier pas.
                first = steps[turn]
                steps[turn] = replace(first, kwh=first.kwh + kwh)
                rest = False
                continue
            if last.moment == moment:  # les deux moitiés du relais ensemble
                steps[-1] = replace(last, kwh=last.kwh + kwh)
                rest = False
                continue
            if rest and moment - last.since <= HOUR:
                steps[-1] = _Step(last.since, moment, last.kwh + kwh, index)
                rest = False
                continue
        steps.append(_Step(since, moment, kwh, index))
        rest = small
    if (
        rest
        and len(steps) > 1
        and heard - steps[-1].since < HOUR
        and (steps[-2].index != steps[-1].index or _turned_yesterday(steps, steps[-1]))
    ):
        # L'autre moitié du relais manque encore : d'ici là, la mesure s'arrête au pas d'avant.
        heard = steps.pop().since
    return Counter(
        tuple((step.since, step.moment, step.kwh) for step in steps),
        max(one.known for one in group),
        heard,
    )


def by_meter(counters: Iterable[Counter]) -> list[Counter]:
    """Compteurs d'achat, les index d'un même compteur réunis."""
    found: list[list[Counter]] = []
    for counter in counters:
        group = next((one for one in found if _take_turns(one, counter)), None)
        if group is None:
            found.append([counter])
        else:
            group.append(counter)
    return [group[0] if len(group) == 1 else _as_one(group) for group in found]


def _joined(raw: Iterable[Point], recent: Iterable[Point]) -> list[Point]:
    return sorted({**dict(raw), **dict(recent)}.items())


@dataclass(frozen=True)
class Sensors:
    """Relevés des capteurs de la maison, du brut et de la mémoire."""

    points: Mapping[str, list[Point]]
    ends: Mapping[str, datetime]

    @classmethod
    def read(
        cls,
        raw: RawStores,
        recent: Recent,
        home: HomeModel,
        start: datetime,
        now: datetime,
        position: tuple[float, float] | None = None,
    ) -> "Sensors | None":
        last = recent.heard()
        if last is None:
            return None
        heard = min(now, last)
        # Onduleur éteint, soleil couché : rien n'est produit, et la maison reste mesurée.
        dark = night_at(heard, position) is True
        asleep = {
            s.entity_id
            for d in home.devices
            if d.kind is DeviceKind.SOLAR and dark
            for s in d.sensors
        }
        iris = {
            s.entity_id: sensor_iri(d.key, s.entity_id)
            for d in home.devices
            if d.kind in (DeviceKind.SOLAR, DeviceKind.GRID, DeviceKind.BATTERY)
            for s in d.sensors
            if s.role in SIGNS or s.role is Role.STATE_OF_CHARGE
        }
        kept = raw.readings_of(sorted(iris.values()), start - LOOK_BACK, now)
        points, ends = {}, {}
        for entity_id, iri in iris.items():
            fresh = [p for p in recent.points(entity_id) if p[0] <= now]
            found = _joined(kept.get(iri, []), fresh)
            if found:
                points[entity_id] = found
                # Capteur indisponible : sa mesure s'arrête à son dernier relevé.
                gone = recent.lost(entity_id) and entity_id not in asleep
                ends[entity_id] = found[-1][0] if gone else heard
        return cls(points, ends)

    def level(
        self, device: HomeDevice, start: datetime, end: datetime
    ) -> tuple[float, datetime] | None:
        """Niveau d'une batterie à la fin de ce qui est mesuré avant ``end``."""
        entity_id = next(
            (s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None
        )
        before = [p for p in self.points.get(entity_id or "", []) if p[0] < end]
        if entity_id is None or not before:
            return None
        until = min(end, self.ends[entity_id])
        return (before[-1][1], until) if until > start else None

    def levels(
        self, devices: Sequence[HomeDevice], start: datetime, end: datetime
    ) -> tuple[float, datetime] | None:
        """Niveau commun, pondéré par la capacité ; rien s'il en manque un, ou une capacité."""
        if not devices or (len(devices) > 1 and not all(d.capacity_kwh for d in devices)):
            return None
        found = [(d.capacity_kwh or 1.0, self.level(d, start, end)) for d in devices]
        known = [(weight, one) for weight, one in found if one is not None]
        if len(known) < len(found):
            return None
        total = sum(weight for weight, _ in known)
        return (
            round(sum(weight * one[0] for weight, one in known) / total, 1),
            min(one[1] for _, one in known),
        )


def _clock(moment: datetime, start: datetime, hour: int) -> float:
    """Heure du jour d'un instant de l'heure qui commence à ``start``."""
    return round(max(0.0, hour + (moment - start) / HOUR), 4)


def open_hours(
    sensors: Sensors,
    home: HomeModel,
    start: datetime,
    end: datetime,
    zone: ZoneInfo,
    limit_kwh: float,
) -> list[OpenHour]:
    """Part mesurée des heures de [start, end), ``start`` étant la fin des heures closes."""
    parts: dict[str, list[tuple[Counter, int]] | None] = {}
    for device in home.devices:
        if device.kind not in (DeviceKind.SOLAR, DeviceKind.GRID, DeviceKind.BATTERY):
            continue
        for sensor in home_model.counted_sensors(device):
            if sensor.role not in SIGNS:
                continue
            name, sign = SIGNS[sensor.role]
            entity_id = sensor.entity_id
            counter = (
                counter_of(sensors.points[entity_id], sensors.ends[entity_id])
                if entity_id in sensors.points
                else None
            )
            own = parts.setdefault(name, [])
            if counter is None:  # un compteur jamais lu : la somme serait fausse
                parts[name] = None
            elif own is not None:
                own.append((counter, sign))
    if bought := parts.get("bought"):
        # 30/12/2026, 22 h 21 : le premier pas des heures creuses, réparti sur leur repos, ne
        # laissait que 0,02 kWh à l'heure entamée.
        parts["bought"] = [(counter, 1) for counter in by_meter(c for c, _ in bought)]
    batteries = [d for d in home.devices if d.kind is DeviceKind.BATTERY]
    # Comme les heures closes : sans mesure du réseau, ou de la batterie, pas de consommation.
    solar = any(d.kind is DeviceKind.SOLAR for d in home.devices)
    whole = (
        None not in parts.values()
        and ("bought" in parts or (solar and "sold" in parts))
        and (not batteries or "charged" in parts or "discharged" in parts)
    )
    everything = [one for own in parts.values() if own for one in own]

    def mean(
        own: Sequence[tuple[Counter, int]] | None,
        begin: datetime,
        hour: int,
        signed: bool,
        stop: datetime | None = None,
    ) -> OpenMean | None:
        if not own:
            return None
        until = min(begin + HOUR, *(counter.until(begin) for counter, _ in own))
        until = min(until, stop or until)
        since = min(begin, until - SHORTEST)
        if until <= begin or any(counter.known > since for counter, _ in own):
            return None

        def total(low: datetime) -> float:
            return sum(c.between(low, until) * (sign if signed else 1) for c, sign in own)

        hours = (until - since) / HOUR
        kw = total(since) / hours
        if abs(kw) > limit_kwh or kw < -QUIET_KW:
            return None  # compteurs incohérents entre eux : rien n'est dit
        quarter = until - SHORTEST
        last = total(quarter) / (SHORTEST / HOUR)
        return OpenMean(
            kwh=round(max(0.0, total(begin)), 3),
            kw=round(max(0.0, kw), 3),
            last_kw=round(max(0.0, last), 3),
            at=_clock(since + (until - since) / 2, begin, hour),
            until=_clock(until, begin, hour),
        )

    def fallen(own: Sequence[tuple[Counter, int]], begin: datetime) -> datetime | None:
        """Quand la maison a semblé s'arrêter d'un coup, alors que l'achat se compte par gros pas :
        une maison ne s'arrête pas, son énergie attend le pas suivant (ou la batterie vient de
        passer la main au réseau). Au bout d'une heure ainsi, la mesure est crue."""
        grain = max((counter.last_rise() for counter, _ in parts.get("bought") or ()), default=0.0)
        if grain / (SHORTEST / HOUR) <= COARSE_KW:
            return None
        until = min(begin + HOUR, *(counter.until(begin) for counter, _ in own))
        near = [(counter.over(until - HOUR - SHORTEST, until), sign) for counter, sign in own]

        def power(low: datetime, high: datetime) -> float:
            return sum(c.between(low, high) * sign for c, sign in near) / ((high - low) / HOUR)

        last = until
        while power(last - SLICE, last) <= COARSE_KW:
            last -= SLICE
            if until - last >= HOUR:
                return None
        return last if last < until and power(last - SHORTEST, last) > 1.5 * COARSE_KW else None

    found = []
    begin = start
    while begin < end:
        hour = begin.astimezone(zone).hour
        level = sensors.levels(batteries, begin, begin + HOUR)
        stop = fallen(everything, begin) if whole else None
        one = OpenHour(
            hour=hour,
            production=mean(parts.get("production"), begin, hour, False),
            consumption=mean(everything if whole else None, begin, hour, True, stop),
            bought=mean(parts.get("bought"), begin, hour, False, stop),
            sold=mean(parts.get("sold"), begin, hour, False),
            soc=OpenLevel(percent=level[0], until=_clock(level[1], begin, hour)) if level else None,
        )
        if one.model_dump(exclude_none=True, exclude={"hour"}):
            found.append(one)
        begin += HOUR
    return found


def battery_groups(
    home: HomeModel, saved: Configuration | None
) -> list[tuple[str | None, int | None, list[HomeDevice]]]:
    """(clé, phase, batteries) de chaque courbe : chaque batterie, puis chaque groupe."""
    batteries = [d for d in home.devices if d.kind is DeviceKind.BATTERY]
    if len(batteries) < 2:
        return []
    groups: dict[int, list[HomeDevice]] = {}
    for device in batteries:
        line = battery_line(home, saved, device)
        groups.setdefault(LINES.index(line) + 1 if line is not None else 0, []).append(device)
    return [
        *((device.key, None, [device]) for device in batteries),
        *((None, phase, devices) for phase, devices in sorted(groups.items())),
    ]
