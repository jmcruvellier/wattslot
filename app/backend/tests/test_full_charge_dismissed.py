"""Options de charge complète ignorées dans Planning (17/12/2026)."""

from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot import full_charge_dismissed as dismissed
from wattslot.main import create_app
from wattslot.notifications import full_charge_advice
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice, FullChargeOption
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database

DAY = date(2026, 12, 21)
GRID = FullChargeOption(kind="grid", day=DAY, from_hour=2, to_hour=6, cost_eur=-0.02)
HOLD = FullChargeOption(kind="hold", day=DAY + timedelta(days=1), from_hour=6, to_hour=12)
WAIT = FullChargeOption(kind="wait", day=None)
ADVICE = FullChargeAdvice(due=DAY + timedelta(days=2), status="variant", options=[GRID, HOLD, WAIT])


def test_a_dismissed_option_leaves_the_others() -> None:
    found = dismissed.filtered(ADVICE, {("grid", DAY)})

    assert found is not None and found.options == [HOLD, WAIT]
    assert dismissed.filtered(ADVICE, set()) is ADVICE
    assert dismissed.filtered(None, {("grid", DAY)}) is None


def test_waiting_alone_asks_nothing() -> None:
    """Plus rien à régler : l'avis entier est tu, « attendre » seul ne demande rien."""
    assert dismissed.filtered(ADVICE, {("grid", DAY), ("hold", DAY + timedelta(days=1))}) is None


def test_dismissed_options_are_kept_and_past_ones_forgotten(tmp_path: Path) -> None:
    (tmp_path / "data").mkdir()
    database = open_database(tmp_path / "data")
    dismissed.dismiss(database, "grid", DAY - timedelta(days=3), DAY - timedelta(days=5))
    dismissed.dismiss(database, "grid", DAY, DAY - timedelta(days=1))

    assert dismissed.load(database) == {("grid", DAY)}


def test_the_route_hides_the_option_everywhere(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        database = api.app.state.database  # type: ignore[attr-defined]
        PlanStore(database).save(
            "horizon", DAY, {ADVICE_KEY: ADVICE.model_dump(mode="json"), "jours": []}, 1.0, False
        )
        found = api.post("/api/battery-control/dismiss", json={"kind": "grid", "day": "2026-12-21"})
        assert found.status_code == 200 and found.json() == {"kind": "grid", "day": "2026-12-21"}
        advice = full_charge_advice(PlanStore(database))
        assert (
            api.post("/api/battery-control/dismiss", json={"kind": "wait", "day": "x"}).status_code
            == 422
        )

    # Notification, mode automatique et « Programmer » lisent l'avis par la même fonction.
    assert advice is not None and [o.kind for o in advice.options] == ["hold", "wait"]
