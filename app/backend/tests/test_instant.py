"""Puissances de l'instant : valeurs reçues, moyennes de compteurs, absences, bilan de la maison."""

import asyncio
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from starlette.requests import Request

from tests.fake_home_assistant import (
    Subscriptions,
    default_responses,
    fake_home_assistant,
    running_client,
)
from wattslot.detection import DeviceKind, Role
from wattslot.home_assistant import HomeSnapshot
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor, sensor_iri
from wattslot.ingestion import Ingestor
from wattslot.instant import (
    DIRECTION_TRIES,
    DIRECTIONS_KEY,
    Directions,
    Instant,
    Rate,
    Recent,
    instant,
    measure,
    rates_of,
)
from wattslot.storage.database import open_database
from wattslot.storage.raw import RawStores, Reading

NOW = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)
GRID_RATE = {"grid": (Rate("sensor.grid_power", 1, 1.0),)}
BATTERY_RATE = {"battery": (Rate("sensor.battery_power", -1, 1.0),)}


def ago(seconds: float) -> datetime:
    return NOW - timedelta(seconds=seconds)


def device(key: str, kind: DeviceKind, *sensors: tuple[str, Role]) -> HomeDevice:
    return HomeDevice(
        key=key,
        kind=kind,
        name=key,
        sensors=[HomeSensor(entity_id=f"sensor.{name}", role=role) for name, role in sensors],
        capacity_kwh=5.0 if kind is DeviceKind.BATTERY else None,
    )


SUN = device("sun", DeviceKind.SOLAR, ("pv", Role.ENERGY_PRODUCED), ("pv_w", Role.POWER_PRODUCED))
GRID = device(
    "grid",
    DeviceKind.GRID,
    ("bought", Role.ENERGY_IMPORTED),
    ("sold", Role.ENERGY_EXPORTED),
)
BATTERY = device(
    "battery",
    DeviceKind.BATTERY,
    ("charged", Role.ENERGY_CHARGED),
    ("discharged", Role.ENERGY_DISCHARGED),
    ("soc", Role.STATE_OF_CHARGE),
)
OVEN = device("oven", DeviceKind.OTHER_LOAD, ("oven_w", Role.POWER_CONSUMED))
HOME = HomeModel(devices=[SUN, GRID, BATTERY, OVEN])


def counter(recent: Recent, name: str, watts: float, every: int = 60, step: float = 0.0) -> None:
    """Un quart d'heure et plus d'un compteur à puissance constante, arrondi à ``step`` kWh."""
    for seconds in range(1200, -1, -every):
        value = 100 + watts / 1000 * (1200 - seconds) / 3600
        if step:
            value = int(value / step + 1e-6) * step
        last = recent.last(f"sensor.{name}")
        if last is None or last[1] != value:  # HA ne renvoie pas une valeur inchangée
            recent.note(f"sensor.{name}", value, ago(seconds))


def house(bought: float = 0, sold: float = 0, charged: float = 0, out: float = 0) -> Recent:
    recent = Recent()
    for name, watts in (
        ("bought", bought),
        ("sold", sold),
        ("charged", charged),
        ("discharged", out),
        ("pv", 1000),
    ):
        counter(recent, name, watts)
    recent.note("sensor.pv_w", 1000, ago(1190))
    recent.note("sensor.pv_w", 1000, ago(5))
    recent.note("sensor.soc", 55, ago(300))
    return recent


def read(recent: Recent, rates: Any = None, home: HomeModel = HOME, **more: Any) -> Instant:
    return measure(recent, home, rates or {}, NOW, **{"connected": True, **more})


def test_a_power_sensor_gives_its_last_value_not_a_mean() -> None:
    recent = house()
    recent.note("sensor.pv_w", 2400, ago(2))
    recent.note("sensor.oven_w", 1800, ago(8))

    found = read(recent)

    assert found.production_w == 2400
    assert found.readings["sun"].minutes is None
    assert found.readings["sun"].at == ago(2)
    assert found.devices["oven"].power_w == 1800


