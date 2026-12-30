"""Heures pas encore closes : la part que les capteurs ont déjà mesurée."""

from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.test_house_history import PARIS, Readings
from wattslot import house_history
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor, sensor_iri
from wattslot.instant import Recent
from wattslot.open_hours import OpenHour, Sensors, battery_groups, open_hours

TWO_PM = datetime(2026, 12, 28, 14, tzinfo=PARIS)
SPRING = (43.6, 1.4)

Point = tuple[datetime, float]


def device(key: str, kind: DeviceKind, *roles: Role, capacity: float | None = None) -> HomeDevice:
    sensors = [HomeSensor(entity_id=f"sensor.{key}_{role.value}", role=role) for role in roles]
    return HomeDevice(key=key, kind=kind, name=key, sensors=sensors, capacity_kwh=capacity)


SOLAR = device("solar", DeviceKind.SOLAR, Role.ENERGY_PRODUCED)
GRID = device("grid", DeviceKind.GRID, Role.ENERGY_IMPORTED, Role.ENERGY_EXPORTED)
BATTERY = device(
    "battery",
    DeviceKind.BATTERY,
    Role.ENERGY_CHARGED,
    Role.ENERGY_DISCHARGED,
    Role.STATE_OF_CHARGE,
    capacity=5.0,
)
HOME = HomeModel(devices=[SOLAR, GRID, BATTERY])


def name(own: HomeDevice, role: Role) -> str:
    return next(s.entity_id for s in own.sensors if s.role is role)


def rising(
    kw: float, since: datetime, until: datetime, every: float = 1, base: float = 100.0
) -> list[Point]:
    """Compteur relevé toutes les ``every`` minutes à puissance constante."""
    step = timedelta(minutes=every)
    count = int((until - since) / step)
    return [(since + step * i, base + kw * every / 60 * i) for i in range(count + 1)]


class House:
    """Relevés du brut et de la mémoire, écrits à la main."""

    def __init__(self, home: HomeModel = HOME) -> None:
        self.home, self.recent = home, Recent()
        self.raw: dict[str, list[Point]] = {}
        self.reads = 0

    def add(
        self, own: HomeDevice, role: Role, points: Iterable[Point], keep_every: int = 1
    ) -> "House":
        """``keep_every`` : le brut n'écrit qu'un relevé sur N ; la mémoire les reçoit tous."""
        entity, found = name(own, role), [(t.astimezone(UTC), v) for t, v in points]
        self.raw[sensor_iri(own.key, entity)] = found[::keep_every]
        for moment, value in found:
            self.recent.note(entity, value, moment)
        return self

    def readings_of(
        self, iris: Iterable[str], start: datetime, end: datetime
    ) -> dict[str, list[Point]]:
        self.reads += 1
        return {iri: [p for p in self.raw.get(iri, []) if start <= p[0] < end] for iri in iris}

    def at(self, now: datetime, start: datetime = TWO_PM, position: Any = None) -> list[OpenHour]:
        sensors = Sensors.read(cast(Any, self), self.recent, self.home, start, now, position)
        return open_hours(sensors, self.home, start, now, PARIS, 50.0) if sensors else []


def usual(until: datetime, every: float = 1, keep_every: int = 1) -> House:
    """1,2 kW de soleil : 0,3 vendus, 0,5 en batterie, donc 0,4 pour la maison."""
    since = TWO_PM - timedelta(hours=3)
    house = House()
    for own, role, kw in (
        (SOLAR, Role.ENERGY_PRODUCED, 1.2),
        (GRID, Role.ENERGY_IMPORTED, 0.0),
        (GRID, Role.ENERGY_EXPORTED, 0.3),
        (BATTERY, Role.ENERGY_CHARGED, 0.5),
        (BATTERY, Role.ENERGY_DISCHARGED, 0.0),
    ):
        house.add(own, role, rising(kw, since, until, every), keep_every)
    house.add(BATTERY, Role.STATE_OF_CHARGE, [(since, 30.0), (until, 41.0)])
    return house


