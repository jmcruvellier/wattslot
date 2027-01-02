"""Cycles des équipements : énergie par heure, recalage sur le démarrage réel.

Réécriture de ``recalage_cycles.py`` (v1), qui sert d'oracle aux tests différentiels.

- **Énergie d'un cycle par heure** : selon la forme mesurée du cycle (part de l'énergie par
  quart d'heure depuis le démarrage) quand elle est connue, sinon à puissance constante sur
  sa durée. La part postérieure à minuit n'est pas comptée, sauf à le demander (``days=2`` :
  heures 24, 25… du lendemain, pour un cycle qui déborde après minuit).
- **Recalage** : un équipement est souvent lancé à un autre moment que prévu. Dès qu'un cycle
  réel significatif apparaît dans les relevés du jour (au moins ``RECOGNIZED_FRACTION`` de
  l'énergie prévue), la fin prévue devient démarrage réel + durée du cycle (repoussée si le
  cycle dure plus longtemps), et l'énergie restante, énergie prévue moins énergie déjà mesurée.

Énergies consommée et restante arrondies au Wh, comme la v1.
"""

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

DAY_MIN = 24 * 60
# Écarte les relances de thermostat et les réveils de veille, sans attendre longtemps un vrai
# démarrage (lave-linge : 0,06 kWh pour quelques minutes de chauffe).
RECOGNIZED_FRACTION = 0.3
OVERRUN_MIN = 15  # cycle encore en cours au-delà de sa durée : fin repoussée d'autant
SHAPE_STEP = timedelta(minutes=15)  # pas de la forme d'un cycle

Shape = Sequence[float]


@dataclass(frozen=True)
class PlannedCycle:
    """Cycle placé dans la journée (minutes depuis minuit)."""

    start_min: int
    end_min: int
    energy_kwh: float
    shape: Shape | None = None


@dataclass(frozen=True)
class Segment:
    """Période d'activité réelle d'un équipement, tirée des relevés du jour."""

    start: datetime
    end: datetime  # dernier relevé de l'activité
    energy_kwh: float
    running: bool = False  # encore en marche au dernier relevé
    # Il ne consomme plus, mais une reprise continuerait le même cycle : fin pas encore établie.
    # ``running`` reste vrai, le calcul ne le prend pas pour fini.
    waiting: bool = False


@dataclass(frozen=True)
class Realignment:
    start: datetime
    expected_end: datetime
    running: bool
    consumed_kwh: float
    remaining_kwh: float


def spread(start: datetime, end: datetime, energy_kwh: float, days: int = 1) -> dict[int, float]:
    """kWh par heure, à puissance constante sur [start, end), jusqu'à minuit (``days=2`` :
    jusqu'au minuit suivant, heures du lendemain numérotées 24, 25…)."""
    hours = (end - start).total_seconds() / 3600
    if hours <= 0 or energy_kwh <= 0:
        return {}
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    midnight = day + timedelta(days=days)
    by_hour: dict[int, float] = defaultdict(float)
    cursor = start
    while cursor < min(end, midnight):
        bound = min(end, cursor.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1))
        hour = cursor.hour + 24 * (cursor - day).days
        by_hour[hour] += energy_kwh * (bound - cursor).total_seconds() / 3600 / hours
        cursor = bound
    return dict(by_hour)


def spread_shape(
    start: datetime,
    shape: Shape | None,
    energy_kwh: float,
    since: datetime | None = None,
    until: datetime | None = None,
    days: int = 1,
    step: timedelta = SHAPE_STEP,
    end: datetime | None = None,
) -> dict[int, float]:
    """kWh par heure selon la forme du cycle démarré à ``start``, une part par ``step``.

    Avec ``since`` / ``until``, seule la partie de la forme entre ces bornes sert, renormalisée
    pour porter toute l'énergie. Avec ``end``, la dernière part, entamée, finit là avec toute son
    énergie. Vide si cette partie est vide : l'appelant répartit alors à puissance constante.
    """
    pieces: list[tuple[datetime, datetime, float]] = []
    for index, part in enumerate(shape or []):
        low, high = start + step * index, start + step * (index + 1)
        if end is not None and low < end < high:
            pieces.append((low, end, part))
            continue
        low, high = max(low, since or low), min(high, until or high)
        if high > low and part > 0:
            # part fois durée est une durée, arrondie à la microseconde comme dans la v1 :
            # l'ordre des opérations est gardé pour des résultats identiques.
            pieces.append((low, high, part * (high - low) / step))
    total = sum(weight for _, _, weight in pieces)
    if total <= 0:
        return {}
    by_hour: dict[int, float] = defaultdict(float)
    for low, high, weight in pieces:
        # ``days=1`` : comme la v1 (oracle), une part d'après minuit retombe sur les heures du
        # même jour ; sinon, elle va aux heures du lendemain (24, 25…).
        offset = 24 * (low.date() - start.date()).days if days > 1 else 0
        for hour, kwh in spread(low, high, energy_kwh * weight / total, days).items():
            by_hour[hour + offset] += kwh
    return dict(by_hour)