def test_an_appliance_stops_at_once() -> None:
    recent = house()
    recent.note("sensor.oven_w", 1800, ago(30))
    recent.note("sensor.oven_w", 0, ago(3))

    assert read(recent).devices["oven"].power_w == 0


def test_counters_give_a_mean_with_its_length() -> None:
    found = read(house(bought=600))

    assert found.grid_w == pytest.approx(600, rel=0.05)
    minutes = found.readings["grid"].minutes
    assert minutes is not None
    assert 1 <= minutes <= 7


def test_a_coarse_counter_uses_a_longer_mean() -> None:
    """Pas de 0,01 kWh à 300 W : un changement toutes les deux minutes."""
    recent = house()
    recent._points.pop("sensor.bought")
    counter(recent, "bought", 300, every=10, step=0.01)

    found = read(recent)

    assert found.grid_w == pytest.approx(300, rel=0.15)
    assert (found.readings["grid"].minutes or 0) >= 8


def test_the_grid_reverses() -> None:
    assert (read(house(bought=500)).grid_w or 0) > 400
    assert (read(house(sold=500)).grid_w or 0) < -400


def test_the_battery_reverses_with_its_power_sensor() -> None:
    """Home Assistant : positif quand la batterie fournit ; ici, positif en charge."""
    recent = house()
    recent.note("sensor.battery_power", 700, ago(20))
    assert read(recent, BATTERY_RATE).battery_w == -700
    recent.note("sensor.battery_power", -900, ago(1))
    assert read(recent, BATTERY_RATE).battery_w == 900


def test_a_measured_zero_is_a_value() -> None:
    found = read(house())

    assert found.battery_w == 0
    assert found.grid_w == 0


def test_no_measure_is_not_zero() -> None:
    recent = house()
    for name in ("charged", "discharged"):
        recent.note(f"sensor.{name}", None, ago(5))

    found = read(recent)

    assert found.battery_w is None
    assert found.consumption_w is None  # elle dépend de la batterie
    assert found.soc_percent is None or found.batteries[0].soc_percent == 55


def test_one_silent_side_does_not_prove_a_rest() -> None:
    recent = house()
    recent.note("sensor.discharged", None, ago(5))
    assert read(recent).battery_w is None

    recent = house(charged=800)
    recent.note("sensor.discharged", None, ago(5))
    assert read(recent).battery_w == pytest.approx(800, rel=0.05)


def test_a_sensor_that_comes_back_is_read_again() -> None:
    recent = house()
    recent.note("sensor.oven_w", None, ago(60))
    assert "oven" not in read(recent).devices
    recent.note("sensor.oven_w", 40, ago(2))
    assert read(recent).devices["oven"].power_w == 40


def test_an_old_power_is_said_old_but_a_zero_is_not() -> None:
    recent = house()
    recent.note("sensor.oven_w", 900, ago(1100))
    assert read(recent).devices["oven"].reading.old

    recent = house()
    recent.note("sensor.oven_w", 0, ago(40_000))
    assert not read(recent).devices["oven"].reading.old


def test_the_house_uses_one_length_for_every_measure() -> None:
    """Achat lu au compteur : la production compte sa moyenne sur la même durée, pas l'instant."""
    recent = house(bought=600)
    recent.note("sensor.pv_w", 3000, ago(1))  # éclaircie d'une seconde

    found = read(recent)

    assert found.production_w == 3000
    assert found.consumption_w == pytest.approx(1600, rel=0.06)
    assert found.readings["home"].minutes is not None