@pytest.mark.parametrize("minutes", [2, 5, 15, 30, 48, 59])
def test_the_open_hour_is_measured_until_the_last_reading(minutes: int) -> None:
    now = TWO_PM + timedelta(minutes=minutes)
    (hour,) = usual(now).at(now)
    assert hour.hour == 14
    assert hour.production and hour.consumption and hour.sold and hour.soc
    assert (
        hour.production.until
        == hour.consumption.until
        == pytest.approx(14 + minutes / 60, abs=1e-3)
    )
    assert hour.production.kw == pytest.approx(1.2, abs=0.01)
    assert hour.consumption.kw == pytest.approx(0.4, abs=0.01)
    assert hour.consumption.kwh == pytest.approx(0.4 * minutes / 60, abs=0.005)
    assert (hour.soc.percent, hour.soc.until) == (41.0, hour.production.until)
    # Au milieu de ce qui est mesuré, au moins un quart d'heure.
    assert hour.production.at == pytest.approx(14 + (minutes - max(15, minutes) / 2) / 60, abs=1e-3)


@pytest.mark.parametrize("collected", [5, 15])
def test_memory_extends_what_the_history_kept(collected: int) -> None:
    """Le brut n'a qu'un relevé toutes les 5 ou 15 minutes : la mémoire donne les derniers."""
    now = TWO_PM + timedelta(minutes=44)
    (hour,) = usual(now, keep_every=collected).at(now)
    assert hour.production is not None
    assert hour.production.until == pytest.approx(14 + 44 / 60, abs=1e-3)
    assert hour.production.kw == pytest.approx(1.2, abs=0.01)


@pytest.mark.parametrize("every", [5, 15])
def test_a_slow_counter_is_measured_until_its_last_step(every: int) -> None:
    """Compteur renvoyé par paquets : après son dernier pas, rien n'est inventé."""
    house = usual(TWO_PM + timedelta(minutes=30), every)
    now = TWO_PM + timedelta(minutes=34)
    house.recent.note("sensor.other", 1.0, now)
    (hour,) = house.at(now)
    assert hour.production is not None
    assert hour.production.until == pytest.approx(14.5)
    assert hour.production.kw == pytest.approx(1.2, abs=0.01)


def test_the_end_of_the_line_is_the_last_quarter() -> None:
    now = TWO_PM + timedelta(minutes=45)
    house = House(HomeModel(devices=[SOLAR, GRID]))
    before = rising(1.0, TWO_PM - timedelta(hours=1), now - timedelta(minutes=15))
    after = rising(2.0, now - timedelta(minutes=15), now, base=before[-1][1])
    house.add(SOLAR, Role.ENERGY_PRODUCED, [*before, *after[1:]])
    (hour,) = house.at(now)
    assert hour.production is not None
    assert hour.production.kw == pytest.approx(4 / 3, abs=0.01)
    assert hour.production.last_kw == pytest.approx(2.0, abs=0.01)


def test_a_counter_which_stops_is_a_measure_of_zero() -> None:
    house = usual(TWO_PM - timedelta(minutes=1))
    now = TWO_PM + timedelta(minutes=30)
    house.recent.note("sensor.other", 1.0, now)
    (hour,) = house.at(now)
    assert hour.production is not None
    assert (hour.production.kwh, hour.production.until) == (0.0, 14.5)


def test_an_unavailable_sensor_stops_its_series_and_the_balance() -> None:
    house = usual(TWO_PM + timedelta(minutes=20))
    now = TWO_PM + timedelta(minutes=40)
    house.add(SOLAR, Role.ENERGY_PRODUCED, rising(1.2, TWO_PM - timedelta(hours=3), now))
    house.recent.note(name(GRID, Role.ENERGY_IMPORTED), None, now)
    (hour,) = house.at(now)
    assert hour.production and hour.consumption
    assert hour.production.until == pytest.approx(14 + 40 / 60, abs=1e-3)
    assert hour.consumption.until == pytest.approx(14 + 20 / 60, abs=1e-3)


