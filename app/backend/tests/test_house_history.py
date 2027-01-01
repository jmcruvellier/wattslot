"""Bilan de la maison par heure (house_history) : origine de l'énergie, coûts, cycles inhabituels
et carnet des équipements."""

from dataclasses import replace
from datetime import UTC, date, datetime, time, timedelta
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
from wattslot.house_history import CycleRecord, Flow, House, Note, attribute, balance
from wattslot.main import create_app
from wattslot.planning import forecast_archive
from wattslot.planning.appliances import Cycle
from wattslot.planning.forecast_gaps import Decisions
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
    assert (found.solar_export_kwh, found.solar_charge_kwh) == (1.0, None)  # pas de batterie


def test_the_production_is_shared_without_remainder() -> None:
    """« Soleil en direct » n'est pas toute la production : le reste est dit aussi."""
    home = _two_months()
    flows = home.flows(*house_history.day_bounds(date(2026, 5, 1), date(2026, 5, 31), PARIS))
    found = balance(flows, home)
    assert found.production_kwh == 90.0  # trente jours à 3 kWh
    shares = (found.solar_kwh, found.solar_charge_kwh, found.solar_export_kwh)
    assert shares == (75.0, 15.0, 0.0)

    # Rendu au réseau par la batterie le soir : pas de la production envoyée.
    flows = [
        Flow(at(12), production=3.0, imported=0.0, exported=1.0, charged=1.5, discharged=0.0),
        Flow(at(20), production=0.0, imported=0.0, exported=0.4, charged=0.0, discharged=1.0),
    ]
    attribute(flows, 10.0, solar=True, battery=True)
    found = balance(flows, home)
    assert found.export_kwh == 1.4
    assert (found.solar_kwh, found.solar_charge_kwh, found.solar_export_kwh) == (0.5, 1.5, 1.0)


def test_a_device_tells_what_its_solar_share_owes_to_the_battery() -> None:
    flows = [
        Flow(at(2), imported=1.5, exported=0.0, charged=1.0, discharged=0.0),
        Flow(at(12), production=5.0, imported=0.0, exported=1.0, charged=3.0, discharged=0.0),
        # 2 kWh rendus, dont un quart pris au réseau la nuit ; 0,5 kWh acheté.
        Flow(at(20), imported=0.5, exported=0.0, charged=0.0, discharged=2.0),
    ]
    attribute(flows, 10.0, solar=True, battery=True)
    used = {at(12).astimezone(UTC): 1.0, at(20).astimezone(UTC): 1.0}

    home = house(SOLAR, GRID, BATTERY, WASHER)
    shares = house_history.shares_of(flows, home)
    # 12 h : tout en direct ; 20 h : 1,5 kWh de soleil gardé sur 2,5 consommés.
    assert house_history.device_cost(used, shares)[1] == pytest.approx(80.0)
    assert house_history.battery_percent(used, shares) == pytest.approx(30.0)
    # Une heure inconnue : aucune part, comme la part solaire.
    assert house_history.battery_percent({**used, at(21).astimezone(UTC): 1.0}, shares) is None
    assert house_history.battery_percent({}, shares) is None

    # Sans batterie, la part solaire suffit.
    alone = house_history.shares_of(flows, house(SOLAR, GRID, WASHER))
    assert house_history.battery_percent(used, alone) is None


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
        {at(12).astimezone(UTC): 1.0}, house_history.shares_of(flows, unknown)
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


def shaped(days_ago: int, *watts: int) -> Cycle:
    """Cycle d'un quart d'heure par puissance."""
    kwh = sum(watts) / 4000
    start = datetime(2026, 6, 10, 10, tzinfo=UTC) - timedelta(days=days_ago)
    return Cycle(
        start=start,
        end=start + timedelta(minutes=15 * len(watts)),
        energy_kwh=kwh,
        shape=tuple(w / 4000 / kwh for w in watts),
    )


@pytest.mark.parametrize(
    ("watts", "expected"),
    [
        ((2000, 200, 200, 200), None),
        # Programme plus court : la moyenne monte, la pointe reste celle d'avant.
        ((2000, 200), None),
        # Resté longtemps en veille après sa chauffe : la moyenne baisse, pas la pointe.
        ((2000, 200, 200, 200, *[20] * 9), "duration"),
        # Une pointe seule ne suffit pas non plus.
        ((2700, 100, 0, 0), None),
        ((3500, 900, 900, 900), "power_high"),
        ((800, 100, 100, 100), "power_low"),
    ],
)
def test_unusual_power_needs_the_mean_and_the_peak(
    watts: tuple[int, ...], expected: str | None
) -> None:
    before = [shaped(n, 2000, 200, 200, 200) for n in range(10, 2, -1)]

    assert house_history.unusual(shaped(1, *watts), before) == expected


def test_a_long_cycle_alone_is_no_alert() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    long = cycle(1, 300, 5.0)
    cycles = [*(cycle(n, 120, 2.0) for n in range(12, 2, -1)), long]

    assert house_history.alert_of(cycles, [], PARIS, now) is None
    # Sauf pour l'option de la notification, tant qu'il n'est pas déjà jugé normal.
    since = now - timedelta(days=7)
    found = list(house_history.alerts_in(cycles, [], PARIS, since, long=True))
    assert [(a.cycle.unusual, a.known) for a in found] == [("duration", False)]
    # Il reste marqué parmi les cycles de la fiche.
    assert house_history.cycle_records(cycles, [], PARIS)[0].unusual == "duration"


