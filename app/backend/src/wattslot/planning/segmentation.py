"""Cycles consécutifs mesurés comme un seul : reconnus d'après l'habitude de l'équipement.

La détection (``appliances.activity_segments``) réunit deux activités séparées par moins que la
fenêtre de fusion, pour ne pas couper un programme à chaque pause. Deux charges lancées l'une
derrière l'autre y forment donc un seul cycle, d'autant plus que l'appareil fini peut rester
au-dessus du seuil d'arrêt (tambour tournant contre les plis, affichage) : un sèche-linge était
dit en marche 6 h 45 pour deux charges de 2 h 30 (constaté le 27/12/2026).

Aucun seuil propre à un type d'équipement ici : tout vient de ses cycles ordinaires (``Habit``) —
énergie, durée et forme au quart d'heure d'une seule charge. Un cycle bien plus long **et** plus
gourmand qu'une charge est coupé seulement si :

- la puissance chute nettement à l'endroit de la coupure ;
- **chaque** partie a, à elle seule, l'énergie, la durée et la forme d'une charge ordinaire.

Deux programmes **courts** enchaînés n'atteignent pas forcément cette taille (deux lavages rapides
durent comme un lavage ordinaire). Ils sont coupés à une vraie pause si chaque partie ressemble de
près à un cycle que l'équipement a déjà fait **seul** au moins trois fois. Deux moitiés jumelles,
de part et d'autre d'une vraie pause, dans un cycle qui ne ressemble à aucun autre : incertain.

S'il y a un creux mais que les parties ne ressemblent pas à des charges, il reste entier et il est
dit incertain : ni corrigé, ni compté dans l'habitude. Sans creux, c'est un long cycle. Un
équipement dont les cycles varient trop d'une fois à l'autre (chauffe-eau : selon
l'eau tirée) n'a pas de charge ordinaire : rien n'y est coupé ni mis en doute.

**Non destructif** : le journal garde les cycles tels que mesurés ; la séparation est refaite à
chaque lecture, toujours identique pour les mêmes cycles. L'énergie de chaque quart d'heure va à
une seule partie ; celle qui reste entre les charges ou après la dernière est rendue à part
(``Split.outside_kwh``) : la somme est celle de la mesure.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from statistics import median

from wattslot.planning.appliances import Cycle, significant

SLOT_MIN = 15.0
MIN_LOADS = 5  # cycles ordinaires pour connaître une habitude
LONG = 1.6  # durée et énergie, en charges ordinaires : au moins deux charges possibles
LEAST, MOST = 0.55, 1.5  # une charge ordinaire, en part de la charge habituelle
SPREAD = 0.35  # au-delà, l'écart entre cycles est trop grand pour parler d'habitude
BREAK = 0.6  # creux entre deux charges, en part de la pointe de la plus faible
IDLE = 0.08  # appareil fini mais pas éteint, en part de la puissance moyenne d'une charge
TAIL = 1.3  # fin au ralenti retirée seulement d'un cycle plus long que d'habitude
CLOSE, FAR = 0.2, 0.35  # écart de forme admis, entre ces bornes selon l'équipement
MAX_LOADS = 4
ALONE = 3  # cycles semblables déjà faits seuls, pour reconnaître un programme court
NEAR = 0.2  # écart de durée et d'énergie admis entre deux cycles semblables
TWIN = 0.25  # la moitié d'un cycle jumeau vaut au moins cette part d'une charge


@dataclass(frozen=True)
class Habit:
    """Une charge ordinaire de l'équipement."""

    minutes: float
    energy_kwh: float
    watts: tuple[float, ...]  # puissance médiane de chaque quart d'heure
    tolerance: float  # écart de forme admis entre une charge et ``watts``
    loads: tuple[Cycle, ...] = ()  # les cycles dont elle est tirée, chacun fait seul

    @property
    def idle_w(self) -> float:
        return IDLE * self.energy_kwh * 60_000 / self.minutes


@dataclass(frozen=True)
class Split:
    cycles: tuple[Cycle, ...]
    outside_kwh: float = 0.0  # mesurée entre les charges ou après la dernière


def quarter_kwh(cycle: Cycle) -> list[float]:
    return [part * cycle.energy_kwh for part in cycle.shape]


def _watts(cycle: Cycle) -> list[float]:
    return [
        kwh * 60_000 / max(5.0, min(SLOT_MIN, cycle.minutes - SLOT_MIN * i))
        for i, kwh in enumerate(quarter_kwh(cycle))
    ]


