"""Rappels « Me le rappeler » (lot 6b.3, point n° 8 de la phase 6 bis).

Depuis l'écran Aujourd'hui, l'utilisateur demande un rappel pour le prochain appareil à lancer.
Le rappel est gardé par appareil et par jour (migration 10), sans heure : il part à l'heure de
début que le plan du moment donne à l'appareil, et suit donc un plan qui le déplace. Il part
par le service de la notification « appareil à lancer » (lot 5.6), même si celle-ci est
désactivée, une fois par heure de départ : un départ déjà annoncé, par le rappel ou par cette
notification (elle partait une minute avant, puis le rappel), ne repart pas. Le rappel reste
ouvert jusqu'au lancement de l'appareil (reconnu, ou « C'est lancé ») : pas lancé à l'heure et
replacé par un calcul, il repart à la nouvelle heure (13/12/2026). Une boucle d'une minute s'en
charge, tant que Home Assistant est connecté.
"""

import asyncio
import contextlib
import logging
import sqlite3
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from wattslot import notification_events as events
from wattslot import notifications
from wattslot.home_assistant import ConnectionState, HomeAssistantClient
from wattslot.languages import Language, clock, number
from wattslot.planning import declared, ended
from wattslot.planning.store import PlanStore
from wattslot.unmetered import announced_runs
from wattslot.views.day import build_day
from wattslot.views.display import Context

logger = logging.getLogger(__name__)

INTERVAL_S = 60


def ask(database: sqlite3.Connection, device: str, day: date, now: datetime) -> None:
    """Pose (ou repose) le rappel d'un appareil pour ce jour."""
    with database:
        database.execute(
            "INSERT INTO reminders (device, day, created_at, sent_at) VALUES (?, ?, ?, NULL) "
            "ON CONFLICT(device, day) DO UPDATE SET created_at = excluded.created_at, "
            "sent_at = NULL",
            (device, day.isoformat(), now.isoformat()),
        )


def cancel(database: sqlite3.Connection, device: str, day: date) -> bool:
    with database:
        cursor = database.execute(
            "DELETE FROM reminders WHERE device = ? AND day = ? AND sent_at IS NULL",
            (device, day.isoformat()),
        )
    return cursor.rowcount > 0


def pending(database: sqlite3.Connection, day: date) -> set[str]:
    rows = database.execute(
        "SELECT device FROM reminders WHERE day = ? AND sent_at IS NULL", (day.isoformat(),)
    )
    return {row[0] for row in rows}


def _close(database: sqlite3.Connection, device: str, day: date, now: datetime) -> None:
    with database:
        database.execute(
            "UPDATE reminders SET sent_at = ? WHERE device = ? AND day = ?",
            (now.isoformat(), device, day.isoformat()),
        )


@dataclass(frozen=True)
class Due:
    device: str
    start_min: int
    message: str


def due(
    plan: Mapping[str, Any], waiting: set[str], local: datetime, zone: ZoneInfo, lang: Language
) -> tuple[list[Due], list[str]]:
    """Rappels à envoyer maintenant, et appareils déjà lancés (rappels à fermer sans envoi)."""
    view = build_day(plan, "today", Context(zone=zone), lang)
    now_min = local.hour * 60 + local.minute
    to_send: list[Due] = []
    launched: list[str] = []
    for status in view.timeline.statuses:
        if status.device not in waiting:
            continue
        if status.status in ("on_time", "shifted"):
            launched.append(status.device)
        elif status.status == "planned" and now_min >= status.planned_start_min:
            message = events.text(
                lang,
                "device_now",
                device=status.device,
                time=clock(status.planned_start_min, lang),
                kwh=number(status.planned_kwh, lang, 1),
            )
            to_send.append(Due(status.device, status.planned_start_min, message))
    return to_send, launched


async def send_due(
    client: HomeAssistantClient, database: sqlite3.Connection, now: datetime, zone: ZoneInfo
) -> list[str]:
    """Envoie les rappels arrivés à leur heure ; renvoie les appareils rappelés."""
    local = now.astimezone(zone)
    waiting = pending(database, local.date())
    if not waiting:
        return []
    plan = PlanStore(database).load("today")
    if plan is None or plan.day != local.date():
        return []
    settings = notifications.load(database)
    service = settings.service_of("device_now")
    if service is None:
        return []  # rappel gardé : il partira si un service est choisi avant l'heure
    to_send, launched = await asyncio.to_thread(
        due, plan.content, waiting, local, zone, settings.language
    )
    # Lancement déclaré (« C'est lancé ») : rien n'est envoyé, mais le rappel reste posé ; la
    # confirmation annulée, il vaut de nouveau. Il se ferme quand le cycle est reconnu.
    # Fin confirmée (« Fait ») : plus rien à rappeler.
    done = ended.cycles(plan.content.get("planning", []), ended.load(database, local.date()))
    said = declared.load(database, local.date()) | done
    for device in launched:
        _close(database, device, local.date(), now)
    to_send = [found for found in to_send if found.device not in said]
    day = str(plan.content.get("date_cible"))
    sent: list[str] = []
    for found in to_send:
        key = f"{found.device}@{found.start_min}"
        # Ce départ est déjà annoncé, par la notification « appareil à lancer » (calcul de 9 h 59
        # pour 10 h : les deux arrivaient en double, 13/12/2026) ou par le rappel lui-même. Le
        # rappel reste ouvert : replacé à une autre heure, l'appareil sera rappelé à celle-ci.
        if notifications.already_sent(database, "device_now", key, day):
            continue
        await notifications.send(client, service, "device_now", found.message, settings.language)
        # Noté comme la notification « appareil à lancer » : ni elle ni le rappel ne repartent
        # pour ce départ.
        notifications.record(database, "device_now", key, now, day, found.message)
        sent.append(found.device)
    return sent