@pytest.mark.parametrize("silence", [5, 60, 115])
def test_the_house_does_not_fade_between_two_steps_of_a_counter(silence: int) -> None:
    """Juste après un démarrage, le capteur du réseau n'a pas assez de recul : son compteur, qui
    avance toutes les deux minutes, donne l'achat. Son énergie étalée jusqu'à maintenant, la maison
    descendait de 302 à 0 W en une minute, batterie en charge (constaté le 29/12/2026)."""
    recent = Recent()
    for name, watts, every, late in (("bought", 1360, 120, silence), ("charged", 1000, 60, 15)):
        for seconds in range(1200, -1, -every):
            kwh = 100 + watts / 1000 * (1200 - seconds) / 3600
            recent.note(f"sensor.{name}", kwh, ago(seconds + late))
    recent.note("sensor.sold", 5, ago(1300))
    recent.note("sensor.discharged", 5, ago(1300))
    recent.note("sensor.battery_power", -1000, ago(1200))  # stable : HA ne le renvoie pas
    recent.note("sensor.pv_w", 0, ago(1200))
    recent.note("sensor.grid_power", 1360, ago(20))

    found = read(recent, GRID_RATE | BATTERY_RATE)

    assert found.readings["home"].minutes is not None
    assert found.consumption_w == pytest.approx(360, abs=25)


def test_a_counter_silent_for_too_long_is_at_rest() -> None:
    """L'achat a cessé : passé le rythme du compteur, son silence compte."""
    recent = Recent()
    for name in ("sold", "charged", "discharged"):
        recent.note(f"sensor.{name}", 5, ago(1300))
    for seconds in range(1200, 419, -60):
        recent.note("sensor.bought", 100 + (1200 - seconds) / 3600, ago(seconds))
    counter(recent, "pv", 500)
    home = HomeModel(devices=[device("sun", DeviceKind.SOLAR, ("pv", Role.ENERGY_PRODUCED)), GRID])

    found = read(recent, home=home)

    assert found.consumption_w is not None and found.consumption_w < 1000  # 1500 s'il durait


def test_the_house_is_instant_when_every_sensor_is() -> None:
    recent = house()
    recent.note("sensor.grid_power", 250, ago(3))
    recent.note("sensor.battery_power", 400, ago(4))

    found = read(recent, GRID_RATE | BATTERY_RATE)

    assert found.consumption_w == 1650
    assert found.readings["home"].minutes is None


def test_measures_that_disagree_are_not_balanced() -> None:
    recent = house()
    recent.note("sensor.grid_power", -1500, ago(3))
    recent.note("sensor.battery_power", 0, ago(4))

    found = read(recent, GRID_RATE | BATTERY_RATE)

    assert found.unsettled
    assert found.consumption_w is None
    assert (found.production_w, found.grid_w) == (1000, -1500)  # rien n'est retouché


def test_a_silent_house_says_since_when() -> None:
    recent = Recent()
    recent.note("sensor.pv_w", 1000, ago(3600))

    found = read(recent)

    assert found.production_w is None
    assert found.last_at == ago(3600)


def test_a_cut_marks_every_measure_old() -> None:
    recent = Recent()
    recent.note("sensor.pv_w", 1000, ago(300))

    assert read(recent, connected=False).readings["sun"].old


def test_the_age_is_the_one_of_the_last_reading() -> None:
    assert read(house()).heard_at == ago(0)
    recent = Recent()
    recent.note("sensor.pv_w", 1000, ago(90))
    recent.note("sensor.oven_w", 5, ago(1))
    assert read(recent).heard_at == ago(90)  # un appareil ne rajeunit pas la maison


def test_a_replaced_counter_is_not_a_power() -> None:
    recent = house()
    recent.note("sensor.bought", 45_000, NOW)

    assert read(recent).grid_w is None


def test_a_catch_up_after_an_outage_is_not_a_peak() -> None:
    """Compteur muet une heure à 600 W, puis d'un coup 0,6 kWh : 600 W, pas 2,4 kW."""
    recent = house()
    recent._points.pop("sensor.bought")
    recent.note("sensor.bought", 100.0, ago(3630))
    recent.note("sensor.bought", 100.6, ago(30))

    assert read(recent).grid_w == pytest.approx(600, rel=0.05)


