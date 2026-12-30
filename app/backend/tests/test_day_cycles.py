"""Coût et part solaire de chaque cycle d'un jour (``house_history.day_cycles``)."""

from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace as Fake
from typing import Any

import pytest

from tests.test_house_history import DAY, GRID, OFF_PEAK, PARIS, SOLAR, WASHER, _measured, house
from wattslot import house_history
from wattslot.aggregation import HOUR, Aggregate
from wattslot.cycle_history import CycleLog
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeSensor
from wattslot.planning.appliances import Cycle
from wattslot.views.timeline import planned_devices

DRYER = HomeDevice(
    key="dryer",
    kind=DeviceKind.DRYER,
    name="dryer",
    sensors=[HomeSensor(entity_id="sensor.dryer", role=Role.ENERGY_CONSUMED)],
)
NEXT = DAY + timedelta(days=1)


def at(hour: int, minute: int = 0, day: date = DAY) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=PARIS)


def hours(entity: str, values: dict[datetime, float]) -> list[Aggregate]:
    return [
        Aggregate(entity_id=entity, period=HOUR, start=moment, energy_kwh=kwh)
        for moment, kwh in values.items()
    ]


# 11 h : tout au soleil ; 12 h : moitié achetée ; 23 h : tout acheté, plein tarif ; 0 h : creux.
GRID_KWH = {at(11): 0.0, at(12): 1.0, at(23): 2.0, at(0, day=NEXT): 2.0}
SUN_KWH = {at(11): 2.0, at(12): 1.0, at(23): 0.0, at(0, day=NEXT): 0.0}


def report(
    monkeypatch: pytest.MonkeyPatch,
    cycles: dict[str, list[Cycle]],
    *extra: Aggregate,
    until: datetime | None = None,
) -> list[house_history.DayCycle]:
    home = _measured(
        house(SOLAR, GRID, WASHER, DRYER, tariff=OFF_PEAK),
        *hours("sensor.grid", GRID_KWH),
        *hours("sensor.solar", SUN_KWH),
        *extra,
    )
    logs = {key: CycleLog(cycles=tuple(c), measured=tuple(c)) for key, c in cycles.items()}
    monkeypatch.setattr(house_history, "cycle_logs", lambda *_: logs)
    monkeypatch.setattr(house_history, "notes_of", lambda *_: [])
    now = at(12, day=NEXT)
    status = Fake(complete_until={HOUR: until or now})
    state: Any = Fake(aggregator=Fake(status=lambda: status), database=None)
    flows = home.flows(*house_history.day_bounds(DAY, DAY, PARIS))
    return house_history.day_cycles(state, home, DAY, flows, now)


def test_two_cycles_of_a_device_have_their_own_cost(monkeypatch: pytest.MonkeyPatch) -> None:
    first = Cycle(at(11), at(11, 30), 0.4, shape=(0.5, 0.5))
    second = Cycle(at(12), at(12, 30), 0.6, shape=(0.5, 0.5))
    found = report(monkeypatch, {"washer": [first, second]})

    assert [(c.cost_eur, c.solar_percent) for c in found] == [(0.0, 100.0), (0.09, 50.0)]
    # Leur somme est celle de l'appareil, calculée comme avant sur les mêmes heures.
    home = _measured(
        house(SOLAR, GRID), *hours("sensor.grid", GRID_KWH), *hours("sensor.solar", SUN_KWH)
    )
    shares = house_history.shares_of(home.flows(*house_history.day_bounds(DAY, DAY, PARIS)), home)
    whole = {at(11).astimezone(UTC): 0.4, at(12).astimezone(UTC): 0.6}
    assert house_history.device_cost(whole, shares) == (0.09, 70.0)
    assert sum(c.energy_kwh * (c.solar_percent or 0) for c in found) == pytest.approx(70.0)


def test_a_cycle_follows_its_real_limits_inside_the_hours(monkeypatch: pytest.MonkeyPatch) -> None:
    """De 11 h 50 à 12 h 20 : un tiers du temps avant midi, mais presque toute l'énergie."""
    cycle = Cycle(at(11, 50), at(12, 20), 0.9, shape=(1.0, 0.0))
    hours_of = house_history.cycle_hours(cycle, PARIS, {})
    assert hours_of == pytest.approx({at(11).astimezone(UTC): 0.6, at(12).astimezone(UTC): 0.3})
    (found,) = report(monkeypatch, {"washer": [cycle]})
    assert (found.cost_eur, found.solar_percent) == (0.045, 83.3333)


def test_devices_running_together_share_the_same_hours(monkeypatch: pytest.MonkeyPatch) -> None:
    one = Cycle(at(12), at(12, 30), 0.5, shape=(0.5, 0.5))
    other = Cycle(at(12, 15), at(13), 1.5, shape=(0.4, 0.3, 0.3))
    found = report(monkeypatch, {"washer": [one], "dryer": [other]})
    assert [c.device for c in found] == ["washer", "dryer"]
    # Toute la consommation de l'heure : 1 kWh acheté à 0,30 €, compté une seule fois.
    assert sum(c.cost_eur or 0 for c in found) == pytest.approx(0.30)


