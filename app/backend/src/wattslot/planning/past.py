"""Entrées du calcul tirées de l'historique : ligne de base, meilleure production, historique
récent de la batterie et de la piscine (lot 2.2).

Mêmes règles que la v1 (``forme_horaire_solaire.py``), mais sur les **agrégats
horaires des compteurs d'énergie** du modèle de la maison au lieu des relevés de puissance aux
10 minutes :

- consommation de la maison par heure = production plus soutirage moins injection, plus
  décharge moins charge de la batterie ;
- **ligne de base** = cette consommation moins celle des équipements planifiés, calculée jour
  par jour puis moyennée (jamais de moyenne avant la soustraction : chaque valeur est un bilan
  réel d'un jour précis), sur les 6 derniers mêmes jours de semaine que le jour visé, les plus
  récents comptant davantage, au moins 3 jours par heure ; s'y ajoute une part de l'**écart
  récent** : ce que les 3 dernières semaines ont consommé de plus ou de moins que leurs propres
  mêmes jours, heure par heure, surtout les derniers jours (``_recent_gap``). Tant qu'il n'y a
  pas 6 mêmes jours : moyenne simple de tous les jours de la fenêtre, sans écart récent ;
- fenêtres bornées à minuit aujourd'hui : seules des journées complètes, résultat stable sur
  la journée.

Une heure n'entre dans la ligne de base que si le réseau et la batterie y ont un agrégat (la
production absente vaut 0 : la nuit, elle est réellement nulle), et, pour une statistique externe
du tableau Énergie (« linky:… », publiée la veille), que si elle a été reçue : une heure ou une
journée pas encore reçue n'est pas comptée nulle.
"""

import itertools
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from time import perf_counter as time_counter
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from wattslot.aggregation import HOUR, Aggregate
from wattslot.detection import DeviceKind, Role
from wattslot.home_assistant import is_entity_id
from wattslot.home_model import (
    LINES,
    HomeModel,
    Phase,
    Supply,
    counted_sensors,
    line_shares,
    phase_gaps,
)
from wattslot.planning.forecast_quality import BaselineQuality, spread_percent
from wattslot.upstream import counted

SAME_WEEKDAY_OCCURRENCES = 6
SAFETY_WEEKS = 3  # marge contre les trous de données : fenêtre de 9 semaines (63 jours)
MIN_DAYS_PER_HOUR = 3
# Poids d'un même jour de la semaine : divisé par deux toutes les 4 semaines.
WEEKDAY_HALF_LIFE_WEEKS = 4.0
# Écart récent (``_recent_gap``) : jours relus, demi-vie de leur poids, part ajoutée. Réglé le
# 30/12/2026 en rejouant 111 journées d'une vraie maison et des maisons simulées : une simple
# moyenne des derniers jours suivait mieux un chauffage qui commence, mais doublait l'erreur
# d'une maison qui ne vit pas pareil en semaine et le week-end.
GAP_DAYS = 21
GAP_HALF_LIFE_DAYS = 5.0
GAP_SHARE = 0.75
# Écart d'une heure (kWh) au-delà duquel c'est un saut de compteur, pas une habitude : ignoré.
# Sans cela, un index entier compté en une heure fausserait tous les jours, et plus seulement
# les mêmes jours de la semaine (``spike``).
GAP_LIMIT_KWH = 12.0
BEST_PRODUCTION_DAYS = 30
RECENT_DAYS = 14
FULL_CHARGE_PERCENT = 99.5
MIN_FILTRATION_KWH = 0.05  # par jour, pour compter comme filtré

# Équipements planifiés : leur consommation est retirée de la ligne de base (le calcul la
# compte explicitement).
PLANNED_KINDS = frozenset(
    {
        DeviceKind.WATER_HEATER,
        DeviceKind.WASHING_MACHINE,
        DeviceKind.DRYER,
        DeviceKind.DISHWASHER,
        DeviceKind.POOL_PUMP,
    }
)