def test_alert_waits_for_a_judgement_and_recalls_the_last_reason() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    strong = cycle(1, 120, 3.4)
    cycles = [*(cycle(n, 120, 2.0) for n in range(12, 2, -1)), strong]
    past = Note(id=1, created_at=now, day=DAY, kind="normal", code="power_high", text="eau froide")

    found = house_history.alert_of(cycles, [past], PARIS, now)
    assert found is not None
    assert found.cycle.unusual == "power_high"
    assert found.usual.minutes == 120
    assert found.seen is not None
    assert found.seen.text == "eau froide"
    assert not found.known  # la note n'a pas de cycle : rien à quoi comparer l'écart

    judged = past.model_copy(update={"id": 2, "cycle_start": strong.start})
    assert house_history.alert_of(cycles, [judged], PARIS, now) is None
    # Ancien : il n'est plus signalé.
    assert house_history.alert_of(cycles, [], PARIS, now + timedelta(days=10)) is None


@pytest.mark.parametrize(
    ("kwh", "later", "known"),
    [
        (3.4, None, True),  # le même écart
        (4.2, None, False),  # nettement plus fort
        (3.4, "fault", False),  # un cas semblable a été jugé en défaut depuis
        (3.4, "unknown", True),
    ],
)
def test_a_gap_already_judged_normal_is_known(kwh: float, later: str | None, known: bool) -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    first, second, last = cycle(20, 120, 3.4), cycle(15, 120, 3.5), cycle(1, 120, kwh)
    usual = [cycle(n, 120, 2.0) for n in range(60, 1, -1) if n not in (20, 15)]
    note = Note(id=1, created_at=now, day=DAY, kind="normal", code="power_high")
    notes = [note.model_copy(update={"cycle_start": first.start})]
    if later is not None:
        update = {"id": 2, "kind": later, "cycle_start": second.start}
        notes.insert(0, note.model_copy(update=update))

    found = house_history.alert_of([*usual, first, second, last], notes, PARIS, now)

    assert found is not None
    assert (found.cycle.start, found.known) == (last.start.astimezone(PARIS), known)


def test_an_alert_to_check_comes_before_a_known_one() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    judged, strong, known = cycle(20, 120, 3.4), cycle(3, 120, 6.0), cycle(1, 120, 3.4)
    usual = [cycle(n, 120, 2.0) for n in range(60, 1, -1) if n not in (20, 3)]
    note = Note(
        id=1,
        created_at=now,
        day=DAY,
        kind="normal",
        code="power_high",
        cycle_start=judged.start,
    )
    cycles = [*usual, judged, strong, known]
    since = now - timedelta(days=7)

    alerts = list(house_history.alerts_in(cycles, [note], PARIS, since))
    assert [a.known for a in alerts] == [True, False]
    found = house_history.alert_of(cycles, [note], PARIS, now)
    assert found is not None and found.cycle.start == strong.start


def test_notes_follow_their_cycle() -> None:
    """Charge séparée ou réunie autrement depuis la note : elle reste à son cycle, sans jamais
    passer à un autre."""
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    one, two = cycle(2, 120, 2.0), cycle(1, 120, 2.0)
    note = Note(id=1, created_at=now, day=DAY, kind="fault", cycle_start=one.start)

    def verdicts(*notes: Note) -> list[str | None]:
        return [r.verdict for r in house_history.cycle_records([one, two], notes, PARIS)]

    assert verdicts(note) == [None, "fault"]
    # Notée sur la seconde charge, réunie depuis à la première ; ou sur un départ un peu déplacé.
    for minutes in (70, -20):
        moved = note.model_copy(update={"cycle_start": one.start + timedelta(minutes=minutes)})
        assert verdicts(moved) == [None, "fault"]
    # Le dernier jugement l'emporte ; loin de tout cycle, la note reste au carnet seulement.
    later = note.model_copy(
        update={"id": 2, "kind": "normal", "cycle_start": one.start + timedelta(minutes=5)}
    )
    assert verdicts(later, note) == [None, "normal"]
    lost = note.model_copy(update={"cycle_start": one.start - timedelta(hours=3)})
    assert verdicts(lost) == [None, None]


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


def test_cycles_are_unknown_without_any_measure(tmp_path: Path) -> None:
    home = house(WASHER)
    home.reader = cast(Any, Meters())
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        today = datetime.now(UTC).date()
        for days in (5, 200):  # inconnu, pas zéro
            assert house_history._counts(state, home, today - timedelta(days=days), today) == {}


def test_the_first_month_is_read_apart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Les listes de mois n'attendent ni un bilan ni Home Assistant."""
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/history/first").json() == {"since": None}
        monkeypatch.setattr(house_history, "first_month", lambda _state: date(2025, 9, 1))
        assert api.get("/api/history/first").json() == {"since": "2025-09-01"}


