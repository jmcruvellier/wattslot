"""Planification annulée par l'utilisateur pour le jour (« Annuler » de la frise et de
« Prochaine action ») : l'équipement n'est plus placé par les calculs de ce jour, ni sa tâche,
ni son besoin d'énergie, ni sa durée à placer ; un cycle déjà lancé reste, car les mesures
réelles ne s'effacent pas. Gardé en base jusqu'au jour suivant (``cancelled_tasks``) ;
« Rétablir » le rend au calcul. L'annulation d'un autre jour ne sert plus.

Une annulation vaut pour une demande (``request`` : uid de la tâche du cycle annulé, lu dans le
plan gardé) : quand elle est close, l'annulation est oubliée (``forget_request``,
``forget_closed``). Attachée au seul nom de l'appareil, elle écartait aussi du calcul la demande
suivante du même appareil, faite le même jour. Gardée sous cet uid (``target``), elle ne passe pas
à un autre cycle quand la numérotation change, et le cycle annulé garde son numéro (``ranks``) :
sans cela, annuler la première de deux demandes ramenait la seconde, annulée pour la journée,
dans le plan (constaté par un test le 29/12/2026).
"""

import sqlite3
from collections.abc import Collection, Iterable
from dataclasses import replace
from datetime import UTC, date, datetime

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from wattslot.planning.choices import cycle_of, request_of
from wattslot.planning.inputs import PlanningInput
from wattslot.planning.store import PlanStore


def load(database: sqlite3.Connection, day: date) -> set[str]:
    """Équipements dont la planification du jour est annulée."""
    return {row.device for row in on_day(database, day)}


def on_day(database: sqlite3.Connection, day: date) -> list["Cancelled"]:
    """Planifications annulées du jour, chacune avec sa demande si elle est connue."""
    rows = database.execute(
        "SELECT device, request FROM day_cancellations WHERE day = ? ORDER BY device, created_at",
        (day.isoformat(),),
    )
    return [Cancelled(device=str(device), request=request) for device, request in rows]


def targets(database: sqlite3.Connection, day: date) -> set[str]:
    """Ce que les annulations du jour écartent : l'uid de la demande ; à défaut, le nom."""
    return {row.request or row.device for row in on_day(database, day)}


def ranks(database: sqlite3.Connection, day: date) -> dict[str, int]:
    """Rang des demandes annulées pour le jour, que leur bloc n'est plus dans le plan pour
    garder (``occurrences.numbered``)."""
    found = {}
    for row in on_day(database, day):
        rank = row.device.rpartition(" #")[2]
        if row.request:
            found[row.request] = int(rank) if " #" in row.device and rank.isdigit() else 1
    return found


def cancel(
    database: sqlite3.Connection,
    day: date,
    device: str,
    now: datetime,
    request: str | None = None,
) -> None:
    """Annule la planification de ``device`` le jour ``day``. ``request`` : uid de la demande de
    son cycle, si connu ; déjà annulé, il garde sa demande (son bloc a quitté le plan)."""
    with database:
        database.execute("DELETE FROM day_cancellations WHERE day < ?", (day.isoformat(),))
        known = database.execute(
            "SELECT 1 FROM day_cancellations WHERE day = ? AND device = ?",
            (day.isoformat(), device),
        ).fetchone()
        if request is None and known:
            return
        database.execute(
            "INSERT INTO day_cancellations (day, target, device, created_at, request) "
            "VALUES (?, ?, ?, ?, ?) ON CONFLICT(day, target) DO NOTHING",
            (day.isoformat(), request or device, device, now.astimezone(UTC).isoformat(), request),
        )


def forget_request(database: sqlite3.Connection, request: str) -> int:
    """Oublie les annulations de la demande ``request`` (close : faite ou annulée)."""
    with database:
        cursor = database.execute("DELETE FROM day_cancellations WHERE request = ?", (request,))
    return cursor.rowcount


