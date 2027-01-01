"""Historique de la maison pour l'interface « Synthèse » : bilan d'un jour, d'un mois ou d'une
année, équipements sur une période, cycles et carnet d'un équipement. Lecture seule, sauf le
carnet (``device_notes``) ; rien n'est relancé, aucun plan n'est recalculé.

Les énergies viennent des **agrégats horaires** des compteurs (``aggregation.py``), corrections
comprises, et les cycles du **journal** (``planning/journal.py``). Pour aujourd'hui et les jours de
l'horizon, les heures à venir sont celles du plan gardé, marquées ``measured=False``.

Rien n'est inventé : une heure sans mesure du réseau (ou de la batterie) reste sans valeur et
n'entre dans aucun total, un jour dont le prix n'est pas connu n'est pas chiffré. Chaque bilan dit
combien d'heures manquent (``hours_missing``) et combien ont un prix (``hours_priced``).

**Origine de l'énergie**, heure par heure : le soleil part d'abord au réseau (ce que compte le
compteur), puis dans la batterie, puis dans la maison ; le reste de la charge vient du réseau. La
batterie garde la part de chaque origine : l'autonomie ne compte que le soleil, direct ou passé par
la batterie, jamais une charge achetée en heures creuses.
"""

import asyncio
import logging
import sqlite3
import time as time_module
from collections import defaultdict
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta
from statistics import median
from typing import Any, Literal, NamedTuple, Protocol
from zoneinfo import ZoneInfo

import anyio.to_thread
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from wattslot import (
    configuration,
    cycle_history,
    day_weather,
    home_model,
    quality,
    unattributed,
    unmetered,
    upstream,
)
from wattslot.aggregation import HOUR, QUARTER
from wattslot.assistant.tools import live_tariff_context
from wattslot.configuration import Behavior, Configuration
from wattslot.day_carbon import Intensity, recorded_carbon
from wattslot.day_power import PowerPoint, power_points
from wattslot.day_prices import recorded_prices
from wattslot.day_weather import CurrentWeather, DayWeather
from wattslot.daylight import Daylight, daylight_of
from wattslot.detection import ENERGY_ROLES, DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel
from wattslot.open_hours import (
    BatteryLevels,
    OpenHour,
    OpenLevel,
    Sensors,
    battery_groups,
    open_hours,
)
from wattslot.planning import (
    actual,
    declared,
    ended,
    forecast_accuracy,
    forecast_archive,
    live,
    weather,
)
from wattslot.planning.appliances import Cycle, significant
from wattslot.planning.forecast_accuracy import FirstForecast, ForecastAccuracy, MeasuredHour
from wattslot.planning.forecast_gaps import DEVICES_KEY, Decisions, Facts
from wattslot.planning.journal import Appliance, CycleJournal, cycle_appliances
from wattslot.planning.open_meteo import position
from wattslot.planning.past import AggregateReader
from wattslot.planning.store import PlanStore
from wattslot.tariff import Tariff, TariffContext
from wattslot.unmetered import AnnouncedRun, Estimate, UnmeteredRow
from wattslot.views.day import LATER_KINDS, DayView, Kind
from wattslot.views.now import STALE_AFTER
from wattslot.views.timeline import Bar

logger = logging.getLogger(__name__)
router = APIRouter()

WARM_UP_DELAY_S = 90.0  # après le démarrage, le temps que la maison soit connectée
QUARTER_LENGTH = timedelta(minutes=15)

ZERO_KWH = 0.0005
# Équipements branchés derrière un autre : leur somme peut le dépasser un peu, les compteurs ne
# sont pas relevés au même instant ni avec la même finesse.
EXCEEDED_SHARE = 0.05
EXCEEDED_KWH = 0.05
# Compteur inchangé (``unchanged_since``) : rien depuis ce nombre de jours, après une consommation
# presque chaque jour du mois d'avant. Un appareil qui sert de temps en temps n'est pas signalé.
UNCHANGED_DAYS = 14
STEADY_DAYS, STEADY_LEAST = 30, 27
SHOWN_KWH = 0.05  # en dessous, la frise ne montre pas de cycle (réveil de veille)
RUN_KWH_PER_HOUR = 0.05  # au-dessus : un équipement sans cycle est dit en marche
SILENCE = timedelta(minutes=10)  # sans aucun relevé de toute la maison : mesures interrompues
# Heures lues avant chaque mois : origine de l'énergie que la batterie y rend.
WARM_UP = timedelta(days=7)
NIGHT_WAIT = timedelta(hours=3)  # au-delà, les heures d'un cycle de minuit sont lues ou perdues
CACHE_S = 300.0  # bilan d'une période gardé : une année lit tous les compteurs
HISTORY_MONTHS = 12
USUAL_DAYS = 90  # cycles d'avant, auxquels un cycle est comparé
USUAL_CYCLES = 5  # moins de cycles : pas de comparaison
ALERT_DAYS = 7  # un cycle inhabituel plus ancien n'est plus signalé
LONG_RATIO, LONG_MIN = 1.5, 45  # durée : au moins moitié plus longue, et de 45 minutes
POWER_RATIO = 0.25  # puissance : écart d'au moins un quart, sur la moyenne et sur la pointe
STRONGER = 1.1  # écart nettement plus fort que celui déjà jugé normal
MAX_CYCLES = 600  # quinze mois d'un appareil lancé chaque jour
# Ce que l'utilisateur répond d'un cycle. Une note ou un entretien rattaché à un cycle n'en est pas
# un : il n'arrête pas son alerte, et n'efface pas un jugement.
JUDGEMENTS = ("normal", "fault", "unknown")
NOTE_MARGIN = timedelta(minutes=30)  # départ d'un cycle déplacé depuis sa note

FLOW_KEYS = {
    Role.ENERGY_PRODUCED: "production",
    Role.ENERGY_IMPORTED: "imported",
    Role.ENERGY_EXPORTED: "exported",
    Role.ENERGY_CHARGED: "charged",
    Role.ENERGY_DISCHARGED: "discharged",
}


# --- Heures -----------------------------------------------------------------------------------


@dataclass
class Flow:
    """Énergies d'une heure (kWh) ; ``None`` : pas de mesure."""

    start: datetime  # heure locale
    measured: bool = True
    production: float | None = None
    imported: float | None = None
    exported: float | None = None
    charged: float | None = None
    discharged: float | None = None
    # Parts de la consommation, remplies par ``attribute``.
    consumption: float | None = None
    solar: float = 0.0
    battery: float = 0.0
    battery_grid: float = 0.0  # part de ``battery`` chargée sur le réseau
    grid: float = 0.0
    grid_charge: float = 0.0  # acheté pour charger la batterie : hors de la consommation

    @property
    def grid_share(self) -> float:
        """Part achetée de la consommation de l'heure, batterie chargée au réseau exclue (elle a
        été payée à la charge)."""
        return min(1.0, self.grid / self.consumption) if self.consumption else 0.0


def _plus(value: float | None) -> float:
    return max(0.0, value or 0.0)


def attribute(flows: Iterable[Flow], capacity_kwh: float, solar: bool, battery: bool) -> None:
    """Consommation de chaque heure et ses origines. Sans mesure du réseau, ou de la batterie
    d'une maison qui en a une, l'heure reste sans consommation ; une production absente vaut 0
    (la nuit, le compteur ne bouge pas)."""
    from_solar, from_grid = 0.0, 0.0  # énergie gardée par la batterie, selon son origine
    for flow in flows:
        known = flow.imported is not None or (solar and flow.exported is not None)
        if battery and flow.charged is None and flow.discharged is None:
            known = False
        if not known:
            continue
        produced, bought = _plus(flow.production), _plus(flow.imported)
        sold, stored, given = _plus(flow.exported), _plus(flow.charged), _plus(flow.discharged)
        flow.consumption = max(0.0, produced + bought - sold + given - stored)
        kept = max(0.0, produced - sold)
        solar_charge = min(stored, kept)
        grid_charge = stored - solar_charge
        flow.solar = kept - solar_charge
        flow.battery = max(0.0, given - max(0.0, sold - produced))
        flow.grid = max(0.0, bought - grid_charge)
        flow.grid_charge = min(bought, grid_charge)
        # Arrondis des compteurs : les parts ne dépassent jamais la consommation.
        total = flow.solar + flow.battery + flow.grid
        if total > ZERO_KWH and abs(total - flow.consumption) > ZERO_KWH:
            scale = flow.consumption / total
            flow.solar, flow.battery, flow.grid = (
                flow.solar * scale,
                flow.battery * scale,
                flow.grid * scale,
            )
        held = from_solar + from_grid
        share = from_grid / held if held > ZERO_KWH else (0.0 if solar else 1.0)
        flow.battery_grid = flow.battery * share
        from_solar = max(0.0, from_solar - given * (1 - share)) + solar_charge
        from_grid = max(0.0, from_grid - given * share) + grid_charge
        held = from_solar + from_grid
        if capacity_kwh > 0 and held > capacity_kwh:  # pertes : jamais plus que la batterie
            from_solar, from_grid = (
                from_solar * capacity_kwh / held,
                from_grid * capacity_kwh / held,
            )


def day_bounds(first: date, last: date, zone: ZoneInfo) -> tuple[datetime, datetime]:
    return (
        datetime.combine(first, time(), zone),
        datetime.combine(last + timedelta(days=1), time(), zone),
    )


def _hours_between(start: datetime, end: datetime, zone: ZoneInfo) -> list[datetime]:
    """Débuts des heures de [start, end), en heure locale ; 23 ou 25 heures les jours de
    changement d'heure."""
    found, moment = [], start.astimezone(UTC)
    while moment < end:
        found.append(moment.astimezone(zone))
        moment += timedelta(hours=1)
    return found


class HouseReader(AggregateReader, Protocol):
    """Agrégats, et l'énergie horaire seule (``Aggregator``)."""

    def hour_energy(
        self, entity_id: str, start: datetime, end: datetime
    ) -> dict[datetime, float]: ...


def read_hours(
    reader: HouseReader,
    entities: Iterable[str],
    start: datetime,
    end: datetime,
    limit_kwh: float,
) -> dict[datetime, float]:
    """Énergie de chaque heure (instant UTC), entités sommées ; une valeur impossible est
    écartée comme une mesure absente."""
    found: dict[datetime, float] = {}
    for entity_id in entities:
        for moment, value in reader.hour_energy(entity_id, start, end).items():
            if value < -ZERO_KWH or value > limit_kwh:
                continue
            found[moment] = found.get(moment, 0.0) + max(0.0, value)
    return found


# --- Maison -----------------------------------------------------------------------------------


