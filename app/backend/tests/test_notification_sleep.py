"""Heures de sommeil communes (note 44) : silence suivi par les notifications choisies, heures
propres gardées, réglages inchangés à la mise à jour et lisibles par une version d'avant."""

import json
import sqlite3
from datetime import date, time
from pathlib import Path
from typing import get_args

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from tests.test_health import _settings
from tests.test_notifications import FakeHA, _at, _plan, _run, _with
from wattslot import notifications
from wattslot.main import create_app
from wattslot.notifications import (
    Kind,
    NotificationSettings,
    QuietHours,
    Rule,
    SleepHours,
    load,
    load_sleep,
    save,
    save_sleep,
)
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database

NIGHT = QuietHours(start=time(22), end=time(7))
OWN = QuietHours(start=time(23), end=time(6))


@pytest.fixture
def database(tmp_path: Path) -> sqlite3.Connection:
    return open_database(tmp_path)


def _on(start: time = time(22), end: time = time(7)) -> SleepHours:
    return SleepHours(enabled=True, start=start, end=end)


def test_nothing_changes_before_a_choice(database: sqlite3.Connection) -> None:
    before = NotificationSettings(plan_gap=Rule(enabled=True, quiet_hours=OWN))
    save(database, before)
    assert load_sleep(database) == SleepHours()
    save_sleep(database, _on())
    assert load(database) == before


def test_every_kind_can_follow_and_keeps_its_own_hours(database: sqlite3.Connection) -> None:
    kinds = set(get_args(Kind))
    save(database, NotificationSettings(plan_gap=Rule(enabled=True, quiet_hours=OWN)))
    save_sleep(database, _on(), dict.fromkeys(kinds, True))
    for kind in kinds:
        assert getattr(load(database), kind).quiet_hours == NIGHT
    assert load(database).week.enabled is False  # suivre n'active rien

    # D'autres heures : toutes changent, sans rouvrir les notifications.
    save_sleep(database, _on(time(21), time(8)))
    assert load(database).week.quiet_hours == QuietHours(start=time(21), end=time(8))

    # Désactivées : plus de silence, et le choix est gardé pour la prochaine fois.
    save_sleep(database, SleepHours(enabled=False))
    assert load(database).plan_gap.quiet_hours is None and load(database).plan_gap.follows_sleep
    save_sleep(database, _on())
    assert load(database).plan_gap.quiet_hours == NIGHT

    # Elles ne la suivent plus : chacune retrouve les siennes, ou aucune.
    save_sleep(database, _on(), dict.fromkeys(kinds, False))
    assert load(database).plan_gap == Rule(enabled=True, quiet_hours=OWN)
    assert load(database).week.quiet_hours is None


def test_choice_made_from_a_notification(database: sqlite3.Connection) -> None:
    save_sleep(database, _on())
    save(
        database,
        NotificationSettings(
            plan_gap=Rule(follows_sleep=True, quiet_hours=OWN, own_hours=OWN),
            battery_full=Rule(quiet_hours=OWN, own_hours=NIGHT),
        ),
    )
    kept = load(database)
    assert kept.plan_gap.quiet_hours == NIGHT and kept.plan_gap.own_hours == OWN
    assert kept.battery_full == Rule(quiet_hours=OWN)


def test_an_older_version_reads_the_same_silence(database: sqlite3.Connection) -> None:
    save_sleep(database, _on(), {"week": True})
    save_sleep(database, _on(time(21), time(8)))
    (stored,) = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (notifications.SETTINGS_KEY,)
    ).fetchone()
    assert json.loads(stored)["week"]["quiet_hours"] == {"start": "21:00:00", "end": "08:00:00"}


def test_choices_are_proposed_only_once(database: sqlite3.Connection) -> None:
    save_sleep(database, SleepHours(enabled=False))
    assert load_sleep(database).configured is False
    save_sleep(database, _on())
    save_sleep(database, SleepHours(enabled=False))
    assert load_sleep(database).configured is True


def test_a_choice_made_elsewhere_is_kept(database: sqlite3.Connection) -> None:
    save_sleep(database, _on(), {"week": True})
    save_sleep(database, _on(time(21)), {"plan_gap": True})
    assert load(database).week.follows_sleep and load(database).plan_gap.follows_sleep


def test_lights_out_is_shared_and_kept(database: sqlite3.Connection) -> None:
    """Un seul choix pour tous les écrans ; une page qui ne le connaît pas ne le change pas."""
    assert load_sleep(database).lights_out is True
    save_sleep(database, SleepHours(enabled=True, lights_out=False))
    assert load_sleep(database).lights_out is False
    save_sleep(database, _on(time(21)))
    assert load_sleep(database).lights_out is False
    save_sleep(database, SleepHours(enabled=True, lights_out=True))
    assert load_sleep(database).lights_out is True


def test_silent_while_sleeping(database: sqlite3.Connection) -> None:
    PlanStore(database).save("today", date(2026, 10, 16), _plan(), 1.0, False)
    save(database, _with(cadence="every_run"))
    save_sleep(database, _on(), {"recommendation": True})
    client = FakeHA()
    _run(client, database, _at(23))
    _run(client, database, _at(6))
    assert client.sent == []
    _run(client, database, _at(7))
    assert len(client.sent) == 1


def test_empty_hours_are_refused() -> None:
    with pytest.raises(ValidationError):
        SleepHours(start=time(7), end=time(7))


def test_routes(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/settings/sleep").json()["enabled"] is False
        body = {
            "sleep": {"enabled": True, "start": "22:30", "end": "06:45"},
            "follows": {"week": True, "resources": True},
        }
        saved = api.put("/api/settings/sleep", json=body).json()
        assert saved == {
            "enabled": True,
            "configured": True,
            "lights_out": True,
            "start": "22:30:00",
            "end": "06:45:00",
        }
        found = api.get("/api/settings/notifications").json()
        assert [kind for kind in get_args(Kind) if found[kind]["follows_sleep"]] == [
            "week",
            "resources",
        ]
        same = {"sleep": {"enabled": True, "start": "07:00", "end": "07:00"}}
        assert api.put("/api/settings/sleep", json=same).status_code == 422
        unknown = {**body, "follows": {"unknown": True}}
        assert api.put("/api/settings/sleep", json=unknown).status_code == 422
