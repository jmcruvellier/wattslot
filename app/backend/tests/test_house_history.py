"""Bilan de la maison par heure (house_history) : origine de l'énergie, coûts, cycles inhabituels
et carnet des équipements."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot import house_history
from wattslot.aggregation import HOUR, QUARTER, Aggregate
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.house_history import Flow, House, Note, attribute, balance
from wattslot.main import create_app
from wattslot.planning.appliances import Cycle
from wattslot.tariff import NO_CONTEXT, PriceBand, Tariff, TariffKind

PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 6, 10)
OFF_PEAK = Tariff(
    kind=TariffKind.TIME_OF_USE,
    base_eur_kwh=0.30,
    bands=[PriceBand(start_hour=0, end_hour=6, eur_kwh=0.20)],
    export_eur_kwh=0.10,
)
COLOR = Tariff(kind=TariffKind.DAY_COLOR, base_eur_kwh=0.30, color_entity="sensor.color")


def at(hour: int) -> datetime:
    return datetime(DAY.year, DAY.month, DAY.day, hour, tzinfo=PARIS)


def device(key: str, kind: DeviceKind, role: Role) -> HomeDevice:
    sensor = HomeSensor(entity_id=f"sensor.{key}", role=role)
    return HomeDevice(key=key, kind=kind, name=key, sensors=[sensor])


SOLAR = device("solar", DeviceKind.SOLAR, Role.ENERGY_PRODUCED)
GRID = device("grid", DeviceKind.GRID, Role.ENERGY_IMPORTED)
BATTERY = device("battery", DeviceKind.BATTERY, Role.ENERGY_CHARGED)
WASHER = device("washer", DeviceKind.WASHING_MACHINE, Role.ENERGY_CONSUMED)


def house(*devices: HomeDevice, tariff: Tariff = OFF_PEAK) -> House:
    return House(
        home=HomeModel(devices=list(devices)),
        saved=Configuration(),
        reader=cast(Any, None),
        zone=PARIS,
        tariff=tariff,
        context=NO_CONTEXT,
        limit_kwh=50.0,
    )


def test_each_kwh_keeps_its_origin_through_the_battery() -> None:
    flows = [
        # La nuit, la batterie se charge de 1 kWh sur le réseau.
        Flow(at(2), imported=1.5, exported=0.0, charged=1.0, discharged=0.0),
        # Le jour, de 3 kWh de soleil.
        Flow(at(12), production=5.0, imported=0.0, exported=1.0, charged=3.0, discharged=0.0),
        # Le soir, elle rend 2 kWh : un quart vient du réseau.
        Flow(at(20), imported=0.5, exported=0.0, charged=0.0, discharged=2.0),
    ]
    attribute(flows, 10.0, solar=True, battery=True)

    assert [f.consumption for f in flows] == pytest.approx([0.5, 1.0, 2.5])
    assert flows[0].grid == pytest.approx(0.5)
    assert flows[1].solar == pytest.approx(1.0)
    assert (flows[2].battery, flows[2].grid) == pytest.approx((2.0, 0.5))
    assert flows[2].battery_grid == pytest.approx(0.5)
    # La charge achetée est à part : ni dans la consommation, ni confondue avec le soleil.
    assert [f.grid_charge for f in flows] == pytest.approx([1.0, 0.0, 0.0])


def test_an_hour_without_its_meters_stays_unknown() -> None:
    flows = [
        Flow(at(1), production=1.0),
        Flow(at(2), imported=1.0),  # la batterie n'a rien dit
        Flow(at(3), imported=1.0, charged=0.0, discharged=0.0),
    ]
    attribute(flows, 5.0, solar=True, battery=True)

    assert [f.consumption for f in flows] == [None, None, 1.0]
    found = balance(flows, house(SOLAR, GRID, BATTERY))
    assert (found.hours, found.hours_missing) == (1, 2)


def test_a_period_without_any_measure_has_no_value() -> None:
    found = balance([Flow(at(1)), Flow(at(2))], house(GRID))

    assert found.hours_missing == 2
    assert found.consumption_kwh is None
    assert found.cost_eur is None


def test_balance_splits_prices_and_compares_without_solar() -> None:
    flows = [
        Flow(at(3), imported=1.0, exported=0.0),
        Flow(at(12), production=3.0, imported=0.0, exported=1.0),
        Flow(at(20), imported=2.0, exported=0.0),
    ]
    attribute(flows, 0.0, solar=True, battery=False)
    found = balance(flows, house(SOLAR, GRID))

    assert (found.grid_off_peak_kwh, found.grid_peak_kwh) == (1.0, 2.0)
    assert found.consumption_kwh == 5.0
    assert found.cost_eur == pytest.approx(1 * 0.20 + 2 * 0.30 - 1 * 0.10)
    assert found.reference_cost_eur == pytest.approx(1 * 0.20 + 4 * 0.30)
    # Deux notions distinctes : couvert par le soleil, et soleil gardé sur place.
    assert found.autonomy_percent == 40.0
    assert found.self_consumption_percent == pytest.approx(66.7)


def test_a_house_without_solar_nor_battery_has_no_solar_figure() -> None:
    flows = [Flow(at(12), imported=1.0)]
    attribute(flows, 0.0, solar=False, battery=False)
    found = balance(flows, house(GRID))

    assert found.consumption_kwh == 1.0
    assert found.production_kwh is None
    assert found.autonomy_percent is None
    assert found.self_consumption_percent is None
    assert found.charge_kwh is None
    assert found.reference_cost_eur is None


def test_an_unknown_day_price_is_never_replaced() -> None:
    flows = [Flow(at(12), imported=2.0)]
    attribute(flows, 0.0, solar=False, battery=False)
    unknown = house(GRID, tariff=COLOR)
    found = balance(flows, unknown)

    assert found.grid_unpriced_kwh == 2.0
    assert found.cost_eur is None
    cost, _ = house_history.device_cost(
        {at(12).astimezone(UTC): 1.0}, {at(12).astimezone(UTC): flows[0]}, unknown
    )
    assert cost is None

    # Prix noté le jour même : le bilan se chiffre.
    prices = dict.fromkeys(range(24), 0.5)
    unknown = house(GRID, tariff=COLOR)
    unknown.recorded = {DAY: (prices, dict.fromkeys(range(24), 0.0))}
    assert balance(flows, unknown).cost_eur == 1.0


def test_what_no_device_explains_is_told_apart() -> None:
    flows = [
        Flow(at(3), imported=2.0, exported=0.0),  # rien ne tourne : tout est non mesuré
        Flow(at(12), production=3.0, imported=0.0, exported=1.0),  # 2 kWh, dont 1,5 suivi
        Flow(at(20), imported=1.0, exported=0.0),  # compteurs décalés : 1,1 suivi
        Flow(at(21)),  # maison inconnue : l'équipement n'est pas retiré du reste
    ]
    attribute(flows, 0.0, solar=True, battery=False)
    washer = {at(h).astimezone(UTC): kwh for h, kwh in ((12, 1.5), (20, 1.1), (21, 0.7))}
    home = house(SOLAR, GRID, WASHER)

    found = house_history.unmeasured(flows, [washer], home)

    assert found is not None
    assert found.energy_kwh == pytest.approx(2.0 + 0.5 - 0.1)
    assert found.cost_eur == pytest.approx(2.0 * 0.20 - 0.1 * 0.30)
    assert found.solar_percent == pytest.approx(100 * 0.5 / 2.4, abs=0.1)
    # Sans équipement mesuré, ou quand tout est suivi, il n'y a rien à dire.
    assert house_history.unmeasured(flows, [{}], home) is None
    everything = {at(h).astimezone(UTC): 2.0 for h in (3, 12, 20)}
    assert house_history.unmeasured(flows, [everything], home) is None


def test_unmeasured_energy_ignores_planned_hours_and_unknown_prices() -> None:
    flows = [
        Flow(at(3), imported=2.0, exported=0.0),
        Flow(at(20), measured=False, imported=5.0, exported=0.0),
    ]
    attribute(flows, 0.0, solar=False, battery=False)
    tracked = [{at(3).astimezone(UTC): 0.5}]

    found = house_history.unmeasured(flows, tracked, house(GRID, WASHER, tariff=COLOR))

    assert found is not None
    assert (found.energy_kwh, found.cost_eur, found.solar_percent) == (1.5, None, None)


def test_a_device_measured_longer_than_the_house_reconciles() -> None:
    flows = [
        Flow(at(1)),  # maison pas encore mesurée
        Flow(at(3), imported=2.0, exported=0.0),
        Flow(at(20), measured=False, imported=5.0, exported=0.0),  # heure prévue
    ]
    attribute(flows, 0.0, solar=False, battery=False)
    home = house(GRID, WASHER)
    hours = {at(h).astimezone(UTC): 1.5 for h in (1, 3)}

    (washer,) = house_history.device_energies(home, flows, {"washer": hours}, {})
    rest = house_history.unmeasured(flows, [hours], home)

    # Le total et le coût d'avant ne changent pas ; la part comparable à la maison est dite.
    assert washer.covered_kwh is not None
    assert (washer.energy_kwh, washer.cost_eur) == (3.0, None)
    assert (washer.covered_kwh, washer.priced_kwh) == (1.5, 1.5)
    assert washer.priced_cost_eur == pytest.approx(1.5 * 0.20)
    assert rest is not None
    assert rest.energy_kwh is not None
    assert washer.covered_kwh + rest.energy_kwh == pytest.approx(flows[1].consumption)


class Readings:
    """Agrégats écrits à la main, par entité et par période."""

    def __init__(self, *found: Aggregate) -> None:
        self.found = found

    def read(self, entity: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        return [
            a
            for a in self.found
            if (a.entity_id, a.period) == (entity, period) and start <= a.start < end
        ]

    def hour_energy(self, entity: str, start: datetime, end: datetime) -> dict[datetime, float]:
        found = self.read(entity, HOUR, start, end)
        return {a.start.astimezone(UTC): a.energy_kwh for a in found if a.energy_kwh is not None}


def _measured(home: House, *found: Aggregate) -> House:
    home.reader = Readings(*found)
    return home


def test_each_solar_installation_has_its_own_power_and_hours() -> None:
    garage = device("garage", DeviceKind.SOLAR, Role.ENERGY_PRODUCED)
    shed = HomeDevice(
        key="shed",
        kind=DeviceKind.SOLAR,
        name="shed",
        sensors=[
            HomeSensor(entity_id="sensor.shed", role=Role.ENERGY_PRODUCED),
            HomeSensor(entity_id="sensor.shed_power", role=Role.POWER_PRODUCED),
        ],
    )
    quarter = at(14).astimezone(UTC)
    before = quarter - timedelta(minutes=15)
    home = _measured(
        house(SOLAR, garage, shed),
        Aggregate(entity_id="sensor.solar", period=QUARTER, start=before, energy_kwh=0.1),
        Aggregate(entity_id="sensor.garage", period=QUARTER, start=before, energy_kwh=0.02),
        Aggregate(entity_id="sensor.shed_power", period=QUARTER, start=before, mean=55.0),
        Aggregate(entity_id="sensor.solar", period=HOUR, start=at(12), energy_kwh=0.5),
        Aggregate(entity_id="sensor.garage", period=HOUR, start=at(13), energy_kwh=0.0),
    )

    def power(one: HomeDevice, now: datetime = quarter) -> float | None:
        return house_history.current_power(home, one, quarter, now)

    assert (power(SOLAR), power(garage), power(shed)) == (400.0, 80.0, 55.0)
    # Un relevé trop vieux ne dit plus rien du moment.
    assert power(SOLAR, quarter + timedelta(hours=1)) is None
    assert power(GRID) is None

    today = house_history.device_today
    assert [(h.hour, h.energy_kwh) for h in today(home, SOLAR, DAY)] == [(12, 0.5)]
    # Zéro mesuré n'est pas une heure sans mesure.
    assert [(h.hour, h.energy_kwh) for h in today(home, garage, DAY)] == [(13, 0.0)]
    assert today(home, shed, DAY) == []


def test_batteries_have_a_common_level_only_with_their_capacities() -> None:
    def battery(key: str, capacity: float | None) -> HomeDevice:
        sensor = HomeSensor(entity_id=f"sensor.{key}", role=Role.STATE_OF_CHARGE)
        return HomeDevice(
            key=key, kind=DeviceKind.BATTERY, name=key, sensors=[sensor], capacity_kwh=capacity
        )

    levels = [
        Aggregate(entity_id="sensor.big", period=HOUR, start=at(12), last=80.0),
        Aggregate(entity_id="sensor.small", period=HOUR, start=at(12), last=20.0),
    ]
    known = _measured(house(battery("big", 9.0), battery("small", 3.0)), *levels)
    assert list(known.levels(at(0), at(23)).values()) == [pytest.approx(65.0)]

    unknown = _measured(house(battery("big", 9.0), battery("small", None)), *levels)
    assert unknown.levels(at(0), at(23)) == {}
    # Chacune garde le sien.
    own = house_history.device_today(unknown, unknown.home.devices[1], DAY)
    assert [(h.hour, h.soc_percent) for h in own] == [(12, 20.0)]


def test_days_of_a_device_tell_their_hours_and_priced_share() -> None:
    home = _measured(
        house(GRID, WASHER),
        *(
            Aggregate(entity_id="sensor.washer", period=HOUR, start=at(h), energy_kwh=1.5)
            for h in (1, 3)
        ),
    )
    flows = [Flow(at(3), imported=2.0, exported=0.0)]  # maison mesurée à 3h seulement
    attribute(flows, 0.0, solar=False, battery=False)
    days, _ = house_history._day_sums(home, WASHER, flows, at(0), at(23))

    assert days[DAY].hours == 2
    assert (days[DAY].energy_kwh, days[DAY].cost_eur) == (3.0, None)
    assert days[DAY].priced_kwh == 1.5
    assert days[DAY].priced_cost_eur == pytest.approx(1.5 * 0.20)


def cycle(days_ago: int, minutes: float, kwh: float) -> Cycle:
    start = datetime(2026, 6, 10, 10, tzinfo=UTC) - timedelta(days=days_ago)
    return Cycle(start=start, end=start + timedelta(minutes=minutes), energy_kwh=kwh)


@pytest.mark.parametrize(
    ("minutes", "kwh", "expected"),
    [
        (120, 2.0, None),
        (150, 2.5, None),  # un peu plus long : l'usage varie
        (300, 5.0, "duration"),
        (120, 3.4, "power_high"),
        (120, 1.2, "power_low"),
    ],
)
def test_unusual_cycle(minutes: float, kwh: float, expected: str | None) -> None:
    before = [cycle(n, 120, 2.0) for n in range(10, 2, -1)]

    assert house_history.unusual(cycle(1, minutes, kwh), before) == expected


def test_too_few_cycles_compare_nothing() -> None:
    before = [cycle(n, 120, 2.0) for n in range(4, 1, -1)]

    assert house_history.unusual(cycle(1, 400, 9.0), before) is None
    assert house_history.usual_of(before) is None


def test_alert_waits_for_a_judgement_and_recalls_the_last_reason() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    long = cycle(1, 300, 5.0)
    cycles = [*(cycle(n, 120, 2.0) for n in range(12, 2, -1)), long]
    past = Note(id=1, created_at=now, day=DAY, kind="normal", code="duration", text="des invités")

    found = house_history.alert_of(cycles, [past], PARIS, now)
    assert found is not None
    assert found.cycle.unusual == "duration"
    assert found.usual.minutes == 120
    assert found.seen is not None
    assert found.seen.text == "des invités"

    judged = past.model_copy(update={"id": 2, "cycle_start": long.start})
    assert house_history.alert_of(cycles, [judged], PARIS, now) is None
    # Ancien : il n'est plus signalé.
    assert house_history.alert_of(cycles, [], PARIS, now + timedelta(days=10)) is None


def test_notes_of_a_device(tmp_path: Path) -> None:
    url = "/api/history/devices/washer/notes"
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.put("/api/home", json={"devices": [WASHER.model_dump()]}).status_code == 200
        assert api.post(url.replace("washer", "autre"), json={"text": "x"}).status_code == 404
        assert api.post(url, json={"kind": "maintenance", "text": " "}).status_code == 422

        judged = {"kind": "unknown", "code": "duration", "cycle_start": "2026-06-09T10:00:00Z"}
        first = api.post(url, json=judged)
        assert first.status_code == 201
        assert first.json()["day"] == "2026-06-09"
        # Un nouveau jugement du même cycle remplace le précédent.
        second = api.post(url, json=judged | {"kind": "normal", "text": "des invités"}).json()
        database = cast(Any, api.app).state.database
        assert [n.kind for n in house_history.notes_of(database, "washer")] == ["normal"]

        assert api.delete(f"{url}/{second['id']}").status_code == 204
        assert api.delete(f"{url}/{second['id']}").status_code == 404


class Meters:
    """Lecteur d'agrégats sans mesure, qui sert seulement au journal."""

    def read(self, *_: Any) -> list[Any]:
        return []

    def hour_energy(self, *_: Any) -> dict[datetime, float]:
        return {}


def test_cycles_are_unknown_before_the_journal_started(tmp_path: Path) -> None:
    key = WASHER.key
    home = house(WASHER)
    home.reader = cast(Any, Meters())
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        today = datetime.now(UTC).date()
        counts = house_history._counts(state, home, today - timedelta(days=5), today)
        # Le journal s'inscrit tout seul (30 jours), sans attendre un calcul du plan.
        assert counts == {key: 0}
        # Une période commencée avant lui : inconnu, pas zéro.
        assert house_history._counts(state, home, today - timedelta(days=200), today) == {}


def test_history_needs_home_assistant(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        for path in (
            "day/2026-06-10",
            "period/month?start=2026-06-01",
            "devices",
            "devices/washer",
        ):
            assert api.get(f"/api/history/{path}").status_code in (404, 503)