@dataclass
class House:
    """Ce que le bilan sait de la maison, lu une fois par requête."""

    home: HomeModel
    saved: Configuration
    reader: HouseReader
    zone: ZoneInfo
    tariff: Tariff
    context: TariffContext
    limit_kwh: float
    prices: dict[date, tuple[dict[int, float], dict[int, float]]] = field(default_factory=dict)
    recorded: Mapping[date, tuple[dict[int, float], dict[int, float]]] = field(default_factory=dict)
    # Intensité carbone gardée (``day_carbon.py``), et si une entité la donne aujourd'hui.
    carbon: Mapping[date, Mapping[int, Intensity]] = field(default_factory=dict)
    carbon_followed: bool = False
    # Compteurs dont HA n'a plus de valeur, et leur dernier relevé (``Ingestor.absent``).
    absent: Mapping[str, datetime] = field(default_factory=dict)

    @property
    def solar(self) -> bool:
        return any(d.kind is DeviceKind.SOLAR for d in self.home.devices)

    @property
    def batteries(self) -> list[HomeDevice]:
        return [d for d in self.home.devices if d.kind is DeviceKind.BATTERY]

    @property
    def capacity_kwh(self) -> float:
        return sum(d.capacity_kwh or 0.0 for d in self.batteries)

    def prices_of(self, day: date) -> tuple[dict[int, float], dict[int, float]] | None:
        """(prix d'achat, prix de vente) par heure ; ``None`` quand le prix du jour n'est pas
        connu : couleur ou prix publié d'un jour passé que l'application n'avait pas encore
        noté. Aucun prix de remplacement."""
        if day not in self.prices:
            if day in self.recorded:
                self.prices[day] = self.recorded[day]
            elif self.tariff.known(day, self.context):
                self.prices[day] = (
                    self.tariff.hourly(day, self.context),
                    self.tariff.export_hourly(day, self.context),
                )
        return self.prices.get(day)

    def intensity(self, flow: Flow) -> Intensity | None:
        """Intensité gardée de l'heure ; une valeur seulement prolongée ne vaut pas pour une heure
        mesurée."""
        found = self.carbon.get(flow.start.date(), {}).get(flow.start.hour)
        return None if found is None or (flow.measured and found[1] == "assumed") else found

    def flows(self, start: datetime, end: datetime) -> list[Flow]:
        """Heures mesurées de [start, end), origines comprises.

        L'origine de l'énergie de la batterie se suit mois par mois, toujours depuis le même
        moment (``origin``) : un jour lu seul, dans son mois ou dans son année a la même autonomie.
        Partie chaque fois du début de la période, elle différait d'un point entre le bilan d'un
        jour et celui du mois (28/12/2026)."""
        found: list[Flow] = []
        while start < end:
            following = month_end(start.date()) + timedelta(days=1)
            stop = min(end, datetime.combine(following, time(), self.zone))
            flows = self.metered(self.origin(start), stop)
            attribute(flows, self.capacity_kwh, self.solar, bool(self.batteries))
            found += [flow for flow in flows if flow.start >= start]
            start = stop
        return found

    def origin(self, moment: datetime) -> datetime:
        """D'où partir pour savoir ce que la batterie contient à ``moment``."""
        first = moment.astimezone(self.zone).date().replace(day=1)
        return datetime.combine(first - WARM_UP, time(), self.zone)

    def metered(self, start: datetime, end: datetime) -> list[Flow]:
        """Compteurs de chaque heure de [start, end), sans l'origine de l'énergie."""
        by_key: dict[str, dict[datetime, float]] = {}
        for role, key in FLOW_KEYS.items():
            entities = [
                s.entity_id
                for d in self.home.devices
                for s in home_model.counted_sensors(d)
                if s.role is role
            ]
            if entities:
                by_key[key] = read_hours(self.reader, entities, start, end, self.limit_kwh)
        flows = []
        for moment in _hours_between(start, end, self.zone):
            instant = moment.astimezone(UTC)
            flow = Flow(moment)
            for key, values in by_key.items():
                setattr(flow, key, values.get(instant))
            flows.append(flow)
        return flows

    def consumption_of(
        self, device: HomeDevice, start: datetime, end: datetime
    ) -> dict[datetime, float]:
        """Une heure sans relevé d'un capteur disparu n'est pas une heure à zéro : l'agrégation y
        écrit 0 (le compteur n'a pas bougé), elle est ici sans mesure (28/12/2026)."""
        entities = [
            s.entity_id
            for s in home_model.counted_sensors(device)
            if s.role is Role.ENERGY_CONSUMED
        ]
        found = read_hours(self.reader, entities, start, end, self.limit_kwh)
        if not self.lost(device):
            return found
        last = max(self.absent[e] for e in entities)
        return {moment: kwh for moment, kwh in found.items() if kwh > 0 or moment < last}

    def lost(self, device: HomeDevice) -> bool:
        """Aucun compteur de cet équipement n'a de valeur dans HA en ce moment."""
        entities = [
            s.entity_id
            for s in home_model.counted_sensors(device)
            if s.role is Role.ENERGY_CONSUMED
        ]
        return bool(entities) and all(e in self.absent for e in entities)

    def levels(self, start: datetime, end: datetime, period: str = HOUR) -> dict[datetime, float]:
        """État de charge (%) à la fin de chaque heure (ou ``period``), pondéré par la capacité ;
        rien pour une heure où l'une des batteries n'a pas de relevé, ni quand l'une de plusieurs
        batteries n'a pas de capacité connue : leur moyenne ne dirait rien de l'énergie gardée."""
        if len(self.batteries) > 1 and not all(d.capacity_kwh for d in self.batteries):
            return {}
        each: list[tuple[float, dict[datetime, float]]] = []
        for device in self.batteries:
            entity = next(
                (s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None
            )
            if entity is None:
                return {}
            each.append(
                (
                    device.capacity_kwh or 1.0,
                    {
                        a.start.astimezone(UTC): value
                        for a in self.reader.read(entity, period, start, end)
                        if (value := a.last if a.last is not None else a.mean) is not None
                    },
                )
            )
        if not each:
            return {}
        common = set.intersection(*(set(values) for _, values in each))
        total = sum(weight for weight, _ in each)
        return {
            moment: round(sum(w * values[moment] for w, values in each) / total, 1)
            for moment in common
        }

    def highest_level(self, start: datetime, end: datetime) -> tuple[float, datetime] | None:
        """(niveau le plus haut, quart d'heure où il est atteint) : le maximum relevé, et non le
        plus haut des niveaux de fin d'heure, qui manque une batterie pleine à 11 h 20 et déjà
        entamée à midi. Plusieurs batteries : leur niveau commun à la fin de chaque quart
        d'heure, le maximum de chacune n'étant pas atteint au même moment."""
        for period in (QUARTER, HOUR):
            if len(self.batteries) == 1:
                entity = next(
                    (
                        s.entity_id
                        for s in self.batteries[0].sensors
                        if s.role is Role.STATE_OF_CHARGE
                    ),
                    None,
                )
                values = {
                    a.start.astimezone(UTC): value
                    for a in (self.reader.read(entity, period, start, end) if entity else [])
                    if (value := a.max if a.max is not None else a.last) is not None
                }
            else:
                values = self.levels(start, end, period)
            if values:
                best = max(sorted(values), key=lambda moment: values[moment])
                return round(values[best], 1), best
        return None


def measured_end(state: Any, flows: Sequence[Flow], now: datetime) -> datetime | None:
    """Fin des heures déjà mesurées : celle qu'annonce l'agrégation, sinon (démarrage récent, HA
    pas encore relu) la dernière heure close qui a une mesure."""
    until: datetime | None = state.aggregator.status().complete_until.get(HOUR)
    if until is not None:
        return min(until, now)
    hour = timedelta(hours=1)
    closed = [f.start + hour for f in flows if f.consumption is not None and f.start + hour <= now]
    return max(closed, default=None)


def _absent(state: Any, home: HomeModel) -> dict[str, datetime]:
    ingestor = getattr(state, "ingestor", None)
    if ingestor is None:
        return {}
    found: dict[str, datetime] = ingestor.absent(
        s.entity_id for d in home.devices for s in d.sensors if s.role is Role.ENERGY_CONSUMED
    )
    return found


async def house_of(state: Any) -> House:
    if state.aggregator is None:
        raise HTTPException(status_code=503, detail="not_connected")
    saved = configuration.load(state.graph)
    home = upstream.attached(
        home_model.load(state.graph),
        getattr(getattr(state, "home_assistant", None), "energy_preferences", None),
        state.database,
    )
    state.upstream = tuple(sorted(home.upstream.items()))  # bilans gardés (``_data_version``)
    zone = state.raw.zone
    tariff = configuration.tariff_of(saved)
    context = await live_tariff_context(state, tariff, datetime.now(UTC).astimezone(zone).date())
    return House(
        home=home,
        saved=saved,
        reader=state.aggregator,
        zone=zone,
        tariff=tariff,
        context=context,
        limit_kwh=quality.house_limit_kwh(home, saved),
        recorded=recorded_prices(state.database),
        carbon=recorded_carbon(state.database),
        carbon_followed=bool(saved.objective and saved.objective.co2_entity),
        absent=_absent(state, home),
    )


# --- Bilan ------------------------------------------------------------------------------------


class Balance(BaseModel):
    """Bilan d'une période : chaque total porte sur les heures connues seulement."""

    hours: int = 0  # heures connues, mesurées ou prévues
    hours_planned: int = 0  # dont prévues
    hours_missing: int = 0  # heures passées sans mesure
    hours_priced: int = 0  # heures connues dont le prix l'est aussi
    consumption_kwh: float | None = None
    solar_kwh: float | None = None  # soleil consommé directement
    battery_kwh: float | None = None  # rendu à la maison par la batterie
    battery_grid_kwh: float | None = None  # dont chargé sur le réseau
    grid_off_peak_kwh: float | None = None
    grid_peak_kwh: float | None = None  # heures pleines, ou prix unique
    grid_unpriced_kwh: float | None = None  # acheté à un prix inconnu
    production_kwh: float | None = None
    import_kwh: float | None = None  # au compteur, charge de la batterie comprise
    export_kwh: float | None = None
    # Où est allée la production, avec ``solar_kwh`` : leur somme fait ``production_kwh``.
    solar_charge_kwh: float | None = None  # gardée par la batterie
    solar_export_kwh: float | None = None  # envoyée au réseau sans passer par la batterie
    charge_kwh: float | None = None
    grid_charge_kwh: float | None = None  # dont achetée au réseau, hors de la consommation
    discharge_kwh: float | None = None
    autonomy_percent: float | None = None  # part de la consommation venue du soleil
    self_consumption_percent: float | None = None  # part de la production gardée sur place
    cost_eur: float | None = None  # abonnement compris, revente déduite
    subscription_eur: float | None = None
    export_income_eur: float | None = None
    # Même consommation, tout achetée au réseau : sans panneaux ni batterie.
    reference_cost_eur: float | None = None
    # D'où vient l'écart entre les deux coûts, sur les mêmes heures : ce que le soleil direct et la
    # batterie ont évité d'acheter, moins ce qui a été acheté sans être consommé (la recharge de la
    # batterie). Avec ``export_income_eur``, leur somme est l'économie de la maison.
    saved_solar_eur: float | None = None
    saved_battery_eur: float | None = None
    recharge_eur: float | None = None
    # CO₂ des achats au réseau, sur les seules heures dont l'intensité est connue : ``None`` sans
    # aucune, jamais zéro. ``co2_import_kwh`` : l'achat que ces heures représentent.
    co2_kg: float | None = None
    co2_import_kwh: float | None = None
    co2_hours: int = 0
    co2_hours_estimated: int = 0  # dont intensité prévue, ou achat prévu
    # Le même, sans panneaux ni batterie : toute la consommation de ces heures achetée.
    co2_reference_kg: float | None = None


def _round(value: float) -> float:
    return round(value, 3)


def _money(value: float) -> float:
    """Un montant part sans être arrondi au millième : 0,0004 € n'est pas zéro, et 0,0149 € ne
    s'arrondit pas deux fois. L'écran seul arrondit au centime."""
    return round(value, 6)


def balance(flows: Sequence[Flow], house: House, until: datetime | None = None) -> Balance:
    """Bilan des heures données ; ``until`` : au-delà, une heure sans valeur n'est pas dite
    manquante (elle n'est pas encore passée)."""
    totals: dict[str, float] = defaultdict(float)
    known = planned = missing = priced = carbon = estimated = 0
    days: set[date] = set()
    priced_days: set[date] = set()
    for flow in flows:
        if flow.consumption is None:
            if until is None or flow.start < until:
                missing += 1
            continue
        known += 1
        planned += not flow.measured
        day, hour = flow.start.date(), flow.start.hour
        days.add(day)
        totals["consumption"] += flow.consumption
        totals["solar"] += flow.solar
        totals["battery"] += flow.battery
        totals["battery_grid"] += flow.battery_grid
        totals["production"] += _plus(flow.production)
        totals["import"] += _plus(flow.imported)
        totals["export"] += _plus(flow.exported)
        totals["own_export"] += min(_plus(flow.exported), _plus(flow.production))
        totals["charge"] += _plus(flow.charged)
        totals["grid_charge"] += flow.grid_charge
        totals["discharge"] += _plus(flow.discharged)
        intensity = house.intensity(flow)
        if intensity is not None:
            carbon += 1
            estimated += intensity[1] != "observed" or not flow.measured
            totals["co2"] += _plus(flow.imported) * intensity[0] / 1000
            totals["co2_import"] += _plus(flow.imported)
            totals["co2_reference"] += flow.consumption * intensity[0] / 1000
        prices = house.prices_of(day)
        if prices is None:
            totals["unpriced"] += flow.grid
            continue
        priced += 1
        priced_days.add(day)
        price, exported = prices[0][hour], prices[1][hour]
        totals["off_peak" if price < max(prices[0].values()) else "peak"] += flow.grid
        totals["cost"] += _plus(flow.imported) * price
        totals["income"] += _plus(flow.exported) * exported
        totals["reference"] += flow.consumption * price
        totals["saved_solar"] += flow.solar * price
        totals["saved_battery"] += flow.battery * price
        totals["recharge"] += (_plus(flow.imported) - flow.grid) * price
    if not known:
        return Balance(hours_missing=missing)
    consumption, production = totals["consumption"], totals["production"]
    subscription = sum(house.tariff.subscription_eur(day) for day in priced_days)
    found = Balance(
        hours=known,
        hours_planned=planned,
        hours_missing=missing,
        hours_priced=priced,
        consumption_kwh=_round(consumption),
        solar_kwh=_round(totals["solar"]),
        battery_kwh=_round(totals["battery"]),
        battery_grid_kwh=_round(totals["battery_grid"]),
        grid_off_peak_kwh=_round(totals["off_peak"]),
        grid_peak_kwh=_round(totals["peak"]),
        grid_unpriced_kwh=_round(totals["unpriced"]),
        import_kwh=_round(totals["import"]),
        autonomy_percent=(
            round(
                100 * (totals["solar"] + totals["battery"] - totals["battery_grid"]) / consumption,
                1,
            )
            if consumption > ZERO_KWH and (house.solar or house.batteries)
            else None
        ),
    )
    if house.solar:
        found.production_kwh = _round(production)
        found.export_kwh = _round(totals["export"])
        found.solar_export_kwh = _round(totals["own_export"])
        if house.batteries:
            # Le reste, plutôt que le compteur de charge : les arrondis des compteurs n'y laissent
            # pas un total différent de la production.
            kept = production - totals["solar"] - totals["own_export"]
            found.solar_charge_kwh = _round(max(0.0, kept))
        if production > 0.01:
            found.self_consumption_percent = round(
                100 * (production - totals["own_export"]) / production, 1
            )
    if house.batteries:
        found.charge_kwh = _round(totals["charge"])
        found.grid_charge_kwh = _round(totals["grid_charge"])
        found.discharge_kwh = _round(totals["discharge"])
    if priced:
        found.cost_eur = _money(totals["cost"] - totals["income"] + subscription)
        found.subscription_eur = _money(subscription)
        found.export_income_eur = _money(totals["income"])
        if house.solar or house.batteries:
            found.reference_cost_eur = _money(totals["reference"] + subscription)
            found.saved_solar_eur = _money(totals["saved_solar"])
            found.saved_battery_eur = _money(totals["saved_battery"])
            found.recharge_eur = _money(totals["recharge"])
    if carbon:
        found.co2_kg = _round(totals["co2"])
        found.co2_import_kwh = _round(totals["co2_import"])
        found.co2_hours, found.co2_hours_estimated = carbon, estimated
        if house.solar or house.batteries:
            found.co2_reference_kg = _round(totals["co2_reference"])
    return found


class OutsideEnergy(BaseModel):
    """Part de l'énergie d'un équipement pendant les heures où aucun équipement en amont n'est
    mesuré : la seule à ajouter à un total qui compte déjà celui-ci."""

    energy_kwh: float | None = None
    cost_eur: float | None = None
    covered_kwh: float | None = None
    priced_kwh: float | None = None
    priced_cost_eur: float | None = None
    saved_solar_eur: float | None = None
    saved_battery_eur: float | None = None


class DeviceEnergy(BaseModel):
    """Un équipement sur la période : son énergie, et la part de l'électricité achetée."""

    key: str
    name: str
    kind: DeviceKind
    energy_kwh: float | None = None
    cost_eur: float | None = None  # part achetée de son énergie, au prix de l'heure
    solar_percent: float | None = None  # part venue du soleil, direct ou par la batterie
    cycles: int | None = None  # équipement à cycles seulement
    # Ce compte est un minimum (reconstruit sur les heures) ; il ne couvre pas toute la période
    # (premier jour connu).
    cycles_at_least: bool = False
    cycles_since: date | None = None
    # Énergie de ces cycles, celle de la frise et de la fiche. Le total du compteur compte aussi
    # ce que l'appareil prend en dehors (veille, affichage) : les deux valeurs sont justes.
    cycles_kwh: float | None = None
    # Un équipement est souvent mesuré depuis plus longtemps que la maison : ce qu'il a consommé
    # pendant les heures où elle l'est aussi (à comparer à son total), puis la part de cette
    # énergie dont le prix est connu, et son coût.
    covered_kwh: float | None = None
    priced_kwh: float | None = None
    priced_cost_eur: float | None = None
    # Achat évité par le soleil direct et par la batterie, sur cette même énergie chiffrée. Avec son
    # coût, leur somme est ce qu'elle aurait coûté tout achetée. ``None`` sans panneaux ni batterie.
    saved_solar_eur: float | None = None
    saved_battery_eur: float | None = None
    # Équipement en amont, dont la mesure compte déjà celui-ci (``upstream.py``).
    parent: str | None = None
    outside: OutsideEnergy | None = None  # seulement avec ``parent``
    # Équipement en amont d'autres. ``partial_kwh`` : ce qu'ils ont consommé pendant les heures où
    # lui n'est pas mesuré, un minimum et non sa mesure. ``undetailed_kwh`` : son énergie qu'aucun
    # d'eux n'explique. ``exceeded`` : ils comptent plus que lui, les mesures ne concordent pas.
    partial_kwh: float | None = None
    undetailed_kwh: float | None = None
    exceeded: bool = False


class Share(NamedTuple):
    """Ce qu'une heure de la maison dit de chaque kWh qu'un équipement y a consommé."""

    measured: bool  # maison mesurée à cette heure
    solar: float | None  # part venue du soleil ; ``None`` : maison sans consommation connue
    price: float | None  # coût d'un kWh, part achetée seulement ; ``None`` : prix inconnu
    battery: float | None = None  # dont passée par la batterie ; ``None`` : pas de batterie
    # Achat évité pour un kWh, par le soleil direct puis par la batterie, quelle que soit l'origine
    # de ce qu'elle rend : sa recharge au réseau est comptée à part (``Balance.recharge_eur``).
    saved: tuple[float, float] | None = None


def shares_of(flows: Iterable[Flow], house: House) -> dict[datetime, Share]:
    """Par heure (début en UTC) : calculé une fois pour tous les équipements."""
    found = {}
    for flow in flows:
        solar = price = battery = None
        saved = None
        if flow.consumption:
            solar = (flow.solar + flow.battery - flow.battery_grid) / flow.consumption
            if house.solar and house.batteries:
                battery = (flow.battery - flow.battery_grid) / flow.consumption
            prices = house.prices_of(flow.start.date())
            if prices is not None:
                each = prices[0][flow.start.hour]
                price = flow.grid_share * each
                if house.solar or house.batteries:
                    saved = (
                        flow.solar / flow.consumption * each,
                        flow.battery / flow.consumption * each,
                    )
        measured = flow.measured and flow.consumption is not None
        found[flow.start.astimezone(UTC)] = Share(measured, solar, price, battery, saved)
    return found


def device_coverage(
    hours: Mapping[datetime, float], shares: Mapping[datetime, Share]
) -> tuple[float, float, float]:
    """(énergie des heures où la maison est mesurée, énergie chiffrée, son coût) : les heures
    sans mesure de la maison, ou sans prix, sont laissées de côté, pas estimées."""
    covered = priced = cost = 0.0
    for moment, kwh in hours.items():
        share = shares.get(moment)
        if share is None or not share.measured:
            continue
        covered += kwh
        if share.price is not None:
            priced += kwh
            cost += kwh * share.price
    return _round(covered), _round(priced), _money(cost)


def device_savings(
    hours: Mapping[datetime, float], shares: Mapping[datetime, Share]
) -> tuple[float | None, float | None]:
    """(achat évité par le soleil direct, par la batterie), sur les heures chiffrées de
    ``device_coverage``."""
    solar = battery = 0.0
    known = False
    for moment, kwh in hours.items():
        share = shares.get(moment)
        if share is None or not share.measured or share.saved is None:
            continue
        known = True
        solar += kwh * share.saved[0]
        battery += kwh * share.saved[1]
    return (_money(solar), _money(battery)) if known else (None, None)


def exact_cost(
    hours: Mapping[datetime, float], shares: Mapping[datetime, Share]
) -> tuple[float | None, float | None]:
    """(coût, part solaire en %) d'un équipement : chaque heure suit le partage de la maison à
    cette heure. ``None`` si une heure où il a consommé n'a ni partage ni prix."""
    cost = solar = energy = 0.0
    priced = shared = True
    for moment, kwh in hours.items():
        if kwh <= ZERO_KWH:
            continue
        share = shares.get(moment)
        if share is None or share.solar is None:
            priced = shared = False
            continue
        energy += kwh
        solar += kwh * share.solar
        if share.price is None:
            priced = False
            continue
        cost += kwh * share.price
    return (
        cost if priced else None,
        100 * solar / energy if shared and energy > ZERO_KWH else None,
    )


def device_cost(
    hours: Mapping[datetime, float], shares: Mapping[datetime, Share]
) -> tuple[float | None, float | None]:
    """``exact_cost``, arrondi pour l'affichage."""
    cost, solar = exact_cost(hours, shares)
    return (
        _money(cost) if cost is not None else None,
        round(solar, 1) if solar is not None else None,
    )


def battery_percent(
    hours: Mapping[datetime, float], shares: Mapping[datetime, Share]
) -> float | None:
    """Ce que la part solaire de ``exact_cost`` doit à la batterie, en % de l'énergie de
    l'équipement. ``None`` comme elle, et dans une maison sans panneaux ou sans batterie."""
    battery = energy = 0.0
    for moment, kwh in hours.items():
        if kwh <= ZERO_KWH:
            continue
        share = shares.get(moment)
        if share is None or share.battery is None:
            return None
        energy += kwh
        battery += kwh * share.battery
    return 100 * battery / energy if energy > ZERO_KWH else None


def cycle_hours(
    cycle: Cycle, zone: ZoneInfo, meter: Mapping[datetime, float]
) -> dict[datetime, float]:
    """Énergie du cycle dans chaque heure (début en UTC), d'après sa forme gardée au quart
    d'heure ; leur somme est l'énergie du cycle. Sans forme (reconstruit sur les heures) : au
    prorata de ce que le compteur de l'appareil a relevé pendant ses heures (``meter``)."""

    def hour_of(moment: datetime) -> datetime:
        local = moment.astimezone(zone).replace(minute=0, second=0, microsecond=0)
        return local.astimezone(UTC)

    weights: dict[datetime, float] = defaultdict(float)
    for index, part in enumerate(cycle.shape):
        low = cycle.start + index * QUARTER_LENGTH
        high = min(low + QUARTER_LENGTH, cycle.end)
        if part <= 0 or high <= low:
            continue
        cut = min(max(hour_of(low) + timedelta(hours=1), low), high)  # l'heure suivante
        share = (cut - low) / (high - low)
        weights[hour_of(low)] += part * share
        if share < 1:
            weights[hour_of(cut)] += part * (1 - share)
    if not weights:
        first = hour_of(cycle.start)
        weights.update({m: kwh for m, kwh in meter.items() if first <= m < cycle.end and kwh > 0})
    total = sum(weights.values())
    if total <= 0:
        return {}
    return {moment: cycle.energy_kwh * part / total for moment, part in weights.items()}


class DayCycle(BaseModel):
    """Cycle parti ce jour-là, qu'il finisse ou non le lendemain."""

    device: str  # clé de l'équipement
    start: datetime
    end: datetime
    minutes: int
    energy_kwh: float
    mean_w: int
    hourly: bool = False  # reconstruit sur les heures : bornes à l'heure près
    unusual: Literal["duration", "power_high", "power_low"] | None = None  # pas encore jugé
    usual_minutes: int | None = None
    usual_w: int | None = None
    # Même calcul que ``DeviceEnergy``, sur la part du cycle dans chaque heure : le partage de la
    # maison n'est connu qu'à l'heure. ``None`` tant qu'une de ses heures n'est pas connue.
    cost_eur: float | None = None
    solar_percent: float | None = None
    # Dont par la batterie ; ``None`` aussi dans une maison sans batterie.
    battery_percent: float | None = None


class Unmeasured(BaseModel):
    """Consommation de la maison qu'aucun équipement suivi n'explique."""

    energy_kwh: float
    cost_eur: float | None = None  # ``None`` : le prix d'une de ces heures n'est pas connu
    solar_percent: float | None = None
    split: unattributed.Unattributed | None = None  # répartition estimée (bilans seulement)


def rest_hours(
    flows: Iterable[Flow], devices: Iterable[Mapping[datetime, float]]
) -> dict[datetime, float]:
    """Maison moins équipements suivis, chaque heure mesurée ; rien sans équipement mesuré."""
    tracked: dict[datetime, float] = defaultdict(float)
    for hours in devices:
        for moment, kwh in hours.items():
            tracked[moment] += kwh
    if not tracked:
        return {}
    return {
        (moment := flow.start.astimezone(UTC)): flow.consumption - tracked.get(moment, 0.0)
        for flow in flows
        if flow.measured and flow.consumption is not None
    }


def unmeasured(
    flows: Sequence[Flow],
    devices: Iterable[Mapping[datetime, float]],
    house: House,
    taken: Mapping[datetime, float] | None = None,
) -> Unmeasured | None:
    """Reste des heures mesurées : maison moins équipements. Rien sans équipement mesuré (ce
    serait toute la maison), ni quand les équipements comptent autant que la maison.

    L'écart d'une heure peut être négatif (compteurs relevés à quelques minutes d'intervalle) :
    il est gardé, pour que les heures voisines se compensent. ``taken`` : énergie de chaque heure
    déjà attribuée, par estimation, à un équipement sans capteur."""
    rests = rest_hours(flows, devices)
    for moment, kwh in (taken or {}).items():
        if moment in rests:
            rests[moment] -= kwh
    if not rests:
        return None
    energy = cost = solar = 0.0
    priced = True
    for flow in flows:
        if not flow.measured or flow.consumption is None:
            continue
        rest = rests[flow.start.astimezone(UTC)]
        energy += rest
        if not flow.consumption:
            continue
        solar += rest * (flow.solar + flow.battery - flow.battery_grid) / flow.consumption
        prices = house.prices_of(flow.start.date())
        if prices is None:
            priced = False
            continue
        cost += rest * flow.grid_share * prices[0][flow.start.hour]
    if energy <= ZERO_KWH:
        return None
    return Unmeasured(
        energy_kwh=_round(energy),
        cost_eur=_money(max(0.0, cost)) if priced else None,
        solar_percent=(
            round(min(100.0, max(0.0, 100 * solar / energy)), 1) if house.solar else None
        ),
    )


def _month_rests(state: Any, house: House, first: date, now: datetime) -> dict[datetime, float]:
    """Énergie non attribuée de chaque heure mesurée d'un mois, gardée quelques minutes : les
    habitudes d'un jour se lisent sur près de deux mois."""
    done = state.aggregator.status().complete_until.get(HOUR)

    def build() -> dict[datetime, float]:
        start, end = day_bounds(first, month_end(first), house.zone)
        flows = house.metered(start, end)
        # D'abord la consommation : sans elle, un démarrage récent n'a aucune heure mesurée.
        attribute(flows, house.capacity_kwh, house.solar, bool(house.batteries))
        if end > now:
            end = max(start, measured_end(state, flows, now) or start)
            flows = [flow for flow in flows if flow.start < end]
        once = upstream.counted(device_hours(house, start, end), house.home.upstream)
        return rest_hours(flows, once.values())

    key = ("rests", first, done, house.saved.model_dump_json(), len(house.home.devices))
    found: dict[datetime, float] = _cached(state, key, build)
    return found


def rests_around(
    state: Any, house: House, first: date, last: date, now: datetime
) -> dict[datetime, float]:
    """Énergie non attribuée de chaque heure mesurée de ces jours et de ceux qui les entourent."""
    today = now.astimezone(house.zone).date()
    since = first_month(state)
    reach = timedelta(days=unattributed.REACH)
    month = max(first - reach, since or first).replace(day=1)
    around: dict[datetime, float] = {}
    while month <= min(last + reach, today):
        around |= _month_rests(state, house, month, now)
        month = month_end(month) + timedelta(days=1)
    return around


def habits_of(
    state: Any,
    house: House,
    first: date,
    last: date,
    rests: Mapping[datetime, float],
    now: datetime,
) -> unattributed.Habits:
    """Habitudes autour de ``rests``, les heures de la période."""
    start, end = day_bounds(first, last, house.zone)
    around = {
        moment: kwh
        for moment, kwh in rests_around(state, house, first, last, now).items()
        if not start <= moment < end
    }
    return unattributed.Habits({**around, **rests}, house.zone)


@dataclass(frozen=True)
class Rest:
    """Ce que les appareils suivis n'expliquent pas : estimé pour des équipements déclarés sans
    capteur, puis non attribué. Leur somme ne change pas."""

    unmeasured: Unmeasured | None
    estimates: list[Estimate]
    hours: dict[str, dict[int, float]]  # énergie estimée de chaque heure d'horloge


def _rest(
    state: Any,
    house: House,
    first: date,
    last: date,
    flows: Sequence[Flow],
    measured: Mapping[str, Mapping[datetime, float]],
    now: datetime,
    by: Literal["hour", "month"] | None = "hour",
) -> Rest:
    """``by`` absent : sans la répartition du non attribué, que l'Assistant ne lit pas."""
    from wattslot import unmetered_history

    once = upstream.counted(measured, house.home.upstream).values()
    rests = rest_hours(flows, once)
    declared = bool(rests) and unmetered.any_declared(state.database)
    if not rests or (by is None and not declared):
        return Rest(unmeasured(flows, once, house), [], {})
    habits = habits_of(state, house, first, last, rests, now)
    given: unmetered.Hours = {}
    lines: list[Estimate] = []
    if declared:
        given, reduced = unmetered_history.hours_of(state, house, habits, first, last, rests, now)
        lines = unmetered_history.estimates(
            state, house, given, reduced, shares_of(flows, house), measured, first, last, now
        )
    taken = unmetered.taken(given)
    found = unmeasured(flows, once, house, taken)
    if found is not None and by is not None:
        days = [first + timedelta(days=n) for n in range((last - first).days + 1)]
        today = now.astimezone(house.zone).date()
        found.split = unattributed.breakdown(habits, days, today, by, taken)
    by_key: dict[str, dict[datetime, float]] = defaultdict(dict)
    for moment, parts in given.items():
        for key, kwh in parts.items():
            by_key[f"unmetered:{key}"][moment] = kwh
    return Rest(found, lines, _by_clock_hour(by_key, house.zone))


def device_hours(house: House, start: datetime, end: datetime) -> dict[str, dict[datetime, float]]:
    """Énergie horaire de chaque équipement qui a un compteur de consommation."""
    return {
        device.key: house.consumption_of(device, start, end)
        for device in house.home.devices
        if any(s.role is Role.ENERGY_CONSUMED for s in device.sensors)
    }


@dataclass(frozen=True)
class CycleSum:
    """Cycles d'un équipement sur une période : leur nombre et leur énergie."""

    count: int
    kwh: float | None
    at_least: bool = False
    since: date | None = None  # période connue en partie seulement : depuis ce jour


def _outside(hours: Mapping[datetime, float], shares: Mapping[datetime, Share]) -> OutsideEnergy:
    if not hours:
        return OutsideEnergy()
    covered, priced, partial = device_coverage(hours, shares)
    saved = device_savings(hours, shares)
    return OutsideEnergy(
        energy_kwh=_round(sum(hours.values())),
        cost_eur=device_cost(hours, shares)[0],
        covered_kwh=covered,
        priced_kwh=priced,
        priced_cost_eur=partial if priced else None,
        saved_solar_eur=saved[0],
        saved_battery_eur=saved[1],
    )


def _behind(
    key: str, measured: Mapping[str, Mapping[datetime, float]], above: Mapping[str, str]
) -> dict[str, Any]:
    """Ce que disent d'un équipement ceux qui sont branchés derrière lui, à tous les niveaux."""
    inside = {k: measured[k] for k in upstream.descendants(key, above) if measured.get(k)}
    if not inside:
        return {}
    sums: dict[datetime, float] = defaultdict(float)
    for hours in upstream.counted(inside, above).values():
        for moment, kwh in hours.items():
            sums[moment] += kwh
    own = measured[key]
    both = [moment for moment in sums if moment in own]
    detailed, same = sum(sums[m] for m in both), sum(own[m] for m in both)
    missing = sum(kwh for moment, kwh in sums.items() if moment not in own)
    exceeded = detailed > same * (1 + EXCEEDED_SHARE) + EXCEEDED_KWH
    return {
        "partial_kwh": _round(missing) if missing > ZERO_KWH else None,
        "undetailed_kwh": _round(max(0.0, sum(own.values()) - detailed))
        if both and not exceeded
        else None,
        "exceeded": exceeded,
    }


def device_energies(
    house: House,
    flows: Sequence[Flow],
    measured: Mapping[str, Mapping[datetime, float]],
    counts: Mapping[str, CycleSum],
) -> list[DeviceEnergy]:
    """Équipements mesurés (``device_hours``), du plus gros au plus petit."""
    shares = shares_of(flows, house)
    above = house.home.upstream
    alone = upstream.counted(measured, above)
    found = []
    for device in house.home.devices:
        if device.key not in measured:
            continue
        hours = measured[device.key]
        cost, solar = device_cost(hours, shares) if hours else (None, None)
        covered, priced, partial = device_coverage(hours, shares) if hours else (None, None, None)
        saved = device_savings(hours, shares)
        found.append(
            DeviceEnergy(
                key=device.key,
                name=device.name,
                kind=device.kind,
                energy_kwh=_round(sum(hours.values())) if hours else None,
                cost_eur=cost,
                solar_percent=solar if house.solar else None,
                # Rien de mesuré : « aucun cycle » serait une mesure.
                cycles=counts[device.key].count
                if device.key in counts and (hours or counts[device.key].count)
                else None,
                cycles_kwh=counts[device.key].kwh if device.key in counts else None,
                cycles_at_least=device.key in counts and counts[device.key].at_least,
                cycles_since=counts[device.key].since if device.key in counts else None,
                covered_kwh=covered,
                priced_kwh=priced,
                priced_cost_eur=partial if priced else None,
                saved_solar_eur=saved[0],
                saved_battery_eur=saved[1],
                parent=above.get(device.key),
                outside=_outside(alone[device.key], shares) if device.key in above else None,
                **_behind(device.key, measured, above),
            )
        )
    return sorted(found, key=lambda d: -(d.energy_kwh or 0.0))


def cycle_logs(
    state: Any, house: House, only: str | None = None
) -> dict[str, cycle_history.CycleLog]:
    """Historique des cycles de chaque équipement à cycles : la source de tous les écrans et de
    l'assistant. ``only`` : un seul équipement, dont la journée en cours est seule relue."""
    aggregator = state.aggregator
    until = aggregator.status().complete_until.get(HOUR) if aggregator is not None else None
    today = datetime.now(UTC).astimezone(house.zone).date()

    def build() -> dict[str, cycle_history.CycleLog]:
        journal = CycleJournal(state.database, state.raw, house.reader)
        return {
            appliance.key: cycle_history.cycle_log(state, journal, appliance)
            for appliance in cycle_appliances(house.home, house.saved)
        }

    names = tuple(d.key for d in house.home.devices)
    key = ("cycles", today, until, house.saved.model_dump_json(), names)
    past: dict[str, cycle_history.CycleLog] = _cached(state, key, build)
    if only is not None:
        past = {only: past[only]} if only in past else {}
    return _with_today(state, house, key, past)


def _with_today(
    state: Any, house: House, key: tuple[Any, ...], past: dict[str, cycle_history.CycleLog]
) -> dict[str, cycle_history.CycleLog]:
    """Ajoute les cycles d'aujourd'hui dès que leur fin est établie : le journal, qui n'inscrit
    que des journées complètes, ne les donnait qu'après minuit (lave-linge fini à 11 h 32,
    absent à 11 h 55, 28/12/2026). Lus à la demande, au plus une fois par minute, sur les seuls
    capteurs de ces équipements ; ni calcul du plan, ni écriture, ni appel à Home Assistant."""
    now = datetime.now(UTC)
    # Maison muette (coupure) : on ne sait que jusqu'à son dernier relevé.
    now = live.heard_until(state, now) or now
    today = datetime.now(UTC).astimezone(house.zone).date()
    if now.astimezone(house.zone).date() != today:
        return past
    ends = ended.moments(ended.load(state.database, today))

    journal = CycleJournal(state.database, state.raw, house.reader)
    minute = now.replace(second=0, microsecond=0)

    def today_of(appliance: Appliance) -> cycle_history.CycleLog:
        end = ends.get(appliance.name)

        def build() -> cycle_history.CycleLog:
            under_way = journal.under_way(appliance, now, end)
            return cycle_history.with_today(past[appliance.key], under_way)

        found: cycle_history.CycleLog = _cached(
            state, ("today", *key, minute, appliance.key, end), build
        )
        return found

    return {
        appliance.key: today_of(appliance)
        for appliance in cycle_appliances(house.home, house.saved)
        if appliance.key in past
    }


def _live_runtimes(
    state: Any, home: HomeModel, saved: configuration.Configuration, until: datetime
) -> dict[str, list[dict[str, Any]]]:
    """Durées à placer (filtration…) relues comme les cycles : la frise ne les suivait qu'à chaque
    relecture du plan, jusqu'à un quart d'heure après leur départ (29/12/2026)."""
    zone = state.raw.zone
    midnight = datetime.combine(until.astimezone(zone).date(), time(), zone)
    sensors = {
        iri
        for runtime, _ in actual.runtime_settings(home, saved)
        for _, iri in (*runtime.power[:1], *runtime.counter[:1])
    }
    read = state.raw.readings_of(sorted(sensors), midnight - timedelta(days=1), until)
    return actual.runtimes_measured(
        home, saved, lambda iri: read.get(iri, []), midnight, until, zone
    )


def live_cycles(
    state: Any, day: date, until: datetime, ends: Mapping[str, datetime]
) -> dict[str, list[dict[str, Any]]]:
    """Cycles d'aujourd'hui de la frise, relus jusqu'à ``until`` (``planning/live.py``)."""
    home, saved = home_model.load(state.graph), configuration.load(state.graph)
    launches = declared.moments(state.database, day)

    def build() -> dict[str, list[dict[str, Any]]]:
        journal = CycleJournal(state.database, state.raw, state.aggregator)
        cycles = live.cycles_until(home, saved, state.raw, journal, until, launches, ends)
        return cycles | _live_runtimes(state, home, saved, until)

    minute = until.replace(second=0, microsecond=0)
    key = (
        "live",
        day,
        minute,
        tuple(sorted(ends.items())),
        tuple(sorted(launches.items())),
        saved.model_dump_json(),
        home.model_dump_json(),
    )
    found: dict[str, list[dict[str, Any]]] = _cached(state, key, build)
    return found


def devices_until(state: Any, house: House, limit: datetime, now: datetime) -> dict[str, float]:
    """Énergie d'aujourd'hui des appareils pilotables entre la dernière heure close (``limit``) et
    le dernier relevé : l'écran des appareils dit la même mesure que leur marche en cours."""
    until = live.heard_until(state, now)
    if until is None or until <= limit:
        return {}
    lost = {device.key for device in house.home.devices if house.lost(device)}
    runtimes = [runtime for runtime, _ in actual.runtime_settings(house.home, house.saved)]
    counters = {
        a.key: [iri for _, iri in a.counter[:1]]
        for a in (*cycle_appliances(house.home, house.saved), *runtimes)
        if a.counter and a.key not in lost
    }

    def build() -> dict[str, float]:
        return live.counted_since(state.raw, counters, limit, until)

    minute = until.replace(second=0, microsecond=0)
    key = (
        "since",
        limit,
        minute,
        frozenset(lost),
        house.home.model_dump_json(),
        house.saved.model_dump_json(),
    )
    found: dict[str, float] = _cached(state, key, build)
    return found


def measured_since(
    state: Any, house: House, start: datetime, limit: datetime, end: datetime, now: datetime
) -> tuple[list[OpenHour], list[BatteryLevels]]:
    """Heures ouvertes du jour ``[start, end)``, de la fin des heures closes (``limit``) au dernier
    relevé, et niveaux de chaque batterie quand la maison en a plusieurs : le plan ne les relit
    qu'à chaque calcul. Une lecture par minute au plus, quel que soit le nombre d'écrans."""
    ingestor = getattr(state, "ingestor", None)
    if ingestor is None or (heard := ingestor.recent.heard()) is None:
        return [], []
    until = min(now, heard, end)

    def build() -> tuple[list[OpenHour], list[BatteryLevels]]:
        sensors = Sensors.read(
            state.raw, ingestor.recent, house.home, limit, now, ingestor.position
        )
        if sensors is None:
            return [], []
        hours = open_hours(sensors, house.home, limit, until, house.zone, house.limit_kwh)
        batteries = []
        for key, phase, devices in battery_groups(house.home, house.saved):
            own = replace(house, home=HomeModel(devices=devices))
            closed = own.levels(start, limit)
            levels = {m.astimezone(house.zone).hour: v for m, v in sorted(closed.items())}
            last = None
            begin = limit
            while begin < until:
                found = sensors.levels(devices, begin, begin + timedelta(hours=1))
                hour = begin.astimezone(house.zone).hour
                if found is not None:
                    at = hour + (found[1] - begin) / timedelta(hours=1)
                    last = OpenLevel(percent=found[0], until=round(at, 4))
                    if at >= hour + 1:
                        levels[hour] = found[0]
                begin += timedelta(hours=1)
            batteries.append(BatteryLevels(key=key, phase=phase, hours=levels, now=last))
        return hours, batteries

    minute = heard.replace(second=0, microsecond=0)
    key = ("open", limit, minute, house.home.model_dump_json(), house.saved.model_dump_json())
    found: tuple[list[OpenHour], list[BatteryLevels]] = _cached(state, key, build)
    return found


def _counts(state: Any, house: House, first: date, last: date) -> dict[str, CycleSum]:
    """Cycles de chaque équipement ; absent si le journal ne sait rien de la période."""
    today = datetime.now(UTC).astimezone(house.zone).date()
    aggregator = state.aggregator
    until = aggregator.status().complete_until.get(HOUR) if aggregator is not None else None
    found = {}
    for key, log in cycle_logs(state, house).items():
        tally = log.tally(first, last, today, house.zone)
        if tally.known:
            # Un cycle plus frais que les heures comptées ne se compare pas au compteur.
            fresh = first <= today <= last and any(
                until is None or c.end > until for c in log.under_way.done
            )
            found[key] = CycleSum(
                tally.count,
                None if fresh else _round(tally.kwh),
                tally.at_least,
                tally.since if tally.knowledge == "partial" else None,
            )
    return found


def _drawn_cycles(view: DayView, house: House, until: float) -> dict[str, CycleSum]:
    """Cycles mesurés de la frise d'un jour, tels qu'elle les montre : le bilan du même jour
    donne la même énergie. Un cycle coupé par minuit, en marche, ou fini après ``until`` (fin des
    heures comptées) ne se compare pas au compteur : son équipement n'a pas de total de cycles."""
    keys = {device.name: device.key for device in house.home.devices}
    found = {}
    for row in view.timeline.rows:
        key = keys.get(row.device)
        if row.kind != "cycle" or key is None:
            continue
        bars = [bar for bar in row.actual if bar.energy_kwh >= SHOWN_KWH]
        whole = all(
            bar.start_hour > 0 and bar.end_hour < min(24, until) and not bar.carried for bar in bars
        )
        running = any(
            status.running and (status.appliance or status.device) == row.device
            for status in view.timeline.statuses
        )
        # Aujourd'hui, seuls les cycles finis comptent, comme dans le mois et l'historique.
        over = [bar for bar in bars if not bar.running] if view.kind == "today" else bars
        found[key] = CycleSum(
            len(over),
            _round(sum(bar.energy_kwh for bar in bars)) if whole and not running else None,
        )
    return found


# --- Bilan d'un jour --------------------------------------------------------------------------


class ReportHour(BaseModel):
    """Une heure du jour : mesurée, prévue, ou sans valeur (rien n'est complété)."""

    hour: int
    measured: bool
    production_kwh: float | None = None
    consumption_kwh: float | None = None
    solar_kwh: float | None = None
    battery_kwh: float | None = None
    grid_kwh: float | None = None
    grid_charge_kwh: float | None = None  # batterie chargée au réseau, hors consommation
    stored_kwh: float | None = None  # batterie : charge moins décharge
    charge_kwh: float | None = None  # les deux séparées, si leurs compteurs sont connus
    discharge_kwh: float | None = None
    import_kwh: float | None = None
    export_kwh: float | None = None
    soc_percent: float | None = None
    price_eur_kwh: float | None = None
    off_peak: bool = False
    # Au compteur, sans l'abonnement : tout l'achat, charge de la batterie comprise.
    cost_eur: float | None = None
    income_eur: float | None = None


class CostBand(BaseModel):
    """Achats d'un jour à un même prix ; ``price_eur_kwh`` absent : prix qui change chaque
    heure (tarif dynamique), réunis en une ligne."""

    kind: Literal["single", "off_peak", "peak", "level", "dynamic"]
    price_eur_kwh: float | None = None
    energy_kwh: float
    cost_eur: float


class DayCosts(BaseModel):
    """Le coût du jour, poste par poste : achats, moins revente, plus abonnement, donnent le
    coût du bilan. La charge de la batterie est une partie des achats, pas un poste de plus."""

    bands: list[CostBand]
    battery_kwh: float | None = None  # dont acheté pour la batterie
    battery_eur: float | None = None


class PastRow(BaseModel):
    """Ce qu'un équipement a fait un jour passé, hors des vues gardées."""

    key: str
    device: str
    type: DeviceKind
    kind: Literal["battery", "cycle", "runtime"]
    actual: list[Bar]


class SoFar(BaseModel):
    """Le jour en cours sans sa prévision : les mêmes heures que le bilan du mois."""

    until: datetime | None = None  # fin de la dernière heure comptée
    balance: Balance
    costs: DayCosts | None = None


class DayReport(BaseModel):
    day: date
    when: Literal["past", "today", "future"]
    view: Kind | None = None  # vue du plan de ce jour, s'il est encore gardé
    solar: bool
    battery: bool
    hours: list[ReportHour]
    measured_until: int | None = None  # aujourd'hui : première heure prévue
    # Ce qui est déjà mesuré des heures pas encore closes : pour les courbes seulement, les totaux
    # et les coûts ne comptent que les heures closes (``open_hours``).
    open_hours: list[OpenHour] = []
    battery_levels: list[BatteryLevels] = []  # plusieurs batteries : niveaux de chaque courbe
    soc_start_percent: float | None = None  # batterie à minuit
    soc_start_measured: bool = True  # faux : départ du plan (jour à venir)
    soc_max_percent: float | None = None  # le plus haut du jour, relevé puis prévu
    soc_max_hour: float | None = None  # heure de ce maximum, à la fin de sa tranche
    balance: Balance  # aujourd'hui : heures mesurées, puis prévues jusqu'à minuit
    costs: DayCosts | None = None
    measured: SoFar | None = None  # aujourd'hui seulement
    accuracy: ForecastAccuracy | None = None  # jour passé ou en cours
    # Première prévision telle que gardée (hier et aujourd'hui) ; aucune : pas gardée.
    first_forecast: FirstForecast | None = None
    carbon: bool = False  # une entité donne l'intensité carbone du réseau
    weather: DayWeather | None = None
    daylight: Daylight | None = None  # aujourd'hui seulement : lever et coucher du soleil
    devices: list[DeviceEnergy]
    # Aujourd'hui, appareils à cycles : énergie depuis minuit jusqu'au dernier relevé. ``devices``
    # s'arrête à la dernière heure close, comme les totaux et les coûts de la maison.
    devices_now: dict[str, float] = {}
    # Énergie mesurée de chaque équipement, heure par heure : celle du compteur, à ne pas
    # confondre avec celle du cycle entier auquel l'heure appartient.
    device_hours: dict[str, dict[int, float]] = {}
    unmeasured: Unmeasured | None = None
    # Équipements déclarés sans capteur : estimés, à part des appareils suivis (``unmetered.py``).
    estimates: list[Estimate] = []
    estimate_hours: dict[str, dict[int, float]] = {}
    # Les mêmes dans la frise : estimés aux heures mesurées, habituels aux heures prévues.
    unmetered_rows: list[UnmeteredRow] = []
    # Ce que l'utilisateur avait dit qui tournerait, vu ou non.
    announced: list[AnnouncedRun] = []
    # Coût prévu de chaque ligne de la frise (vues d'aujourd'hui et à venir).
    planned_costs: dict[str, float] = {}
    rows: list[PastRow] = []  # jour passé sans vue gardée
    cycles: list[DayCycle] = []  # cycles finis partis ce jour-là, dans l'ordre
    # Équipements dont les cycles de ce jour passé ne sont pas connus : ni vus, ni absents.
    cycles_unknown: list[str] = []


def _merge_bars(
    values: Sequence[tuple[datetime, float]],
    length: timedelta,
    zone: ZoneInfo,
    threshold_kwh: float,
    action: Literal["charge", "discharge"] | None = None,
) -> list[Bar]:
    """Périodes de marche : intervalles consécutifs au-dessus du seuil."""
    bars: list[Bar] = []
    previous: datetime | None = None
    for moment, kwh in values:
        if kwh < threshold_kwh:
            continue
        local = moment.astimezone(zone)
        low = local.hour + local.minute / 60
        high = low + length.total_seconds() / 3600
        if bars and previous is not None and moment - previous <= length:
            bars[-1] = bars[-1].model_copy(
                update={"end_hour": high, "energy_kwh": _round(bars[-1].energy_kwh + kwh)}
            )
        else:
            bars.append(Bar(start_hour=low, end_hour=high, energy_kwh=_round(kwh), action=action))
        previous = moment
    return bars


def _ends_of_the_day_before(
    house: House, device: HomeDevice, log: cycle_history.CycleLog, day: date
) -> list[Bar]:
    """Fin, ``day``, des cycles partis la veille : de 0 h à leur vraie fin, avec l'énergie de ce
    jour-là seulement ; le départ et le cycle entier sont dits à part, comme dans la vue Hier. Un
    chauffe-eau parti à 22 h ne se voyait pas du tout le lendemain (30/12/2026)."""
    start, end = day_bounds(day, day, house.zone)
    before = day - timedelta(days=1)
    bars = []
    for cycle in log.between(before, before, house.zone):
        if cycle.end <= start:
            continue
        meter = {}
        if not cycle.shape:
            meter = house.consumption_of(device, day_bounds(before, before, house.zone)[0], end)
        parts = cycle_hours(cycle, house.zone, meter)
        bars.append(
            Bar(
                start_hour=0.0,
                end_hour=_hour_of(cycle.end, house.zone) if cycle.end < end else 24.0,
                energy_kwh=_round(sum(kwh for moment, kwh in parts.items() if moment >= start)),
                hourly=cycle.hourly,
                since_hour=_hour_of(cycle.start, house.zone),
                whole_kwh=_round(cycle.energy_kwh),
            )
        )
    return bars


def past_rows(state: Any, house: House, day: date) -> list[PastRow]:
    start, end = day_bounds(day, day, house.zone)
    cycles = cycle_logs(state, house)
    planned = {s.key for s in house.saved.devices if s.behavior is Behavior.RUNTIME}
    rows = []
    for device in house.home.devices:
        kind: Literal["battery", "cycle", "runtime"]
        if device.key in cycles and device.key not in planned:
            kind = "cycle"
            bars = _ends_of_the_day_before(house, device, cycles[device.key], day)
            bars += [
                Bar(
                    start_hour=_hour_of(c.start, house.zone),
                    end_hour=_hour_of(c.start, house.zone) + c.minutes / 60,
                    energy_kwh=_round(c.energy_kwh),
                    hourly=c.hourly,
                )
                for c in cycles[device.key].between(day, day, house.zone)
            ]
        elif device.key in planned:
            kind = "runtime"
            bars = _runs(house, device, start, end)
        elif device.kind is DeviceKind.BATTERY:
            kind = "battery"
            bars = _battery_bars(house, device, start, end)
        else:
            continue
        if bars:
            rows.append(
                PastRow(
                    key=device.key, device=device.name, type=device.kind, kind=kind, actual=bars
                )
            )
    return rows


def day_cycles(
    state: Any, house: House, day: date, flows: Sequence[Flow], now: datetime
) -> list[DayCycle]:
    """Cycles finis de chaque équipement partis ``day``, avec leur coût et leur part solaire.
    ``flows`` : heures de la maison, origines comprises ; relues jusqu'au lendemain si l'un des
    cycles passe minuit."""
    start, end = day_bounds(day, day, house.zone)
    logs = cycle_logs(state, house)
    found = [
        (device, logs[device.key], cycle)
        for device in house.home.devices
        if device.key in logs and _behavior(house, device.key) is not Behavior.RUNTIME
        for cycle in logs[device.key].between(day, day, house.zone)
    ]
    if not found:
        return []
    last = max(cycle.end for _, _, cycle in found)
    if last > end:
        end = day_bounds(day, last.astimezone(house.zone).date(), house.zone)[1]
        flows = house.flows(start, end)
    limit = measured_end(state, flows, now)
    shares = shares_of([f for f in flows if limit is not None and f.start < limit], house)
    cycles = []
    for device, log, cycle in found:
        meter = {} if cycle.shape else house.consumption_of(device, start, end)
        hours = cycle_hours(cycle, house.zone, meter)
        cost, solar = exact_cost(hours, shares) if hours else (None, None)
        battery = battery_percent(hours, shares)
        strange, usual = None, None
        if not cycle.hourly:
            before = [
                c
                for c in log.measured
                if cycle.start - timedelta(days=USUAL_DAYS) <= c.start < cycle.start
            ]
            strange = unusual(cycle, before)
        if strange is not None:
            usual = usual_of(before)
            if any(
                n.kind in JUDGEMENTS and cycle_of(n, [cycle, *log.cycles]) == cycle.start
                for n in notes_of(state.database, device.key)
            ):
                strange = None  # déjà jugé par l'utilisateur
        cycles.append(
            DayCycle(
                device=device.key,
                start=cycle.start.astimezone(house.zone),
                end=cycle.end.astimezone(house.zone),
                minutes=round(cycle.minutes),
                energy_kwh=_round(cycle.energy_kwh),
                mean_w=round(_mean_w(cycle)),
                hourly=cycle.hourly,
                unusual=strange if usual is not None else None,
                usual_minutes=usual.minutes if usual is not None else None,
                usual_w=usual.mean_w if usual is not None else None,
                cost_eur=_money(cost) if cost is not None else None,
                solar_percent=round(solar, 4) if solar is not None else None,
                battery_percent=round(battery, 4) if battery is not None else None,
            )
        )
    return sorted(cycles, key=lambda c: c.start)


def _hour_of(moment: datetime, zone: ZoneInfo) -> float:
    local = moment.astimezone(zone)
    return round(local.hour + local.minute / 60, 4)


def _runs(house: House, device: HomeDevice, start: datetime, end: datetime) -> list[Bar]:
    """Marche d'un équipement sans cycle, au quart d'heure tant qu'il est gardé, à l'heure
    ensuite."""
    entities = [s.entity_id for s in device.sensors if s.role is Role.ENERGY_CONSUMED]
    for period, length in ((QUARTER, timedelta(minutes=15)), (HOUR, timedelta(hours=1))):
        values: dict[datetime, float] = {}
        for entity_id in entities:
            for a in house.reader.read(entity_id, period, start, end):
                if a.energy_kwh is not None and 0 <= a.energy_kwh <= house.limit_kwh:
                    values[a.start] = values.get(a.start, 0.0) + a.energy_kwh
        if values:
            hours = length.total_seconds() / 3600
            return _merge_bars(sorted(values.items()), length, house.zone, RUN_KWH_PER_HOUR * hours)
    return []


def _battery_bars(house: House, device: HomeDevice, start: datetime, end: datetime) -> list[Bar]:
    bars: list[Bar] = []
    actions: tuple[tuple[Role, Literal["charge", "discharge"]], ...] = (
        (Role.ENERGY_CHARGED, "charge"),
        (Role.ENERGY_DISCHARGED, "discharge"),
    )
    for role, action in actions:
        entities = [s.entity_id for s in device.sensors if s.role is role]
        values = read_hours(house.reader, entities, start, end, house.limit_kwh)
        bars += _merge_bars(
            sorted(values.items()), timedelta(hours=1), house.zone, RUN_KWH_PER_HOUR, action
        )
    return sorted(bars, key=lambda bar: bar.start_hour)


def view_kind(day: date, today: date) -> Kind | None:
    """Vue du plan qui porte ce jour, si elle est gardée."""
    kinds: tuple[Kind, ...] = ("yesterday", "today", "tomorrow", *LATER_KINDS)
    offset = (day - today).days + 1
    return kinds[offset] if 0 <= offset < len(kinds) else None


def planned_flow(view: DayView, hour: int, moment: datetime) -> Flow | None:
    point = next((p for p in view.hours if p.hour == hour), None)
    if point is None:
        return None
    return Flow(
        moment,
        measured=False,
        production=point.production_kwh,
        imported=point.grid_import_kwh,
        exported=point.grid_export_kwh,
        charged=point.battery_charge_kwh,
        discharged=point.battery_discharge_kwh,
    )


def _planned_costs(view: DayView, flows: Sequence[Flow], house: House) -> dict[str, float]:
    """Coût des barres prévues de chaque ligne, sur leurs heures à venir."""
    by_hour = {flow.start.hour: flow for flow in flows if not flow.measured}
    found: dict[str, float] = {}
    for row in view.timeline.rows:
        if row.kind == "battery":
            continue
        cost, counted = 0.0, False
        for bar in row.planned:
            length = bar.end_hour - bar.start_hour
            if length <= 0 or bar.launched:
                continue
            for hour in range(int(bar.start_hour), 24):
                part = min(bar.end_hour, hour + 1) - max(bar.start_hour, hour)
                flow = by_hour.get(hour)
                prices = house.prices_of(view.day)
                if part <= 0 or flow is None or prices is None:
                    continue
                counted = True
                cost += bar.energy_kwh * part / length * flow.grid_share * prices[0][hour]
        if counted:
            found[row.device] = _money(cost)
    return found


MAX_BANDS = 4  # au-delà, le prix change chaque heure


def day_costs(flows: Sequence[Flow], house: House) -> DayCosts | None:
    """Achats par prix ; ``None`` si aucune heure connue n'a de prix."""
    spent: dict[float, float] = defaultdict(float)
    battery = battery_cost = 0.0
    levels: set[float] = set()
    for flow in flows:
        prices = house.prices_of(flow.start.date())
        if flow.consumption is None or prices is None:
            continue
        price = prices[0][flow.start.hour]
        levels |= set(prices[0].values())
        spent[price] += _plus(flow.imported)
        battery += flow.grid_charge
        battery_cost += flow.grid_charge * price
    if not spent:
        return None
    if len(levels) > MAX_BANDS:
        bands = [
            CostBand(
                kind="dynamic",
                energy_kwh=_round(sum(spent.values())),
                cost_eur=_money(sum(price * kwh for price, kwh in spent.items())),
            )
        ]
    else:

        def kind(price: float) -> Literal["single", "off_peak", "peak", "level"]:
            if len(levels) == 1:
                return "single"
            if len(levels) > 2:
                return "level"
            return "peak" if price == max(levels) else "off_peak"

        bands = [
            CostBand(
                kind=kind(price),
                price_eur_kwh=price,
                energy_kwh=_round(spent.get(price, 0.0)),
                cost_eur=_money(price * spent.get(price, 0.0)),
            )
            for price in sorted(levels)
        ]
    return DayCosts(
        bands=bands,
        battery_kwh=_round(battery) if house.batteries else None,
        battery_eur=_money(battery_cost) if house.batteries else None,
    )


def day_accuracy(
    initial: Mapping[str, Any] | None,
    report: DayReport,
    capacity_kwh: float,
    managed: Iterable[str] = (),
    decisions: Decisions | None = None,
) -> ForecastAccuracy:
    """Précision constatée d'un jour commencé, sur ses heures mesurées. ``managed`` : clés des
    appareils que le calcul place."""
    closed = [h for h in report.hours if h.measured]
    # Passage à l'heure d'hiver : 2 h existe deux fois, la prévision en vaut une. Leur moyenne.
    times: dict[int, int] = defaultdict(int)
    for h in closed:
        times[h.hour] += 1

    def mean(hour: int, value: Callable[[ReportHour], float | None]) -> float | None:
        known = [v for h in closed if h.hour == hour and (v := value(h)) is not None]
        return sum(known) / len(known) if len(known) == times[hour] else None

    measured = {
        h.hour: MeasuredHour(
            production=mean(h.hour, lambda one: one.production_kwh),
            consumption=mean(h.hour, lambda one: one.consumption_kwh),
            soc=h.soc_percent,
            stored=mean(h.hour, lambda one: one.stored_kwh),
            charged=mean(h.hour, lambda one: one.charge_kwh),
            discharged=mean(h.hour, lambda one: one.discharge_kwh),
            bought=mean(h.hour, lambda one: one.import_kwh),
            sold=mean(h.hour, lambda one: one.export_kwh),
        )
        for h in closed
    }
    names = {device.key: device.name for device in report.devices}
    planned = (initial or {}).get(DEVICES_KEY)
    above = {device.name: names.get(device.parent) for device in report.devices if device.parent}
    facts = Facts(
        upstream={name: parent for name, parent in above.items() if parent is not None},
        devices={
            names[key]: {hour: kwh / times[hour] for hour, kwh in hours.items() if times.get(hour)}
            for key, hours in report.device_hours.items()
            if key in names
        },
        managed=frozenset(names[key] for key in managed if key in names),
        estimated={
            " + ".join(one.names): {
                hour: kwh / times[hour]
                for hour, kwh in report.estimate_hours.get(one.key, {}).items()
                if times.get(hour)
            }
            for one in report.estimates
        },
        planned=planned if isinstance(planned, Mapping) else None,
        grid_charge={hour: mean(hour, lambda one: one.grid_charge_kwh) or 0.0 for hour in measured},
        decisions=decisions or Decisions(),
    )
    return forecast_accuracy.assess(
        initial,
        measured,
        today=report.when == "today",
        solar=report.solar,
        battery=report.battery,
        capacity_kwh=capacity_kwh,
        start_percent=report.soc_start_percent if report.soc_start_measured else None,
        facts=facts,
    )


Known = Literal["past", "today", "future"]


@dataclass(frozen=True)
class DayFlows:
    when: Known
    raw: list[Flow]  # relevés seuls, depuis l'origine de l'énergie
    flows: list[Flow]  # la journée : mesurée, puis prévue
    limit: datetime  # fin de la partie mesurée


def _until_day(
    state: Any, house: House, before: Sequence[DayView], start: datetime, now: datetime
) -> list[Flow]:
    """Ce que la batterie traverse avant un jour à venir : les relevés, puis le plan de chaque
    jour d'ici là. Sans eux, l'énergie prise au réseau et encore gardée passait pour du soleil."""
    today = datetime.combine(now.astimezone(house.zone).date(), time(), house.zone)
    raw = house.metered(house.origin(today), today + timedelta(days=1))
    attribute(raw, house.capacity_kwh, house.solar, bool(house.batteries))
    limit = max(today, measured_end(state, raw, now) or today)
    views = {view.day: view for view in before}
    flows = [flow for flow in raw if flow.start < limit]
    for moment in _hours_between(limit, start, house.zone):
        view = views.get(moment.date())
        planned = planned_flow(view, moment.hour, moment) if view is not None else None
        flows.append(planned or Flow(moment, measured=False))
    return flows


async def views_before(state: Any, house: House, day: date, now: datetime) -> list[DayView]:
    """Plans d'aujourd'hui à la veille de ``day`` : de quoi suivre la batterie jusque-là."""
    from wattslot.views.routes import day_view_of

    today = now.astimezone(house.zone).date()
    found = []
    for offset in range((day - today).days if house.batteries else 0):
        kind = view_kind(today + timedelta(days=offset), today)
        view = await day_view_of(state, kind, counted=False) if kind is not None else None
        if view is not None and view.day == today + timedelta(days=offset):
            found.append(view)
    return found


def day_flows(
    state: Any,
    house: House,
    day: date,
    view: DayView | None,
    now: datetime,
    before: Sequence[DayView] = (),
) -> DayFlows:
    """Heures de la journée, mesurées puis prévues : la base du Bilan et des indicateurs.
    ``before`` : plans des jours d'ici là, pour l'origine de l'énergie d'un jour à venir."""
    today = now.astimezone(house.zone).date()
    when: Known = "past" if day < today else "today" if day == today else "future"
    start, end = day_bounds(day, day, house.zone)
    # Les heures à venir sont celles du plan ; l'origine de l'énergie suit la batterie mesurée.
    raw = house.metered(house.origin(start), end) if when != "future" else []
    attribute(raw, house.capacity_kwh, house.solar, bool(house.batteries))
    limit = end if when == "past" else start
    if when == "today":
        limit = max(start, measured_end(state, raw, now) or start)
    flows = [flow for flow in raw if flow.start < limit]
    if when == "future" and before:
        flows = _until_day(state, house, before, start, now)
    if view is not None and when != "past":
        for moment in _hours_between(max(start, limit), end, house.zone):
            planned = planned_flow(view, moment.hour, moment)
            flows.append(planned or Flow(moment, measured=False))
        attribute(flows, house.capacity_kwh, house.solar, bool(house.batteries))
    elif when != "past":
        flows += [Flow(m, measured=False) for m in _hours_between(limit, end, house.zone)]
    return DayFlows(when, raw, [flow for flow in flows if flow.start >= start], limit)


def counted_indicators(state: Any, house: House, view: DayView, now: datetime) -> DayView:
    """Coût et échanges de la journée tels que le Bilan les compte. Le plan chiffre avec la
    prévision toutes les heures à partir de son calcul, même passées depuis : le chauffe-eau parti
    à 23 h manquait aux indicateurs de la veille (2,16 € contre 2,26 €, 29/12/2026). Sans mesure
    ni prix, ceux du plan."""
    if view.indicators is None:
        return view
    found = day_flows(state, house, view.day, view, now)
    total = balance(found.flows, house, found.limit)
    if total.cost_eur is None or total.import_kwh is None:
        return view
    values: dict[str, Any] = {
        "cost_eur": total.cost_eur,
        "subscription_eur": total.subscription_eur or 0.0,
        "import_kwh": total.import_kwh,
        "export_kwh": total.export_kwh or 0.0,
        "self_consumption_percent": total.self_consumption_percent,
    }
    # Les énergies du résumé aussi : l'Assistant annonçait 22,51 kWh de soleil et 22,28 kWh
    # consommés, à côté des 22,98 et 22,50 kWh du Bilan.
    summary = {
        "grid_import_kwh": total.import_kwh,
        "grid_export_kwh": total.export_kwh or 0.0,
        "consumption_kwh": total.consumption_kwh,
        **({} if total.production_kwh is None else {"production_kwh": total.production_kwh}),
    }
    return view.model_copy(
        update={
            "indicators": view.indicators.model_copy(update=values),
            "summary": view.summary.model_copy(update=summary),
        }
    )


def day_report(
    state: Any,
    house: House,
    day: date,
    view: DayView | None,
    now: datetime,
    initial: Mapping[str, Any] | None = None,
    before: Sequence[DayView] = (),
    decisions: Decisions | None = None,
) -> DayReport:
    """``initial`` : première prévision de ce jour (``prevision_initiale``), si elle est gardée ;
    ``decisions`` : ce qui a été décidé ensuite."""
    from wattslot import unmetered_history

    start, end = day_bounds(day, day, house.zone)
    found = day_flows(state, house, day, view, now, before)
    when, raw, flows, limit = found.when, found.raw, found.flows, found.limit
    levels = house.levels(start - timedelta(hours=1), end) if when != "future" else {}
    points = {p.hour: p for p in view.hours} if view is not None else {}
    prices = house.prices_of(day)
    top = max(prices[0].values()) if prices else None
    hours = []
    for flow in flows:
        hour = flow.start.hour
        price = prices[0][hour] if prices else None
        known = flow.consumption is not None
        soc = (
            levels.get(flow.start.astimezone(UTC))
            if flow.measured
            else (points[hour].soc_percent if hour in points else None)
        )
        hours.append(
            ReportHour(
                hour=hour,
                measured=flow.measured,
                production_kwh=(
                    _round(flow.production)
                    if flow.production is not None
                    else (0.0 if known and house.solar else None)
                ),
                consumption_kwh=_round(flow.consumption) if flow.consumption is not None else None,
                solar_kwh=_round(flow.solar) if known else None,
                battery_kwh=_round(flow.battery) if known else None,
                grid_kwh=_round(flow.grid) if known else None,
                grid_charge_kwh=_round(flow.grid_charge) if known and house.batteries else None,
                charge_kwh=_round(flow.charged) if flow.charged is not None else None,
                discharge_kwh=_round(flow.discharged) if flow.discharged is not None else None,
                import_kwh=_round(flow.imported) if flow.imported is not None else None,
                export_kwh=_round(flow.exported) if flow.exported is not None else None,
                soc_percent=soc,
                price_eur_kwh=price,
                off_peak=price is not None and top is not None and price < top,
                cost_eur=_money(_plus(flow.imported) * price)
                if price is not None and flow.imported is not None
                else None,
                income_eur=_money(_plus(flow.exported) * prices[1][hour])
                if prices is not None and flow.exported is not None
                else None,
                stored_kwh=_round(_plus(flow.charged) - _plus(flow.discharged))
                if flow.charged is not None or flow.discharged is not None
                else None,
            )
        )
    # Départ d'un jour à venir : le niveau que son plan suppose à minuit, celui sur lequel la
    # veille se termine. Sans lui la courbe commençait à 1 h, fin de la première heure.
    begin = levels.get((start - timedelta(hours=1)).astimezone(UTC))
    planned_begin = begin is None and view is not None and not (hours and hours[0].measured)
    if planned_begin and view is not None and view.departure is not None:
        begin = view.departure.soc_percent
    highest = house.highest_level(start, limit) if when != "future" and limit > start else None
    # Le départ d'abord : à égalité, le plus haut du jour est celui de minuit.
    tops = [(begin, 0.0)] if begin is not None else []
    if highest:
        tops.append((highest[0], _hour_of(highest[1], house.zone) + 0.25))
    tops += [
        (h.soc_percent, h.hour + 1.0) for h in hours if not h.measured and h.soc_percent is not None
    ]
    best = max(tops, key=lambda item: item[0], default=None)
    measured = device_hours(house, start, limit) if when != "future" else {}
    until = 24.0 if limit >= end else _hour_of(limit, house.zone)
    counts = _counts(state, house, day, day) if when != "future" else {}
    if view is not None and when != "future":
        counts = {**counts, **_drawn_cycles(view, house, until)}
    rest = _rest(state, house, day, day, flows, measured, now)
    report = DayReport(
        day=day,
        when=when,
        view=view.kind if view is not None else None,
        solar=house.solar,
        battery=bool(house.batteries),
        hours=hours,
        measured_until=(
            next((h.hour for h in hours if not h.measured), 24) if when == "today" else None
        ),
        soc_start_percent=begin,
        soc_start_measured=not planned_begin,
        soc_max_percent=best[0] if best else None,
        soc_max_hour=round(best[1], 2) if best else None,
        balance=balance(flows, house, limit),
        costs=day_costs(flows, house),
        measured=_so_far([flow for flow in flows if flow.measured], house)
        if when == "today"
        else None,
        carbon=house.carbon_followed,
        weather=_weather_of(state, day, now, house.zone),
        daylight=daylight_of(day, house.zone, position(getattr(state, "home_assistant", None)))
        if when == "today"
        else None,
        devices=(device_energies(house, flows, measured, counts) if when != "future" else []),
        device_hours=_by_clock_hour(measured, house.zone),
        unmeasured=rest.unmeasured,
        estimates=rest.estimates,
        estimate_hours=rest.hours,
        unmetered_rows=unmetered_history.timeline_rows(
            state, house, day, flows, rest.hours, view is not None, now
        )
        if unmetered.any_declared(state.database)
        else [],
        announced=unmetered.announced_runs(state.database, day, day).get(day, []),
        planned_costs=_planned_costs(view, flows, house)
        if view is not None and when != "past"
        else {},
        rows=past_rows(state, house, day) if when == "past" and view is None else [],
        cycles=day_cycles(state, house, day, [f for f in raw if f.start >= start], now)
        if when != "future"
        else [],
        cycles_unknown=[
            device.name
            for device in house.home.devices
            if (log := cycle_logs(state, house).get(device.key)) is not None
            and day not in log.sources
        ]
        if when == "past" and view is None
        else [],
    )
    # Hier aussi, tant que sa dernière heure n'est pas agrégée : la minute d'après minuit.
    since = (
        limit
        if when == "today"
        else measured_end(state, raw, now)
        if view and when == "past"
        else None
    )
    if since is not None and since < end:
        report.open_hours, report.battery_levels = measured_since(
            state, house, start, max(start, since), end, now
        )
    if when == "today":
        closed = {device.key: device.energy_kwh or 0.0 for device in report.devices}
        report.devices_now = {
            key: _round(closed.get(key, 0.0) + since)
            for key, since in devices_until(state, house, limit, now).items()
        }
    if when != "future":
        report.accuracy = day_accuracy(
            initial,
            report,
            house.capacity_kwh,
            configuration.keys_with(house.home, house.saved, configuration.SCHEDULED),
            decisions,
        )
        report.first_forecast = forecast_accuracy.first_forecast(initial)
    return report


def _so_far(flows: Sequence[Flow], house: House) -> SoFar:
    """Les heures closes seules, comme le mois et l'année les comptent."""
    known = [flow.start.astimezone(UTC) for flow in flows if flow.consumption is not None]
    until = known[-1] + timedelta(hours=1) if known else None
    return SoFar(until=until, balance=balance(flows, house), costs=day_costs(flows, house))


def _by_clock_hour(
    measured: Mapping[str, Mapping[datetime, float]], zone: ZoneInfo
) -> dict[str, dict[int, float]]:
    """Heures d'horloge : celle du passage à l'heure d'hiver réunit ses deux heures réelles."""
    found: dict[str, dict[int, float]] = {}
    for key, hours in measured.items():
        sums: dict[int, float] = defaultdict(float)
        for moment, kwh in hours.items():
            sums[moment.astimezone(zone).hour] += kwh
        found[key] = {hour: _round(kwh) for hour, kwh in sorted(sums.items())}
    return found


def _weather_of(state: Any, day: date, now: datetime, zone: ZoneInfo) -> DayWeather | None:
    today = PlanStore(state.database).load("today")
    forecast = weather.stored(today.content) if today is not None else None
    where = position(getattr(state, "home_assistant", None))
    read = getattr(getattr(state, "ingestor", None), "weather_now", None)
    live = CurrentWeather(**asdict(read)) if read is not None else None
    return day_weather.weather_of(state.database, forecast, day, now, zone, where, live)


def _kept_plan(state: Any, kind: Kind | None, day: date) -> Mapping[str, Any] | None:
    """Plan gardé de ce jour, avec sa première prévision (hier et aujourd'hui seulement)."""
    if kind not in ("yesterday", "today"):
        return None
    plan = PlanStore(state.database).load(kind)
    if plan is None or plan.day != day:
        return None
    return plan.content if isinstance(plan.content, Mapping) else None


@router.get("/api/history/day/{day}")
async def day_route(request: Request, day: date, lang: str = "fr") -> DayReport:
    """Bilan d'un jour : mesuré s'il est passé, mesuré puis prévu aujourd'hui, prévu ensuite."""
    from wattslot.views.routes import day_view_of

    state = request.app.state
    house = await house_of(state)
    now = datetime.now(UTC)
    kind = view_kind(day, now.astimezone(house.zone).date())
    view = await day_view_of(state, kind, lang, counted=False) if kind is not None else None
    if view is not None and view.day != day:  # plan pas encore refait depuis minuit
        view = None
    plan = _kept_plan(state, kind, day)
    kept = forecast_archive.load(state.database, house.home, day, plan, now.astimezone(house.zone))
    before = await views_before(state, house, day, now)
    return await anyio.to_thread.run_sync(
        day_report, state, house, day, view, now, kept.initial, before, kept.decisions
    )


# --- Bilan d'un mois, d'une année -------------------------------------------------------------


Span = Literal["week", "month", "year"]


class Bucket(BaseModel):
    start: date
    balance: Balance


class PeriodReport(BaseModel):
    period: Span
    start: date
    end: date  # dernier jour compris
    since: date | None = None  # premier mois dont des heures sont gardées
    # Début de la première et de la dernière heure où la maison est mesurée.
    measured_from: datetime | None = None
    measured_to: datetime | None = None
    solar: bool
    battery: bool
    carbon: bool = False  # une entité donne l'intensité carbone du réseau
    balance: Balance
    previous_cost_eur: float | None = None  # semaine ou mois d'avant, entièrement mesuré
    buckets: list[Bucket]
    devices: list[DeviceEnergy]
    unmeasured: Unmeasured | None = None
    estimates: list[Estimate] = []


def month_end(first: date) -> date:
    return (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)


def span_of(period: Span, day: date) -> tuple[date, date]:
    """Premier et dernier jours de la semaine (du lundi au dimanche), du mois ou de l'année de
    ``day``."""
    if period == "week":
        monday = day - timedelta(days=day.weekday())
        return monday, monday + timedelta(days=6)
    if period == "month":
        return day.replace(day=1), month_end(day)
    return day.replace(month=1, day=1), day.replace(month=12, day=31)


def previous_month(first: date) -> date:
    return (first - timedelta(days=1)).replace(day=1)


def first_month(state: Any) -> date | None:
    """Premier mois dont l'application garde des heures."""
    return cycle_history.first_hour_day(state.graph)


def period_report(
    state: Any, house: House, period: Span, first: date, now: datetime
) -> PeriodReport:
    today = now.astimezone(house.zone).date()
    first, last = span_of(period, first)
    since = first_month(state)
    shown = min(last, today)
    begin = max(first, since) if since is not None else first
    start, end = day_bounds(begin, shown, house.zone)
    flows = house.flows(start, end) if begin <= shown else []
    if shown == today:
        end = max(start, measured_end(state, flows, now) or start)
        flows = [f for f in flows if f.start < end]
    if begin == since:  # heures d'avant la première mesure : l'application n'était pas là
        first_known = next((i for i, f in enumerate(flows) if f.consumption is not None), 0)
        flows = flows[first_known:]
    groups: dict[date, list[Flow]] = defaultdict(list)
    for flow in flows:
        day = flow.start.date()
        groups[day.replace(day=1) if period == "year" else day].append(flow)
    previous = None
    before, before_end = span_of(period, first - timedelta(days=1))
    if period != "year" and since is not None and before >= since:
        found = balance(house.flows(*day_bounds(before, before_end, house.zone)), house)
        if not found.hours_missing and found.hours_priced == found.hours:
            previous = found.cost_eur
    measured = device_hours(house, start, end) if flows else {}
    known = [f.start for f in flows if f.consumption is not None]
    by: Literal["hour", "month"] = "month" if period == "year" else "hour"
    rest = _rest(state, house, begin, shown, flows, measured, now, by)
    return PeriodReport(
        period=period,
        start=first,
        end=last,
        since=since,
        measured_from=known[0] if known else None,
        measured_to=known[-1] if known else None,
        solar=house.solar,
        battery=bool(house.batteries),
        carbon=house.carbon_followed,
        balance=balance(flows, house),
        previous_cost_eur=previous,
        buckets=[Bucket(start=day, balance=balance(groups[day], house)) for day in sorted(groups)],
        devices=device_energies(house, flows, measured, _counts(state, house, begin, shown))
        if flows
        else [],
        unmeasured=rest.unmeasured,
        estimates=rest.estimates,
    )


def _data_version(state: Any) -> tuple[Any, ...]:
    """Ce qui change des mesures déjà lues : corrections, reprises de l'historique, capteurs
    absents. Trois lectures d'un index ou de tables de quelques lignes."""
    database = getattr(state, "database", None)
    if database is None:
        return ()
    ingestor = getattr(state, "ingestor", None)
    return (
        *database.execute(
            "SELECT COUNT(*), COUNT(undone_at), MAX(id) FROM quality_corrections"
        ).fetchone(),
        *database.execute(
            "SELECT COUNT(*), MAX(imported_at), SUM(hours) FROM history_import"
        ).fetchone(),
        getattr(ingestor, "absent_count", 0),
        getattr(state, "upstream", ()),
    )


def _cached(state: Any, key: tuple[Any, ...], build: Any) -> Any:
    """Résultat gardé quelques minutes : une année lit des milliers d'heures de chaque compteur.
    La clé porte la dernière heure agrégée : une mesure nouvelle est vue aussitôt. Une correction,
    une reprise de l'historique, un capteur perdu ou retrouvé aussi (``_data_version``)."""
    key = (*key, _data_version(state))
    cache: dict[tuple[Any, ...], tuple[float, Any]] | None = getattr(state, "history_cache", None)
    if cache is None:
        cache = state.history_cache = {}
    moment = time_module.monotonic()
    for old in [k for k, (at, _) in cache.items() if moment - at > CACHE_S]:
        cache.pop(old, None)
    if key not in cache:
        cache[key] = (moment, build())
    return cache[key][1]


@dataclass(frozen=True)
class MeanCycle:
    """Cycle moyen d'une période, sur ceux mesurés au quart d'heure ou mieux."""

    count: int
    minutes: int
    kwh: float


@dataclass(frozen=True)
class SpanReport:
    """Mesures du premier au dernier jour compris, pour l'assistant : les mêmes totaux que le
    bilan du jour, du mois ou de l'année quand la période est la leur."""

    first: date
    last: date
    with_today: bool
    until: datetime | None  # fin des heures comptées, si aujourd'hui est dans la période
    measured_days: int
    balance: Balance
    devices: list[DeviceEnergy]
    cycles: dict[str, cycle_history.Tally]  # équipements à cycles, inconnus compris
    means: dict[str, MeanCycle]
    unmeasured: Unmeasured | None  # ce qu'aucun équipement n'explique
    estimates: list[Estimate]  # équipements déclarés sans capteur : jamais des mesures
    tracked_kwh: float | None  # équipements suivis, chaque énergie comptée une fois
    unchanged: dict[str, date]  # compteurs peut-être figés : leur zéro n'est pas une mesure sûre


def span_report(state: Any, house: House, first: date, last: date, now: datetime) -> SpanReport:
    """``last`` : au plus aujourd'hui. Gardé quelques minutes, comme les bilans."""
    today = now.astimezone(house.zone).date()
    done = state.aggregator.status().complete_until.get(HOUR)

    def build() -> SpanReport:
        since = first_month(state)
        begin = max(first, since) if since is not None else first
        start, end = day_bounds(begin, max(last, begin), house.zone)
        flows = house.flows(start, end) if begin <= last else []
        until = None
        if last == today:
            until = max(start, measured_end(state, flows, now) or start)
        flows = [f for f in flows if f.start >= start and (until is None or f.start < until)]
        if begin == since:
            known = next((i for i, f in enumerate(flows) if f.consumption is not None), 0)
            flows = flows[known:]
        measured = device_hours(house, start, until or end) if begin <= last else {}
        days = {f.start.date() for f in flows if f.consumption is not None}
        days |= {m.astimezone(house.zone).date() for hours in measured.values() for m in hours}
        logs = {k: g for k in cycle_logs(state, house) if (g := _log_of(state, house, k))}
        means = {}
        for key, log in logs.items():
            exact = [c for c in log.between(first, last, house.zone) if not c.hourly]
            if exact:
                means[key] = MeanCycle(
                    len(exact),
                    round(sum(c.minutes for c in exact) / len(exact)),
                    _round(sum(c.energy_kwh for c in exact) / len(exact)),
                )
        rest = _rest(state, house, begin, max(last, begin), flows, measured, now, None)
        energies = device_energies(house, flows, measured, _counts(state, house, first, last))
        still = unchanged_devices(state, house, today, energies)
        covered = [
            d.covered_kwh
            for one in energies
            if (d := one.outside if one.parent else one) is not None and d.covered_kwh is not None
        ]
        return SpanReport(
            first=first,
            last=last,
            with_today=last == today,
            until=until,
            measured_days=len(days),
            balance=balance(flows, house),
            devices=energies,
            unmeasured=rest.unmeasured,
            estimates=rest.estimates,
            tracked_kwh=_round(sum(covered)) if covered else None,
            unchanged={key: day for key, day in still.items() if day < last},
            cycles={k: g.tally(first, last, today, house.zone) for k, g in logs.items()},
            means=means,
        )

    setup = house.saved.model_dump_json()
    key = (
        "span",
        first,
        last,
        today,
        done,
        setup,
        len(house.home.devices),
        unmetered.version(state.database),
    )
    found: SpanReport = _cached(state, key, build)
    return found


class HistoryStart(BaseModel):
    since: date | None = None  # premier mois dont des heures sont gardées


@router.get("/api/history/first")
def first_route(request: Request) -> HistoryStart:
    """Début de l'historique, lu à part : les listes de mois l'attendaient avec tout un bilan,
    jusqu'à 15 s à la première lecture (28/12/2026)."""
    return HistoryStart(since=first_month(request.app.state))


class HistoryProgress(BaseModel):
    done: int  # mois de compteur déjà lus
    total: int


@router.get("/api/history/progress")
async def progress_route(request: Request, period: Span, start: date) -> HistoryProgress:
    """Où en est la première lecture des mois terminés d'une période : demandé par l'écran
    seulement quand elle se fait attendre."""
    state = request.app.state
    if state.aggregator is None:
        raise HTTPException(status_code=503, detail="not_connected")

    def build() -> HistoryProgress:
        home = home_model.load(state.graph)
        entities = [
            s.entity_id
            for d in home.devices
            for s in home_model.counted_sensors(d)
            if s.role in ENERGY_ROLES
        ]
        last = span_of(period, start)[1]
        since = first_month(state)
        first = max(start, since) if since is not None else start
        done, total = state.aggregator.energy_progress(entities, first, last)
        return HistoryProgress(done=done, total=total)

    return await anyio.to_thread.run_sync(build)


@router.get("/api/history/period/{period}")
async def period_route(request: Request, period: Span, start: date) -> PeriodReport:
    """Bilan d'une semaine ou d'un mois (jour par jour), ou d'une année (mois par mois) ; mesures
    seulement."""
    state = request.app.state
    house = await house_of(state)
    now = datetime.now(UTC)
    today = now.astimezone(house.zone).date()
    until = state.aggregator.status().complete_until.get(HOUR)

    def build() -> PeriodReport:
        report: PeriodReport = _cached(
            state,
            (
                period,
                start,
                today,
                until,
                house.saved.model_dump_json(),
                len(house.home.devices),
                unmetered.version(state.database),
            ),
            lambda: period_report(state, house, period, start, now),
        )
        return report

    return await anyio.to_thread.run_sync(build)


# --- Équipements ------------------------------------------------------------------------------


class CycleRecord(BaseModel):
    start: datetime
    end: datetime
    minutes: int
    energy_kwh: float
    mean_w: int
    unusual: Literal["duration", "power_high", "power_low"] | None = None
    verdict: str | None = None  # jugement gardé au carnet
    judgement: int | None = None  # la note qui le porte
    # Notes à montrer avec lui (``with_notes``) : les siennes, celles de sa journée, puis celles
    # d'une période finie la veille.
    notes: list[int] = []
    split: bool = False  # une des charges d'une activité qui en enchaînait plusieurs
    uncertain: bool = False  # peut-être plusieurs charges : hors des cycles habituels
    hourly: bool = False  # reconstruit sur les heures : bornes à l'heure près, pas de courbe
    watts: list[int] = []  # puissance moyenne de chaque quart d'heure
    # Puissance relevée au repos, juste avant et juste après : seulement pour dessiner le départ
    # et l'arrêt. ``None`` : pas de relevé gardé, le dessin rejoint alors zéro sans le mesurer.
    before_w: int | None = None
    after_w: int | None = None


class Usual(BaseModel):
    """Cycles d'avant, auxquels celui-ci est comparé."""

    cycles: int
    minutes: int
    energy_kwh: float
    mean_w: int
    low_w: list[int]
    high_w: list[int]


class Note(BaseModel):
    id: int
    created_at: datetime
    day: date
    until: date | None = None  # dernier jour, quand la note en couvre plusieurs
    kind: Literal["note", "normal", "fault", "unknown", "maintenance"]
    code: str | None = None  # ce qui était inhabituel
    cycle_start: datetime | None = None
    text: str = ""


class NoteRequest(BaseModel):
    kind: Literal["note", "normal", "fault", "unknown", "maintenance"] = "note"
    text: str = Field(default="", max_length=500)
    day: date | None = None
    until: date | None = None
    code: str | None = Field(default=None, max_length=40)
    cycle_start: datetime | None = None


class Alert(BaseModel):
    """Cycle récent inhabituel, pas encore jugé."""

    cycle: CycleRecord
    usual: Usual
    seen: Note | None = None  # dernière explication donnée au même écart
    # Écart semblable déjà jugé normal, et pas nettement plus fort : dit dans la fiche seulement,
    # sans pastille ni notification.
    known: bool = False


class DaySum(BaseModel):
    start: date
    energy_kwh: float | None = None
    returned_kwh: float | None = None  # batterie : énergie rendue
    cost_eur: float | None = None
    cycles: int | None = None  # ``None`` : inconnus, pas nuls
    cycles_at_least: bool = False  # minimum : en partie reconstruits sur les heures
    cycles_since: date | None = None  # période connue en partie : premier jour connu
    hours: int = 0  # heures mesurées
    # Part de l'énergie dont le prix est connu, et son coût (``device_coverage``).
    priced_kwh: float | None = None
    priced_cost_eur: float | None = None


class DeviceHour(BaseModel):
    """Une heure de l'équipement, d'après ses seuls capteurs."""

    hour: int
    energy_kwh: float | None = None  # consommée, produite, chargée ou achetée
    returned_kwh: float | None = None  # rendue par la batterie, ou envoyée au réseau
    soc_percent: float | None = None  # batterie, à la fin de l'heure


class DeviceSummary(DeviceEnergy):
    behavior: str | None = None
    # Dernier jour où son compteur a avancé, quand il est peut-être figé (``unchanged_since``).
    unchanged_since: date | None = None
    last_start: datetime | None = None
    alert: Alert | None = None
    # Panneaux : production moyenne du dernier quart d'heure clos, celui de ``views/now.py``.
    power_w: float | None = None
    power_from: datetime | None = None
    power_until: datetime | None = None


class LatestCycle(BaseModel):
    """Cycle qui n'est pas encore dans l'historique : en marche, ou arrêté mais pas encore sûr de
    l'être. Ses valeurs sont provisoires, et absentes si son départ n'est pas de ce jour."""

    state: Literal["running", "pending"]
    day: date
    start: datetime | None = None
    end: datetime | None = None  # seulement arrêté
    minutes: int | None = None
    energy_kwh: float | None = None
    mean_w: int | None = None
    # Puissance moyenne de chaque quart d'heure ; en marche, celui qui commence attend cinq minutes.
    watts: list[int] = []
    before_w: int | None = None  # au repos, juste avant : pour le dessin, comme un cycle fini
    # Maison muette depuis ce relevé : la courbe s'arrête là, rien n'est prolongé.
    unheard_since: datetime | None = None


def latest_cycle(
    log: cycle_history.CycleLog, zone: ZoneInfo, moment: datetime
) -> LatestCycle | None:
    now = log.under_way
    if now.latest is None:
        return None
    start = now.latest.start.astimezone(zone)
    if now.since_yesterday:
        # Coupé par minuit : relu sur les heures du compteur, une fois l'heure suivante mesurée.
        midnight = datetime.combine(now.latest.end.astimezone(zone).date(), time(), zone)
        read = any(c.end > midnight for c in log.cycles)
        if now.state == "pending" and (read or moment - now.latest.end > NIGHT_WAIT):
            return None
        if start >= midnight:  # la veille n'est plus gardée : son départ n'est pas connu
            return LatestCycle(state=now.state, day=start.date() - timedelta(days=1))
    return LatestCycle(
        state=now.state,
        day=start.date(),
        start=start,
        end=now.latest.end.astimezone(zone) if now.state == "pending" else None,
        minutes=round(now.latest.minutes),
        energy_kwh=_round(now.latest.energy_kwh),
        mean_w=round(_mean_w(now.latest)),
        watts=(running_watts if now.state == "running" else cycle_watts)(
            now.latest if now.power_kwh is None else replace(now.latest, energy_kwh=now.power_kwh)
        ),
        unheard_since=(
            now.until.astimezone(zone)
            if now.until is not None and moment - now.until > SILENCE
            else None
        ),
    )


def latest_of(
    house: House, device: HomeDevice, log: cycle_history.CycleLog | None, now: datetime
) -> LatestCycle | None:
    found = latest_cycle(log, house.zone, now) if log is not None else None
    if found is None or found.start is None or log is None or log.under_way.latest is None:
        return found
    seen = CycleRecord(
        start=found.start,
        end=log.under_way.latest.end,
        minutes=found.minutes or 0,
        energy_kwh=found.energy_kwh or 0.0,
        mean_w=found.mean_w or 0,
        watts=found.watts,
    )
    found.before_w = with_rest(house, device, [seen])[0].before_w
    return found


class LatestAnswer(BaseModel):
    """Le cycle en cours seul, relu chaque minute par la fiche ouverte : tout l'historique n'est
    redemandé que lorsque ``last_start`` (dernier cycle fini) change."""

    latest: LatestCycle | None = None
    last_start: datetime | None = None
    power: list[PowerPoint] = []  # marche continue : sa puissance d'aujourd'hui, sans cycle


class DeviceHistory(BaseModel):
    key: str
    name: str
    kind: DeviceKind
    behavior: str | None = None
    cycles: list[CycleRecord]  # du plus récent au plus ancien
    latest: LatestCycle | None = None  # pas encore dans ``cycles``
    usual: Usual | None = None
    alert: Alert | None = None
    today: list[DeviceHour] = []  # heures closes d'aujourd'hui, propres à cet équipement
    power: list[PowerPoint] = []  # marche continue : sa puissance d'aujourd'hui
    days: list[DaySum]  # 31 derniers jours
    months: list[DaySum]
    notes: list[Note]


def _mean_w(cycle: Cycle) -> float:
    return cycle.energy_kwh * 60_000 / cycle.minutes if cycle.minutes > 0 else 0.0


SURE_MINUTES = 5.0  # en dessous, la moyenne d'un quart d'heure entamé n'est pas sûre


def cycle_watts(cycle: Cycle) -> list[int]:
    """Puissance moyenne de chaque quart d'heure du cycle, d'après sa forme gardée au journal ;
    le dernier quart d'heure est ramené à sa partie en marche."""
    watts = []
    for index, part in enumerate(cycle.shape):
        length = min(15.0, cycle.minutes - 15 * index)
        if length <= 0:
            break
        watts.append(round(part * cycle.energy_kwh * 60_000 / max(length, SURE_MINUTES)))
    return watts


def running_watts(cycle: Cycle) -> list[int]:
    """Puissances d'un cycle en marche. Constaté le 28/12/2026 : l'énergie d'un quart d'heure
    à peine entamé, divisée par cinq minutes, faisait tomber la courbe à 150 W pour 700 W mesurés,
    puis remonter. Il attend donc d'avoir cinq minutes ; le premier vaut sa moyenne réelle."""
    watts = cycle_watts(cycle)
    if not watts or cycle.minutes - 15 * (len(watts) - 1) >= SURE_MINUTES:
        return watts
    return watts[:-1] or [round(_mean_w(cycle))]


def _quantile(values: Sequence[float], share: float) -> float:
    ordered = sorted(values)
    position = share * (len(ordered) - 1)
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def usual_of(cycles: Sequence[Cycle]) -> Usual | None:
    """Cycles habituels, sans ceux qui contiennent peut-être plusieurs charges."""
    kept = significant([c for c in cycles if not c.uncertain])
    if len(kept) < USUAL_CYCLES:
        return None
    curves = [curve for c in kept if (curve := cycle_watts(c))]
    length = round(_quantile([len(curve) for curve in curves], 0.9)) if curves else 0
    columns = [[curve[i] if i < len(curve) else 0 for curve in curves] for i in range(length)]
    return Usual(
        cycles=len(kept),
        minutes=round(median(c.minutes for c in kept)),
        energy_kwh=_round(median(c.energy_kwh for c in kept)),
        mean_w=round(median(_mean_w(c) for c in kept)),
        low_w=[round(_quantile(column, 0.1)) for column in columns],
        high_w=[round(_quantile(column, 0.9)) for column in columns],
    )


def _above(value: float, usual: Sequence[float]) -> bool:
    return value > max(median(usual) * (1 + POWER_RATIO), _quantile(usual, 0.95) * 1.1)


def _below(value: float, usual: Sequence[float]) -> bool:
    return value < min(median(usual) * (1 - POWER_RATIO), _quantile(usual, 0.05) * 0.9)


def unusual(
    cycle: Cycle, before: Sequence[Cycle]
) -> Literal["duration", "power_high", "power_low"] | None:
    """Écart d'un cycle aux cycles d'avant. La puissance d'abord : c'est elle qui trahit une
    panne ; la durée seule varie avec l'usage (eau tirée, programme choisi) et n'est signalée
    que bien au-delà des cycles déjà vus. Un cycle qui en contient peut-être deux n'est pas jugé.

    La puissance moyenne ne suffit pas : celle d'un lave-linge monte avec un programme plus court
    ou une eau plus froide, celle d'un chauffe-eau baisse s'il reste en veille après sa chauffe.
    Sa pointe (le quart d'heure le plus fort) doit sortir de l'habitude aussi, dans le même sens
    (31/12/2026). Sans courbe gardée, la moyenne décide seule."""
    if cycle.uncertain:
        return None
    kept = significant([*(c for c in before if not c.uncertain), cycle])
    if cycle not in kept or len(kept) - 1 < USUAL_CYCLES:
        return None
    others = [c for c in kept if c is not cycle]
    powers = [_mean_w(c) for c in others]
    measures: list[tuple[float, Sequence[float]]] = [(_mean_w(cycle), powers)]
    peaks = [max(watts) for c in others if (watts := cycle_watts(c))]
    if (watts := cycle_watts(cycle)) and len(peaks) >= USUAL_CYCLES:
        measures.append((max(watts), peaks))
    if all(_above(value, usual) for value, usual in measures):
        return "power_high"
    if all(_below(value, usual) for value, usual in measures):
        return "power_low"
    minutes = [c.minutes for c in others]
    if (
        cycle.minutes > max(median(minutes) * LONG_RATIO, _quantile(minutes, 0.95) * 1.1)
        and cycle.minutes - median(minutes) >= LONG_MIN
    ):
        return "duration"
    return None


def _before(cycles: Sequence[Cycle], index: int) -> list[Cycle]:
    first = cycles[index].start - timedelta(days=USUAL_DAYS)
    return [c for c in cycles[:index] if c.start >= first]


def notes_of(database: sqlite3.Connection, key: str) -> list[Note]:
    rows = database.execute(
        "SELECT id, created_at, day, kind, code, cycle_start, text, until FROM device_notes "
        "WHERE device_key = ? ORDER BY day DESC, id DESC",
        (key,),
    )
    return [
        Note(
            id=row[0],
            created_at=datetime.fromisoformat(row[1]),
            day=date.fromisoformat(row[2]),
            kind=row[3],
            code=row[4],
            cycle_start=datetime.fromisoformat(row[5]) if row[5] else None,
            text=row[6],
            until=date.fromisoformat(row[7]) if row[7] else None,
        )
        for row in rows
    ]


def cycle_of(note: Note, cycles: Sequence[Cycle | CycleRecord]) -> datetime | None:
    """Départ du cycle dont parle une note. Celui qu'elle a noté, sinon le cycle qui contient cet
    instant ou commence juste après : une charge séparée ou réunie autrement garde ses notes."""
    noted = note.cycle_start
    if noted is None:
        return None
    # En instants : à l'heure répétée du passage à l'hiver, deux dates locales ne s'égalent pas.
    exact = next((c.start for c in cycles if c.start.timestamp() == noted.timestamp()), None)
    if exact is not None:
        return exact
    near = [c for c in cycles if c.start - NOTE_MARGIN <= noted < c.end]
    return min(near, key=lambda c: abs(c.start - noted)).start if near else None


def with_notes(
    records: Sequence[CycleRecord], notes: Sequence[Note], zone: ZoneInfo
) -> list[CycleRecord]:
    """Ajoute à chaque cycle son jugement et les notes à montrer avec lui. Rien n'est deviné : sans
    cycle choisi, une note vaut pour tous ceux de ses jours, celui du départ faisant foi ; celle
    d'une période, aussi pour le premier cycle qui la suit, s'il part le lendemain."""
    ordered = sorted(records, key=lambda r: r.start.timestamp())
    newest = sorted(notes, key=lambda n: n.id, reverse=True)
    linked = [(n, start.timestamp()) for n in newest if (start := cycle_of(n, ordered)) is not None]
    loose = [n for n in newest if n.cycle_start is None]
    found = []
    previous: date | None = None
    for record in ordered:
        day = record.start.astimezone(zone).date()
        eve = day - timedelta(days=1)
        own = [n for n, start in linked if start == record.start.timestamp()]
        judged = next((n for n in own if n.kind in JUDGEMENTS), None)
        shown = [n for n in own if n.kind not in JUDGEMENTS]
        shown += [n for n in loose if n.day <= day <= (n.until or n.day)]
        if previous != day:
            shown += [n for n in loose if n.until == eve]
        previous = day
        found.append(
            record.model_copy(
                update={
                    "verdict": judged.kind if judged else None,
                    "judgement": judged.id if judged else None,
                    "notes": [n.id for n in shown],
                }
            )
        )
    return found[::-1]


def hourly_records(
    cycles: Sequence[Cycle], notes: Sequence[Note], zone: ZoneInfo
) -> list[CycleRecord]:
    """Cycles reconstruits sur les heures, du plus récent au plus ancien : ni courbe ni jugement,
    leur durée n'est connue qu'à l'heure près."""
    ordered = sorted(cycles, key=lambda c: c.start)
    verdicts = {
        start: n.kind
        for n in sorted(notes, key=lambda n: n.id)
        if n.kind in JUDGEMENTS and (start := cycle_of(n, ordered)) is not None
    }
    return [
        CycleRecord(
            start=c.start.astimezone(zone),
            end=c.end.astimezone(zone),
            minutes=round(c.minutes),
            energy_kwh=_round(c.energy_kwh),
            mean_w=round(_mean_w(c)),
            verdict=verdicts.get(c.start),
            hourly=True,
        )
        for c in reversed(ordered)
    ]


def cycle_records(
    cycles: Sequence[Cycle],
    notes: Sequence[Note],
    zone: ZoneInfo,
    log: cycle_history.CycleLog | None = None,
) -> list[CycleRecord]:
    """Cycles du plus récent au plus ancien, chacun comparé à ceux qui le précèdent. ``log`` :
    ceux que montre l'historique, les mêmes que comptent les bilans. Un cycle qui passe minuit
    est comparé aux autres, mais aucun ne l'est à lui : l'habitude n'en vient pas."""
    ordered = sorted(cycles, key=lambda c: c.start)
    # Du plus ancien au plus récent : le dernier jugement compte.
    verdicts = {
        start: n.kind
        for n in sorted(notes, key=lambda n: n.id)
        if n.kind in JUDGEMENTS and (start := cycle_of(n, ordered)) is not None
    }
    kept = set(log.cycles if log is not None else significant(ordered))
    records = [
        CycleRecord(
            start=c.start.astimezone(zone),
            end=c.end.astimezone(zone),
            minutes=round(c.minutes),
            energy_kwh=_round(c.energy_kwh),
            mean_w=round(_mean_w(c)),
            unusual=unusual(c, [b for b in _before(ordered, index) if not b.night]),
            verdict=verdicts.get(c.start),
            watts=cycle_watts(c),
            split=c.split,
            uncertain=c.uncertain,
        )
        for index, c in enumerate(ordered)
        if c in kept
    ]
    return records[::-1][:MAX_CYCLES]


def with_rest(house: House, device: HomeDevice, records: list[CycleRecord]) -> list[CycleRecord]:
    """Ajoute la puissance du quart d'heure entier qui précède chaque cycle et de celui qui le
    suit. Rien d'autre ne change : ni bornes, ni énergie, ni points du cycle."""
    entity = next((s.entity_id for s in device.sensors if s.role is Role.POWER_CONSUMED), None)
    if entity is None or not records:
        return records

    def quarter(moment: datetime) -> datetime:
        moment = moment.astimezone(UTC)
        return moment.replace(minute=moment.minute // 15 * 15, second=0, microsecond=0)

    def rest(record: CycleRecord, moment: datetime) -> int | None:
        # Deux quarts d'heure par cycle : sans parcourir tous ceux du mois.
        found = house.reader.read(entity, QUARTER, moment, moment + QUARTER_LENGTH)
        mean = next((a.mean for a in found if a.start == moment), None)
        # Un autre cycle juste à côté n'est pas du repos.
        return round(mean) if mean is not None and 0 <= mean < record.mean_w / 2 else None

    return [
        record.model_copy(
            update={
                "before_w": rest(record, quarter(record.start) - QUARTER_LENGTH),
                "after_w": rest(record, quarter(record.end) + QUARTER_LENGTH),
            }
        )
        for record in records
    ]


def _gap(code: str, cycle: Cycle, before: Sequence[Cycle]) -> float | None:
    """Écart relatif de sa durée ou de sa puissance moyenne à celle des cycles d'avant."""
    usual = usual_of(before)
    if usual is None:
        return None
    value, normal = (
        (cycle.minutes, usual.minutes) if code == "duration" else (_mean_w(cycle), usual.mean_w)
    )
    return abs(value / normal - 1) if normal else None


def _judged_normal(
    code: str, ordered: Sequence[Cycle], notes: Sequence[Note], every: Sequence[Cycle]
) -> float:
    """Plus grand écart du même sens déjà jugé normal, depuis le dernier jugé en défaut ; zéro
    sans jugement."""
    most = 0.0
    for note in sorted(notes, key=lambda n: n.id, reverse=True):
        if note.code != code or note.kind not in ("normal", "fault"):
            continue
        if note.kind == "fault":
            break
        start = cycle_of(note, every)
        index = next((i for i, c in enumerate(ordered) if c.start == start), None)
        if index is not None:
            most = max(most, _gap(code, ordered[index], _before(ordered, index)) or 0.0)
    return most


def _explained(code: str, notes: Sequence[Note]) -> Note | None:
    """Dernière explication donnée au même écart, depuis le dernier jugé en défaut."""
    for note in sorted(notes, key=lambda n: n.id, reverse=True):
        if note.code == code and note.kind == "fault":
            return None
        if note.code == code and note.kind == "normal" and note.text:
            return note
    return None


def alerts_in(
    cycles: Sequence[Cycle],
    notes: Sequence[Note],
    zone: ZoneInfo,
    since: datetime,
    long: bool = False,
    every: Sequence[Cycle] = (),
) -> Iterator[Alert]:
    """Cycles de puissance inhabituelle pas encore jugés, partis depuis ``since``, du plus récent
    au plus ancien. Une durée inhabituelle seule n'en est pas : elle suit l'usage et ne se dit que
    parmi les cycles de la fiche (décision du 19/12/2026), sauf avec ``long``, pour l'option de la
    notification (31/12/2026). ``every`` : tous les cycles de l'appareil, où retrouver celui d'un
    jugement ; donné à un cycle connu à l'heure près, il ne vaut pas pour son voisin mesuré."""
    ordered = sorted(cycles, key=lambda c: c.start)
    every = [*ordered, *every]
    for index in range(len(ordered) - 1, -1, -1):
        cycle = ordered[index]
        if cycle.start < since:
            return
        before = _before(ordered, index)
        found = unusual(cycle, before)
        if found is None or (found == "duration" and not long):
            continue
        if any(n.kind in JUDGEMENTS and cycle_of(n, every) == cycle.start for n in notes):
            continue
        usual, gap = usual_of(before), _gap(found, cycle, before)
        if usual is None or gap is None:
            continue
        yield Alert(
            cycle=cycle_records([cycle], notes, zone)[0].model_copy(update={"unusual": found}),
            usual=usual,
            seen=_explained(found, notes),
            known=gap <= STRONGER * _judged_normal(found, ordered, notes, every),
        )


def alert_of(
    cycles: Sequence[Cycle],
    notes: Sequence[Note],
    zone: ZoneInfo,
    now: datetime,
    every: Sequence[Cycle] = (),
) -> Alert | None:
    """Le dernier cycle à vérifier ; à défaut, le dernier semblable à un cas jugé normal."""
    known = None
    for alert in alerts_in(cycles, notes, zone, now - timedelta(days=ALERT_DAYS), every=every):
        if not alert.known:
            return alert
        known = known or alert
    return known


def alerts_to_send(state: Any, house: House, since: datetime) -> list[tuple[HomeDevice, Alert]]:
    """Cycles à vérifier finis depuis ``since``, pour la notification, du plus ancien au plus
    récent ; les cycles trop longs aussi, que la notification n'annonce que si on l'a demandé."""
    found = []
    for device in house.home.devices:
        log = _log_of(state, house, device.key)
        if log is None:
            continue
        notes = notes_of(state.database, device.key)
        # Parti avant ``since``, il a pu finir après : la fin seule décide.
        day_before = since - timedelta(days=1)
        for alert in alerts_in(log.measured, notes, house.zone, day_before, True, log.cycles):
            if not alert.known and alert.cycle.end >= since:
                found.append((device, alert))
    return sorted(found, key=lambda item: item[1].cycle.end)


def own_hours(
    house: House, device: HomeDevice, start: datetime, end: datetime
) -> tuple[dict[datetime, float], dict[datetime, float]]:
    """(consommée, produite, chargée ou achetée ; rendue ou envoyée) chaque heure, d'après les
    seuls capteurs de cet équipement."""
    role = {
        DeviceKind.SOLAR: Role.ENERGY_PRODUCED,
        DeviceKind.BATTERY: Role.ENERGY_CHARGED,
        DeviceKind.GRID: Role.ENERGY_IMPORTED,
    }.get(device.kind, Role.ENERGY_CONSUMED)
    if role is Role.ENERGY_CONSUMED:
        return house.consumption_of(device, start, end), {}

    def hours_of(wanted: Role) -> dict[datetime, float]:
        entities = [s.entity_id for s in home_model.counted_sensors(device) if s.role is wanted]
        return read_hours(house.reader, entities, start, end, house.limit_kwh)

    other = {DeviceKind.BATTERY: Role.ENERGY_DISCHARGED, DeviceKind.GRID: Role.ENERGY_EXPORTED}
    return hours_of(role), hours_of(other[device.kind]) if device.kind in other else {}


def device_today(house: House, device: HomeDevice, today: date) -> list[DeviceHour]:
    """Les heures closes d'aujourd'hui, sans rien prendre au total de la maison."""
    start, end = day_bounds(today, today, house.zone)
    hours, returned = own_hours(house, device, start, end)
    levels: dict[datetime, float] = {}
    if device.kind is DeviceKind.BATTERY:
        entity = next((s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None)
        for a in house.reader.read(entity, HOUR, start, end) if entity else []:
            value = a.last if a.last is not None else a.mean
            if value is not None:
                levels[a.start.astimezone(UTC)] = round(value, 1)
    return [
        DeviceHour(
            hour=moment.astimezone(house.zone).hour,
            energy_kwh=_round(hours[moment]) if moment in hours else None,
            returned_kwh=_round(returned[moment]) if moment in returned else None,
            soc_percent=levels.get(moment),
        )
        for moment in sorted({*hours, *returned, *levels})
    ]


def _day_sums(
    house: House, device: HomeDevice, flows: Sequence[Flow], start: datetime, end: datetime
) -> tuple[dict[date, DaySum], dict[date, DaySum]]:
    """(par jour, par mois) l'énergie de l'équipement : consommée, produite ou stockée."""
    consumer = device.kind not in (DeviceKind.SOLAR, DeviceKind.BATTERY, DeviceKind.GRID)
    hours, returned = own_hours(house, device, start, end)
    of_house = shares_of(flows, house)
    found: list[dict[date, DaySum]] = []
    for monthly in (False, True):
        groups: dict[date, dict[datetime, float]] = defaultdict(dict)
        shares: dict[date, tuple[float, float, float]] = {}
        backs: dict[date, float] = defaultdict(float)
        for source, target in ((hours, groups), (returned, None)):
            for moment, kwh in source.items():
                day = moment.astimezone(house.zone).date()
                day = day.replace(day=1) if monthly else day
                if target is None:
                    backs[day] += kwh
                else:
                    target[day][moment] = kwh
        if consumer:
            shares = {day: device_coverage(own, of_house) for day, own in groups.items()}
        found.append(
            {
                day: DaySum(
                    start=day,
                    energy_kwh=_round(sum(groups[day].values())) if day in groups else None,
                    returned_kwh=_round(backs[day]) if day in backs else None,
                    cost_eur=device_cost(groups[day], of_house)[0]
                    if consumer and day in groups
                    else None,
                    hours=len(groups[day]) if day in groups else 0,
                    priced_kwh=shares[day][1] if day in shares else None,
                    priced_cost_eur=shares[day][2] if day in shares and shares[day][1] else None,
                )
                for day in sorted({*groups, *backs})
            }
        )
    return found[0], found[1]


def power_today(state: Any, house: House, device: HomeDevice, now: datetime) -> list[PowerPoint]:
    """Puissance d'aujourd'hui d'une marche continue, jusqu'au dernier relevé de la maison ; vide
    pour les autres équipements, dont les cycles ont leur propre courbe."""
    alone = HomeModel(devices=[device])
    runtimes = actual.runtime_settings(alone, house.saved)
    until = live.heard_until(state, now)
    if not runtimes or until is None:
        return []
    ((runtime, settings),) = runtimes
    midnight = datetime.combine(now.astimezone(house.zone).date(), time(), house.zone)
    if until <= midnight:
        return []
    iri = (runtime.power or runtime.counter)[0][1]
    read = state.raw.readings_of([iri], midnight - timedelta(days=1), until)[iri]
    found = actual.runtimes_measured(
        alone, house.saved, lambda _: read, midnight, until, house.zone
    )
    speeds = settings.runtime.speeds if settings is not None and settings.runtime else []
    return power_points(
        read if runtime.power else actual.counter_power(read),
        found.get(runtime.name, []),
        [speed.name for speed in sorted(speeds, key=lambda speed: speed.kw)],
        midnight,
        until,
    )


def _log_of(state: Any, house: House, key: str) -> cycle_history.CycleLog | None:
    """Historique des cycles ; ``None`` : équipement sans cycle."""
    log = cycle_logs(state, house, key).get(key)
    return None if log is None or _behavior(house, key) is Behavior.RUNTIME else log


def _behavior(house: House, key: str) -> Behavior | None:
    settings = configuration.effective(house.home, house.saved).devices
    return next((s.behavior for s in settings if s.key == key), None)


def device_history(state: Any, house: House, device: HomeDevice, now: datetime) -> DeviceHistory:
    today = now.astimezone(house.zone).date()
    first = today.replace(day=1)
    for _ in range(HISTORY_MONTHS - 1):
        first = previous_month(first)
    since = first_month(state)
    if since is not None:
        first = max(first, since)
    start, end = day_bounds(first, today, house.zone)
    until = state.aggregator.status().complete_until.get(HOUR)
    flows = (
        _cached(state, ("flows", start, end, until), lambda: house.flows(start, end))
        if any(s.role is Role.ENERGY_CONSUMED for s in device.sensors)
        else []
    )
    days, months = _day_sums(house, device, flows, start, end)
    log = _log_of(state, house, device.key)
    # Mesurés au quart d'heure ou mieux : les seuls dont viennent l'habitude et les alertes.
    cycles = [c for c in log.measured if c.start >= start] if log is not None else []
    rebuilt = [c for c in log.cycles if c.hourly and c.start >= start] if log is not None else []
    nights = [c for c in log.cycles if c.night and c.start >= start] if log is not None else []
    notes = notes_of(state.database, device.key)
    if log is not None:
        for monthly, sums in ((False, days), (True, months)):
            for day, found in sums.items():
                tally = log.tally(day, month_end(day) if monthly else day, today, house.zone)
                if tally.known:
                    found.cycles = tally.count
                    found.cycles_at_least = tally.at_least
                    found.cycles_since = tally.since if tally.knowledge == "partial" else None
    recent = today - timedelta(days=30)
    behavior = _behavior(house, device.key)
    # Tout ce qui est mesuré, comme la liste des appareils : les deux disent la même chose.
    alert = alert_of(log.measured, notes, house.zone, now, log.cycles) if log is not None else None
    shown = with_notes(
        [
            *with_rest(house, device, cycle_records([*cycles, *nights], notes, house.zone, log)),
            *hourly_records(rebuilt, notes, house.zone),
        ],
        notes,
        house.zone,
    )
    if alert is not None:
        said = next((c.notes for c in shown if c.start == alert.cycle.start), [])
        alert.cycle = with_rest(house, device, [alert.cycle])[0]
        alert.cycle.notes = said
    return DeviceHistory(
        key=device.key,
        name=device.name,
        kind=device.kind,
        behavior=behavior.value if behavior is not None else None,
        cycles=shown[:MAX_CYCLES],
        latest=latest_of(house, device, log, now),
        usual=usual_of([c for c in cycles if c.start >= now - timedelta(days=USUAL_DAYS)]),
        alert=alert,
        today=device_today(house, device, today),
        power=power_today(state, house, device, now),
        days=[d for day, d in days.items() if day >= recent],
        months=list(months.values()),
        notes=notes,
    )


def unchanged_since(
    house: House, device: HomeDevice, today: date, since: date | None
) -> date | None:
    """Dernier jour où ce compteur a avancé, s'il est peut-être figé ; ``None`` : rien à dire.

    Une supposition : l'appareil peut aussi être débranché. ``since`` : premier mois gardé."""

    def used(first: date, last: date) -> dict[datetime, float]:
        return house.consumption_of(device, *day_bounds(first, last, house.zone))

    if house.lost(device):
        return None  # sans valeur dans HA : une mesure absente, pas un compteur inchangé
    recent = used(today - timedelta(days=UNCHANGED_DAYS), today)
    if not recent or any(kwh > ZERO_KWH for kwh in recent.values()):
        return None
    first = today.replace(day=1)
    for _ in range(HISTORY_MONTHS):
        if since is not None and first < since:
            return None
        active = [m for m, kwh in used(first, month_end(first)).items() if kwh > ZERO_KWH]
        if active:
            last = max(active).astimezone(house.zone).date()
            before = used(last - timedelta(days=STEADY_DAYS - 1), last)
            days = {m.astimezone(house.zone).date() for m, k in before.items() if k > ZERO_KWH}
            return last if len(days) >= STEADY_LEAST else None
        first = previous_month(first)
    return None


def unchanged_devices(
    state: Any, house: House, today: date, energies: Iterable[DeviceEnergy]
) -> dict[str, date]:
    """Compteurs peut-être figés parmi des équipements qui n'ont rien compté. Un équipement à
    cycles ou à durée peut ne pas servir pendant des semaines : jamais signalé."""
    cyclic = set(configuration.keys_with(house.home, house.saved, configuration.SCHEDULED))
    still = {d.key for d in energies if d.energy_kwh == 0} - cyclic
    since = first_month(state) if still else None
    found = {
        device.key: unchanged_since(house, device, today, since)
        for device in house.home.devices
        if device.key in still
    }
    return {key: day for key, day in found.items() if day is not None}


def device_summaries(state: Any, house: House, days: int, now: datetime) -> list[DeviceSummary]:
    today = now.astimezone(house.zone).date()
    first = today - timedelta(days=days - 1)
    start, end = day_bounds(first, today, house.zone)
    flows = house.flows(start, end)
    energies = {
        d.key: d
        for d in device_energies(
            house, flows, device_hours(house, start, end), _counts(state, house, first, today)
        )
    }
    # Un compteur figé depuis moins de ``days`` jours a encore compté sur la période.
    since = day_bounds(today - timedelta(days=UNCHANGED_DAYS), today, house.zone)[0]
    recent = device_hours(house, since, end)
    still = unchanged_devices(
        state,
        house,
        today,
        [
            DeviceEnergy(key=d.key, name=d.name, kind=d.kind, energy_kwh=0)
            for d in house.home.devices
            if (hours := recent.get(d.key)) and max(hours.values()) <= ZERO_KWH
        ],
    )
    found = []
    for device in house.home.devices:
        log = _log_of(state, house, device.key)
        usual = now - timedelta(days=USUAL_DAYS)
        cycles = [c for c in log.measured if c.start >= usual] if log is not None else []
        energy = energies.get(device.key) or DeviceEnergy(
            key=device.key, name=device.name, kind=device.kind
        )
        behavior = _behavior(house, device.key)
        kept = significant(cycles)
        found.append(
            DeviceSummary(
                **energy.model_dump(),
                behavior=behavior.value if behavior is not None else None,
                unchanged_since=still.get(device.key),
                last_start=max((c.start for c in kept), default=None),
                alert=alert_of(
                    log.measured,
                    notes_of(state.database, device.key),
                    house.zone,
                    now,
                    log.cycles,
                )
                if log is not None
                else None,
            )
        )
    return found


def current_power(
    house: House, device: HomeDevice, until: datetime | None, now: datetime
) -> float | None:
    """Puissance moyenne de cette installation solaire au quart d'heure clos ``until``. Tirée du
    même compteur que la production de la maison (``views/now.py``) : les installations
    s'additionnent. Sans compteur lu, celle de son capteur de puissance."""
    if device.kind is not DeviceKind.SOLAR or until is None or now - until > STALE_AFTER:
        return None
    since = until - QUARTER_LENGTH
    energies = [
        a.energy_kwh
        for s in home_model.counted_sensors(device)
        if s.role is Role.ENERGY_PRODUCED
        for a in house.reader.read(s.entity_id, QUARTER, since, until)
        if a.energy_kwh is not None
    ]
    if energies:
        return round(sum(energies) * 1000 * (timedelta(hours=1) / QUARTER_LENGTH), 1)
    for sensor in device.sensors:
        if sensor.role is Role.POWER_PRODUCED:
            for a in house.reader.read(sensor.entity_id, QUARTER, since, until):
                if a.mean is not None:
                    return round(a.mean, 1)
    return None


async def warm_up(state: Any) -> None:
    """Lit une fois, sans hâte, les mois terminés de chaque compteur (cette année et la
    précédente) : la première année ou la première fiche ouverte n'attend pas."""
    await asyncio.sleep(WARM_UP_DELAY_S)
    try:
        house = await house_of(state)
        today = datetime.now(UTC).astimezone(house.zone).date()
        first = await anyio.to_thread.run_sync(first_month, state)
        if first is None:
            return
        first = max(first, date(today.year - 1, 1, 1))
        start, end = day_bounds(first, today.replace(day=1) - timedelta(days=1), house.zone)
        for device in house.home.devices:
            for sensor in home_model.counted_sensors(device):
                if sensor.role in ENERGY_ROLES:
                    await anyio.to_thread.run_sync(
                        house.reader.hour_energy, sensor.entity_id, start, end
                    )
                    await asyncio.sleep(0.2)
        await anyio.to_thread.run_sync(cycle_logs, state, house)  # journées à reconstruire
    except Exception:
        logger.exception("Lecture anticipée des bilans impossible")


@router.get("/api/history/devices")
async def devices_route(
    request: Request, days: int = Query(default=30, ge=1, le=366)
) -> list[DeviceSummary]:
    """Équipements de la maison sur les derniers jours : énergie, coût, cycles, écart à juger."""
    state = request.app.state
    house = await house_of(state)
    until = state.aggregator.status().complete_until.get(HOUR)
    # Ce que l'alerte en lit : une note modifiée compte, pas seulement une de plus.
    changes = state.database.execute("SELECT * FROM device_notes ORDER BY id").fetchall()
    key = ("devices", days, until, house.saved.model_dump_json(), tuple(changes))
    names = tuple((d.key, d.name) for d in house.home.devices)

    def build() -> list[DeviceSummary]:
        found: list[DeviceSummary] = _cached(
            state, (*key, names), lambda: device_summaries(state, house, days, datetime.now(UTC))
        )
        now = datetime.now(UTC)
        quarter = state.aggregator.status().complete_until.get(QUARTER)
        powers = {d.key: current_power(house, d, quarter, now) for d in house.home.devices}
        return [
            d.model_copy(
                update={
                    "power_w": power,
                    "power_from": quarter - QUARTER_LENGTH if quarter else None,
                    "power_until": quarter,
                }
            )
            if (power := powers.get(d.key)) is not None
            else d
            for d in found
        ]

    return await anyio.to_thread.run_sync(build)


def _device(house: House, key: str) -> HomeDevice:
    found = next((d for d in house.home.devices if d.key == key), None)
    if found is None:
        raise HTTPException(status_code=404, detail="unknown_device")
    return found


@router.get("/api/history/devices/{key}")
async def device_route(request: Request, key: str) -> DeviceHistory:
    """Un équipement : ses cycles comparés aux précédents, ses jours, ses mois, son carnet."""
    state = request.app.state
    house = await house_of(state)
    device = _device(house, key)
    return await anyio.to_thread.run_sync(device_history, state, house, device, datetime.now(UTC))


@router.get("/api/history/devices/{key}/latest")
async def latest_route(request: Request, key: str) -> LatestAnswer:
    state = request.app.state
    house = await house_of(state)
    device = _device(house, key)

    def build() -> LatestAnswer:
        log = _log_of(state, house, key)
        last = max((c.start for c in log.cycles), default=None) if log is not None else None
        return LatestAnswer(
            latest=latest_of(house, device, log, datetime.now(UTC)),
            last_start=last.astimezone(house.zone) if last is not None else None,
            power=power_today(state, house, device, datetime.now(UTC)),
        )

    return await anyio.to_thread.run_sync(build)


def _save_note(state: Any, key: str, body: NoteRequest, note_id: int | None = None) -> Note:
    """Écrit une note, nouvelle ou modifiée. Un jugement remplace celui du même cycle ; une simple
    note ou un entretien n'efface rien."""
    judged = body.kind in JUDGEMENTS and body.cycle_start is not None
    if body.kind in ("note", "maintenance") and not body.text.strip():
        raise HTTPException(status_code=422, detail="empty_note")
    if body.kind in ("normal", "unknown") and not judged:
        raise HTTPException(status_code=422, detail="cycle_needed")
    now = datetime.now(UTC)
    zone = state.raw.zone
    today = now.astimezone(zone).date()
    start = body.cycle_start.astimezone(UTC).isoformat() if body.cycle_start else None
    # Rattachée à un cycle, elle est du jour de son départ.
    day = body.cycle_start.astimezone(zone).date() if body.cycle_start else body.day or today
    until = body.until if body.until != day else None
    if until is not None and (until < day or body.cycle_start is not None):
        raise HTTPException(status_code=422, detail="wrong_period")
    if max(day, until or day) > today:
        raise HTTPException(status_code=422, detail="future_note")
    values = (day.isoformat(), until.isoformat() if until else None, body.kind, body.code, start)
    database: sqlite3.Connection = state.database
    with database:
        if note_id is None:
            note_id = database.execute(
                "INSERT INTO device_notes "
                "(day, until, kind, code, cycle_start, text, device_key, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (*values, body.text.strip(), key, now.isoformat()),
            ).lastrowid
        elif (
            database.execute(
                "UPDATE device_notes SET day = ?, until = ?, kind = ?, code = ?, cycle_start = ?, "
                "text = ? WHERE device_key = ? AND id = ?",
                (*values, body.text.strip(), key, note_id),
            ).rowcount
            == 0
        ):
            raise HTTPException(status_code=404, detail="unknown_note")
        if judged:
            database.execute(
                "DELETE FROM device_notes WHERE device_key = ? AND cycle_start = ? AND id != ? "
                f"AND kind IN ({', '.join('?' * len(JUDGEMENTS))})",
                (key, start, note_id, *JUDGEMENTS),
            )
    return next(n for n in notes_of(database, key) if n.id == note_id)


@router.post("/api/history/devices/{key}/notes", status_code=201)
def add_note(request: Request, key: str, body: NoteRequest) -> Note:
    """Ajoute une ligne au carnet : un mot, un entretien, ou le jugement d'un cycle inhabituel."""
    state = request.app.state
    if key not in {d.key for d in home_model.load(state.graph).devices}:
        raise HTTPException(status_code=404, detail="unknown_device")
    return _save_note(state, key, body)


@router.put("/api/history/devices/{key}/notes/{note_id}")
def change_note(request: Request, key: str, note_id: int, body: NoteRequest) -> Note:
    """Corrige une note. D'un jugement, seul le texte change : son cycle et son sens restent ceux
    de la réponse donnée."""
    state = request.app.state
    old = next((n for n in notes_of(state.database, key) if n.id == note_id), None)
    if old is None:
        raise HTTPException(status_code=404, detail="unknown_note")
    if old.kind in JUDGEMENTS and old.cycle_start is not None:
        with state.database as database:
            database.execute(
                "UPDATE device_notes SET text = ? WHERE id = ?", (body.text.strip(), note_id)
            )
        return old.model_copy(update={"text": body.text.strip()})
    return _save_note(state, key, body, note_id)


@router.delete("/api/history/devices/{key}/notes/{note_id}", status_code=204)
def remove_note(request: Request, key: str, note_id: int) -> Response:
    with request.app.state.database as database:
        cursor = database.execute(
            "DELETE FROM device_notes WHERE device_key = ? AND id = ?", (key, note_id)
        )
    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="unknown_note")
    return Response(status_code=204)
