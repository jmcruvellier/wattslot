"""Calcul demandé par une action, garanti par le serveur (note 46)."""

import asyncio
import threading
from collections.abc import Awaitable, Callable, Collection
from datetime import UTC, date, datetime, timedelta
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
from wattslot.user_requests import Outcome, UserRequest, outcome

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
        # Demande paire : placée ; impaire : sans créneau ; à partir de 90 : plus en attente.
        tracked = Recalculation(
            database,
            lambda ids: Outcome(
                placed=[one for one in sorted(ids) if one < 90 and one % 2 == 0],
                unplaced=[one for one in sorted(ids) if one < 90 and one % 2],
            ),
        )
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
        assert tracked.progress().state == "failed"  # il attend « Réessayer », ou l'heure
        await asyncio.sleep(0.02)
        assert work.calls == 1
        await work()
        assert tracked.error is None
        assert await tracked.settled() is None
        assert tracked.progress().state == "idle"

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


# ---- Demandes regroupées


def test_grouped_requests_wait_for_the_end_of_the_planning(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        await tracked.changed(grouped=True, asked=[2])
        await tracked.changed(grouped=True, asked=[4])
        await asyncio.sleep(0.03)
        assert work.calls == 0
        assert tracked.progress().state == "planned"
        assert tracked.progress().asked == [2, 4]
        assert await tracked.settled() is None  # elles ne retiennent personne
        tracked.release()
        assert tracked.progress().state == "waiting"
        assert await tracked.settled() is None
        assert work.calls == 1
        told = tracked.progress()
        assert (told.state, told.asked, told.placed) == ("idle", [], [2, 4])
        tracked.release()  # plus rien à calculer
        await asyncio.sleep(0.02)
        assert work.calls == 1

    scene(tmp_path, play)


def test_the_pause_starts_the_run_and_a_gesture_delays_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recalculation, "PAUSE_S", 0.4)
    monkeypatch.setattr(recalculation, "LIMIT_S", 1.0)

    async def play(tracked: Recalculation, work: Work) -> None:
        clock = asyncio.get_running_loop().time
        tracked.keep()  # sans changement en attente, un geste ne prévoit rien
        assert tracked.progress().state == "idle"
        start = clock()
        await tracked.changed(grouped=True)
        while not work.calls:  # des gestes sans fin : la limite l'emporte
            tracked.keep()
            await asyncio.sleep(0.05)
        assert 0.9 < clock() - start < 3
        await tracked.settled()
        start = clock()
        await tracked.changed(grouped=True)
        while work.calls < 2:
            await asyncio.sleep(0.02)
        assert 0.35 < clock() - start < 0.95  # une seule pause, sans geste

    scene(tmp_path, play)


def test_another_run_takes_the_grouped_requests_along(tmp_path: Path) -> None:
    """« Fait » ou le calcul de l'heure : rien ne reste à calculer ensuite."""

    async def play(tracked: Recalculation, work: Work) -> None:
        await tracked.changed(grouped=True, asked=[2])
        await tracked.changed()
        assert await tracked.settled() is None
        assert (work.calls, tracked.progress().state) == (1, "idle")
        await tracked.changed(grouped=True, asked=[6])
        await work()
        assert tracked.progress().state == "idle"
        assert tracked.progress().placed == [2, 6]
        await asyncio.sleep(0.02)
        assert work.calls == 2

    scene(tmp_path, play)


