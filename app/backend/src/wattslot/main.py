"""Point d'entrée de l'application : API, connexion à Home Assistant, interface.

Lancement en développement :

    uvicorn wattslot.main:app --reload --port 8100
"""

import asyncio
import contextlib
import json
import logging
import os
import signal
import sqlite3
import sys
import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Collection
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo

import anyio.from_thread
import anyio.to_thread
from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import (
    FileResponse,
    JSONResponse,
    RedirectResponse,
    Response,
    StreamingResponse,
)
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.datastructures import Headers
from starlette.types import Scope

from wattslot import (
    __version__,
    addon_options,
    backup,
    configuration,
    connection,
    currency,
    exchange,
    follow,
    freshness,
    home_model,
    house_history,
    installation,
    instant,
    memory,
    natures,
    notifications,
    plan_changes,
    profiles,
    published_sensors,
    report,
    templates,
    unmetered_history,
    upstream,
    user_requests,
)
from wattslot.aggregation import PERIODS, Aggregate, AggregationStatus, Aggregator
from wattslot.assistant import chat as assistant_chat
from wattslot.assistant import context as assistant_context
from wattslot.assistant import dictation as assistant_dictation
from wattslot.assistant import facts as assistant_facts
from wattslot.assistant import home_config as assistant_home_config
from wattslot.assistant import open_webui
from wattslot.assistant import prompts as assistant_prompts
from wattslot.assistant import server as assistant_server
from wattslot.assistant.tools import problem_text
from wattslot.battery_control import ControlLoop
from wattslot.battery_control import router as battery_control_routes
from wattslot.corrections import CorrectionStore
from wattslot.detection import (
    DeviceKind,
    EntityChoice,
    HomeProposal,
    Role,
    propose,
    sensor_choices,
    temperature_choices,
)
from wattslot.diagnostic import Diagnostic, diagnostic
from wattslot.energy import EnergySources, energy_sources
from wattslot.home_assistant import (
    CommandError,
    ConnectionState,
    HomeAssistantClient,
    NotConnectedError,
)
from wattslot.ingestion import IngestionStatus, Ingestor
from wattslot.ingress import IngressOnlyMiddleware
from wattslot.local_access import LocalAccessMiddleware
from wattslot.maintenance import (
    Maintenance,
    MaintenanceRun,
    MaintenanceSchedule,
    MaintenanceStatus,
    Retention,
    load_retention,
    load_schedule,
    save_retention,
    save_schedule,
)
from wattslot.notification_events import Candidate, UnusualCycle
from wattslot.ontology import GRAPH_CONFIGURATION, GRAPH_HOME
from wattslot.ontology import migration as ontology_migration
from wattslot.plan_changes import PlanChangesMiddleware
from wattslot.planning import (
    announced,
    cancelled,
    choices,
    declared,
    ended,
    heater_air,
    heater_learning,
    journal,
    open_meteo,
    past,
    run_log,
    weather,
)
from wattslot.planning.apart import run_apart
from wattslot.planning.assemble import TaskRules, build_input, rules_from_tasks, to_v1
from wattslot.planning.cancelled import router as cancelled_routes
from wattslot.planning.choices import router as choices_routes
from wattslot.planning.cycles import Segment
from wattslot.planning.declared import router as declared_routes
from wattslot.planning.explain import catalog as explain_catalog
from wattslot.planning.journal import CycleJournal
from wattslot.planning.recalculation import Progress, Recalculation
from wattslot.planning.runner import Context, RunReport, refresh_actual, stored_plan
from wattslot.planning.scheduler import CONNECTION, PlanningScheduler, SchedulerStatus, Track
from wattslot.planning.sources import (
    Forecasts,
    ForecastUnavailable,
    PlanningSettings,
    has_production,
    read_tasks,
)
from wattslot.planning.sources import (
    load_settings as load_planning_settings,
)
from wattslot.planning.sources import (
    save_settings as save_planning_settings,
)
from wattslot.planning.store import PLAN_KINDS, PlanStore
from wattslot.planning.tariff_sources import tariff_context
from wattslot.problems import RESOURCE_ALERTS, SAMPLE_ALERT, Problem, Severity, collect
from wattslot.quality import Monitor as QualityMonitor
from wattslot.quality import router as quality_routes
from wattslot.reminders import ReminderLoop
from wattslot.reminders import router as reminders_routes
from wattslot.resources import ResourceHour, ResourceMonitor, ResourcePoint, Resources
from wattslot.runtime import RunMode, Settings, load_settings
from wattslot.settings_choices import SettingsChoices, settings_choices
from wattslot.setup import Setup, setup_status
from wattslot.storage.database import open_connections, open_database
from wattslot.storage.graph import GraphStore
from wattslot.storage.raw import RawStores
from wattslot.tariff import (
    HolidayChoices,
    Tariff,
    TariffContext,
    TariffPreview,
    holiday_choices,
)
from wattslot.tariff import preview as tariff_preview
from wattslot.tariff import propose as propose_tariff
from wattslot.templates import Preview, TariffEntities
from wattslot.views import layout as views_layout
from wattslot.views import routes as views_routes
from wattslot.views.night import first_of_night
from wattslot.water_heater import HeaterType

logger = logging.getLogger(__name__)

# Attente d'un fil avant de demander le verrou de Python à celui qui calcule (5 ms par défaut).
# Chaque accès à la base rend ce verrou, puis le redemande : une page en fait plus de cent, et
# attendait des secondes derrière quelques calculs (6 s sans réponse après un démarrage, pendant la
# lecture anticipée des bilans, 31/12/2026). À 0,5 ms, les calculs ne sont pas ralentis.
SWITCH_INTERVAL_S = 0.0005


class ConfigurationCheck(BaseModel):
    issues: list[configuration.Issue]


class HomeAssistantHealth(BaseModel):
    state: ConnectionState
    version: str | None = None
    error: str | None = None
    error_code: str | None = None  # code stable traduit par l'interface


class Connections(BaseModel):
    home_assistant: HomeAssistantHealth


class PlanningHistory(BaseModel):
    day: date
    baseline_kwh: dict[int, float]
    best_production: past.BestProduction | None
    recent_history: past.RecentHistory | None
    battery_efficiencies: past.BatteryEfficiencies
    cycle_profiles: dict[str, dict[str, Any]]  # par équipement : profil et sources
    real_cycles: dict[str, tuple[Segment, ...]]  # cycles réels du jour


class Health(BaseModel):
    version: str
    mode: RunMode
    read_only: bool = False  # version d'essai : rien n'est envoyé à Home Assistant
    first_version: str | None = None  # version de l'installation ; None : d'avant la 1.1.0
    connections: Connections
    # Fuseau de la maison (celui de HA), pour que l'interface affiche les heures du plan dans
    # ce fuseau et non dans celui du navigateur ; ``None`` tant que HA n'a pas été lu.
    time_zone: str | None = None


class HealthCheckFilter(logging.Filter):
    """Retire des journaux d'accès d'uvicorn les appels à ``/api/health``.

    Le HEALTHCHECK de l'image l'interroge toutes les 30 secondes : ces lignes noyaient les
    journaux utiles.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        return not (isinstance(args, tuple) and len(args) >= 3 and args[2] == "/api/health")


def configure_logging(level: str = "info") -> None:
    """Journaux de l'application (connexion à HA, erreurs) sur la sortie standard.

    Uvicorn ne configure que ses propres journaux : sans cela, seuls les avertissements de
    l'application sortiraient. ``level`` : option de l'extension (``addon_options.py``).
    """
    logger = logging.getLogger("wattslot")
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        logger.addHandler(handler)
        logger.propagate = False
    logger.setLevel(level.upper())
    access = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, HealthCheckFilter) for f in access.filters):
        access.addFilter(HealthCheckFilter())


class ConnectionInfo(BaseModel):
    mode: RunMode
    source: str | None  # supervisor, env, saved ; aucune : pas de connexion
    # Connexion enregistrée par l'interface ; sans connexion, ``HA_URL`` à proposer.
    url: str | None = None
    method: str | None = None  # oauth ou token
    state: ConnectionState
    error: str | None = None
    error_code: str | None = None  # code stable traduit par l'interface


class HomeFeatures(BaseModel):
    """Ce que la maison possède, pour que l'interface ne parle ni de soleil sans panneaux, ni de
    batterie sans batterie ; maison pas encore enregistrée : tout est supposé présent."""

    solar: bool
    battery: bool
    appliances: int  # équipements placés par le calcul (cycles, besoins, durées)


class TokenLogin(BaseModel):
    url: str
    token: str


class OAuthLogin(BaseModel):
    url: str
    client_id: str  # adresse de l'application, vue du navigateur


class RequestableDevice(BaseModel):
    key: str
    name: str
    # Faux : cycle pas encore connu (trop peu de cycles mesurés), le calcul ne saurait pas
    # placer une demande ; le formulaire le dit et ne la dépose pas.
    placeable: bool = True


class RequestDates(BaseModel):
    latest: date | None = None  # date de la demande ; aucune : dès que possible
    # Date « au plus tard » (d'aujourd'hui à cette date) plutôt que « le » (ce jour-là).
    flexible: bool = False
    # Terminé avant cette heure, le jour où le cycle tourne ; aucune : pas de limite d'heure.
    finish_hour: int | None = Field(default=None, ge=1, le=24)


class NewRequest(RequestDates):
    device: str  # clé de l'équipement
    # Un cycle de plus : une demande s'ajoute à celle déjà ouverte, au lieu d'en changer la date.
    another: bool = False


class TemplateSummary(BaseModel):
    key: str
    name: dict[str, str]
    description: dict[str, str]
    tariff_kind: str
    devices: list[str]  # équipements de la maison que le modèle réglerait


class InterfaceFiles(StaticFiles):
    """Interface compilée (lot 7.1) : la page d'accueil est revalidée à chaque visite, pour qu'une
    mise à jour de l'application soit vue aussitôt ; les fichiers de ``assets/``, dont le nom porte
    l'empreinte du contenu (Vite), sont gardés un an par le navigateur. Un fichier compressé à la
    construction (``precompress.mjs``) est envoyé tel quel au navigateur qui l'accepte."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if isinstance(response, FileResponse) and response.status_code == 200:
            packed = f"{response.path}.gz"
            if await asyncio.to_thread(os.path.isfile, packed):
                accepted = "gzip" in Headers(scope=scope).get("accept-encoding", "")
                if accepted and "range" not in Headers(scope=scope):
                    response = FileResponse(packed, media_type=response.media_type)
                    response.headers["Content-Encoding"] = "gzip"
                response.headers["Vary"] = "Accept-Encoding"
        immutable = path.replace("\\", "/").startswith("assets/")
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable" if immutable else "no-cache"
        )
        return response


async def _cancelled(task: asyncio.Task[None]) -> None:
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task


async def _called(step: Callable[[], object]) -> None:
    step()


async def _notify(
    client: HomeAssistantClient,
    database: sqlite3.Connection,
    now: datetime,
    zone: ZoneInfo,
    report: RunReport,
    week_of: notifications.WeekOf | None = None,
    alerts_of: notifications.AlertsOf | None = None,
    unusual_of: notifications.UnusualOf | None = None,
) -> None:
    """Notifications activées, envoyées après un calcul planifié (lot 5.6) ; l'échec de l'une
    est noté dans le bilan du calcul sans empêcher les autres."""
    before = len(report.errors)
    try:
        await notifications.dispatch(
            client, database, now, zone, report.errors, week_of, alerts_of, unusual_of
        )
    except Exception as exc:  # noqa: BLE001 — noté dans le bilan, comme les autres échecs
        report.errors.append(f"notification : {type(exc).__name__}: {exc}")
    for error in report.errors[before:]:
        logger.warning("Notification impossible : %s", error)


async def _unusual_cycles(state: Any, since: datetime) -> list[UnusualCycle]:
    """Cycles à vérifier finis depuis ``since``, ceux que signale la liste des appareils."""
    house = await house_history.house_of(state)
    found = await anyio.to_thread.run_sync(house_history.alerts_to_send, state, house, since)
    return [
        UnusualCycle(
            device=device.key,
            name=device.name,
            start=alert.cycle.start,
            end=alert.cycle.end,
            mean_w=alert.cycle.mean_w,
            usual_w=alert.usual.mean_w,
            minutes=alert.cycle.minutes,
            usual_minutes=alert.usual.minutes,
            long=alert.cycle.unusual == "duration",
        )
        for device, alert in found
    ]


