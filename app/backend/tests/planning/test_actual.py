"""Données réelles du jour : la réécriture donne les mêmes résultats que la v1."""

import random
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from tests.v1_oracle import v1
from wattslot.aggregation import Carry, compute
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor, sensor_iri
from wattslot.planning.actual import (
    BATTERY_THRESHOLD_W,
    actual_day,
    battery_segments,
    counter_hourly,
    counter_power,
    hourly_mean,
    labelled_segments,
    pool_segments,
    soc_at_midnight,
    soc_end_of_hour,
    soc_max,
)
from wattslot.planning.plan import POOL
from wattslot.storage.raw import RawStores, Reading

V1 = "forme_horaire_solaire."
PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 10, 16)
MIDNIGHT = datetime.combine(DAY, time(), PARIS)


def utc(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def v1_obs(points: list[tuple[datetime, float]]) -> list[tuple[str, float]]:
    return [(utc(t), v) for t, v in points]


def series(
    rng: random.Random, start: datetime, hours: float, levels: list[float]
) -> list[tuple[datetime, float]]:
    points, moment = [], start + timedelta(seconds=rng.randint(0, 900))
    end = start + timedelta(hours=hours)
    while moment < end:
        points.append(
            (moment, rng.choice(levels) if rng.random() < 0.3 else rng.uniform(*levels[:2]))
        )
        moment += timedelta(seconds=rng.choice([30, 60, 120, 300, 900, 1800, 3600]))
    rng.shuffle(points)  # la v1 trie elle-même ses relevés
    return points


def counter(
    rng: random.Random,
    start: datetime,
    hours: float,
    total: float | None = None,
    noise: bool = True,
) -> list[tuple[datetime, float]]:
    total = rng.uniform(0, 500) if total is None else total
    points, moment = [], start + timedelta(seconds=rng.randint(0, 900))
    end = start + timedelta(hours=hours)
    while moment < end:
        points.append((moment, round(total, 3)))
        moment += timedelta(seconds=rng.choice([30, 60, 300, 900, 3600, 7200]))
        roll = rng.random()
        if roll < 0.02:
            total = 0.0  # remise à zéro
        elif noise and roll < 0.05:
            total = max(0.0, total - rng.uniform(0, 0.01))  # bruit
        else:
            total += rng.uniform(0, 0.8)
    return points


@pytest.mark.parametrize("seed", range(200))
def test_soc_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    points = series(rng, MIDNIGHT, rng.uniform(0.5, 24), [10.0, 100.0, 12.0])
    before = series(rng, MIDNIGHT - timedelta(days=1), 24, [10.0, 100.0])
    if rng.random() < 0.2:
        before = []
    until = rng.choice([None, MIDNIGHT + timedelta(hours=rng.uniform(0, 23.9))])
    if until is not None:
        points = [p for p in points if p[0] < until]
    until_utc = utc(until) if until else None

    assert hourly_mean(points, until, PARIS) == pytest.approx(
        v1(V1 + "_moyenne_horaire_simple", v1_obs(points), until_utc)
    )
    assert soc_end_of_hour(points, until, PARIS) == v1(
        V1 + "_soc_fin_heure", v1_obs(points), until_utc
    )
    expected_max = v1(V1 + "_soc_max_instantane", v1_obs(points))
    assert soc_max(points, PARIS) == expected_max
    assert soc_at_midnight(before, points) == v1(V1 + "_soc_minuit", v1_obs(before), v1_obs(points))


@pytest.mark.parametrize("seed", range(300))
def test_counter_hourly_same_as_v1(seed: int) -> None:
    """Sans bruit, même résultat que la v1 (compteur total, ou quotidien remis à zéro)."""
    rng = random.Random(seed)
    before = counter(rng, MIDNIGHT - timedelta(hours=rng.uniform(1, 24)), 24, noise=False)
    before = [p for p in before if p[0] < MIDNIGHT]
    total = before[-1][1] if before and rng.random() < 0.7 else 0.0
    today = counter(rng, MIDNIGHT, 24, total, noise=False)
    today = [p for p in today if p[0] < MIDNIGHT + timedelta(days=1)]
    if rng.random() < 0.15:
        before = []
    if rng.random() < 0.1:
        today = []

    expected = v1(V1 + "_energie_horaire_compteur", v1_obs(before), v1_obs(today), utc(MIDNIGHT))
    found = counter_hourly(before, today, MIDNIGHT, PARIS)

    if expected is None:
        assert found is None
    else:
        assert found == pytest.approx(expected)


@pytest.mark.parametrize("seed", range(300))
def test_counter_hourly_same_total_as_aggregates(seed: int) -> None:
    """Avec du bruit, le total du jour est celui des agrégats horaires des compteurs."""
    rng = random.Random(seed)
    before = counter(rng, MIDNIGHT - timedelta(hours=rng.uniform(1, 24)), 24)
    before = [p for p in before if p[0] < MIDNIGHT]
    total = max(0.0, before[-1][1] - rng.uniform(0, 0.01)) if before else None
    today = [p for p in counter(rng, MIDNIGHT, 24, total) if p[0] < MIDNIGHT + timedelta(days=1)]

    carry = Carry(*before[-1]) if before else None
    values, _ = compute(Role.ENERGY_PRODUCED, MIDNIGHT, at(24), carry, sorted(today))
    found = counter_hourly(before, today, MIDNIGHT, PARIS)

    assert sum((found or {}).values()) == pytest.approx(values.energy_kwh if values else 0.0)


def test_counter_hourly_ignores_a_small_drop_at_midnight() -> None:
    """Compteur total relu un peu plus bas au matin : rien sur la nuit, pas le cumul entier."""
    before = [(at(-5), 2048.9)]
    today = [(at(7.8), 2048.875), (at(8.5), 2048.92), (at(9), 2049.1)]

    found = counter_hourly(before, today, MIDNIGHT, PARIS) or {}

    assert min(found) == 7  # la hausse de 7 h 48 à 8 h 30
    assert sum(found.values()) == pytest.approx(0.2)


def test_counter_hourly_does_not_count_noise_twice() -> None:
    found = counter_hourly([(at(-1), 10.0)], [(at(9), 9.99), (at(10.5), 10.01)], MIDNIGHT, PARIS)

    assert sum((found or {}).values()) == pytest.approx(0.01)


def test_counter_hourly_daily_counter_reset_at_midnight() -> None:
    found = counter_hourly([(at(-4), 5.2)], [(at(8), 0.1), (at(9), 0.4)], MIDNIGHT, PARIS)

    assert sum((found or {}).values()) == pytest.approx(0.4)


def test_counter_hourly_ignores_a_long_phantom_index_excursion() -> None:
    """Redémarrage de HA : le compteur rapporte un index faux (haut) de 13 h à 15 h, puis
    revient à son index réel. Aucune heure impossible : le filtre qualité n'écarte rien, pas de
    trou dans les courbes (l'énergie du retour est répartie depuis le dernier relevé retenu)."""
    before = [(at(-0.5), 2000.0)]
    today = [(at(12 + 5 * i / 60), 2000 + 0.05 * i) for i in range(13)]  # 12 h - 13 h
    today += [
        (at(13.17), 4000.0),  # saut d'index à 13 h 10
        (at(13.5), 4000.1),
        (at(14.5), 4000.2),
        (at(15.0), 2000.9),  # retour à l'index réel à 15 h
        (at(15.5), 2001.0),
    ]

    found = counter_hourly(before, today, MIDNIGHT, PARIS) or {}

    assert {12, 13, 14, 15} <= set(found)
    assert all(value < 1.0 for value in found.values())  # aucune heure géante


def test_counter_hourly_ignores_a_phantom_high_reading_at_a_restart() -> None:
    """Redémarrage de Home Assistant : le compteur rapporte un index fantôme haut un instant,
    puis revient à son index. L'heure du redémarrage garde sa vraie valeur, pas un pic
    impossible (écarté ensuite par le filtre qualité : trou dans les courbes)."""
    before = [(at(-0.5), 2000.0)]
    today = [(at(12 + 5 * i / 60), 2000 + 0.05 * i) for i in range(13)]  # 12 h - 13 h
    today += [(at(13.17), 5000.65), (at(13.33), 2000.7), (at(13.5), 2000.8)]  # pic à 13 h 10

    found = counter_hourly(before, today, MIDNIGHT, PARIS) or {}

    assert found[13] == pytest.approx(0.25, abs=0.1)  # la vraie hausse de l'heure, pas ~5000 kWh
    assert sum(found.values()) == pytest.approx(0.8)


def as_v1_segments(
    found: list[tuple[datetime, datetime, str, float]], key: str
) -> list[dict[str, Any]]:
    return [
        {
            "debut_iso": b.astimezone(PARIS).isoformat(),
            "fin_iso": e.astimezone(PARIS).isoformat(),
            key: name,
            "energie_kwh": round(abs(energy), 3),
        }
        for b, e, name, energy in found
    ]


@pytest.mark.parametrize("seed", range(300))
def test_battery_segments_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    power = series(rng, MIDNIGHT, 24, [-2500.0, 2500.0, 0.0, 29.9, -30.0, 30.0])
    until = rng.choice([None, max(t for t, _ in power) + timedelta(minutes=rng.randint(0, 90))])

    def action(watts: float) -> str | None:
        if watts >= BATTERY_THRESHOLD_W:
            return "decharge"
        return "charge" if watts <= -BATTERY_THRESHOLD_W else None

    expected = v1(V1 + "_segments_batterie_reelle", v1_obs(power), utc(until) if until else None)
    assert as_v1_segments(labelled_segments(power, until, action), "action") == expected


@pytest.mark.parametrize("seed", range(300))
def test_pool_segments_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    power = series(rng, MIDNIGHT, 24, [0.0, 600.0, 130.0, 415.0, 19.9, 20.0, 272.5])
    until = rng.choice([None, max(t for t, _ in power) + timedelta(minutes=rng.randint(0, 90))])

    expected = v1(V1 + "_segments_piscine_reelle", v1_obs(power), utc(until) if until else None)
    assert pool_segments(power, until, PARIS) == expected


def test_counter_power_holds_the_rise_between_readings() -> None:
    t0 = MIDNIGHT + timedelta(hours=10)
    points = [(t0, 10.0), (t0 + timedelta(minutes=30), 10.5), (t0 + timedelta(hours=2), 10.5)]
    assert counter_power(points) == [
        (t0, 1000.0),
        (t0 + timedelta(minutes=30), 0.0),
        (t0 + timedelta(hours=2), 0.0),
    ]


# --- Bout en bout sur le brut ------------------------------------------------------------------

SENSORS = {
    "solar": (DeviceKind.SOLAR, [("sensor.pv_energy", Role.ENERGY_PRODUCED)]),
    "grid": (
        DeviceKind.GRID,
        [
            ("sensor.import_hp", Role.ENERGY_IMPORTED),
            ("sensor.import_hc", Role.ENERGY_IMPORTED),
            ("sensor.export", Role.ENERGY_EXPORTED),
        ],
    ),
    "battery": (
        DeviceKind.BATTERY,
        [
            ("sensor.bat_in", Role.ENERGY_CHARGED),
            ("sensor.bat_out", Role.ENERGY_DISCHARGED),
            ("sensor.soc", Role.STATE_OF_CHARGE),
        ],
    ),
    "pool": (DeviceKind.POOL_PUMP, [("sensor.pool_power", Role.POWER_CONSUMED)]),
}
MODEL = HomeModel(
    devices=[
        HomeDevice(
            key=key,
            kind=kind,
            name=key,
            sensors=[HomeSensor(entity_id=e, role=r) for e, r in sensors],
        )
        for key, (kind, sensors) in SENSORS.items()
    ]
)


def at(hour: float) -> datetime:
    return MIDNIGHT + timedelta(hours=hour)


def reading(device: str, entity_id: str, value: float, moment: datetime) -> Reading:
    return Reading(entity_id, sensor_iri(device, entity_id), value, moment.astimezone(UTC))


def test_actual_day_from_raw_readings(tmp_path: Path) -> None:
    raw = RawStores(tmp_path, "Europe/Paris")
    readings = [
        reading("solar", "sensor.pv_energy", 100.0, at(-3)),
        reading("solar", "sensor.pv_energy", 101.0, at(10)),
        reading("solar", "sensor.pv_energy", 103.0, at(12)),
        reading("grid", "sensor.import_hp", 50.0, at(-1)),
        reading("grid", "sensor.import_hp", 50.4, at(8)),
        reading("grid", "sensor.import_hc", 20.0, at(-1)),
        reading("grid", "sensor.import_hc", 20.2, at(2)),
        reading("grid", "sensor.export", 5.0, at(-1)),
        reading("grid", "sensor.export", 5.5, at(12)),
        reading("battery", "sensor.bat_in", 7.0, at(-5)),
        reading("battery", "sensor.bat_in", 7.0, at(11)),
        reading("battery", "sensor.bat_in", 8.0, at(12)),
        reading("battery", "sensor.bat_out", 3.0, at(-5)),
        reading("battery", "sensor.bat_out", 3.6, at(20)),
        reading("battery", "sensor.soc", 40.0, at(-0.5)),
        reading("battery", "sensor.soc", 60.0, at(11.5)),
        reading("battery", "sensor.soc", 90.0, at(12)),
        reading("pool", "sensor.pool_power", 0.0, at(9)),
        reading("pool", "sensor.pool_power", 420.0, at(10)),
        reading("pool", "sensor.pool_power", 140.0, at(11)),
        reading("pool", "sensor.pool_power", 0.0, at(12)),
    ]
    raw.write(readings)

    found: dict[str, Any] = actual_day(MODEL, raw, DAY, at(12.5))

    assert found["soc_pct_minuit"] == 40.0
    assert found["soc_pct_fin_heure"][11] == 60.0 and found["soc_pct_fin_heure"][12] == 90.0
    assert found["soc_max_reel"]["pct"] == 90.0
    assert sum(found["production_reelle_horaire"].values()) == pytest.approx(3.0)
    assert sum(found["reseau_reel_soutire_horaire"].values()) == pytest.approx(0.6)
    assert found["reseau_reel_injecte_horaire"][11] == pytest.approx(0.5 / 12)
    battery = found["batterie_reelle_segments"]
    assert [(s["action"], s["energie_kwh"]) for s in battery] == [("charge", 1.0)]
    assert battery[0]["debut_iso"] == at(11).isoformat()
    pool = found["equipements_reels_horaire"][POOL]
    assert [(s["mode"], s["energie_kwh"]) for s in pool] == [("eco", 0.42), ("silence", 0.14)]
    consumption = found["consommation_reelle_horaire"]
    assert sum(consumption.values()) == pytest.approx(3.0 + 0.6 - 0.5 - 1.0)
    assert found["heure_maj_iso"] == at(12.5).isoformat() and found["manuel"] is False

    # Journée passée : bornée à minuit le lendemain ; la décharge de 20 h y figure.
    whole = actual_day(MODEL, raw, DAY, at(30))
    assert whole["heure_maj_iso"] == at(24).isoformat()
    assert [s["action"] for s in whole["batterie_reelle_segments"]] == ["charge"]


def test_actual_day_production_zero_after_sunset(tmp_path: Path) -> None:
    """L'onduleur se tait la nuit : les heures couvertes par les autres compteurs sans relevé de
    production comptent 0 kWh - la courbe mesurée descend au coucher du soleil au lieu de
    s'arrêter à la fin de la production."""
    raw = RawStores(tmp_path, "Europe/Paris")
    raw.write(
        [
            reading("solar", "sensor.pv_energy", 100.0, at(-1)),
            reading("solar", "sensor.pv_energy", 102.0, at(12)),
            reading("solar", "sensor.pv_energy", 104.0, at(17)),
            reading("grid", "sensor.import_hp", 50.0, at(-1)),
            reading("grid", "sensor.import_hp", 50.3, at(18)),
            reading("grid", "sensor.import_hp", 50.6, at(19.25)),
        ]
    )

    found: dict[str, Any] = actual_day(MODEL, raw, DAY, at(19.5))

    production = found["production_reelle_horaire"]
    assert set(production) == set(range(20))
    assert sum(production.values()) == pytest.approx(4.0)
    assert production[18] == 0.0 and production[19] == 0.0


def test_actual_day_two_solar_installations(tmp_path: Path) -> None:
    """Deux installations : un compteur total relu un peu plus bas au matin (micro-onduleur qui
    se réveille) et un compteur quotidien remis à zéro. Seule la production du jour compte."""
    model = HomeModel(
        devices=[
            HomeDevice(
                key=key,
                kind=DeviceKind.SOLAR,
                name=key,
                sensors=[HomeSensor(entity_id=entity_id, role=Role.ENERGY_PRODUCED)],
            )
            for key, entity_id in (("terrasse", "sensor.yieldtotal"), ("cabanon", "sensor.daily"))
        ]
    )
    raw = RawStores(tmp_path, "Europe/Paris")
    raw.write(
        [
            reading("terrasse", "sensor.yieldtotal", 2048.4, at(-7)),
            reading("terrasse", "sensor.yieldtotal", 2048.9, at(-6)),
            reading("terrasse", "sensor.yieldtotal", 2048.875, at(7.8)),
            reading("terrasse", "sensor.yieldtotal", 2049.0, at(9)),
            reading("terrasse", "sensor.yieldtotal", 2050.0, at(12)),
            reading("cabanon", "sensor.daily", 1.8, at(-6)),
            reading("cabanon", "sensor.daily", 0.0, at(7.8)),
            reading("cabanon", "sensor.daily", 0.5, at(12)),
        ]
    )

    found: dict[str, Any] = actual_day(model, raw, DAY, at(12.5))

    production = found["production_reelle_horaire"]
    assert all(production.get(h, 0.0) == 0.0 for h in range(7))
    assert sum(production.values()) == pytest.approx(1.1 + 0.5)


class _StatisticReader:
    """Agrégats horaires d'une statistique externe, reçus jusqu'à une heure donnée."""

    def __init__(self, entity_id: str, hours: dict[int, float]) -> None:
        self.entity_id, self.hours = entity_id, hours

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Any]:
        from wattslot.aggregation import Aggregate

        if entity_id != self.entity_id:
            return []
        found = [
            Aggregate(entity_id=entity_id, period=period, start=at(hour), energy_kwh=kwh)
            for hour, kwh in self.hours.items()
        ]
        return [a for a in found if start <= a.start < end]


