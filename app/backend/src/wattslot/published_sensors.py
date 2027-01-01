"""Capteurs que WattSlot publie dans Home Assistant (expérimental, désactivé par défaut).

Premier lot : la prévision de consommation de la maison, pour qu'une autre intégration (pilotage
d'une batterie…) la lise au lieu d'estimer la sienne. Trois capteurs en kWh : le reste de la
journée, la journée entière et demain ; les mêmes nombres que les courbes des vues (consommation
habituelle plus équipements placés). La journée d'aujourd'hui est celle de l'écran : mesurée
jusqu'au relevé, prévue ensuite.

Deuxième lot (issue 437), réglé à part : le plan du jour, pour un widget, une carte ou une
automatisation. ``sensor.wattslot_next_action`` dit le prochain cycle à lancer, comme « À venir »
dans Maintenant : celui du jour, sinon le premier de la nuit qui vient (``views/night.py``) ;
``sensor.wattslot_plan_today``, le nombre de cycles restant à lancer aujourd'hui, avec les cycles
de la journée en attribut. Identifiants fixes : renommer un appareil ne change aucune entité, son
nom est dans les attributs. Réécrits aussi après « C'est lancé » et « Annuler ».

Les états sont écrits par l'API REST de HA (``POST /api/states/<entité>``), avec la connexion que
l'application a déjà : rien à installer chez l'utilisateur, dans les deux modes. HA réserve cet
appel à un administrateur. Un état écrit ainsi n'a ni identifiant unique ni appareil, et HA ne
le garde pas à son redémarrage : il est réécrit à chaque connexion, après chaque calcul et tous
les quarts d'heure (le reste de la journée diminue avec l'heure).

Sans ``state_class`` : une prévision n'est pas une mesure, HA n'en tire pas de statistiques à
long terme. Les entités ``sensor.wattslot_*`` ne sont jamais proposées comme capteurs de la
maison (``detection.sensor_choices``) : l'application ne relit pas ce qu'elle publie.

https://developers.home-assistant.io/docs/api/rest
"""

import asyncio
import contextlib
import json
import logging
import sqlite3
import urllib.error
import urllib.request
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal
from urllib.parse import urlsplit, urlunsplit
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, Request
from pydantic import BaseModel

from wattslot.runtime import HomeAssistantTarget

logger = logging.getLogger(__name__)

SETTINGS_KEY = "published_sensors"
# Préfixe de toutes les entités publiées : écartées des capteurs proposés pour la maison.
PREFIX = "sensor.wattslot_"
REMAINING_TODAY = f"{PREFIX}home_consumption_forecast_remaining_today"
TODAY = f"{PREFIX}home_consumption_forecast_today"
TOMORROW = f"{PREFIX}home_consumption_forecast_tomorrow"
CONSUMPTION_FORECAST = (REMAINING_TODAY, TODAY, TOMORROW)
# Plan du jour (issue 437) : le prochain appareil à lancer, et les cycles de la journée, pour un
# widget, une carte ou une automatisation qui ne lit qu'une entité.
NEXT_ACTION = f"{PREFIX}next_action"
PLAN_TODAY = f"{PREFIX}plan_today"
PLAN = (NEXT_ACTION, PLAN_TODAY)
# Noms fixes, en anglais : un état écrit par l'API n'est pas traduit par HA.
NAMES = {
    REMAINING_TODAY: "WattSlot home consumption forecast remaining today",
    TODAY: "WattSlot home consumption forecast today",
    TOMORROW: "WattSlot home consumption forecast tomorrow",
    NEXT_ACTION: "WattSlot next action",
    PLAN_TODAY: "WattSlot plan today",
}
UNAVAILABLE = "unavailable"
PERIOD = timedelta(minutes=15)
AFTER_PERIOD_S = 5.0  # juste après le quart d'heure, pas dessus
TIMEOUT_S = 15

ErrorCode = Literal["refused", "unreachable", "unknown"]