DaySeries = dict[date, dict[int, float]]  # jour local → heure locale → valeur


class AggregateReader(Protocol):
    def read(
        self, entity_id: str, period: str, start: datetime, end: datetime
    ) -> list[Aggregate]: ...


class RunReader:
    """Lecteur d'agrégats d'un calcul : chaque lecture (entité, période, début, fin) n'est faite
    qu'une fois, les suivantes reprennent son résultat.

    Un calcul relit sans cesse les mêmes fenêtres : la consommation habituelle lit 63 jours
    d'agrégats horaires de tous les compteurs d'énergie, fenêtre fixée par aujourd'hui seul,
    pour chaque jour calculé (aujourd'hui, demain, l'horizon, l'affectation des tâches, le
    débordement après minuit) : une douzaine de fois. Mesuré le 08/12/2026 sur la maison de
    démonstration : 4 s de lectures sur 6,3 s par calcul, 0,4 s une fois les lectures gardées.
    À ne garder que le temps d'un calcul : les agrégats changent d'une heure à l'autre."""

    def __init__(self, reader: AggregateReader) -> None:
        self._reader = reader
        self._kept: dict[tuple[str, str, datetime, datetime], list[Aggregate]] = {}
        self.seconds = 0.0  # temps passé dans les lectures faites
        self.reads = 0
        self.reused = 0

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        key = (entity_id, period, start, end)
        found = self._kept.get(key)
        if found is None:
            began = time_counter()
            found = self._reader.read(entity_id, period, start, end)
            self.seconds += time_counter() - began
            self.reads += 1
            self._kept[key] = found
        else:
            self.reused += 1
        return list(found)  # la liste de l'appelant : la garder intacte

    def __getattr__(self, name: str) -> Any:
        """Le reste (état de la reprise de l'historique…) : celui du lecteur enveloppé."""
        return getattr(self._reader, name)


@dataclass(frozen=True)
class BestProduction:
    max_kwh: float
    day: date
    days: int  # jours avec données


@dataclass(frozen=True)
class RecentHistory:
    last_full_charge: date | None
    days_without_filtration: int
    days: int


def sensors(
    model: HomeModel, roles: Iterable[Role], kinds: Iterable[DeviceKind] | None = None
) -> list[str]:
    wanted, allowed = set(roles), set(kinds) if kinds is not None else None
    return [
        sensor.entity_id
        for device in model.devices
        if allowed is None or device.kind in allowed
        for sensor in counted_sensors(device)
        if sensor.role in wanted
    ]