def test_a_reset_is_not_a_negative_power() -> None:
    recent = house(bought=600)
    recent.note("sensor.bought", 0, NOW)

    assert (read(recent).grid_w or 0) > 400


def test_the_memory_is_bounded() -> None:
    recent = Recent()
    for second in range(20_000, 0, -1):
        recent.note("sensor.pv_w", second, ago(second))

    assert len(recent.points("sensor.pv_w")) <= 1000


def test_a_restart_takes_up_the_written_readings() -> None:
    recent = Recent()
    recent.note("sensor.bought", 100.2, ago(10))
    recent.seed("sensor.bought", [(ago(610), 100.0), (ago(310), 100.1)])

    assert [value for _, value in recent.points("sensor.bought")] == [100.0, 100.1, 100.2]


def test_a_still_counter_is_known_still_after_a_restart(tmp_path: Path) -> None:
    """Batterie qui ne se décharge pas : rien d'écrit depuis des heures, mais elle est à zéro."""
    now = datetime.now(UTC)
    stores = RawStores(tmp_path)

    async def scenario() -> Instant:
        responses = default_responses()
        async with running_client(fake_home_assistant(responses)) as client:
            ingestor = Ingestor(client, stores)
            await ingestor.reload(HOME)
            names = ("charged", "discharged")
            # Il y a trois heures, puis au démarrage d'avant, il y a deux minutes.
            readings = [
                Reading(f"sensor.{name}", sensor_iri("battery", f"sensor.{name}"), 10.0, now - age)
                for name in names
                for age in (timedelta(hours=3), timedelta(minutes=2))
            ]
            stores.write(readings)
            for name in names:
                ingestor.recent.note(f"sensor.{name}", 10.0, now)
            ingestor.seed_recent(ingestor.recent.unseeded(), now)
            await ingestor.stop()
            return measure(ingestor.recent, HOME, {}, now, True)

    assert asyncio.run(scenario()).battery_w == 0


def test_each_sensor_takes_up_its_readings_once() -> None:
    recent = Recent()
    assert recent.unseeded() == set()  # rien reçu encore : à reprendre plus tard
    recent.note("sensor.bought", 100, ago(10))
    assert recent.unseeded() == {"sensor.bought"}
    assert recent.unseeded() == set()


def test_rates_come_from_the_energy_dashboard() -> None:
    snapshot = cast(
        HomeSnapshot,
        SimpleNamespace(
            energy_preferences={
                "energy_sources": [
                    {"type": "grid", "power": [{"stat_rate": "sensor.grid_power"}]},
                    {
                        "type": "battery",
                        "stat_energy_from": "sensor.discharged",
                        "stat_rate": "sensor.battery_power",
                    },
                    {
                        "type": "battery",
                        "stat_energy_from": "sensor.unknown",
                        "stat_rate": "sensor.other_power",
                    },
                ]
            },
            states={
                "sensor.grid_power": {"attributes": {"unit_of_measurement": "kW"}},
                "sensor.battery_power": {"attributes": {"unit_of_measurement": "W"}},
                "sensor.other_power": {"attributes": {"unit_of_measurement": "W"}},
            },
        ),
    )

    assert rates_of(snapshot, HOME) == {
        "grid": (Rate("sensor.grid_power", 1, 1000.0),),
        "battery": (Rate("sensor.battery_power", -1, 1.0),),
    }


# --- Avec un faux Home Assistant -------------------------------------------------------------


def _states(now: float) -> list[dict[str, Any]]:
    def state(name: str, value: str, unit: str) -> dict[str, Any]:
        attributes = {"unit_of_measurement": unit}
        return {"entity_id": f"sensor.{name}", "state": value, "attributes": attributes, "lc": now}

    return [
        state("pv", "100", "kWh"),
        state("pv_w", "1000", "W"),
        state("grid_power", "0.25", "kW"),
        state("bought", "50", "kWh"),
        state("sold", "20", "kWh"),
    ]


