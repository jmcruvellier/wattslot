"""Première prévision de chaque jour, gardée ``KEPT_DAYS`` jours pour expliquer ses écarts.

Les plans ne gardent qu'hier et aujourd'hui. Deux tables, parce que leurs règles sont contraires :

- ``first_forecasts`` : écrite une fois par jour, **jamais réécrite** par un calcul suivant ; un
  jour sans première prévision gardée le reste, rien n'est reconstitué ;
- ``day_decisions`` : ce qui a été décidé ensuite (départ choisi, demande, annulation, charge
  réglée), complété à chaque calcul du jour et une dernière fois à minuit. Sans elles, une charge
  demandée passerait plus tard pour une erreur de prévision.

Un appareil y est nommé comme ce jour-là ; sa clé est gardée à côté, pour le retrouver s'il a été
renommé depuis.
"""

import json
import logging
import sqlite3
from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta
from typing import Any, Literal

from wattslot import user_requests
from wattslot.home_model import HomeModel
from wattslot.planning import announced, cancelled, forecast_accuracy
from wattslot.planning.forecast_gaps import DEVICES_KEY, Decisions
from wattslot.planning.merge import GRID_CHARGE
from wattslot.planning.store import PlanStore
from wattslot.views.display import phase_hours, programmed_grid

logger = logging.getLogger(__name__)

KEPT_DAYS = 90
INITIAL_KEY = "prevision_initiale"  # dans le plan du jour


@dataclass(frozen=True)
class Kept:
    initial: dict[str, Any] | None = None  # telle qu'elle a été écrite, aux noms d'aujourd'hui
    decisions: Decisions | None = None


def decisions_of(
    database: sqlite3.Connection, home: HomeModel, day: date, plan: Mapping[str, Any]
) -> Decisions:
    """Ce qui a été décidé après la première prévision du jour, lu dans le plan gardé et dans les
    demandes : un écart qui en vient n'est pas une erreur de prévision."""
    initial = plan.get(INITIAL_KEY)
    made = forecast_accuracy.made_at(initial) if isinstance(initial, Mapping) else None
    if made is None:
        return Decisions()
    names = {device.key: device.name for device in home.devices}
    chosen, replanned = set(), defaultdict(list)
    for item in plan.get("planning", []):
        name = item.get("equipement")
        reasons = (item.get("explication") or {}).get("raisons") or []
        if any(reason.get("code") == "chosen" for reason in reasons):
            chosen.add(name)
        told = item.get("annonce") or item
        start, end = told.get("debut_min"), told.get("fin_min")
        # Un cycle lancé sans créneau annoncé est calé sur son départ réel : rien de décidé.
        started = any(reason.get("code") == "launched" for reason in reasons)
        if start is not None and end is not None and ("annonce" in item or not started):
            replanned[name].append((start / 60, end / 60))
    asked: dict[str, int] = {}
    for request in user_requests.on_day(database, day, made.tzinfo):
        local = request.created_at.astimezone(made.tzinfo)
        if local > made and local.date() == day and request.device in names:
            asked.setdefault(names[request.device], local.hour * 60 + local.minute)
    charge: dict[int, Literal["programmed", "set"]] = {}
    for hour, kwh in phase_hours(plan.get(GRID_CHARGE) or {}).items():
        if kwh > 0:
            charge[hour] = "set"
    for hour in programmed_grid(plan):
        charge[hour] = "programmed"
    return Decisions(
        chosen=frozenset(chosen),
        asked=asked,
        cancelled=frozenset(
            row.device.rpartition(" #")[0] or row.device for row in cancelled.on_day(database, day)
        ),
        replanned=dict(replanned),
        charge=charge,
        announced=announced.changes_since(database, day, made),
    )


def complete(former: Decisions | None, found: Decisions, day: date, now: datetime) -> Decisions:
    """Décisions du moment, avec celles déjà notées que leur source a oubliées : une annulation
    dont la demande est close, une charge des heures passées. ``now`` : à l'heure de la maison."""
    if former is None:
        return found
    past = now.hour if now.date() == day else 24
    charge = {hour: how for hour, how in former.charge.items() if hour < past}
    return replace(
        found,
        asked={**former.asked, **found.asked},
        cancelled=former.cancelled | found.cancelled,
        charge={**charge, **found.charge},
    )


def keep(
    database: sqlite3.Connection,
    home: HomeModel,
    day: date,
    plan: Mapping[str, Any],
    now: datetime,
) -> None:
    """Note la première prévision de ``day`` si elle ne l'est pas, complète ses décisions, et
    retire les jours trop anciens. ``plan`` : le plan gardé de ce jour. Un échec est journalisé :
    il ne doit pas faire perdre le plan."""
    try:
        initial = plan.get(INITIAL_KEY)
        if not isinstance(initial, Mapping):
            return
        found = complete(
            _decisions(database, day), decisions_of(database, home, day, plan), day, now
        )
        oldest = now.date() - timedelta(days=KEPT_DAYS)
        with database:
            database.execute(
                "INSERT INTO first_forecasts (day, content, devices) VALUES (?, ?, ?) "
                "ON CONFLICT(day) DO NOTHING",
                (
                    day.isoformat(),
                    json.dumps(initial, ensure_ascii=False),
                    json.dumps({one.name: one.key for one in home.devices}, ensure_ascii=False),
                ),
            )
            database.execute(
                "INSERT INTO day_decisions (day, content) VALUES (?, ?) "
                "ON CONFLICT(day) DO UPDATE SET content = excluded.content",
                (day.isoformat(), _dumps(found)),
            )
            for table in ("first_forecasts", "day_decisions"):
                database.execute(f"DELETE FROM {table} WHERE day < ?", (oldest.isoformat(),))
    except Exception:
        logger.exception("Première prévision du %s : écriture impossible", day)


