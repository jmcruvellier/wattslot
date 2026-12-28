"""Fraîcheur : l'heure de chaque donnée, et son retard jugé à son rythme."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from wattslot.freshness import Freshness, freshness
from wattslot.main import create_app
from wattslot.planning.sources import PlanningSettings
from wattslot.planning.store import PlanStore, StoredPlan
from wattslot.planning.weather import WEATHER_KEY
from wattslot.runtime import RunMode, Settings

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)


def minutes(count: float) -> datetime:
    return NOW - timedelta(minutes=count)


def plan(computed: float = 20, read: float = 5, sky: float | None = 20) -> StoredPlan:
    content: dict[str, Any] = {
        "derniere_execution": {"heure_iso": minutes(computed).isoformat(), "manuel": False},
        "donnees_reelles_cache": {"heure_maj_iso": minutes(read).isoformat()},
    }
    if sky is not None:
        content[WEATHER_KEY] = {"entity": "weather.home", "read_at": minutes(sky).isoformat()}
    return StoredPlan(
        kind="today",
        day=date(2026, 12, 28),
        computed_at=NOW,
        manual=False,
        seconds=1.0,
        content=content,
    )


def seen(stored: StoredPlan | None = None, heard: float | None = 0.1, **more: Any) -> Freshness:
    settings = PlanningSettings(
        weather_entity=more.pop("weather", "weather.home"),
        actual_refresh_minutes=more.pop("period", 15),
    )
    return freshness(
        NOW,
        stored or plan(),
        settings,
        None if heard is None else minutes(heard),
        **{"connected": True, "failed": False, **more},
    )


def late(found: Freshness) -> set[str]:
    return {k for k in ("instant", "history", "weather", "plan") if getattr(found, k).late}


def test_every_source_has_its_own_time() -> None:
    found = seen()

    assert late(found) == set()
    assert found.instant.at == minutes(0.1)
    assert found.history.at == minutes(5)
    assert found.weather.at == minutes(20)
    assert found.plan.at == minutes(20)


def test_old_measures_are_late_even_just_reread() -> None:
    """Le cas trompeur : l'historique vient d'être relu, mais Home Assistant ne dit plus rien."""
    assert late(seen(plan(read=0), heard=40)) == {"instant"}
    assert late(seen(heard=None)) == {"instant"}


def test_a_cut_is_said_sooner_than_a_quiet_house() -> None:
    assert late(seen(heard=5)) == set()
    assert late(seen(heard=5, connected=False)) == {"instant"}
    assert late(seen(heard=1, connected=False)) == set()  # une reconnexion ne clignote pas


@pytest.mark.parametrize(("period", "age", "expected"), [(5, 20, True), (15, 20, False)])
def test_history_is_judged_at_the_chosen_rhythm(period: int, age: float, expected: bool) -> None:
    assert seen(plan(read=age), period=period).history.late is expected


def test_history_reread_by_the_plan_only() -> None:
    assert not seen(plan(read=70), period=0).history.late
    assert seen(plan(read=130), period=0).history.late


def test_old_weather_with_recent_measures() -> None:
    assert late(seen(plan(sky=300))) == {"weather"}
    assert late(seen(plan(sky=None))) == {"weather"}


def test_no_weather_chosen_is_not_late() -> None:
    found = seen(plan(sky=None), weather=None)
    assert not found.weather.configured
    assert late(found) == set()


def test_a_failed_plan_keeps_the_time_of_the_last_good_one() -> None:
    found = seen(failed=True)
    assert late(found) == {"plan"}
    assert found.plan.at == minutes(20)
    assert late(seen(plan(computed=125))) == {"plan"}


def _client(tmp_path: Path) -> TestClient:
    return TestClient(
        create_app(
            Settings(
                mode=RunMode.STANDALONE, data_dir=tmp_path, static_dir=None, home_assistant=None
            )
        )
    )


def test_route_without_plan_nor_home_assistant(tmp_path: Path) -> None:
    with _client(tmp_path) as api:
        found = api.get("/api/freshness").json()

    assert found["connected"] is False
    assert found["instant"] == {"at": None, "late": True}
    assert found["plan"]["at"] is None


def test_a_reread_done_while_waiting_is_shared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Deux « Rafraîchir » en même temps, ou pendant la relecture automatique : une seule."""
    calls = []

    def reread(_model: Any, _raw: Any, database: Any, now: datetime, *_: Any, **__: Any) -> Any:
        calls.append(now)
        actual = {"heure_maj_iso": now.isoformat()}
        PlanStore(database).save("today", now.date(), {"donnees_reelles_cache": actual}, 1.0, False)
        return actual

    monkeypatch.setattr("wattslot.main.refresh_actual", reread)
    with _client(tmp_path) as api:
        app: Any = api.app
        app.state.aggregator = object()
        endpoint = next(
            r.endpoint for r in app.routes if getattr(r, "path", "") == "/api/planning/actual"
        )
        request: Any = type("Request", (), {"app": app})()

        async def both() -> list[Any]:
            app.state.planning_lock = asyncio.Lock()
            await app.state.planning_lock.acquire()  # relecture automatique en cours
            waiting = [asyncio.create_task(endpoint(request)) for _ in range(3)]
            await asyncio.sleep(0.05)
            app.state.planning_lock.release()
            return await asyncio.gather(*waiting)

        answers = asyncio.run(both())
        app.state.aggregator = None

    assert len(calls) == 1
    assert answers[0] == answers[1] == answers[2]