def window(today: date, days: int, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """[minuit il y a ``days`` jours, minuit aujourd'hui), heure locale."""
    end = datetime.combine(today, time(), zone)
    return datetime.combine(today - timedelta(days=days), time(), zone), end


def series(
    reader: AggregateReader,
    entities: Sequence[str],
    start: datetime,
    end: datetime,
    zone: ZoneInfo,
    value: str = "energy_kwh",
    combine: str = "sum",
) -> DaySeries:
    """Agrégats horaires des entités, par jour et heure locaux : sommés (énergie) ou maximum."""
    found: dict[date, dict[int, float]] = defaultdict(dict)
    for entity_id in entities:
        for aggregate in reader.read(entity_id, HOUR, start, end):
            number = getattr(aggregate, value)
            if number is None:
                continue
            local = aggregate.start.astimezone(zone)
            day, hour = found[local.date()], local.hour
            if hour not in day:
                day[hour] = number
            elif combine == "sum":
                day[hour] += number
            else:
                day[hour] = max(day[hour], number)
    return dict(found)


ENERGY_ROLES = (
    Role.ENERGY_PRODUCED,
    Role.ENERGY_IMPORTED,
    Role.ENERGY_EXPORTED,
    Role.ENERGY_CHARGED,
    Role.ENERGY_DISCHARGED,
    Role.ENERGY_CONSUMED,
)


@dataclass(frozen=True)
class Spike:
    """Agrégat horaire d'énergie impossible d'un capteur (lot 7.3) : saut de compteur."""

    entity_id: str
    device: str
    start: datetime  # heure locale
    energy_kwh: float


def spike(
    model: HomeModel,
    reader: AggregateReader,
    target: date,
    hour: int,
    today: date,
    zone: ZoneInfo,
    limit_kwh: float,
    occurrences: int = SAME_WEEKDAY_OCCURRENCES,
) -> Spike | None:
    """Origine d'une consommation de base impossible à ``hour`` le jour ``target`` : le plus
    fort agrégat horaire au-delà de ``limit_kwh``, parmi les capteurs d'énergie, sur la fenêtre
    de ``baseline`` ; à la même heure d'un même jour de la semaine d'abord."""
    start, end = window(today, (occurrences + SAFETY_WEEKS) * 7, zone)
    found: list[tuple[bool, float, Spike]] = []
    for device in model.devices:
        for sensor in device.sensors:
            if sensor.role not in ENERGY_ROLES:
                continue
            for aggregate in reader.read(sensor.entity_id, HOUR, start, end):
                energy = aggregate.energy_kwh
                if energy is None or abs(energy) <= limit_kwh:
                    continue
                local = aggregate.start.astimezone(zone)
                same = local.hour == hour and local.weekday() == target.weekday()
                found.append(
                    (same, abs(energy), Spike(sensor.entity_id, device.name, local, energy))
                )
    if not found:
        return None
    return max(found, key=lambda f: (f[0], f[1]))[2]


@dataclass(frozen=True)
class BaselineDetail:
    """Consommation de base typique par heure et données derrière elle (qualité des
    prévisions)."""

    kwh: dict[int, float]
    quality: BaselineQuality


def baseline(
    model: HomeModel,
    reader: AggregateReader,
    target: date,
    today: date,
    zone: ZoneInfo,
    occurrences: int = SAME_WEEKDAY_OCCURRENCES,
    planned: Collection[str] | None = None,
) -> dict[int, float]:
    """Consommation de base typique par heure locale (kWh), pour le jour ``target`` ; la
    consommation des équipements planifiés en est retirée : ceux dont la clé est dans
    ``planned`` (configuration, lot 3.4), sinon ceux des types ``PLANNED_KINDS``."""
    return baseline_detail(model, reader, target, today, zone, occurrences, planned).kwh


def _once(devices: Mapping[str, DaySeries], upstream: Mapping[str, str]) -> DaySeries:
    """Somme des équipements, sans compter deux fois celui dont un autre de la liste mesure déjà
    l'énergie à cette heure."""
    flat = {
        key: {(day, hour): kwh for day, by_hour in found.items() for hour, kwh in by_hour.items()}
        for key, found in devices.items()
    }
    total: DaySeries = {day: {} for found in devices.values() for day in found}
    for hours in counted(flat, upstream).values():
        for (day, hour), kwh in hours.items():
            total[day][hour] = total[day].get(hour, 0.0) + kwh
    return total


def baseline_detail(
    model: HomeModel,
    reader: AggregateReader,
    target: date,
    today: date,
    zone: ZoneInfo,
    occurrences: int = SAME_WEEKDAY_OCCURRENCES,
    planned: Collection[str] | None = None,
) -> BaselineDetail:
    """``baseline`` avec le nombre de jours derrière chaque heure et la régularité des
    journées."""
    start, end = window(today, (occurrences + SAFETY_WEEKS) * 7, zone)

    def read(roles: Iterable[Role], kinds: Iterable[DeviceKind] | None = None) -> DaySeries:
        return series(reader, sensors(model, roles, kinds), start, end, zone)

    appliances = _once(
        {
            device.key: series(
                reader,
                [
                    sensor.entity_id
                    for sensor in (counted_sensors(device) if planned is None else device.sensors)
                    if sensor.role is Role.ENERGY_CONSUMED
                ],
                start,
                end,
                zone,
            )
            for device in model.devices
            if (device.kind in PLANNED_KINDS if planned is None else device.key in planned)
        },
        model.upstream,
    )
    flows = _Flows(
        produced=read([Role.ENERGY_PRODUCED]),
        imported=read([Role.ENERGY_IMPORTED]),
        exported=read([Role.ENERGY_EXPORTED]),
        charged=read([Role.ENERGY_CHARGED]),
        discharged=read([Role.ENERGY_DISCHARGED]),
        appliances=appliances,
        has_battery=bool(sensors(model, [Role.ENERGY_CHARGED, Role.ENERGY_DISCHARGED])),
        received=received(reader, model, start, end, zone),
    )
    return _typical_detail(flows, target, occurrences)


FLOW_ROLES = (
    Role.ENERGY_PRODUCED,
    Role.ENERGY_IMPORTED,
    Role.ENERGY_EXPORTED,
    Role.ENERGY_CHARGED,
    Role.ENERGY_DISCHARGED,
)


def statistic_sensors(model: HomeModel) -> list[str]:
    """Statistiques externes (« linky:… ») parmi les flux de la maison : pas de relevé brut,
    des heures reçues de HA avec retard."""
    return [entity_id for entity_id in sensors(model, FLOW_ROLES) if not is_entity_id(entity_id)]


def received(
    reader: AggregateReader, model: HomeModel, start: datetime, end: datetime, zone: ZoneInfo
) -> DaySeries | None:
    """Heures reçues de toutes les statistiques externes des flux ; None sans statistique."""
    found: DaySeries | None = None
    for entity_id in statistic_sensors(model):
        hours = series(reader, [entity_id], start, end, zone)
        found = (
            hours
            if found is None
            else {
                day: {h: 0.0 for h in set(found[day]) & set(hours[day])}
                for day in set(found) & set(hours)
            }
        )
    return found


@dataclass(frozen=True)
class _Flows:
    """Énergies horaires dont se déduit la consommation de base, de la maison ou d'une phase."""

    produced: DaySeries
    imported: DaySeries
    exported: DaySeries
    charged: DaySeries
    discharged: DaySeries
    appliances: DaySeries  # équipements planifiés, retirés de la consommation de base
    has_battery: bool
    # Heures reçues des statistiques externes parmi ces flux (None : aucune statistique externe).
    received: DaySeries | None = None


def _typical(flows: _Flows, target: date, occurrences: int) -> dict[int, float]:
    """Consommation de base typique par heure : bilan des flux, équipements planifiés retirés,
    moyenne des mêmes jours de la semaine et écart récent."""
    return _typical_detail(flows, target, occurrences).kwh


def _measured_bases(flows: _Flows) -> DaySeries:
    """Consommation de base mesurée de chaque jour, par heure : bilan des flux, équipements
    planifiés retirés. Seulement les heures où le réseau et la batterie ont un agrégat."""
    available = set(flows.imported) | set(flows.exported)
    if flows.received is not None:
        available &= set(flows.received)
    found: DaySeries = {}
    for day in available:
        grid_hours = set(flows.imported.get(day, {})) | set(flows.exported.get(day, {}))
        battery_hours = set(flows.charged.get(day, {})) | set(flows.discharged.get(day, {}))
        hours = grid_hours & battery_hours if flows.has_battery else grid_hours
        if flows.received is not None:
            hours &= set(flows.received.get(day, {}))
        found[day] = {
            hour: flows.produced.get(day, {}).get(hour, 0.0)
            + flows.imported.get(day, {}).get(hour, 0.0)
            - flows.exported.get(day, {}).get(hour, 0.0)
            + flows.discharged.get(day, {}).get(hour, 0.0)
            - flows.charged.get(day, {}).get(hour, 0.0)
            - flows.appliances.get(day, {}).get(hour, 0.0)
            for hour in hours
        }
    return found


def _weekday_mean(bases: DaySeries, target: date, days: Iterable[date]) -> dict[int, float]:
    """Moyenne par heure de ces mêmes jours de la semaine, les plus proches de ``target``
    comptant davantage ; seulement les heures connues au moins ``MIN_DAYS_PER_HOUR`` jours."""
    values: dict[int, list[tuple[float, float]]] = defaultdict(list)
    for day in days:
        weight = 0.5 ** ((target - day).days / 7 / WEEKDAY_HALF_LIFE_WEEKS)
        for hour, kwh in bases[day].items():
            values[hour].append((weight, kwh))
    return {
        hour: sum(w * kwh for w, kwh in found) / sum(w for w, _ in found)
        for hour, found in values.items()
        if len(found) >= MIN_DAYS_PER_HOUR
    }


def _recent_gap(bases: DaySeries, occurrences: int) -> dict[int, float]:
    """Écart récent de chaque heure (kWh) : moyenne, sur les ``GAP_DAYS`` derniers jours, de la
    consommation mesurée moins celle de leurs propres mêmes jours de la semaine d'avant. Le
    rythme de la semaine reste donc dans la moyenne des mêmes jours, l'écart ne porte que ce qui
    change : chauffage qui commence, absence. Un jour sans mesure, sans mêmes jours avant lui, ou
    dont l'écart est impossible (``GAP_LIMIT_KWH``) compte pour nul."""
    if not bases:
        return {}
    newest = max(bases)
    total = sum(0.5 ** (age / GAP_HALF_LIFE_DAYS) for age in range(GAP_DAYS))
    gap: dict[int, float] = defaultdict(float)
    for age in range(GAP_DAYS):
        day = newest - timedelta(days=age)
        if day not in bases:
            continue
        before = [w for k in range(1, occurrences + 1) if (w := day - timedelta(weeks=k)) in bases]
        usual = _weekday_mean(bases, day, before)
        for hour, kwh in bases[day].items():
            if hour in usual and abs(kwh - usual[hour]) <= GAP_LIMIT_KWH:
                gap[hour] += 0.5 ** (age / GAP_HALF_LIFE_DAYS) / total * (kwh - usual[hour])
    return dict(gap)


def _kept_days(bases: DaySeries, target: date, occurrences: int) -> tuple[list[date], bool]:
    """Jours à moyenner, et s'ils sont les mêmes jours de la semaine que ``target``."""
    same_weekday = sorted((d for d in bases if d.weekday() == target.weekday()), reverse=True)
    if len(same_weekday) >= occurrences:
        return same_weekday[:occurrences], True
    return sorted(bases), False


def _values(bases: DaySeries, days: Iterable[date]) -> dict[int, list[float]]:
    values: dict[int, list[float]] = defaultdict(list)
    for day in days:
        for hour, kwh in bases[day].items():
            values[hour].append(kwh)
    return values


def _habitual(bases: DaySeries, target: date, occurrences: int) -> dict[int, float]:
    """Moyenne des mêmes jours de la semaine et écart récent, par heure."""
    kept, same = _kept_days(bases, target, occurrences)
    usual = (
        _weekday_mean(bases, target, kept)
        if same
        else {
            hour: sum(found) / len(found)
            for hour, found in _values(bases, kept).items()
            if len(found) >= MIN_DAYS_PER_HOUR
        }
    )
    # Historique trop court : la moyenne de tous les jours suit déjà ce qui change, et le rejeu
    # était moins bon avec l'écart en plus.
    gap = _recent_gap(bases, occurrences) if same else {}
    return {
        hour: max(0.0, mean + GAP_SHARE * gap.get(hour, 0.0))
        for hour, mean in sorted(usual.items())
    }


def baseline_part(
    parts: DaySeries, target: date, occurrences: int = SAME_WEEKDAY_OCCURRENCES
) -> dict[int, float]:
    """Ce qu'une partie de la consommation de base pèse dans celle prévue pour ``target``, par
    heure : le même calcul que ``baseline``, sur les mêmes jours. ``parts`` : son énergie de chaque
    heure mesurée, nulle comprise."""
    return _habitual({d: hours for d, hours in parts.items() if d != target}, target, occurrences)


def _typical_detail(flows: _Flows, target: date, occurrences: int) -> BaselineDetail:
    """``_typical`` avec les jours moyennés par heure et l'écart des journées complètes."""
    bases = {day: hours for day, hours in _measured_bases(flows).items() if day != target}
    kept, same = _kept_days(bases, target, occurrences)
    values = _values(bases, kept)
    typical = _habitual(bases, target, occurrences)
    # Journées complètes (24 heures), pour la régularité.
    totals = [sum(bases[day].values()) for day in kept if len(bases[day]) == 24]
    quality = BaselineQuality(
        days_per_hour=tuple(len(values.get(hour, ())) for hour in range(24)),
        same_weekday=same,
        spread_percent=spread_percent(totals),
    )
    return BaselineDetail(typical, quality)


def _weighted(
    reader: AggregateReader,
    weights: dict[str, float],
    start: datetime,
    end: datetime,
    zone: ZoneInfo,
) -> DaySeries:
    """Agrégats horaires des entités, chacune comptée pour sa part, par jour et heure locaux."""
    found: dict[date, dict[int, float]] = defaultdict(lambda: defaultdict(float))
    for entity_id, weight in weights.items():
        for day, by_hour in series(reader, [entity_id], start, end, zone).items():
            for hour, kwh in by_hour.items():
                found[day][hour] += weight * kwh
    return {day: dict(by_hour) for day, by_hour in found.items()}


def baseline_by_phase(
    model: HomeModel,
    reader: AggregateReader,
    target: date,
    today: date,
    zone: ZoneInfo,
    occurrences: int = SAME_WEEKDAY_OCCURRENCES,
    planned: Collection[str] | None = None,
) -> dict[Phase, dict[int, float]]:
    """Consommation de base typique de chaque phase, par heure locale (kWh), comme
    ``baseline`` mais avec les seuls flux de la phase : capteurs du réseau qui la mesurent,
    solaire, batteries et équipements planifiés qui y sont branchés (un tiers pour un
    équipement triphasé).

    Vide quand elle ne se mesure pas : maison en monophasé, une phase sans capteur de
    soutirage, ou une installation solaire ou une batterie dont la phase n'est pas connue (sa
    production ou sa décharge manquerait au bilan d'une phase)."""
    if model.supply is not Supply.THREE or any(phase_gaps(model)):
        return {}
    grid = [
        sensor
        for device in model.devices
        if device.kind is DeviceKind.GRID
        for sensor in device.sensors
        if sensor.phase in LINES
    ]
    start, end = window(today, (occurrences + SAFETY_WEEKS) * 7, zone)

    def flow(line: Phase, role: Role, keys: Collection[str] | None = None) -> DaySeries:
        """Énergie d'un rôle sur la phase ; ``keys`` : les seuls équipements de ces clés."""
        weights: dict[str, float] = {}
        for device in model.devices:
            share = line_shares(device.phase).get(line, 0.0)
            if share == 0 or (keys is not None and device.key not in keys):
                continue
            for sensor in device.sensors:
                if sensor.role is role:
                    weights[sensor.entity_id] = share
        return _weighted(reader, weights, start, end, zone)

    def of_grid(line: Phase, role: Role) -> DaySeries:
        entities = [s.entity_id for s in grid if s.phase is line and s.role is role]
        return series(reader, entities, start, end, zone)

    if planned is None:
        planned = [d.key for d in model.devices if d.kind in PLANNED_KINDS]
    found: dict[Phase, dict[int, float]] = {}
    for line in LINES:
        charged = flow(line, Role.ENERGY_CHARGED)
        discharged = flow(line, Role.ENERGY_DISCHARGED)
        flows = _Flows(
            produced=flow(line, Role.ENERGY_PRODUCED),
            imported=of_grid(line, Role.ENERGY_IMPORTED),
            exported=of_grid(line, Role.ENERGY_EXPORTED),
            charged=charged,
            discharged=discharged,
            appliances=_once(
                {key: flow(line, Role.ENERGY_CONSUMED, [key]) for key in planned}, model.upstream
            ),
            has_battery=bool(charged or discharged),
        )
        found[line] = _typical(flows, target, occurrences)
    return found


def best_production(
    model: HomeModel, reader: AggregateReader, today: date, zone: ZoneInfo
) -> BestProduction | None:
    """Meilleure production journalière des 30 derniers jours complets."""
    start, end = window(today, BEST_PRODUCTION_DAYS, zone)
    produced = series(reader, sensors(model, [Role.ENERGY_PRODUCED]), start, end, zone)
    totals = {day: sum(by_hour.values()) for day, by_hour in produced.items()}
    if not totals:
        return None
    best = max(totals, key=lambda day: totals[day])
    return BestProduction(round(totals[best], 2), best, len(totals))


def recent_history(
    model: HomeModel, reader: AggregateReader, today: date, zone: ZoneInfo
) -> RecentHistory | None:
    """Dernière journée où la batterie a été pleine, et jours consécutifs sans filtration de la
    piscine, sur les 14 journées complètes précédentes ; None sans relevé de SoC."""
    start, end = window(today, RECENT_DAYS, zone)
    soc = series(reader, sensors(model, [Role.STATE_OF_CHARGE]), start, end, zone, "max", "max")
    if not soc:
        return None
    full = [day for day, by_hour in soc.items() if max(by_hour.values()) >= FULL_CHARGE_PERCENT]
    pool = sensors(model, [Role.ENERGY_CONSUMED], [DeviceKind.POOL_PUMP])
    without = days_without_running(reader, pool, today, zone)
    return RecentHistory(max(full) if full else None, without, RECENT_DAYS)


def days_without_running(
    reader: AggregateReader, entities: Sequence[str], today: date, zone: ZoneInfo
) -> int:
    """Journées complètes consécutives, avant aujourd'hui, où ces compteurs d'énergie n'ont pas
    bougé (moins de ``MIN_FILTRATION_KWH``), sur ``RECENT_DAYS`` jours au plus."""
    start, end = window(today, RECENT_DAYS, zone)
    energy = series(reader, entities, start, end, zone)
    without = 0
    for offset in range(1, RECENT_DAYS + 1):
        if sum(energy.get(today - timedelta(days=offset), {}).values()) >= MIN_FILTRATION_KWH:
            break
        without += 1
    return without


# --- Rendements de la batterie par sens ----------------------------------------------------

EFFICIENCY_DAYS = 30
STILL_COUNTER_KWH = 0.005  # variation d'un compteur sous laquelle il est immobile sur l'heure
MIN_EFFICIENCY_KWH = 5.0  # énergie minimale dans chaque sens pour retenir la mesure
MIN_PLAUSIBLE = 0.5  # en dessous : mesure aberrante ; au-dessus de 100 % : plafonnée


@dataclass(frozen=True)
class BatteryEfficiencies:
    """Rendements de la batterie par sens, rapportés à l'énergie stockée qu'elle annonce."""

    ok: bool
    message: str | None = None
    charge_percent: float | None = None
    discharge_percent: float | None = None
    raw_charge_percent: float | None = None
    raw_discharge_percent: float | None = None
    charged_kwh: float = 0.0
    discharged_kwh: float = 0.0
    charge_hours: int = 0
    discharge_hours: int = 0
    days: float = 0.0


def efficiencies_from_hours(
    stored_end: dict[datetime, float],
    charged: dict[datetime, float],
    discharged: dict[datetime, float],
) -> BatteryEfficiencies:
    """Méthode de la v1 (``rendements_depuis_releves``) sur des heures : une heure où seule la
    charge avance compte pour la charge (rendement = hausse du stock / énergie chargée), une
    heure où seule la décharge avance compte pour la décharge (énergie restituée / baisse du
    stock). Les heures mixtes ou immobiles sont écartées. Clés : début des heures (UTC) ;
    ``stored_end`` : énergie stockée à la fin de chaque heure."""
    hours = sorted(stored_end)
    if not hours or not charged or not discharged:
        return BatteryEfficiencies(ok=False, message="capteur sans relevé")
    totals = {"charge_ac": 0.0, "charge_stock": 0.0, "discharge_ac": 0.0, "discharge_stock": 0.0}
    counts = {"charge": 0, "discharge": 0}
    for previous, hour in itertools.pairwise(hours):
        if hour - previous != timedelta(hours=1):
            continue  # trou dans les mesures : pas de variation du stock sur l'heure
        d_stock = stored_end[hour] - stored_end[previous]
        d_charge, d_discharge = charged.get(hour, 0.0), discharged.get(hour, 0.0)
        if d_charge < 0 or d_discharge < 0:
            continue
        charging, discharging = d_charge > STILL_COUNTER_KWH, d_discharge > STILL_COUNTER_KWH
        if charging and not discharging:
            totals["charge_ac"] += d_charge
            totals["charge_stock"] += d_stock
            counts["charge"] += 1
        elif discharging and not charging:
            totals["discharge_ac"] += d_discharge
            totals["discharge_stock"] -= d_stock
            counts["discharge"] += 1
    base = BatteryEfficiencies(
        ok=False,
        charged_kwh=round(totals["charge_ac"], 2),
        discharged_kwh=round(totals["discharge_ac"], 2),
        charge_hours=counts["charge"],
        discharge_hours=counts["discharge"],
        days=round((hours[-1] - hours[0]).total_seconds() / 86400, 1),
    )
    if (
        min(totals["charge_ac"], totals["discharge_ac"]) < MIN_EFFICIENCY_KWH
        or totals["discharge_stock"] <= 0
    ):
        return replace(base, message="pas assez d'énergie échangée")
    raw_charge = totals["charge_stock"] / totals["charge_ac"]
    raw_discharge = totals["discharge_ac"] / totals["discharge_stock"]
    base = replace(
        base,
        raw_charge_percent=round(raw_charge * 100, 1),
        raw_discharge_percent=round(raw_discharge * 100, 1),
    )
    if min(raw_charge, raw_discharge) < MIN_PLAUSIBLE:
        return replace(base, message="rendement mesuré aberrant")
    return replace(
        base,
        ok=True,
        charge_percent=round(min(1.0, raw_charge) * 100, 1),
        discharge_percent=round(min(1.0, raw_discharge) * 100, 1),
    )


def battery_efficiencies(
    model: HomeModel, reader: AggregateReader, today: date, zone: ZoneInfo
) -> BatteryEfficiencies:
    """Rendements par sens sur les 30 derniers jours complets. L'énergie stockée en fin d'heure
    vient du SoC en fin d'heure (``wattslot:last`` des agrégats) et de la capacité de la batterie ;
    les statistiques reprises de HA n'en ont pas : la mesure commence avec l'ingestion."""
    start, end = window(today, EFFICIENCY_DAYS, zone)
    stored: dict[datetime, float] = defaultdict(float)
    charged: dict[datetime, float] = defaultdict(float)
    discharged: dict[datetime, float] = defaultdict(float)
    for device in model.devices:
        if device.kind is not DeviceKind.BATTERY:
            continue
        for sensor in device.sensors:
            for aggregate in reader.read(sensor.entity_id, HOUR, start, end):
                hour = aggregate.start.astimezone(UTC)
                if sensor.role is Role.STATE_OF_CHARGE and aggregate.last is not None:
                    if device.capacity_kwh:
                        stored[hour] += aggregate.last * device.capacity_kwh / 100
                elif sensor.role is Role.ENERGY_CHARGED and aggregate.energy_kwh is not None:
                    charged[hour] += aggregate.energy_kwh
                elif sensor.role is Role.ENERGY_DISCHARGED and aggregate.energy_kwh is not None:
                    discharged[hour] += aggregate.energy_kwh
    return efficiencies_from_hours(dict(stored), dict(charged), dict(discharged))