def test_actual_day_reads_an_external_statistic_and_skips_hours_not_yet_received(
    tmp_path: Path,
) -> None:
    """Soutirage donné par une statistique externe (« linky:… », issue #224) : ses heures
    viennent des agrégats repris de HA ; une heure pas encore reçue n'est pas une consommation
    réduite à la production, elle est écartée."""
    model = HomeModel(
        devices=[
            HomeDevice(
                key="solar",
                kind=DeviceKind.SOLAR,
                name="solar",
                sensors=[HomeSensor(entity_id="sensor.pv_energy", role=Role.ENERGY_PRODUCED)],
            ),
            HomeDevice(
                key="grid",
                kind=DeviceKind.GRID,
                name="grid",
                sensors=[HomeSensor(entity_id="linky:import", role=Role.ENERGY_IMPORTED)],
            ),
        ]
    )
    raw = RawStores(tmp_path, "Europe/Paris")
    raw.write(
        [
            reading("solar", "sensor.pv_energy", 100.0, at(-1)),
            reading("solar", "sensor.pv_energy", 101.0, at(10)),
            reading("solar", "sensor.pv_energy", 102.0, at(12)),
        ]
    )
    reader = _StatisticReader("linky:import", {hour: 0.5 for hour in range(9)})

    found: dict[str, Any] = actual_day(model, raw, DAY, at(12.5), reader=reader)

    assert found["reseau_reel_soutire_horaire"] == {hour: 0.5 for hour in range(9)}
    consumption = found["consommation_reelle_horaire"]
    assert set(consumption) == set(range(9))  # 9 h à 12 h : soutirage pas encore reçu
    production = found["production_reelle_horaire"]
    assert all(consumption[h] == pytest.approx(production[h] + 0.5) for h in range(9))