def planned_hourly(cycle: PlannedCycle, days: int = 1) -> dict[int, float]:
    """kWh par heure d'un cycle placé, pas encore lancé (``days=2`` : avec sa part du
    lendemain, heures 24, 25…).

    Une forme tient dans son créneau. Plus de parts qu'il n'en demande (chauffe-eau dont la durée
    suit la température) : resserrée. Seule sa dernière part, entamée, passe minuit : ramenée à
    la fin du cycle. Sinon cette énergie retombait à 0 h du même jour et échappait au calcul : un
    départ de 21 h fini à minuit était vu moins cher qu'il n'est (constaté le 02/01/2027)."""
    day = datetime(2000, 1, 1)
    start = day + timedelta(minutes=cycle.start_min)
    end = day + timedelta(minutes=cycle.end_min)
    step, last = SHAPE_STEP, None
    if cycle.shape and end > start:
        parts = len(cycle.shape)
        if parts > math.ceil((end - start) / SHAPE_STEP):
            # Borne : le pas est arrondi à la microseconde, qui suffirait à passer minuit.
            step, last = (end - start) / parts, end
        elif cycle.end_min <= DAY_MIN < cycle.start_min + parts * (SHAPE_STEP.seconds // 60):
            last = end
    by_hour = spread_shape(start, cycle.shape, cycle.energy_kwh, days=days, step=step, end=last)
    if by_hour or cycle.end_min <= cycle.start_min:
        return by_hour
    return spread(start, end, cycle.energy_kwh, days)


def mean_scale(scales: Sequence[float], start_min: int, end_min: int) -> float:
    """Facteur moyen d'un créneau ``[start_min, end_min)`` (minutes depuis minuit du jour) sur
    des facteurs horaires (0 à 47 : le jour puis le lendemain), chaque heure pondérée par la
    part qu'il en occupe ; 1 hors des facteurs. Énergie d'un chauffe-eau thermodynamique selon
    la température (``heater_scale``, issue 455)."""
    total = weight = 0.0
    for hour in range(start_min // 60, math.ceil(end_min / 60)):
        part = min(end_min, (hour + 1) * 60) - max(start_min, hour * 60)
        if part > 0 and 0 <= hour < len(scales):
            total += scales[hour] * part
            weight += part
    return total / weight if weight else 1.0


def after_midnight(hourly: Mapping[int, float]) -> dict[int, float]:
    """Part du lendemain (heures 24, 25…) ramenée aux heures du lendemain (0, 1…)."""
    return {hour - 24: kwh for hour, kwh in hourly.items() if hour >= 24 and kwh > 0}


# Cycle encore en cours : durée d'activité à partir de laquelle il est jugé sur son rythme.
RUNNING_MIN = 15
# Activité en cours démarrée à moins de ``NEAR_START`` du départ annoncé : reconnue dès qu'elle
# dépasse un réveil de veille (``NEAR_START_KWH``), sans attendre le seuil ni le rythme.
NEAR_START = timedelta(minutes=30)
NEAR_START_KWH = 0.02


def is_recognized(
    segment: Segment,
    planned_kwh: float,
    cycle_min: float | None = None,
    expected_start: datetime | None = None,
) -> bool:
    """L'activité est-elle le cycle prévu : au moins ``RECOGNIZED_FRACTION`` de son énergie.

    Une activité encore en cours depuis ``RUNNING_MIN`` est jugée sur son rythme : la même
    fraction de l'énergie attendue à ce stade du cycle (au prorata de ``cycle_min``). Un cycle
    long et peu gourmand n'atteignait le seuil qu'après plus d'une heure : un sèche-linge de
    1,48 kWh sur 4 h, à 0,40 kWh après 59 minutes, passait pour pas encore lancé, et le plan
    le replaçait plus tard (constaté le 20/11/2026). Un réveil de veille, de quelques watts,
    ne tient pas ce rythme.

    Une activité en cours démarrée près du départ annoncé (``expected_start``) est reconnue
    tout de suite : lave-linge annoncé à 10 h, lancé à 10 h 01, 0,08 kWh à 10 h 09 pour un seuil
    de 0,14 kWh ; le calcul de 10 h 09 le croyait pas lancé et le laissait à 15 h, alors que la
    frise le disait en cours (11/12/2026)."""
    if segment.energy_kwh <= 0:
        return False
    if (
        expected_start is not None
        and segment.running
        and segment.energy_kwh >= NEAR_START_KWH
        and _near(segment.start, expected_start)
    ):
        return True
    threshold = RECOGNIZED_FRACTION * (planned_kwh or 0.0)
    if segment.energy_kwh >= threshold:
        return True
    if not segment.running or not cycle_min or cycle_min <= 0:
        return False
    minutes = (segment.end - segment.start).total_seconds() / 60
    return minutes >= RUNNING_MIN and segment.energy_kwh >= threshold * min(
        1.0, minutes / cycle_min
    )


def _near(start: datetime, expected: datetime) -> bool:
    try:
        return abs(start - expected) <= NEAR_START
    except TypeError:  # heures avec et sans fuseau : pas comparables
        return False


def recognized_segment(
    segments: Sequence[Segment],
    planned_kwh: float,
    cycle_min: float | None = None,
    expected_start: datetime | None = None,
) -> Segment | None:
    """Dernière activité du jour reconnue comme le cycle de l'équipement : à son énergie
    d'abord ; sinon seulement, une activité en cours reconnue à son rythme ou près du départ
    annoncé (``is_recognized``) — elle ne prend pas la place d'un cycle déjà fait."""
    by_energy = [s for s in segments if is_recognized(s, planned_kwh)]
    if by_energy:
        return by_energy[-1]
    by_pace = [s for s in segments if is_recognized(s, planned_kwh, cycle_min, expected_start)]
    return by_pace[-1] if by_pace else None


# Recommandation non suivie : délai après le départ annoncé, sans aucune activité mesurée de
# l'appareil, au-delà duquel le créneau n'est plus tenu pour commencé (comme le délai de la
# notification « cycle prévu non lancé », ``notification_events.LATE_MIN``).
UNFOLLOWED_MIN = 30


def ran_around(segments: Sequence[Segment], start_min: int, now: datetime) -> bool:
    """L'appareil a-t-il tourné autour du départ annoncé (``start_min``, minutes du jour de
    ``now``) : une activité mesurée qui dure encore, ou qui a fini au plus tôt
    ``UNFOLLOWED_MIN`` avant ce départ. Toute activité compte, reconnue comme le cycle prévu ou
    non : dans le doute, la recommandation est tenue pour suivie."""
    planned = now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(
        minutes=start_min - UNFOLLOWED_MIN
    )
    return any(segment.running or segment.end >= planned for segment in segments)


def realign(
    planned_kwh: float,
    cycle_min: float,
    segments: Sequence[Segment],
    now: datetime,
    expected_start: datetime | None = None,
) -> Realignment | None:
    """Recalage d'un cycle prévu sur son cycle réel du jour, s'il y en a un (``expected_start`` :
    départ annoncé, près duquel une activité en cours est reconnue tout de suite)."""
    segment = recognized_segment(segments, planned_kwh, cycle_min, expected_start)
    if segment is None:
        return None
    if segment.running:
        expected_end = max(
            segment.start + timedelta(minutes=cycle_min), now + timedelta(minutes=OVERRUN_MIN)
        )
        remaining = max(0.0, (planned_kwh or 0.0) - segment.energy_kwh)
    else:
        expected_end, remaining = segment.end, 0.0
    return Realignment(
        start=segment.start,
        expected_end=expected_end,
        running=segment.running,
        consumed_kwh=round(segment.energy_kwh, 3),
        remaining_kwh=round(remaining, 3),
    )


def free_from_minute(realignment: Realignment, capped: bool = True) -> int:
    """Minute du jour (arrondie au-dessus, au plus minuit sauf ``capped=False``) où
    l'équipement est libre."""
    start, end = realignment.start, realignment.expected_end
    minutes = (end.date() - start.date()).days * DAY_MIN + end.hour * 60 + end.minute
    if end.second or end.microsecond:
        minutes += 1
    return min(DAY_MIN, minutes) if capped else minutes


def free_from_hour(realignment: Realignment) -> int:
    return math.ceil(free_from_minute(realignment) / 60)


def remaining_hourly(
    realignment: Realignment, now: datetime, shape: Shape | None = None, days: int = 1
) -> dict[int, float]:
    """kWh par heure de l'énergie restante du cycle, de maintenant à sa fin prévue
    (``days=2`` : avec sa part du lendemain, heures 24, 25…, du jour de ``now``)."""
    if not realignment.running:
        return {}
    by_hour = spread_shape(
        realignment.start, shape, realignment.remaining_kwh, since=now, days=days
    )
    if by_hour and realignment.start.date() != now.date():
        shift = 24 * (realignment.start.date() - now.date()).days
        by_hour = {hour + shift: kwh for hour, kwh in by_hour.items()}
    return by_hour or spread(now, realignment.expected_end, realignment.remaining_kwh, days)


def measured_hourly(
    realignment: Realignment, segment: Segment, shape: Shape | None = None
) -> dict[int, float]:
    """kWh par heure de l'énergie déjà mesurée du cycle, jusqu'au dernier relevé."""
    energy = realignment.consumed_kwh
    return spread_shape(segment.start, shape, energy, until=segment.end) or spread(
        segment.start, segment.end, energy
    )