class PublishedSensorsSettings(BaseModel):
    consumption_forecast: bool = False
    plan: bool = False  # prochaine action et plan du jour


class PublishedSensorsState(BaseModel):
    """Réponse de l'API : les réglages, les entités de chacun, et la dernière écriture."""

    consumption_forecast: bool
    entities: list[str]
    plan: bool = False
    plan_entities: list[str] = list(PLAN)
    available: bool  # faux : pas de connexion à HA réglée
    # Version d'essai : connectée, mais rien n'est écrit dans HA. À dire tel quel : l'écran
    # annonçait « non connecté » alors que HA l'était (27/12/2026).
    read_only: bool = False
    published_at: datetime | None = None
    # ``refused`` : HA refuse l'écriture (compte non administrateur) ; ``unreachable`` : HA ne
    # répond pas ; ``unknown`` : autre réponse.
    error: ErrorCode | None = None


def load(database: sqlite3.Connection) -> PublishedSensorsSettings:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    if not row:
        return PublishedSensorsSettings()
    return PublishedSensorsSettings.model_validate(json.loads(row[0]))


def save(database: sqlite3.Connection, settings: PublishedSensorsSettings) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, settings.model_dump_json()),
        )


def is_published(entity_id: str) -> bool:
    """Entité publiée par WattSlot : jamais un capteur de la maison."""
    return entity_id.startswith(PREFIX)


def rest_url(websocket_url: str) -> str:
    """Adresse de l'API REST de HA d'après celle du WebSocket : ``ws://hote:8123/api/websocket``
    → ``http://hote:8123/api`` ; par le Supervisor, ``ws://supervisor/core/websocket`` →
    ``http://supervisor/core/api``."""
    parts = urlsplit(websocket_url)
    scheme = "https" if parts.scheme == "wss" else "http"
    path = parts.path.removesuffix("/websocket")
    if not path.endswith("/api"):
        path += "/api"
    return urlunsplit((scheme, parts.netloc, path, "", ""))


@dataclass(frozen=True)
class Forecast:
    """Consommation prévue d'un jour, heure par heure (kWh), et l'heure de son calcul."""

    day: date
    hours: tuple[float, ...]
    computed_at: datetime | None = None
    # Aujourd'hui : la journée comme l'écran la dit, mesurée jusqu'au relevé puis prévue ; la
    # somme des heures prévues gardait la prévision des heures passées (16/12/2026 : 19,8 kWh
    # publiés pour 17,8 à l'écran).
    total: float | None = None


@dataclass(frozen=True)
class SensorState:
    state: str
    attributes: dict[str, Any]


def remaining_kwh(hours: tuple[float, ...], local: datetime) -> float:
    """De ``local`` à minuit : le reste de l'heure en cours, puis les heures suivantes."""
    left = sum(hours[local.hour + 1 :])
    if local.hour < len(hours):
        left += hours[local.hour] * (60 - local.minute) / 60
    return left


def _sensor(entity_id: str, kwh: float | None, forecast: Forecast | None) -> SensorState:
    attributes: dict[str, Any] = {
        "unit_of_measurement": "kWh",
        "device_class": "energy",
        "friendly_name": NAMES[entity_id],
        "icon": "mdi:home-lightning-bolt-outline",
    }
    if kwh is None or forecast is None:
        return SensorState(UNAVAILABLE, attributes)
    attributes["forecast_date"] = forecast.day.isoformat()
    if forecast.computed_at is not None:
        attributes["computed_at"] = forecast.computed_at.isoformat()
    return SensorState(f"{kwh:.2f}", attributes)


def _total(forecast: Forecast) -> float:
    return forecast.total if forecast.total is not None else sum(forecast.hours)