def test_grid_power_of_the_energy_dashboard_is_followed_but_not_written(tmp_path: Path) -> None:
    """Poussée par Home Assistant comme les autres : lue en mémoire, absente du brut."""
    subscriptions = Subscriptions()
    now = datetime.now(UTC).timestamp()
    responses = default_responses()
    responses["get_states"] = _states(now)
    responses["energy/get_prefs"] = {
        "energy_sources": [{"type": "grid", "stat_rate": "sensor.grid_power"}],
        "device_consumption": [],
    }
    home = HomeModel(devices=[SUN, GRID])

    async def scenario() -> tuple[Instant, Instant, int, int]:
        async with running_client(fake_home_assistant(responses, subscriptions)) as client:
            stores = RawStores(tmp_path)
            ingestor = Ingestor(client, stores)
            await ingestor.start(home)
            asked = len(subscriptions.active)

            def current() -> Instant:
                moment = datetime.now(UTC)
                return measure(ingestor.recent, home, ingestor.rates, moment, ingestor.connected)

            async with asyncio.timeout(5):
                while current().grid_w is None or current().production_w is None:
                    await asyncio.sleep(0.01)
            first = current()
            later = {"s": "-1.2", "lu": now + 1}
            await subscriptions.push({"c": {"sensor.grid_power": {"+": later}}})
            async with asyncio.timeout(5):
                while current().grid_w == first.grid_w:
                    await asyncio.sleep(0.01)
            second = current()
            await ingestor.stop()
            written = stores.readings_of(
                [sensor_iri("grid", "sensor.grid_power")],
                ago(0) - timedelta(days=1),
                datetime.now(UTC),
            )
            assert {e.entity_id for e in ingestor.status().entities} == {
                "sensor.pv",
                "sensor.pv_w",
                "sensor.bought",
                "sensor.sold",
            }
            return (
                first,
                second,
                asked,
                len(written.get(sensor_iri("grid", "sensor.grid_power"), [])),
            )

    first, second, asked, written = asyncio.run(scenario())

    assert (first.grid_w, first.production_w, first.consumption_w) == (250, 1000, 1250)
    assert second.grid_w == -1200
    assert asked >= 2  # l'ingestion et les puissances, rien d'autre
    assert written == 0


def _powered(watts: float, **house_w: float) -> Recent:
    """Une maison dont la puissance de la batterie, telle que son capteur la donne, est connue."""
    recent = house(**house_w)
    for seconds in range(1200, 0, -30):
        recent.note("sensor.battery_power", watts + seconds % 7, ago(seconds))
    return recent


def _battery_w(recent: Recent, directions: Directions) -> int | None:
    return read(recent, directions.corrected(recent, HOME, BATTERY_RATE)).battery_w


def test_a_battery_declared_the_wrong_way_round_follows_its_counters() -> None:
    """Capteur positif en charge, alors que Home Assistant l'attend positif en décharge."""
    assert (_battery_w(_powered(-284, out=280), Directions()) or 0) < -250
    assert (_battery_w(_powered(284, charged=280), Directions()) or 0) > 250


def test_a_battery_declared_as_expected_is_left_alone() -> None:
    assert (_battery_w(_powered(284, out=280), Directions()) or 0) < -250
    assert (_battery_w(_powered(-284, charged=280), Directions()) or 0) > 250


def test_the_direction_is_kept_once_the_battery_rests_or_turns() -> None:
    directions = Directions()
    _battery_w(_powered(-284, out=280), directions)

    turned = Recent()
    turned.note("sensor.battery_power", 900, ago(5))

    assert _battery_w(turned, directions) == 900