def test_panels_asleep_do_not_hide_the_house() -> None:
    evening = datetime(2026, 12, 28, 20, tzinfo=PARIS)
    now = evening + timedelta(minutes=30)
    house = House(HomeModel(devices=[SOLAR, GRID]))
    house.add(
        SOLAR,
        Role.ENERGY_PRODUCED,
        rising(0.5, evening - timedelta(hours=6), evening - timedelta(hours=3)),
    )
    house.add(GRID, Role.ENERGY_IMPORTED, rising(0.6, evening - timedelta(hours=6), now))
    house.add(GRID, Role.ENERGY_EXPORTED, [(evening - timedelta(hours=6), 5.0)])
    house.recent.note(name(SOLAR, Role.ENERGY_PRODUCED), None, now)
    (dark,) = house.at(now, evening, SPRING)
    assert dark.production and dark.consumption
    assert dark.production.kw == 0.0
    assert dark.consumption.kw == pytest.approx(0.6, abs=0.01)
    (unknown,) = house.at(now, evening)  # sans position : rien ne dit que c'est la nuit
    assert unknown.production is None and unknown.consumption is None


def test_a_cut_house_is_measured_until_it_was_heard_then_catches_up() -> None:
    heard = TWO_PM + timedelta(minutes=10)
    house = usual(heard)
    (cut,) = house.at(TWO_PM + timedelta(minutes=50))
    assert cut.production is not None
    assert cut.production.until == pytest.approx(14 + 10 / 60, abs=1e-3)
    back = TWO_PM + timedelta(minutes=50)
    for own, role, kw in ((SOLAR, Role.ENERGY_PRODUCED, 1.2), (GRID, Role.ENERGY_EXPORTED, 0.3)):
        house.recent.note(name(own, role), 100 + kw * (3 + 50 / 60), back)
    (caught,) = house.at(back)
    assert caught.production is not None  # l'énergie de la coupure, répartie sur sa durée
    assert caught.production.kw == pytest.approx(1.2, abs=0.02)


def test_two_open_hours_while_the_last_one_is_not_aggregated() -> None:
    now = TWO_PM + timedelta(minutes=65)
    first, second = usual(now).at(now)
    assert first.production and second.production
    assert (first.production.at, first.production.until) == (14.5, 15.0)
    assert second.hour == 15
    assert second.production.until == pytest.approx(15 + 5 / 60, abs=1e-3)


def test_midnight_starts_the_day_at_zero() -> None:
    midnight = datetime(2026, 12, 29, tzinfo=PARIS)
    now = midnight + timedelta(minutes=4)
    house = House(HomeModel(devices=[GRID]))
    house.add(GRID, Role.ENERGY_IMPORTED, rising(0.6, midnight - timedelta(hours=2), now))
    house.add(GRID, Role.ENERGY_EXPORTED, [(midnight - timedelta(hours=2), 5.0)])
    (hour,) = house.at(now, midnight)
    assert hour.consumption is not None
    assert (hour.hour, hour.consumption.at) == (0, 0.0)
    assert hour.consumption.kw == pytest.approx(0.6, abs=0.01)


def test_nothing_is_said_without_the_counters() -> None:
    now = TWO_PM + timedelta(minutes=30)
    assert House().at(now) == []
    house = usual(now)
    del house.recent._points[name(GRID, Role.ENERGY_IMPORTED)]
    house.raw[sensor_iri("grid", name(GRID, Role.ENERGY_IMPORTED))] = []
    (hour,) = house.at(now)
    assert hour.production is not None
    assert hour.consumption is None and hour.bought is None


def test_meters_which_disagree_say_nothing() -> None:
    now = TWO_PM + timedelta(minutes=30)
    house = usual(now)
    house.add(GRID, Role.ENERGY_EXPORTED, rising(3.0, TWO_PM - timedelta(hours=3), now))
    (hour,) = house.at(now)
    assert hour.consumption is None


def test_batteries_of_a_house_share_one_level_and_keep_their_own() -> None:
    def battery(key: str, capacity: float) -> HomeDevice:
        return device(key, DeviceKind.BATTERY, Role.STATE_OF_CHARGE, capacity=capacity)

    one, two = battery("one", 6.0), battery("two", 2.0)
    house = House(HomeModel(devices=[one, two]))
    now = TWO_PM + timedelta(minutes=30)
    house.add(one, Role.STATE_OF_CHARGE, [(TWO_PM, 40.0), (now, 44.0)])
    house.add(two, Role.STATE_OF_CHARGE, [(TWO_PM, 80.0)])
    (hour,) = house.at(now)
    assert hour.soc is not None and hour.soc.percent == 53.0
    assert [(key, phase) for key, phase, _ in battery_groups(house.home, None)] == [
        ("one", None),
        ("two", None),
        (None, 0),
    ]
    assert battery_groups(HOME, None) == []


