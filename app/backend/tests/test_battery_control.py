"""Pilotage de la batterie par un script de HA (issue 462, lot 5)."""

import asyncio
import sqlite3
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_notifications import PARIS, FakeHA
from wattslot import battery_control
from wattslot.battery_control import Programmed, load, run_due, save
from wattslot.home_assistant import ConnectionState
from wattslot.main import create_app
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice, FullChargeOption
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database

SCRIPT = "script.batterie_charge_complete"
DAY = date(2026, 12, 16)
GRID = FullChargeOption(
    kind="grid", day=DAY, from_hour=4, to_hour=6, cost_eur=-0.08, full_hour=6, energy_kwh=4.5
)


def _at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 16, hour, minute, tzinfo=PARIS)


def _calls(client: FakeHA) -> list[dict[str, Any]]:
    return [c["service_data"]["variables"] for c in client.sent]


@pytest.fixture
def database(tmp_path: Path) -> sqlite3.Connection:
    found = open_database(tmp_path)
    save(found, Programmed(option=GRID, script=SCRIPT))
    return found


def _run(client: FakeHA, database: sqlite3.Connection, moment: datetime) -> Any:
    return asyncio.run(run_due(client, database, moment, PARIS))  # type: ignore[arg-type]


def test_the_script_runs_at_the_start_then_at_the_end(database: sqlite3.Connection) -> None:
    client = FakeHA()
    assert _run(client, database, _at(3, 59)) is None  # pas encore
    assert _run(client, database, _at(4)) == "started"
    assert _run(client, database, _at(5)) is None  # en cours
    assert _run(client, database, _at(6)) == "ended"
    assert _run(client, database, _at(7)) is None  # terminée
    assert _calls(client) == [
        {
            "action": "grid_charge",
            "start": "04:00",
            "end": "06:00",
            "target_percent": 100,
            "energy_kwh": 4.5,
        },
        {"action": "end"},
    ]
    assert client.sent[0]["target"] == {"entity_id": SCRIPT}
    assert client.sent[0]["service"] == "turn_on"


def test_a_range_without_discharge_runs_hold() -> None:
    hold = FullChargeOption(kind="hold", day=DAY, from_hour=6, to_hour=13)
    assert battery_control.start_variables(hold) == {
        "action": "hold",
        "start": "06:00",
        "end": "13:00",
        "target_percent": 100,
    }


def test_a_missed_option_is_not_started_late(database: sqlite3.Connection) -> None:
    client = FakeHA()
    assert _run(client, database, _at(6, 30)) == "missed"
    assert client.sent == []
    programmed = load(database)
    assert programmed is not None and programmed.state == "missed"


# --- Routes -----------------------------------------------------------------------------------


class ConnectedHA(FakeHA):
    class status:
        state = ConnectionState.CONNECTED


def _app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, script: str | None) -> TestClient:
    monkeypatch.setattr(battery_control, "script_of", lambda request: script)
    return TestClient(create_app(_settings(tmp_path)))


def _advice(api: TestClient, *options: FullChargeOption) -> None:
    advice = FullChargeAdvice(due=DAY, status="variant", late=True, options=list(options))
    store = PlanStore(api.app.state.database)  # type: ignore[attr-defined]
    store.save("horizon", DAY, {ADVICE_KEY: advice.model_dump(mode="json")}, 1.0, False)


def test_program_needs_a_script_and_a_current_option(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with _app(tmp_path / "sans", monkeypatch, None) as api:
        body = {"kind": "grid", "day": DAY.isoformat()}
        assert api.post("/api/battery-control/program", json=body).json()["detail"] == "no_script"
    with _app(tmp_path / "avec", monkeypatch, SCRIPT) as api:
        _advice(api)
        response = api.post("/api/battery-control/program", json=body)
        assert response.status_code == 404 and response.json()["detail"] == "no_option"


def test_program_then_cancel(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    later = GRID.model_copy(update={"day": date.today() + timedelta(days=1)})
    with _app(tmp_path, monkeypatch, SCRIPT) as api:
        _advice(api, later, FullChargeOption(kind="wait"))
        body = {"kind": "grid", "day": later.day.isoformat() if later.day else ""}
        assert api.post("/api/battery-control/program", json=body).status_code == 201
        found = api.get("/api/battery-control").json()
        assert found["script"] == SCRIPT
        assert found["programmed"]["state"] == "scheduled"
        assert found["programmed"]["option"]["from_hour"] == 4
        # Pas encore commencée : rien n'est appelé.
        assert api.delete("/api/battery-control/program").status_code == 204
        assert api.get("/api/battery-control").json()["programmed"] is None
        assert api.delete("/api/battery-control/program").status_code == 404


def test_cancel_while_running_ends_at_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = ConnectedHA()
    with _app(tmp_path, monkeypatch, SCRIPT) as api:
        api.app.state.home_assistant = client  # type: ignore[attr-defined]
        save(api.app.state.database, Programmed(option=GRID, script=SCRIPT, state="started"))  # type: ignore[attr-defined]
        assert api.delete("/api/battery-control/program").status_code == 204
    assert _calls(client) == [{"action": "end"}]


def test_the_test_runs_end_only(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = ConnectedHA()
    with _app(tmp_path, monkeypatch, SCRIPT) as api:
        api.app.state.home_assistant = client  # type: ignore[attr-defined]
        assert api.post("/api/battery-control/test").json() == {"script": SCRIPT}
    assert _calls(client) == [{"action": "end", "test": True}]
