"""Consommation non attribuée : ce que la maison consomme sans qu'aucun équipement suivi ne
l'explique, réparti d'après ses heures en fond, habitudes, pics et petit reste.

C'est une **estimation** rétrospective, pour les bilans : elle ne sert à aucune prévision et ne
nomme jamais un appareil. Elle répartit une énergie déjà mesurée, à la somme exacte.

- **Fond** : le niveau des heures calmes, pris comme la médiane de celui de chaque jour parmi les
  28 plus proches, avant et après. La médiane de toutes les heures du jour le surestimait de 340 %
  dès qu'un chauffage tourne plus de la moitié du temps (essais du 30/12/2026).
- **Dépassement net** : ce qui passe au-dessus du fond de plus que ses variations ordinaires. Un
  seuil égal au fond faisait manquer un appareil de 400 W dans une maison qui en a 600 de fond.
- **Récurrent** : un dépassement net à une heure où d'autres jours en ont un aussi, au moins un sur
  quatre, ou presque chaque semaine le même jour. Le jour jugé ne compte pas.
- **Pic** : un dépassement net à une autre heure. **Autre** : le petit reste au-dessus du fond.

Une heure sans mesure est absente, jamais nulle. Trop peu de jours mesurés autour d'un jour : son
énergie n'est pas répartie.
"""

from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from statistics import median
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel

Kind = Literal["base", "recurring", "peak", "other", "unsplit"]

DAYS = 28  # jours comparés, celui qui est jugé compris
REACH = DAYS - 1  # jamais plus loin, avant comme après
LEAST_DAYS = 14  # moins de jours mesurés : aucune répartition
FULL_HOURS = 12  # un jour à moins d'heures mesurées ne dit rien des habitudes
CALM_KWH = 0.1  # une heure calme dépasse les plus basses de moins que cela, ou que leur niveau
CLEAR_KWH = 0.1  # un dépassement net est au moins de cette énergie dans l'heure
CLEAR_SPREAD = 5  # et de tant de fois l'écart ordinaire au fond
USUAL_SHARE = 0.25  # habitude : au moins un jour mesuré sur quatre
WEEKLY_SHARE, WEEKLY_LEAST = 0.75, 3  # ou presque chaque semaine, le même jour
SHOWN_SLOTS = 2  # plages d'habitude écrites
SLOT_SHARE = 0.1  # une plage plus petite, en part de tout le récurrent, est seulement comptée
SHOWN_KWH = 0.05


class Slot(BaseModel):
    """Plage d'heures d'horloge, ``end`` non compris (24 : minuit)."""

    start: int
    end: int
    days: int
    energy_kwh: float


class Part(BaseModel):
    kind: Kind
    energy_kwh: float
    days: int = 0  # jours où il y en a
    mean_w: int | None = None  # fond seulement
    slots: list[Slot] = []  # les plus grosses d'abord
    more_slots: bool = False  # d'autres heures, trop petites pour être écrites


class Bar(BaseModel):
    """Une heure d'horloge (jour, ou moyenne des jours d'un mois), ou un mois (année)."""

    start: int  # heure, ou mois de 1 à 12
    parts: dict[Kind, float]


class Unattributed(BaseModel):
    """``parts`` vide : trop peu de jours mesurés pour une répartition."""

    days: int  # jours mesurés de la période
    parts: list[Part] = []
    bars: list[Bar] = []
    refining: bool = False  # les jours d'après manquent encore : la répartition peut bouger


@dataclass(frozen=True)
class Hour:
    """Une heure répartie : le fond, et ce qui le dépasse."""

    moment: datetime  # heure locale
    base: float
    kind: Kind
    above: float

    @property
    def energy(self) -> float:
        return self.base + self.above


def _calm(values: Sequence[float]) -> list[float]:
    """Heures calmes : proches des plus basses, sans se fier à la seule plus basse."""
    ordered = sorted(values)
    low = ordered[int(len(ordered) * 0.15)]
    return [v for v in ordered if v - low <= max(CALM_KWH, low)]


