"""Équipements sans capteur : attribution, totaux conservés, jours figés, capteur relié."""

import asyncio
import json
import random
import sqlite3
import threading
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_house_history import GRID, OFF_PEAK, device
from wattslot import house_history, unattributed, unmetered, unmetered_history
from wattslot.aggregation import HOUR, Aggregate
from wattslot.assistant import tools
from wattslot.backup import finish, prepare, restore_snapshot
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeModel
from wattslot.house_history import House
from wattslot.main import create_app
from wattslot.planning import announced, past
from wattslot.tariff import NO_CONTEXT
from wattslot.unmetered import Habit, Hours, Pattern, Slot, Unmetered, Version

PARIS = ZoneInfo("Europe/Paris")
FIRST = date(2026, 9, 1)
TODAY = date(2026, 12, 30)
NOW = datetime(2026, 12, 30, 18, 5, tzinfo=PARIS)
FRIDGE = device("fridge", DeviceKind.OTHER_LOAD, Role.ENERGY_CONSUMED)
WINE = device("wine", DeviceKind.OTHER_LOAD, Role.ENERGY_CONSUMED)

Load = Callable[[date], dict[int, float]]


def hours_of(first: date, last: date) -> Iterator[datetime]:
    moment = datetime.combine(first, time(), PARIS).astimezone(UTC)
    end = datetime.combine(last + timedelta(days=1), time(), PARIS).astimezone(UTC)
    while moment < end:
        yield moment
        moment += timedelta(hours=1)


class Meters:
    """Compteurs d'une maison : le réseau, et ce que des appareils y prennent."""

    def __init__(self, *loads: Load, last: datetime = NOW) -> None:
        self.values: dict[str, dict[datetime, float]] = {"sensor.grid": {}, "sensor.fridge": {}}
        chance = random.Random(3)
        for moment in hours_of(FIRST, TODAY):
            if moment + timedelta(hours=1) > last:
                break
            local = moment.astimezone(PARIS)
            extra = sum(load(local.date()).get(local.hour, 0.0) for load in loads)
            fridge = 0.05
            self.values["sensor.fridge"][moment] = fridge
            self.values["sensor.grid"][moment] = 0.15 * chance.uniform(0.9, 1.1) + fridge + extra

    def hour_energy(self, entity: str, start: datetime, end: datetime) -> dict[datetime, float]:
        return {m: v for m, v in self.values.get(entity, {}).items() if start <= m < end}

    def read(self, *_: Any) -> list[Any]:
        return []


def heating(day: date) -> dict[int, float]:
    """De 4h à 6h, deux jours sur trois, à partir du 1er novembre."""
    if day < date(2026, 11, 1) or day.toordinal() % 3 == 1:
        return {}
    return {4: 1.0 + 0.1 * (day.toordinal() % 4), 5: 1.4}


class World:
    def __init__(self, api: TestClient, meters: Meters) -> None:
        self.api, self.meters, self.now = api, meters, NOW
        self.devices = [GRID, FRIDGE]
        self.state = cast(Any, api.app).state
        self.state.aggregator = SimpleNamespace(
            status=lambda: SimpleNamespace(complete_until={HOUR: self.now.replace(minute=0)}),
            stop=lambda: asyncio.sleep(0),
        )
        self.upstream: dict[str, str] = {}

    @property
    def house(self) -> House:
        self.state.history_cache = {}
        return House(
            home=HomeModel(devices=self.devices, upstream=self.upstream),
            saved=Configuration(),
            reader=cast(Any, self.meters),
            zone=PARIS,
            tariff=OFF_PEAK,
            context=NO_CONTEXT,
            limit_kwh=50.0,
        )

    def day(self, day: date) -> house_history.DayReport:
        return house_history.day_report(self.state, self.house, day, None, self.now)

    def month(self, month: int) -> house_history.PeriodReport:
        first = date(2026, month, 1)
        return house_history.period_report(self.state, self.house, "month", first, self.now)

    def year(self) -> house_history.PeriodReport:
        return house_history.period_report(
            self.state, self.house, "year", date(2026, 1, 1), self.now
        )

    def declare(self, name: str = "Climatisation", **more: Any) -> str:
        habit = more.pop("habit", {"slots": [{"start": 4, "end": 6}]})
        answer = self.api.post("/api/unmetered", json={"name": name, "habit": habit, **more})
        assert answer.status_code == 201, answer.text
        return str(answer.json()["id"])


