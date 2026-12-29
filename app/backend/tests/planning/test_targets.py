"""Chaque action vise la demande affichée, pas un numéro qui peut changer (29/12/2026)."""

import asyncio
import sqlite3
from collections.abc import Iterator
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

from tests.planning.test_assemble import TODAY, client, local
from tests.planning.test_runner import answers, context, reader_with_history
from tests.test_health import _settings
from wattslot import user_requests
from wattslot.main import create_app
from wattslot.planning import cancelled, choices, declared
from wattslot.planning.inputs import TaskRequest
from wattslot.planning.reference import ident
from wattslot.planning.runner import Context, run
from wattslot.planning.store import PlanStore
from wattslot.storage.database import MIGRATIONS, migrate, open_database

PUBLISHED = 39  # migrations d'avant les demandes visées par leur identifiant


def home(tmp_path: Path) -> Context:
    """Maison d'essai sans tâche dans la liste de Home Assistant : seules les demandes comptent."""
    found = answers()
    found["call_service"] = {"response": {"todo.maison": {"items": []}}}
    return replace(context(tmp_path, reader_with_history()), client=client(found))


def asked(ctx: Context, count: int) -> list[str]:
    """``count`` demandes de lave-linge pour aujourd'hui, dans l'ordre ; leurs uid."""
    key = "washer"
    now = local(TODAY, 8)
    return [
        f"app-{user_requests.ask(ctx.database, key, TODAY, now, another=True).id}"
        for _ in range(count)
    ]


def compute(ctx: Context, minute: int) -> dict[str, Any]:
    """Un calcul ; blocs du plan du jour, par demande."""
    assert asyncio.run(run(ctx, local(TODAY, 9, minute), manual=True)).errors == []
    plan = PlanStore(ctx.database).load("today")
    assert plan is not None
    return {b["demande"]: b for b in plan.content["planning"] if b.get("demande")}


def test_a_cancelled_cycle_stays_cancelled_when_the_first_request_goes(tmp_path: Path) -> None:
    ctx = home(tmp_path)
    first, second = asked(ctx, 2)
    blocks = compute(ctx, 20)
    name = ident("washer", blocks[second].get("rang"))
    cancelled.cancel(ctx.database, TODAY, name, datetime.now(UTC), request=second)
    assert second not in compute(ctx, 25)

    user_requests.close(
        ctx.database, int(first[4:]), user_requests.Status.CANCELLED, local(TODAY, 9, 26)
    )
    assert second not in compute(ctx, 30)
    # Et une nouvelle demande est placée, elle.
    (third,) = asked(ctx, 1)
    blocks = compute(ctx, 35)
    assert third in blocks and second not in blocks


def test_a_chosen_start_follows_its_request_when_another_one_goes(tmp_path: Path) -> None:
    ctx = home(tmp_path)
    first, second = asked(ctx, 2)
    cancelled.cancel(ctx.database, TODAY, "washer", datetime.now(UTC), request=first)
    blocks = compute(ctx, 20)
    name = ident("washer", blocks[second].get("rang"))
    choices.choose(ctx.database, TODAY, name, 20 * 60, datetime.now(UTC), request=second)
    assert compute(ctx, 25)[second]["debut_min"] == 20 * 60

    user_requests.close(
        ctx.database, int(first[4:]), user_requests.Status.CANCELLED, local(TODAY, 9, 26)
    )
    (third,) = asked(ctx, 1)
    blocks = compute(ctx, 30)
    assert blocks[second]["debut_min"] == 20 * 60
    assert blocks[third]["debut_min"] != 20 * 60


def test_a_start_chosen_for_tomorrow_moves_its_own_request(tmp_path: Path) -> None:
    """Les deux demandes ont chacune leur jour : les plans de demain et d'aujourd'hui nomment
    tous deux « washer » le cycle qu'ils portent. L'heure choisie demain est celle de demain."""
    ctx = home(tmp_path)
    tomorrow = TODAY + timedelta(days=1)
    now = local(TODAY, 8)
    today_request = user_requests.ask(ctx.database, "washer", TODAY, now, another=True)
    later = user_requests.ask(ctx.database, "washer", tomorrow, now, another=True, flexible=True)
    first, second = f"app-{today_request.id}", f"app-{later.id}"
    compute(ctx, 20)
    choices.choose(
        ctx.database, tomorrow, "washer", 15 * 60, datetime.now(UTC), today=TODAY, request=second
    )
    blocks = compute(ctx, 25)
    assert first in blocks and second not in blocks
    plan = PlanStore(ctx.database).load("tomorrow")
    assert plan is not None
    placed = {b["demande"]: b["heure_debut"] for b in plan.content["planning"] if b.get("demande")}
    assert placed[second] == 15 and first not in placed