def test_the_day_of_the_installation_reads_the_earlier_hours_in_the_history(
    tmp_path: Path,
) -> None:
    """Installation faite le soir : les relevés ne commencent qu'à 18 h 30. La production de la
    journée ne vaut pas 0 kWh pour autant : ses heures d'avant viennent de l'historique repris
    de HA (premier rapport d'une installation réelle, 13/11/2026)."""
    model = HomeModel(
        devices=[
            HomeDevice(
                key="solar",
                kind=DeviceKind.SOLAR,
                name="solar",
                sensors=[HomeSensor(entity_id="sensor.pv_energy", role=Role.ENERGY_PRODUCED)],
            )
        ]
    )
    raw = RawStores(tmp_path, "Europe/Paris")
    raw.write(
        [
            reading("solar", "sensor.pv_energy", 18.0, at(18.5)),
            reading("solar", "sensor.pv_energy", 18.2, at(19.5)),
        ]
    )
    # Historique de HA : 2 kWh par heure de 9 h à 17 h, et l'heure de l'installation (18 h),
    # que les relevés couvrent déjà.
    reader = _StatisticReader("sensor.pv_energy", {hour: 2.0 for hour in range(9, 19)})

    found: dict[str, Any] = actual_day(model, raw, DAY, at(20), reader=reader)
    without: dict[str, Any] = actual_day(model, raw, DAY, at(20))

    production = found["production_reelle_horaire"]
    assert {h: production[h] for h in range(9, 18)} == {h: 2.0 for h in range(9, 18)}
    # L'heure du premier relevé reste celle des relevés : jamais comptée deux fois.
    assert production[18] == pytest.approx(0.1) and production[19] == pytest.approx(0.1)
    assert sum(production.values()) == pytest.approx(18.2)
    # Sans historique repris : comme avant, les seules heures des relevés.
    assert sum(without["production_reelle_horaire"].values()) == pytest.approx(0.2)