async def _consumption_forecasts(
    state: Any,
) -> tuple[published_sensors.Forecast | None, published_sensors.Forecast | None]:
    """Consommation prévue d'aujourd'hui et de demain, heure par heure : celle des courbes des
    vues (consommation habituelle plus équipements placés)."""

    async def of(kind: Literal["today", "tomorrow"]) -> published_sensors.Forecast | None:
        view = await views_routes.day_view_of(state, kind, "en", counted=False)
        if view is None:
            return None
        # Aujourd'hui : la ligne « Journée » de l'écran, mesurée jusqu'au relevé puis prévue.
        day_line = (
            next((line for line in (view.cards.day or []) if line.key == "consumption"), None)
            if view.cards is not None
            else None
        )
        return published_sensors.Forecast(
            view.day,
            tuple(hour.consumption_kwh for hour in view.hours),
            view.computed_at,
            day_line.measured_kwh if day_line is not None else None,
        )

    return await of("today"), await of("tomorrow")


async def _night_start(state: Any, today: date, lang: str) -> published_sensors.NextStart | None:
    """Plus rien à lancer aujourd'hui : le premier cycle de la nuit qui vient, celui que Maintenant
    annonce. Ce qu'il attend n'est pas connu d'ici là."""
    view = await views_routes.day_view_of(state, "tomorrow", lang, counted=False)
    if view is None or view.day != today + timedelta(days=1):
        return None
    start = first_of_night(view)
    if start is None:
        return None
    return published_sensors.NextStart(
        cycle=start.cycle,
        appliance=start.appliance,
        start_min=start.start_min,
        end_min=start.end_min,
        reason=next((e.text for e in view.explanations if e.device == start.cycle), None),
        day=view.day,
        computed_at=view.computed_at,
    )


async def _day_plan(state: Any) -> published_sensors.DayPlan | None:
    """Plan du jour publié dans HA (issue 437) : la vue Aujourd'hui, celle de la carte « Prochaine
    action » et de la frise, avec ses textes dans la langue des notifications."""
    lang = notifications.load(state.database).language
    view = await views_routes.day_view_of(state, "today", lang)
    if view is None:
        return None
    declared = set(view.declared_launches)
    appliances = {s.device: s.appliance or s.device for s in view.timeline.statuses}

    def status(item: Any) -> Literal["planned", "started", "done", "missed"]:
        if item.running or item.device in declared:
            return "started"
        if item.ended_min is not None:
            return "done"
        if item.status in ("on_time", "shifted"):
            return "done"
        return "missed" if item.status == "no_cycle" else "planned"

    cycles = []
    for item in view.timeline.statuses:
        start = item.planned_start_min if item.actual_start_min is None else item.actual_start_min
        # Arrêté, il a fini à l'heure mesurée : un chauffe-eau arrêté à 2h25 était publié jusqu'à
        # 3h (31/12/2026). ``ended_min`` n'est que l'heure du clic sur « C'est terminé ».
        end = item.actual_end_min
        if end is None:
            end = start + item.planned_end_min - item.planned_start_min
        cycles.append(
            published_sensors.DayCycle(
                cycle=item.device,
                appliance=item.appliance or item.device,
                start_min=start,
                end_min=end,
                status=status(item),
            )
        )
    action = view.next_action
    return published_sensors.DayPlan(
        day=view.day,
        computed_at=view.computed_at,
        next_action=await _night_start(state, view.day, lang)
        if action is None
        else published_sensors.NextStart(
            cycle=action.device,
            appliance=appliances.get(action.device, action.device),
            start_min=action.start_min,
            end_min=action.end_min,
            reason=action.explanation,
            late=action.late,
            waits_for=action.waits_for,
        ),
        cycles=tuple(cycles),
        grid_import_kwh=view.indicators.import_kwh if view.indicators else None,
        # Au millième, comme avant : un attribut lu par des automatisations.
        cost_eur=round(view.indicators.cost_eur, 3) if view.indicators else None,
    )


def _scheduler(
    client: HomeAssistantClient,
    graph: GraphStore,
    aggregator: Aggregator,
    raw: RawStores,
    database: sqlite3.Connection,
    lock: asyncio.Lock,
    data_dir: Path | None = None,
    week_of: notifications.WeekOf | None = None,
    alerts_of: notifications.AlertsOf | None = None,
    unusual_of: notifications.UnusualOf | None = None,
    after_run: Callable[[], Awaitable[None]] | None = None,
    change_of: announced.ChangeOf | None = None,
    track: Track | None = None,
) -> PlanningScheduler:
    """Planificateur des calculs : réglages relus à chaque tour, HA connecté exigé (sauf pour
    relire les données réelles, lues sur le brut)."""

    async def runner(now: datetime) -> RunReport:
        if client.status.state is not ConnectionState.CONNECTED:
            raise RuntimeError("Home Assistant non connecté")
        await client.refresh_energy()  # appareil en amont changé dans HA : rien ne l'annonce
        context = Context(
            client=client,
            model=upstream.attached(home_model.load(graph), client.energy_preferences, database),
            reader=aggregator,
            raw=raw,
            database=database,
            settings=load_planning_settings(database),
            configuration=configuration.load(graph),
            data_dir=data_dir,
            change_of=change_of,
        )
        used_before = memory.heap_used()  # sépare ce que gagne le calcul (``memory.py``)
        report = await run_apart(context, now)
        await _notify(client, database, now, raw.zone, report, week_of, alerts_of, unusual_of)
        if after_run is not None:
            await after_run()  # capteurs publiés dans HA : la prévision vient de changer
        # Le calcul lit des semaines d'agrégats puis les libère : cette mémoire, gardée par
        # l'allocateur, est rendue au système (``memory.py``).
        try:
            await asyncio.to_thread(memory.release, open_connections(database), used_before)
        except Exception:
            logger.exception("Mémoire libre non rendue au système")
        return report

    async def refresher(now: datetime) -> None:
        await asyncio.to_thread(
            refresh_actual,
            home_model.load(graph),
            raw,
            database,
            now,
            configuration.load(graph),
            manual=False,
            reader=aggregator,
        )

    def settings() -> tuple[bool, int, int]:
        current = load_planning_settings(database)
        return current.scheduler_enabled, current.run_minute, current.actual_refresh_minutes

    def today_plan_day() -> date | None:
        plan = PlanStore(database).load("today")
        return plan.day if plan else None

    return PlanningScheduler(
        runner, settings, lambda: raw.zone, today_plan_day, lock, refresher, track
    )


async def _calculated(state: Any, now: datetime | None = None) -> RunReport:
    """Calcul complet hors du planificateur (bouton, action), verrou pris. Tout se lit une fois
    l'avancement noté : un réglage changé ensuite demande un autre calcul."""
    async with state.recalculation.run():
        client: HomeAssistantClient | None = state.home_assistant
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            raise HTTPException(status_code=503, detail="Home Assistant non connecté")
        await client.refresh_energy()
        context = Context(
            client=client,
            model=upstream.attached(
                home_model.load(state.graph), client.energy_preferences, state.database
            ),
            reader=state.aggregator,
            raw=state.raw,
            database=state.database,
            settings=load_planning_settings(state.database),
            configuration=configuration.load(state.graph),
            data_dir=state.data_dir,
            change_of=partial(unmetered_history.change_of, state),
        )
        now = now or datetime.now(UTC)
        report = await run_apart(context, now, manual=True)
    # L'état de l'application le compte comme un calcul du planificateur (plus d'erreur ni de plan
    # ancien affichés).
    scheduler: PlanningScheduler | None = getattr(state, "scheduler", None)
    if scheduler is not None:
        scheduler.record_success(now, report)
    return report


def _listed_requests(state: Any, now: datetime) -> list[user_requests.UserRequest]:
    """Demandes ouvertes, puis closes depuis 7 jours, avec leur jour, leur départ et leur cycle."""
    database = state.database
    today = now.astimezone(state.raw.zone).date()
    tomorrow = today + timedelta(days=1)
    store = PlanStore(database)
    plan = store.load("today")
    planning = plan.content.get("planning", []) if plan and plan.day == today else []
    later = store.load("tomorrow")
    next_planning = later.content.get("planning", []) if later and later.day == tomorrow else []
    assigned = {uid: previous.day for uid, previous in store.assignments(today).items()}
    dated = user_requests.with_days(user_requests.recent(database, now), assigned, today)
    launches = {launch.device: launch.at for launch in declared.launches(database, today)}
    found = user_requests.with_cycles(
        user_requests.with_starts_of(dated, tomorrow, next_planning), planning, set(launches)
    )
    return [
        asked.model_copy(update={"declared_at": launches[asked.cycle]})
        if asked.declared and asked.cycle
        else asked
        for asked in found
    ]


def _outcome(state: Any, requests: Collection[int]) -> user_requests.Outcome:
    """Ce que le dernier calcul a fait de ces demandes."""
    now = datetime.now(UTC)
    today = now.astimezone(state.raw.zone).date()
    assigned = {uid: a.day for uid, a in PlanStore(state.database).assignments(today).items()}
    return user_requests.outcome(_listed_requests(state, now), requests, assigned, today)


async def _catch_up(state: Any) -> None:
    """Calcul demandé par une action ; rien si un autre, parti depuis, l'a prise en compte."""
    async with state.planning_lock:
        if state.recalculation.done < state.recalculation.urgent:
            await _calculated(state)


class SeenRequests(BaseModel):
    requests: list[int]
    runs: int | None = None  # ``Progress.runs`` de l'annonce ouverte


class LibraryType(BaseModel):
    """Type de la bibliothèque, tel que l'onglet « Bibliothèque » le présente (lot 2t.2)."""

    kind: DeviceKind
    behaviors: list[configuration.Behavior]  # comportements permis, le premier par défaut
    roles: list[Role]  # rôles attendus de ses capteurs
    subtypes: bool  # accepte des types propres


class DeviceTypes(BaseModel):
    parents: list[DeviceKind]  # types de la bibliothèque qui acceptent des sous-types
    types: list[home_model.DeviceType]  # types propres à l'installation
    library: list[LibraryType] = []  # tous les types de la bibliothèque
    words: dict[str, list[str]] = {}  # mots qui désignent chaque type, pour le chercher