async def send_ahead(
    client: HomeAssistantClient, database: sqlite3.Connection, now: datetime, zone: ZoneInfo
) -> list[str]:
    """Notification « appareil à lancer » (18/12/2026) : à la minute, l'avance réglée avant le
    départ prévu, puis ses rappels ; plus après chaque calcul, qui l'envoyait de 1 à 60 minutes
    avant selon l'heure du calcul. Le plan de demain sert aux départs peu après minuit, annoncés
    la veille. Renvoie les messages envoyés."""
    settings = notifications.load(database)
    rule = settings.device_now
    service = settings.service_of("device_now")
    local = now.astimezone(zone)
    if not rule.enabled or service is None or notifications.quiet(rule, local):
        return []
    marks = events.ahead_marks(rule.lead_min, rule.repeat_min)
    store = PlanStore(database)
    sent: list[str] = []
    for kind, offset in (("today", 0), ("tomorrow", -24 * 60)):
        day = local.date() - timedelta(minutes=offset)
        found: list[events.Candidate] = []
        plan = store.load(kind)
        if plan is not None and plan.day == day:
            done = ended.cycles(plan.content.get("planning", []), ended.load(database, day))
            said = declared.load(database, day) | done
            found = await asyncio.to_thread(
                events.device_ahead, plan.content, local, settings.language, marks, said, offset
            )
        if rule.announced:
            runs = announced_runs(database, day, day).get(day, [])
            found += events.announced_ahead(runs, day, local, settings.language, marks, offset)
        for candidate in found:
            if notifications.already_sent(database, "device_now", candidate.key, candidate.day):
                continue
            await notifications.send(
                client, service, "device_now", candidate.message, settings.language
            )
            notifications.record(
                database, "device_now", candidate.key, now, candidate.day, candidate.message
            )
            sent.append(candidate.message)
    return sent


class ReminderLoop:
    """Toutes les minutes, les rappels arrivés à leur heure, si HA est connecté.

    ``zone`` est lu à chaque tour : le fuseau de la maison n'est connu qu'à la connexion à HA,
    après le démarrage de la boucle (UTC jusque-là)."""

    def __init__(
        self,
        client: HomeAssistantClient,
        database: sqlite3.Connection,
        zone: Callable[[], ZoneInfo],
    ) -> None:
        self._client = client
        self._database = database
        self._zone = zone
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
                    now = datetime.now(UTC)
                    await send_due(self._client, self._database, now, self._zone())
                    await send_ahead(self._client, self._database, now, self._zone())
                except Exception:  # nouvel essai à la minute suivante
                    logger.exception("Rappel impossible")
            await asyncio.sleep(INTERVAL_S)


# --- Routes -----------------------------------------------------------------------------------

router = APIRouter()


class ReminderRequest(BaseModel):
    # Cycle à rappeler, tel que le donne la prochaine action : le nom de l'appareil ou, à
    # partir de son deuxième cycle de la journée, ce nom et son rang (« Lave-linge #2 »).
    device: str


class Reminder(BaseModel):
    device: str
    day: date


def _today_plan(request: Request) -> tuple[Any, datetime]:
    state = request.app.state
    now = datetime.now(UTC)
    plan = PlanStore(state.database).load("today")
    if plan is None or plan.day != now.astimezone(state.raw.zone).date():
        raise HTTPException(status_code=404, detail="no_plan")
    return plan, now


@router.post("/api/reminders", status_code=201)
def ask_reminder(request: Request, body: ReminderRequest) -> Reminder:
    """Rappel du jour pour un appareil à cycle encore à lancer d'après le plan du jour ; 404
    sans plan du jour, 422 « not_planned » pour un appareil qui n'est pas à venir."""
    plan, now = _today_plan(request)
    zone = request.app.state.raw.zone
    view = build_day(plan.content, "today", Context(zone=zone), "fr")
    cycles = {row.device for row in view.timeline.rows if row.kind == "cycle"}
    # Le rappel porte sur un cycle (son identité : « Lave-linge #2 » pour le deuxième de la
    # journée), la ligne de la frise sur l'équipement : comparer les deux refusait le rappel
    # de tout cycle numéroté (constaté le 28/11/2026).
    upcoming = {
        status.device
        for status in view.timeline.statuses
        if (status.appliance or status.device) in cycles and status.status == "planned"
    }
    if body.device not in upcoming:
        raise HTTPException(status_code=422, detail="not_planned")
    ask(request.app.state.database, body.device, plan.day, now)
    return Reminder(device=body.device, day=plan.day)


@router.delete("/api/reminders/{device}", status_code=204)
def cancel_reminder(request: Request, device: str) -> None:
    """Retire le rappel du jour d'un appareil ; 404 s'il n'y en a pas (ou s'il est parti)."""
    plan, _ = _today_plan(request)
    if not cancel(request.app.state.database, device, plan.day):
        raise HTTPException(status_code=404, detail="no_reminder")
