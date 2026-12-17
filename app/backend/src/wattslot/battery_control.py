"""Pilotage de la batterie par un script de Home Assistant (issue 462, lot 5, première PR).

WattSlot propose des options de charge complète (charge réseau la nuit, pas de décharge le
matin) ; jusqu'ici, l'utilisateur les réglait dans l'application de la batterie. Avec un script
choisi dans les réglages de la batterie (``BatterySettings.full_charge_script``), il peut
**programmer** l'option du lendemain depuis la carte d'Aujourd'hui : WattSlot lance alors le
script au début de l'option, avec ses variables, puis à sa fin. C'est le script qui règle la
batterie : chaque intégration a ses propres entités, WattSlot reste générique.

Variables passées au script (``script.turn_on``, qui n'attend pas la fin du script) :

- au début : ``action`` (``grid_charge`` ou ``hold``), ``start`` et ``end`` (« 04:00 »),
  ``energy_kwh`` (charge réseau : énergie à stocker) et ``target_percent`` (100) ;
- à la fin : ``action: end``, pour remettre la batterie dans son mode habituel.

Mode automatique (``BatterySettings.full_charge_auto``, deuxième PR) : la boucle programme
elle-même l'option la moins chère d'aujourd'hui ou de demain qui n'a pas commencé, sans attendre
« Programmer » ; une option annulée n'est pas reprogrammée. Programmée, l'option est comptée
comme réglée par le calcul (``full_charge.with_programmed``) : il ne la propose plus.

Sans script, « C'est réglé » (16/12/2026) : l'utilisateur dit avoir réglé l'option lui-même dans
l'application de la batterie. Elle est gardée comme une programmation sans script : le calcul la
compte de même, et la boucle ne lance rien (elle suit seulement son début et sa fin).

Une seule programmation à la fois, gardée dans ``app_settings``. Une boucle d'une minute, comme
les rappels, lance les appels à l'heure si HA est connecté. Annulée avant son début, rien n'est
appelé ; pendant, la fin part tout de suite. Une option dont la fin est passée sans que le début
soit parti (WattSlot arrêté) n'est pas lancée en retard. L'essai lance seulement ``end``, qui ne
change rien à une batterie dans son mode habituel.
"""

import asyncio
import contextlib
import json
import logging
import sqlite3
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from wattslot import configuration
from wattslot.home_assistant import ConnectionState, HomeAssistantClient
from wattslot.notifications import full_charge_advice
from wattslot.planning.full_charge import FullChargeOption
from wattslot.planning.store import PlanStore
from wattslot.storage.graph import GraphStore

logger = logging.getLogger(__name__)

SETTINGS_KEY = "battery_control"
INTERVAL_S = 60
TARGET_PERCENT = 100

State = Literal["scheduled", "started", "ended", "cancelled", "missed"]
OPEN: tuple[State, ...] = ("scheduled", "started")


class Programmed(BaseModel):
    """Option de charge complète programmée, et où en sont les appels du script."""

    option: FullChargeOption
    script: str | None  # aucun : réglée à la main dans l'application de la batterie
    state: State = "scheduled"
    started_at: datetime | None = None
    ended_at: datetime | None = None


def load(database: sqlite3.Connection) -> Programmed | None:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    if row is None:
        return None
    try:
        return Programmed.model_validate(json.loads(row[0]))
    except ValueError:
        return None


def save(database: sqlite3.Connection, programmed: Programmed) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, programmed.model_dump_json()),
        )


