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
    kind="grid",
    day=DAY,
    from_hour=4,
    to_hour=6,
    cost_eur=-0.08,
    full_hour=6,
    energy_kwh=4.5,
    power_w=1500,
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
            "power_w": 1500,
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
    monkeypatch.setattr(battery_control, "settings_of", lambda graph: (script, False))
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


# --- Mode automatique (deuxième PR) -----------------------------------------------------------

TOMORROW = date(2026, 12, 17)
CHEAP = GRID.model_copy(update={"day": TOMORROW, "cost_eur": -0.08})
DEAR = FullChargeOption(kind="hold", day=TOMORROW, from_hour=6, to_hour=13, cost_eur=0.4)


def _auto(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, auto: bool = True) -> sqlite3.Connection:
    monkeypatch.setattr(battery_control, "settings_of", lambda graph: (SCRIPT, auto))
    found = open_database(tmp_path)
    advice = FullChargeAdvice(due=DAY, status="variant", options=[CHEAP, DEAR])
    PlanStore(found).save("horizon", DAY, {ADVICE_KEY: advice.model_dump(mode="json")}, 1.0, False)
    return found


def test_auto_programs_tomorrow_s_cheapest_option(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _auto(tmp_path, monkeypatch)
    found = battery_control.program_auto(database, None, _at(18), PARIS)  # type: ignore[arg-type]
    assert found is not None and found.option == CHEAP and found.state == "scheduled"
    # Une seule à la fois : rien de plus tant qu'elle est en attente.
    assert battery_control.program_auto(database, None, _at(19), PARIS) is None  # type: ignore[arg-type]


def test_auto_does_not_program_a_cancelled_option_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = _auto(tmp_path, monkeypatch)
    save(database, Programmed(option=CHEAP, script=SCRIPT, state="cancelled"))
    found = battery_control.program_auto(database, None, _at(18), PARIS)  # type: ignore[arg-type]
    assert found is not None and found.option == DEAR  # la suivante, pas celle annulée


def test_auto_off_programs_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database = _auto(tmp_path, monkeypatch, auto=False)
    assert battery_control.program_auto(database, None, _at(18), PARIS) is None  # type: ignore[arg-type]
    assert load(database) is None


def test_the_week_view_shows_the_programmed_option(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.test_views_week import horizon_of

    with _app(tmp_path, monkeypatch, SCRIPT) as api:
        horizon, days = horizon_of(4)
        store = PlanStore(api.app.state.database)  # type: ignore[attr-defined]
        store.save("horizon", days[0]["date_cible"], horizon, 1.0, False)
        option = GRID.model_copy(update={"day": days[1]["date_cible"]})
        save(api.app.state.database, Programmed(option=option, script=SCRIPT))  # type: ignore[attr-defined]
        found = api.get("/api/views/week").json()
    assert found["full_charge_programmed"]["kind"] == "grid"


# --- Réglée à la main (« C'est réglé », sans script) -----------------------------------------


def test_an_option_set_by_hand_calls_nothing(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    save(database, Programmed(option=GRID, script=None))
    client = FakeHA()
    assert _run(client, database, _at(4)) == "started"
    assert _run(client, database, _at(6)) == "ended"
    assert client.sent == []  # aucun script : la batterie est réglée dans son application


def test_set_by_hand_without_script(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    later = GRID.model_copy(update={"day": date.today() + timedelta(days=1)})
    with _app(tmp_path, monkeypatch, None) as api:
        _advice(api, later)
        day = later.day.isoformat() if later.day else ""
        body = {"kind": "grid", "day": day, "manual": True}
        found = api.post("/api/battery-control/program", json=body)
        assert found.status_code == 201 and found.json()["script"] is None
        assert api.get("/api/battery-control").json()["programmed"]["script"] is None
        assert api.delete("/api/battery-control/program").status_code == 204


def test_the_plan_keeps_the_option_it_counts() -> None:
    """Le plan du jour garde l'option réglée qu'il compte : la courbe du SoC y ajoute la charge."""
    from wattslot.planning.runner import PROGRAMMED_KEY, programmed_extra

    assert programmed_extra(GRID, DAY) == {PROGRAMMED_KEY: GRID.model_dump(mode="json")}
    assert programmed_extra(GRID, DAY + timedelta(days=1)) == {}
    assert programmed_extra(None, DAY) == {}


def test_a_proposed_charge_is_beside_the_plan_not_in_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Seule une charge réglée compte dans le plan : proposée, elle n'en change aucun chiffre."""
    from tests.test_views_week import horizon_of

    with _app(tmp_path, monkeypatch, SCRIPT) as api:
        horizon, days = horizon_of(4)
        store = PlanStore(api.app.state.database)  # type: ignore[attr-defined]
        option = GRID.model_copy(update={"day": days[1]["date_cible"]})
        advice = FullChargeAdvice(due=DAY, status="variant", late=True, options=[option])
        found = []
        for extra in ({}, {ADVICE_KEY: advice.model_dump(mode="json")}):
            store.save("horizon", days[0]["date_cible"], {**horizon, **extra}, 1.0, False)
            found.append(api.get("/api/views/week").json())
    plain, proposed = found
    about = {"full_charge", "computed_at"}
    assert proposed["full_charge"] and not plain["full_charge"]
    assert proposed["full_charge_programmed"] is None
    assert plain["days"]
    assert {k: v for k, v in proposed.items() if k not in about} == {
        k: v for k, v in plain.items() if k not in about
    }
