"""Première prévision gardée 90 jours, avec les décisions prises ensuite."""

import sqlite3
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from tests.test_house_history import Meters as Unread
from wattslot import backup
from wattslot.aggregation import AggregationStatus
from wattslot.detection import DeviceKind
from wattslot.home_model import HomeDevice, HomeModel
from wattslot.home_model import save as save_home
from wattslot.main import create_app
from wattslot.planning import cancelled, forecast_archive
from wattslot.planning.store import PlanStore
from wattslot.runtime import RunMode, Settings
from wattslot.storage.database import MIGRATIONS, migrate, open_database
from wattslot.storage.graph import GRAPH_DIRNAME, GraphStore

DAY = date(2026, 12, 29)
NOON = datetime(2026, 12, 29, 12, 0, tzinfo=UTC)
HOME = HomeModel(
    devices=[HomeDevice(key="ll", kind=DeviceKind.WASHING_MACHINE, name="Lave-linge", sensors=[])]
)


@pytest.fixture
def database(tmp_path: Path) -> sqlite3.Connection:
    return open_database(tmp_path)


class Meters(Unread):
    def status(self) -> AggregationStatus:
        return AggregationStatus(running=False)


def plan(day: date = DAY, consumption: float = 0.4, **more: Any) -> dict[str, Any]:
    flat = [consumption] * 24
    return {
        "prevision_initiale": {
            "heure_iso": f"{day.isoformat()}T00:01:00+00:00",
            "horaire": {"production": flat, "consommation": flat, "soc_pct": flat},
            "appareils": {"Lave-linge": flat},
        },
        **more,
    }


def days(database: sqlite3.Connection) -> list[str]:
    return [row[0] for row in database.execute("SELECT day FROM first_forecasts ORDER BY day")]


def test_the_first_forecast_is_never_rewritten(database: sqlite3.Connection) -> None:
    forecast_archive.keep(database, HOME, DAY, plan(), NOON)
    forecast_archive.keep(database, HOME, DAY, plan(consumption=9.0), NOON + timedelta(hours=1))
    kept = forecast_archive.load(database, HOME, DAY, plan(consumption=9.0), NOON)
    assert kept.initial == plan()["prevision_initiale"]


def test_decisions_are_completed_through_the_day(database: sqlite3.Connection) -> None:
    """La charge des heures passées reste notée quand le plan ne la porte plus ; celle retirée
    avant son heure, non. Une annulation reste, même quand sa demande est close."""
    cancelled.cancel(database, DAY, "Lave-linge", NOON, "app-1")
    charging = plan(charge_reseau_horaire={"3": 0.8, "22": 0.8})
    forecast_archive.keep(database, HOME, DAY, charging, NOON)
    cancelled.forget_request(database, "app-1")
    forecast_archive.keep(database, HOME, DAY, plan(), NOON + timedelta(hours=1))
    later = NOON + timedelta(days=40)
    found = forecast_archive.load(database, HOME, DAY, None, later).decisions
    assert found is not None
    assert found.charge == {3: "set"}
    assert found.cancelled == {"Lave-linge"}

    forecast_archive.restored(database, DAY, "Lave-linge #2")
    restored = forecast_archive.load(database, HOME, DAY, None, later).decisions
    assert restored is not None and restored.cancelled == frozenset()


def test_ninety_days_are_kept_and_nothing_is_rebuilt(database: sqlite3.Connection) -> None:
    for back in (91, 90, 1):
        day = DAY - timedelta(days=back)
        forecast_archive.keep(database, HOME, day, plan(day), NOON - timedelta(days=back))
    forecast_archive.keep(database, HOME, DAY, plan(), NOON)
    assert days(database) == ["2026-09-30", "2026-12-28", "2026-12-29"]
    assert database.execute("SELECT COUNT(*) FROM day_decisions").fetchone()[0] == 3
    # Sans première prévision, le jour n'est pas noté.
    forecast_archive.keep(database, HOME, DAY + timedelta(days=1), {"planning": []}, NOON)
    assert len(days(database)) == 3
    assert forecast_archive.load(database, HOME, date(2026, 11, 1), None, NOON).initial is None


