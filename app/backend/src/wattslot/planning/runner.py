"""Un calcul complet, comme ``/planifier`` de la v1 : le jour, puis demain et l'horizon.

1. **Bascule** : si le plan gardé porte sur la veille, ses données réelles sont complétées
   jusqu'à minuit, puis il est archivé (vue Hier).
2. **Le jour** : entrée assemblée (``assemble.py``), complétée par le plan précédent de la
   journée : blocs déjà décidés (gelés), filtration déjà planifiée, début de l'heure en cours
   mesuré (la batterie ne bouge que sur les minutes qui restent), charge complète atteinte
   aujourd'hui ; tâches en attente affectées à un jour (``assignment.py``, mémoire d'un calcul
   à l'autre) ; plan du moteur,
   fusionné avec le passé du plan précédent (``merge.py``) ; données réelles depuis minuit
   (``actual.py``), superposées au plan par le dashboard.
3. **Demain** : part du SoC prévu en fin de journée ; **horizon** : jours suivants enchaînés
   (``horizon.py``). Un échec de demain ou de l'horizon n'annule pas le plan du jour.

Les plans sont gardés en base au format de la v1 (``store.py``), lus par le dashboard, avec
ce qu'il affiche en plus du plan : meilleure production des 30 derniers jours, prévision
initiale de la journée (premier calcul du jour), SoC de départ prévu la veille avant 18 h,
dernière exécution.
"""

import asyncio
import logging
import sqlite3
import time
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from datetime import time as day_time
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from wattslot import configuration as config
from wattslot import day_carbon, day_weather, user_requests
from wattslot.aggregation import HOUR, QUARTER
from wattslot.configuration import Configuration
from wattslot.day_prices import record_prices
from wattslot.detection import DeviceKind, Role
from wattslot.home_assistant import HomeAssistantClient
from wattslot.home_model import HomeModel
from wattslot.objective_settings import Preset
from wattslot.planning import (
    announced,
    cancelled,
    capture,
    choices,
    declared,
    ended,
    forecast_accuracy,
    forecast_archive,
    forecast_quality,
    full_charge,
    heater_gap,
    open_meteo,
    overnight,
    past,
    run_log,
)
from wattslot.planning.actual import actual_day
from wattslot.planning.assemble import build_input, to_v1
from wattslot.planning.assignment import DayWeights, decide, launched_keys, launched_uids
from wattslot.planning.engine import (
    Goal,
    ImpossibleDataError,
    NoPlanError,
    Objective,
    Result,
    hourly_terms,
    load_kwh,
    plan_day,
)
from wattslot.planning.forecast_gaps import DEVICES_KEY
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice, FullChargeOption
from wattslot.planning.grid_slips import with_slips
from wattslot.planning.heater_scale import heater_scales
from wattslot.planning.horizon import HORIZON_DAYS, DayForecast, compute_horizon, end_soc_kwh
from wattslot.planning.inputs import (
    FrozenCycle,
    NextDay,
    PlanningInput,
    RecentHistory,
    TaskRequest,
    with_battery,
)
from wattslot.planning.journal import CycleJournal
from wattslot.planning.merge import (
    BATTERY,
    POOL,
    keep_announced,
    merge_plans,
    pool_modes,
    soc_at_hour_start,
)
from wattslot.planning.occurrences import numbered, today_tasks
from wattslot.planning.past import AggregateReader
from wattslot.planning.plan import Plan, Reason
from wattslot.planning.problem import characteristics, from_input, with_corrected_forecast
from wattslot.planning.recommendation import recommendation
from wattslot.planning.sources import Forecasts, PlanningSettings, has_production
from wattslot.planning.store import PlanStore, StoredPlan
from wattslot.planning.weather import WEATHER_KEY, read_weather
from wattslot.storage.raw import RawStores
from wattslot.views.cards import CONSUMPTION_TOTAL
from wattslot.views.day import stored_initial_forecast
from wattslot.views.display import grid_exchange, initial_soc_percent, planned_by_device

logger = logging.getLogger(__name__)

ASSIGNMENT_DAYS = 3  # aujourd'hui et les 2 jours suivants (délai maximal d'une tâche)
FULL_CHARGE_PERCENT = 99.5
MIN_FILTRATION_KWH = 0.05
DEPARTURE_BEFORE_HOUR = 18  # départ de demain retenu s'il est prévu avant 18 h (v1)


class ImpossibleData(BaseModel):
    """Consommation de base impossible d'un jour, et le saut de compteur qui l'explique."""

    day: date
    hour: int
    consumption_kwh: float
    limit_kwh: float
    device: str | None = None  # capteur à l'origine ; None : pas retrouvé
    entity_id: str | None = None
    source_start: datetime | None = None  # heure locale du saut
    source_kwh: float | None = None
    until: date | None = None  # dernier jour dont la prévision en dépend

    def warning(self) -> dict[str, Any]:
        """Avertissement de l'horizon, à la place de « horizon_interrompu »."""
        params: dict[str, Any] = {
            "jour": self.day.isoformat(),
            "heure": self.hour,
            "kwh": self.consumption_kwh,
            "limite": self.limit_kwh,
        }
        if self.source_start is None:
            return {"code": "donnees_impossibles_sans_origine", "params": params}
        return {
            "code": "donnees_impossibles",
            "params": params
            | {
                "capteur": self.device,
                "entite": self.entity_id,
                "jour_source": self.source_start.date().isoformat(),
                "heure_source": self.source_start.hour,
                "kwh_source": self.source_kwh,
                "jour_fin": self.until.isoformat() if self.until else None,
            },
        }