def test_many_screens_cost_one_reading_a_minute() -> None:
    now = TWO_PM + timedelta(minutes=30)
    source = usual(now)
    state = SimpleNamespace(
        ingestor=SimpleNamespace(recent=source.recent, position=None), raw=source
    )
    home = house_history.House(
        home=HOME,
        saved=Configuration(),
        reader=Readings(),
        zone=PARIS,
        tariff=cast(Any, None),
        context=cast(Any, None),
        limit_kwh=50.0,
    )
    start = TWO_PM.replace(hour=0)
    for seconds in range(0, 50, 10):
        hours, batteries = house_history.measured_since(
            state, home, start, TWO_PM, start + timedelta(days=1), now + timedelta(seconds=seconds)
        )
        assert [h.hour for h in hours] == [14]
        assert batteries == []
    assert source.reads == 1


def _tariff_house(steps: Iterable[int], evening_kwh: float = 0.0) -> tuple[House, datetime]:
    """Compteur d'achat à deux index, par pas de 0,1 kWh : heures creuses au repos depuis 6 h,
    qui reprennent à 22 h ; ``steps`` : leurs pas, en minutes après 22 h."""
    ten = datetime(2026, 12, 29, 22, tzinfo=PARIS)
    grid = HomeDevice(
        key="grid",
        kind=DeviceKind.GRID,
        name="grid",
        sensors=[
            HomeSensor(entity_id="sensor.low", role=Role.ENERGY_IMPORTED),
            HomeSensor(entity_id="sensor.high", role=Role.ENERGY_IMPORTED),
            HomeSensor(entity_id="sensor.sold", role=Role.ENERGY_EXPORTED),
        ],
    )
    house = House(HomeModel(devices=[grid]))
    rest = ten - timedelta(hours=16)
    low = [(rest - timedelta(minutes=20 * i), 50.0 - i / 10) for i in range(8, -1, -1)]
    low += [(ten + timedelta(minutes=m), 50.1 + i / 10) for i, m in enumerate(steps)]
    # La batterie nourrit la maison le soir : l'index de jour n'avance que de loin en loin.
    high = [(ten - timedelta(hours=h), 80.0 - h * evening_kwh) for h in (12, 9, 6, 3)]
    for entity, points in (("sensor.low", low), ("sensor.high", high), ("sensor.sold", high[:1])):
        found = [(t.astimezone(UTC), v) for t, v in points]
        house.raw[sensor_iri("grid", entity)] = found
        for moment, value in found:
            house.recent.note(entity, value, moment)
    return house, ten


@pytest.mark.parametrize("minute", range(7, 60))
@pytest.mark.parametrize("evening_kwh", [0.0, 0.1 / 3])
def test_a_house_waiting_for_the_next_step_does_not_fall_to_zero(
    minute: int, evening_kwh: float
) -> None:
    """29/12/2026, 22 h 43 : le trait mesuré de la maison finissait à 0, entre deux pas de
    l'index qui venait de reprendre."""
    steps = [6, 26, 46]
    house, ten = _tariff_house([m for m in steps if m <= minute], evening_kwh)
    now = ten + timedelta(minutes=minute)
    house.recent.note("sensor.other", 1.0, now)
    for hour in house.at(now, ten):
        for own in (hour.consumption, hour.bought):
            if own is not None and minute >= 26:
                assert own.last_kw > 0.1, (minute, own)


def test_an_hour_which_starts_between_two_steps_says_nothing_yet() -> None:
    house, ten = _tariff_house([6, 26, 46])
    now = ten + timedelta(minutes=62)
    house.recent.note("sensor.other", 1.0, now)
    found = house.at(now, ten)
    assert [h.hour for h in found if h.consumption is not None] == [22]


def test_a_house_silent_for_an_hour_is_a_measure_again() -> None:
    house, ten = _tariff_house([6, 26])
    now = ten + timedelta(minutes=90)
    house.recent.note("sensor.other", 1.0, now)
    last = house.at(now, ten)[-1]
    assert last.consumption is not None
    assert (last.hour, last.consumption.last_kw) == (23, 0.0)
