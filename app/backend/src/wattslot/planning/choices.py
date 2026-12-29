"""Départs choisis par l'utilisateur (« Prochaine action », Planning) parmi les autres départs
que le plan propose, ou à une heure de son choix : un par appareil et par jour, gardés en base et
imposés au calcul de ce jour (``PlanningInput.chosen_starts``). Aujourd'hui, demain ou un jour de
l'horizon (jusqu'à J+6) : le calcul de demain et celui de l'horizon les prennent aussi. « Revenir
au choix du calcul » l'efface. Un choix d'un jour passé ne sert plus.

Un choix vaut pour une demande (``request`` : uid de la tâche du bloc choisi, lu dans le plan
gardé) : quand elle est close, il est oublié (``forget_closed``). Attaché au seul nom de
l'appareil, le départ choisi d'une lessive déjà faite valait encore pour la lessive demandée
ensuite, dont le calcul ne gelait plus le premier bloc (constaté le 20/11/2026). Il est gardé sous
cet uid (``target``), et retraduit en cycle à chaque calcul (``by_cycle``) : le numéro d'un cycle
change d'un jour à l'autre, ou quand une autre demande du même appareil est annulée.
"""

import sqlite3
from collections.abc import Collection, Iterable, Mapping
from datetime import UTC, date, datetime, timedelta
from typing import TypeVar

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from wattslot.planning.inputs import TaskRequest
from wattslot.planning.reference import ident
from wattslot.planning.store import PlanStore

DAY_MIN = 24 * 60
LAST_DAY = 6  # J+6, dernier jour de l'horizon

T = TypeVar("T")


def load(database: sqlite3.Connection, day: date) -> dict[str, int]:
    """Départs choisis d'un jour : cible (uid de la demande ; à défaut, nom de l'appareil) →
    minutes depuis minuit."""
    rows = database.execute(
        "SELECT target, start_min FROM start_choices WHERE day = ?", (day.isoformat(),)
    )
    return {str(target): int(start) for target, start in rows}


def by_cycle(values: Mapping[str, T], tasks: Iterable[TaskRequest]) -> dict[str, T]:
    """Valeurs par cible (``load``) rendues à l'identité que porte, dans ce calcul, le cycle de
    chaque demande. Une cible absente de ``tasks`` reste telle quelle : un nom d'appareil, ou
    l'uid d'une demande qui ne tourne pas ce jour-là, que rien ne porte."""
    cycles = {task.uid: task.ident for task in tasks if task.uid}
    return {cycles.get(target, target): value for target, value in values.items()}


def load_days(database: sqlite3.Connection, days: Iterable[date]) -> dict[date, dict[str, int]]:
    """Départs choisis de plusieurs jours (horizon) ; jours sans choix absents."""
    found = {day: load(database, day) for day in days}
    return {day: chosen for day, chosen in found.items() if chosen}


def choose(
    database: sqlite3.Connection,
    day: date,
    device: str,
    start_min: int,
    now: datetime,
    today: date | None = None,
    request: str | None = None,
) -> None:
    """Impose ``start_min`` à ``device`` le jour ``day`` ; les choix d'avant ``today`` (par
    défaut ``day``) sont oubliés. ``request`` : uid de la demande du bloc choisi, si connu."""
    with database:
        database.execute("DELETE FROM start_choices WHERE day < ?", ((today or day).isoformat(),))
        # Choix d'avant, sans demande connue, du même cycle : remplacé.
        database.execute(
            "DELETE FROM start_choices WHERE day = ? AND target = ?", (day.isoformat(), device)
        )
        database.execute(
            "INSERT INTO start_choices (day, target, device, start_min, created_at, request) "
            "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(day, target) DO UPDATE SET "
            "start_min = excluded.start_min, created_at = excluded.created_at, "
            "device = excluded.device",
            (
                day.isoformat(),
                request or device,
                device,
                start_min,
                now.astimezone(UTC).isoformat(),
                request,
            ),
        )


def forget_request(database: sqlite3.Connection, request: str) -> int:
    """Oublie les choix de la demande ``request`` (close), quel que soit leur jour."""
    with database:
        cursor = database.execute("DELETE FROM start_choices WHERE request = ?", (request,))
    return cursor.rowcount