def test_a_meter_read_the_day_before_does_not_read_the_history(tmp_path: Path) -> None:
    """Un compteur déjà suivi la veille a tous ses relevés : l'historique ne s'y ajoute pas."""
    model = HomeModel(
        devices=[
            HomeDevice(
                key="solar",
                kind=DeviceKind.SOLAR,
                name="solar",
                sensors=[HomeSensor(entity_id="sensor.pv_energy", role=Role.ENERGY_PRODUCED)],
            )
        ]
    )
    raw = RawStores(tmp_path, "Europe/Paris")
    raw.write(
        [
            reading("solar", "sensor.pv_energy", 100.0, at(-1)),
            reading("solar", "sensor.pv_energy", 100.0, at(10)),
            reading("solar", "sensor.pv_energy", 101.0, at(12)),
        ]
    )
    reader = _StatisticReader("sensor.pv_energy", {hour: 2.0 for hour in range(9)})

    found: dict[str, Any] = actual_day(model, raw, DAY, at(13), reader=reader)

    assert sum(found["production_reelle_horaire"].values()) == pytest.approx(1.0)


def test_the_last_level_of_an_archived_day_is_the_one_of_its_last_hour() -> None:
    """À l'archivage, ``until`` est minuit du lendemain, dont l'heure est 0 : la batterie d'hier
    gardait sa seule valeur de 0 h à 1 h, donnée pour celle de fin de journée (27/12/2026)."""
    points = [(MIDNIGHT + timedelta(hours=h, minutes=30), 50.0 - h) for h in range(0, 23, 2)]
    levels = soc_end_of_hour(points, MIDNIGHT + timedelta(days=1), PARIS)

    assert sorted(levels) == list(range(24))
    assert (levels[0], levels[1], levels[23]) == (50.0, 50.0, 28.0)
    means = hourly_mean(points, MIDNIGHT + timedelta(days=1), PARIS)
    assert (means[0], means[23]) == (50.0, 28.0)