def consumption_states(
    today: Forecast | None, tomorrow: Forecast | None, local: datetime
) -> dict[str, SensorState]:
    """États des trois capteurs à l'heure locale ``local``. Un plan absent, ou gardé pour un
    autre jour (juste après minuit, avant le premier calcul), donne « indisponible » plutôt
    qu'une prévision du mauvais jour."""
    if today is not None and today.day != local.date():
        today = None
    if tomorrow is not None and tomorrow.day != local.date() + timedelta(days=1):
        tomorrow = None
    return {
        REMAINING_TODAY: _sensor(
            REMAINING_TODAY, remaining_kwh(today.hours, local) if today else None, today
        ),
        TODAY: _sensor(TODAY, _total(today) if today else None, today),
        TOMORROW: _sensor(TOMORROW, sum(tomorrow.hours) if tomorrow else None, tomorrow),
    }


@dataclass(frozen=True)
class DayCycle:
    """Cycle du plan du jour, tel que la frise le montre."""

    cycle: str  # identité du cycle : « Lave-linge », puis « Lave-linge #2 »
    appliance: str
    start_min: int  # départ prévu, ou réel une fois lancé (minutes depuis minuit)
    end_min: int  # fin prévue, ou mesurée une fois arrêté
    status: Literal["planned", "started", "done", "missed"]


@dataclass(frozen=True)
class NextStart:
    """Prochaine action : le premier cycle à lancer parmi ceux d'« À venir » (Maintenant)."""

    cycle: str
    appliance: str
    start_min: int
    end_min: int
    reason: str | None = None
    late: bool = False
    waits_for: str | None = None
    # Cycle de la nuit qui vient : son jour et le calcul dont il vient. ``None`` : ceux du plan.
    day: date | None = None
    computed_at: datetime | None = None


@dataclass(frozen=True)
class DayPlan:
    """Plan du jour publié : la prochaine action, les cycles, le soutirage et le coût prévus."""

    day: date
    next_action: NextStart | None
    cycles: tuple[DayCycle, ...]
    computed_at: datetime | None = None
    grid_import_kwh: float | None = None
    cost_eur: float | None = None


def _rank(cycle: str) -> int:
    """Rang d'un cycle d'après son identité : « Lave-linge #2 » → 2, « Lave-linge » → 1."""
    _, _, rank = cycle.rpartition(" #")
    return int(rank) if rank.isdigit() else 1


def _moment(day: date, minutes: int, zone: ZoneInfo) -> str:
    midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
    return (midnight + timedelta(minutes=minutes)).isoformat()


def _stamp(day: date, computed_at: datetime | None) -> dict[str, str]:
    found = {"plan_date": day.isoformat()}
    return found | {"computed_at": computed_at.isoformat()} if computed_at else found


def plan_states(plan: DayPlan | None, local: datetime) -> dict[str, SensorState]:
    """États de la prochaine action et du plan du jour. Un plan d'un autre jour (juste après
    minuit, avant le premier calcul) donne « indisponible », comme la prévision."""
    if plan is not None and plan.day != local.date():
        plan = None
    zone = local.tzinfo if isinstance(local.tzinfo, ZoneInfo) else ZoneInfo("UTC")
    next_attributes: dict[str, Any] = {
        "friendly_name": NAMES[NEXT_ACTION],
        "icon": "mdi:play-circle-outline",
    }
    today_attributes: dict[str, Any] = {
        "friendly_name": NAMES[PLAN_TODAY],
        "icon": "mdi:calendar-clock",
    }
    if plan is None:
        return {
            NEXT_ACTION: SensorState(UNAVAILABLE, next_attributes),
            PLAN_TODAY: SensorState(UNAVAILABLE, today_attributes),
        }
    stamp = _stamp(plan.day, plan.computed_at)
    action = plan.next_action
    if action is None:
        next_state = SensorState(UNAVAILABLE, next_attributes | stamp)
    else:
        day = action.day or plan.day
        next_state = SensorState(
            action.cycle,
            next_attributes
            | (_stamp(day, action.computed_at) if action.day else stamp)
            | {
                "appliance": action.appliance,
                "rank": _rank(action.cycle),
                "start": _moment(day, action.start_min, zone),
                "end": _moment(day, action.end_min, zone),
                "reason": action.reason,
                "late": action.late,
                "waits_for": action.waits_for,
            },
        )
    cycles = [
        {
            "cycle": cycle.cycle,
            "appliance": cycle.appliance,
            "rank": _rank(cycle.cycle),
            "start": _moment(plan.day, cycle.start_min, zone),
            "end": _moment(plan.day, cycle.end_min, zone),
            "status": cycle.status,
        }
        for cycle in sorted(plan.cycles, key=lambda c: c.start_min)
    ]
    left = sum(1 for cycle in plan.cycles if cycle.status in ("planned", "missed"))
    today_state = SensorState(
        str(left),
        today_attributes
        | stamp
        | {
            "cycles": cycles,
            "grid_import_kwh": plan.grid_import_kwh,
            "cost_eur": plan.cost_eur,
        },
    )
    return {NEXT_ACTION: next_state, PLAN_TODAY: today_state}