class TypeName(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class NewDeviceType(TypeName):
    parent: DeviceKind


def _save_home(graph: GraphStore, model: home_model.HomeModel) -> None:
    """Enregistre le modèle s'il est valide ; 422 avec ses anomalies sinon."""
    issues = home_model.problems(model)
    if issues:
        detail = [{"code": c, "device": k, "params": p} for c, k, p in issues]
        raise HTTPException(status_code=422, detail=detail)
    home_model.save(graph, model)


def _keep_types(model: home_model.HomeModel, saved: home_model.HomeModel) -> home_model.HomeModel:
    """Garde ce qui est enregistré quand la requête ne le porte pas : types propres (lot 2t.1),
    alimentation de la maison et phase des équipements."""
    kept = {
        name: getattr(saved, name)
        for name in ("types", "supply", "meter_sums_phases")
        if name not in model.model_fields_set
    }
    if kept:
        model = model.model_copy(update=kept)
    before = {d.key: d for d in saved.devices}
    devices = []
    for device in model.devices:
        old = before.get(device.key)
        if (
            "custom_type" not in device.model_fields_set
            and old is not None
            and old.kind is device.kind
        ):
            device = device.model_copy(update={"custom_type": old.custom_type})
        if (
            "nature" not in device.model_fields_set
            and old is not None
            and old.kind is device.kind
            and device.custom_type is None
        ):
            device = device.model_copy(update={"nature": old.nature})
        if "phase" not in device.model_fields_set and old is not None:
            device = device.model_copy(update={"phase": old.phase})
        devices.append(device)
    return model.model_copy(update={"devices": devices})


def _same_plan(before: home_model.HomeModel, after: home_model.HomeModel) -> bool:
    """Seuls des types précis ont changé : le calcul ne les lit pas."""

    def read(model: home_model.HomeModel) -> home_model.HomeModel:
        devices = [d.model_copy(update={"nature": None}) for d in model.devices]
        return model.model_copy(update={"devices": devices})

    return read(before) == read(after)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    # Options réglées dans HA (lot 6t.3), en mode extension seulement.
    options = addon_options.load(settings.data_dir) if settings.mode is RunMode.ADDON else None
    configure_logging(options.log_level if options else "info")

    # Serveur MCP (lot 6.1) : outils lus sur l'état de l'application au moment de l'appel.
    async def mcp_problems() -> list[Problem]:
        return (await current_problems_of(app.state))[1]

    mcp_server = assistant_server.build(lambda: app.state, mcp_problems)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        async with mcp_server.session_manager.run(), _lifespan(app):
            yield

    @asynccontextmanager
    async def _lifespan(app: FastAPI) -> AsyncIterator[None]:
        sys.setswitchinterval(SWITCH_INTERVAL_S)
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        backup.restore_snapshot(settings.data_dir)  # après une restauration de HA
        new = installation.is_new(settings.data_dir)
        database = open_database(settings.data_dir)
        if new:
            installation.record_first_version(database)
        currency.use_saved(currency.load(database).code)
        if options is not None:
            retention = addon_options.apply_retention(database, options)
            logger.info(
                "Options de l'extension : journaux %s, brut %s jours, quarts d'heure %s jours, "
                "heures %s",
                options.log_level,
                retention.raw_days,
                retention.quarter_days,
                "sans limite" if retention.hour_days is None else f"{retention.hour_days} jours",
            )
        graph = GraphStore(settings.data_dir)
        # Données d'avant le renommage en WattSlot (lot 7.1) : maison et réglages réécrits.
        ontology_migration.migrate(graph, database)
        home_model.load_vocabulary(graph)
        client = (
            HomeAssistantClient(settings.home_assistant, read_only=settings.read_only)
            if settings.home_assistant
            else None
        )
        # Version d'essai : aucune des boucles qui agissent sur la maison ne démarre.
        acting = client if not settings.read_only else None
        if settings.read_only:
            logger.info("Lecture seule : rien n'est envoyé à Home Assistant")
        raw = RawStores(settings.data_dir)
        # Relevés bruts d'avant le renommage en WattSlot (lot 7.1) : capteurs réécrits.
        ontology_migration.migrate_raw(raw)
        ingestor = Ingestor(client, raw, database) if client else None
        aggregator = Aggregator(ingestor, raw, graph, database, client) if ingestor else None
        task = asyncio.create_task(client.run()) if client else None
        if ingestor:
            await ingestor.start(home_model.load(graph))
            await ingestor.follow_weather(load_planning_settings(database).weather_entity)
        if aggregator:
            aggregator.start()
        # Qualité des données : les sauts de compteur écartés dès qu'ils sont calculés.
        quality_monitor = (
            QualityMonitor(aggregator, CorrectionStore(database), graph, aggregator.recompute)
            if aggregator
            else None
        )
        if quality_monitor:
            quality_monitor.start()
        maintenance = (
            Maintenance(raw, graph, database, settings.data_dir, aggregator) if aggregator else None
        )
        if maintenance:
            maintenance.start()
        app.state.database = database
        app.state.graph = graph
        app.state.home_assistant = client
        app.state.ingestor = ingestor
        app.state.raw = raw
        app.state.aggregator = aggregator
        app.state.quality = quality_monitor
        app.state.planning_lock = asyncio.Lock()
        app.state.data_dir = settings.data_dir
        # Calculs demandés par une action, et avancement de tous (note 46).
        recalculation = app.state.recalculation = Recalculation(
            database, lambda ids: _outcome(app.state, ids)
        )
        app.state.maintenance = maintenance
        # Capteurs publiés dans HA (expérimental) : réécrits à chaque connexion, après chaque
        # calcul et tous les quarts d'heure ; sans effet tant que le réglage est désactivé.
        publisher = None
        if acting is not None and settings.home_assistant is not None:
            publisher = published_sensors.SensorPublisher(
                settings.home_assistant,
                database,
                lambda: _consumption_forecasts(app.state),
                lambda: raw.zone,
                plans=lambda: _day_plan(app.state),
            )
            acting.on_connected(publisher.publish)
            publisher.start()
        app.state.published_sensors = publisher
        scheduler = None
        if client is not None and aggregator is not None:
            scheduler = _scheduler(
                client,
                graph,
                aggregator,
                raw,
                database,
                app.state.planning_lock,
                settings.data_dir,
                lambda lang: views_routes.week_view_of(app.state, lang),
                lambda lang, sample: resource_alerts(app.state, lang, sample),
                lambda since: _unusual_cycles(app.state, since),
                publisher.publish if publisher else None,
                partial(unmetered_history.change_of, app.state),
                recalculation.run,
            )
            scheduler.start()
        app.state.scheduler = scheduler
        if client is not None and aggregator is not None:
            recalculation.start(
                partial(_catch_up, app.state),
                lambda: client.status.state is ConnectionState.CONNECTED,
            )
        # Anciens agrégats (lot 7.1), vidés en arrière-plan : l'application répond pendant ce temps.
        cleanup_stop = threading.Event()
        cleanup = asyncio.create_task(
            asyncio.to_thread(ontology_migration.drop_legacy_aggregates, graph, cleanup_stop)
        )
        # Mois terminés lus d'avance pour les bilans du nouveau design.
        history_warm_up = (
            asyncio.create_task(house_history.warm_up(app.state)) if aggregator else None
        )
        # Équipements sans capteur : estimations figées une fois assez anciennes.
        estimates_loop = (
            asyncio.create_task(unmetered_history.freeze_loop(app.state)) if aggregator else None
        )
        # Écran Suivi : bilan et précision de chaque jour passé, gardés avant que leurs sources
        # ne soient purgées.
        follow_loop = asyncio.create_task(follow.record_loop(app.state)) if aggregator else None
        # Rappels « Me le rappeler » (lot 6b.3), envoyés à l'heure par une boucle d'une minute.
        reminder_loop = (
            ReminderLoop(acting, database, lambda: raw.zone) if acting is not None else None
        )
        if reminder_loop:
            reminder_loop.start()
        # Script de la batterie (issue 462, lot 5) : début et fin d'une option programmée.
        control_loop = (
            ControlLoop(acting, database, lambda: raw.zone, graph) if acting is not None else None
        )
        if control_loop:
            control_loop.start()
        # Processeur et mémoire relevés toutes les minutes (État de l'application).
        resources = ResourceMonitor(settings.data_dir, database)
        resources.start()
        app.state.resources = resources
        try:
            yield
        finally:
            began = time.monotonic()
            cleanup_stop.set()
            if history_warm_up:
                await _cancelled(history_warm_up)
            if estimates_loop:
                await _cancelled(estimates_loop)
            if follow_loop:
                await _cancelled(follow_loop)
            with contextlib.suppress(Exception):
                await cleanup
            # Chaque étape à part : une erreur dans l'une (connexion à HA à demi ouverte…) ne
            # saute pas les suivantes, qui vident relevés, agrégats et base sur disque.
            steps: list[tuple[str, Callable[[], Awaitable[object]] | None]] = [
                ("ressources", resources.stop),
                ("rappels", reminder_loop.stop if reminder_loop else None),
                ("script de la batterie", control_loop.stop if control_loop else None),
                ("capteurs publiés", publisher.stop if publisher else None),
                ("calcul demandé", recalculation.stop),
                ("planification", scheduler.stop if scheduler else None),
                ("maintenance", maintenance.stop if maintenance else None),
                ("qualité", quality_monitor.stop if quality_monitor else None),
                ("agrégation", aggregator.stop if aggregator else None),
                ("ingestion", ingestor.stop if ingestor else None),
                ("connexion à HA", (lambda: _cancelled(task)) if task else None),
                ("graphe", lambda: _called(graph.flush)),
                ("base", lambda: _called(database.close)),
            ]
            for name, stop in steps:
                if stop is None:
                    continue
                try:
                    await stop()
                except Exception:
                    logger.exception("Arrêt : %s impossible", name)
            logger.info("Arrêt : écritures vidées en %.1f s", time.monotonic() - began)

    app = FastAPI(title="WattSlot", version=__version__, lifespan=lifespan)
    app.router.routes.extend(assistant_server.routes(mcp_server))
    app.state.mcp = mcp_server
    app.include_router(assistant_prompts.router)
    app.include_router(reminders_routes)
    app.include_router(instant.router)
    app.include_router(freshness.router)
    app.include_router(battery_control_routes)
    app.include_router(published_sensors.router)
    app.include_router(quality_routes)
    app.include_router(choices_routes)
    app.include_router(cancelled_routes)
    app.include_router(declared_routes)

    @app.get("/api/assistant/connection")
    def assistant_connection(request: Request) -> assistant_prompts.AssistantConnection:
        """Adresse du serveur MCP à donner à l'intégration « Model Context Protocol » de HA
        (lot 6.3) : celle retenue, sinon, en extension, celle que HA Core joint sur le réseau
        interne ; en mode autonome, aucune tant que la page ne l'a pas retenue."""
        saved = assistant_prompts.load_address(request.app.state.database)
        return assistant_prompts.connection(settings.mode, saved=saved)

    @app.put("/api/assistant/connection")
    def save_assistant_connection(
        request: Request, body: assistant_prompts.McpAddress
    ) -> assistant_prompts.AssistantConnection:
        """Retient (ou oublie, ``null``) l'adresse interne du serveur MCP ; 422 si ce n'est pas
        une adresse http(s)."""
        database = request.app.state.database
        try:
            assistant_prompts.save_address(database, body.mcp_url)
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        saved = assistant_prompts.load_address(database)
        return assistant_prompts.connection(settings.mode, saved=saved)

    app.add_middleware(PlanChangesMiddleware)  # d'abord : au plus près des routes
    if settings.mode is RunMode.ADDON:
        app.add_middleware(IngressOnlyMiddleware)
    else:
        app.add_middleware(LocalAccessMiddleware, allowed_hosts=settings.allowed_hosts)

    @app.get("/api/health")
    def health(request: Request) -> Health:
        client: HomeAssistantClient | None = request.app.state.home_assistant
        if client is None:
            ha = HomeAssistantHealth(state=ConnectionState.NOT_CONFIGURED)
        else:
            ha = HomeAssistantHealth(
                state=client.status.state,
                version=client.status.version,
                error=client.status.error,
                error_code=client.status.error_code,
            )
        time_zone = client.snapshot.config.get("time_zone") if client is not None else None
        return Health(
            version=__version__,
            mode=settings.mode,
            read_only=settings.read_only,
            first_version=installation.first_version(request.app.state.database),
            connections=Connections(home_assistant=ha),
            time_zone=time_zone or None,
        )

    @app.get("/api/energy/sources")
    def sources(request: Request) -> EnergySources:
        client: HomeAssistantClient | None = request.app.state.home_assistant
        return energy_sources(client.energy_preferences if client else None)

    def connected_client(request: Request) -> HomeAssistantClient:
        client: HomeAssistantClient | None = request.app.state.home_assistant
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            raise HTTPException(status_code=503, detail="Home Assistant non connecté")
        return client

    @app.get("/api/assistant/home")
    async def get_assistant_home(request: Request) -> assistant_home_config.AssistantHomeConfig:
        """Configuration de l'assistant vocal dans HA : intégration MCP, assistants, agents de
        conversation ; vide sans HA connecté."""
        found = await assistant_home_config.home_config(request.app.state.home_assistant)
        return found.model_copy(update={"chat": settings.home_assistant_chat})

    @app.put("/api/assistant/home")
    async def put_assistant_home(
        request: Request, wanted: assistant_home_config.AssistantChange
    ) -> assistant_home_config.AssistantHomeConfig:
        """Assistant préféré de HA et son agent de conversation ; 422 pour un choix que HA ne
        connaît pas, 503 sans HA connecté, 502 si HA refuse la modification."""
        client = connected_client(request)
        try:
            await assistant_home_config.change(client, wanted)
        except assistant_home_config.UnknownChoiceError as error:
            raise HTTPException(status_code=422, detail="Assistant ou agent inconnu") from error
        except (CommandError, NotConnectedError, TimeoutError) as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        found = await assistant_home_config.home_config(client)
        return found.model_copy(update={"chat": settings.home_assistant_chat})

    @app.get("/api/assistant/dictation")
    async def get_dictation(
        request: Request, via: Literal["home_assistant", "open_webui"] = "home_assistant"
    ) -> assistant_dictation.Dictation:
        """Dictée d'une question : le moteur vocal de l'assistant préféré de HA, ou Open WebUI ; ou
        pourquoi elle n'est pas possible."""
        if via == "open_webui":
            setting = open_webui.load(request.app.state.database)
            return assistant_dictation.web_ui_state(setting)
        return await assistant_dictation.state_of(request.app.state.home_assistant)

    @app.post("/api/assistant/dictation")
    async def post_dictation(
        request: Request,
        engine: str,
        language: Annotated[str | None, Query(pattern="^[a-z]{2}$")] = None,
    ) -> assistant_dictation.Transcript:
        """Transcrit le son du corps (WAV 16 kHz, mono) ; rien n'en est gardé. 409 si ``engine``,
        le moteur annoncé à l'utilisateur, n'est plus le bon, 422 pour un son refusé, 503 sans HA
        connecté, 502 si le moteur vocal n'a pas répondu. ``language`` : langue parlée, pour Open
        WebUI ; HA a la sienne."""
        try:
            if engine.startswith(assistant_dictation.WEB_UI_PREFIX):
                audio = await assistant_dictation.read_audio(request.stream())
                setting = open_webui.load(request.app.state.database)
                return await assistant_dictation.transcribe_with_web_ui(
                    setting, audio, engine, language
                )
            client = connected_client(request)
            target = settings.home_assistant
            if target is None:
                raise HTTPException(status_code=503, detail="Home Assistant non connecté")
            audio = await assistant_dictation.read_audio(request.stream())
            return await assistant_dictation.transcribe(client, target, audio, engine)
        except assistant_dictation.EngineChangedError as error:
            raise HTTPException(status_code=409, detail="engine_changed") from error
        except assistant_dictation.AudioError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
        except assistant_dictation.DictationError as error:
            raise HTTPException(status_code=502, detail=error.code) from error

    @app.get("/api/assistant/open-webui")
    def get_open_webui(request: Request) -> open_webui.OpenWebUIState:
        """Réglage d'Open WebUI : l'adresse, et seulement s'il y a une clé d'API."""
        return open_webui.state(open_webui.load(request.app.state.database))

    @app.put("/api/assistant/open-webui")
    def put_open_webui(
        request: Request, change: open_webui.OpenWebUIChange
    ) -> open_webui.OpenWebUIState:
        """Adresse et clé d'API d'Open WebUI ; sans clé saisie, la clé actuelle est gardée."""
        database = request.app.state.database
        setting = open_webui.merged(open_webui.load(database), change)
        open_webui.save(database, setting)
        return open_webui.state(setting)

    @app.post("/api/assistant/open-webui/test")
    async def test_open_webui(
        request: Request, change: open_webui.OpenWebUIChange
    ) -> list[open_webui.Model]:
        """Modèles d'Open WebUI avec le réglage du formulaire, sans l'enregistrer ; 502 avec
        la raison si Open WebUI ne répond pas."""
        setting = open_webui.merged(open_webui.load(request.app.state.database), change)
        try:
            return await asyncio.to_thread(open_webui.models, setting)
        except open_webui.OpenWebUIError as error:
            raise HTTPException(status_code=502, detail=error.detail) from error

    @app.get("/api/assistant/open-webui/models")
    async def open_webui_models(request: Request) -> list[open_webui.Model]:
        """Modèles d'Open WebUI pour le chat ; liste vide sans réglage ou s'il ne répond pas."""
        setting = open_webui.load(request.app.state.database)
        if not setting.ready:
            return []
        try:
            return await asyncio.to_thread(open_webui.models, setting)
        except open_webui.OpenWebUIError:
            return []

    async def with_facts(
        state: Any, message: assistant_chat.ChatMessage
    ) -> tuple[assistant_chat.ChatMessage, assistant_facts.About | None, str | None]:
        """La question, précédée des chiffres de WattSlot qu'elle demande (``facts``), ce sur quoi
        elle porte, et la réponse quand ces chiffres suffisent : aucun modèle ne la réécrit."""
        subject = message.subject
        found = await assistant_facts.facts(
            state,
            message.text,
            message.history,
            message.context,
            message.language,
            assistant_facts.About(**subject.model_dump()) if subject is not None else None,
        )
        if found is None:
            return message, None, None
        asked = f"{message.text} ({found.period})" if found.period else message.text
        text = f"{found.text}\n\n{asked}"
        history = [] if found.alone else message.history
        question = message.model_copy(update={"text": text, "history": history})
        return question, found.about, found.answer

    @app.post("/api/assistant/chat")
    async def post_assistant_chat(
        request: Request, message: assistant_chat.ChatMessage
    ) -> assistant_chat.ChatReply:
        """Message de la page Assistant, transmis à un agent de conversation de HA, ou à un
        modèle d'Open WebUI (agent « open_webui:<modèle> ») ; 503 sans HA connecté (ou sans
        Open WebUI configuré), 502 si l'un ou l'autre refuse ou ne répond pas à temps."""
        agent = message.agent_id or ""
        message, _, answer = await with_facts(request.app.state, message)
        if answer is not None:
            return assistant_chat.ChatReply(
                text=answer.replace("**", ""), conversation_id=message.conversation_id
            )
        if agent.startswith(open_webui.AGENT_PREFIX):
            setting = open_webui.load(request.app.state.database)
            if not setting.ready:
                raise HTTPException(status_code=503, detail="Open WebUI non configuré")
            mcp = request.app.state.mcp

            async def call(name: str, arguments: dict[str, Any]) -> str:
                return await assistant_server.call_text(mcp, name, arguments)

            try:
                # Les outils de WattSlot avec la question, exécutés ici (open_webui.py).
                text = await open_webui.complete(
                    setting,
                    agent.removeprefix(open_webui.AGENT_PREFIX),
                    assistant_prompts.prompt(message.language),
                    message.history,
                    message.text,
                    await assistant_server.openai_tools(mcp),
                    call,
                )
            except open_webui.OpenWebUIError as error:
                raise HTTPException(status_code=502, detail=error.detail) from error
            return assistant_chat.ChatReply(text=text)
        if not settings.home_assistant_chat:
            raise HTTPException(status_code=403, detail="home_assistant_chat_disabled")
        client = connected_client(request)
        try:
            return await assistant_chat.send(client, message)
        except (CommandError, NotConnectedError, TimeoutError) as error:
            raise HTTPException(status_code=502, detail=str(error)) from error

    @app.post("/api/assistant/chat/stream")
    async def post_assistant_stream(
        request: Request, message: assistant_chat.ChatMessage
    ) -> StreamingResponse:
        """Le volet Assistant du nouveau design : même message, avec l'écran regardé, et une
        réponse en lignes JSON (``delta``, ``reading``, puis ``done`` ou ``error``). Un modèle
        d'Open WebUI écrit au fil de l'eau et n'a que les outils qui lisent ; un agent de HA rend
        sa réponse d'un seul tenant. Mêmes refus que ``/chat`` avant le premier morceau."""
        state = request.app.state
        agent = message.agent_id or ""
        context = (
            await assistant_context.describe(state, message.context, message.language)
            if message.context is not None and not message.context_known
            else None
        )
        question, about, answer = await with_facts(state, message)
        events: AsyncIterator[dict[str, Any]]
        if answer is not None:
            events = assistant_chat.computed(answer, message.conversation_id)
        elif agent.startswith(open_webui.AGENT_PREFIX):
            setting = open_webui.load(state.database)
            if not setting.ready:
                raise HTTPException(status_code=503, detail="Open WebUI non configuré")
            mcp = state.mcp
            tools = await assistant_server.openai_tools(mcp, read_only=True)
            allowed = {tool["function"]["name"] for tool in tools}

            async def call(name: str, arguments: dict[str, Any]) -> str:
                if name not in allowed:  # demandé quand même : refusé, le modèle le lit
                    return json.dumps({"error": "read_only"})
                return await assistant_server.call_text(mcp, name, arguments)

            # L'écran précède la question, comme pour un agent de HA. Dans le message système, que
            # Qwen3 place avant les outils, un chiffre changé faisait relire tous les outils.
            events = open_webui.stream(
                setting,
                agent.removeprefix(open_webui.AGENT_PREFIX),
                assistant_prompts.read_only_prompt(message.language),
                question.history,
                f"{context}\n\n{question.text}" if context else question.text,
                tools,
                call,
            )
        else:
            if not settings.home_assistant_chat:
                raise HTTPException(status_code=403, detail="home_assistant_chat_disabled")
            client = connected_client(request)
            try:
                reply = await assistant_chat.send(client, question, context)
            except (CommandError, NotConnectedError, TimeoutError) as error:
                raise HTTPException(status_code=502, detail=str(error)) from error
            events = assistant_chat.whole(reply)
        return StreamingResponse(
            assistant_chat.lines(events, about),
            media_type="application/x-ndjson",
            # « no-transform », et l'en-tête de nginx : un intermédiaire ne retient pas la réponse.
            headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"},
        )

    @app.get("/api/home/proposals")
    async def proposals(request: Request, refresh: bool = False) -> HomeProposal:
        """Rôles proposés pour les entités, d'après le tableau Énergie et les registres de HA."""
        client = connected_client(request)
        snapshot = await client.refresh_snapshot() if refresh else client.snapshot
        found = propose(snapshot)
        for device in found.devices:
            if device.kind is DeviceKind.OTHER_LOAD:
                device.nature = natures.recognize(device.name)
        return found

    @app.get("/api/home/entities")
    def home_entities(request: Request) -> list[EntityChoice]:
        """Capteurs de HA qu'on peut lier à un équipement ajouté à la main, avec leurs rôles
        possibles (lot 2t.2) ; 503 sans HA connecté."""
        return sensor_choices(connected_client(request).snapshot)

    @app.get("/api/home/water-heater/{key}/learning")
    async def water_heater_learning(request: Request, key: str) -> heater_learning.HeaterLearning:
        """Durée et énergie de chauffe apprises selon la température de l'air, pour la fiche
        d'un chauffe-eau thermodynamique (issue 455, lot 2) ; 404 si ``key`` n'est pas un
        chauffe-eau. Sans aperçu possible : ``available`` faux et sa raison."""
        graph = request.app.state.graph
        model = home_model.load(graph)
        device = next((d for d in model.devices if d.key == key), None)
        if device is None or device.kind is not DeviceKind.WATER_HEATER:
            raise HTTPException(status_code=404, detail="not_a_water_heater")
        saved = configuration.effective(model, configuration.load(graph)).of(key)
        settings = saved.water_heater if saved is not None else None
        if settings is None or settings.type is not HeaterType.HEAT_PUMP:
            return heater_learning.HeaterLearning(available=False, reason="resistive")
        aggregator: Aggregator | None = request.app.state.aggregator
        appliance = next((a for a in journal.appliances(model) if a.key == key), None)
        if aggregator is None or appliance is None:
            return heater_learning.HeaterLearning(available=False, reason="no_history")
        zone = request.app.state.raw.zone
        now = datetime.now(UTC)
        today = now.astimezone(zone).date()

        def measured() -> list[Any]:
            cycle_journal = CycleJournal(
                request.app.state.database, request.app.state.raw, aggregator
            )
            cycle_journal.measured(appliance, today)  # les 30 derniers jours inscrits au besoin
            return cycle_journal.cycles(appliance, date(2000, 1, 1), today - timedelta(days=1))

        cycles = await asyncio.to_thread(measured)
        if not cycles:
            return heater_learning.HeaterLearning(available=False, reason="no_cycles")
        client: HomeAssistantClient | None = request.app.state.home_assistant
        source = "sensor" if settings.air_sensor else "open_meteo"
        try:
            hourly = await heater_learning.air_history(
                client, settings, cycles, now, open_meteo.fetch
            )
        except Exception:  # noqa: BLE001 — sonde illisible, HA déconnecté, Open-Meteo absent
            return heater_learning.HeaterLearning(
                available=False, reason="no_temperature", source=source
            )
        points = heater_learning.cycle_temperatures(cycles, hourly)
        if not points:
            return heater_learning.HeaterLearning(
                available=False, reason="no_temperature", source=source
            )
        found = heater_learning.summary(heater_learning.learn(points), source)
        if found.available and settings.air_sensor:
            # Le recalage de la prévision sur la sonde, tel que le calcul le fait (issue 464).
            try:
                outdoor = await heater_learning.outdoor_hourly(client, open_meteo.fetch)
            except Exception:  # noqa: BLE001 — sans position ni Open-Meteo : pas de recalage
                outdoor = {}
            air = heater_air.fit(hourly, outdoor, zone, now)
            found.air_fit = heater_air.summary(air) if air is not None else None
        return found

    @app.get("/api/home/temperature-sensors")
    def home_temperature_sensors(request: Request) -> list[EntityChoice]:
        """Capteurs de température de HA (sonde de l'air d'un chauffe-eau thermodynamique,
        issue 455) ; 503 sans HA connecté."""
        return temperature_choices(connected_client(request).snapshot)

    @app.get("/api/home/features")
    def home_features(request: Request) -> HomeFeatures:
        """Panneaux, batterie et nombre d'équipements placés de la maison enregistrée."""
        graph = request.app.state.graph
        home = home_model.load(graph)
        if not home.devices:
            return HomeFeatures(solar=True, battery=True, appliances=0)
        settings = configuration.effective(home, configuration.load(graph))
        return HomeFeatures(
            solar=has_production(home),
            battery=any(device.kind is DeviceKind.BATTERY for device in home.devices),
            appliances=sum(
                1
                for device in settings.devices
                if device.planned and device.behavior in configuration.CONSTRAINED
            ),
        )

    @app.get("/api/home")
    def get_home(request: Request) -> home_model.HomeModel:
        """Modèle de la maison validé (vide tant que rien n'a été validé)."""
        return home_model.load(request.app.state.graph)

    @app.put("/api/home")
    async def put_home(request: Request, model: home_model.HomeModel) -> home_model.HomeModel:
        """Enregistre le modèle de la maison. Les types propres et le type propre d'un équipement
        absents de la requête (formulaire qui ne les connaît pas) sont gardés ; 422 avec les
        anomalies du modèle."""
        before = home_model.load(request.app.state.graph)
        model = _keep_types(model, before)
        _save_home(request.app.state.graph, model)
        saved = home_model.load(request.app.state.graph)
        if _same_plan(before, saved):
            plan_changes.unchanged(request.scope)
        # Remis en « Autre consommation » par l'utilisateur : plus de proposition pour lui.
        precise = {d.key for d in before.devices if d.nature}
        back = {d.key for d in saved.devices if d.key in precise and natures.unspecified(d)}
        if back:
            natures.refuse(request.app.state.database, keys=back)
        # Équipement remplacé (autre capteur, donc autre clé) : ses réglages le suivent.
        configuration.follow_replaced(request.app.state.graph, before, saved)
        ingestor: Ingestor | None = request.app.state.ingestor
        if ingestor:
            await ingestor.reload(saved)  # l'ingestion suit aussitôt les entités retenues
        return saved

    @app.get("/api/home/natures")
    def get_natures(request: Request) -> natures.Proposals:
        """Types précis proposés d'après le nom des équipements ; rien n'est enregistré."""
        state = request.app.state
        return natures.propose(home_model.load(state.graph), natures.refusals(state.database))

    @app.post("/api/home/natures")
    def choose_natures(request: Request, wanted: natures.Choices) -> natures.Proposals:
        """Enregistre les types choisis ; les équipements laissés tels quels ne sont plus
        proposés."""
        state = request.app.state
        home = natures.apply(home_model.load(state.graph), wanted.choices)
        _save_home(state.graph, home)
        natures.refuse(state.database, keys={k for k, n in wanted.choices.items() if n is None})
        return natures.propose(home_model.load(state.graph), natures.refusals(state.database))

    @app.post("/api/home/natures/off")
    def stop_natures(request: Request) -> natures.Proposals:
        """« Ne plus proposer de types ». Ils restent à choisir dans la fiche d'un appareil."""
        natures.refuse(request.app.state.database, off=True)
        return natures.Proposals()

    @app.get("/api/home/types")
    def get_types(request: Request) -> DeviceTypes:
        """Types de la bibliothèque qui acceptent des sous-types, et types propres (lot 2t.1)."""
        saved = home_model.load(request.app.state.graph)
        library = [
            LibraryType(
                kind=kind,
                behaviors=list(configuration.BEHAVIORS[kind]),
                roles=list(home_model.EXPECTED_ROLES[kind]),
                subtypes=kind in home_model.TYPE_PARENTS,
            )
            for kind in DeviceKind
        ]
        return DeviceTypes(
            parents=list(home_model.TYPE_PARENTS),
            types=saved.types,
            library=library,
            words=natures.words(),
        )

    @app.post("/api/home/types")
    def create_type(request: Request, wanted: NewDeviceType) -> home_model.DeviceType:
        """Crée un type propre, sous-type d'un type de la bibliothèque ; 422 sinon."""
        graph = request.app.state.graph
        saved = home_model.load(graph)
        created = home_model.DeviceType(
            key=home_model.type_key(wanted.name, saved.types),
            name=wanted.name.strip(),
            parent=wanted.parent,
        )
        _save_home(graph, saved.model_copy(update={"types": [*saved.types, created]}))
        return created

    @app.patch("/api/home/types/{key}")
    def rename_type(request: Request, key: str, wanted: TypeName) -> home_model.DeviceType:
        """Renomme un type propre (sa clé ne change pas) ; 404 s'il n'existe pas."""
        graph = request.app.state.graph
        saved = home_model.load(graph)
        if not any(t.key == key for t in saved.types):
            raise HTTPException(status_code=404, detail="Type inconnu")
        types = [
            t.model_copy(update={"name": wanted.name.strip()}) if t.key == key else t
            for t in saved.types
        ]
        _save_home(graph, saved.model_copy(update={"types": types}))
        return next(t for t in types if t.key == key)

    @app.delete("/api/home/types/{key}", status_code=204)
    def delete_type(request: Request, key: str) -> None:
        """Supprime un type propre ; 404 s'il n'existe pas, 409 si un équipement l'a."""
        graph = request.app.state.graph
        saved = home_model.load(graph)
        if not any(t.key == key for t in saved.types):
            raise HTTPException(status_code=404, detail="Type inconnu")
        users = [d.key for d in saved.devices if d.custom_type == key]
        if users:
            raise HTTPException(status_code=409, detail={"code": "type_in_use", "devices": users})
        types = [t for t in saved.types if t.key != key]
        _save_home(graph, saved.model_copy(update={"types": types}))

    @app.get("/api/configuration")
    def get_configuration(request: Request) -> configuration.Configuration:
        """Réglages de chaque équipement du modèle de la maison (``default`` : rien d'enregistré,
        réglages par défaut de son type)."""
        graph = request.app.state.graph
        return configuration.effective(home_model.load(graph), configuration.load(graph))

    @app.get("/api/configuration/tariff-proposal")
    def tariff_proposal(request: Request) -> Tariff | None:
        """Tarif proposé d'après les prix du tableau Énergie de HA (``null`` sans prix déclaré) ;
        503 sans HA connecté."""
        client = connected_client(request)
        grid = energy_sources(client.energy_preferences).grid
        return propose_tariff(
            grid.import_price,
            grid.import_price_entity,
            grid.export_price,
            grid.export_price_entity,
        )

    @app.get("/api/configuration/holidays")
    def holidays(request: Request, country: str | None = None) -> HolidayChoices:
        """Pays et régions des jours fériés (comptés comme un dimanche dans les plages) ; pays
        par défaut : celui de Home Assistant, s'il est connecté."""
        client: HomeAssistantClient | None = request.app.state.home_assistant
        default = client.snapshot.config.get("country") if client is not None else None
        return holiday_choices(country, default)

    @app.post("/api/configuration/tariff-preview")
    def preview_tariff(request: Request, tariff: Tariff) -> TariffPreview:
        """Prix heure par heure d'un tarif en cours de saisie (non enregistré), pour l'aperçu
        de l'éditeur ; les prix liés à une entité prennent son dernier état connu de HA."""
        zone = request.app.state.raw.zone
        today = datetime.now(UTC).astimezone(zone).date()
        client: HomeAssistantClient | None = request.app.state.home_assistant
        states = list(client.snapshot.states.values()) if client is not None else []
        context = tariff_context(tariff, states, today, zone) if states else TariffContext()
        return tariff_preview(tariff, today, context)

    @app.get("/api/configuration/task-rules-proposal")
    async def task_rules_proposal(request: Request) -> list[TaskRules]:
        """Règles reprises des descriptions JSON des tâches de la liste de HA (récurrence,
        « démarre après »), à valider dans l'onglet Maison ; 503 sans HA connecté."""
        client = connected_client(request)
        settings = load_planning_settings(request.app.state.database)
        due, waiting = await read_tasks(client, settings.todo_entity)
        return rules_from_tasks([*due, *waiting], home_model.load(request.app.state.graph))

    @app.post("/api/configuration/validate")
    def validate_configuration(
        request: Request, proposed: configuration.Configuration
    ) -> ConfigurationCheck:
        """Anomalies d'une configuration, sans l'enregistrer."""
        home = home_model.load(request.app.state.graph)
        return ConfigurationCheck(issues=configuration.validate(home, proposed))

    @app.get("/api/profiles")
    def list_profiles() -> list[dict[str, str]]:
        """Profils d'exemple (lot 3.8) : nom et description."""
        return [
            {"name": name, "description": profiles.document(name)["description"]}
            for name in profiles.names()
        ]

    @app.get("/api/profiles/{name}")
    def get_profile(name: str) -> dict[str, Any]:
        """Fichier d'un profil d'exemple, à importer (``/api/configuration/import``)."""
        try:
            return profiles.document(name)
        except KeyError:
            raise HTTPException(status_code=404, detail="Profil inconnu") from None

    @app.get("/api/configuration/export")
    def export_home(request: Request) -> JSONResponse:
        """Modèle de la maison et configuration en un fichier JSON versionné (lot 3.8)."""
        graph = request.app.state.graph
        found = exchange.export(home_model.load(graph), configuration.load(graph))
        return JSONResponse(
            found.model_dump(mode="json"),
            headers={"Content-Disposition": 'attachment; filename="wattslot-home.json"'},
        )

    @app.get("/api/configuration/export.ttl")
    def export_turtle(request: Request) -> Response:
        """Graphes de la maison et de sa configuration en Turtle, pour l'ontologie."""
        graph = request.app.state.graph
        body = graph.turtle(GRAPH_HOME) + b"\n" + graph.turtle(GRAPH_CONFIGURATION)
        return Response(
            body,
            media_type="text/turtle",
            headers={"Content-Disposition": 'attachment; filename="wattslot-home.ttl"'},
        )

    @app.post("/api/configuration/import")
    async def import_home(
        request: Request, document: Annotated[Any, Body()], dry_run: bool = False
    ) -> exchange.ImportCheck:
        """Vérifie le fichier ; sans ``dry_run`` et sans anomalie, remplace le modèle de la maison
        et la configuration. 422 avec les anomalies sinon."""
        client: HomeAssistantClient | None = request.app.state.home_assistant
        connected = client is not None and client.status.state is ConnectionState.CONNECTED
        known = list(client.snapshot.states) if client is not None and connected else None
        found, result = exchange.check(document, known)
        if found is None:
            if dry_run:
                return result
            raise HTTPException(status_code=422, detail=result.model_dump(mode="json"))
        if dry_run:
            return result
        graph = request.app.state.graph
        home_model.save(graph, found.home)
        configuration.save(graph, found.configuration)
        ingestor: Ingestor | None = request.app.state.ingestor
        if ingestor:
            await ingestor.reload(home_model.load(graph))
        return result.model_copy(update={"applied": True})

    @app.put("/api/configuration")
    def put_configuration(
        request: Request, proposed: configuration.Configuration
    ) -> configuration.Configuration:
        """Enregistre la configuration ; 422 avec les anomalies si elle n'est pas valide."""
        graph = request.app.state.graph
        home = home_model.load(graph)
        issues = configuration.validate(home, proposed)
        if issues:
            raise HTTPException(status_code=422, detail=[i.model_dump() for i in issues])
        configuration.save(graph, proposed)
        return configuration.effective(home, configuration.load(graph))

    def template_of(key: str) -> templates.Template:
        try:
            return templates.load(key)
        except KeyError:
            raise HTTPException(status_code=404, detail="Modèle inconnu") from None

    @app.get("/api/templates")
    def get_templates(request: Request) -> list[TemplateSummary]:
        """Modèles prêts à l'emploi (lot 4.3), avec les équipements de la maison que chacun
        réglerait ; le modèle Tempo d'abord si HA a une entité Tempo."""
        graph = request.app.state.graph
        home = home_model.load(graph)
        client: HomeAssistantClient | None = request.app.state.home_assistant
        tempo = client is not None and any("tempo" in e for e in client.snapshot.states)
        found = [
            TemplateSummary(
                key=t.key,
                name=t.name,
                description=t.description,
                tariff_kind=t.tariff.kind.value,
                devices=[d.key for d in home.devices if templates.device_settings(t, home, d)],
            )
            for t in templates.all_templates()
        ]
        return sorted(found, key=lambda t: not (tempo and t.key == "tempo"))

    @app.get("/api/templates/{key}/entities")
    def template_entities(request: Request, key: str) -> list[templates.DayEntity]:
        """Entités de HA qui peuvent donner le jour annoncé du modèle (Tempo, EJP), pour les
        premiers pas ; vide pour un autre tarif ou sans HA."""
        template = template_of(key)
        client: HomeAssistantClient | None = request.app.state.home_assistant
        states = client.snapshot.states if client is not None else {}
        return templates.day_entities(template, states)

    @app.post("/api/templates/{key}/preview")
    def preview_template(
        request: Request, key: str, entities: TariffEntities | None = None
    ) -> Preview:
        """Ce que le modèle changerait, sans rien enregistrer ; ``issues`` non vide s'il
        manque quelque chose (entité de la couleur Tempo, du prix dynamique)."""
        graph = request.app.state.graph
        return templates.preview(
            template_of(key), home_model.load(graph), configuration.load(graph), entities
        )

    @app.post("/api/templates/{key}/apply")
    def apply_template(
        request: Request, key: str, entities: TariffEntities | None = None
    ) -> configuration.Configuration:
        """Applique le modèle à la configuration ; 422 avec les anomalies sinon."""
        graph = request.app.state.graph
        home = home_model.load(graph)
        result = templates.apply(template_of(key), home, configuration.load(graph), entities)
        issues = configuration.validate(home, result)
        if issues:
            raise HTTPException(status_code=422, detail=[i.model_dump() for i in issues])
        configuration.save(graph, result)
        return configuration.effective(home, configuration.load(graph))

    @app.get("/api/ingestion")
    def ingestion(request: Request) -> IngestionStatus:
        """État de l'ingestion : entités suivies, derniers relevés, écritures."""
        ingestor: Ingestor | None = request.app.state.ingestor
        if ingestor is None:
            return IngestionStatus(running=False, entities=[], received=0, written=0, pending=0)
        return ingestor.status()

    @app.get("/api/aggregation")
    def aggregation(request: Request) -> AggregationStatus:
        """État de l'agrégation : périodes calculées, agrégats écrits, dernière erreur."""
        aggregator: Aggregator | None = request.app.state.aggregator
        return aggregator.status() if aggregator else AggregationStatus(running=False)

    @app.get("/api/planning/history")
    async def planning_history(request: Request, day: date | None = None) -> PlanningHistory:
        """Entrées du calcul tirées de l'historique, pour un jour (aujourd'hui par défaut) :
        ligne de base, meilleure production, historique récent (comparaison avec la v1)."""
        aggregator: Aggregator | None = request.app.state.aggregator
        if aggregator is None:
            raise HTTPException(status_code=503, detail="Agrégation inactive (HA non configuré)")
        zone = request.app.state.raw.zone
        today = datetime.now(UTC).astimezone(zone).date()
        model = home_model.load(request.app.state.graph)

        def compute() -> PlanningHistory:
            cycle_journal = CycleJournal(
                request.app.state.database, request.app.state.raw, aggregator
            )
            profiles = {}
            for appliance in journal.appliances(model):
                profile = cycle_journal.profile(appliance, today)
                measured = cycle_journal.measured(appliance, today)
                profiles[appliance.name] = journal.profile_summary(profile) | {
                    "sources": cycle_journal.sources(appliance, today),
                    "measured": journal.cycles_summary(measured, profile, zone),
                }
            return PlanningHistory(
                day=day or today,
                baseline_kwh=past.baseline(model, aggregator, day or today, today, zone),
                best_production=past.best_production(model, aggregator, today, zone),
                recent_history=past.recent_history(model, aggregator, today, zone),
                battery_efficiencies=past.battery_efficiencies(model, aggregator, today, zone),
                cycle_profiles=profiles,
                real_cycles=journal.real_cycles(
                    model, request.app.state.raw, datetime.now(UTC), journal=cycle_journal
                ),
            )

        return await asyncio.to_thread(compute)

    @app.get("/api/settings/planning")
    def get_planning_settings(request: Request) -> PlanningSettings:
        """Réglages du calcul : objectif, liste de tâches, entités de prévision de repli,
        puissances de la batterie."""
        return load_planning_settings(request.app.state.database)

    @app.get("/api/settings/choices")
    async def get_settings_choices(request: Request) -> SettingsChoices:
        """Choix proposés par le formulaire des réglages (lot 4.2) : listes de tâches, services
        de notification, entités de prévision de repli ; listes vides sans HA connecté."""
        return await settings_choices(request.app.state.home_assistant)

    @app.put("/api/settings/planning")
    def put_planning_settings(request: Request, settings: PlanningSettings) -> PlanningSettings:
        save_planning_settings(request.app.state.database, settings)
        saved = load_planning_settings(request.app.state.database)
        ingestor: Ingestor | None = request.app.state.ingestor
        if ingestor:
            anyio.from_thread.run(ingestor.follow_weather, saved.weather_entity)
        return saved

    @app.get("/api/settings/currency")
    def get_currency() -> currency.CurrencyState:
        """Devise de la maison (lot 7.3) : réglage, devise de HA, devise retenue."""
        return currency.state()

    @app.put("/api/settings/currency")
    def put_currency(request: Request, setting: currency.CurrencySetting) -> currency.CurrencyState:
        currency.save(request.app.state.database, setting)
        return currency.state()

    @app.get("/api/planning/input")
    async def planning_input(request: Request, day: date | None = None) -> dict[str, Any]:
        """Entrée du calcul assemblée pour un jour (aujourd'hui par défaut), au format de la v1 :
        comparaison croisée avec les entrées capturées de la v1."""
        client = connected_client(request)
        aggregator: Aggregator | None = request.app.state.aggregator
        if aggregator is None:
            raise HTTPException(status_code=503, detail="Agrégation inactive")
        state = request.app.state
        now = datetime.now(UTC)
        target = day or now.astimezone(state.raw.zone).date()
        cycle_journal = CycleJournal(state.database, state.raw, aggregator)
        settings_now = configuration.load(state.graph)
        model_now = home_model.load(state.graph)
        try:
            data = await build_input(
                target,
                now,
                client,
                model_now,
                aggregator,
                state.raw,
                cycle_journal,
                load_planning_settings(state.database),
                forecasts=Forecasts(
                    client,
                    state.raw.zone,
                    load_planning_settings(state.database),
                    open_meteo.fallback_for(state.database, settings_now, client),
                    has_production(model_now),
                ),
                configuration=settings_now,
                database=state.database,
                change=await unmetered_history.change_of(state, target),
            )
        except ForecastUnavailable as exc:
            raise HTTPException(
                status_code=409, detail=f"Aucune prévision solaire pour le {exc}"
            ) from exc
        return to_v1(data)

    @app.post("/api/planning/run")
    async def planning_run(request: Request) -> RunReport:
        """Calcule le plan du jour, puis demain et l'horizon (un calcul à la fois)."""
        connected_client(request)
        state = request.app.state
        if state.aggregator is None:
            raise HTTPException(status_code=503, detail="Agrégation inactive")
        asked = datetime.now(UTC)
        async with state.planning_lock:
            if (done := _run_since(state, asked)) is not None:
                return done
            try:
                return await _calculated(state)
            except ForecastUnavailable as exc:
                raise HTTPException(
                    status_code=409, detail=f"Aucune prévision solaire pour le {exc}"
                ) from exc

    @app.get("/api/planning/progress")
    async def planning_progress(request: Request) -> Progress:
        """Un calcul tourne-t-il, d'où qu'il vienne : relu souvent par l'en-tête."""
        recalculation: Recalculation = request.app.state.recalculation
        return recalculation.progress()

    @app.post("/api/planning/pending/compute")
    async def planning_compute_pending(request: Request) -> Progress:
        """« Calculer maintenant », « Réessayer », ou l'écran des demandes quitté : les changements
        regroupés se calculent sans attendre."""
        recalculation: Recalculation = request.app.state.recalculation
        recalculation.release()
        return recalculation.progress()

    @app.post("/api/planning/pending/keep")
    async def planning_keep_pending(request: Request) -> Progress:
        """L'utilisateur planifie encore : le calcul regroupé attend une nouvelle pause."""
        recalculation: Recalculation = request.app.state.recalculation
        recalculation.keep()
        return recalculation.progress()

    @app.post("/api/planning/outcome/seen")
    async def planning_outcome_seen(request: Request, seen: SeenRequests) -> Progress:
        """Le résultat de ces demandes a été ouvert."""
        recalculation: Recalculation = request.app.state.recalculation
        await recalculation.seen(seen.requests, seen.runs)
        return recalculation.progress()

    @app.get("/api/planning/settled")
    async def planning_settled(request: Request) -> Progress:
        """Répond quand le planning tient compte de ce qui se calcule sans attendre. Échec : 503
        sans Home Assistant, 409 sans prévision solaire, 500 sinon."""
        recalculation: Recalculation = request.app.state.recalculation
        error = await recalculation.settled()
        if error is not None:
            codes = {CONNECTION: 503, "no_forecast": 409}
            raise HTTPException(status_code=codes.get(error, 500), detail=error)
        return recalculation.progress()

    def _run_since(state: Any, asked: datetime) -> RunReport | None:
        """Calcul commencé après cette demande, pendant qu'elle attendait son tour (deux
        navigateurs, ou l'échéance automatique) : il a déjà tout lu, inutile de recommencer. Un
        calcul commencé avant ne compte pas : il peut ignorer un réglage changé entre-temps."""
        scheduler: PlanningScheduler | None = getattr(state, "scheduler", None)
        if scheduler is None:
            return None
        status = scheduler.status()
        if status.last_success_at is None or status.last_success_at < asked:
            return None
        return None if status.last_error_code else status.last_report

    @app.post("/api/planning/actual")
    async def planning_actual(request: Request) -> dict[str, Any]:
        """Bouton « Rafraîchir » : données réelles du jour relues sur le brut, gardées dans le
        plan du jour. Si ce plan porte encore sur la veille, calcul complet (bascule)."""
        state = request.app.state
        if state.aggregator is None:
            raise HTTPException(status_code=503, detail="Agrégation inactive")
        model = home_model.load(state.graph)
        asked = datetime.now(UTC)
        async with state.planning_lock:
            # Relu pendant l'attente (calcul, relecture automatique, autre navigateur) : la même
            # réponse, sans relire.
            kept = PlanStore(state.database).load("today")
            read_at = freshness.last_run(kept).actual_updated_at
            if kept is not None and read_at is not None and read_at >= asked:
                return kept.content.get("donnees_reelles_cache") or {}
            now = datetime.now(UTC)
            found = await asyncio.to_thread(
                refresh_actual,
                model,
                state.raw,
                state.database,
                now,
                configuration.load(state.graph),
                reader=state.aggregator,
            )
            if found is not None:
                return found
            try:
                await _calculated(state)
            except ForecastUnavailable as exc:
                raise HTTPException(
                    status_code=409, detail=f"Aucune prévision solaire pour le {exc}"
                ) from exc
        plan = stored_plan(state.database, "today")
        return (plan or {}).get("donnees_reelles_cache") or {}

    @app.post("/api/planning/notify")
    async def planning_notify(request: Request) -> dict[str, str]:
        """Notification d'essai de la recommandation du plan du jour (gardée pour l'interface
        d'avant le lot 5.6). 409 sans service choisi (« no_notify_service ») ni plan du jour
        (« no_plan ») : codes traduits par l'interface."""
        sent = await _test_notification(request, "recommendation")
        return {"service": sent.service, "message": sent.message}

    @app.get("/api/settings/notifications")
    def get_notification_settings(request: Request) -> notifications.NotificationSettings:
        """Notifications activables (lot 5.6) : appareil commun, langue, et pour chacune
        activation, appareil, heures de silence ; la recommandation a aussi son rythme."""
        return notifications.load(request.app.state.database)

    @app.put("/api/settings/notifications")
    def put_notification_settings(
        request: Request, settings: notifications.NotificationSettings
    ) -> notifications.NotificationSettings:
        notifications.save(request.app.state.database, settings)
        return notifications.load(request.app.state.database)

    @app.get("/api/settings/sleep")
    def get_sleep_hours(request: Request) -> notifications.SleepHours:
        """Heures de sommeil, à l'heure de la maison (note 44) : le silence des notifications qui
        les suivent (``follows_sleep`` de chacune) et la lumière de la maison dessinée."""
        return notifications.load_sleep(request.app.state.database)

    @app.put("/api/settings/sleep")
    def put_sleep_hours(
        request: Request,
        sleep: Annotated[notifications.SleepHours, Body()],
        follows: Annotated[dict[notifications.Kind, bool] | None, Body()] = None,
    ) -> notifications.SleepHours:
        """Change les heures et, avec ``follows``, le choix des notifications données ; les
        autres gardent le leur."""
        notifications.save_sleep(request.app.state.database, sleep, follows)
        return notifications.load_sleep(request.app.state.database)

    @app.post("/api/notifications/{kind}/test")
    async def notification_test(request: Request, kind: notifications.Kind) -> notifications.Sent:
        """Envoi d'essai d'une notification, tout de suite, sans heures de silence ni rythme."""
        return await _test_notification(request, kind)

    async def _test_notification(request: Request, kind: notifications.Kind) -> notifications.Sent:
        client = connected_client(request)
        try:
            return await notifications.send_test(
                client,
                request.app.state.database,
                kind,
                zone=request.app.state.raw.zone,
                week_of=lambda lang: views_routes.week_view_of(request.app.state, lang),
                alerts_of=lambda lang, sample: resource_alerts(request.app.state, lang, sample),
                unusual_of=lambda since: _unusual_cycles(request.app.state, since),
            )
        except LookupError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.get("/api/forecast/comparison")
    async def forecast_comparison(request: Request) -> open_meteo.Comparison:
        """Prévision Open-Meteo des 7 derniers jours comparée à la production mesurée (lot 4.4) ;
        ``available`` faux sans panneaux décrits, sans position de HA ou sans réponse."""
        state = request.app.state
        settings_now = configuration.load(state.graph)
        if not open_meteo.installations(settings_now):
            return open_meteo.Comparison(available=False, reason="no_panels")
        source = open_meteo.fallback_for(state.database, settings_now, state.home_assistant)
        if source is None or state.aggregator is None:
            return open_meteo.Comparison(available=False, reason="no_position")
        today = datetime.now(UTC).astimezone(state.raw.zone).date()
        model = home_model.load(state.graph)
        return await open_meteo.compare(source, model, state.aggregator, today, state.raw.zone)

    @app.get("/api/planning/status")
    def planning_status(request: Request) -> SchedulerStatus:
        """Planificateur des calculs : prochain calcul, dernier bilan, dernière erreur."""
        scheduler: PlanningScheduler | None = request.app.state.scheduler
        if scheduler is None:
            return SchedulerStatus(running=False, enabled=False)
        return scheduler.status()

    @app.get("/api/planning/last-run")
    def planning_last_run(request: Request) -> freshness.LastRun:
        """Dernier calcul du plan du jour (heure, à la main ou automatique) et dernière relecture
        des données réelles, pour les boutons de l'ancienne interface."""
        return freshness.last_run(PlanStore(request.app.state.database).load("today"))

    @app.get("/api/planning/plan")
    def planning_plan(
        request: Request, view: str = Query("today", pattern="^(today|yesterday|tomorrow|horizon)$")
    ) -> dict[str, Any]:
        """Plan gardé en base, au format de la v1 : ``today``, ``yesterday``, ``tomorrow``,
        ``horizon``."""
        assert view in PLAN_KINDS
        found = stored_plan(request.app.state.database, view)
        if found is None:
            raise HTTPException(status_code=404, detail="Aucun plan calculé")
        return found

    @app.get("/api/aggregates")
    def aggregates(
        request: Request,
        entity_id: str,
        start: datetime,
        end: datetime | None = None,
        period: str = Query("PT1H", pattern="^(PT15M|PT1H)$"),
    ) -> list[Aggregate]:
        """Agrégats d'une entité suivie, de ``start`` à ``end`` (un jour par défaut)."""
        if start.tzinfo is None or (end is not None and end.tzinfo is None):
            raise HTTPException(status_code=422, detail="Heures avec fuseau attendues")
        aggregator: Aggregator | None = request.app.state.aggregator
        if aggregator is None or period not in PERIODS:
            return []
        return aggregator.read(entity_id, period, start, end or start + timedelta(days=1))

    @app.get("/api/setup")
    async def get_setup(request: Request) -> Setup:
        """Mise en route (lot 4.1) : étapes vers un premier plan, avec leur état."""
        state = request.app.state
        return await setup_status(
            state.home_assistant, state.graph, state.database, state.aggregator, state.raw.zone
        )

    @app.get("/api/diagnostic")
    async def get_diagnostic(request: Request) -> Diagnostic:
        """Tout l'état de l'application en une réponse : la page de diagnostic."""
        state = request.app.state
        return await asyncio.to_thread(
            diagnostic,
            state.home_assistant,
            state.ingestor,
            state.raw,
            state.aggregator,
            state.maintenance,
            state.scheduler,
            getattr(state, "resources", None),
        )

    @app.get("/api/diagnostic/resources")
    async def get_resources(request: Request) -> Resources:
        """Processeur, mémoire et disque de l'application, lus sans le reste du diagnostic."""
        monitor: ResourceMonitor | None = getattr(request.app.state, "resources", None)
        if monitor is None:
            return Resources()
        return await asyncio.to_thread(monitor.snapshot)

    @app.get("/api/diagnostic/resources/history")
    def get_resources_history(request: Request) -> list[ResourcePoint]:
        """Courbes des dernières 24 h, un point par minute : processeur, mémoire, espace libre."""
        monitor: ResourceMonitor | None = getattr(request.app.state, "resources", None)
        return monitor.history() if monitor is not None else []

    @app.get("/api/diagnostic/resources/hours")
    def get_resources_hours(
        request: Request, days: Annotated[int, Query(ge=1, le=30)] = 30
    ) -> list[ResourceHour]:
        """Résumés horaires des ressources gardés en base (30 jours au plus) : charge moyenne et
        plus haute, mémoire la plus basse, moyenne et plus haute, espace libre le plus bas."""
        monitor: ResourceMonitor | None = getattr(request.app.state, "resources", None)
        return monitor.hours(days) if monitor is not None else []

    async def current_problems(request: Request) -> tuple[Diagnostic, list[Problem]]:
        return await current_problems_of(request.app.state)

    async def current_problems_of(state: Any) -> tuple[Diagnostic, list[Problem]]:
        found = await asyncio.to_thread(
            diagnostic,
            state.home_assistant,
            state.ingestor,
            state.raw,
            state.aggregator,
            state.maintenance,
            state.scheduler,
            getattr(state, "resources", None),
        )
        setup = await setup_status(
            state.home_assistant, state.graph, state.database, state.aggregator, state.raw.zone
        )
        home = home_model.load(state.graph)
        problems = collect(
            setup, found, home, configuration.load(state.graph), state.home_assistant
        )
        return found, problems

    async def resource_alerts(state: Any, lang: str, sample: bool) -> list[Candidate]:
        """Alertes de ressources du moment, en phrases (problème puis geste), pour les
        notifications ; une par code et par jour. Avec ``sample``, un exemple s'il n'y en a
        aucune (envoi d'essai)."""
        _, problems = await current_problems_of(state)
        found = [p for p in problems if p.code in RESOURCE_ALERTS]
        if not found and sample:
            found = [Problem(code="disk_low", severity=Severity.WATCH, params=SAMPLE_ALERT)]
        day = datetime.now(state.raw.zone).date().isoformat()
        texts = explain_catalog(lang)
        return [
            Candidate(
                key=p.code,
                day=day,
                message=" ".join(
                    part
                    for part in (
                        problem_text(p.code, p.params, lang),
                        texts.get(f"problem.action.{p.code}", ""),
                    )
                    if part
                ),
            )
            for p in found
        ]

    @app.get("/api/diagnostic/problems")
    async def get_problems(request: Request, refresh: bool = False) -> list[Problem]:
        """Ce qui ne va pas (lot 4.8), les plus graves d'abord, avec le geste à faire.
        ``refresh`` (« Vérifier à nouveau ») relit d'abord les états de HA : leur
        ``last_reported`` dit si un capteur à valeur stable donne encore signe de vie."""
        client: HomeAssistantClient | None = request.app.state.home_assistant
        if refresh and client is not None and client.status.state is ConnectionState.CONNECTED:
            try:
                await client.refresh_snapshot()
            except (CommandError, NotConnectedError, TimeoutError) as error:
                logger.warning("Relecture des états de HA impossible : %s", error)
        return (await current_problems(request))[1]

    @app.get("/api/diagnostic/report")
    async def get_report(request: Request) -> dict[str, Any]:
        """Rapport anonymisé à joindre à un ticket (lot 4.8) : ni identifiant d'entité, ni nom
        d'équipement, ni position."""
        state = request.app.state
        found, problems = await current_problems(request)
        client: HomeAssistantClient | None = state.home_assistant
        return report.build(
            mode=settings.mode.value,
            ha_version=client.status.version if client else None,
            ha_state=(client.status.state if client else ConnectionState.NOT_CONFIGURED).value,
            diagnostic=found,
            problems=problems,
            home=home_model.load(state.graph),
            saved=configuration.load(state.graph),
            settings=load_planning_settings(state.database),
            resource_hours=state.resources.hours(report.REPORT_DAYS)
            if getattr(state, "resources", None) is not None
            else [],
            runs=run_log.recent(state.database, report.REPORT_DAYS),
            notifications=notifications.load(state.database),
        )

    def requestable(request: Request) -> list[RequestableDevice]:
        return [
            RequestableDevice(key=a.key, name=a.name, placeable=known)
            for a, known in user_requests.requestable(request.app.state)
        ]

    @app.get("/api/requests/devices")
    def request_devices(request: Request) -> list[RequestableDevice]:
        """Équipements qu'on peut demander (lot 4.5) : cycles à démarrer et besoins d'énergie."""
        return requestable(request)

    @app.get("/api/weather")
    def get_weather(request: Request) -> weather.WeatherForecast | None:
        """Météo de HA lue au dernier calcul (issue 454) : temps et températures par heure et par
        jour ; null sans entité météo choisie, ou avant le premier calcul du jour."""
        today = datetime.now(UTC).astimezone(request.app.state.raw.zone).date()
        plan = PlanStore(request.app.state.database).load("today")
        return weather.stored(plan.content) if plan and plan.day == today else None

    @app.get("/api/requests")
    def get_requests(request: Request) -> list[user_requests.UserRequest]:
        """Demandes ouvertes, puis celles closes depuis 7 jours ; une demande ouverte dit le
        jour où elle tourne, et, placée dans le plan du jour, son cycle et s'il a été déclaré
        lancé ; placée demain, son départ dans le plan de demain."""
        return _listed_requests(request.app.state, datetime.now(UTC))

    @app.post("/api/requests")
    def post_request(request: Request, asked: NewRequest) -> user_requests.UserRequest:
        """Demande pour un équipement ; une demande déjà ouverte pour lui, pas encore lancée,
        change de date et d'heure limite, sauf ``another`` (un cycle de plus le même jour).
        422 pour un équipement
        qu'on ne peut pas demander, ou dont le cycle n'est pas connu."""
        devices = {d.key: d for d in requestable(request)}
        if asked.device not in devices:
            raise HTTPException(status_code=422, detail="device_not_requestable")
        if not devices[asked.device].placeable:
            raise HTTPException(status_code=422, detail="device_cycle_unknown")
        found = user_requests.ask(
            request.app.state.database,
            asked.device,
            asked.latest,
            datetime.now(UTC),
            asked.another,
            asked.finish_hour,
            asked.flexible,
        )
        plan_changes.asks(request.scope, found.id)
        return found

    @app.put("/api/requests/{request_id}")
    def change_request(
        request: Request, request_id: int, dates: RequestDates
    ) -> user_requests.UserRequest:
        """« Modifier la demande » : cette demande-là, et aucune autre du même appareil ; 404
        inconnue, 409 close ou déjà lancée."""
        database = request.app.state.database
        found = user_requests.change(
            database, request_id, dates.latest, dates.finish_hour, dates.flexible
        )
        if found is None:
            if user_requests.get(database, request_id) is None:
                raise HTTPException(status_code=404, detail="Demande inconnue")
            raise HTTPException(status_code=409, detail="request_not_changeable")
        plan_changes.asks(request.scope, found.id)
        return found

    def close_request(
        request: Request, request_id: int, status: user_requests.Status
    ) -> user_requests.UserRequest:
        now = datetime.now(UTC)
        before = user_requests.get(request.app.state.database, request_id)
        found = user_requests.close(request.app.state.database, request_id, status, now)
        # Sa déclaration « C'est lancé » et l'annulation de sa planification ne valent pas pour
        # la demande suivante de l'appareil. Faite, l'instant déclaré reste : il sépare ses
        # cycles enchaînés dans les mesures.
        uid = f"{user_requests.UID_PREFIX}{request_id}"
        declared.forget_request(
            request.app.state.database, uid, keep_moment=status is user_requests.Status.DONE
        )
        cancelled.forget_request(request.app.state.database, uid)
        choices.forget_request(request.app.state.database, uid)
        if found is None:
            raise HTTPException(status_code=404, detail="Demande inconnue")
        plan_changes.drops(request.scope, request_id)
        if status is not user_requests.Status.DONE or before is None:
            return found
        # « Fait » : l'appareil a fini, sans attendre la fin de la pause. Répété, le premier
        # instant reste ; une demande déjà annulée n'en a pas.
        home = home_model.load(request.app.state.graph)
        name = next((d.name for d in home.devices if d.key == found.device), None)
        if name is None or found.status is not user_requests.Status.DONE:
            return found
        if before.status is user_requests.Status.OPEN:
            today = now.astimezone(request.app.state.raw.zone).date()
            end = ended.End(request=uid, device=name, at=now)
            ended.record(request.app.state.database, today, end)
        still = ended.drawing_of(request.app.state, now)(name)
        return found.model_copy(update={"still_w": still})

    @app.post("/api/requests/{request_id}/done")
    def request_done(request: Request, request_id: int) -> user_requests.UserRequest:
        """« Fait » : clôt la demande et confirme la fin du cycle ; ``still_w`` si l'appareil
        consomme encore. Aucune commande ne lui est envoyée."""
        return close_request(request, request_id, user_requests.Status.DONE)

    @app.delete("/api/requests/{request_id}")
    def cancel_request(request: Request, request_id: int) -> user_requests.UserRequest:
        return close_request(request, request_id, user_requests.Status.CANCELLED)

    @app.get("/api/settings/retention")
    def get_retention(request: Request) -> Retention:
        """Durées de conservation (jours) : brut, quarts d'heure, heures (sans limite : null)."""
        return load_retention(request.app.state.database)

    @app.put("/api/settings/retention")
    def put_retention(request: Request, retention: Retention) -> Retention:
        """Appliquées à la prochaine maintenance."""
        save_retention(request.app.state.database, retention)
        return load_retention(request.app.state.database)

    @app.get("/api/settings/maintenance")
    def get_maintenance_schedule(request: Request) -> MaintenanceSchedule:
        """Heure de la maintenance de nuit (heure de la maison)."""
        return load_schedule(request.app.state.database)

    @app.put("/api/settings/maintenance")
    def put_maintenance_schedule(
        request: Request, schedule: MaintenanceSchedule
    ) -> MaintenanceSchedule:
        """Change l'heure de la maintenance de nuit ; vaut dès la nuit qui vient."""
        save_schedule(request.app.state.database, schedule)
        return load_schedule(request.app.state.database)

    @app.get("/api/maintenance")
    def maintenance_status(request: Request) -> MaintenanceStatus:
        """Maintenance nocturne : prochaine exécution, dernier bilan, volumes sur disque."""
        maintenance: Maintenance | None = request.app.state.maintenance
        if maintenance is None:
            raise HTTPException(status_code=503, detail="Maintenance inactive (HA non configuré)")
        return maintenance.status()

    @app.post("/api/maintenance/run")
    async def run_maintenance(request: Request) -> MaintenanceRun:
        """Lance la maintenance tout de suite (attend sa fin)."""
        maintenance: Maintenance | None = request.app.state.maintenance
        if maintenance is None:
            raise HTTPException(status_code=503, detail="Maintenance inactive (HA non configuré)")
        return await maintenance.run()

    # --- Sauvegarde à chaud de l'extension (lot 6t.3, ``backup.py``) -----------------------

    def local_only(request: Request) -> None:
        """Commandes ``backup_pre`` et ``backup_post``, lancées dans le conteneur : refusées à
        toute autre adresse, ingress compris."""
        if request.client is None or request.client.host not in backup.LOCAL_ADDRESSES:
            raise HTTPException(status_code=403, detail="Réservé à la machine elle-même")

    @app.post("/api/backup/prepare", dependencies=[Depends(local_only)])
    async def backup_prepare(request: Request) -> dict[str, str]:
        """Fige une copie de la base et du graphe dans ``backup/`` (avant la copie de HA)."""
        state = request.app.state
        target = await asyncio.to_thread(
            backup.prepare, settings.data_dir, state.database, state.graph
        )
        logger.info("Sauvegarde : copie figée dans %s", target)
        return {"snapshot": str(target)}

    @app.post("/api/backup/finish", dependencies=[Depends(local_only)])
    async def backup_finish() -> dict[str, bool]:
        """Supprime la copie (après la copie de HA)."""
        await asyncio.to_thread(backup.finish, settings.data_dir)
        return {"removed": True}

    # --- Connexion à HA en mode autonome (lot 4.6) ---------------------------------------
    logins = connection.PendingLogins()

    def restart_soon() -> None:
        """Arrêt propre peu après la réponse : Docker relance l'application (``restart:
        unless-stopped``), qui démarre alors avec la nouvelle connexion."""

        async def stop() -> None:
            await asyncio.sleep(1)
            os.kill(os.getpid(), signal.SIGTERM)

        app.state.restart_task = asyncio.get_running_loop().create_task(stop())

    app.state.restart = restart_soon

    def editable() -> None:
        if settings.mode is RunMode.ADDON:
            raise HTTPException(status_code=409, detail="addon_mode")
        if settings.connection_source == "env":
            raise HTTPException(status_code=409, detail="set_by_environment")

    def url_of(value: str) -> str:
        try:
            return connection.normalize_url(value)
        except ValueError:
            raise HTTPException(status_code=422, detail="invalid_url") from None

    @app.get("/api/connection")
    def get_connection(request: Request) -> ConnectionInfo:
        """Connexion à HA : d'où elle vient, adresse, méthode et état ; jamais de jeton."""
        client: HomeAssistantClient | None = request.app.state.home_assistant
        stored = (
            connection.load(settings.data_dir) if settings.connection_source == "saved" else None
        )
        return ConnectionInfo(
            mode=settings.mode,
            source=settings.connection_source,
            url=stored.url if stored else settings.suggested_url,
            method=stored.method if stored else None,
            state=client.status.state if client else ConnectionState.NOT_CONFIGURED,
            error=client.status.error if client else None,
            error_code=client.status.error_code if client else None,
        )

    @app.post("/api/connection/retry")
    async def retry_connection(request: Request) -> ConnectionInfo:
        """Reconnecte Home Assistant tout de suite (bouton « Réessayer » de l'interface) :
        le délai avant la prochaine tentative est interrompu. Attend le résultat de la
        tentative, quelques secondes au plus."""
        client: HomeAssistantClient | None = request.app.state.home_assistant
        if client is not None and client.status.state is ConnectionState.ERROR:
            # L'état est remplacé (jamais modifié) à chaque tentative : attendre un état
            # nouveau, c'est attendre la fin de celle demandée ici.
            before = client.status
            client.retry_now()
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(15):
                    while True:
                        status = client.status
                        if status is not before and status.state is not ConnectionState.CONNECTING:
                            break
                        await asyncio.sleep(0.1)
        elif client is not None and client.status.state is ConnectionState.CONNECTED:
            # Déjà connecté : « Vérifier à nouveau » relit l'instantané (HA a pu finir de
            # démarrer depuis la connexion, avec alors un instantané incomplet).
            await client.verify()
        return get_connection(request)

    @app.post("/api/connection/token")
    async def connect_with_token(request: Request, asked: TokenLogin) -> dict[str, bool]:
        """Jeton longue durée saisi, vérifié auprès de HA puis enregistré ; l'application
        redémarre. 400 ``token_refused`` ou ``unreachable``."""
        editable()
        url = url_of(asked.url)
        try:
            await connection.check_token(url, asked.token.strip(), get=connection.get_status)
        except connection.ConnectionFailed as exc:
            refused = str(exc).startswith("HTTP")
            raise HTTPException(
                status_code=400, detail="token_refused" if refused else "unreachable"
            ) from exc
        stored = connection.StoredConnection(url=url, method="token", token=asked.token.strip())
        connection.save(settings.data_dir, stored)
        request.app.state.restart()
        return {"restarting": True}

    @app.post("/api/connection/oauth")
    def connect_with_oauth(asked: OAuthLogin) -> dict[str, str]:
        """Adresse de la page de connexion de HA pour « Se connecter avec Home Assistant »."""
        editable()
        url, client_id = url_of(asked.url), url_of(asked.client_id)
        return {"authorize_url": logins.start(url, client_id)}

    @app.get("/auth/callback")
    async def oauth_callback(request: Request, state: str = "", code: str = "") -> RedirectResponse:
        """Retour de HA : code échangé contre les jetons, enregistrés ; retour à l'application."""
        editable()
        found = logins.take(state)
        if found is None or not code:
            return RedirectResponse("../?connection=expired", status_code=303)
        url, client_id = found
        try:
            stored = await connection.exchange_code(url, code, client_id, post=connection.post_form)
        except connection.ConnectionFailed:
            return RedirectResponse("../?connection=failed", status_code=303)
        connection.save(settings.data_dir, stored)
        request.app.state.restart()
        return RedirectResponse("../?connection=ok", status_code=303)

    @app.delete("/api/connection")
    async def disconnect(request: Request) -> dict[str, bool]:
        """Déconnexion : jeton de rafraîchissement révoqué auprès de HA, connexion oubliée ;
        l'application redémarre."""
        editable()
        stored = connection.load(settings.data_dir)
        if stored is None:
            raise HTTPException(status_code=404, detail="not_connected")
        with contextlib.suppress(connection.ConnectionFailed):
            await connection.revoke(stored, post=connection.post_form)
        connection.delete(settings.data_dir)
        request.app.state.restart()
        return {"restarting": True}

    # Vues du nouveau dashboard (phase 5) et leur disposition (lot 5.5).
    app.include_router(views_routes.router)
    app.include_router(views_layout.router)
    app.include_router(house_history.router)
    app.include_router(follow.router)
    app.include_router(unmetered_history.router)

    # Interface compilée (image Docker) : servie à la racine, après les routes de l'API.
    if settings.static_dir and settings.static_dir.is_dir():
        app.mount("/", InterfaceFiles(directory=settings.static_dir, html=True), name="interface")

    return app


app = create_app()