def test_a_cycle_past_midnight_is_counted_whole_on_its_first_day(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cycle = Cycle(at(23, 30), at(0, 30, day=NEXT), 1.0, shape=(0.25,) * 4, night=True)
    (found,) = report(monkeypatch, {"washer": [cycle]})
    assert (found.minutes, found.energy_kwh) == (60, 1.0)
    assert (found.cost_eur, found.solar_percent) == (0.25, 0.0)  # moitié à 0,30, moitié à 0,20


def past_bars(
    monkeypatch: pytest.MonkeyPatch, cycle: Cycle, day: date, *extra: Aggregate
) -> list[tuple[Any, ...]]:
    home = _measured(house(SOLAR, GRID, WASHER, tariff=OFF_PEAK), *extra)
    monkeypatch.setattr(house_history, "cycle_logs", lambda *_: {"washer": CycleLog((cycle,))})
    return [
        (b.start_hour, b.end_hour, b.energy_kwh, b.since_hour, b.whole_kwh)
        for row in house_history.past_rows(None, home, day)
        for b in row.actual
    ]


def test_an_older_day_shows_the_end_of_a_cycle_begun_the_day_before(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Chauffe-eau parti à 23 h 30 : le lendemain, la frise ne montrait rien (30/12/2026)."""
    cycle = Cycle(at(23, 30), at(0, 30, day=NEXT), 1.0, shape=(0.3, 0.3, 0.3, 0.1), night=True)
    assert past_bars(monkeypatch, cycle, NEXT) == [(0.0, 0.5, 0.4, 23.5, 1.0)]
    # Le jour du départ garde le cycle entier ; le surlendemain n'en dit rien.
    assert past_bars(monkeypatch, cycle, DAY) == [(23.5, 24.5, 1.0, None, None)]
    assert past_bars(monkeypatch, cycle, NEXT + timedelta(days=1)) == []


def test_a_cycle_ended_at_midnight_leaves_the_next_day_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cycle = Cycle(at(23), at(0, day=NEXT), 1.0, shape=(0.25,) * 4)
    assert past_bars(monkeypatch, cycle, NEXT) == []


def test_the_end_of_a_night_cycle_known_by_its_hours_follows_the_meter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cycle = Cycle(at(23), at(1, day=NEXT), 1.0, hourly=True)
    meter = hours("sensor.washer", {at(23): 0.25, at(0, day=NEXT): 0.75})
    assert past_bars(monkeypatch, cycle, NEXT, *meter) == [(0.0, 1.0, 0.75, 23.0, 1.0)]


def test_an_hour_not_measured_yet_leaves_no_partial_value(monkeypatch: pytest.MonkeyPatch) -> None:
    done = Cycle(at(11), at(11, 30), 0.4, shape=(0.5, 0.5))
    fresh = Cycle(at(11, 45), at(12, 15), 0.6, shape=(0.5, 0.5))
    unknown = Cycle(at(15), at(15, 30), 0.6, shape=(0.5, 0.5))  # maison sans mesure
    found = report(monkeypatch, {"washer": [done, fresh], "dryer": [unknown]}, until=at(12))
    assert [(c.cost_eur, c.solar_percent) for c in found] == [
        (0.0, 100.0),
        (None, None),
        (None, None),
    ]
    assert [c.energy_kwh for c in found] == [0.4, 0.6, 0.6]


def test_a_cycle_rebuilt_on_the_hours_follows_the_meter(monkeypatch: pytest.MonkeyPatch) -> None:
    cycle = Cycle(at(11), at(13), 1.0, hourly=True)
    meter = hours("sensor.washer", {at(11): 0.25, at(12): 0.75})
    (found,) = report(monkeypatch, {"washer": [cycle]}, *meter)
    assert found.hourly and found.solar_percent == 62.5
    # Compteur muet : rien n'est réparti au hasard.
    (silent,) = report(monkeypatch, {"washer": [cycle]})
    assert (silent.cost_eur, silent.solar_percent) == (None, None)


def test_an_unusual_cycle_says_what_is_usual(monkeypatch: pytest.MonkeyPatch) -> None:
    before = [
        Cycle(at(9) - timedelta(days=n), at(10) - timedelta(days=n), 1.0, shape=(0.25,) * 4)
        for n in range(1, 8)
    ]
    weak = Cycle(at(11), at(12), 0.5, shape=(0.25,) * 4)
    (found,) = report(monkeypatch, {"washer": [*before, weak]})
    assert (found.unusual, found.mean_w, found.usual_w) == ("power_low", 500, 1000)


def test_a_launched_cycle_without_its_announced_slot_says_so() -> None:
    launched = {
        "equipement": "washer",
        "heure_debut": 14,
        "heure_fin": 16,
        "debut_min": 850,
        "fin_min": 940,
        "energie_kwh": 0.9,
        "explication": {"raisons": [{"code": "launched"}]},
    }
    context: Any = Fake()
    (unknown,) = planned_devices([launched], context)
    (kept,) = planned_devices(
        [{**launched, "annonce": {"debut_min": 780, "fin_min": 870}}], context
    )
    (waiting,) = planned_devices([{**launched, "explication": {}}], context)
    assert unknown["annonce"] is False
    assert (kept.get("annonce", True), kept["debut_min"]) == (True, 780)
    assert waiting.get("annonce", True) is True