@pytest.mark.parametrize(
    "recent",
    [
        _powered(-284),  # compteurs immobiles
        _powered(-284, out=40),  # la puissance n'explique pas l'énergie comptée
        _powered(-284, out=280, charged=280),  # les deux compteurs avancent
    ],
)
def test_without_proof_the_battery_is_read_from_its_counters(recent: Recent) -> None:
    """Le sens du capteur n'est pas vérifié : ce qu'il annonce n'est pas montré."""
    rates = Directions().corrected(recent, HOME, BATTERY_RATE)
    assert "battery" not in rates
    assert read(recent, rates).battery_w == read(recent).battery_w


def test_a_resting_battery_keeps_its_sensor() -> None:
    recent = _powered(-12, out=12)
    assert Directions().corrected(recent, HOME, BATTERY_RATE) == BATTERY_RATE


def test_a_first_charge_is_never_shown_as_a_discharge() -> None:
    """29/12/2026 : batterie au repos depuis l'installation, puis chargée à 1 kW par un capteur
    positif en charge. L'écran la disait en décharge jusqu'à la troisième avance du compteur."""
    recent = Recent()
    for name in ("charged", "discharged"):
        recent.note(f"sensor.{name}", 5, ago(1200))
    recent.note("sensor.bought", 100, ago(1200))
    recent.note("sensor.sold", 100, ago(1200))
    recent.note("sensor.battery_power", 0, ago(1200))
    directions = Directions()

    def shown() -> int | None:
        return read(recent, directions.corrected(recent, HOME, BATTERY_RATE)).battery_w

    assert shown() == 0  # au repos, le sens ne compte pas
    recent.note("sensor.battery_power", 996, ago(290))
    seen = [shown()]
    for step, seconds in enumerate(range(218, 0, -72), start=1):
        recent.note("sensor.charged", 5 + 0.02 * step, ago(seconds))
        seen.append(shown())

    assert all(watts is None or watts >= 0 for watts in seen)
    assert seen[-1] == 996  # sens reconnu : la valeur du capteur


def test_counters_that_never_prove_a_direction_do_not_hide_the_sensor(tmp_path: Path) -> None:
    """Compteurs au kWh près : après quelques avances sans verdict, le sens déclaré est gardé."""
    database = open_database(tmp_path)
    recent = Recent()
    for name, value in (("battery_power", 200), ("discharged", 5), ("charged", 5)):
        recent.note(f"sensor.{name}", value, ago(6000))
    directions = Directions(database)
    for step in range(1, DIRECTION_TRIES + 1):
        assert "battery" not in directions.corrected(recent, HOME, BATTERY_RATE)
        recent.note("sensor.discharged", 5 + step, ago(6000 - 1000 * step))

    assert directions.corrected(recent, HOME, BATTERY_RATE) == BATTERY_RATE
    assert Directions(database).corrected(recent, HOME, BATTERY_RATE) == BATTERY_RATE


def test_the_grid_keeps_its_declared_direction_without_proof() -> None:
    recent = house()
    recent.note("sensor.grid_power", 700, ago(20))
    assert Directions().corrected(recent, HOME, GRID_RATE) == GRID_RATE


def test_a_power_that_changes_sign_proves_nothing() -> None:
    recent = house(out=280)
    for seconds in range(1200, 0, -20):
        recent.note("sensor.battery_power", -900 if seconds % 60 else 500, ago(seconds))
    assert "battery" not in Directions().corrected(recent, HOME, BATTERY_RATE)


def test_a_step_is_counted_once_and_one_is_not_enough() -> None:
    recent = Recent()
    recent.note("sensor.battery_power", -284, ago(600))
    recent.note("sensor.charged", 5, ago(600))
    recent.note("sensor.discharged", 5, ago(600))
    recent.note("sensor.discharged", 5.02, ago(346))
    directions = Directions()
    for _ in range(5):
        assert "battery" not in directions.corrected(recent, HOME, BATTERY_RATE)
    recent.note("sensor.discharged", 5.04, ago(92))
    assert directions.corrected(recent, HOME, BATTERY_RATE)["battery"][0].sign == 1


