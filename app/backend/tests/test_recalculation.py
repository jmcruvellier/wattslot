"""Calcul demandé par une action, garanti par le serveur (note 46)."""

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot.main import create_app
from wattslot.plan_changes import EFFECTS
from wattslot.planning import recalculation
from wattslot.planning.recalculation import Recalculation
from wattslot.planning.sources import ForecastUnavailable
from wattslot.storage.database import open_database

WRITES = {"POST", "PUT", "PATCH", "DELETE"}


def routes(app: Any) -> set[tuple[str, str]]:
    """Toutes les routes, celles des routeurs inclus comprises."""
    return {
        (method, path)
        for path, item in app.openapi()["paths"].items()
        for method in (name.upper() for name in item)
        if method in WRITES
    } | {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute)
        for method in (route.methods or set()) & WRITES
    }


def test_each_action_says_whether_it_changes_the_plan(tmp_path: Path) -> None:
    """Une route qui écrit s'ajoute à ``plan_changes.EFFECTS`` : sinon, son changement attendrait
    le calcul de l'heure sans que personne ne l'ait décidé."""
    found = routes(create_app(_settings(tmp_path)))

    assert found - set(EFFECTS) == set()
    assert set(EFFECTS) - found == set()  # une route retirée l'est aussi de la liste


class Work:
    """Calcul d'essai : ``hold`` le retient, ``errors`` le font échouer."""

    def __init__(self, tracked: Recalculation) -> None:
        self.tracked = tracked
        self.calls = 0
        self.errors: list[Exception] = []
        self.hold: asyncio.Event | None = None

    async def __call__(self) -> None:
        async with self.tracked.run():
            self.calls += 1
            if self.hold is not None:
                await self.hold.wait()
            if self.errors:
                raise self.errors.pop(0)


def scene(
    tmp_path: Path, play: Callable[[Recalculation, Work], Awaitable[None]], start: bool = True
) -> None:
    database = open_database(tmp_path)

    async def played() -> None:
        tracked = Recalculation(database)
        work = Work(tracked)
        if start:
            tracked.start(work, lambda: True)
        try:
            await asyncio.wait_for(play(tracked, work), 10)
        finally:
            await tracked.stop()

    asyncio.run(played())
    database.close()


def test_a_change_is_computed_without_the_screen(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        assert tracked.progress().state == "idle"
        before = tracked.progress().runs
        await tracked.changed()
        assert await tracked.settled() is None
        assert work.calls == 1
        assert tracked.progress().state == "idle"
        assert tracked.progress().runs == before + 1

    scene(tmp_path, play)


def test_changes_made_during_a_run_share_the_next_one(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        work.hold = asyncio.Event()
        await tracked.changed()
        while not work.calls:
            await asyncio.sleep(0)
        assert tracked.progress().state == "running"
        first = asyncio.create_task(tracked.settled())
        await asyncio.sleep(0)
        for _ in range(3):
            await tracked.changed()
        last = asyncio.create_task(tracked.settled())
        work.hold.set()
        assert await first is None
        assert await last is None
        assert work.calls == 2

    scene(tmp_path, play)


def test_the_hourly_run_counts_for_what_came_before_it(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        tracked.wanted = 1  # enregistré, sa boucle pas encore réveillée
        async with tracked.run():  # calcul de l'heure
            pass
        assert await tracked.settled() is None
        assert work.calls == 0

    scene(tmp_path, play)


@pytest.mark.parametrize(
    ("error", "code"),
    [(ForecastUnavailable("2026-11-10"), "no_forecast"), (ValueError("x"), "internal")],
)
def test_a_failure_is_told_and_the_next_run_repairs_it(
    tmp_path: Path, error: Exception, code: str
) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        work.errors = [error]
        await tracked.changed()
        assert await tracked.settled() == code
        assert tracked.error == code
        assert tracked.progress().state == "idle"  # il attend le calcul de l'heure
        await asyncio.sleep(0.02)
        assert work.calls == 1
        await work()
        assert tracked.error is None
        assert await tracked.settled() is None

    scene(tmp_path, play)


def test_a_failure_after_shared_changes_is_not_tried_twice(tmp_path: Path) -> None:
    """Le changement arrivé pendant un calcul est pris par le suivant : si celui-ci échoue, il
    attend l'heure, sans nouvel essai immédiat."""

    async def play(tracked: Recalculation, work: Work) -> None:
        work.hold = asyncio.Event()
        await tracked.changed()
        while not work.calls:
            await asyncio.sleep(0)
        await tracked.changed()
        work.hold.set()
        while work.calls < 2:
            work.errors = [ValueError("x")] if tracked.done else []
            await asyncio.sleep(0)
        assert await tracked.settled() == "internal"
        await asyncio.sleep(0.05)
        assert work.calls == 2

    scene(tmp_path, play)


def test_a_lost_connection_is_tried_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(recalculation, "CONNECTION_RETRIES_S", (0.3, 0.01))

    async def play(tracked: Recalculation, work: Work) -> None:
        work.errors = [HTTPException(status_code=503), ConnectionError()]
        await tracked.changed()
        assert await tracked.settled() == "connection"
        while tracked.done < tracked.wanted:
            await asyncio.sleep(0.01)
        assert work.calls == 3
        assert tracked.error is None

    scene(tmp_path, play)


def test_a_change_waiting_at_shutdown_is_computed_at_startup(tmp_path: Path) -> None:
    async def stopped(tracked: Recalculation, work: Work) -> None:
        work.hold = asyncio.Event()
        await tracked.changed()
        while not work.calls:
            await asyncio.sleep(0)

    async def started(tracked: Recalculation, work: Work) -> None:
        while work.calls == 0 or tracked.progress().state == "running":
            await asyncio.sleep(0)
        assert await tracked.settled() is None
        assert work.calls == 1

    async def again(tracked: Recalculation, work: Work) -> None:
        await asyncio.sleep(0.02)
        assert work.calls == 0

    scene(tmp_path, stopped)
    scene(tmp_path, started)
    scene(tmp_path, again)


def test_only_a_successful_action_asks_for_a_run(tmp_path: Path) -> None:
    """Sans Home Assistant, rien ne peut calculer : l'action réussit, l'attente dit pourquoi."""
    with TestClient(create_app(_settings(tmp_path))) as api:
        app: Any = api.app
        tracked: Recalculation = app.state.recalculation
        assert api.get("/api/planning/settled").status_code == 200
        assert api.get("/api/planning/progress").json()["state"] == "idle"

        assert api.delete("/api/planning/cancelled/Inconnu").status_code == 404
        assert api.put("/api/settings/sleep", json={"sleep": {}}).status_code in (200, 422)
        assert tracked.wanted == 0

        body = {"device": "Lave-vaisselle", "start_min": 720}
        assert api.post("/api/planning/choices", json=body).status_code == 201
        assert tracked.wanted == 1
        answer = api.get("/api/planning/settled")
        assert (answer.status_code, answer.json()["detail"]) == (503, "connection")


def test_confirming_the_first_cycle_changes_nothing(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        app: Any = api.app
        tracked: Recalculation = app.state.recalculation
        assert api.post("/api/planning/launched", json={"device": "Lave-linge"}).is_success
        assert api.delete("/api/planning/launched/Lave-linge").is_success
        assert tracked.wanted == 0
        assert api.post("/api/planning/launched", json={"device": "Lave-linge #2"}).is_success
        assert tracked.wanted == 1