def test_yesterday_is_noted_from_the_plan_still_kept(database: sqlite3.Connection) -> None:
    """Jour de la mise à jour : la vraie première prévision de la veille est encore là."""
    today, store = DAY + timedelta(days=1), PlanStore(database)
    noted = NOON + timedelta(days=1)
    forecast_archive.keep_yesterday(database, HOME, today, noted)
    assert days(database) == []

    store.save("yesterday", DAY, plan(charge_reseau_horaire={"3": 0.8}), 1.0, False)
    forecast_archive.keep_yesterday(database, HOME, today + timedelta(days=1), noted)
    assert days(database) == []  # plan d'un autre jour que la veille
    forecast_archive.keep_yesterday(database, HOME, today, noted)
    store.save("yesterday", DAY, plan(consumption=9.0), 1.0, False)
    forecast_archive.keep_yesterday(database, HOME, today, noted)
    kept = forecast_archive.load(database, HOME, DAY, None, noted)
    assert kept.initial == plan()["prevision_initiale"]
    assert kept.decisions is not None and kept.decisions.charge == {3: "set"}


def test_a_renamed_device_is_found_again(database: sqlite3.Connection) -> None:
    cancelled.cancel(database, DAY, "Lave-linge", NOON)
    forecast_archive.keep(database, HOME, DAY, plan(), NOON)
    renamed = HomeModel(devices=[HOME.devices[0].model_copy(update={"name": "Machine"})])
    kept = forecast_archive.load(database, renamed, DAY, None, NOON)
    assert kept.initial is not None and list(kept.initial["appareils"]) == ["Machine"]
    assert kept.decisions is not None and kept.decisions.cancelled == {"Machine"}


def test_an_older_day_answers_with_its_first_forecast(tmp_path: Path) -> None:
    """Le plan n'est plus là depuis longtemps ; la prévision du jour, si."""
    day = datetime.now(UTC).date() - timedelta(days=30)
    settings = Settings(
        mode=RunMode.STANDALONE, data_dir=tmp_path, static_dir=None, home_assistant=None
    )
    with TestClient(create_app(settings)) as api:
        state = cast(Any, api.app).state
        save_home(state.graph, HOME)
        state.aggregator = Meters()  # sans mesure
        forecast_archive.keep(state.database, HOME, day, plan(day), datetime.now(UTC))
        found = api.get(f"/api/history/day/{day}").json()
        other = api.get(f"/api/history/day/{day - timedelta(days=1)}").json()
        state.aggregator = None
    assert found["first_forecast"]["consumption"] == [0.4] * 24
    assert other["first_forecast"] is None and other["accuracy"]["status"] == "no_forecast"


def test_a_failure_never_loses_the_plan(database: sqlite3.Connection) -> None:
    database.execute("DROP TABLE first_forecasts")
    forecast_archive.keep(database, HOME, DAY, plan(), NOON)


def test_a_backup_brings_them_back(tmp_path: Path) -> None:
    data = tmp_path / "data"
    data.mkdir()
    database = open_database(data)
    forecast_archive.keep(database, HOME, DAY, plan(charge_reseau_horaire={"3": 0.8}), NOON)
    copy = backup.prepare(data, database, GraphStore(data / GRAPH_DIRNAME))
    restored = sqlite3.connect(copy / backup.SNAPSHOT_DATABASE)
    kept = forecast_archive.load(restored, HOME, DAY, None, NOON)
    assert kept.initial == plan()["prevision_initiale"]
    assert kept.decisions is not None and kept.decisions.charge == {3: "set"}
    restored.close()


def test_an_older_database_gains_the_tables_and_keeps_its_plans() -> None:
    connection = sqlite3.connect(":memory:")
    before = len(MIGRATIONS) - 2
    connection.execute(
        "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, "
        "applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"
    )
    for version, statement in enumerate(MIGRATIONS[:before], start=1):
        connection.execute(statement)
        connection.execute("INSERT INTO schema_migrations (version) VALUES (?)", (version,))
    connection.execute("INSERT INTO plans VALUES ('today', '2026-12-29', '{}', 'x', 0, 1.0)")
    connection.commit()
    assert migrate(connection) == len(MIGRATIONS)
    assert days(connection) == []  # aucune reprise inventée
    assert connection.execute("SELECT COUNT(*) FROM plans").fetchone()[0] == 1