@dataclass
class Context:
    client: HomeAssistantClient
    model: HomeModel
    reader: AggregateReader
    raw: RawStores
    database: sqlite3.Connection
    settings: PlanningSettings
    # Configuration enregistrée de la maison ; ``None`` : comme en phase 2 (toutes les
    # tâches, filtration planifiée).
    configuration: Configuration | None = None
    # Dossier des données : capture des problèmes sans plan (lot 7.3) ; ``None`` : sans capture.
    data_dir: Path | None = None
    # Ce que l'utilisateur a annoncé pour un jour (``announced.py``) ; ``None`` : rien.
    change_of: announced.ChangeOf | None = None

    async def change(self, day: date) -> Mapping[int, float]:
        """Une annonce illisible ne doit pas empêcher le calcul : la consommation habituelle."""
        if self.change_of is None:
            return {}
        try:
            return await self.change_of(day)
        except Exception:
            logger.exception("Annonces du %s illisibles : consommation habituelle", day)
            return {}

    def capture_no_plan(self, error: NoPlanError) -> None:
        if self.data_dir is not None:
            capture.save(self.data_dir, error)

    def impossible(self, error: ImpossibleDataError, today: date) -> ImpossibleData:
        """Le saut de compteur à l'origine d'une consommation impossible, s'il est retrouvé."""
        found = past.spike(
            self.model, self.reader, error.day, error.hour, today, self.raw.zone, error.limit_kwh
        )
        about = ImpossibleData(
            day=error.day,
            hour=error.hour,
            consumption_kwh=round(error.consumption_kwh, 1),
            limit_kwh=round(error.limit_kwh, 1),
        )
        if found is None:
            return about
        return about.model_copy(
            update={
                "device": found.device,
                "entity_id": found.entity_id,
                "source_start": found.start,
                "source_kwh": round(found.energy_kwh, 1),
                "until": found.start.date() + timedelta(days=7 * past.SAME_WEEKDAY_OCCURRENCES),
            }
        )


class RunReport(BaseModel):
    day: date
    started_at: datetime
    manual: bool
    seconds_today: float
    seconds_tomorrow: float | None = None
    seconds_horizon: float | None = None
    horizon_days: int = 0
    errors: list[str] = []
    # Jours non calculés à cause d'une consommation impossible (lot 7.3), avec son origine.
    impossible: list[ImpossibleData] = []
    # Le plan du jour distingue les phases (batteries par phase, ou compteur qui compte chaque
    # phase à part) ; ``None`` : compte rendu d'avant ce champ.
    by_phase: bool | None = None
    # Où passe le temps du calcul (``None`` : compte rendu d'avant ces champs) : lectures de
    # l'historique, faites et reprises (``past.RunReader``), et moteur (solveur, simulation,
    # explications) de tous les jours calculés.
    seconds_reading: float | None = None
    reads: int | None = None
    reads_reused: int | None = None
    seconds_engine: float | None = None
    # Relevés bruts : journées lues (une fois chacune, ``RawStores.kept``) et temps de lecture.
    raw_days_read: int | None = None
    seconds_raw: float | None = None


def frozen_cycles(old: Plan | None, first_hour: int) -> tuple[FrozenCycle, ...]:
    """Blocs des équipements déjà commencés dans le plan précédent de la journée."""
    if old is None:
        return ()
    return tuple(
        FrozenCycle(
            name=slot.device,
            start_hour=slot.start_hour,
            end_hour=slot.end_hour if slot.end_hour is not None else slot.start_hour + 1,
            energy_kwh=slot.energy_kwh or 0.0,
            start_min=slot.start_min,
            end_min=slot.end_min,
            cycle_min=slot.cycle_min,
            shape=tuple(slot.shape) if slot.shape is not None else None,
            priority=slot.priority if slot.priority is not None else 3,
            rank=slot.rank or 1,
            uid=slot.request,
        )
        for slot in old.slots
        if slot.start_hour is not None and slot.start_hour < first_hour
    )


def announced_starts(old: Mapping[str, Any] | None) -> dict[str, int]:
    """Départ de chaque cycle (``Slot.ident``) dans le plan précédent de la même journée :
    l'heure que l'utilisateur a pu lire, gardée par le calcul sauf gain net."""
    if not old:
        return {}
    return {
        slot.ident: slot.start_min
        for slot in Plan.from_v1(dict(old)).slots
        if slot.start_min is not None
    }


def planned_reasons(old: Plan | None) -> dict[str, tuple[Reason, ...]]:
    """Raisons du placement de chaque cycle (``Slot.ident``) dans le plan précédent, sans
    « lancé » : d'un recalcul à l'autre, un cycle lancé garde celles de son placement. Sans
    « heure gardée » non plus : elle parle d'un choix entre deux départs, qui n'a plus lieu
    d'être une fois l'appareil lancé."""
    found: dict[str, tuple[Reason, ...]] = {}
    for slot in old.slots if old else []:
        if slot.explanation is None:
            continue
        reasons = tuple(
            r for r in slot.explanation.reasons if r.code not in ("launched", "announced_kept")
        )
        if reasons:
            found[slot.ident] = reasons
    return found


def past_runtimes(old: Plan | None, first_hour: int) -> dict[str, dict[int, str]]:
    """Modes des durées à placer déjà planifiés plus tôt dans la journée, par équipement."""
    found: dict[str, dict[int, str]] = {}
    for runtime in old.runtimes if old else []:
        modes = pool_modes([s.to_v1() for s in runtime.segments])
        found[runtime.device] = {h: m for h, m in modes.items() if h < first_hour}
    return found


def past_pool(old: Plan | None, first_hour: int) -> dict[int, str]:
    """Filtration déjà planifiée plus tôt dans la journée (la piscine de la v1)."""
    return past_runtimes(old, first_hour).get(POOL, {})