def keep_yesterday(
    database: sqlite3.Connection, home: HomeModel, today: date, now: datetime
) -> None:
    """Note aussi la veille, dont le plan est encore gardé, si elle ne l'est pas : le jour de la
    mise à jour, sa vraie première prévision allait sinon être perdue à minuit."""
    stored = PlanStore(database).load("yesterday")
    if stored is None or stored.day != today - timedelta(days=1):
        return
    known = database.execute(
        "SELECT 1 FROM first_forecasts WHERE day = ?", (stored.day.isoformat(),)
    ).fetchone()
    if known is None and isinstance(stored.content, Mapping):
        keep(database, home, stored.day, stored.content, now)


def restored(database: sqlite3.Connection, day: date, device: str) -> None:
    """Oublie l'annulation notée de ``device`` : elle vient d'être rétablie."""
    former = _decisions(database, day)
    if former is None:
        return
    name = device.rpartition(" #")[0] or device
    kept = replace(former, cancelled=former.cancelled - {name})
    with database:
        database.execute(
            "UPDATE day_decisions SET content = ? WHERE day = ?", (_dumps(kept), day.isoformat())
        )


def load(
    database: sqlite3.Connection,
    home: HomeModel,
    day: date,
    plan: Mapping[str, Any] | None,
    now: datetime,
) -> Kept:
    """Première prévision de ``day`` et ses décisions. ``plan`` : son plan, s'il est encore gardé ;
    il dit ce qui a été décidé depuis le dernier calcul, et sert seul tant que ce jour n'est pas
    noté."""
    row = database.execute(
        "SELECT content, devices FROM first_forecasts WHERE day = ?", (day.isoformat(),)
    ).fetchone()
    initial = json.loads(row[0]) if row else (plan or {}).get(INITIAL_KEY)
    if not isinstance(initial, Mapping):
        return Kept()
    decisions = _decisions(database, day)
    if plan:
        decisions = complete(decisions, decisions_of(database, home, day, plan), day, now)
    current = {one.key: one.name for one in home.devices}
    names = {
        former: current[key]
        for former, key in (json.loads(row[1]) if row else {}).items()
        if current.get(key, former) != former
    }
    if names:
        initial, decisions = _renamed(initial, names), _renamed_decisions(decisions, names)
    return Kept(initial=dict(initial), decisions=decisions)


def _renamed(initial: Mapping[str, Any], names: Mapping[str, str]) -> dict[str, Any]:
    planned = initial.get(DEVICES_KEY)
    if not isinstance(planned, Mapping):
        return dict(initial)
    return {**initial, DEVICES_KEY: {names.get(name, name): kwh for name, kwh in planned.items()}}


def _renamed_decisions(found: Decisions | None, names: Mapping[str, str]) -> Decisions | None:
    if found is None:
        return None
    return replace(
        found,
        chosen=frozenset(names.get(name, name) for name in found.chosen),
        asked={names.get(name, name): at for name, at in found.asked.items()},
        cancelled=frozenset(names.get(name, name) for name in found.cancelled),
        replanned={names.get(name, name): spans for name, spans in found.replanned.items()},
    )


def _dumps(found: Decisions) -> str:
    values = {
        "chosen": sorted(found.chosen),
        "asked": dict(found.asked),
        "cancelled": sorted(found.cancelled),
        "replanned": {
            name: [list(span) for span in all_] for name, all_ in found.replanned.items()
        },
        "charge": {str(hour): how for hour, how in sorted(found.charge.items())},
        "announced": {
            name: {str(hour): kwh for hour, kwh in sorted(hours.items())}
            for name, hours in found.announced.items()
        },
    }
    return json.dumps({key: value for key, value in values.items() if value}, ensure_ascii=False)


def _decisions(database: sqlite3.Connection, day: date) -> Decisions | None:
    row = database.execute(
        "SELECT content FROM day_decisions WHERE day = ?", (day.isoformat(),)
    ).fetchone()
    if row is None:
        return None
    values = json.loads(row[0])
    return Decisions(
        chosen=frozenset(values.get("chosen", ())),
        asked=values.get("asked", {}),
        cancelled=frozenset(values.get("cancelled", ())),
        replanned={
            name: [(float(start), float(end)) for start, end in spans]
            for name, spans in values.get("replanned", {}).items()
        },
        charge={int(hour): how for hour, how in values.get("charge", {}).items()},
        announced={
            name: {int(hour): float(kwh) for hour, kwh in hours.items()}
            for name, hours in values.get("announced", {}).items()
        },
    )