class Habits:
    """Ce que les jours mesurés disent de l'ordinaire. ``rests`` : énergie non attribuée de chaque
    heure mesurée, autour de la période comme dedans."""

    def __init__(self, rests: Mapping[datetime, float], zone: ZoneInfo) -> None:
        self.days: dict[date, list[tuple[datetime, float]]] = defaultdict(list)
        for moment, kwh in sorted(rests.items()):
            local = moment.astimezone(zone)
            self.days[local.date()].append((local, kwh))
        self.calm = {
            day: max(0.0, median(_calm([kwh for _, kwh in hours])))
            for day, hours in self.days.items()
            if len(hours) >= FULL_HOURS
        }
        self._bases: dict[date, float] = {}

    def near(self, day: date, count: int) -> list[date]:
        """Jours comparables les plus proches, sans ``day`` ; à égalité, celui d'avant."""
        found: list[date] = []
        for gap in range(1, REACH + 1):
            found += [d for d in (day - timedelta(gap), day + timedelta(gap)) if d in self.calm]
            if len(found) >= count:
                break
        return found[:count]

    def _compared(self, day: date) -> list[date]:
        own = [day] if day in self.calm else []
        return own + self.near(day, DAYS - len(own))

    def base(self, day: date) -> float:
        if day not in self._bases:
            self._bases[day] = median(self.calm[d] for d in self._compared(day))
        return self._bases[day]

    def split(self, day: date) -> list[Hour]:
        """Heures mesurées du jour ; ``unsplit`` quand trop peu de jours l'entourent."""
        hours = self.days.get(day, [])
        compared = self._compared(day)
        if len(compared) < LEAST_DAYS:
            return [Hour(moment, 0.0, "unsplit", kwh) for moment, kwh in hours]
        base = self.base(day)
        clear = self._clear(compared)
        others = [d for d in compared if d != day]
        usual: dict[int, bool] = {}
        found = []
        for moment, kwh in hours:
            above = max(0.0, kwh - base)
            kind: Kind = "other"
            if above > clear:
                hour = moment.hour
                if hour not in usual:
                    usual[hour] = self._usual(day, hour, others, clear)
                kind = "recurring" if usual[hour] else "peak"
            found.append(Hour(moment, min(kwh, base), kind, above))
        return found

    def excesses(self, day: date, clocks: Iterable[int]) -> dict[int, dict[date, float]]:
        """Dépassements nets des autres jours comparés, à ces heures d'horloge."""
        compared = self._compared(day)
        clear = self._clear(compared)
        found: dict[int, dict[date, float]] = {clock: {} for clock in clocks}
        for other in compared:
            if other == day:
                continue
            base = self.base(other)
            for moment, kwh in self.days[other]:
                if moment.hour in found and kwh - base > clear:
                    seen = found[moment.hour]
                    seen[other] = seen.get(other, 0.0) + kwh - base
        return found

    def _clear(self, compared: Sequence[date]) -> float:
        gaps = []
        for day in compared:
            base = self.base(day)
            gaps += [
                abs(kwh - base)
                for _, kwh in self.days[day]
                if kwh - base <= max(CALM_KWH, base)  # les heures calmes seulement
            ]
        return max(CLEAR_KWH, CLEAR_SPREAD * median(gaps)) if gaps else CLEAR_KWH

    def _usual(self, day: date, hour: int, others: Sequence[date], clear: float) -> bool:
        """Sur les seuls jours où cette heure est mesurée."""
        seen = {
            other: any(kwh - self.base(other) > clear for kwh in values)
            for other in others
            if (values := [kwh for moment, kwh in self.days[other] if moment.hour == hour])
        }
        if len(seen) >= LEAST_DAYS - 1 and sum(seen.values()) >= USUAL_SHARE * len(seen):
            return True
        same = [hit for other, hit in seen.items() if other.weekday() == day.weekday()]
        return len(same) >= WEEKLY_LEAST and sum(same) >= WEEKLY_SHARE * len(same)