class Unreachable(Exception):
    """HA n'a pas répondu."""


# (méthode, adresse, jeton, corps) → code HTTP ; ``Unreachable`` sans réponse.
Send = Callable[[str, str, str, dict[str, Any] | None], Awaitable[int]]
Forecasts = Callable[[], Awaitable[tuple[Forecast | None, Forecast | None]]]
Plans = Callable[[], Awaitable[DayPlan | None]]


async def _no_plan() -> DayPlan | None:
    return None


async def send_request(method: str, url: str, token: str, body: dict[str, Any] | None) -> int:
    def send() -> int:
        request = urllib.request.Request(
            url,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
                return int(response.status)
        except urllib.error.HTTPError as exc:
            return int(exc.code)
        except OSError as exc:
            raise Unreachable(str(exc)) from exc

    return await asyncio.to_thread(send)


def _error_of(status: int) -> ErrorCode | None:
    if status in (200, 201):
        return None
    return "refused" if status in (401, 403) else "unknown"


class SensorPublisher:
    """Écrit les capteurs activés dans HA ; ne lève jamais : l'échec est gardé pour l'interface
    (``state``) et noté au journal, une fois par panne."""

    def __init__(
        self,
        target: HomeAssistantTarget,
        database: sqlite3.Connection,
        forecasts: Forecasts,
        zone: Callable[[], ZoneInfo],
        send: Send = send_request,
        plans: Plans = _no_plan,
    ) -> None:
        self._target = target
        self._database = database
        self._forecasts = forecasts
        self._zone = zone
        self._send = send
        self._plans = plans
        self._task: asyncio.Task[None] | None = None
        self._lock = asyncio.Lock()
        self.published_at: datetime | None = None
        self.error: ErrorCode | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _loop(self) -> None:
        while True:
            now = datetime.now(UTC)
            elapsed = timedelta(
                minutes=now.minute % 15, seconds=now.second, microseconds=now.microsecond
            )
            await asyncio.sleep((PERIOD - elapsed).total_seconds() + AFTER_PERIOD_S)
            await self.publish()

    async def _token(self) -> str:
        provider = self._target.token_provider
        return await provider() if provider is not None else self._target.token

    def _url(self, entity_id: str) -> str:
        return f"{rest_url(self._target.websocket_url)}/states/{entity_id}"

    def _note(self, error: ErrorCode | None, detail: str = "") -> None:
        if error is not None and error != self.error:
            logger.warning("Capteurs non publiés dans Home Assistant : %s %s", error, detail)
        self.error = error

    async def publish(self, now: datetime | None = None) -> None:
        """Écrit les capteurs activés ; sans effet si rien n'est activé."""
        settings = load(self._database)
        if not settings.consumption_forecast and not settings.plan:
            return
        async with self._lock:
            try:
                local = (now or datetime.now(UTC)).astimezone(self._zone())
                states: dict[str, SensorState] = {}
                if settings.consumption_forecast:
                    today, tomorrow = await self._forecasts()
                    states |= consumption_states(today, tomorrow, local)
                if settings.plan:
                    states |= plan_states(await self._plans(), local)
                token = await self._token()
                for entity_id, found in states.items():
                    body = {"state": found.state, "attributes": found.attributes}
                    status = await self._send("POST", self._url(entity_id), token, body)
                    if (error := _error_of(status)) is not None:
                        self._note(error, f"(HTTP {status})")
                        return
            except Unreachable as exc:
                self._note("unreachable", str(exc))
                return
            except Exception as exc:  # ne doit arrêter ni la boucle ni un calcul
                logger.exception("Capteurs non publiés dans Home Assistant")
                self._note("unknown", type(exc).__name__)
                return
            self._note(None)
            self.published_at = (now or datetime.now(UTC)).astimezone(UTC)

    async def remove(self, entities: tuple[str, ...] = CONSUMPTION_FORECAST) -> None:
        """Retire de HA les capteurs ``entities`` (réglage désactivé) ; au mieux : HA les oublie
        de toute façon à son redémarrage."""
        async with self._lock:
            try:
                token = await self._token()
                for entity_id in entities:
                    await self._send("DELETE", self._url(entity_id), token, None)
            except Exception as exc:  # noqa: BLE001 — au mieux
                logger.warning("Capteurs non retirés de Home Assistant : %s", exc)
            settings = load(self._database)
            if not settings.consumption_forecast and not settings.plan:
                self.published_at = None
                self.error = None


def state_of(
    database: sqlite3.Connection,
    publisher: SensorPublisher | None,
    configured: bool | None = None,
    read_only: bool = False,
) -> PublishedSensorsState:
    """``configured`` : une connexion à HA est réglée ; en lecture seule, elle l'est sans que rien
    ne publie."""
    settings = load(database)
    return PublishedSensorsState(
        consumption_forecast=settings.consumption_forecast,
        entities=list(CONSUMPTION_FORECAST),
        plan=settings.plan,
        plan_entities=list(PLAN),
        available=publisher is not None if configured is None else configured,
        read_only=read_only,
        published_at=publisher.published_at if publisher else None,
        error=publisher.error if publisher else None,
    )


def republish(request: Request, background: BackgroundTasks) -> None:
    """Réécrit les capteurs après la réponse : « C'est lancé » change la prochaine action sans
    nouveau calcul, le widget doit le voir tout de suite."""
    publisher: SensorPublisher | None = getattr(request.app.state, "published_sensors", None)
    if publisher is not None:
        background.add_task(publisher.publish)


def _answer(state: Any) -> PublishedSensorsState:
    client = state.home_assistant
    return state_of(
        state.database,
        state.published_sensors,
        configured=client is not None,
        read_only=client is not None and client.read_only,
    )


router = APIRouter()


@router.get("/api/settings/sensors")
def get_sensors(request: Request) -> PublishedSensorsState:
    """Capteurs publiés dans HA : réglage, entités, dernière écriture."""
    state = request.app.state
    return _answer(state)


@router.put("/api/settings/sensors")
async def put_sensors(
    request: Request, settings: PublishedSensorsSettings
) -> PublishedSensorsState:
    """Enregistre les réglages ; activés, les capteurs sont écrits tout de suite (la réponse dit
    si HA les a acceptés) ; désactivés, ils sont retirés de HA."""
    state = request.app.state
    publisher: SensorPublisher | None = state.published_sensors
    before = load(state.database)
    save(state.database, settings)
    if publisher is not None:
        if before.consumption_forecast and not settings.consumption_forecast:
            await publisher.remove(CONSUMPTION_FORECAST)
        if before.plan and not settings.plan:
            await publisher.remove(PLAN)
        if settings.consumption_forecast or settings.plan:
            await publisher.publish()
    return _answer(state)