def test_the_direction_survives_a_restart_and_can_still_change(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    resting = Recent()
    resting.note("sensor.battery_power", -284, ago(5))
    assert _battery_w(resting, Directions(database)) is None  # sans preuve, rien n'est dit
    _battery_w(_powered(-284, out=280), Directions(database))

    restarted = Directions(database)
    assert _battery_w(resting, restarted) == -284

    # Capteur remis dans le sens attendu : ses compteurs finissent par contredire la mémoire.
    assert (_battery_w(_powered(284, out=280), restarted) or 0) < -250
    assert _battery_w(resting, Directions(database)) == 284


def test_an_unreadable_direction_does_not_stop_the_start(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    with database:
        database.execute("INSERT INTO app_settings VALUES (?, ?)", (DIRECTIONS_KEY, "[…"))
    assert _battery_w(_powered(-284, out=280), Directions(database)) is not None


def test_the_grid_follows_its_counters_too() -> None:
    recent = house(sold=500)
    for seconds in range(1200, 0, -30):
        recent.note("sensor.grid_power", 500 + seconds % 7, ago(seconds))
    rates = Directions().corrected(recent, HOME, GRID_RATE)
    assert (read(recent, rates).grid_w or 0) < -450


def test_two_screens_at_startup_both_wait_for_the_earlier_readings() -> None:
    recent = Recent()
    recent.note("sensor.bought", 100.2, NOW)
    done: list[str] = []

    def slow(entities: set[str], _now: datetime) -> None:
        time.sleep(0.05)
        done.extend(entities)

    seen: list[int] = []

    def rates_seen(*_: object) -> dict[str, object]:
        seen.append(len(done))
        return {}

    ingestor = SimpleNamespace(
        recent=recent,
        model=HomeModel(),
        seed_recent=slow,
        directions=SimpleNamespace(corrected=rates_seen),
        rates={},
        connected=True,
        position=None,
    )
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(ingestor=ingestor)))

    async def both() -> None:
        await asyncio.gather(instant(cast(Request, request)), instant(cast(Request, request)))

    asyncio.run(both())
    assert done == ["sensor.bought"]  # reprise une seule fois
    assert seen == [1, 1]  # et finie avant chacune des deux réponses


@pytest.mark.parametrize("known", [False, True])
def test_a_power_sensor_that_comes_after_the_connection_is_used(
    tmp_path: Path, known: bool
) -> None:
    """Home Assistant redémarre : la batterie n'a pas d'état, ou un état sans unité, quand la
    connexion revient. Sa puissance restait alors tirée du compteur jusqu'à la suivante."""
    subscriptions = Subscriptions()
    now = datetime.now(UTC).timestamp()
    responses = default_responses()
    states = [s for s in _states(now) if s["entity_id"] != "sensor.grid_power"]
    if known:
        states.append({"entity_id": "sensor.grid_power", "state": "unavailable", "attributes": {}})
    responses["get_states"] = states
    responses["energy/get_prefs"] = {
        "energy_sources": [{"type": "grid", "stat_rate": "sensor.grid_power"}],
        "device_consumption": [],
    }
    home = HomeModel(devices=[SUN, GRID])

    async def scenario() -> int | None:
        async with running_client(fake_home_assistant(responses, subscriptions)) as client:
            ingestor = Ingestor(client, RawStores(tmp_path))
            await ingestor.start(home)
            assert ingestor.rates == {}
            arrived = {"s": "0.4", "a": {"unit_of_measurement": "kW"}, "lc": now + 1}
            event = {"c": {"sensor.grid_power": {"+": arrived}}}
            await subscriptions.push(event if known else {"a": {"sensor.grid_power": arrived}})
            async with asyncio.timeout(5):
                while not ingestor.rates or ingestor.recent.last("sensor.grid_power") is None:
                    await asyncio.sleep(0.01)
            moment = datetime.now(UTC) + timedelta(seconds=2)
            found = measure(ingestor.recent, home, ingestor.rates, moment, True)
            await ingestor.stop()
            return found.grid_w

    assert asyncio.run(scenario()) == 400