def _soc_today(
    model: HomeModel, reader: AggregateReader, now: datetime, ctx: Context
) -> tuple[dict[int, float], float | None, float]:
    """(SoC en fin de chaque heure close aujourd'hui, SoC à minuit, maximum du jour)."""
    zone = ctx.raw.zone
    midnight = datetime.combine(now.astimezone(zone).date(), day_time(), zone)
    # Plusieurs batteries : un seul état de charge, pondéré par la capacité de chacune, comme
    # celui d'où part le calcul (``assemble.battery_state``).
    levels: dict[int, list[tuple[float, float, float]]] = defaultdict(list)  # heure → mesures
    for device in model.devices:
        if device.kind is not DeviceKind.BATTERY:
            continue
        entity_id = next(
            (s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None
        )
        if entity_id is None:
            continue
        for aggregate in reader.read(entity_id, HOUR, midnight - timedelta(hours=1), now):
            if aggregate.last is None:
                continue
            local = aggregate.start.astimezone(zone)
            levels[-1 if local < midnight else local.hour].append(
                (device.capacity_kwh or 0.0, aggregate.last, aggregate.max or aggregate.last)
            )

    def mean(found: list[tuple[float, float, float]], index: int) -> float:
        total = sum(capacity for capacity, _, _ in found)
        if total <= 0:
            return sum(values[index] for values in found) / len(found)
        return sum(values[0] * values[index] for values in found) / total

    whole = max((len(found) for found in levels.values()), default=0)
    by_hour = {
        hour: mean(found, 1) for hour, found in levels.items() if hour >= 0 and len(found) == whole
    }
    at_midnight = mean(levels[-1], 1) if len(levels.get(-1, [])) == whole and whole else None
    maximum = max(
        (mean(found, 2) for hour, found in levels.items() if hour >= 0 and len(found) == whole),
        default=0.0,
    )
    return by_hour, at_midnight, maximum


def with_past(
    data: PlanningInput, old: Mapping[str, Any] | None, now: datetime, ctx: Context
) -> PlanningInput:
    """Complète l'entrée du jour avec le plan précédent de la journée et les mesures du jour."""
    previous = Plan.from_v1(dict(old)) if old else None
    earlier = past_runtimes(previous, data.first_hour)
    by_hour, at_midnight, maximum = _soc_today(ctx.model, ctx.reader, now, ctx)
    current = data.battery.soc_percent
    readings: dict[str, Any] = {
        "soc_pct_fin_heure": {**by_hour, data.first_hour: current},
        "heure_maj_iso": now.astimezone(ctx.raw.zone).isoformat(),
    }
    if at_midnight is not None:
        readings["soc_pct_minuit"] = at_midnight
    # Heure en cours : son début est mesuré (SoC de fin de l'heure précédente → maintenant), la
    # simulation ne décide que des minutes qui restent, depuis le SoC mesuré maintenant.
    battery = data.battery
    hour_start = soc_at_hour_start(readings, data.first_hour)
    if hour_start is not None and battery.capacity_kwh > 0:
        local = now.astimezone(ctx.raw.zone)
        battery = replace(
            battery,
            hour_elapsed=(local.minute + local.second / 60) / 60,
            hour_change_kwh=(current - hour_start) * battery.capacity_kwh / 100,
        )
    history = data.history
    if max(maximum, current) >= FULL_CHARGE_PERCENT:
        history = replace(
            history or RecentHistory(days=past.RECENT_DAYS), last_full_charge=data.day
        )
    return replace(
        with_battery(data, battery),
        # Un départ choisi pour aujourd'hui n'est pas gelé par un créneau passé du plan
        # précédent : la tâche est replacée à ce départ (tant qu'il est encore à venir).
        frozen=tuple(
            cycle
            for cycle in frozen_cycles(previous, data.first_hour)
            if cycle.ident not in data.chosen_starts
            or data.chosen_starts[cycle.ident] < data.first_hour * 60
        ),
        planned_reasons=planned_reasons(previous),
        # Rang de chaque tâche dans le plan précédent : elle le garde d'un calcul à l'autre.
        ranks={
            slot.request: slot.rank or 1
            for slot in (previous.slots if previous else [])
            if slot.request
        },
        runtimes=tuple(
            replace(runtime, past=earlier.get(runtime.name, {})) for runtime in data.runtimes
        ),
        history=history,
    )


async def day_forecast(forecasts: Forecasts, ctx: Context, day: date, today: date) -> DayForecast:
    production, warnings = await forecasts.hourly(day)
    detail = past.baseline_detail(ctx.model, ctx.reader, day, today, ctx.raw.zone)
    baseline = announced.apply(detail.kwh, await ctx.change(day))
    return DayForecast(
        net_kwh={h: production.get(h, 0.0) - baseline.get(h, 0.0) for h in range(24)},
        production_kwh={h: production.get(h, 0.0) for h in range(24)},
        warnings=tuple(warnings),
        baseline_quality=detail.quality,
    )


def pinned_days(
    database: sqlite3.Connection, today: date, tasks: Iterable[TaskRequest]
) -> dict[str, date]:
    """Jour du premier départ choisi de chaque cycle de ``tasks``, d'aujourd'hui à J+6."""
    found: dict[str, date] = {}
    days = (today + timedelta(days=k) for k in range(HORIZON_DAYS + 1))
    for day, chosen in sorted(choices.load_days(database, days).items()):
        for name in chosen:
            found.setdefault(name, day)
    return choices.by_cycle(found, tasks)


def programmed_by_hand(database: sqlite3.Connection) -> bool:
    """L'option programmée a-t-elle été réglée à la main (« C'est réglé », sans script) ?"""
    from wattslot import battery_control

    found = battery_control.load(database)
    return found is not None and found.state in battery_control.OPEN and found.script is None


PROGRAMMED_KEY = "charge_complete_programmee"  # lu par ``views.display.programmed_grid``


def _managed(ctx: Context) -> list[str]:
    """Appareils que le calcul place : les autres sont dans la consommation habituelle."""
    if ctx.configuration is None:
        return []
    keys = config.keys_with(ctx.model, ctx.configuration, config.SCHEDULED)
    return [device.name for device in ctx.model.devices if device.key in keys]


def programmed_extra(option: FullChargeOption | None, day: date) -> dict[str, Any]:
    """L'option programmée comptée dans le plan de ``day``, gardée avec lui : la courbe du SoC
    des vues, resimulée sur le réel, y ajoute la charge réseau (16/12/2026)."""
    if option is None or option.day != day:
        return {}
    return {PROGRAMMED_KEY: option.model_dump(mode="json")}


def horizon_state(
    data: PlanningInput,
    result: Result,
    programmed: FullChargeOption | None,
    before: PlanningInput | None,
) -> dict[str, Any]:
    """Plan gardé d'un jour de l'horizon ; le jour de l'option confirmée, avec elle (gardée
    pour la courbe du SoC) et une courbe qui monte pendant la charge, comme demain."""
    state = plan_state(data, result, programmed_extra(programmed, data.day))
    if programmed is not None and before is not None:
        state = full_charge.spread_grid_charge(state, before, data, programmed)
    return state


def programmed_option(database: sqlite3.Connection) -> FullChargeOption | None:
    """Option de charge complète programmée (issue 462, lot 5), en attente ou en cours : le
    script la fera appliquer, le calcul la compte comme réglée."""
    from wattslot import battery_control  # appelle le script : hors du calcul, chargé ici

    found = battery_control.load(database)
    return found.option if found is not None and found.state in battery_control.OPEN else None


async def full_charge_advice(
    data: PlanningInput,
    result: Result,
    later: Sequence[tuple[PlanningInput, Result]],
    today: date,
    objective: Goal,
) -> FullChargeAdvice | None:
    """Charge complète due (issue 462) : atteinte par le plan, ou la variante de plage qui
    l'atteint, ou impossible ; None sans charge complète périodique, sans batterie, ou si la
    recherche échoue (le plan n'en dépend pas)."""
    if data.battery.capacity_kwh <= 0:
        return None
    last = data.history.last_full_charge if data.history is not None else None
    due = full_charge.due_date(last, data.battery.full_charge_every_days, today)
    if due is None:
        return None
    try:
        return await asyncio.to_thread(
            full_charge.search, [(data, result), *later], due, today, objective
        )
    except Exception:
        logger.exception("Recherche de la charge complète impossible")
        return None


def day_weights(data: PlanningInput, day: date, objective: Goal) -> DayWeights:
    """Poids par heure de ``day`` selon l'objectif, pour noter ce jour comme candidat d'une
    tâche : ceux du moteur (``hourly_terms``), sur les prix attendus du jour (moyenne des
    couleurs tant que celle du jour n'est pas publiée, ``Tariff.expected_hourly``)."""
    hours = range(24)
    imported, exported, _ = hourly_terms(
        hours,
        data.tariff.expected_hourly(day, data.tariff_context),
        data.tariff.export_hourly(day, data.tariff_context),
        data.co2.hourly(day),
        objective,
    )
    return DayWeights(imported=imported, exported=exported)


async def with_assignments(
    data: PlanningInput,
    forecasts: Forecasts,
    ctx: Context,
    store: PlanStore,
    objective: Goal = Objective.COST,
) -> tuple[PlanningInput, list[dict[str, Any]]]:
    """Affecte chaque tâche en attente à un jour et mémorise ce choix ; renvoie aussi les
    avertissements de report. Les jours sont notés selon ``objective``, comme le moteur
    notera leur plan (lot 1 de l'issue 427)."""
    today = data.day
    surplus: dict[date, dict[int, float]] = {}
    for offset in range(ASSIGNMENT_DAYS):
        day = today + timedelta(days=offset)
        try:
            forecast = await day_forecast(forecasts, ctx, day, today)
        except Exception:  # noqa: BLE001 — jour sans prévision : pas candidat
            continue
        surplus[day] = {h: v for h, v in forecast.net_kwh.items() if v > 0}
    cycles = {}
    for task in data.waiting_tasks:
        found = characteristics(task.name, data)
        if found is not None:
            cycles[task.name] = found
    assignments, reports = decide(
        list(data.waiting_tasks),
        surplus,
        today,
        data.first_hour,
        cycles,
        store.assignments(today),
        launched_keys(data),
        delays=data.max_delay_days,
        pinned=pinned_days(ctx.database, today, data.waiting_tasks),
        launched=launched_uids(data),
        constraints=data.constraints,
        weights={day: day_weights(data, day, objective) for day in surplus},
        in_money=objective is Objective.COST,
        scales=data.heater_scales,
    )
    store.save_assignments(assignments)
    return replace(data, assignments={uid: a.day for uid, a in assignments.items()}), reports


def plan_state(
    data: PlanningInput, result: Result, extra: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    """Plan au format de la v1 : entrée, sortie du moteur, horodatage ; avec les petits échanges
    du réseau pendant la charge de la batterie."""
    state = {
        **to_v1(numbered(data)),  # les tâches avec leur rang, comme dans le calcul
        **result.output,
        "date_cible": data.day.isoformat(),
        "duree_calcul_s": round(result.seconds, 2),
        overnight.CARRIED_KEY: overnight.stored(data.carried),
        forecast_quality.STORED_KEY: forecast_quality.stored(
            data.baseline_quality, data.forecast_warnings, data.profile_status
        ),
        **(extra or {}),
    }
    return with_slips(state, data)


async def next_day_of(
    forecasts: Forecasts, ctx: Context, data: PlanningInput, day: date, today: date
) -> NextDay | None:
    """Lendemain ``day`` pour prolonger le calcul de la veille après minuit ; aucun sans
    prévision (le calcul ne déborde pas)."""
    try:
        forecast = await day_forecast(forecasts, ctx, day, today)
    except Exception:  # noqa: BLE001 — sans prévision du lendemain : pas de débordement
        logger.info("Prévision du %s indisponible : pas de débordement après minuit", day)
        return None
    return overnight.next_day(
        forecast.net_kwh, forecast.production_kwh, data.tariff, data.tariff_context, day
    )


def _actual(ctx: Context, day: date, until: datetime, manual: bool = False) -> Any:
    """Données réelles du jour ; un échec n'empêche pas le calcul (le dashboard s'en passe)."""
    try:
        said = declared.moments(ctx.database, day)
        journal = CycleJournal(ctx.database, ctx.raw, ctx.reader)
        return actual_day(
            ctx.model,
            ctx.raw,
            day,
            until,
            manual,
            ctx.configuration,
            ctx.reader,
            said,
            journal,
            ended.moments(ended.load(ctx.database, day)),
        )
    except Exception:
        logger.exception("Données réelles du %s illisibles", day)
        return None


def archive(
    ctx: Context,
    day: date,
    content: dict[str, Any],
    seconds: float,
    manual: bool,
    now: datetime,
) -> None:
    """Plan de la veille complété de ses données réelles jusqu'à minuit. Il reste le plan affiché,
    à sa date, jusqu'à ce que celui du jour prenne sa place (``PlanStore.turn_today``) ; un
    calcul qui échoue le laisse, et le suivant recommence ici sans rien perdre."""
    actual = _actual(ctx, day, now)
    if actual is not None:
        completed = {**content, "donnees_reelles_cache": actual}
        PlanStore(ctx.database).save("today", day, completed, seconds, manual)


def refresh_actual(
    model: HomeModel,
    raw: RawStores,
    database: sqlite3.Connection,
    now: datetime,
    configuration: Configuration | None = None,
    manual: bool = True,
    reader: AggregateReader | None = None,
) -> dict[str, Any] | None:
    """Bouton « Rafraîchir » (``manual``) ou relecture périodique du planificateur : données
    réelles du plan du jour relues sur le brut, sans calcul ; ``None`` si le plan gardé ne porte
    pas sur aujourd'hui (calcul complet à faire)."""
    raw = raw.kept()  # brut d'hier et d'aujourd'hui lu une fois (``RawStores.kept``)
    store = PlanStore(database)
    today = now.astimezone(raw.zone).date()
    current = store.load("today")
    if current is None or current.day != today:
        return None
    actual = actual_day(
        model,
        raw,
        today,
        now,
        manual=manual,
        configuration=configuration,
        reader=reader,
        declared=declared.moments(database, today),
        journal=CycleJournal(database, raw, reader) if reader is not None else None,
        ended=ended.moments(ended.load(database, today)),
    )
    content = {**current.content, "donnees_reelles_cache": actual}
    store.save("today", today, content, current.seconds, current.manual)
    return actual


def _best_production(ctx: Context, today: date) -> dict[str, Any] | None:
    """Meilleure production des 30 derniers jours (bandeau météo), au format de la v1."""
    try:
        best = past.best_production(ctx.model, ctx.reader, today, ctx.raw.zone)
    except Exception:
        logger.exception("Meilleure production récente illisible")
        return None
    if best is None:
        return None
    return {"max_kwh": best.max_kwh, "date": best.day.isoformat(), "nb_jours": best.days}


def _departure(
    state: dict[str, Any], now: datetime, previous: StoredPlan | None, tomorrow: date
) -> dict[str, Any] | None:
    """SoC de départ de demain prévu avant 18 h (bandeau « départ » du lendemain) : celui de
    ce calcul avant 18 h, sinon celui déjà retenu ; jamais un départ approximatif."""
    kept = (
        previous.content.get("depart_memorise")
        if previous is not None and previous.day == tomorrow
        else None
    )
    if now.hour >= DEPARTURE_BEFORE_HOUR:
        return kept
    battery = next((i for i in state["planning"] if i.get("equipement") == BATTERY), None)
    approximate = any(
        isinstance(w, dict) and w.get("code") == "soc_depart_approximatif"
        for w in state.get("avertissements", [])
    )
    if battery is None or battery.get("soc_initial_kwh") is None or approximate:
        return kept
    return {"kwh": battery["soc_initial_kwh"], "heure_iso": now.isoformat()}


def _pool_ran(ctx: Context, now: datetime) -> bool:
    zone = ctx.raw.zone
    midnight = datetime.combine(now.astimezone(zone).date(), day_time(), zone)
    energy = 0.0
    for entity_id in past.sensors(ctx.model, [Role.ENERGY_CONSUMED], [DeviceKind.POOL_PUMP]):
        energy += sum(
            a.energy_kwh or 0.0 for a in ctx.reader.read(entity_id, QUARTER, midnight, now)
        )
    return energy >= MIN_FILTRATION_KWH


PRESETS = {
    Preset.COST: Objective.COST,
    Preset.AUTONOMY: Objective.IMPORT,
    Preset.SELF_CONSUMPTION: Objective.SELF_CONSUMPTION,
    Preset.CO2: Objective.CO2,
}


def goal(configuration: Configuration | None, fallback: Objective) -> Goal:
    """Objectif de la configuration (lot 3.6) : préréglage ou poids libres ; sans objectif
    configuré, le réglage du calcul ``fallback``."""
    settings = configuration.objective if configuration is not None else None
    if settings is None:
        return fallback
    if settings.preset is Preset.CUSTOM and settings.weights is not None:
        return settings.weights
    return PRESETS.get(settings.preset, Objective.COST)


def co2_entity(configuration: Configuration | None) -> str | None:
    settings = configuration.objective if configuration is not None else None
    return settings.co2_entity if settings is not None else None


def _history_pending(ctx: Context) -> int:
    """Compteurs dont l'historique de HA n'est pas encore repris (0 sans agrégateur)."""
    status = getattr(ctx.reader, "status", None)
    if not callable(status):
        return 0
    return len(status().history.pending)


async def run(ctx: Context, now: datetime, manual: bool = False) -> RunReport:
    """Calcul complet ; le plan du jour est gardé même si demain ou l'horizon échouent."""
    # Lectures de l'historique gardées le temps de ce calcul (``past.RunReader``).
    reader = past.RunReader(ctx.reader)
    # De même pour le brut d'hier et d'aujourd'hui (``RawStores.kept``).
    raw = ctx.raw.kept()
    ctx = replace(ctx, reader=reader, raw=raw)
    zone = ctx.raw.zone
    today = now.astimezone(zone).date()
    store = PlanStore(ctx.database)
    journal = CycleJournal(ctx.database, ctx.raw, ctx.reader)
    fallback = open_meteo.fallback_for(ctx.database, ctx.configuration, ctx.client)
    forecasts = Forecasts(ctx.client, zone, ctx.settings, fallback, has_production(ctx.model))
    objective = goal(ctx.configuration, ctx.settings.objective)
    began = time.perf_counter()

    previous = store.load("today")
    previous_tomorrow = store.load("tomorrow")
    departure = (
        previous_tomorrow.content.get("depart_memorise")
        if previous_tomorrow is not None and previous_tomorrow.day == today
        else None
    )
    # Fins des cycles commencés la veille avant minuit (débordement), avant l'archivage.
    carried = overnight.carried_into(
        (previous.day, previous.content) if previous is not None else None,
        (previous_tomorrow.day, previous_tomorrow.content)
        if previous_tomorrow is not None
        else None,
        today,
    )
    if previous is not None and previous.day != today:
        archive(ctx, previous.day, previous.content, previous.seconds, previous.manual, now)
        forecast_archive.keep(
            ctx.database, ctx.model, previous.day, previous.content, now.astimezone(zone)
        )
        previous = None
    old = previous.content if previous else None

    user_requests.settle(ctx.database, today, now)
    data = await build_input(
        today,
        now,
        ctx.client,
        ctx.model,
        ctx.reader,
        ctx.raw,
        journal,
        ctx.settings,
        forecasts,
        ctx.configuration,
        ctx.database,
        await ctx.change(today),
    )
    # Couleur du jour et prix publiés, notés pour les bilans : illisibles une fois le jour passé.
    record_prices(ctx.database, today, data.tariff, data.tariff_context)
    # De même pour l'intensité carbone du réseau : le CO₂ des achats d'un jour passé.
    await day_carbon.follow(
        ctx.database, ctx.client, co2_entity(ctx.configuration), data.co2, now, zone
    )
    # Météo de HA (issue 454), lue une fois : gardée avec le plan, et température prévue pour
    # l'énergie d'un chauffe-eau thermodynamique selon l'heure de départ (issue 455, lot 3).
    weather_forecast = await read_weather(ctx.client, ctx.settings.weather_entity, zone, now)
    await day_weather.follow(
        ctx.database, ctx.client, ctx.settings.weather_entity, weather_forecast, now, zone
    )
    scales, durations = await heater_scales(
        ctx.client,
        ctx.model,
        ctx.configuration,
        journal,
        weather_forecast,
        [today + timedelta(days=k) for k in range(HORIZON_DAYS + 1)],
        zone,
        now,
        open_meteo.fetch,
    )
    # Écart minimal d'un chauffe-eau après son dernier cycle de la veille (17/12/2026).
    gaps = heater_gap.min_gaps(ctx.model, ctx.configuration)
    data = replace(
        data,
        heater_scales=scales,
        heater_duration_scales=durations,
        min_gaps=gaps,
        previous_ends=heater_gap.ends_of_journal(journal, ctx.model, gaps, today, zone),
    )
    # Départ choisi pour une demande close depuis (faite, annulée, cochée dans HA) : oublié,
    # il ne vaut pas pour la demande suivante du même appareil.
    open_uids = {t.uid for t in (*data.due_tasks, *data.waiting_tasks) if t.uid}
    choices.forget_closed(ctx.database, today, open_uids)
    # De même pour « C'est lancé » : la déclaration d'une demande close ne vaut pas pour la
    # suivante du même appareil.
    declared.forget_closed(ctx.database, today, open_uids)
    # Et pour « Annuler » : la demande suivante du même appareil est placée. Les demandes
    # ouvertes sont lues avant que les annulations n'écartent leurs tâches du calcul.
    cancelled.forget_closed(ctx.database, today, open_uids)
    chosen_today = choices.load(ctx.database, today)
    data = replace(
        overnight.with_carried(data, carried),
        # Au cycle que chaque demande a dans le plan précédent, dont les blocs sont repris.
        chosen_starts={
            choices.cycle_of((old or {}).get("planning", []), target) or target: start
            for target, start in chosen_today.items()
        },
        # Heures annoncées : le plan précédent du jour, sinon celui de demain calculé hier.
        announced_starts=announced_starts(
            old
            if old is not None
            else previous_tomorrow.content
            if previous_tomorrow is not None and previous_tomorrow.day == today
            else None
        ),
        next_day=await next_day_of(forecasts, ctx, data, today + timedelta(days=1), today),
    )
    data = with_past(data, old, now, ctx)
    # Planifications annulées pour aujourd'hui (bouton « Annuler ») : ni tâche, ni besoin, ni
    # durée à placer ; le calcul de demain les reprendra.
    # Plusieurs cycles d'un même équipement : chaque tâche du jour prend son rang, avant les
    # annulations, qui désignent un cycle par ce rang (les autres gardent le leur).
    data = replace(data, ranks={**cancelled.ranks(ctx.database, today), **data.ranks})
    data = numbered(data)
    data = replace(data, chosen_starts=choices.by_cycle(chosen_today, today_tasks(data)))
    data = cancelled.without_cancelled(data, cancelled.targets(ctx.database, today))
    data, reports = await with_assignments(data, forecasts, ctx, store, objective)
    user_requests.mark_launched(ctx.database, launched_uids(data), today)
    try:
        # Prévision recalée sur la production mesurée : calcul et plan enregistré la partagent.
        data = with_corrected_forecast(data)
        programmed = programmed_option(ctx.database)
        before_programmed = data
        if programmed is not None:
            data = full_charge.with_programmed(data, programmed)
        problem = from_input(data)
        # Solveur hors de la boucle : pendant le calcul, le serveur répond et les vues lisent le
        # dernier plan gardé (« Lecture du plan… » sans fin auparavant).
        result = await asyncio.to_thread(plan_day, problem, objective)
    except NoPlanError as exc:
        ctx.capture_no_plan(exc)
        raise
    state = plan_state(
        data,
        result,
        {
            **programmed_extra(programmed, data.day),
            "reports": reports,
            "derniere_execution": {"heure_iso": now.astimezone(zone).isoformat(), "manuel": manual},
        },
    )
    if programmed is not None:
        state = full_charge.spread_grid_charge(state, before_programmed, data, programmed)
    merged = merge_plans(
        state,
        old,
        data.first_hour,
        {k: list(v) for k, v in data.real_segments.items()},
        # Départs choisis et blocs gelés libérés : le nouveau créneau l'emporte sur l'ancien.
        chosen=set(data.chosen_starts) | problem.released,
        unfollowed=problem.unfollowed,
        elsewhere=frozenset(
            t.ident
            for t in data.waiting_tasks
            if t.uid is not None and (data.assignments or {}).get(t.uid, today) != today
        ),
    )
    # Créneau annoncé des cycles lancés, lu dans le plan d'avant (celui du jour, sinon celui
    # de demain calculé hier) : le « prévu » de la frise ne suit pas le réel.
    before = (
        old
        if old is not None
        else previous_tomorrow.content
        if previous_tomorrow is not None and previous_tomorrow.day == today
        else None
    )
    merged["planning"] = keep_announced(merged.get("planning", []), (before or {}).get("planning"))
    merged["donnees_reelles_cache"] = _actual(ctx, today, now)
    execution = {"heure_iso": now.astimezone(zone).isoformat(), "manuel": manual}
    best = _best_production(ctx, today)
    if best is None and old is not None:
        best = old.get("production_max_recente")
    if best is not None:
        merged["production_max_recente"] = best
    departure = departure or (old or {}).get("depart_prevu")
    if departure:
        merged["depart_prevu"] = departure
    if old is None:
        # Consommation de la maison prévue par ce premier calcul : la consommation de base
        # et ce que le calcul a placé ou tient pour fixé (bloc « Consommation » des Courbes).
        consumption = {
            int(hour): float(kwh)
            for hour, kwh in (merged.get("consommation_baseline_horaire") or {}).items()
        }
        for hour, kwh in load_kwh(problem, result.plan).items():
            if hour < 24:
                consumption[hour] = consumption.get(hour, 0.0) + kwh
        speeds = {runtime.name: dict(runtime.speeds) for runtime in problem.runtimes}
        merged["prevision_initiale"] = {
            **stored_initial_forecast(merged),
            CONSUMPTION_TOTAL: round(sum(consumption.values()), 3),
            # Ses heures, pour la précision constatée en cours de journée.
            forecast_accuracy.HOURLY_KEY: forecast_accuracy.hourly(
                merged.get("production_solaire_horaire") or {},
                consumption,
                initial_soc_percent(merged),
                *grid_exchange(merged),
                data.co2.hourly(today),
            ),
            # Heures prévues de chaque appareil, pour expliquer les écarts (``forecast_gaps.py``).
            DEVICES_KEY: planned_by_device(
                merged, _managed(ctx), lambda name, mode: speeds.get(name, {}).get(mode, 0.0)
            ),
            "heure_iso": now.astimezone(zone).isoformat(),
        }
        # Confiance annoncée avec elle : les calculs suivants la remplacent dans le plan, et elle se
        # compare plus tard à la précision constatée (``follow.py``).
        first_quality = forecast_quality.assess(
            {**merged, "historique_en_reprise": _history_pending(ctx)},
            0,
            has_production(ctx.model),
        )
        if first_quality is not None:
            merged[forecast_archive.INITIAL_KEY][forecast_quality.FIRST_KEY] = first_quality.level
    elif old.get("prevision_initiale"):
        merged["prevision_initiale"] = old["prevision_initiale"]
    # Calculé pendant la reprise de l'historique de HA : consommation habituelle et mesures du
    # jour encore incomplètes, le plan est provisoire (essai d'installation du 21/10/2026).
    pending = _history_pending(ctx)
    if pending:
        merged["historique_en_reprise"] = pending
    else:
        merged.pop("historique_en_reprise", None)
    merged["texte_recommandation"] = recommendation(merged)
    # Météo de HA (issue 454) : relue à chaque calcul ; une lecture qui échoue garde la
    # précédente, une entité retirée des réglages l'efface.
    forecast = weather_forecast
    if forecast is not None:
        merged[WEATHER_KEY] = forecast.model_dump(mode="json")
    elif ctx.settings.weather_entity and old is not None and old.get(WEATHER_KEY):
        merged[WEATHER_KEY] = old[WEATHER_KEY]
    else:
        merged.pop(WEATHER_KEY, None)
    seconds_today = time.perf_counter() - began
    store.turn_today(today, merged, seconds_today, manual)
    forecast_archive.keep(ctx.database, ctx.model, today, merged, now.astimezone(zone))
    forecast_archive.keep_yesterday(ctx.database, ctx.model, today, now.astimezone(zone))
    # Journal des calculs : ce que ce calcul annonce, à côté du précédent. Un échec ici ne
    # doit pas faire perdre le plan, déjà enregistré.
    try:
        run_log.record(
            ctx.database,
            now,
            today,
            manual,
            run_log.entry(
                merged,
                data.announced_starts,
                {cycle.name for cycle in problem.launched},
                problem.unfollowed,
            ),
        )
    except Exception:
        logger.exception("Journal des calculs : écriture impossible")
    report = RunReport(
        day=today,
        started_at=now,
        manual=manual,
        seconds_today=round(seconds_today, 2),
        by_phase=bool(merged.get("batteries_par_phase") or merged.get("compteur_par_phase")),
    )
    logger.info("Calcul du jour : %.1f s", seconds_today)
    engine_seconds = result.seconds

    def measured() -> RunReport:
        """Le compte rendu, avec le temps des lectures et du moteur."""
        report.seconds_reading = round(reader.seconds, 2)
        report.reads = reader.reads
        report.reads_reused = reader.reused
        report.seconds_engine = round(engine_seconds, 2)
        report.raw_days_read = raw.days_read
        report.seconds_raw = round(raw.seconds_reading, 2)
        logger.info(
            "Calcul : lectures de l'historique %.1f s (%d faites, %d reprises), "
            "brut %.1f s (%d journées), moteur %.1f s",
            reader.seconds,
            reader.reads,
            reader.reused,
            raw.seconds_reading,
            raw.days_read,
            engine_seconds,
        )
        return report

    try:
        began = time.perf_counter()
        tomorrow = today + timedelta(days=1)
        merged_plan = Plan.from_v1(merged)
        end_kwh = merged_plan.battery.end_kwh if merged_plan.battery else None
        start_kwh = end_kwh if end_kwh is not None else data.battery.stored_kwh
        pool_planned = any(
            segment.mode != "off"
            for runtime in merged_plan.runtimes[:1]  # le compteur de la première durée à placer
            for segment in runtime.segments
        )
        running = {
            runtime.device
            for runtime in merged_plan.runtimes
            if any(segment.mode != "off" for segment in runtime.segments)
        }
        history = data.history
        if history is not None:
            ran = _pool_ran(ctx, now) or pool_planned
            history = replace(
                history, days_without_filtration=0 if ran else history.days_without_filtration + 1
            )
        data_t = await build_input(
            tomorrow,
            now,
            ctx.client,
            ctx.model,
            ctx.reader,
            ctx.raw,
            journal,
            ctx.settings,
            forecasts,
            ctx.configuration,
            ctx.database,
            await ctx.change(tomorrow),
        )
        capacity = data_t.battery.capacity_kwh
        data_t = replace(
            with_battery(
                data_t,
                replace(
                    data_t.battery,
                    stored_kwh=start_kwh,
                    soc_percent=round(start_kwh / capacity * 100, 1) if capacity > 0 else 0.0,
                ),
                spread=True,
            ),
            assignments=data.assignments,
            heater_scales=scales,
            heater_duration_scales=durations,
            min_gaps=data.min_gaps,
            previous_ends=heater_gap.ends_of_plan(merged_plan),
            announced_starts=announced_starts(
                previous_tomorrow.content
                if previous_tomorrow is not None and previous_tomorrow.day == tomorrow
                else None
            ),
            next_day=await next_day_of(forecasts, ctx, data_t, tomorrow + timedelta(days=1), today),
            history=history,
            # Une durée à placer qui tourne aujourd'hui (prévu) n'a pas de jour sans demain.
            runtimes=tuple(
                replace(r, days_off=0) if r.days_off is not None and r.name in running else r
                for r in data_t.runtimes
            ),
        )
        data_t = replace(
            data_t,
            chosen_starts=choices.by_cycle(
                choices.load(ctx.database, tomorrow), today_tasks(numbered(data_t))
            ),
        )
        data_t = overnight.with_carried(data_t, overnight.carried_from(merged_plan))
        before_t = data_t
        if programmed is not None:
            data_t = full_charge.with_programmed(data_t, programmed)
        result_t = await asyncio.to_thread(plan_day, from_input(data_t), objective)
        engine_seconds += result_t.seconds
        state_t = plan_state(
            data_t,
            result_t,
            {"derniere_execution": execution, **programmed_extra(programmed, data_t.day)},
        )
        if programmed is not None:
            state_t = full_charge.spread_grid_charge(state_t, before_t, data_t, programmed)
        state_t["texte_recommandation"] = recommendation(state_t)
        if best is not None:
            state_t["production_max_recente"] = best
        memorised = _departure(state_t, now.astimezone(zone), previous_tomorrow, tomorrow)
        if memorised:
            state_t["depart_memorise"] = memorised
        store.save("tomorrow", tomorrow, state_t, time.perf_counter() - began, manual)
        report.seconds_tomorrow = round(time.perf_counter() - began, 2)
    except ImpossibleDataError as exc:
        found = ctx.impossible(exc, today)
        logger.warning("Prévision de demain impossible : %s (%s)", exc, found)
        report.impossible.append(found)
        return measured()
    except Exception as exc:
        if isinstance(exc, NoPlanError):
            ctx.capture_no_plan(exc)
        logger.exception("Prévision de demain impossible")
        report.errors.append(f"demain : {type(exc).__name__}: {exc}")
        return measured()

    try:
        began = time.perf_counter()

        async def forecast_of(day: date) -> DayForecast:
            return await day_forecast(forecasts, ctx, day, today)

        def on_impossible(error: ImpossibleDataError) -> dict[str, Any]:
            found = ctx.impossible(error, today)
            logger.warning("Horizon arrêté : %s (%s)", error, found)
            report.impossible.append(found)
            return found.warning()

        horizon = await compute_horizon(
            data_t,
            result_t,
            forecast_of,
            objective,
            on_no_plan=ctx.capture_no_plan,
            on_impossible=on_impossible,
            chosen=choices.load_days(
                ctx.database, (tomorrow + timedelta(days=k) for k in range(1, HORIZON_DAYS))
            ),
            programmed=programmed,
        )
        days = [
            horizon_state(d, r, programmed, horizon.before_programmed.get(d.day))
            for d, r in horizon.days[1:]
        ]
        advice = await full_charge_advice(data, result, horizon.days, today, objective)
        store.save(
            "horizon",
            tomorrow,
            {
                **({ADVICE_KEY: advice.model_dump(mode="json")} if advice else {}),
                "jours": days,
                "avertissements": horizon.warnings,
                "fin_demain_kwh": end_soc_kwh(result_t),
                "derniere_execution": execution,
                "duree_s": round(time.perf_counter() - began + (report.seconds_tomorrow or 0), 1),
            },
            time.perf_counter() - began,
            manual,
        )
        report.seconds_horizon = round(time.perf_counter() - began, 2)
        report.horizon_days = len(days)
        engine_seconds += sum(r.seconds for _, r in horizon.days[1:])
    except Exception as exc:
        logger.exception("Horizon impossible")
        report.errors.append(f"horizon : {type(exc).__name__}: {exc}")
    return measured()


def stored_plan(database: sqlite3.Connection, kind: str) -> dict[str, Any] | None:
    plan = PlanStore(database).load(kind)
    if plan is None:
        return None
    return {
        "kind": plan.kind,
        "day": plan.day.isoformat(),
        "computed_at": plan.computed_at.astimezone(UTC).isoformat(),
        "manual": plan.manual,
        "seconds": plan.seconds,
        "content": plan.content,
    }