@pytest.mark.parametrize(("day", "hours"), [((2026, 3, 29), 23), ((2026, 10, 25), 25)])
def test_a_day_of_clock_change_ends_with_its_last_level(
    day: tuple[int, int, int], hours: int
) -> None:
    start = datetime(*day, tzinfo=PARIS)
    end = datetime(day[0], day[1], day[2] + 1, tzinfo=PARIS)
    instants = [start.astimezone(UTC) + timedelta(hours=h) for h in range(hours)]
    levels = soc_end_of_hour([(t, float(i)) for i, t in enumerate(instants)], end, PARIS)

    assert (min(levels), max(levels)) == (0, 23)
    assert levels[23] == hours - 1


# --- Batterie : charge et décharge mêlées --------------------------------------------------------


def test_a_charge_cut_by_a_discharge_shares_its_energy() -> None:
    """Charge de 8 h à 14 h, coupée d'une courte décharge : chaque morceau a sa propre énergie, et
    leur somme est la hausse du compteur (le bloc entier s'écrivait sur chacun, 28/12/2026)."""
    charged = [(at(-1), 10.0), (at(8), 10.0)]
    charged += [(at(8 + k / 4), 10.0 + 0.1 * k) for k in range(1, 9)]  # 0,8 kWh jusqu'à 10 h
    charged += [(at(10.5), 10.8)]
    charged += [(at(10.5 + k / 4), 10.8 + 0.08 * k) for k in range(1, 15)]  # 1,12 jusqu'à 14 h
    discharged = [(at(-1), 5.0), (at(10.05), 5.0), (at(10.45), 5.2), (at(14), 5.2)]

    found = battery_segments(charged, discharged, MIDNIGHT, at(15), PARIS)

    charges = [s for s in found if s["action"] == "charge"]
    assert [s["energie_kwh"] for s in charges] == pytest.approx([0.8, 1.12], abs=0.002)
    assert sum(s["energie_kwh"] for s in charges) == pytest.approx(1.92, abs=0.002)
    assert [s["energie_kwh"] for s in found if s["action"] == "decharge"] == [0.2]


