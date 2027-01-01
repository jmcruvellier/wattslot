"""Écran Suivi : une ligne par jour, les mêmes montants que Bilan, gardés avant la purge."""

import asyncio
import json
import sqlite3
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.test_house_history import GRID, SOLAR, WASHER, _measured, house
from wattslot import follow, house_history
from wattslot.aggregation import HOUR, Aggregate, AggregationStatus
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeSensor
from wattslot.house_history import Balance, House, day_bounds
from wattslot.main import create_app
from wattslot.planning import forecast_accuracy
from wattslot.runtime import RunMode, Settings
from wattslot.storage.database import open_database

FIRST = date(2026, 5, 20)
NOW = datetime(2026, 6, 10, 10, 30, tzinfo=UTC)
TODAY = date(2026, 6, 10)
BATTERY = HomeDevice(
    key="battery",
    kind=DeviceKind.BATTERY,
    name="battery",
    capacity_kwh=5.0,
    sensors=[
        HomeSensor(entity_id="sensor.in", role=Role.ENERGY_CHARGED),
        HomeSensor(entity_id="sensor.out", role=Role.ENERGY_DISCHARGED),
    ],
)
SOLD = HomeDevice(
    key="grid",
    kind=DeviceKind.GRID,
    name="grid",
    sensors=[
        *GRID.sensors,
        HomeSensor(entity_id="sensor.sold", role=Role.ENERGY_EXPORTED),
    ],
)


def readings(since: date, last: date) -> list[Aggregate]:
    """Chaque jour : recharge au réseau la nuit, soleil et vente à midi, batterie le soir."""
    found = []
    for index in range((last - since).days + 1):
        start, end = day_bounds(since + timedelta(days=index), since + timedelta(days=index), ZONE)
        moment = start
        while moment < end:
            hour = moment.astimezone(ZONE).hour
            values = {
                "sensor.grid": 2.0 if hour == 3 else 0.0 if hour in (12, 20) else 0.3,
                "sensor.in": 1.5 if hour == 3 else 1.0 if hour == 12 else 0.0,
                "sensor.out": 0.8 if hour == 20 else 0.0,
                "sensor.solar": 4.0 if hour == 12 else 0.0,
                "sensor.sold": 1.0 if hour == 12 else 0.0,
                "sensor.washer": 1.5 if hour == 12 else 0.5 if hour == 20 else 0.0,
            }
            found += [
                Aggregate(entity_id=entity, period=HOUR, start=moment, energy_kwh=kwh)
                for entity, kwh in values.items()
            ]
            moment += timedelta(hours=1)
    return found


ZONE = house().zone


def lived(since: date = FIRST) -> House:
    return _measured(house(SOLAR, SOLD, BATTERY, WASHER), *readings(since, TODAY))