def forget_closed(database: sqlite3.Connection, day: date, open_requests: Collection[str]) -> int:
    """Oublie les annulations de ``day`` dont la demande n'est plus ouverte (uid absent de
    ``open_requests``) ; celles sans demande connue restent. Renvoie leur nombre."""
    rows = database.execute(
        "SELECT request FROM day_cancellations WHERE day = ? AND request IS NOT NULL",
        (day.isoformat(),),
    ).fetchall()
    closed = [str(row[0]) for row in rows if str(row[0]) not in open_requests]
    with database:
        database.executemany(
            "DELETE FROM day_cancellations WHERE day = ? AND request = ?",
            [(day.isoformat(), request) for request in closed],
        )
    return len(closed)


def restore(
    database: sqlite3.Connection, day: date, device: str, request: str | None = None
) -> bool:
    """Rend au calcul la demande ``request`` ; sans elle, le cycle nommé ``device``. False s'il
    n'était pas annulé."""
    with database:
        cursor = database.execute(
            "DELETE FROM day_cancellations WHERE day = ? AND target = ?"
            if request is not None
            else "DELETE FROM day_cancellations WHERE day = ? AND device = ?",
            (day.isoformat(), request if request is not None else device),
        )
    return cursor.rowcount > 0


def without_cancelled(data: PlanningInput, names: Iterable[str]) -> PlanningInput:
    """Entrée du calcul sans les planifications annulées du jour : la tâche reste dans la liste
    de Home Assistant, le calcul de demain la replacera. Un cycle est désigné par l'uid de sa
    demande (``targets``) ; à défaut par son identité
    (``TaskRequest.ident`` : l'équipement, et son rang à partir de son deuxième cycle du jour) :
    annuler le second cycle laisse le premier."""
    cancelled = set(names)
    if not cancelled:
        return data
    return replace(
        data,
        due_tasks=tuple(t for t in data.due_tasks if not {t.uid, t.ident} & cancelled),
        waiting_tasks=tuple(t for t in data.waiting_tasks if not {t.uid, t.ident} & cancelled),
        needs=tuple(n for n in data.needs if n.name not in cancelled),
        runtimes=tuple(r for r in data.runtimes if r.name not in cancelled),
    )


# --- Routes ------------------------------------------------------------------------------------

router = APIRouter()


class Cancelled(BaseModel):
    device: str  # nom de l'appareil dans le plan du jour
    # Uid de la demande que l'écran montrait ; aucun : besoin d'énergie, durée à placer, ou
    # client d'avant, le nom seul.
    request: str | None = None


def _today(request: Request) -> date:
    return datetime.now(UTC).astimezone(request.app.state.raw.zone).date()


@router.get("/api/planning/cancelled")
def list_cancelled(request: Request) -> list[Cancelled]:
    """Planifications annulées aujourd'hui."""
    return on_day(request.app.state.database, _today(request))


@router.post("/api/planning/cancelled", status_code=201)
def add_cancelled(request: Request, body: Cancelled) -> Cancelled:
    """Annule la planification d'un appareil pour aujourd'hui ; le calcul suivant ne le place
    plus (la page relance le calcul aussitôt)."""
    database, today = request.app.state.database, _today(request)
    stored = PlanStore(database).load("today")
    planning = stored.content.get("planning", []) if stored and stored.day == today else []
    uid = body.request or request_of(planning, body.device)
    device = (cycle_of(planning, uid) if uid else None) or body.device
    cancel(database, today, device, datetime.now(UTC), uid)
    return Cancelled(device=device, request=uid)


@router.delete("/api/planning/cancelled/{device}", status_code=204)
def remove_cancelled(request: Request, device: str, uid: str | None = None) -> Response:
    """Rend l'appareil au calcul ; 404 s'il n'était pas annulé."""
    database, today = request.app.state.database, _today(request)
    if not restore(database, today, device, uid):
        raise HTTPException(status_code=404, detail="not_cancelled")
    from wattslot.planning import forecast_archive  # il lit ce module

    forecast_archive.restored(database, today, device)
    return Response(status_code=204)