def test_a_long_charge_with_a_discharge_inside_is_cut_around_it() -> None:
    charged = [(at(-1), 10.0), *((at(8 + k), 10.0 + 0.5 * k) for k in range(7))]  # 8 h à 14 h
    discharged = [(at(-1), 5.0), (at(10.2), 5.0), (at(10.6), 5.2), (at(14), 5.2)]

    found = battery_segments(charged, discharged, MIDNIGHT, at(15), PARIS)

    charges = [s for s in found if s["action"] == "charge"]
    assert len(charges) == 2
    assert charges[0]["fin_iso"] == at(10.2).isoformat()
    assert charges[1]["debut_iso"] == at(10.6).isoformat()
    assert charges[0]["energie_kwh"] < charges[1]["energie_kwh"]
    assert sum(s["energie_kwh"] for s in charges) == pytest.approx(3.0, abs=0.002)


def test_the_first_step_of_a_charge_is_not_lost() -> None:
    """Hausse relevée des heures après le relevé précédent : sous le seuil de repos une fois
    étalée, elle appartient pourtant à la charge qui commence."""
    charged = [(at(-1), 10.0), (at(9), 10.04), (at(10), 10.54), (at(11), 10.54)]

    found = battery_segments(charged, [], MIDNIGHT, at(12), PARIS)

    assert [s["energie_kwh"] for s in found] == pytest.approx([0.54], abs=0.005)