def _slots(hours: Iterable[Hour]) -> tuple[list[Slot], bool]:
    """Heures d'horloge qui se suivent, les plus grosses plages d'abord."""
    energy: dict[int, float] = defaultdict(float)
    days: dict[int, set[date]] = defaultdict(set)
    for hour in hours:
        energy[hour.moment.hour] += hour.above
        days[hour.moment.hour].add(hour.moment.date())
    least = SLOT_SHARE * sum(energy.values())
    groups: list[list[int]] = []
    for clock in sorted(energy):
        if groups and groups[-1][-1] == clock - 1:
            groups[-1].append(clock)
        else:
            groups.append([clock])
    # Une heure rare au bord d'une plage ne l'allonge pas : « 4h à 6h », pas « 4h à 9h ».
    for group in groups:
        most = max(len(days[clock]) for clock in group)
        while len(days[group[0]]) < most / 4:
            group.pop(0)
        while len(days[group[-1]]) < most / 4:
            group.pop()
    found = [
        Slot(
            start=group[0],
            end=group[-1] + 1,
            days=len(set().union(*(days[clock] for clock in group))),
            energy_kwh=round(sum(energy[clock] for clock in group), 3),
        )
        for group in groups
    ]
    found.sort(key=lambda slot: -slot.energy_kwh)
    shown = [slot for slot in found if slot.energy_kwh >= least][:SHOWN_SLOTS]
    return shown, len(shown) < len(found)


def _bar(start: int, hours: Sequence[Hour], count: int = 1) -> Bar:
    sums: dict[Kind, float] = defaultdict(float)
    for hour in hours:
        if hour.kind == "unsplit":
            sums["unsplit"] += hour.above
        else:
            sums["base"] += hour.base
            sums[hour.kind] += hour.above
    return Bar(start=start, parts={kind: round(kwh / count, 3) for kind, kwh in sums.items()})


def _without(hour: Hour, taken: float) -> Hour:
    """Ce qui reste d'une heure dont une part est attribuée à un équipement sans capteur : le
    surplus de son habitude est un pic."""
    if taken <= 0:
        return hour
    above = max(0.0, hour.above - taken)
    base = hour.energy - taken - above
    if hour.kind == "unsplit":
        return Hour(hour.moment, 0.0, "unsplit", hour.above - taken)
    return Hour(hour.moment, base, "peak" if above > CLEAR_KWH else "other", above)


def breakdown(
    habits: Habits,
    days: Iterable[date],
    today: date,
    by: Literal["hour", "month"],
    taken: Mapping[datetime, float] | None = None,
) -> Unattributed | None:
    """Répartition des jours mesurés parmi ``days`` : la somme de celle de chacun. ``None`` sans
    aucune heure mesurée. ``taken`` : énergie de chaque heure (UTC) déjà attribuée à un équipement
    sans capteur ; les habitudes se lisent sur toute la consommation, elle est retirée ensuite."""
    measured = [day for day in days if habits.days.get(day)]
    if not measured:
        return None
    given = taken or {}
    hours = [
        _without(hour, given.get(hour.moment.astimezone(UTC), 0.0) if given else 0.0)
        for day in measured
        for hour in habits.split(day)
    ]
    if all(hour.kind == "unsplit" for hour in hours):
        return Unattributed(days=len(measured))
    split = [hour for hour in hours if hour.kind != "unsplit"]
    base = sum(hour.base for hour in split)
    parts = [
        Part(kind="base", energy_kwh=round(base, 3), days=len({h.moment.date() for h in split}))
    ]
    parts[0].mean_w = max(0, round(1000 * base / len(split)))
    kinds: tuple[Kind, ...] = ("recurring", "peak", "other", "unsplit")
    for kind in kinds:
        own = [hour for hour in hours if hour.kind == kind and hour.above]
        energy = sum(hour.above for hour in own)
        if not own:
            continue
        slots, more = _slots(own) if kind in ("recurring", "peak") else ([], False)
        parts.append(
            Part(
                kind=kind,
                energy_kwh=round(energy, 3),
                days=len({hour.moment.date() for hour in own}),
                slots=slots,
                more_slots=more,
            )
        )
    place: Callable[[Hour], int] = (
        (lambda hour: hour.moment.hour) if by == "hour" else (lambda hour: hour.moment.month)
    )
    groups: dict[int, list[Hour]] = defaultdict(list)
    for hour in hours:
        groups[place(hour)].append(hour)
    # Un mois montre la moyenne de chaque heure, sur les seuls jours où elle est mesurée.
    return Unattributed(
        days=len(measured),
        parts=parts,
        bars=[
            _bar(
                start,
                groups[start],
                len({hour.moment.date() for hour in groups[start]}) if by == "hour" else 1,
            )
            for start in sorted(groups)
        ],
        refining=measured[-1] + timedelta(days=DAYS // 2) >= today,
    )