def test_starts_chosen_for_two_requests_of_the_same_day_are_both_kept(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    now = datetime.now(UTC)
    # Même nom au moment du choix : la seconde n'était pas encore dans ce plan.
    choices.choose(database, TODAY, "washer", 600, now, request="app-1")
    choices.choose(database, TODAY, "washer", 900, now, request="app-2")
    assert choices.load(database, TODAY) == {"app-1": 600, "app-2": 900}
    assert choices.clear(database, TODAY, "washer", "app-1")
    assert not choices.clear(database, TODAY, "washer", "app-1")
    assert choices.load(database, TODAY) == {"app-2": 900}
    tasks = [TaskRequest(name="washer", uid="app-2", rank=2), TaskRequest(name="washer", rank=1)]
    assert choices.by_cycle(choices.load(database, TODAY), tasks) == {"washer #2": 900}
    assert choices.forget_request(database, "app-2") == 1


def test_the_choices_of_an_earlier_version_are_kept(tmp_path: Path) -> None:
    connection = sqlite3.connect(tmp_path / "base.db")
    connection.execute(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT)"
    )
    for version, statement in enumerate(MIGRATIONS[:PUBLISHED], start=1):
        connection.execute(statement)
        connection.execute("INSERT INTO schema_migrations (version) VALUES (?)", (version,))
    day = TODAY.isoformat()
    connection.executemany(
        "INSERT INTO chosen_starts (day, device, start_min, created_at, request) "
        "VALUES (?, ?, ?, ?, ?)",
        [(day, "washer #2", 900, "2026-01-01", "app-2"), (day, "Piscine", 60, "2026-01-01", None)],
    )
    connection.execute(
        "INSERT INTO cancelled_tasks (day, device, created_at, request) VALUES (?, ?, ?, ?)",
        (day, "washer #2", "2026-01-01", "app-2"),
    )
    migrate(connection)
    assert choices.load(connection, TODAY) == {"app-2": 900, "Piscine": 60}
    assert cancelled.targets(connection, TODAY) == {"app-2"}
    assert cancelled.ranks(connection, TODAY) == {"app-2": 2}


@pytest.fixture
def api(tmp_path: Path) -> Iterator[TestClient]:
    with TestClient(create_app(_settings(tmp_path))) as client:
        yield client


def three(api: TestClient) -> tuple[list[int], date]:
    """Trois demandes de lave-linge, cycles 1 à 3 du plan du jour."""
    app: Any = api.app
    database = app.state.database
    today = datetime.now(UTC).astimezone(app.state.raw.zone).date()
    now = datetime.now(UTC)
    ids = [user_requests.ask(database, "washer", today, now, another=True).id for _ in range(3)]
    planning = [
        {"equipement": "Lave-linge", "heure_debut": 9 + n, "demande": f"app-{i}", "rang": n + 1}
        for n, i in enumerate(ids)
    ]
    PlanStore(database).save("today", today, {"planning": planning}, 0.1, False)
    return ids, today


def state(api: TestClient, day: date) -> dict[str, Any]:
    """Tout ce qu'une action peut changer, par demande."""
    app: Any = api.app
    database = app.state.database
    return {
        f"app-{r.id}": (
            r.status.value,
            r.latest,
            r.finish_hour,
            r.flexible,
            f"app-{r.id}" in cancelled.targets(database, day),
            choices.load(database, day).get(f"app-{r.id}"),
            f"app-{r.id}" in {launch.request for launch in declared.launches(database, day)},
        )
        for r in user_requests.recent(database, datetime.now(UTC))
    }


@pytest.mark.parametrize("position", [0, 1, 2])
def test_every_action_changes_only_the_request_shown(api: TestClient, position: int) -> None:
    ids, day = three(api)
    shown = ids[position]
    uid = f"app-{shown}"
    name = "Lave-linge" if position == 0 else f"Lave-linge #{position + 1}"
    path = f"/api/planning/{{}}/{quote(name)}?uid={uid}"
    named = {"device": name, "request": uid}
    actions: list[tuple[str, str, dict[str, Any] | None]] = [
        ("PUT", f"/api/requests/{shown}", {"latest": "2030-01-02", "finish_hour": 12}),
        ("POST", "/api/planning/choices", {**named, "start_min": 1200}),
        ("DELETE", path.format("choices"), None),
        ("POST", "/api/planning/launched", named),
        ("DELETE", path.format("launched"), None),
        ("POST", "/api/planning/cancelled", named),
        ("DELETE", path.format("cancelled"), None),
        ("POST", f"/api/requests/{shown}/done", None),
    ]
    before = state(api, day)
    for method, url, body in actions:
        assert api.request(method, url, json=body).status_code < 300, url
        after = state(api, day)
        assert {u for u in after if after[u] != before[u]} == {uid}, url
        before = after
    assert api.put(f"/api/requests/{shown}", json={}).status_code == 409  # close
    assert api.put("/api/requests/999", json={}).status_code == 404


def test_cancelling_a_request_leaves_the_two_others(api: TestClient) -> None:
    ids, day = three(api)
    before = state(api, day)
    assert api.delete(f"/api/requests/{ids[0]}").status_code == 200
    after = state(api, day)
    assert after[f"app-{ids[0]}"][0] == "cancelled"
    assert [after[f"app-{i}"] for i in ids[1:]] == [before[f"app-{i}"] for i in ids[1:]]


def test_a_named_action_follows_the_request_after_a_renumbering(api: TestClient) -> None:
    """L'écran montre encore « #2 » quand le plan l'appelle déjà « Lave-linge »."""
    ids, day = three(api)
    app: Any = api.app
    uid = f"app-{ids[1]}"
    PlanStore(app.state.database).save(
        "today",
        day,
        {
            "planning": [
                {"equipement": "Lave-linge", "heure_debut": 10, "demande": uid},
                {
                    "equipement": "Lave-linge",
                    "heure_debut": 12,
                    "rang": 2,
                    "demande": f"app-{ids[2]}",
                },
            ]
        },
        0.1,
        False,
    )
    body = {"device": "Lave-linge #2", "request": uid}
    done = api.post("/api/planning/cancelled", json=body)
    assert done.json() == {"device": "Lave-linge", "request": uid}
    assert cancelled.targets(app.state.database, day) == {uid}