def test_history_needs_home_assistant(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        for path in (
            "day/2026-06-10",
            "period/month?start=2026-06-01",
            "devices",
            "devices/washer",
        ):
            assert api.get(f"/api/history/{path}").status_code in (404, 503)


def test_the_highest_level_is_the_one_reached_not_the_one_kept_at_the_hour() -> None:
    battery = HomeDevice(
        key="battery",
        kind=DeviceKind.BATTERY,
        name="battery",
        sensors=[HomeSensor(entity_id="sensor.level", role=Role.STATE_OF_CHARGE)],
        capacity_kwh=5.0,
    )
    home = _measured(
        house(battery),
        Aggregate(entity_id="sensor.level", period=HOUR, start=at(11), max=100.0, last=87.5),
        Aggregate(
            entity_id="sensor.level",
            period=QUARTER,
            start=at(11) + timedelta(minutes=15),
            max=100.0,
            last=99.0,
        ),
    )
    assert home.highest_level(at(0), at(23)) == (100.0, at(11) + timedelta(minutes=15))
    # Quarts d'heure plus gardés : l'heure suffit.
    home.reader = Readings(*[a for a in home.reader.found if a.period == HOUR])  # type: ignore[attr-defined]
    assert home.highest_level(at(0), at(23)) == (100.0, at(11))
    assert house(GRID).highest_level(at(0), at(23)) is None


def test_costs_of_a_day_add_up_without_counting_the_battery_twice() -> None:
    flows = [
        Flow(at(2), imported=1.5, exported=0.0, charged=1.0, discharged=0.0),
        Flow(at(12), production=3.0, imported=0.0, exported=1.0, charged=0.0, discharged=0.0),
        Flow(at(20), imported=2.0, exported=0.0, charged=0.0, discharged=0.0),
    ]
    attribute(flows, 5.0, solar=True, battery=True)
    home = house(SOLAR, GRID, BATTERY)
    costs = house_history.day_costs(flows, home)
    total = balance(flows, home)

    assert costs is not None
    assert [(b.kind, b.energy_kwh, b.cost_eur) for b in costs.bands] == [
        ("off_peak", 1.5, 0.3),
        ("peak", 2.0, 0.6),
    ]
    assert (costs.battery_kwh, costs.battery_eur) == (1.0, 0.2)
    spent = sum(b.cost_eur for b in costs.bands)
    assert total.cost_eur is not None
    assert total.cost_eur == pytest.approx(
        spent - (total.export_income_eur or 0) + (total.subscription_eur or 0)
    )


def test_costs_follow_the_real_contract() -> None:
    flows = [Flow(at(h), imported=1.0) for h in range(24)]
    attribute(flows, 0.0, solar=False, battery=False)

    single = house_history.day_costs(flows, house(GRID, tariff=Tariff(base_eur_kwh=0.25)))
    assert single is not None
    assert [(b.kind, b.cost_eur) for b in single.bands] == [("single", 6.0)]
    assert (single.battery_kwh, single.battery_eur) == (None, None)

    dynamic = house(GRID, tariff=COLOR)
    dynamic.recorded = {DAY: ({h: 0.1 + h / 100 for h in range(24)}, dict.fromkeys(range(24), 0.0))}
    found = house_history.day_costs(flows, dynamic)
    assert found is not None
    assert [(b.kind, b.price_eur_kwh, b.energy_kwh) for b in found.bands] == [
        ("dynamic", None, 24.0)
    ]
    # Prix inconnu : pas de coût, plutôt qu'un coût à zéro.
    assert house_history.day_costs(flows, house(GRID, tariff=COLOR)) is None


def _timeline_view(state: dict[str, Any]) -> Any:
    from tests.test_views_day import V1_CONTEXT
    from wattslot.views.day import build_day

    return build_day(state, "tomorrow", V1_CONTEXT)


def test_a_coming_day_starts_at_midnight_with_the_level_of_its_plan(tmp_path: Path) -> None:
    """Niveaux de fin d'heure : sans le départ du plan, la courbe d'un jour à venir commençait à
    1 h (27/12/2026)."""
    from tests.test_views_day import state_of
    from tests.v1_oracle import STATES

    state_ = next(s for s in map(state_of, STATES) if (s.get("capacite_batterie_kwh") or 0) > 0)
    view = _timeline_view(state_)
    home = house(SOLAR, GRID, BATTERY)
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        now = datetime.combine(view.day - timedelta(days=1), datetime.min.time(), PARIS)
        report = house_history.day_report(state, home, view.day, view, now)

    assert report.when == "future"
    assert report.soc_start_percent == view.departure.soc_percent
    assert not report.soc_start_measured
    assert [h.soc_percent for h in report.hours] == [p.soc_percent for p in view.hours]
    levels = [report.soc_start_percent, *(h.soc_percent for h in report.hours)]
    assert report.soc_max_percent == max(level for level in levels if level is not None)
    assert report.accuracy is None


def test_a_planned_grid_charge_goes_to_the_battery_not_to_the_house(tmp_path: Path) -> None:
    """Bilan prévu : l'achat qui charge la batterie n'est pas dans la « Maison » (29/12/2026)."""
    from tests.test_views_day import state_of
    from tests.v1_oracle import STATES

    state_ = next(s for s in map(state_of, STATES) if (s.get("capacite_batterie_kwh") or 0) > 0)
    drawn = {22: 0.9, 23: 0.9}
    residual = {int(h): v for h, v in state_["residu_reseau_horaire"].items()}
    charging = {
        **state_,
        "residu_reseau_horaire": {h: v - drawn.get(h, 0.0) for h, v in residual.items()},
        "charge_reseau_horaire": drawn,
    }
    home = house(SOLAR, GRID, BATTERY)
    reports = []
    with TestClient(create_app(_settings(tmp_path))) as api:
        for content in (state_, charging):
            view = _timeline_view(content)
            now = datetime.combine(view.day - timedelta(days=1), datetime.min.time(), PARIS)
            state = cast(Any, api.app).state
            reports.append(house_history.day_report(state, home, view.day, view, now))
    plain, found = reports

    for h in drawn:
        assert found.hours[h].consumption_kwh == plain.hours[h].consumption_kwh
        assert found.hours[h].grid_charge_kwh == pytest.approx(0.9, abs=0.002)
        assert found.hours[h].import_kwh == pytest.approx(
            (plain.hours[h].import_kwh or 0) + 0.9, abs=0.002
        )
    assert found.balance.consumption_kwh == pytest.approx(plain.balance.consumption_kwh, abs=0.01)


def test_what_was_decided_after_the_first_forecast(tmp_path: Path) -> None:
    """Demande faite dans la journée, départ choisi, créneau déplacé, charge réglée ensuite."""
    washer = device("ll", DeviceKind.WASHING_MACHINE, Role.ENERGY_CONSUMED)
    home = house(GRID, washer).home
    day = date(2026, 12, 29)
    plan = {
        "prevision_initiale": {"heure_iso": "2026-12-29T00:01:00+01:00"},
        "planning": [
            {
                "equipement": "ll",
                "debut_min": 665,
                "fin_min": 755,
                "annonce": {"debut_min": 660, "fin_min": 750},
                "explication": {"raisons": [{"code": "launched"}, {"code": "chosen"}]},
            },
            {
                "equipement": "sl",
                "debut_min": 790,
                "fin_min": 890,
                "explication": {"raisons": [{"code": "launched"}]},
            },
        ],
        "charge_reseau_horaire": {"3": 0.8},
        "charge_complete_programmee": {
            "kind": "grid",
            "from_hour": 4,
            "to_hour": 6,
            "energy_kwh": 2.0,
        },
    }
    with TestClient(create_app(_settings(tmp_path))) as api:
        database = cast(Any, api.app).state.database
        for created in ("2026-12-28T20:00:00+00:00", "2026-12-29T07:21:00+00:00"):
            database.execute(
                "INSERT INTO requests (device, created_at) VALUES (?, ?)", (washer.key, created)
            )
        found = forecast_archive.decisions_of(database, home, day, plan)
        nothing = forecast_archive.decisions_of(database, home, day, {"planning": plan["planning"]})

    assert found.chosen == {"ll"} and found.asked == {washer.name: 501}
    # Lancé sans créneau annoncé : son bloc est calé sur le réel, rien n'a été décidé.
    assert found.replanned == {"ll": [(11.0, 12.5)]}
    assert found.charge == {3: "set", 4: "programmed", 5: "programmed"}
    assert nothing == Decisions()


def test_the_hour_that_comes_twice_is_compared_once() -> None:
    """Passage à l'heure d'hiver : 2 h mesurée deux fois, prévue une fois."""
    flat = [0.5] * 24
    hours = [
        house_history.ReportHour(hour=h, measured=True, consumption_kwh=kwh)
        for h, kwh in [(0, 0.5), (1, 0.5), (2, 0.4), (2, 0.6), *((h, 0.5) for h in range(3, 24))]
    ]
    report = house_history.DayReport.model_construct(
        when="past",
        solar=False,
        battery=False,
        hours=hours,
        devices=[],
        device_hours={},
        soc_start_measured=False,
        soc_start_percent=None,
    )
    initial = {
        "heure_iso": "2026-10-25T00:01:00+02:00",
        "horaire": {"production": flat, "consommation": flat, "soc_pct": flat},
    }
    found = house_history.day_accuracy(initial, report, 0.0)
    assert (found.hours, found.items[0].gap, found.level) == (24, 0.0, "good")


def test_the_grid_energy_kept_overnight_is_not_solar_the_next_day(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La batterie chargée au réseau la veille : son énergie comptait comme du soleil dans
    l'autonomie prévue du lendemain (30/12/2026). Rien d'autre ne change."""
    from tests.test_views_day import state_of
    from tests.v1_oracle import STATES

    state_ = next(s for s in map(state_of, STATES) if (s.get("capacite_batterie_kwh") or 0) > 0)
    drawn = {22: 0.9, 23: 0.9}
    residual = {int(h): v for h, v in state_["residu_reseau_horaire"].items()}
    view = _timeline_view(state_)
    charging = _timeline_view(
        {
            **state_,
            "residu_reseau_horaire": {h: v - drawn.get(h, 0.0) for h, v in residual.items()},
            "charge_reseau_horaire": drawn,
        }
    )
    eve = view.day - timedelta(days=1)
    now = datetime.combine(eve, time(), PARIS)
    home = _measured(house(SOLAR, GRID, BATTERY))
    monkeypatch.setattr(house_history, "measured_end", lambda *_: None)
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        plain, followed = (
            house_history.day_report(state, home, view.day, view, now, None, before)
            for before in ([], [charging.model_copy(update={"day": eve})])
        )

    assert (plain.balance.battery_grid_kwh or 0) == 0
    held = followed.balance.battery_grid_kwh or 0
    assert held > 0.05
    assert followed.balance.autonomy_percent is not None
    assert plain.balance.autonomy_percent is not None
    assert followed.balance.autonomy_percent < plain.balance.autonomy_percent
    changed = {"battery_grid_kwh", "autonomy_percent"}
    assert followed.balance.model_dump(exclude=changed) == plain.balance.model_dump(exclude=changed)
    assert followed.hours == plain.hours


@pytest.mark.parametrize(
    ("eve", "evening", "from_grid"),
    [
        # Veille : (heure, achat, production, charge, décharge) ; lendemain : 2 kWh rendus.
        ([(2, 4.0, 0.0, 4.0, 0.0)], 2.0, 2.0),  # charge réseau : tout vient du réseau
        ([(12, 0.0, 4.0, 4.0, 0.0)], 2.0, 0.0),  # charge solaire : rien
        ([(2, 1.0, 0.0, 1.0, 0.0), (12, 0.0, 3.0, 3.0, 0.0)], 2.0, 0.5),  # mixte : un quart
        # Mixte, à moitié vidée le soir : la part ne change pas, le lendemain garde le quart.
        ([(2, 1.0, 0.0, 1.0, 0.0), (12, 0.0, 3.0, 3.0, 0.0), (20, 0.0, 0.0, 0.0, 2.0)], 2.0, 0.5),
        # Vidée puis rechargée au soleil : l'énergie du réseau est partie.
        ([(2, 2.0, 0.0, 2.0, 0.0), (8, 0.0, 0.0, 0.0, 2.0), (12, 0.0, 3.0, 3.0, 0.0)], 2.0, 0.0),
    ],
    ids=["grid", "solar", "mixed", "partly_emptied", "emptied_then_solar"],
)
def test_the_origin_of_the_stored_energy_passes_midnight(
    monkeypatch: pytest.MonkeyPatch,
    eve: list[tuple[int, float, float, float, float]],
    evening: float,
    from_grid: float,
) -> None:
    """Origine suivie du plan d'un jour à celui du suivant, puis du surlendemain."""
    from types import SimpleNamespace as Fake

    def plan(day: date, *hours: tuple[int, float, float, float, float]) -> Any:
        known = {hour: values for hour, *values in hours}
        points = []
        for hour in range(24):
            bought, produced, charged, given = known.get(hour, [0.0, 0.0, 0.0, 0.0])
            points.append(
                Fake(
                    hour=hour,
                    production_kwh=produced,
                    grid_import_kwh=bought,
                    grid_export_kwh=0.0,
                    battery_charge_kwh=charged,
                    battery_discharge_kwh=given,
                )
            )
        return Fake(day=day, hours=points)

    monkeypatch.setattr(house_history, "measured_end", lambda *_: None)
    home = _measured(house(SOLAR, GRID, BATTERY))
    today = DAY
    first, second = (today + timedelta(days=n) for n in (1, 2))
    now = datetime.combine(today, time(), PARIS)
    half = evening / 2
    whole = plan(first, (19, 0.0, 0.0, 0.0, evening))
    split = plan(first, (19, 0.0, 0.0, 0.0, half))
    rest = plan(second, (19, 0.0, 0.0, 0.0, half))

    def held(day: date, view: Any, *before: Any) -> tuple[float, float]:
        flows = house_history.day_flows(None, home, day, view, now, before).flows
        assert len(flows) == 24
        return sum(f.battery for f in flows), sum(f.battery_grid for f in flows)

    assert held(first, whole, plan(today, *eve)) == pytest.approx((evening, from_grid))
    # La même énergie rendue en deux jours : même origine, sans perte ni double compte.
    parts = [held(first, split, plan(today, *eve)), held(second, rest, plan(today, *eve), split)]
    assert sum(part[1] for part in parts) == pytest.approx(from_grid)


def test_the_report_and_the_timeline_agree_on_the_cycles() -> None:
    from wattslot.views.timeline import Bar

    def view(*bars: Bar, running: bool = False) -> Any:
        from types import SimpleNamespace as Fake

        row = Fake(device="washer", kind="cycle", actual=list(bars))
        status = Fake(device="washer", appliance="washer", running=running)
        return Fake(kind="yesterday", timeline=Fake(rows=[row], statuses=[status]))

    home = house(GRID, WASHER)
    first = Bar(start_hour=13.0, end_hour=15.25, energy_kwh=0.94)
    wake = Bar(start_hour=18.0, end_hour=18.1, energy_kwh=0.01)
    drawn = house_history._drawn_cycles

    # Un réveil de veille n'est pas un cycle.
    counts = drawn(view(first, wake), home, 24.0)
    assert counts == {"washer": house_history.CycleSum(1, 0.94)}
    hours = {
        at(h).astimezone(UTC): kwh for h, kwh in ((9, 0.06), (13, 0.5), (14, 0.44), (20, 0.07))
    }
    flows = [Flow(at(h), imported=2.0) for h in (9, 13, 14, 20)]
    attribute(flows, 0.0, solar=False, battery=False)
    (washer,) = house_history.device_energies(home, flows, {"washer": hours}, counts)
    assert (washer.energy_kwh, washer.cycles_kwh, washer.cycles) == (1.07, 0.94, 1)
    # En marche, ou fini dans l'heure pas encore comptée : aucune comparaison.
    assert drawn(view(first, running=True), home, 24.0)["washer"].kwh is None
    assert drawn(view(first), home, 15.0)["washer"].kwh is None


def test_the_rest_around_a_cycle_is_read_and_changes_nothing_else() -> None:
    plug = HomeDevice(
        key="washer",
        kind=DeviceKind.WASHING_MACHINE,
        name="washer",
        sensors=[HomeSensor(entity_id="sensor.power", role=Role.POWER_CONSUMED)],
    )

    def quarter(hour: int, minute: int, watts: float) -> Aggregate:
        start = at(hour) + timedelta(minutes=minute)
        return Aggregate(entity_id="sensor.power", period=QUARTER, start=start, mean=watts)

    cycle = Cycle(at(13) + timedelta(minutes=5), at(14) + timedelta(minutes=5), 0.9, shape=(1.0,))
    (record,) = house_history.cycle_records([cycle], [], PARIS)
    home = _measured(house(plug), quarter(12, 45, 5.2), quarter(13, 0, 700), quarter(14, 0, 90))

    (found,) = house_history.with_rest(home, plug, [record])
    # Après : aucun relevé. Le quart d'heure à cheval sur l'arrêt n'est pas du repos.
    assert (found.before_w, found.after_w) == (5, None)
    assert found.model_copy(update={"before_w": None}) == record
    # Un autre cycle juste avant n'est pas du repos non plus.
    busy = _measured(house(plug), quarter(12, 45, 1200))
    assert house_history.with_rest(busy, plug, [record]) == [record]


def _two_months() -> House:
    """Batterie chargée surtout au réseau le 2 mai, puis au soleil : ce qu'elle garde dépend de
    ce qui l'a remplie bien avant le jour lu."""
    battery = HomeDevice(
        key="battery",
        kind=DeviceKind.BATTERY,
        name="battery",
        capacity_kwh=10.0,
        sensors=[
            HomeSensor(entity_id="sensor.in", role=Role.ENERGY_CHARGED),
            HomeSensor(entity_id="sensor.out", role=Role.ENERGY_DISCHARGED),
        ],
    )
    found = []
    for index in range(40):
        day = datetime(2026, 5, 2, tzinfo=PARIS) + timedelta(days=index)
        first = index == 0
        for hour, entity, kwh in (
            (3, "sensor.grid", 9.0 if first else 0.5),
            (3, "sensor.in", 8.0 if first else 0.4),
            (3, "sensor.out", 0.0),
            (12, "sensor.solar", 3.0),
            (12, "sensor.grid", 0.0),
            (12, "sensor.in", 0.5),
            (12, "sensor.out", 0.0),
            (20, "sensor.grid", 0.3),
            (20, "sensor.in", 0.0),
            (20, "sensor.out", 0.6),
        ):
            start = day.replace(hour=hour)
            found.append(Aggregate(entity_id=entity, period=HOUR, start=start, energy_kwh=kwh))
    return _measured(house(SOLAR, GRID, battery), *found)


def test_a_day_a_month_and_a_year_read_the_same_hours_the_same_way() -> None:
    """L'autonomie du 21 décembre valait un point de plus dans le bilan du jour que dans celui du
    mois : la batterie se suivait depuis le début de chaque période (28/12/2026)."""
    home = _two_months()

    def lines(first: date, last: date) -> dict[datetime, tuple[Any, ...]]:
        flows = home.flows(*house_history.day_bounds(first, last, PARIS))
        return {
            f.start: (f.consumption, f.solar, f.battery, f.battery_grid, f.grid)
            for f in flows
            if f.consumption is not None
        }

    year = lines(date(2026, 1, 1), date(2026, 12, 31))
    month = lines(date(2026, 5, 1), date(2026, 5, 31))
    single: dict[datetime, tuple[Any, ...]] = {}
    for index in range(31):
        day = date(2026, 5, 1) + timedelta(days=index)
        single |= lines(day, day)

    assert any(battery_grid > 0.01 for *_, battery_grid, _ in month.values())
    assert single == month
    assert {moment: value for moment, value in year.items() if moment.month == 5} == month


def test_the_day_under_way_counts_its_measured_hours_as_the_month_does(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.test_views_day import state_of
    from tests.v1_oracle import STATES

    day = date(2026, 6, 5)
    now = datetime(2026, 6, 5, 15, 40, tzinfo=PARIS)
    closed = datetime(2026, 6, 5, 15, tzinfo=PARIS)
    monkeypatch.setattr(house_history, "measured_end", lambda *_: closed)
    monkeypatch.setattr(house_history, "first_month", lambda _: date(2026, 5, 1))
    monkeypatch.setattr(house_history, "measured_since", lambda *_: ([], []))
    monkeypatch.setattr(house_history, "devices_until", lambda *_: {})
    monkeypatch.setattr(house_history, "_counts", lambda *_: {})
    monkeypatch.setattr(house_history, "cycle_logs", lambda *_: {})
    home = _two_months()
    view = _timeline_view(next(iter(map(state_of, STATES))))
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        report = house_history.day_report(state, home, day, view, now)
        month = house_history.period_report(state, home, "month", day, now)
        past = house_history.day_report(state, home, day - timedelta(days=1), None, now)

    buckets = {bucket.start: bucket.balance for bucket in month.buckets}
    measured = report.measured
    assert measured is not None and measured.until == datetime(2026, 6, 5, 13, tzinfo=PARIS)
    # Le mois ne compte que des mesures ; le jour les donne à part de sa prévision jusqu'à minuit.
    assert measured.balance.model_dump(exclude={"hours_missing"}) == (
        buckets[day].model_dump(exclude={"hours_missing"})
    )
    assert report.balance.hours_planned == 9
    total, so_far = report.balance.consumption_kwh, buckets[day].consumption_kwh
    assert total is not None and so_far is not None and total > so_far
    assert past.measured is None
    assert past.balance == buckets[past.day]


def test_the_indicators_of_the_day_are_those_of_the_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Le plan gardait sa prévision pour ses dernières heures, même passées : 2,16 € aux
    indicateurs de la veille, 2,26 € au Bilan (29/12/2026)."""
    from tests.test_views_day import state_of
    from tests.v1_oracle import STATES
    from wattslot.views.banners import Indicators

    day = date(2026, 6, 5)
    monkeypatch.setattr(
        house_history, "measured_end", lambda *_: datetime(2026, 6, 5, 15, tzinfo=PARIS)
    )
    for name in ("devices_until", "_counts", "cycle_logs"):
        monkeypatch.setattr(house_history, name, lambda *_: {})
    monkeypatch.setattr(house_history, "measured_since", lambda *_: ([], []))
    home = _two_months()
    planned = Indicators(
        cost_eur=9.0, import_kwh=9.0, export_kwh=9.0, end_soc_percent=38.0, battery_throughput_kwh=1
    )
    view = _timeline_view(next(iter(map(state_of, STATES))))
    view = view.model_copy(update={"day": day, "indicators": planned})
    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        for moment in (
            datetime(2026, 6, 5, 15, 40, tzinfo=PARIS),
            datetime(2026, 6, 6, 1, tzinfo=PARIS),
        ):
            total = house_history.day_report(state, home, day, view, moment).balance
            counted = house_history.counted_indicators(state, home, view, moment)
            found, energy = counted.indicators, counted.summary
            assert found is not None
            assert (energy.production_kwh, energy.consumption_kwh, energy.grid_import_kwh) == (
                total.production_kwh,
                total.consumption_kwh,
                total.import_kwh,
            )
            assert (found.cost_eur, found.import_kwh) == (total.cost_eur, total.import_kwh)
            assert found.self_consumption_percent == total.self_consumption_percent
            assert found.end_soc_percent == 38.0  # le reste vient du plan

        # Rien de mesuré ni de prévu : le plan garde les siens.
        empty = _measured(house(SOLAR, GRID))
        bare = view.model_copy(update={"hours": []})
        same = house_history.counted_indicators(
            state, empty, bare, datetime(2026, 6, 6, 1, tzinfo=PARIS)
        )
    assert same.indicators == planned


def test_a_lost_sensor_is_without_measure_and_an_idle_one_is_at_zero() -> None:
    """Prise retirée de Home Assistant : l'agrégation écrit 0 à chaque heure, l'écran disait
    « 0,00 kWh, 0,00 € » (28/12/2026)."""

    def hour(entity: str, start: int, kwh: float) -> Aggregate:
        return Aggregate(entity_id=entity, period=HOUR, start=at(start), energy_kwh=kwh)

    plug = device("plug", DeviceKind.OTHER_LOAD, Role.ENERGY_CONSUMED)
    zeros = [hour(f"sensor.{key}", h, 0.0) for key in ("plug", "washer") for h in range(8, 12)]
    home = _measured(house(plug, WASHER), hour("sensor.plug", 7, 0.3), *zeros)
    home.absent = {"sensor.plug": at(8) + timedelta(minutes=20)}

    def energies(start: int) -> dict[str, tuple[float | None, float | None, int | None]]:
        flows = [Flow(at(h), consumption=1.0, imported=1.0) for h in range(start, 12)]
        found = house_history.device_energies(
            home,
            flows,
            house_history.device_hours(home, at(start), at(12)),
            {"plug": house_history.CycleSum(0, None)},
        )
        return {d.key: (d.energy_kwh, d.cost_eur, d.cycles) for d in found}

    # Depuis la perte : rien de mesuré, ni coût ni « aucun cycle ». L'autre est à l'arrêt.
    assert energies(9) == {"plug": (None, None, None), "washer": (0.0, 0.0, None)}
    # Ce qui a été mesuré avant reste.
    assert energies(7)["plug"][0] == 0.3
    hours = house_history.device_today(home, plug, DAY)
    assert [h.hour for h in hours] == [7, 8]


def test_a_correction_is_seen_at_once_in_a_kept_report(tmp_path: Path) -> None:
    """Un bilan gardé quelques minutes ne survit ni à une correction, ni à son annulation, ni à
    une reprise de l'historique."""
    from types import SimpleNamespace

    from wattslot.corrections import CorrectionStore, Kind, Method

    with TestClient(create_app(_settings(tmp_path))) as api:
        state = cast(Any, api.app).state
        built: list[int] = []

        def read() -> int:
            def build() -> int:
                built.append(1)
                return len(built)

            return cast(int, house_history._cached(state, ("report",), build))

        assert (read(), read()) == (1, 1)
        store = CorrectionStore(state.database)
        jump = SimpleNamespace(
            entity_id="sensor.washer",
            period=HOUR,
            start=at(9),
            kind=Kind.SPIKE,
            energy_kwh=900.0,
        )
        found = store.add(cast(Any, jump), next(iter(Method)), None, automatic=False)
        assert (read(), read()) == (2, 2)
        store.undo(found.id)
        assert read() == 3
        with state.database:
            state.database.execute(
                "INSERT INTO history_import VALUES ('sensor.a', '2026-06-10', 0, NULL, 5, NULL)"
            )
        assert (read(), read()) == (4, 4)


def _said(records: list[CycleRecord]) -> list[tuple[int, int, list[int]]]:
    return [(r.start.day, r.start.hour, r.notes) for r in reversed(records)]


def test_a_cycle_shows_its_notes_and_those_of_its_days() -> None:
    def record(day: int, hour: int) -> CycleRecord:
        start = datetime(2026, 6, day, hour, tzinfo=PARIS)
        end = start + timedelta(hours=2)
        return CycleRecord(start=start, end=end, minutes=120, energy_kwh=1, mean_w=500)

    def note(number: int, day: int, **more: Any) -> Note:
        made = datetime(2026, 6, 20, tzinfo=UTC)
        said = {"id": number, "created_at": made, "day": date(2026, 6, day)}
        return Note.model_validate(said | more)

    morning, evening = record(8, 10), record(8, 16)
    records = [record(5, 9), morning, evening, record(9, 23), record(12, 9)]
    notes = [
        note(1, 8, kind="note", cycle_start=evening.start),
        note(2, 8, kind="note"),
        note(3, 6, kind="note", until=date(2026, 6, 7)),
        note(4, 8, kind="fault", cycle_start=evening.start),
        # Dans la période, puis plus rien le surlendemain de sa fin.
        note(5, 9, kind="maintenance", until=date(2026, 6, 10)),
    ]
    found = house_history.with_notes(records, notes, PARIS)

    assert _said(found) == [(5, 9, []), (8, 10, [2, 3]), (8, 16, [1, 2]), (9, 23, [5]), (12, 9, [])]
    assert [(r.verdict, r.judgement) for r in found if r.start == evening.start] == [("fault", 4)]


def test_a_plain_note_on_a_cycle_does_not_answer_its_alert() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    strong = cycle(1, 120, 3.4)
    cycles = [*[cycle(n, 120, 2.0) for n in range(60, 1, -1)], strong]
    note = Note(id=1, created_at=now, day=DAY, kind="note", cycle_start=strong.start, text="x")
    assert house_history.alert_of(cycles, [note], PARIS, now) is not None
    care = note.model_copy(update={"kind": "maintenance"})
    assert house_history.cycle_records([strong], [care], PARIS)[0].verdict is None


def test_a_judgement_stays_on_its_own_cycle() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    strong = cycle(1, 120, 3.4)
    usual = [cycle(n, 120, 2.0) for n in range(60, 1, -1)]
    start = strong.start - timedelta(minutes=20)
    rebuilt = replace(strong, start=start, end=strong.start, hourly=True)
    fault = Note(id=1, created_at=now, day=DAY, kind="fault", cycle_start=start)
    # Le voisin reconstitué a été jugé, pas le cycle mesuré qui le suit.
    every = [*usual, rebuilt, strong]
    assert house_history.alert_of([*usual, strong], [fault], PARIS, now, every) is not None
    # Sans ce voisin, la note suit le cycle, dont le départ a pu bouger un peu.
    assert house_history.alert_of([*usual, strong], [fault], PARIS, now) is None


def test_notes_tell_apart_two_cycles_of_the_repeated_hour() -> None:
    first = replace(cycle(1, 30, 1.0), start=datetime(2026, 10, 25, 0, 30, tzinfo=UTC))
    first = replace(first, end=first.start + timedelta(minutes=30))
    second = replace(
        first, start=first.start + timedelta(hours=1), end=first.end + timedelta(hours=1)
    )
    records = house_history.cycle_records([first, second], [], PARIS)
    notes = [
        Note(id=i, created_at=first.end, day=date(2026, 10, 25), kind="note", cycle_start=c.start)
        for i, c in enumerate((first, second), 1)
    ]
    assert [r.notes for r in house_history.with_notes(records, notes, PARIS)] == [[2], [1]]


def test_an_explanation_is_not_offered_again_after_a_fault() -> None:
    now = datetime(2026, 6, 10, 18, tzinfo=UTC)
    cycles = [*[cycle(n, 120, 2.0) for n in range(60, 1, -1)], cycle(1, 120, 3.4)]
    past = Note(id=1, created_at=now, day=DAY, kind="normal", code="power_high", text="invités")
    fault = Note(id=2, created_at=now, day=DAY, kind="fault", code="power_high", text="panne")
    for notes, text in (([past], "invités"), ([fault, past], None)):
        found = house_history.alert_of(cycles, notes, PARIS, now)
        assert found is not None and (found.seen.text if found.seen else None) == text


def test_a_note_is_changed_without_touching_the_others(tmp_path: Path) -> None:
    url = "/api/history/devices/washer/notes"
    on = {"cycle_start": "2026-06-09T10:00:00Z"}
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.put("/api/home", json={"devices": [WASHER.model_dump()]}).status_code == 200
        database = cast(Any, api.app).state.database

        def kinds() -> list[str]:
            return sorted(n.kind for n in house_history.notes_of(database, "washer"))

        api.post(url, json=on | {"kind": "normal", "code": "duration"})
        plain = api.post(url, json=on | {"text": "draps"}).json()
        assert kinds() == ["normal", "note"]  # une note n'efface pas un jugement
        api.post(url, json=on | {"kind": "fault", "text": "fuite"})
        assert kinds() == ["fault", "note"]  # un jugement n'efface pas une note

        period = {"text": "absents", "day": "2026-06-07", "until": "2026-06-09"}
        changed = api.put(f"{url}/{plain['id']}", json=period).json()
        assert (changed["id"], changed["created_at"]) == (plain["id"], plain["created_at"])
        assert (changed["day"], changed["until"]) == ("2026-06-07", "2026-06-09")
        assert changed["cycle_start"] is None
        same = api.put(f"{url}/{plain['id']}", json=period | {"until": "2026-06-07"}).json()
        assert same["until"] is None

        for wrong in (
            period | {"until": "2026-06-06"},
            period | on | {"until": "2026-06-10"},
            {"text": "x", "day": "2999-01-01"},
            {"kind": "normal"},
        ):
            assert api.post(url, json=wrong).status_code == 422, wrong
        assert api.put(f"{url}/999", json=period).status_code == 404

        # D'un jugement, seul le texte se corrige.
        fault = next(n for n in house_history.notes_of(database, "washer") if n.kind == "fault")
        said = api.put(f"{url}/{fault.id}", json=period | {"text": " joint "}).json()
        assert said == fault.model_copy(update={"text": "joint"}).model_dump(mode="json")
        assert said == house_history.notes_of(database, "washer")[0].model_dump(mode="json")