def bounds(option: FullChargeOption, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """Début et fin de l'option, à l'heure de la maison."""
    assert option.day is not None and option.from_hour is not None and option.to_hour is not None
    day = datetime.combine(option.day, time(0), tzinfo=zone)
    return day + timedelta(hours=option.from_hour), day + timedelta(hours=option.to_hour)


def _clock(hour: int) -> str:
    return f"{hour % 24:02d}:00"


def start_variables(option: FullChargeOption) -> dict[str, Any]:
    assert option.from_hour is not None and option.to_hour is not None
    variables: dict[str, Any] = {
        "action": "grid_charge" if option.kind == "grid" else "hold",
        "start": _clock(option.from_hour),
        "end": _clock(option.to_hour),
        "target_percent": TARGET_PERCENT,
    }
    if option.kind == "grid" and option.energy_kwh is not None:
        variables["energy_kwh"] = option.energy_kwh
    if option.kind == "grid" and option.power_w is not None:
        variables["power_w"] = option.power_w  # puissance choisie pour la charge réseau
    return variables


async def run_script(client: HomeAssistantClient, script: str, variables: dict[str, Any]) -> None:
    await client.command(
        "call_service",
        domain="script",
        service="turn_on",
        service_data={"variables": variables},
        target={"entity_id": script},
    )


async def run_due(
    client: HomeAssistantClient, database: sqlite3.Connection, now: datetime, zone: ZoneInfo
) -> State | None:
    """Lance le début ou la fin de l'option programmée, si leur heure est venue ; renvoie le
    nouvel état, ou None si rien n'a changé."""
    programmed = load(database)
    if programmed is None or programmed.state not in OPEN:
        return None
    start, end = bounds(programmed.option, zone)
    if programmed.state == "scheduled":
        if now >= end:
            # Fin déjà passée (WattSlot arrêté) : pas de charge lancée hors de son créneau.
            programmed.state = "missed"
        elif now >= start:
            if programmed.script is not None:
                await run_script(client, programmed.script, start_variables(programmed.option))
            programmed.state, programmed.started_at = "started", now
        else:
            return None
    elif now >= end:
        if programmed.script is not None:
            await run_script(client, programmed.script, {"action": "end"})
        programmed.state, programmed.ended_at = "ended", now
    else:
        return None
    save(database, programmed)
    return programmed.state


def settings_of(graph: GraphStore) -> tuple[str | None, bool]:
    """Script de la batterie et mode automatique : ceux de la maison, sinon ceux d'une de ses
    batteries qui a un script."""
    found = configuration.load(graph)
    for battery in [found.battery, *(device.battery for device in found.devices)]:
        if battery is not None and battery.full_charge_script:
            return battery.full_charge_script, battery.full_charge_auto
    return None, False


def _same(a: FullChargeOption, b: FullChargeOption) -> bool:
    return a.kind == b.kind and a.day == b.day


def program_auto(
    database: sqlite3.Connection, graph: GraphStore, now: datetime, zone: ZoneInfo
) -> Programmed | None:
    """Mode automatique : programme l'option la moins chère d'aujourd'hui ou de demain qui n'a
    pas commencé, s'il n'y a rien en attente ; jamais une option déjà programmée (annulée par
    l'utilisateur, terminée ou manquée). Renvoie la programmation faite."""
    script, auto = settings_of(graph)
    if script is None or not auto:
        return None
    previous = load(database)
    if previous is not None and previous.state in OPEN:
        return None
    advice = full_charge_advice(PlanStore(database))
    if advice is None or advice.status != "variant":
        return None
    today = now.astimezone(zone).date()
    for option in advice.options:  # de la moins chère à la plus chère
        if (
            option.kind == "wait"
            or option.day not in (today, today + timedelta(days=1))
            or option.from_hour is None
            or option.to_hour is None
            or (previous is not None and _same(previous.option, option))
        ):
            continue
        start, _ = bounds(option, zone)
        if now >= start:
            continue
        programmed = Programmed(option=option, script=script)
        save(database, programmed)
        return programmed
    return None


class ControlLoop:
    """Toutes les minutes, les appels du script arrivés à leur heure, si HA est connecté.
    ``zone`` est lu à chaque tour, comme pour les rappels."""

    def __init__(
        self,
        client: HomeAssistantClient,
        database: sqlite3.Connection,
        zone: Callable[[], ZoneInfo],
        graph: GraphStore | None = None,
    ) -> None:
        self._client = client
        self._database = database
        self._zone = zone
        self._graph = graph
        self._task: asyncio.Task[None] | None = None

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task

    async def _loop(self) -> None:
        while True:
            if self._client.status.state is ConnectionState.CONNECTED:
                try:
                    now, zone = datetime.now(UTC), self._zone()
                    if self._graph is not None:
                        program_auto(self._database, self._graph, now, zone)
                    await run_due(self._client, self._database, now, zone)
                except Exception:  # nouvel essai à la minute suivante
                    logger.exception("Script de la batterie impossible à lancer")
            await asyncio.sleep(INTERVAL_S)


# --- Routes -----------------------------------------------------------------------------------

router = APIRouter()


class Control(BaseModel):
    script: str | None  # aucun : WattSlot recommande seulement
    auto: bool = False  # programmée sans attendre « Programmer »
    programmed: Programmed | None  # en attente ou en cours ; les terminées ne sont pas rendues


class ProgramRequest(BaseModel):
    kind: Literal["grid", "hold"]
    day: date
    manual: bool = False  # « C'est réglé » : réglée à la main, sans script


def script_of(request: Request) -> str | None:
    return settings_of(request.app.state.graph)[0]


def _open(database: sqlite3.Connection) -> Programmed | None:
    programmed = load(database)
    return programmed if programmed is not None and programmed.state in OPEN else None


def _client(request: Request) -> HomeAssistantClient:
    client: HomeAssistantClient | None = getattr(request.app.state, "home_assistant", None)
    if client is None or client.status.state is not ConnectionState.CONNECTED:
        raise HTTPException(status_code=503, detail="not_connected")
    return client


@router.get("/api/battery-control")
def control(request: Request) -> Control:
    script, auto = settings_of(request.app.state.graph)
    return Control(script=script, auto=auto, programmed=_open(request.app.state.database))


@router.post("/api/battery-control/program", status_code=201)
def program(request: Request, body: ProgramRequest) -> Programmed:
    """Programme une option de l'avis de charge complète, ou la note réglée à la main
    (``manual``) ; 409 « no_script » sans script ni ``manual``, 404 « no_option » si l'avis ne
    l'a pas (ou plus), 409 « passed » si sa fin est passée."""
    script = None if body.manual else script_of(request)
    if script is None and not body.manual:
        raise HTTPException(status_code=409, detail="no_script")
    database = request.app.state.database
    advice = full_charge_advice(PlanStore(database))
    option = next(
        (
            o
            for o in (advice.options if advice is not None else [])
            if o.kind == body.kind
            and o.day == body.day
            and o.from_hour is not None
            and o.to_hour is not None
        ),
        None,
    )
    if option is None:
        raise HTTPException(status_code=404, detail="no_option")
    _, end = bounds(option, request.app.state.raw.zone)
    if datetime.now(UTC) >= end:
        raise HTTPException(status_code=409, detail="passed")
    programmed = Programmed(option=option, script=script)
    save(database, programmed)
    return programmed


class DismissRequest(BaseModel):
    kind: Literal["grid", "hold"]
    day: date


@router.post("/api/battery-control/dismiss")
def dismiss(request: Request, body: DismissRequest) -> DismissRequest:
    """Ignore une option proposée (Planning, 17/12/2026) : elle n'est plus montrée, ni notifiée,
    ni programmée en mode automatique (``full_charge_dismissed``)."""
    from wattslot import full_charge_dismissed

    today = datetime.now(request.app.state.raw.zone).date()
    full_charge_dismissed.dismiss(request.app.state.database, body.kind, body.day, today)
    return body


@router.delete("/api/battery-control/program", status_code=204)
async def cancel(request: Request) -> None:
    """Annule l'option programmée ; déjà commencée, la fin est lancée tout de suite. 404 s'il
    n'y en a pas."""
    database = request.app.state.database
    programmed = _open(database)
    if programmed is None:
        raise HTTPException(status_code=404, detail="not_programmed")
    if programmed.state == "started" and programmed.script is not None:
        await run_script(_client(request), programmed.script, {"action": "end"})
        programmed.ended_at = datetime.now(UTC)
    programmed.state = "cancelled"
    save(database, programmed)


@router.post("/api/battery-control/test")
async def test(request: Request) -> dict[str, str]:
    """Essai : lance seulement ``end`` ; 409 « no_script » sans script."""
    script = script_of(request)
    if script is None:
        raise HTTPException(status_code=409, detail="no_script")
    await run_script(_client(request), script, {"action": "end", "test": True})
    return {"script": script}