def test_a_request_made_during_a_run_keeps_waiting(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        work.hold = asyncio.Event()
        await tracked.changed(grouped=True, asked=[2, 4])
        tracked.release()
        while not work.calls:
            await asyncio.sleep(0)
        await tracked.changed(grouped=True, asked=[4])  # modifiée pendant le calcul
        work.hold.set()
        assert await tracked.settled() is None
        told = tracked.progress()
        assert (told.state, told.asked, told.placed) == ("planned", [4], [2])
        assert work.calls == 1

    scene(tmp_path, play)


def test_what_became_of_the_requests_is_kept_until_seen(tmp_path: Path) -> None:
    async def asked(tracked: Recalculation, work: Work) -> None:
        await tracked.changed(asked=[2, 3, 4, 90])
        await tracked.settled()
        await tracked.changed(dropped=[4])  # annulée
        await tracked.settled()

    async def after_a_restart(tracked: Recalculation, work: Work) -> None:
        told = tracked.progress()
        assert (told.placed, told.unplaced) == ([2], [3])
        await tracked.seen([2, 3])

    async def seen(tracked: Recalculation, work: Work) -> None:
        assert tracked.progress().placed == tracked.progress().unplaced == []

    for play in (asked, after_a_restart, seen):
        scene(tmp_path, play)


def test_grouped_requests_survive_a_restart(tmp_path: Path) -> None:
    async def asked(tracked: Recalculation, work: Work) -> None:
        await tracked.changed(grouped=True, asked=[2])
        assert work.calls == 0

    async def restarted(tracked: Recalculation, work: Work) -> None:
        assert await tracked.settled() is None
        assert (work.calls, tracked.progress().placed) == (1, [2])

    scene(tmp_path, asked)
    scene(tmp_path, restarted)


def test_trying_again_after_a_failure(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        work.errors = [ValueError("x")]
        await tracked.changed(grouped=True, asked=[2])
        tracked.release()
        assert await tracked.settled() == "internal"
        assert (tracked.progress().state, tracked.progress().asked) == ("failed", [2])
        tracked.release()
        assert await tracked.settled() is None
        assert (tracked.progress().state, tracked.progress().placed) == ("idle", [2])

    scene(tmp_path, play)


def test_a_request_filed_outside_a_route_is_computed(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        await asyncio.to_thread(tracked.changed_from, 2)
        while not tracked.progress().placed:
            await asyncio.sleep(0)
        assert work.calls == 1

    scene(tmp_path, play)


def test_the_outcome_of_each_request() -> None:
    today = date(2026, 6, 10)

    def asked(number: int, **extra: Any) -> UserRequest:
        return UserRequest(
            id=number, device="washer", created_at=datetime(2026, 6, 10, tzinfo=UTC), **extra
        )

    requests = [
        asked(1, planned_day=today, start_min=900),
        asked(2, planned_day=today),  # prévue aujourd'hui, absente du plan
        asked(3),  # aucun jour
        asked(4, planned_day=today + timedelta(days=3)),
        asked(5, planned_day=today + timedelta(days=1), start_min=540),
        asked(6, planned_day=today, start_min=600, launched_on=today),
        asked(7, status="cancelled"),
        asked(8, planned_day=today, start_min=700),  # pas demandée
        # Datée, sans jour affecté : sa date n'est pas un créneau. Trop loin, elle attend.
        asked(9, planned_day=today + timedelta(days=3), latest=today + timedelta(days=3)),
        asked(10, planned_day=today + timedelta(days=12), latest=today + timedelta(days=12)),
    ]
    assigned = {"app-4": today + timedelta(days=3), "app-9": None}
    found = outcome(requests, {*range(1, 8), 9, 10}, assigned, today)
    assert (found.placed, found.unplaced) == ([1, 4, 5], [2, 3, 9])


def test_an_old_announcement_does_not_hide_a_newer_outcome(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        verdict = Outcome(placed=[12])
        tracked._judge = lambda ids: verdict
        await tracked.changed(asked=[12])
        await tracked.settled()
        old = tracked.progress().runs
        verdict = Outcome(unplaced=[12])  # modifiée depuis un autre appareil
        await tracked.changed(asked=[12])
        await tracked.settled()
        await tracked.seen([12], old)
        assert tracked.progress().unplaced == [12]
        await tracked.seen([12], tracked.progress().runs)
        assert tracked.progress().unplaced == []

    scene(tmp_path, play)


def test_a_restart_still_refuses_an_old_announcement(tmp_path: Path) -> None:
    old = 0

    async def before(tracked: Recalculation, work: Work) -> None:
        nonlocal old
        old = tracked.progress().runs - 1
        await tracked.changed(asked=[2])
        await tracked.settled()

    async def after(tracked: Recalculation, work: Work) -> None:
        await tracked.seen([2], old)
        assert tracked.progress().placed == [2]
        await tracked.seen([2], tracked.progress().runs)
        assert tracked.progress().placed == []

    for play in (before, after):
        scene(tmp_path, play)


def test_cancelled_while_its_outcome_is_read(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        reading, go = threading.Event(), threading.Event()

        def judge(ids: Collection[int]) -> Outcome:
            reading.set()
            go.wait(5)
            return Outcome(placed=sorted(ids))

        tracked._judge = judge
        await tracked.changed(asked=[2, 4])
        await asyncio.to_thread(reading.wait, 5)
        await tracked.changed(grouped=True, dropped=[2])
        go.set()
        await tracked.settled()
        assert tracked.progress().placed == [4]

    scene(tmp_path, play)


def test_an_unreadable_outcome_is_read_by_the_next_run(tmp_path: Path) -> None:
    async def play(tracked: Recalculation, work: Work) -> None:
        good = tracked._judge

        def broken(ids: Collection[int]) -> Outcome:
            raise OSError

        tracked._judge = broken
        await tracked.changed(asked=[2])
        await tracked.settled()
        assert (tracked.progress().state, tracked.progress().asked) == ("idle", [2])
        tracked._judge = good
        await work()
        assert tracked.progress().placed == [2]

    scene(tmp_path, play)