def forget_closed(database: sqlite3.Connection, day: date, open_requests: Collection[str]) -> int:
    """Oublie les choix de ``day`` dont la demande n'est plus ouverte (uid absent de
    ``open_requests``) ; les choix sans demande connue restent. Renvoie leur nombre."""
    rows = database.execute(
        "SELECT request FROM start_choices WHERE day = ? AND request IS NOT NULL",
        (day.isoformat(),),
    ).fetchall()
    closed = [str(row[0]) for row in rows if str(row[0]) not in open_requests]
    with database:
        database.executemany(
            "DELETE FROM start_choices WHERE day = ? AND request = ?",
            [(day.isoformat(), request) for request in closed],
        )
    return len(closed)


def request_of(planning: Iterable[Mapping[str, object]], device: str) -> str | None:
    """Uid de la demande du bloc ``device`` (identité du cycle) dans un plan gardé."""
    for item in planning:
        name, rank = item.get("equipement"), item.get("rang")
        if isinstance(name, str) and ident(name, rank if isinstance(rank, int) else None) == device:
            found = item.get("demande")
            return found if isinstance(found, str) else None
    return None


def cycle_of(planning: Iterable[Mapping[str, object]], request: str) -> str | None:
    """Identité du cycle qui porte la demande ``request`` dans un plan gardé."""
    for item in planning:
        name, rank = item.get("equipement"), item.get("rang")
        if item.get("demande") == request and isinstance(name, str):
            return ident(name, rank if isinstance(rank, int) else None)
    return None


def clear(database: sqlite3.Connection, day: date, device: str, request: str | None = None) -> bool:
    """Oublie le départ choisi de la demande ``request`` ; sans elle, celui du cycle nommé
    ``device``. False s'il n'y en avait pas."""
    with database:
        cursor = database.execute(
            "DELETE FROM start_choices WHERE day = ? AND target = ?"
            if request is not None
            else "DELETE FROM start_choices WHERE day = ? AND device = ?",
            (day.isoformat(), request if request is not None else device),
        )
    return cursor.rowcount > 0


# --- Routes ------------------------------------------------------------------------------------

router = APIRouter()


class Choice(BaseModel):
    device: str  # nom de l'appareil dans le plan du jour
    start_min: int = Field(ge=0, lt=DAY_MIN)
    day: date | None = None  # aucun : aujourd'hui
    # Uid de la demande que l'écran montrait ; aucun : client d'avant, le nom seul.
    request: str | None = None


def _today(request: Request) -> date:
    return datetime.now(UTC).astimezone(request.app.state.raw.zone).date()


def _day(request: Request, day: date | None) -> date:
    """Jour d'un choix, d'aujourd'hui à J+6 ; 422 en dehors."""
    today = _today(request)
    if day is None:
        return today
    if not today <= day <= today + timedelta(days=LAST_DAY):
        raise HTTPException(status_code=422, detail="day_out_of_horizon")
    return day


@router.get("/api/planning/choices")
def list_choices(request: Request, day: date | None = None) -> list[Choice]:
    """Départs choisis d'un jour (par défaut aujourd'hui)."""
    rows = request.app.state.database.execute(
        "SELECT device, start_min, request FROM start_choices WHERE day = ? ORDER BY device",
        (_day(request, day).isoformat(),),
    )
    return [
        Choice(device=device, start_min=start, day=day, request=uid) for device, start, uid in rows
    ]


@router.post("/api/planning/choices", status_code=201)
def add_choice(request: Request, body: Choice) -> Choice:
    """Impose un départ à un appareil pour un jour d'aujourd'hui à J+6 ; le calcul suivant le
    prend en compte (la page relance le calcul aussitôt)."""
    day = _day(request, body.day)
    today = _today(request)
    # Plan gardé du jour choisi (aujourd'hui, demain) : la demande du bloc ; au-delà, inconnue.
    kind = "today" if day == today else "tomorrow" if day == today + timedelta(days=1) else None
    stored = PlanStore(request.app.state.database).load(kind) if kind else None
    planning = stored.content.get("planning", []) if stored and stored.day == day else []
    choose(
        request.app.state.database,
        day,
        body.device,
        body.start_min,
        datetime.now(UTC),
        today=today,
        request=body.request or request_of(planning, body.device),
    )
    return body


@router.delete("/api/planning/choices/{device}", status_code=204)
def remove_choice(
    request: Request, device: str, day: date | None = None, uid: str | None = None
) -> Response:
    """Rend le départ de l'appareil au calcul ; 404 s'il n'y avait pas de choix."""
    if not clear(request.app.state.database, _day(request, day), device, uid):
        raise HTTPException(status_code=404, detail="no_choice")
    return Response(status_code=204)
