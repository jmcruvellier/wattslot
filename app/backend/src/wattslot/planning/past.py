"""Entrées du calcul tirées de l'historique : ligne de base, meilleure production, historique
récent de la batterie et de la piscine (lot 2.2).

Mêmes règles que la v1 (``forme_horaire_solaire.py``), mais sur les **agrégats
horaires des compteurs d'énergie** du modèle de la maison au lieu des relevés de puissance aux
10 minutes :

- consommation de la maison par heure = production plus soutirage moins injection, plus
  décharge moins charge de la batterie ;
- **ligne de base** = cette consommation moins celle des équipements planifiés, calculée jour
  par jour puis moyennée (jamais de moyenne avant la soustraction : chaque valeur est un bilan
  réel d'un jour précis), sur les 6 derniers mêmes jours de semaine que le jour visé (tous les
  jours de la fenêtre tant qu'il n'y en a pas 6), au moins 3 jours par heure ;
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
    moyenne des mêmes jours de la semaine."""
    return _typical_detail(flows, target, occurrences).kwh


def _typical_detail(flows: _Flows, target: date, occurrences: int) -> BaselineDetail:
    """``_typical`` avec les jours moyennés par heure et l'écart des journées complètes."""
    produced, imported, exported = flows.produced, flows.imported, flows.exported
    charged, discharged, appliances = flows.charged, flows.discharged, flows.appliances
    has_battery = flows.has_battery
    available = set(imported) | set(exported)
    if flows.received is not None:
        available &= set(flows.received)
    same_weekday = sorted(
        (d for d in available if d.weekday() == target.weekday() and d != target), reverse=True
    )
    kept = set(same_weekday[:occurrences]) if len(same_weekday) >= occurrences else None

    values: dict[int, list[float]] = defaultdict(list)
    totals: list[float] = []  # journées complètes (24 heures), pour la régularité
    for day in sorted(available):
        if day == target or (kept is not None and day not in kept):
            continue
        grid_hours = set(imported.get(day, {})) | set(exported.get(day, {}))
        battery_hours = set(charged.get(day, {})) | set(discharged.get(day, {}))
        hours = grid_hours & battery_hours if has_battery else grid_hours
        if flows.received is not None:
            hours &= set(flows.received.get(day, {}))
        day_total = 0.0
        for hour in hours:
            house = (
                produced.get(day, {}).get(hour, 0.0)
                + imported.get(day, {}).get(hour, 0.0)
                - exported.get(day, {}).get(hour, 0.0)
                + discharged.get(day, {}).get(hour, 0.0)
                - charged.get(day, {}).get(hour, 0.0)
            )
            base = house - appliances.get(day, {}).get(hour, 0.0)
            values[hour].append(base)
            day_total += base
        if len(hours) == 24:
            totals.append(day_total)
    kwh = {
        hour: max(0.0, sum(found) / len(found))
        for hour, found in sorted(values.items())
        if len(found) >= MIN_DAYS_PER_HOUR
    }
    quality = BaselineQuality(
        days_per_hour=tuple(len(values.get(hour, ())) for hour in range(24)),
        same_weekday=kept is not None,
        spread_percent=spread_percent(totals),
    )
    return BaselineDetail(kwh, quality)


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