def test_sun_battery_and_grid_all_come_after_the_connection(tmp_path: Path) -> None:
    """Rien n'est prêt à la connexion : les trois puissances sont quand même suivies, puis la
    maison, qui n'a pas de capteur, se déduit d'elles sans passer par les compteurs."""
    subscriptions = Subscriptions()
    now = datetime.now(UTC).timestamp()
    responses = default_responses()
    responses["get_states"] = []
    responses["energy/get_prefs"] = {
        "energy_sources": [
            {"type": "grid", "stat_rate": "sensor.grid_power"},
            {
                "type": "battery",
                "stat_energy_from": "sensor.discharged",
                "stat_rate": "sensor.battery_power",
            },
        ],
        "device_consumption": [],
    }

    async def scenario() -> Instant:
        async with running_client(fake_home_assistant(responses, subscriptions)) as client:
            ingestor = Ingestor(client, RawStores(tmp_path))
            await ingestor.start(HOME)
            values = {"pv_w": "1000", "grid_power": "200", "battery_power": "300"}
            for name, value in values.items():
                state = {"s": value, "a": {"unit_of_measurement": "W"}, "lc": now}
                await subscriptions.push({"a": {f"sensor.{name}": state}})
            async with asyncio.timeout(5):
                while any(ingestor.recent.last(f"sensor.{name}") is None for name in values):
                    await asyncio.sleep(0.01)
            found = measure(ingestor.recent, HOME, ingestor.rates, datetime.now(UTC), True)
            await ingestor.stop()
            return found

    found = asyncio.run(scenario())

    assert (found.production_w, found.grid_w, found.battery_w) == (1000, 200, -300)
    assert found.consumption_w == 1500
    assert {name: reading.minutes for name, reading in found.readings.items()} == dict.fromkeys(
        ("sun", "battery", "grid", "home")
    )


def test_a_change_of_the_energy_dashboard_is_followed_at_the_next_reading(tmp_path: Path) -> None:
    """Capteur de puissance remplacé dans le tableau Énergie : « Vérifier à nouveau » suffit, sans
    redémarrer WattSlot. L'ancien n'est plus lu."""
    subscriptions = Subscriptions()
    now = datetime.now(UTC).timestamp()
    responses = default_responses()
    unit = {"unit_of_measurement": "W"}
    responses["get_states"] = [
        {"entity_id": f"sensor.{name}", "state": value, "attributes": unit, "lc": now}
        for name, value in (("grid_power", "250"), ("other_power", "700"))
    ]
    dashboard = {"energy_sources": [{"type": "grid", "stat_rate": "sensor.grid_power"}]}
    responses["energy/get_prefs"] = dashboard
    home = HomeModel(devices=[GRID])

    async def scenario() -> list[int | None]:
        async with running_client(fake_home_assistant(responses, subscriptions)) as client:
            ingestor = Ingestor(client, RawStores(tmp_path))
            await ingestor.start(home)

            async def heard(name: str) -> int | None:
                async with asyncio.timeout(5):
                    while ingestor.recent.last(name) is None:
                        await asyncio.sleep(0.01)
                moment = datetime.now(UTC)
                return measure(ingestor.recent, home, ingestor.rates, moment, True).grid_w

            found = [await heard("sensor.grid_power")]
            other = {"type": "grid", "stat_rate": "sensor.other_power"}
            responses["energy/get_prefs"] = {"energy_sources": [other]}
            await client.refresh_snapshot()
            found.append(await heard("sensor.other_power"))
            responses["energy/get_prefs"] = {"energy_sources": [{"type": "grid"}]}
            await client.refresh_snapshot()
            assert ingestor.rates == {}
            await ingestor.stop()
            return found

    assert asyncio.run(scenario()) == [250, 700]