def distance(one: Sequence[float], other: Sequence[float]) -> float:
    """Écart entre deux formes, de 0 (identiques) à 1 (rien en commun). La première est décalée
    d'un quart d'heure au plus : un départ tombe n'importe où dans son quart d'heure."""

    def gap(first: Sequence[float], second: Sequence[float]) -> float:
        size = max(len(first), len(second))
        a = [*first, *[0.0] * (size - len(first))]
        b = [*second, *[0.0] * (size - len(second))]
        total = sum(a) + sum(b)
        return sum(abs(x - y) for x, y in zip(a, b, strict=True)) / total if total else 0.0

    # Demi-pas compris : le quart d'heure entamé partage son énergie entre deux cases.
    half = [(a + b) / 2 for a, b in zip([*one, 0.0], [0.0, *one], strict=True)]
    shifted = ([*one], [0.0, *one], [*one[1:]], half, half[1:])
    return min(gap(item, other) for item in shifted)


def habit_of(cycles: Sequence[Cycle]) -> Habit | None:
    """Charge ordinaire, d'après les cycles qui ne peuvent pas en contenir deux. ``None`` : trop
    peu de cycles, ou trop différents les uns des autres."""
    known = [c for c in significant(cycles) if c.shape and c.minutes > 0]
    if len(known) < MIN_LOADS:
        return None
    half = (len(known) + 1) // 2
    low_min = median(sorted(c.minutes for c in known)[:half])
    low_kwh = median(sorted(c.energy_kwh for c in known)[:half])
    single = [c for c in known if c.minutes < LONG * low_min or c.energy_kwh < LONG * low_kwh]
    if len(single) < MIN_LOADS:
        return None

    def spread(values: list[float]) -> float:
        ordered = sorted(values)
        low, high = ordered[len(ordered) // 10], ordered[-1 - len(ordered) // 10]
        return (high - low) / 2 / median(ordered)

    if max(spread([c.minutes for c in single]), spread([c.energy_kwh for c in single])) > SPREAD:
        return None
    curves = [_watts(c) for c in single]
    length = round(median(len(curve) for curve in curves))
    typical = tuple(median(c[i] if i < len(c) else 0.0 for c in curves) for i in range(length))
    gaps = sorted(distance(curve, typical) for curve in curves)
    usual_gap = gaps[-1 - len(gaps) // 10]
    return Habit(
        minutes=median(c.minutes for c in single),
        energy_kwh=median(c.energy_kwh for c in single),
        watts=typical,
        tolerance=min(FAR, max(CLOSE, 1.3 * usual_gap)),
        loads=tuple(single),
    )


def _awake(watts: Sequence[float], low: int, high: int, idle: float) -> tuple[int, int]:
    """Cases de ``low`` à ``high`` sans celles, au début et à la fin, où l'appareil est au repos."""
    while low < high and watts[low] <= idle:
        low += 1
    while high > low and watts[high - 1] <= idle:
        high -= 1
    return low, high


def _is_load(kwh: Sequence[float], minutes: float, habit: Habit) -> float | None:
    """Écart de forme d'une charge ordinaire ; ``None`` si ce n'en est pas une."""
    if not LEAST * habit.minutes <= minutes <= MOST * habit.minutes:
        return None
    if not LEAST * habit.energy_kwh <= sum(kwh) <= MOST * habit.energy_kwh:
        return None
    found = distance([k * 60_000 / SLOT_MIN for k in kwh], habit.watts)
    return found if found <= habit.tolerance else None


def _loads(
    kwh: list[float], watts: list[float], low: int, habit: Habit, most: int
) -> tuple[float, list[tuple[int, int]]] | None:
    """Découpage de ``low`` à la fin en charges ordinaires seulement, de moindre écart."""
    end = len(kwh)
    first, last = _awake(watts, low, end, habit.idle_w)
    whole = _is_load(kwh[first:last], (last - first) * SLOT_MIN, habit)
    if whole is not None:
        return whole, [(first, last)]
    best: tuple[float, list[tuple[int, int]]] | None = None
    if most < 2:
        return None
    for cut in range(low + 1, end):
        a, b = _awake(watts, low, cut, habit.idle_w)
        gap = _is_load(kwh[a:b], (b - a) * SLOT_MIN, habit)
        if gap is None:
            continue
        valley = min(watts[cut - 1], watts[cut])
        if valley > BREAK * min(max(watts[a:b]), max(watts[cut:])):
            continue
        rest = _loads(kwh, watts, cut, habit, most - 1)
        if rest is not None and (best is None or gap + rest[0] < best[0]):
            best = gap + rest[0], [(a, b), *rest[1]]
    return best


def _paused(cycle: Cycle, watts: Sequence[float], cut: int, idle: float) -> bool:
    """Vraie pause à la coupure : relevée à la minute, ou un quart d'heure entier au repos."""
    if min(watts[cut - 1], watts[cut]) <= idle:
        return True
    step = timedelta(minutes=SLOT_MIN)
    moment = cycle.start + step * cut
    return any(a < moment + step and b > moment - step for a, b in cycle.pauses)


def _seen_alone(
    kwh: Sequence[float], cycle: Cycle, loads: Sequence[tuple[Cycle, list[float]]]
) -> float | None:
    """Écart de forme aux cycles semblables déjà faits seuls ; ``None`` : moins de ``ALONE``."""
    minutes, energy = len(kwh) * SLOT_MIN, sum(kwh)
    curve = [k * 60_000 / SLOT_MIN for k in kwh]
    gaps = sorted(
        gap
        for load, watts in loads
        if not cycle.start <= load.start < cycle.end
        and abs(load.minutes - minutes) <= max(SLOT_MIN, NEAR * load.minutes)
        and abs(load.energy_kwh - energy) <= NEAR * load.energy_kwh
        and (gap := distance(curve, watts)) <= CLOSE
    )
    return gaps[ALONE - 1] if len(gaps) >= ALONE else None


def _short_loads(
    cycle: Cycle, kwh: list[float], watts: list[float], habit: Habit
) -> tuple[list[tuple[int, int]] | None, bool]:
    """(programmes courts enchaînés, incertain) : voir l'en-tête du module."""
    loads = [(load, _watts(load)) for load in habit.loads]

    def split(low: int, most: int) -> tuple[float, list[tuple[int, int]]] | None:
        first, last = _awake(watts, low, len(kwh), habit.idle_w)
        best = None
        alone = _seen_alone(kwh[first:last], cycle, loads) if low > 0 else None
        if alone is not None:
            return alone, [(first, last)]
        for cut in range(low + 1, len(kwh)) if most > 1 else ():
            a, b = _awake(watts, low, cut, habit.idle_w)
            if a == b or not _paused(cycle, watts, cut, habit.idle_w):
                continue
            if min(watts[cut - 1], watts[cut]) > BREAK * min(max(watts[a:b]), max(watts[cut:])):
                continue
            gap = _seen_alone(kwh[a:b], cycle, loads)
            rest = split(cut, most - 1) if gap is not None else None
            if gap is not None and rest is not None and (best is None or gap + rest[0] < best[0]):
                best = gap + rest[0], [(a, b), *rest[1]]
        return best

    if _seen_alone(kwh, cycle, loads) is not None or not kwh:
        return None, False  # un programme connu, pauses comprises
    found = split(0, MAX_LOADS)
    if found is not None:
        return found[1], False
    if distance(watts, habit.watts) <= habit.tolerance:
        return None, False
    for cut in range(1, len(kwh)):
        a, b = _awake(watts, 0, cut, habit.idle_w)
        c, d = _awake(watts, cut, len(kwh), habit.idle_w)
        one, two = kwh[a:b], kwh[c:d]
        if not _paused(cycle, watts, cut, habit.idle_w) or abs((b - a) - (d - c)) > 1:
            continue
        if min(sum(one), sum(two)) < TWIN * habit.energy_kwh or b - a < 2:
            continue
        if abs(sum(one) - sum(two)) <= NEAR * max(sum(one), sum(two)) and (
            distance(watts[a:b], watts[c:d]) <= CLOSE
        ):
            return None, True
    return None, False


def _may_be_two(watts: Sequence[float], habit: Habit) -> bool:
    """La puissance chute-t-elle nettement entre deux périodes de travail ? Sans creux, c'est un
    long cycle, pas plusieurs."""
    for cut in range(1, len(watts)):
        before, after = watts[:cut], watts[cut:]
        if min(before[-1], after[0]) > BREAK * min(max(before), max(after)):
            continue
        least = LEAST * habit.energy_kwh * 60_000 / SLOT_MIN
        if sum(before) >= least and sum(after) >= least:
            return True
    return False


def _running_loads(
    kwh: list[float], watts: list[float], habit: Habit
) -> tuple[list[tuple[int, int]], bool] | None:
    """Activité encore en cours : charges finies, puis celle qui tourne (``True``) s'il y en a
    une. Une charge finie dont l'appareil reste au ralenti est finie ; une reprise n'est une
    nouvelle charge que si elle commence comme les autres."""
    end = len(kwh)
    low, high = _awake(watts, 0, end, habit.idle_w)
    if end - high >= 2 and _is_load(kwh[low:high], (high - low) * SLOT_MIN, habit) is not None:
        return [(0, high)], False
    best: tuple[float, int, int] | None = None
    for cut in range(2, end - 2):  # deux quarts d'heure entiers, et celui en cours
        a, b = _awake(watts, 0, cut, habit.idle_w)
        gap = _is_load(kwh[a:b], (b - a) * SLOT_MIN, habit)
        begin, _ = _awake(watts, cut, end, habit.idle_w)
        done = watts[begin : end - 1]
        if gap is None or len(done) < 2:
            continue
        if min(watts[cut - 1], watts[cut]) > BREAK * min(max(watts[a:b]), max(done)):
            continue
        start_gap = distance(done, habit.watts[: len(done)])
        if start_gap <= habit.tolerance and (best is None or gap + start_gap < best[0]):
            best = gap + start_gap, b, begin
    return ([(0, best[1]), (best[2], end)], True) if best is not None else None


def _part(cycle: Cycle, kwh: Sequence[float], low: int, high: int) -> Cycle:
    """Cases ``low`` à ``high`` d'un cycle, bornées à la minute par une pause relevée tout près."""
    step = timedelta(minutes=SLOT_MIN)
    start, end = cycle.start + step * low, min(cycle.end, cycle.start + step * high)

    def pause_at(moment: datetime) -> tuple[datetime, datetime] | None:
        near = [p for p in cycle.pauses if p[0] < moment + step and p[1] > moment - step]
        return max(near, key=lambda p: p[1] - p[0], default=None)

    if low > 0 and (pause := pause_at(start)) is not None:
        start = pause[1]
    if high < len(kwh) and (pause := pause_at(end)) is not None:
        end = pause[0]
    # L'énergie de chaque case reste entière, étalée sur sa partie comprise entre les bornes.
    size = max(1, math.ceil((end - start) / step))
    slots = [0.0] * size
    for index in range(low, high):
        left = max(start, cycle.start + step * index)
        right = min(end, cycle.start + step * (index + 1))
        if right <= left:
            slots[0 if left >= end or (right <= start and index == low) else size - 1] += kwh[index]
            continue
        for k in range(size):
            shared = min(right, start + step * (k + 1)) - max(left, start + step * k)
            if shared > timedelta():
                slots[k] += kwh[index] * (shared / (right - left))
    energy = sum(kwh[low:high])
    total = sum(slots)
    return replace(
        cycle,
        start=start,
        end=end,
        energy_kwh=energy,
        shape=tuple(k / total for k in slots) if total > 0 else (),
        pauses=tuple(p for p in cycle.pauses if start < p[0] and p[1] < end),
        running=False,
    )


def separate(cycle: Cycle, habit: Habit | None) -> Split:
    """Charges d'un cycle mesuré : lui-même, ses parties, ou lui-même dit incertain."""
    if habit is None or not cycle.shape:
        return Split((cycle,))
    kwh, watts = quarter_kwh(cycle), _watts(cycle)
    if cycle.running:
        now = _running_loads(kwh, watts, habit)
        if now is None:
            return Split((cycle,))
        bounds, running = now
        parts = [_part(cycle, kwh, low, high) for low, high in bounds]
        if running:
            parts[-1] = replace(parts[-1], running=True)
        return _result(cycle, parts, len(parts) > 1)
    long = cycle.minutes >= LONG * habit.minutes and cycle.energy_kwh >= LONG * habit.energy_kwh
    if long:
        found = _loads(kwh, watts, 0, habit, MAX_LOADS)
        if found is not None and len(found[1]) > 1:
            loads = [(0, found[1][0][1]), *found[1][1:]]  # le départ mesuré reste le départ
            return _result(cycle, [_part(cycle, kwh, low, high) for low, high in loads], True)
    short, twins = _short_loads(cycle, kwh, watts, habit)
    if short is not None:
        loads = [(0, short[0][1]), *short[1:]]
        return _result(cycle, [_part(cycle, kwh, low, high) for low, high in loads], True)
    uncertain = twins or (long and _may_be_two(watts, habit))
    _, high = _awake(watts, 0, len(watts), habit.idle_w)
    if cycle.minutes >= TAIL * habit.minutes and high > 0 and len(watts) - high >= 2:
        cycle_end = _part(cycle, kwh, 0, high)
        return _result(cycle, [replace(cycle_end, uncertain=uncertain)], False)
    return Split((replace(cycle, uncertain=True) if uncertain else cycle,))


def _result(cycle: Cycle, parts: Sequence[Cycle], split: bool) -> Split:
    found = tuple(replace(part, split=split) for part in parts)
    return Split(found, cycle.energy_kwh - sum(part.energy_kwh for part in found))