@pytest.fixture
def state(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    first = {"day": FIRST.replace(day=1)}
    monkeypatch.setattr(house_history, "first_month", lambda _: first["day"])
    until = datetime(2026, 6, 10, 10, 0, tzinfo=UTC)
    status = AggregationStatus(running=True, complete_until={HOUR: until})
    return SimpleNamespace(
        database=open_database(tmp_path),
        aggregator=SimpleNamespace(status=lambda: status),
        raw=SimpleNamespace(zone=ZONE),
        first=first,
    )


def test_what_the_devices_and_the_rest_save_is_what_the_house_saves() -> None:
    """Soleil direct, batterie et vente, moins la recharge au réseau : l'économie du bilan."""
    home = lived()
    flows = home.flows(*day_bounds(FIRST, FIRST + timedelta(days=9), ZONE))
    found = house_history.balance(flows, home)
    assert found.reference_cost_eur is not None and found.cost_eur is not None
    assert found.saved_solar_eur and found.saved_battery_eur and found.recharge_eur
    assert found.export_income_eur
    parts = found.saved_solar_eur + found.saved_battery_eur + found.export_income_eur
    assert parts - found.recharge_eur == pytest.approx(
        found.reference_cost_eur - found.cost_eur, abs=1e-6
    )

    start, end = day_bounds(FIRST, FIRST + timedelta(days=9), ZONE)
    measured = house_history.device_hours(home, start, end)
    (washer,) = house_history.device_energies(home, flows, measured, {})
    assert washer.priced_cost_eur is not None
    assert washer.saved_solar_eur is not None and washer.saved_battery_eur is not None
    # Tout son courant vient du soleil à midi, de la batterie le soir.
    assert washer.saved_solar_eur == pytest.approx(10 * 1.5 * 0.30)
    assert washer.saved_battery_eur == pytest.approx(10 * 0.5 * 0.30)
    whole = washer.priced_cost_eur + washer.saved_solar_eur + washer.saved_battery_eur
    assert whole == pytest.approx(10 * 2.0 * 0.30)


def test_the_days_add_up_to_the_report(state: Any) -> None:
    home = lived()
    found = follow.follow_report(state, home, NOW)
    assert found.rows[0].day == FIRST and found.rows[-1].day == TODAY
    assert found.rows[-1].hours == 12  # heures closes seulement
    assert not any(row.hours_missing for row in found.rows)
    may = [row for row in found.rows if row.day.month == 5]
    flows = home.flows(*day_bounds(FIRST, date(2026, 5, 31), ZONE))
    month = house_history.balance(flows, home)
    assert month.reference_cost_eur is not None and month.cost_eur is not None
    assert sum(row.saved_eur or 0 for row in may) == pytest.approx(
        month.reference_cost_eur - month.cost_eur, abs=1e-4
    )
    own = sum(row.own_kwh or 0 for row in may) / sum(row.consumption_kwh or 0 for row in may)
    assert month.autonomy_percent == pytest.approx(100 * own, abs=0.1)


def test_a_recorded_day_outlives_its_hours(state: Any) -> None:
    whole = follow.follow_report(state, lived(), NOW).rows
    for month in (FIRST.replace(day=1), TODAY.replace(day=1)):
        assert follow.record_month(state, lived(), month, NOW)
        assert follow.record_month(state, lived(), month, NOW) == []  # rien de nouveau
    kept = state.database.execute("SELECT COUNT(*), MAX(day) FROM day_balances").fetchone()
    assert kept == (21, "2026-06-09")

    # Purge des heures de mai.
    state.first["day"] = date(2026, 6, 1)
    state.follow_months = {}
    later = follow.follow_report(state, lived(date(2026, 6, 1)), NOW).rows
    assert [row.day for row in later] == [row.day for row in whole]
    assert [row.saved_eur for row in later] == pytest.approx([row.saved_eur for row in whole])
    # Repasser sur un mois purgé n'efface pas ce qui a été gardé.
    assert follow.record_month(state, lived(date(2026, 6, 1)), date(2026, 5, 1), NOW) == []


def test_a_correction_changes_the_kept_day(state: Any) -> None:
    follow.record_month(state, lived(), TODAY.replace(day=1), NOW)
    fixed = [
        a.model_copy(update={"energy_kwh": 0.2})
        if a.entity_id == "sensor.grid" and a.start == datetime(2026, 6, 3, 8, tzinfo=ZONE)
        else a
        for a in readings(FIRST, TODAY)
    ]
    home = _measured(house(SOLAR, SOLD, BATTERY, WASHER), *fixed)
    assert follow.record_month(state, home, TODAY.replace(day=1), NOW) == [date(2026, 6, 3)]


def test_devices_are_kept_with_their_day(state: Any) -> None:
    follow.record_month(state, lived(), FIRST.replace(day=1), NOW)
    kept = follow._load(state.database, "day_balances")[FIRST]["devices"]
    assert kept == {"washer": {"kwh": 2.0, "cost": 0.0, "solar": 0.45, "battery": 0.15}}


def test_a_partial_reading_does_not_erase_what_was_kept(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Tarif ou appareil pas encore relus, sans une heure de moins : le jour gardé reste."""
    month = FIRST.replace(day=1)
    follow.record_month(state, lived(), month, NOW)
    kept = follow._load(state.database, "day_balances")
    real = house_history.balance

    def without_price(*args: Any) -> Balance:
        lost = {"hours_priced": 0, "cost_eur": None, "reference_cost_eur": None}
        return real(*args).model_copy(update=lost)

    with monkeypatch.context() as patch:
        patch.setattr(house_history, "balance", without_price)
        assert follow.record_month(state, lived(), month, NOW) == []
    without_washer = [a for a in readings(FIRST, TODAY) if a.entity_id != "sensor.washer"]
    home = _measured(house(SOLAR, SOLD, BATTERY, WASHER), *without_washer)
    follow.record_month(state, home, month, NOW)
    after = follow._load(state.database, "day_balances")
    assert [one["devices"] for one in after.values()] == [one["devices"] for one in kept.values()]


def test_a_gap_on_the_first_day_is_still_missing(state: Any) -> None:
    """Avant 8 h, l'application n'était pas là ; de 14 h à 18 h, des mesures manquent."""
    found = [
        a
        for a in readings(FIRST, TODAY)
        if (hour := a.start.astimezone(ZONE)).date() != FIRST
        or (hour.hour >= 8 and not 14 <= hour.hour < 18)
    ]
    home = _measured(house(SOLAR, SOLD, BATTERY, WASHER), *found)
    row = follow.follow_report(state, home, NOW).rows[0]
    assert (row.day, row.hours, row.hours_missing) == (FIRST, 12, 4)


def test_a_day_judged_before_its_correction_is_judged_again(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Arrêt entre le bilan corrigé et sa précision : le passage suivant la refait."""
    home, day = lived(), TODAY - timedelta(days=9)

    async def house_of(_: Any) -> House:
        return home

    asked: list[date] = []

    def judge(state: Any, _: House, day: date, now: datetime, told: Any = None) -> bool:
        asked.append(day)
        follow._save(state.database, "day_accuracies", {day: {"status": "ok", "worst": None}}, now)
        return True

    monkeypatch.setattr(house_history, "house_of", house_of)
    monkeypatch.setattr(follow, "record_accuracy", judge)
    monkeypatch.setattr(follow, "PAUSE_S", 0.0)
    with state.database:
        state.database.execute(
            "INSERT INTO first_forecasts VALUES (?, '{}', '{}')", (day.isoformat(),)
        )
    follow._save(state.database, "day_accuracies", {day: {"status": "ok"}}, NOW)
    follow.record_month(state, home, day.replace(day=1), NOW + timedelta(minutes=1))
    asyncio.run(follow.record(state, NOW + timedelta(hours=1), full=False))
    asyncio.run(follow.record(state, NOW + timedelta(hours=2), full=False))
    assert asked == [day]


def test_only_days_with_their_first_forecast_are_judged(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = lived()

    async def house_of(_: Any) -> House:
        return home

    async def at_once(_: float) -> None:
        return None

    asked: list[date] = []

    def judge(state: Any, _: House, day: date, now: datetime, told: Any = None) -> bool:
        asked.append(day)
        status = "incomplete" if day == TODAY - timedelta(days=1) else "ok"
        content = {"status": status, "level": "good" if status == "ok" else None}
        content |= dict.fromkeys(("worst", "confidence", "production", "consumption", "battery"))
        follow._save(state.database, "day_accuracies", {day: content}, now)
        return True

    monkeypatch.setattr(house_history, "house_of", house_of)
    monkeypatch.setattr(follow, "record_accuracy", judge)
    monkeypatch.setattr(follow, "PAUSE_S", 0.0)
    days = [TODAY - timedelta(days=n) for n in (0, 1, 2, 30)]
    with state.database:
        state.database.executemany(
            "INSERT INTO first_forecasts VALUES (?, '{}', '{}')", [(d.isoformat(),) for d in days]
        )
    asyncio.run(follow.record(state, NOW, full=True))
    assert asked == days[1:]  # jamais aujourd'hui
    asked.clear()
    asyncio.run(follow.record(state, NOW, full=False))
    assert asked == [days[1]]  # ses dernières heures manquaient

    rows = {row.day: row for row in follow.follow_report(state, home, NOW).rows}
    assert rows[days[2]].level == "good"
    assert rows[days[1]].level is None
    assert rows[FIRST].level is None


def test_yesterday_is_judged_a_few_minutes_after_midnight(state: Any) -> None:
    def at(day: int, hour: int, minute: int) -> datetime:
        return datetime(2026, 6, day, hour, minute, tzinfo=ZONE).astimezone(UTC)

    assert follow.next_pass(state, at(9, 15, 0)) == 3600
    assert follow.next_pass(state, at(9, 23, 40)) == 23 * 60  # 0 h 03
    assert follow.next_pass(state, at(10, 0, 3)) == 3600  # sans première prévision, rien à juger
    with state.database:
        state.database.execute("INSERT INTO first_forecasts VALUES ('2026-06-09', '{}', '{}')")
    assert follow.next_pass(state, at(10, 0, 3)) == 300
    assert follow.next_pass(state, at(10, 2, 30)) == 3600  # relevés perdus : plus d'insistance
    day = date(2026, 6, 9)
    follow._save(state.database, "day_accuracies", {day: {"status": "incomplete"}}, NOW)
    assert follow.next_pass(state, at(10, 0, 8)) == 300
    follow._save(state.database, "day_accuracies", {day: {"status": "ok"}}, NOW)
    assert follow.next_pass(state, at(10, 0, 13)) == 3600


def test_the_accuracy_keeps_the_confidence_told_before(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(house_history, "cycle_logs", lambda *_: {})
    day = TODAY - timedelta(days=1)
    flat = [0.5] * 24
    initial = {
        "heure_iso": "2026-06-09T00:01:00+02:00",
        "confiance": "fair",
        "horaire": {"production": flat, "consommation": flat, "soc_pct": flat},
    }
    with state.database:
        state.database.execute(
            "INSERT INTO first_forecasts VALUES (?, ?, '{}')",
            (day.isoformat(), json.dumps(initial)),
        )
    assert follow.record_accuracy(state, lived(), day, NOW)
    kept = follow._load(state.database, "day_accuracies")[day]
    assert kept["status"] == "ok" and kept["confidence"] == "fair"
    assert kept["level"] == "poor" and kept["production"] < -60
    assert kept["worst"] in ("production", "consumption", "battery")
    assert not follow.record_accuracy(state, lived(), day - timedelta(days=1), NOW)


def test_a_day_judged_before_learns_what_gave_its_level(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Seule la grandeur en cause s'ajoute : un jugement déjà montré ne change pas."""
    home, day = lived(), TODAY - timedelta(days=9)

    async def house_of(_: Any) -> House:
        return home

    monkeypatch.setattr(house_history, "house_of", house_of)
    monkeypatch.setattr(house_history, "cycle_logs", lambda *_: {})
    monkeypatch.setattr(follow, "PAUSE_S", 0.0)
    flat = [0.5] * 24
    initial = {
        "heure_iso": f"{day}T00:01:00+02:00",
        "horaire": {"production": flat, "consommation": flat, "soc_pct": flat},
    }
    with state.database:
        state.database.execute(
            "INSERT INTO first_forecasts VALUES (?, ?, '{}')",
            (day.isoformat(), json.dumps(initial)),
        )
    asyncio.run(follow.record(state, NOW, full=True))
    made = follow._load(state.database, "day_accuracies")[day]
    assert made["level"] == "poor" and made["worst"]

    told = {"level": made["level"], "production": made["production"]}
    cases: list[tuple[dict[str, Any], str | None]] = [
        ({}, made["worst"]),
        ({"level": "fair"}, None),
        ({"production": made["production"] + 0.3}, None),
    ]
    for changed, worst in cases:
        before = {key: value for key, value in made.items() if key != "worst"}
        before |= told | changed
        follow._save(state.database, "day_accuracies", {day: before}, NOW)
        assert (
            next(row for row in follow.follow_report(state, home, NOW).rows if row.day == day).worst
            is None
        )
        asyncio.run(follow.record(state, NOW, full=False))
        kept = follow._load(state.database, "day_accuracies")[day]
        assert kept == before | {"worst": worst}


def test_the_battery_gap_keeps_its_level_once_rounded() -> None:
    """5,46 est bon, et se lit 5 ; gardé 5,5, il se lisait 6 et prenait la couleur de moyen."""
    found = [forecast_accuracy._battery(50, 50, [gap] * 3, 12) for gap in (5.46, 12.46)]
    assert [(one.gap, one.level) for one in found] == [(5.46, "good"), (12.46, "fair")]
    now = {"level": "good", "production": 1.0, "consumption": 2.0, "battery": 5.46}
    assert follow._unchanged(now, now | {"battery": 5.5})  # gardé au dixième avant la 1.1.1
    assert not follow._unchanged(now, now | {"battery": 5.6})


def test_the_price_of_the_installation(tmp_path: Path) -> None:
    settings = Settings(RunMode.STANDALONE, tmp_path, None, None)
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/settings/installation").json() == {"purchases": []}
        aid = {"day": "2025-09-01", "amount_eur": 500, "label": "Prime", "aid": True}
        panels = {"day": "2025-06-01", "amount_eur": 5400, "label": "", "aid": False}
        saved = client.put("/api/settings/installation", json={"purchases": [aid, panels]})
        assert [one["day"] for one in saved.json()["purchases"]] == ["2025-06-01", "2025-09-01"]
        assert client.get("/api/settings/installation").json() == saved.json()
        wrong = {"purchases": [{**panels, "amount_eur": -1}]}
        assert client.put("/api/settings/installation", json=wrong).status_code == 422
        assert client.get("/api/history/follow").status_code == 503  # pas encore reliée


def test_a_week_runs_from_monday_to_sunday() -> None:
    assert house_history.span_of("week", date(2027, 1, 1)) == (
        date(2026, 12, 28),
        date(2027, 1, 3),
    )
    assert house_history.span_of("month", date(2028, 2, 9))[1] == date(2028, 2, 29)
    assert house_history.span_of("year", date(2026, 7, 1)) == (
        date(2026, 1, 1),
        date(2026, 12, 31),
    )


def test_tables_exist_after_an_update(tmp_path: Path) -> None:
    database: sqlite3.Connection = open_database(tmp_path)
    for table in ("day_balances", "day_accuracies"):
        assert database.execute(f"SELECT COUNT(*) FROM {table}").fetchone() == (0,)