@pytest.fixture
def world(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[World]:
    with TestClient(create_app(_settings(tmp_path))) as api:
        found = World(api, Meters(heating))

        async def house(_: Any) -> tuple[Any, House, datetime]:
            return found.state, found.house, found.now

        async def house_of(_: Any) -> House:
            return found.house

        monkeypatch.setattr(unmetered_history, "_house", house)
        monkeypatch.setattr(house_history, "house_of", house_of)
        monkeypatch.setattr(house_history, "first_month", lambda _: FIRST)
        monkeypatch.setattr(house_history, "measured_since", lambda *_: ([], []))
        monkeypatch.setattr(house_history, "devices_until", lambda *_: {})
        monkeypatch.setattr(house_history, "_counts", lambda *_: {})
        monkeypatch.setattr(house_history, "cycle_logs", lambda *_: {})
        yield found
        found.state.aggregator = None


def total(report: Any) -> float:
    """Appareils suivis, équipements estimés, non attribué : la maison, à l'arrondi près."""
    rest = report.unmeasured.energy_kwh if report.unmeasured else 0.0
    behind = {d.key for d in report.devices if d.parent}
    tracked = sum(d.covered_kwh or 0.0 for d in report.devices if d.key not in behind)
    return float(tracked + sum(e.energy_kwh for e in report.estimates) + rest)


def consumed(report: Any) -> float:
    return float((getattr(report, "measured", None) or report).balance.consumption_kwh)


# --- Attribution ------------------------------------------------------------------------------


def habits(*loads: Load) -> tuple[unattributed.Habits, dict[datetime, float]]:
    meters = Meters(*loads)
    rests = {m: v - 0.05 for m, v in meters.values["sensor.grid"].items()}
    return unattributed.Habits(rests, PARIS), rests


def one(key: str = "a", power: int | None = None, *slots: Slot) -> Unmetered:
    habit = Habit(slots=list(slots) or [Slot(start=4, end=6)], power_w=power)
    version = Version(since=FIRST, recorded_at=NOW, habit=habit)
    return Unmetered(id=key, name=key.upper(), created_at=NOW, versions=[version])


def keys(hours: Hours) -> dict[str, float]:
    found: dict[str, float] = {}
    for parts in hours.values():
        for key, kwh in parts.items():
            found[key] = found.get(key, 0.0) + kwh
    return found


def day_with(load: Load, last: date = date(2026, 12, 12)) -> date:
    return next(d for n in range(9) if load(d := last - timedelta(days=n)))


def test_only_what_exceeds_the_base_is_attributed() -> None:
    known, _ = habits(heating)
    day = day_with(heating)
    found = keys(unmetered.estimate(known, day, [one()]))
    assert found["a"] == pytest.approx(sum(heating(day).values()), abs=0.06)


def test_a_day_without_its_habit_gives_nothing_even_if_something_else_runs() -> None:
    off = next(d for n in range(9) if not heating(d := date(2026, 12, 12) - timedelta(days=n)))

    def kettle(day: date) -> dict[int, float]:
        return {5: 0.3} if day == off else {}

    known, _ = habits(heating, kettle)
    assert unmetered.estimate(known, off, [one()]) == {}


def test_the_surplus_of_an_exceptional_peak_stays_a_peak() -> None:
    day = day_with(heating)
    known, rests = habits(heating, lambda d: {5: 6.0} if d == day else {})
    given = unmetered.estimate(known, day, [one()])
    assert keys(given)["a"] < 3.6  # au plus une fois et demie ses fortes heures
    split = unattributed.breakdown(known, [day], TODAY, "hour", unmetered.taken(given))
    assert split is not None
    peak = next(part for part in split.parts if part.kind == "peak")
    assert peak.energy_kwh > 4
    whole = sum(kwh for m, kwh in rests.items() if m.astimezone(PARIS).date() == day)
    left = sum(part.energy_kwh for part in split.parts)
    assert left + keys(given)["a"] == pytest.approx(whole, abs=0.005)


def test_two_devices_at_the_same_hours_share_one_energy() -> None:
    known, _ = habits(heating)
    day = day_with(heating)
    late = one("b", None, Slot(start=5, end=6))
    found = keys(unmetered.estimate(known, day, [one(), late]))
    assert set(found) == {"a", "a+b"}  # 4h : le seul possible ; 5h : on ne sait pas
    assert sum(found.values()) == pytest.approx(keys(unmetered.estimate(known, day, [one()]))["a"])


@pytest.mark.parametrize(
    ("kwh", "powers", "expected"),
    [
        (1.0, (1000, 3000), {"a": 1.0}),
        (3.1, (1000, 3000), {"b": 3.1}),
        (4.0, (1000, 3000), {"a": 1.0, "b": 3.0}),
        (2.0, (1000, 3000), {"a+b": 2.0}),  # ni l'un ni l'autre
        (1.0, (1000, 1100), {"a+b": 1.0}),  # trop proches
        (1.0, (1000, None), {"a+b": 1.0}),
    ],
)
def test_powers_only_settle_a_clear_case(
    kwh: float, powers: tuple[int | None, ...], expected: dict[str, float]
) -> None:
    assert unmetered._split(kwh, list(zip("ab", powers, strict=True))) == pytest.approx(expected)


def test_a_power_never_limits_the_estimate() -> None:
    known, _ = habits(heating)
    day = day_with(heating)
    assert unmetered.estimate(known, day, [one("a", 100)]) == unmetered.estimate(
        known, day, [one()]
    )


@pytest.mark.parametrize(
    ("slot", "day", "hour", "expected"),
    [
        (Slot(start=22, end=6), TODAY, 23, True),
        (Slot(start=22, end=6), TODAY, 5, True),
        (Slot(start=22, end=6), TODAY, 6, False),
        (Slot(start=4, end=6, first_month=11, last_month=3), TODAY, 4, True),
        (Slot(start=4, end=6, first_month=11, last_month=3), date(2026, 7, 1), 4, False),
        (Slot(start=13, end=18, first_month=6, last_month=9), date(2026, 7, 1), 13, True),
        (Slot(start=13, end=18, first_month=6, last_month=9), TODAY, 13, False),
    ],
)
def test_slots_pass_midnight_and_follow_the_season(
    slot: Slot, day: date, hour: int, expected: bool
) -> None:
    assert slot.covers(day, hour) is expected


# --- Bilans -----------------------------------------------------------------------------------


def test_totals_are_the_same_with_and_without_a_declaration(world: World) -> None:
    before: list[Any] = [world.day(date(2026, 12, 29)), world.month(12), world.year()]
    world.declare(since="2026-12-02")
    after: list[Any] = [world.day(date(2026, 12, 29)), world.month(12), world.year()]
    for old, new in zip(before, after, strict=True):
        assert consumed(new) == consumed(old)
        assert total(new) == pytest.approx(consumed(new), abs=0.01)
        assert [d.model_dump() for d in new.devices] == [d.model_dump() for d in old.devices]
        (line,) = new.estimates
        assert line.energy_kwh > 0 and old.unmeasured and new.unmeasured
        assert new.unmeasured.split is not None
        parts = sum(part.energy_kwh for part in new.unmeasured.split.parts)
        assert parts == pytest.approx(new.unmeasured.energy_kwh, abs=0.01)
        # Les coûts aussi se répartissent sans rien ajouter.
        assert line.cost_eur is not None and new.unmeasured.cost_eur is not None
        assert old.unmeasured.cost_eur == pytest.approx(line.cost_eur + new.unmeasured.cost_eur)
        # De 4h à 6h, tout est au tarif de nuit.
        assert line.cost_eur == pytest.approx(0.20 * line.energy_kwh, abs=0.001)
    assert after[1].estimates[0].energy_kwh == pytest.approx(after[2].estimates[0].energy_kwh)
    days = [world.day(date(2026, 12, n)).estimates for n in range(1, 31)]
    assert sum(e.energy_kwh for found in days for e in found) == pytest.approx(
        after[1].estimates[0].energy_kwh, abs=0.02
    )
    assert after[0].estimate_hours[line.key].keys() == {4, 5}


def test_a_day_without_the_habit_says_so(world: World) -> None:
    world.declare(since="2026-12-02")
    off = next(d for n in range(1, 9) if not heating(d := TODAY - timedelta(days=n)))
    (line,) = world.day(off).estimates
    assert (line.energy_kwh, line.days, line.cost_eur) == (0.0, 0, None)


def test_hours_without_measure_are_neither_estimated_nor_null(world: World) -> None:
    world.declare(since="2026-12-02")
    day = day_with(heating, date(2026, 12, 28))
    lost = datetime(day.year, day.month, day.day, 4, tzinfo=PARIS).astimezone(UTC)
    whole = world.day(day)
    del world.meters.values["sensor.grid"][lost]
    report = world.day(day)
    assert report.estimates[0].energy_kwh < whole.estimates[0].energy_kwh
    assert total(report) == pytest.approx(consumed(report), abs=0.01)
    assert set(report.estimate_hours[report.estimates[0].key]) == {5}


def test_a_device_already_measured_takes_nothing(world: World) -> None:
    before = world.day(date(2026, 12, 29))
    world.declare("Borne vélo", habit={"parent": "fridge"})
    world.now = NOW + timedelta(days=0)
    report = world.day(TODAY)
    (line,) = report.estimates
    assert (line.parent, line.energy_kwh) == ("fridge", 0.0)
    assert world.day(date(2026, 12, 29)) == before


def test_a_device_behind_another_is_not_counted_twice(world: World) -> None:
    """Lot C : la cave à vin est déjà dans la mesure du réfrigérateur."""
    world.devices.append(WINE)
    world.meters.values["sensor.wine"] = dict.fromkeys(world.meters.values["sensor.fridge"], 0.02)
    world.upstream = {"wine": "fridge"}
    world.declare(since="2026-12-02")
    report = world.month(12)
    assert total(report) == pytest.approx(consumed(report), abs=0.01)


def test_the_change_of_season_ends_the_attribution(world: World) -> None:
    slot = {"start": 4, "end": 6, "first_month": 1, "last_month": 11}
    world.declare(habit={"slots": [slot]}, since="2026-11-01")
    assert world.month(11).estimates[0].energy_kwh > 20
    assert world.month(12).estimates[0].energy_kwh == 0


# --- Jours figés et versions ------------------------------------------------------------------


def test_from_today_changes_no_past_day(world: World) -> None:
    key = world.declare(since="2026-11-10")
    past = [date(2026, 11, 12), date(2026, 11, 28), date(2026, 12, 20), date(2026, 12, 29)]
    before = [world.day(day) for day in past]
    answer = world.api.put(
        f"/api/unmetered/{key}",
        json={"name": "Climatisation", "habit": {"slots": [{"start": 5, "end": 6}]}},
    )
    assert answer.status_code == 200
    assert [version["since"] for version in answer.json()["versions"]] == [
        "2026-11-10",
        "2026-12-30",
    ]
    assert [world.day(day) for day in past] == before
    assert world.day(TODAY).estimate_hours[f"unmetered:{key}"].keys() == {5}


def test_a_change_of_the_past_is_wanted_and_noted(world: World) -> None:
    key = world.declare(since="2026-11-10")
    kept = world.day(date(2026, 11, 12))
    seen = day_with(heating, date(2026, 11, 28))
    form = {
        "name": "Climatisation",
        "habit": {"slots": [{"start": 5, "end": 6}]},
        "since": "2026-11-20",
    }
    preview = world.api.post("/api/unmetered/preview", json={**form, "id": key}).json()["change"]
    assert preview["after_kwh"] < preview["before_kwh"]
    assert preview["before_kwh"] + preview["unattributed_before_kwh"] == pytest.approx(
        preview["after_kwh"] + preview["unattributed_after_kwh"], abs=0.005
    )
    world.day(date(2026, 11, 12))
    assert world.api.put(f"/api/unmetered/{key}", json=form).status_code == 200
    assert world.day(date(2026, 11, 12)) == kept
    assert world.day(seen).estimate_hours[f"unmetered:{key}"].keys() <= {5}
    revised = dict(
        world.state.database.execute("SELECT day, revised_at FROM unmetered_days").fetchall()
    )
    assert revised["2026-11-12"] is None and revised[seen.isoformat()] is not None
    month = world.month(11).estimates[0].energy_kwh + world.month(12).estimates[0].energy_kwh
    first = [world.day(date(2026, 11, n)).estimates for n in range(10, 20)]
    earlier = sum(e.energy_kwh for found in first for e in found)
    assert month - earlier == pytest.approx(preview["after_kwh"], abs=0.02)


def test_a_settled_day_never_moves_by_itself(world: World) -> None:
    world.declare(since="2026-11-10")
    day = day_with(heating, date(2026, 11, 28))
    before = world.day(day)
    # Une tout autre maison ensuite : les habitudes autour de ce jour ne sont plus les mêmes.
    for moment in world.meters.values["sensor.grid"]:
        local = moment.astimezone(PARIS)
        if local.date() > day and local.hour in (4, 5):
            world.meters.values["sensor.grid"][moment] = 0.2
    after = world.day(day)
    assert after.estimates == before.estimates
    # Un jour encore récent, lui, suit ce qui est mesuré.
    assert world.day(date(2026, 12, 29)).estimates[0].energy_kwh == 0


def test_corrected_measures_bound_a_settled_day_and_it_is_said(world: World) -> None:
    world.declare(since="2026-11-10")
    day = day_with(heating, date(2026, 11, 28))
    assert not world.day(day).estimates[0].reduced
    for moment in world.meters.values["sensor.grid"]:
        local = moment.astimezone(PARIS)
        if local.date() == day and local.hour in (4, 5):
            world.meters.values["sensor.grid"][moment] = 0.3
    report = world.day(day)
    (line,) = report.estimates
    assert line.reduced and line.energy_kwh == pytest.approx(0.5, abs=0.01)
    assert total(report) == pytest.approx(consumed(report), abs=0.01)


def test_days_settle_without_opening_any_report(world: World) -> None:
    world.declare(since="2026-12-02")
    world.now = NOW + timedelta(days=5)
    unmetered_history._freeze_recent(world.state, world.house, world.now)
    kept = unmetered.frozen(world.state.database, FIRST, TODAY)
    assert max(kept) == date(2026, 12, 6) and min(kept) == date(2026, 12, 2)


def test_a_first_declaration_starts_today_unless_asked(world: World) -> None:
    world.declare()
    assert world.day(date(2026, 12, 29)).estimates == []
    assert world.day(TODAY).estimates


# --- Suppression ------------------------------------------------------------------------------


@pytest.mark.parametrize("withdraw", [False, True])
def test_deleting_keeps_or_gives_back_past_estimates(world: World, withdraw: bool) -> None:
    before = world.month(12)
    key = world.declare(since="2026-11-10")
    declared = world.month(12)
    past = world.api.get(f"/api/unmetered/{key}/past").json()
    whole = declared.estimates[0].energy_kwh + world.month(11).estimates[0].energy_kwh
    assert past == {"estimated_kwh": pytest.approx(whole, abs=0.02), "shared_kwh": 0}
    answer = world.api.delete(f"/api/unmetered/{key}", params={"withdraw": withdraw})
    assert answer.status_code == 204
    report = world.month(12)
    assert consumed(report) == consumed(before)
    if withdraw:
        assert report == before
    else:
        today = world.day(TODAY)
        assert today.estimates == []
        assert report.estimates[0].names == ["Climatisation"]
        assert total(report) == pytest.approx(consumed(report), abs=0.01)
    assert world.api.get("/api/unmetered").json()["devices"] == []
    world.declare(since="2026-12-20")  # le nom est libre de nouveau


def test_withdrawing_leaves_the_history_of_the_others(world: World) -> None:
    key = world.declare(since="2026-11-10")
    other = world.declare(
        "Chauffage", habit={"slots": [{"start": 5, "end": 6}]}, since="2026-11-10"
    )
    before = {line.key: line.energy_kwh for line in world.month(12).estimates}
    joint = "unmetered:" + "+".join(sorted((key, other)))
    # Le chauffage n'est que dans la part commune : rien ne le dit « non visible ».
    assert set(before) == {f"unmetered:{key}", joint}
    world.api.delete(f"/api/unmetered/{key}", params={"withdraw": True})
    after = {line.key: line.energy_kwh for line in world.month(12).estimates}
    # Aujourd'hui seul change : le chauffage y est désormais seul possible.
    assert f"unmetered:{key}" not in after
    assert after[joint] + after[f"unmetered:{other}"] == pytest.approx(before[joint], abs=0.01)


# --- Capteur ----------------------------------------------------------------------------------


def link(world: World, begin: datetime, gap: date | None = None) -> str:
    """Le même équipement, mesuré à partir de ``begin``."""
    values = {}
    for moment in world.meters.values["sensor.grid"]:
        local = moment.astimezone(PARIS)
        if moment >= begin and local.date() != gap:
            values[moment] = heating(local.date()).get(local.hour, 0.0)
    world.meters.values["sensor.wine"] = values
    key = world.declare(since="2026-11-10")
    world.devices.append(WINE)
    return key


def test_a_sensor_replaces_the_estimate_from_its_first_measure(world: World) -> None:
    begin = datetime(2026, 12, 20, 5, tzinfo=PARIS)
    before = world.month(12)
    key = link(world, begin)
    seen = day_with(heating, date(2026, 12, 10))
    earlier = world.day(seen)
    preview = world.api.post(f"/api/unmetered/{key}/link/preview", json={"device": "wine"}).json()
    assert datetime.fromisoformat(preview["measured_from"]) == begin
    assert preview["measured_kwh"] > 0 and preview["estimated_kwh"] > 0
    answer = world.api.post(f"/api/unmetered/{key}/link", json={"device": "wine"})
    assert datetime.fromisoformat(answer.json()["link"]["measured_from"]) == begin
    report = world.month(12)
    assert consumed(report) == consumed(before)
    assert total(report) == pytest.approx(consumed(report), abs=0.01)
    (line,) = report.estimates
    assert line.linked == "wine"
    # Le jour du passage : l'heure d'avant estimée, celles d'après mesurées, rien deux fois.
    turn = world.day(date(2026, 12, 20))
    assert total(turn) == pytest.approx(consumed(turn), abs=0.01)
    assert all(hours.keys() <= {4} for hours in turn.estimate_hours.values())
    assert world.day(seen).estimates[0].energy_kwh == (earlier.estimates[0].energy_kwh)
    # Le capteur est pris : il ne peut pas servir à un autre.
    other = world.declare("Chauffage")
    taken = world.api.post(f"/api/unmetered/{other}/link", json={"device": "wine"})
    assert taken.status_code == 409


def test_an_interrupted_sensor_never_gives_way_to_the_estimate(world: World) -> None:
    gap = day_with(heating, date(2026, 12, 28))
    key = link(world, datetime(2026, 12, 20, tzinfo=PARIS), gap)
    world.api.post(f"/api/unmetered/{key}/link", json={"device": "wine"})
    report = world.day(gap)
    (line,) = report.estimates
    assert (line.energy_kwh, line.missing_hours) == (0.0, 24)
    assert report.unmeasured is not None
    assert report.unmeasured.energy_kwh > 2  # ce qui manque reste non attribué
    # Un zéro mesuré n'est pas une absence.
    idle = next(d for n in range(1, 9) if not heating(d := TODAY - timedelta(days=n)) and d != gap)
    assert world.day(idle).estimates == []


def test_a_history_taken_back_later_moves_the_first_measure(world: World) -> None:
    key = link(world, datetime(2026, 12, 20, tzinfo=PARIS))
    world.api.post(f"/api/unmetered/{key}/link", json={"device": "wine"})
    whole = {
        m: heating(m.astimezone(PARIS).date()).get(m.astimezone(PARIS).hour, 0.0)
        for m in world.meters.values["sensor.grid"]
    }
    world.meters.values["sensor.wine"] = whole
    unmetered_history.refresh_links(world.state, world.house, NOW)
    for month in (11, 12):
        report = world.month(month)
        assert report.estimates == []
        assert total(report) == pytest.approx(consumed(report), abs=0.01)


def test_a_linked_device_keeps_its_first_measure(world: World) -> None:
    """Relu le 30/12/2026 : un second capteur ne rend pas la parole à l'estimation."""
    begin = datetime(2026, 12, 20, 5, tzinfo=PARIS)
    key = link(world, begin)
    world.api.post(f"/api/unmetered/{key}/link", json={"device": "wine"})
    second = device("second", DeviceKind.OTHER_LOAD, Role.ENERGY_CONSUMED)
    world.meters.values["sensor.second"] = {
        m: kwh for m, kwh in world.meters.values["sensor.wine"].items() if m > begin + timedelta(4)
    }
    world.devices.append(second)
    for path in ("link", "link/preview"):
        again = world.api.post(f"/api/unmetered/{key}/{path}", json={"device": "second"})
        assert (again.status_code, again.json()["detail"]) == (409, "already_linked")
    # Le premier appareil retiré de WattSlot : un autre peut prendre sa place, sans rien estimer.
    world.devices.remove(WINE)
    shown = world.api.post(f"/api/unmetered/{key}/link/preview", json={"device": "second"}).json()
    assert datetime.fromisoformat(shown["measured_from"]) > begin + timedelta(4)
    assert datetime.fromisoformat(shown["stopped_from"]) == begin
    between = next(day for day in shown["days"] if day["day"] == "2026-12-22")
    assert (between["kwh"], between["measured_kwh"]) == (None, None)
    answer = world.api.post(f"/api/unmetered/{key}/link", json={"device": "second"})
    assert datetime.fromisoformat(answer.json()["link"]["measured_from"]) == begin


def test_two_devices_never_share_a_sensor(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """Deux demandes au même instant : la première contrôlée avant l'écriture de l'autre."""
    key = link(world, datetime(2026, 12, 20, 5, tzinfo=PARIS))
    other = world.declare("Chauffage")
    monkeypatch.setattr(unmetered_history, "_chosen", lambda *_: WINE)
    answers = [
        world.api.post(f"/api/unmetered/{one_key}/link", json={"device": "wine"})
        for one_key in (key, other)
    ]
    assert [a.status_code for a in answers] == [200, 409]
    assert answers[1].json()["detail"] == "sensor_used"


def test_a_slow_change_does_not_erase_a_link(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    """Le changement du passé, long à recalculer, réécrit l'équipement : le capteur relié pendant
    ce temps doit rester."""
    key = link(world, datetime(2026, 12, 20, 5, tzinfo=PARIS))
    started, release = threading.Event(), threading.Event()
    store = unmetered_history._store

    def slow(*args: Any) -> None:
        started.set()
        assert release.wait(20)
        store(*args)

    monkeypatch.setattr(unmetered_history, "_store", slow)
    form = {"name": "Clim", "habit": {"slots": [{"start": 4, "end": 6}]}, "since": "2026-11-20"}
    calls = [
        threading.Thread(
            target=world.api.put, args=(f"/api/unmetered/{key}",), kwargs={"json": form}
        ),
        threading.Thread(
            target=world.api.post,
            args=(f"/api/unmetered/{key}/link",),
            kwargs={"json": {"device": "wine"}},
        ),
    ]
    calls[0].start()
    assert started.wait(20)
    calls[1].start()
    calls[1].join(1)  # il attend la fin du changement
    release.set()
    for call in calls:
        call.join(20)
    (saved,) = unmetered.load(world.state.database)
    assert saved.name == "Clim" and saved.link is not None and saved.link.device == "wine"


def test_days_estimated_before_a_parent_stay_visible(world: World) -> None:
    key = world.declare(since="2026-12-01")
    form = {"name": "Clim", "habit": {"slots": [], "parent": "fridge"}, "since": "2026-12-15"}
    assert world.api.put(f"/api/unmetered/{key}", json=form).status_code == 200
    report = world.month(12)
    (line,) = report.estimates
    assert line.energy_kwh > 0 and line.parent is None
    assert total(report) == pytest.approx(consumed(report), abs=0.01)
    assert world.day(date(2026, 12, 20)).estimates[0].parent == "fridge"


def test_a_silent_sensor_is_not_shown_as_zero(world: World) -> None:
    gap = day_with(heating, date(2026, 12, 28))
    key = link(world, datetime(2026, 12, 20, 5, tzinfo=PARIS), gap)
    shown = world.api.post(f"/api/unmetered/{key}/link/preview", json={"device": "wine"}).json()
    days = {date.fromisoformat(day["day"]): day for day in shown["days"]}
    assert (len(days), max(days)) == (28, TODAY)
    assert (days[gap]["kwh"], days[gap]["measured_kwh"]) == (None, None)
    # Le jour du passage : l'estimé et le mesuré restent distincts.
    assert days[date(2026, 12, 20)]["kwh"] == pytest.approx(heating(date(2026, 12, 20))[4], abs=0.1)
    assert days[date(2026, 12, 20)]["measured_kwh"] == pytest.approx(1.4)
    assert sum(day["kwh"] or 0 for day in shown["days"]) == pytest.approx(
        shown["estimated_kwh"], abs=0.01
    )
    # Muet depuis plus de 28 jours : rien de mesuré, et non zéro.
    old = datetime(2026, 11, 20, tzinfo=PARIS)
    world.meters.values["sensor.wine"] = {old.astimezone(UTC): 1.0}
    shown = world.api.post(f"/api/unmetered/{key}/link/preview", json={"device": "wine"}).json()
    assert shown["measured_kwh"] is None


@pytest.mark.parametrize("powers", [(None, None), (1000, 3000)])
def test_daily_bars_add_up_to_the_totals(world: World, powers: tuple[int | None, ...]) -> None:
    for name, power in zip(("Climatisation", "Radiateur"), powers, strict=True):
        slots = [{"start": 4, "end": 6}]
        world.declare(name, habit={"slots": slots, "power_w": power}, since="2026-11-10")
    devices = world.api.get("/api/unmetered").json()["devices"]
    for one_device in devices:
        for key, field in (("kwh", "energy_kwh"), ("shared_kwh", "shared_kwh")):
            bars = sum(day[key] or 0.0 for day in one_device["days"])
            assert bars == pytest.approx(one_device[field], abs=0.01)
    assert any(d["energy_kwh"] > 0 for d in devices) == (powers[0] is not None)


def test_totals_hold_on_the_day_of_25_hours(world: World) -> None:
    def night(day: date) -> dict[int, float]:
        return {2: 1.2, 3: 1.2} if day.toordinal() % 3 != 1 else {}

    world.meters.values.update(Meters(night).values)
    change = date(2026, 10, 25)
    before = world.day(change)
    world.declare(habit={"slots": [{"start": 2, "end": 4}]}, since="2026-10-01")
    after = world.day(change)
    assert night(change) and consumed(after) == consumed(before)
    assert total(after) == pytest.approx(consumed(after), abs=0.01)
    assert after.estimates[0].energy_kwh == pytest.approx(3 * 1.2, abs=0.2)  # 2h compte deux fois


# --- Suggestion -------------------------------------------------------------------------------


def test_a_clear_habit_is_suggested_then_ignored_until_it_changes(world: World) -> None:
    found = world.api.get("/api/unmetered").json()["suggestion"]
    assert (found["start"], found["end"], found["measured_days"]) == (4, 6, 28)
    assert found["days"] in (18, 19)
    assert "name" not in found
    assert world.api.post("/api/unmetered/dismissed", json=found).status_code == 204
    overview = world.api.get("/api/unmetered").json()
    assert overview["suggestion"] is None and overview["dismissed"] == [found]
    for moment, kwh in list(world.meters.values["sensor.grid"].items()):
        if moment.astimezone(PARIS).hour in (4, 5):
            world.meters.values["sensor.grid"][moment] = kwh * 2  # une tout autre énergie
    assert world.api.get("/api/unmetered").json()["suggestion"] is not None
    restored = world.api.post("/api/unmetered/dismissed/restore", json=found)
    assert restored.status_code == 204
    assert world.api.get("/api/unmetered").json()["dismissed"] == []


def test_an_ignored_habit_that_stopped_is_said_so(world: World) -> None:
    found = world.api.get("/api/unmetered").json()["suggestion"]
    world.api.post("/api/unmetered/dismissed", json=found)
    assert world.api.get("/api/unmetered").json()["faded"] == []
    for moment, kwh in list(world.meters.values["sensor.grid"].items()):
        if moment.astimezone(PARIS).hour in (4, 5):
            world.meters.values["sensor.grid"][moment] = min(kwh, 0.2)
    overview = world.api.get("/api/unmetered").json()
    assert overview["dismissed"] == overview["faded"] == [found]
    world.api.post("/api/unmetered/dismissed/restore", json=found)
    overview = world.api.get("/api/unmetered").json()
    assert overview["dismissed"] == [] and overview["suggestion"] is None


def test_a_restored_suggestion_comes_before_a_bigger_one(world: World) -> None:
    def day_and_night(day: date) -> dict[int, float]:
        return {4: 1.2, 5: 1.2, 20: 0.9} if day.toordinal() % 3 != 1 else {}

    world.meters.values.update(Meters(day_and_night).values)

    def waiting() -> dict[str, Any]:
        found: dict[str, Any] = world.api.get("/api/unmetered").json()["suggestion"]
        return found

    big = waiting()
    world.api.post("/api/unmetered/dismissed", json=big)
    small = waiting()
    assert (big["start"], small["start"]) == (4, 20)
    world.api.post("/api/unmetered/dismissed", json=small)
    world.api.post("/api/unmetered/dismissed/restore", json=big)
    assert waiting() == big
    world.api.post("/api/unmetered/dismissed/restore", json=small)
    assert waiting() == small


def test_a_declared_habit_is_not_suggested_again(world: World) -> None:
    world.declare(since="2026-12-02")
    overview = world.api.get("/api/unmetered").json()
    assert overview["suggestion"] is None
    (line,) = overview["devices"]
    assert line["seen_days"] in (18, 19) and line["energy_kwh"] > 40


def test_a_new_slot_beside_a_declared_device_may_be_its_own(world: World) -> None:
    key = world.declare(habit={"slots": [{"start": 5, "end": 6}]}, since="2026-12-02")
    overview = world.api.get("/api/unmetered").json()
    assert (overview["suggestion"]["start"], overview["suggestion"]["end"]) == (4, 5)
    assert overview["similar"] == key
    assert len(overview["devices"][0]["habit"]["slots"]) == 1  # rien n'est ajouté sans accord


@pytest.mark.parametrize(
    ("load", "expected"),
    [
        (lambda d: {19: 1.0} if d.toordinal() % 7 == 0 else {}, 0),  # quatre fois par mois
        (lambda d: {19: 0.3}, 0),  # trop peu à chaque fois
        (lambda d: {19: 0.8, 20: 0.6} if d.toordinal() % 3 else {}, 1),
        (lambda d: {h: 0.5 for h in range(8, 20)}, 1),  # une bonne partie de la journée
        (lambda d: {int(d.toordinal() * 7 % 24): 2.0}, 0),  # jamais à la même heure
        (lambda d: {7: 1.0, 20: 1.2}, 2),
    ],
)
def test_suggestions_on_various_homes(load: Load, expected: int) -> None:
    known, _ = habits(load)
    days = [TODAY - timedelta(days=n) for n in range(1, 29)]
    assert len(unmetered.patterns(known, days, {})) == expected


def test_a_day_without_measure_is_not_an_absence() -> None:
    known, rests = habits(heating)
    days = [TODAY - timedelta(days=n) for n in range(1, 29)]
    (whole,) = unmetered.patterns(known, days, {})
    lost = {m: v for m, v in rests.items() if m.astimezone(PARIS).day not in (10, 11, 12)}
    (found,) = unmetered.patterns(unattributed.Habits(lost, PARIS), days, {})
    assert (whole.measured_days, found.measured_days) == (28, 25)


def test_similar_patterns() -> None:
    base = Pattern(start=4, end=6, days=18, measured_days=28, energy_kwh=2.4, mean_w=1200)
    assert base.like(base.model_copy(update={"days": 22, "energy_kwh": 3.0}))
    for change in ({"start": 19, "end": 21}, {"energy_kwh": 5.0}, {"days": 7}):
        assert not base.like(base.model_copy(update=change))


# --- Refus, sauvegarde, Assistant -------------------------------------------------------------


@pytest.mark.parametrize(
    ("form", "code"),
    [
        ({"name": "fridge"}, "name_used"),
        ({"name": "  "}, "name_missing"),
        ({"habit": {}}, "slot_missing"),
        ({"habit": {"slots": [{"start": 4, "end": 4}]}}, "slot_empty"),
        ({"habit": {"slots": [{"start": 4, "end": 6, "first_month": 6}]}}, "season_incomplete"),
        ({"habit": {"parent": "unknown"}}, "parent_unknown"),
        ({"since": "2027-01-01"}, "since_future"),
    ],
)
def test_incomplete_forms_are_refused(world: World, form: dict[str, Any], code: str) -> None:
    whole = {"name": "Climatisation", "habit": {"slots": [{"start": 4, "end": 6}]}, **form}
    answer = world.api.post("/api/unmetered", json=whole)
    assert (answer.status_code, answer.json()["detail"][0]["code"]) == (422, code)


def test_the_preview_records_nothing(world: World) -> None:
    form = {"habit": {"slots": [{"start": 4, "end": 6}]}}
    found = world.api.post("/api/unmetered/preview", json=form).json()
    assert found["seen_days"] in (18, 19) and found["measured_days"] == 28
    assert len(found["days"]) == 28 and found["change"] is None
    assert 1000 < found["mean_w"] < 1500
    assert unmetered.load(world.state.database) == []
    assert unmetered.frozen(world.state.database, FIRST, TODAY) == {}


def test_a_backup_keeps_declarations_and_settled_days(world: World, tmp_path: Path) -> None:
    world.declare(since="2026-11-10")
    world.month(11)
    kept = unmetered.frozen(world.state.database, FIRST, TODAY)
    assert kept
    target = tmp_path / "copy"
    target.mkdir()
    prepare(target, world.state.database, world.state.graph)
    assert restore_snapshot(target)
    finish(target)
    copy = sqlite3.connect(next(target.glob("*.db")))
    assert unmetered.load(copy) == unmetered.load(world.state.database)
    assert unmetered.frozen(copy, FIRST, TODAY) == kept
    copy.close()


def test_planning_does_not_know_them() -> None:
    """Le moteur et les premières prévisions ne lisent ni les déclarations ni les estimations."""
    source = Path(unmetered.__file__).parent / "planning"
    for path in source.glob("*.py"):
        assert "unmetered" not in path.read_text(encoding="utf-8"), path.name


def test_the_assistant_never_calls_an_estimate_a_measure(world: World) -> None:
    world.declare(since="2026-12-02")
    span = house_history.span_report(
        world.state, world.house, date(2026, 12, 1), date(2026, 12, 29), NOW
    )
    assert span.unmeasured is not None and span.unmeasured.split is None
    result: dict[str, Any] = {"measured": tools.measured_values(span)}
    assert "Climatisation" not in json.dumps(result)
    texts = tools.estimate_texts(span, "fr")
    assert "≈" in texts["Climatisation"] and "pas une mesure" in texts["Climatisation"]


@pytest.mark.parametrize("asked", ["2026-12-29", "2026-12"])
def test_the_assistant_gets_the_estimate_of_a_day_and_of_a_period(
    world: World, monkeypatch: pytest.MonkeyPatch, asked: str
) -> None:
    """Un jour seul l'oubliait : « Combien la climatisation a consommé hier ? » restait sans
    réponse au banc du 30/12/2026."""
    world.declare(since="2026-12-02")

    async def span(_: Any, first: date, last: date) -> Any:
        return house_history.span_report(world.state, world.house, first, last, NOW)

    async def no_view(*_: Any) -> None:
        return None

    monkeypatch.setattr(tools, "measured_span", span)
    monkeypatch.setattr(tools, "day_view_of", no_view)
    monkeypatch.setattr(tools, "today_of", lambda _: TODAY)
    found = asyncio.run(tools.get_energy(world.state, asked))
    assert list(found)[1] == "estimated_without_sensor"
    assert found["estimated_without_sensor"]["Climatisation"].startswith("≈ ")
    assert "Climatisation" not in found["measured"].get("devices", {})
    # Sans cela, le total de la maison était donné pour celui de la climatisation.
    assert "kWh pour toute la maison" in found["measured"]["consumption_kwh"]


def test_a_gap_cites_the_declared_device_as_a_guess(world: World) -> None:
    from wattslot.planning.forecast_gaps import Facts, consumption_reasons

    facts = Facts(
        consumption={4: 1.5, 5: 1.7},
        devices={"fridge": {4: 0.05, 5: 0.05}},
        planned={"fridge": [0.05] * 24},
        estimated={"Climatisation": {4: 1.1, 5: 1.4}},
    )
    (reason,) = consumption_reasons(facts)(range(4, 6), 2.5)
    assert (reason.code, reason.kwh) == ("unattributed", 3.1)
    assert (reason.estimated_kwh, reason.estimated_for) == (2.5, ["Climatisation"])


# --- Frise ------------------------------------------------------------------------------------


def plan_flows(day: date, measured: int, kwh: float = 3.0) -> list[house_history.Flow]:
    """Heures d'un jour, mesurées jusqu'à ``measured`` puis prévues, tout du réseau."""
    return [
        house_history.Flow(
            moment.astimezone(PARIS),
            measured=moment.astimezone(PARIS).hour < measured,
            consumption=kwh,
            grid=kwh,
            imported=kwh,
        )
        for moment in hours_of(day, day)
    ]


def timeline(
    world: World, day: date, measured: int, estimated: dict[str, dict[int, float]] | None = None
) -> list[unmetered.UnmeteredRow]:
    return unmetered_history.timeline_rows(
        world.state, world.house, day, plan_flows(day, measured), estimated or {}, True, world.now
    )


def test_the_timeline_shows_what_the_forecast_holds_of_a_device(world: World) -> None:
    """Le même calcul que la prévision : avec et sans le chauffage, l'écart est sa part."""
    world.declare()  # à partir d'aujourd'hui : la courbe contient quand même les jours d'avant
    tomorrow = TODAY + timedelta(days=1)

    def forecast(*loads: Load) -> dict[int, float]:
        series: past.DaySeries = {}
        for moment, kwh in Meters(*loads).values["sensor.grid"].items():
            local = moment.astimezone(PARIS)
            if TODAY - timedelta(weeks=9) <= local.date() < TODAY:
                series.setdefault(local.date(), {})[local.hour] = kwh
        return past.baseline_part(series, tomorrow)

    whole, without = forecast(heating), forecast()
    (row,) = timeline(world, tomorrow, 0)
    (bar,) = row.bars
    assert (bar.start_hour, bar.end_hour, bar.planned) == (4, 6, True)
    assert set(row.planned_hours) == {4, 5}
    for hour, kwh in row.planned_hours.items():
        assert kwh == pytest.approx(whole[hour] - without[hour], abs=0.03)
    assert bar.energy_kwh == pytest.approx(sum(row.planned_hours.values()), abs=0.002)
    assert row.cost_eur is not None and row.cost_eur > 0


def test_a_planned_row_gives_way_to_the_measured_hours(world: World) -> None:
    key = world.declare()
    (before,) = timeline(world, TODAY, 4)
    assert [bar.planned for bar in before.bars] == [True]
    # La première heure est mesurée et le chauffage s'y voit : l'autre reste prévue.
    (during,) = timeline(world, TODAY, 5, {f"unmetered:{key}": {4: 1.1}})
    assert [(b.start_hour, b.end_hour, b.planned) for b in during.bars] == [
        (4, 5, False),
        (5, 6, True),
    ]
    (after,) = timeline(world, TODAY, 6, {f"unmetered:{key}": {4: 1.1, 5: 1.4}})
    assert [(b.start_hour, b.end_hour, b.energy_kwh, b.planned) for b in after.bars] == [
        (4, 6, 2.5, False)
    ]
    # Mesuré, et rien ne s'est vu : la ligne disparaît.
    assert timeline(world, TODAY, 6) == []


def test_devices_at_the_same_hours_share_a_planned_row(world: World) -> None:
    first = world.declare(habit={"slots": [{"start": 4, "end": 6}]})
    second = world.declare("Sèche-serviettes", habit={"slots": [{"start": 5, "end": 6}]})
    rows = timeline(world, TODAY + timedelta(days=1), 0)
    assert [(row.devices, row.bars[0].start_hour) for row in rows] == [
        ([first], 4),
        (sorted([first, second]), 5),
    ]


@pytest.mark.parametrize("months, shown", [((11, 3), True), ((6, 8), False)])
def test_a_planned_row_follows_the_season(
    world: World, months: tuple[int, int], shown: bool
) -> None:
    slot = {"start": 4, "end": 6, "first_month": months[0], "last_month": months[1]}
    world.declare(habit={"slots": [slot]})
    assert bool(timeline(world, TODAY + timedelta(days=1), 0)) is shown


def test_nothing_is_planned_for_what_the_curve_does_not_hold(world: World) -> None:
    world.declare(habit={"slots": [{"start": 14, "end": 16}]})  # rien ne revient à ces heures
    assert timeline(world, TODAY + timedelta(days=1), 0) == []


def test_a_past_day_draws_its_estimates_only(world: World) -> None:
    world.declare(since="2026-12-02")
    seen, unseen = (
        day_with(heating),
        next(day for n in range(14) if not heating(day := date(2026, 12, 12) - timedelta(days=n))),
    )
    report = world.day(seen)
    (row,) = report.unmetered_rows
    assert not any(bar.planned for bar in row.bars)
    assert sum(b.energy_kwh for b in row.bars) == pytest.approx(report.estimates[0].energy_kwh)
    assert row.cost_eur == pytest.approx(report.estimates[0].cost_eur, abs=0.001)
    assert world.day(unseen).unmetered_rows == []


# --- Vraies bornes, au quart d'heure ----------------------------------------------------------

FOUR = datetime(2026, 12, 30, 4, tzinfo=PARIS).astimezone(UTC)


def quarters(*runs: tuple[int, int, float]) -> dict[datetime, float]:
    """0,4 kW de 2h à 8h, et ``kw`` de plus entre ces minutes, comptées depuis 4h."""
    return {
        FOUR + timedelta(minutes=m): 0.4 + sum(kw for a, b, kw in runs if a <= m < b)
        for m in range(-120, 240, 15)
    }


def seen(rest: dict[datetime, float]) -> tuple[int, int] | None:
    found = unmetered.seen_between(rest, FOUR, FOUR + timedelta(hours=2))
    if found is None:
        return None
    return tuple(int((m - FOUR).total_seconds() // 60) for m in found)  # type: ignore[return-value]


@pytest.mark.parametrize(
    ("runs", "expected"),
    [
        ([(15, 120, 2.0)], (15, 120)),  # le 01/01/2027 : 4h15 et non 4h
        ([(30, 45, 3.3), (45, 105, 2.0), (105, 120, 0.9)], (30, 120)),  # elle ralentit
        ([(-30, 75, 2.0)], (-30, 75)),  # en avance : avant ses heures
        ([(45, 165, 2.0)], (45, 165)),  # en retard : après ses heures
        ([(0, 15, 3.0), (60, 75, 3.0), (105, 120, 3.0)], None),  # compteur à gros pas
        ([(45, 60, 4.0)], None),  # un seul pas
        ([(0, 120, 0.2)], None),  # trop petit pour le dire
    ],
)
def test_the_house_shows_when_it_really_ran(
    runs: list[tuple[int, int, float]], expected: tuple[int, int] | None
) -> None:
    assert seen(quarters(*runs)) == expected


def test_a_missing_quarter_says_nothing() -> None:
    rest = quarters((15, 120, 2.0))
    del rest[FOUR + timedelta(minutes=45)]
    assert seen(rest) is None


def test_the_timeline_row_has_its_real_start(world: World) -> None:
    key = f"unmetered:{world.declare()}"
    missing: set[datetime] = set()

    def read(entity: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        # Le réfrigérateur suivi n'est pas lui : ses 0,1 kWh de 4h à 4h15 ne comptent pas.
        fridge = {m: 0.1 if m == FOUR else 0.0 for m in quarters() if m not in missing}
        values = (
            {m: kw / 4 + 0.1 * (m == FOUR) for m, kw in quarters((15, 135, 2.4)).items()}
            if entity == "sensor.grid"
            else fridge
            if entity == "sensor.fridge"
            else {}
        )
        return [
            Aggregate(entity_id=entity, period=period, start=m, energy_kwh=kwh)
            for m, kwh in values.items()
            if start <= m < end
        ]

    world.meters.read = read  # type: ignore[method-assign]
    (row,) = timeline(world, TODAY, 7, {key: {4: 1.1, 5: 1.4}})
    assert [(b.start_hour, b.end_hour, b.start_min, b.end_min) for b in row.bars] == [
        (4, 6, 255, 375)
    ]
    # Encore en marche : sa fin n'est pas connue.
    (during, _) = timeline(world, TODAY, 5, {key: {4: 1.1}})[0].bars
    assert (during.start_min, during.end_min) == (255, None)
    # Un relevé manque au réfrigérateur : ce qu'il a pris ne passe pas pour un départ.
    missing.add(FOUR)
    (bar,) = timeline(world, TODAY, 7, {key: {4: 1.1, 5: 1.4}})[0].bars
    assert (bar.start_min, bar.end_min) == (None, None)


def test_the_hour_played_twice_never_ends_before_it_starts(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    """25/10/2026 : 0h45 UTC est 2h45, et 1h15 UTC est 2h15."""
    first = datetime(2026, 10, 25, 0, tzinfo=UTC)
    span = (first + timedelta(minutes=45), first + timedelta(minutes=75))
    monkeypatch.setattr(unmetered_history, "_rest_kw", lambda *_: {})
    monkeypatch.setattr(unmetered, "seen_between", lambda *_: span)
    whole = unmetered.UnmeteredBar(start_hour=2, end_hour=3, energy_kwh=1.0, planned=False)
    (bar,) = unmetered_history._placed(world.house, date(2026, 10, 25), [whole], {2: first})
    assert bar == whole


def test_the_report_keeps_what_was_announced(world: World) -> None:
    key = world.declare(since="2026-12-02")
    assert world.day(TODAY).announced == []
    made = announced.Entry(at=NOW, runs=True, hours={4: 1.0, 5: 1.0}, told=[4, 5])
    day = TODAY - timedelta(days=1)
    announced.save(
        world.state.database,
        day,
        announced.Announced(device=key, name="Climatisation", usual={}, entries=[made]),
    )
    (run,) = world.day(day).announced
    assert (run.id, run.start_hour, run.end_hour) == (key, 4, 6)
