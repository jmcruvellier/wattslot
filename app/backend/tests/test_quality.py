"""Qualité des données : limites physiques, anomalies, corrections rangées à part et appliquées
à la lecture des agrégats."""

import asyncio
import threading
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, ClassVar, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from wattslot import configuration, home_model
from wattslot.aggregation import (
    HOUR,
    QUARTER,
    Aggregate,
    Aggregator,
    Values,
    aggregate_nquads,
    graph_iri,
)
from wattslot.battery_settings import BatterySettings
from wattslot.configuration import Behavior, Configuration, DeviceSettings
from wattslot.corrections import Correction, CorrectionStore, Kind, Method, apply
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.ingestion import Ingestor, Target
from wattslot.quality import (
    Anomaly,
    Sensor,
    correct,
    corrected_actual,
    detect,
    house_limit_kwh,
    plausible_actual,
    router,
    scan,
    sensors,
)
from wattslot.solar_panels import PanelArray, SolarPanels
from wattslot.storage.database import MIGRATIONS, open_database
from wattslot.storage.graph import GraphStore
from wattslot.storage.raw import RawStores, Reading
from wattslot.tariff import Tariff

LINKY = "sensor.grid_off_peak"
PLUG = "sensor.plug_energy"


def tariff(kva: float | None) -> Tariff:
    return Tariff(base_eur_kwh=0.2, contract_kva=kva)


HOME = HomeModel(
    devices=[
        HomeDevice(
            key="grid",
            kind=DeviceKind.GRID,
            name="Réseau",
            sensors=[HomeSensor(entity_id=LINKY, role=Role.ENERGY_IMPORTED)],
        ),
        HomeDevice(
            key="fridge",
            kind=DeviceKind.OTHER_LOAD,
            name="Frigo",
            sensors=[
                HomeSensor(entity_id=PLUG, role=Role.ENERGY_CONSUMED),
                HomeSensor(entity_id="sensor.plug_power", role=Role.POWER_CONSUMED),
            ],
        ),
        HomeDevice(
            key="solar",
            kind=DeviceKind.SOLAR,
            name="Panneaux",
            sensors=[HomeSensor(entity_id="sensor.solar_energy", role=Role.ENERGY_PRODUCED)],
        ),
        HomeDevice(
            key="battery",
            kind=DeviceKind.BATTERY,
            name="Batterie",
            capacity_kwh=5.0,
            sensors=[HomeSensor(entity_id="sensor.battery_in", role=Role.ENERGY_CHARGED)],
        ),
    ]
)

SAVED = Configuration(
    devices=[
        DeviceSettings(
            key="solar",
            behavior=Behavior.PRODUCTION,
            panels=SolarPanels(arrays=[PanelArray(kwp=2.0), PanelArray(kwp=1.0)]),
        )
    ],
    tariff=tariff(9),
    battery=BatterySettings(charge_max_w=2000),
)


# --- Limites physiques ------------------------------------------------------------------------


def test_physical_limits_come_from_the_contract_the_panels_and_the_battery() -> None:
    limits = {s.entity_id: round(s.limit_kwh_per_hour, 6) for s in sensors(HOME, SAVED)}

    assert limits == {
        LINKY: 10.8,  # 9 kVA, marge de 20 %
        PLUG: 10.8,  # aucun appareil ne tire plus que la maison
        "sensor.solar_energy": 3.6,  # 3 kWc
        "sensor.battery_in": 2.4,  # 2 000 W
    }  # la puissance n'est pas un compteur : pas de limite


def test_without_a_contract_the_largest_residential_one_is_assumed() -> None:
    found = sensors(HOME, Configuration(tariff=tariff(None)))

    assert next(s for s in found if s.entity_id == LINKY).limit_kwh_per_hour == 36 * 1.2


# --- Détection -------------------------------------------------------------------------------

T0 = datetime(2026, 10, 19, 18, 0, tzinfo=UTC)
GRID = Sensor(LINKY, "grid", Role.ENERGY_IMPORTED, 10.8)


def hourly(*values: float | None, entity_id: str = LINKY) -> list[Aggregate]:
    return [
        Aggregate(
            entity_id=entity_id,
            period=HOUR,
            start=T0 + timedelta(hours=n),
            energy_kwh=value,
        )
        for n, value in enumerate(values)
        if value is not None
    ]


def test_detects_a_spike_a_negative_value_and_a_gap() -> None:
    found = detect(GRID, HOUR, hourly(0.4, 23147.73, -0.01, -0.2, None, None, 0.5))

    assert [(a.kind, a.start, a.energy_kwh, a.missing) for a in found] == [
        (Kind.SPIKE, T0 + timedelta(hours=1), 23147.73, 0),
        (Kind.NEGATIVE, T0 + timedelta(hours=3), -0.2, 0),
        (Kind.GAP, T0 + timedelta(hours=4), None, 2),
    ]
    assert found[0].limit_kwh == 10.8  # -0,01 : l'arrondi de HA, pas un recul
    assert found[0].device == "grid"


def test_quarter_limits_are_a_quarter_of_the_hour() -> None:
    quarters = [
        Aggregate(entity_id=LINKY, period=QUARTER, start=T0, energy_kwh=2.6),
        Aggregate(
            entity_id=LINKY, period=QUARTER, start=T0 + timedelta(minutes=15), energy_kwh=2.8
        ),
    ]

    assert [a.start for a in detect(GRID, QUARTER, quarters)] == [T0 + timedelta(minutes=15)]


# --- Corrections, avec un lecteur simulé -----------------------------------------------------


class FakeReader:
    """Agrégats d'origine en mémoire, corrigés à la lecture comme par ``Aggregator.read``."""

    def __init__(self, store: CorrectionStore, aggregates: list[Aggregate]) -> None:
        self._store = store
        self._aggregates = aggregates

    def read(
        self, entity_id: str, period: str, start: datetime, end: datetime, corrected: bool = True
    ) -> list[Aggregate]:
        found = [
            a
            for a in self._aggregates
            if a.entity_id == entity_id and a.period == period and start <= a.start < end
        ]
        if not corrected:
            return found
        return apply(found, self._store.active(entity_id, period, start, end))


def test_a_spike_is_discarded_once_automatically_and_can_be_undone(tmp_path: Path) -> None:
    store = CorrectionStore(open_database(tmp_path))
    reader = FakeReader(store, hourly(0.4, 23147.73, 0.3))
    window = {HOUR: (T0, T0 + timedelta(hours=3))}

    first = scan(reader, store, HOME, SAVED, window)

    assert first.corrected == 1
    correction = first.anomalies[0].correction
    assert correction is not None
    assert (correction.method, correction.automatic) == (Method.DISCARD, True)
    assert (correction.original_kwh, correction.corrected_kwh) == (23147.73, None)
    # Écartée : un trou dans les lectures, l'origine reste lisible.
    assert [a.energy_kwh for a in reader.read(LINKY, HOUR, T0, T0 + timedelta(hours=3))] == [
        0.4,
        0.3,
    ]
    assert len(reader.read(LINKY, HOUR, T0, T0 + timedelta(hours=3), corrected=False)) == 3
    assert scan(reader, store, HOME, SAVED, window).corrected == 0  # déjà corrigée

    assert store.undo(correction.id)
    again = scan(reader, store, HOME, SAVED, window)
    assert again.corrected == 0  # annulée par l'utilisateur : pas refaite
    assert again.anomalies[0].correction is None
    assert len(reader.read(LINKY, HOUR, T0, T0 + timedelta(hours=3))) == 3
    assert not store.undo(correction.id)


def test_scan_without_automatic_corrections_only_reports(tmp_path: Path) -> None:
    store = CorrectionStore(open_database(tmp_path))
    reader = FakeReader(store, hourly(0.4, 23147.73, 0.3))

    found = scan(reader, store, HOME, SAVED, {HOUR: (T0, T0 + timedelta(hours=3))}, automatic=False)

    assert found.corrected == 0
    assert store.list() == []


def test_an_estimate_is_the_mean_of_the_plausible_neighbours(tmp_path: Path) -> None:
    store = CorrectionStore(open_database(tmp_path))
    reader = FakeReader(store, hourly(0.2, 0.4, 23147.73, 0.6, 40000.0))
    spike = T0 + timedelta(hours=2)

    correction = correct(reader, store, HOME, SAVED, LINKY, HOUR, spike, Method.ESTIMATE)

    assert correction.corrected_kwh == 0.4  # (0,2 + 0,4 + 0,6) / 3 ; l'autre saut écarté
    assert (correction.kind, correction.automatic) == (Kind.SPIKE, False)
    hours = reader.read(LINKY, HOUR, T0, T0 + timedelta(hours=4))
    assert [a.energy_kwh for a in hours] == [0.2, 0.4, 0.4, 0.6]
    # Une nouvelle correction de la même période remplace la précédente.
    replaced = correct(reader, store, HOME, SAVED, LINKY, HOUR, spike, Method.DISCARD)
    assert [c.id for c in store.list()] == [replaced.id]
    assert len(store.list(undone=True)) == 2


def test_a_correction_needs_a_counter_a_value_and_neighbours(tmp_path: Path) -> None:
    store = CorrectionStore(open_database(tmp_path))
    reader = FakeReader(store, hourly(23147.73))

    for entity_id, start, method, code in [
        ("sensor.plug_power", T0, Method.DISCARD, "unknown_sensor"),
        (LINKY, T0 + timedelta(hours=5), Method.DISCARD, "no_value"),
        (LINKY, T0, Method.ESTIMATE, "no_neighbours"),
    ]:
        try:
            correct(reader, store, HOME, SAVED, entity_id, HOUR, start, method)
        except ValueError as error:
            assert str(error) == code
        else:
            raise AssertionError(code)


# --- Cas réel : compteur coupé un instant, compté comme une remise à zéro --------------------


class StubIngestor:
    ready = True
    targets: ClassVar[dict[str, Target]] = {
        LINKY: Target(LINKY, "urn:sensor:linky", Role.ENERGY_IMPORTED),
    }


def _linky(tmp_path: Path) -> tuple[Aggregator, CorrectionStore]:
    """Nuit du 19 au 20/10 : un compteur Linky envoie 0 un instant, puis son index ; relevés
    bruts de trois heures, 0,01 kWh toutes les cinq minutes."""
    graph = GraphStore(tmp_path)
    raw = RawStores(tmp_path, "Europe/Paris")
    iri = StubIngestor.targets[LINKY].sensor_iri
    readings = [
        Reading(LINKY, iri, 23147.0 + 0.01 * n, T0 + timedelta(minutes=5 * n)) for n in range(36)
    ]
    readings.append(Reading(LINKY, iri, 0.0, T0 + timedelta(hours=2, minutes=50, seconds=30)))
    raw.write(sorted(readings, key=lambda r: r.time))
    database = open_database(tmp_path)
    return Aggregator(cast(Ingestor, StubIngestor()), raw, graph, database), CorrectionStore(
        database
    )


def _same_energy(aggregator: Aggregator, end: datetime) -> bool:
    """L'énergie des bilans (``hour_energy``) est celle de ``read``, corrections comprises."""
    full = {
        a.start: a.energy_kwh
        for a in aggregator.read(LINKY, HOUR, T0, end)
        if a.energy_kwh is not None
    }
    return aggregator.hour_energy(LINKY, T0, end) == full


def test_a_meter_dropping_to_zero_is_no_longer_counted(tmp_path: Path) -> None:
    aggregator, store = _linky(tmp_path)
    asyncio.run(aggregator.step(T0 + timedelta(hours=3, minutes=2)))
    end = T0 + timedelta(hours=3)

    hours = [round(a.energy_kwh or 0, 6) for a in aggregator.read(LINKY, HOUR, T0, end)]

    assert hours == [0.11, 0.12, 0.12]  # la première heure part de son premier relevé
    assert _same_energy(aggregator, end)
    assert (
        scan(aggregator, store, HOME, SAVED, {HOUR: (T0, end), QUARTER: (T0, end)}).anomalies == []
    )


def test_an_old_automatic_discard_is_reevaluated_on_the_current_raw_rule(tmp_path: Path) -> None:
    """Une correction automatique « Écarter » posée avec une ancienne règle est recalculée tant
    que le brut existe : la période redevenue plausible devient RAW — plus de trou figé, ni dans
    les agrégats ni dans les courbes du jour."""
    aggregator, store = _linky(tmp_path)
    spike = T0 + timedelta(hours=2)
    zone = ZoneInfo("Europe/Paris")
    target = StubIngestor.targets[LINKY]
    aggregator._graph.add_nquads(
        aggregate_nquads(
            LINKY, target, HOUR, spike, Values(energy_kwh=23147.36), graph_iri(HOUR, spike, zone)
        )
    )
    window = {HOUR: (T0, T0 + timedelta(hours=3))}

    # Posée sans recalcul (règle ancienne) : écartée.
    first = scan(aggregator, store, HOME, SAVED, window)
    assert first.anomalies[0].correction is not None
    assert first.anomalies[0].correction.method is Method.DISCARD
    assert _same_energy(aggregator, T0 + timedelta(hours=3))
    assert aggregator.hour_energy(LINKY, T0, T0 + timedelta(hours=3)) == {}  # écartée

    # Recalculée sur le brut avec la règle actuelle : devenue plausible, remplacée par RAW.
    second = scan(aggregator, store, HOME, SAVED, window, recompute=aggregator.recompute)
    correction = second.anomalies[0].correction
    assert second.corrected == 1
    assert correction is not None and correction.method is Method.RAW
    assert correction.corrected_kwh == pytest.approx(0.12)
    assert _same_energy(aggregator, T0 + timedelta(hours=3))
    # Stable au tour suivant (plus réévaluée une fois à la bonne valeur).
    assert (
        scan(aggregator, store, HOME, SAVED, window, recompute=aggregator.recompute).corrected == 0
    )
    # L'agrégat est lu corrigé…
    assert [
        a.energy_kwh for a in aggregator.read(LINKY, HOUR, spike, spike + timedelta(hours=1))
    ] == [pytest.approx(0.12)]
    # …et la courbe du jour ne perd pas l'heure.
    content = {
        "date_cible": T0.date(),
        "donnees_reelles_cache": {"reseau_reel_soutire_horaire": {2: 0.12}},
    }
    healed = corrected_actual(content, store.list(), HOME, zone, house_limit_kwh(HOME, SAVED))
    assert healed["donnees_reelles_cache"]["reseau_reel_soutire_horaire"][2] == pytest.approx(0.12)


def test_a_spike_counted_by_the_old_rule_is_recomputed_on_the_raw_readings(tmp_path: Path) -> None:
    """Heure déjà agrégée avec l'ancienne règle (tout l'index compté) : tant que le brut existe,
    la correction automatique la recalcule au lieu de l'écarter."""
    aggregator, store = _linky(tmp_path)
    spike = T0 + timedelta(hours=2)
    zone = ZoneInfo("Europe/Paris")
    target = StubIngestor.targets[LINKY]
    aggregator._graph.add_nquads(
        aggregate_nquads(
            LINKY, target, HOUR, spike, Values(energy_kwh=23147.36), graph_iri(HOUR, spike, zone)
        )
    )

    found = scan(
        aggregator,
        store,
        HOME,
        SAVED,
        {HOUR: (T0, T0 + timedelta(hours=3))},
        recompute=aggregator.recompute,
    )

    [anomaly] = found.anomalies
    assert anomaly.correction is not None
    assert anomaly.correction.method is Method.RAW
    assert anomaly.correction.corrected_kwh == pytest.approx(0.12)
    assert [
        a.energy_kwh for a in aggregator.read(LINKY, HOUR, spike, spike + timedelta(hours=1))
    ] == [pytest.approx(0.12)]
    # Sans brut (au-delà de sa conservation), rien à recalculer.
    assert aggregator.recompute(LINKY, HOUR, T0 - timedelta(days=5)) is None


# --- Routes ----------------------------------------------------------------------------------


def test_routes_scan_correct_list_and_undo(tmp_path: Path) -> None:
    graph = GraphStore(tmp_path)
    home_model.save(graph, HOME)
    configuration.save(graph, SAVED)
    database = open_database(tmp_path)
    store = CorrectionStore(database)
    app = FastAPI()
    app.include_router(router)
    app.state.graph = graph
    app.state.database = database
    app.state.aggregator = FakeReader(store, hourly(0.4, 23147.73, 0.3, 0.5))
    app.state.quality = None

    with TestClient(app) as api:
        scanned = api.post(
            "/api/quality/scan",
            json={"start": T0.isoformat(), "end": (T0 + timedelta(hours=4)).isoformat()},
        )
        assert scanned.status_code == 200
        assert scanned.json()["corrected"] == 1
        [anomaly] = scanned.json()["anomalies"]
        assert (anomaly["kind"], anomaly["device"]) == ("spike", "grid")

        estimated = api.post(
            "/api/quality/corrections",
            json={
                "entity_id": LINKY,
                "period": HOUR,
                "start": anomaly["start"],
                "method": "estimate",
            },
        )
        assert estimated.status_code == 201
        assert estimated.json()["corrected_kwh"] == 0.4

        listed = api.get("/api/quality/corrections").json()
        assert [c["method"] for c in listed] == ["estimate"]
        assert len(api.get("/api/quality/corrections?undone=true").json()) == 2

        assert api.delete(f"/api/quality/corrections/{listed[0]['id']}").status_code == 204
        assert api.delete(f"/api/quality/corrections/{listed[0]['id']}").status_code == 404
        refused = api.post(
            "/api/quality/corrections",
            json={
                "entity_id": "sensor.unknown",
                "period": HOUR,
                "start": T0.isoformat(),
                "method": "discard",
            },
        )
        assert (refused.status_code, refused.json()["detail"]) == (422, "unknown_sensor")
        naive = api.post(
            "/api/quality/scan", json={"start": "2026-10-19T00:00:00", "end": "2026-10-20T00:00:00"}
        )
        assert naive.status_code == 422
        assert api.get("/api/quality/status").json()["running"] is False


# --- Vues du jour --------------------------------------------------------------------------


def test_house_limit_adds_the_grid_the_panels_and_the_battery() -> None:
    # 9 kVA + 3 kWc + 2,5 kW de décharge (0,5 C de 5 kWh), marge de 20 %.
    assert round(house_limit_kwh(HOME, SAVED), 6) == round((9 + 3 + 2.5) * 1.2, 6)


def test_impossible_hourly_measurements_are_set_aside() -> None:
    content: dict[str, Any] = {
        "planning": [],
        "donnees_reelles_cache": {
            "reseau_reel_soutire_horaire": {"0": 64073.34, "1": 0.4},
            "production_reelle_horaire": {"12": 1.2, "13": -3.0},
            "soc_pct_reel": {"0": 50},
        },
    }

    cleaned, discarded = plausible_actual(content, 20.0)

    assert discarded == [0, 13]
    assert cleaned["donnees_reelles_cache"]["reseau_reel_soutire_horaire"] == {"1": 0.4}
    assert cleaned["donnees_reelles_cache"]["production_reelle_horaire"] == {"12": 1.2}
    assert cleaned["donnees_reelles_cache"]["soc_pct_reel"] == {"0": 50}  # pas une énergie
    assert content["donnees_reelles_cache"]["reseau_reel_soutire_horaire"]["0"] == 64073.34
    assert plausible_actual({"planning": []}, 20.0) == ({"planning": []}, [])


PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 10, 24)
H9 = datetime(2026, 10, 24, 9, tzinfo=PARIS)


def correction_of(
    entity_id: str,
    start: datetime,
    original: float | None,
    corrected: float | None,
    method: Method = Method.ESTIMATE,
    period: str = HOUR,
) -> Correction:
    return Correction(
        id=1,
        entity_id=entity_id,
        period=period,
        start=start,
        kind=Kind.SPIKE,
        method=method,
        original_kwh=original,
        corrected_kwh=corrected,
        automatic=False,
        created_at=start,
        undone_at=None,
    )


def test_estimated_corrections_fill_the_hole_of_the_day_curves() -> None:
    """« Estimer » ou « Recalculer depuis le brut » (Ma maison, onglet Données) : la mesure du
    plan suit la correction - le trou des courbes se comble, la consommation calculée suit et
    le message « Mesure impossible écartée » disparaît (plus rien d'impossible à écarter)."""
    content: dict[str, Any] = {
        "date_cible": "2026-10-24",
        "donnees_reelles_cache": {
            "production_reelle_horaire": {8: 0.8, 9: 45.0, 10: 1.2},
            "consommation_reelle_horaire": {8: 1.0, 9: 45.5, 10: 1.4},
            "reseau_reel_soutire_horaire": {8: 0.2, 9: 0.5, 10: 0.2},
        },
    }
    fixed = correction_of("sensor.solar_energy", H9, 45.0, 1.1)

    corrected = corrected_actual(content, [fixed], HOME, PARIS, 20.0)
    cleaned, discarded = plausible_actual(corrected, 20.0)

    assert discarded == []
    cache = cleaned["donnees_reelles_cache"]
    assert cache["production_reelle_horaire"][9] == 1.1
    assert cache["consommation_reelle_horaire"][9] == 1.6  # 45,5 - 45 + 1,1
    assert cache["reseau_reel_soutire_horaire"][9] == 0.5  # pas touchée
    # Le plan gardé n'est pas modifié : la correction s'applique à la lecture, comme les autres.
    assert content["donnees_reelles_cache"]["production_reelle_horaire"][9] == 45.0


def test_estimated_corrections_fill_hours_the_sensor_never_sent() -> None:
    """Un capteur muet une heure (« Trou » de Données) : « Estimer » ajoute l'heure à la mesure
    du plan, la consommation calculée suit."""
    content: dict[str, Any] = {
        "date_cible": DAY,
        "donnees_reelles_cache": {
            "production_reelle_horaire": {8: 0.8, 10: 1.2},
            "consommation_reelle_horaire": {9: 0.5},  # calculée sans la production muette
            "reseau_reel_soutire_horaire": {9: 0.5},
        },
    }
    filled = correction_of("sensor.solar_energy", H9, None, 1.1)

    cache = corrected_actual(content, [filled], HOME, PARIS, 20.0)["donnees_reelles_cache"]

    assert cache["production_reelle_horaire"][9] == 1.1
    assert cache["consommation_reelle_horaire"][9] == 1.6  # 0,5 + 1,1


def test_discarded_corrections_keep_the_hole() -> None:
    """« Écarter » : l'heure disparaît de la mesure (un trou, pas un zéro) quand il ne reste
    rien d'autre, et la consommation suit."""
    content: dict[str, Any] = {
        "date_cible": DAY,
        "donnees_reelles_cache": {
            "production_reelle_horaire": {9: 45.0},
            "consommation_reelle_horaire": {9: 45.0},
        },
    }
    aside = correction_of("sensor.solar_energy", H9, 45.0, None, Method.DISCARD)

    corrected = corrected_actual(content, [aside], HOME, PARIS, 20.0)
    cleaned, discarded = plausible_actual(corrected, 20.0)

    assert discarded == []
    cache = cleaned["donnees_reelles_cache"]
    assert 9 not in cache["production_reelle_horaire"]
    assert 9 not in cache["consommation_reelle_horaire"]


def test_corrections_outside_the_day_curves_are_ignored() -> None:
    """Un quart d'heure (les vues du jour sont horaires), un capteur sans série du jour
    (compteur d'équipement), un autre jour : rien ne bouge. Un compteur de batterie ne touche
    que la consommation calculée (ici : moins de charge, plus de consommation)."""
    content: dict[str, Any] = {
        "date_cible": DAY,
        "donnees_reelles_cache": {
            "production_reelle_horaire": {9: 45.0},
            "consommation_reelle_horaire": {9: 45.2},
        },
    }
    quarters = correction_of("sensor.solar_energy", H9, 45.0, 1.1, period=QUARTER)
    other_day = correction_of("sensor.solar_energy", H9 + timedelta(days=1), 1.0, 2.0)
    battery = correction_of("sensor.battery_in", H9, 1.0, 0.5)
    plug = correction_of(PLUG, H9, 0.2, 0.1)

    cache = corrected_actual(content, [quarters, other_day, battery, plug], HOME, PARIS, 100.0)[
        "donnees_reelles_cache"
    ]

    assert cache["production_reelle_horaire"] == {9: 45.0}
    assert cache["consommation_reelle_horaire"] == {9: 45.7}  # 45,2 + (1,0 - 0,5)


def test_estimated_corrections_replace_a_worse_captured_measure() -> None:
    """Le plan capture la mesure à sa façon : la valeur captée peut être pire que la valeur
    d'origine de la correction (constat du 24/10/2026 : 101 kWh captés à 9 h pour 45 kWh dans
    l'agrégat corrigé). Le décalage laisserait la mesure impossible : la valeur corrigée
    remplace la mesure de l'heure, la consommation est refaite à partir des séries corrigées."""
    content: dict[str, Any] = {
        "date_cible": DAY,
        "donnees_reelles_cache": {
            "production_reelle_horaire": {9: 101.0},
            "consommation_reelle_horaire": {9: 101.2},
            "reseau_reel_soutire_horaire": {9: 0.2},
        },
    }
    fixed = correction_of("sensor.solar_energy", H9, 45.0, 0.05)

    corrected = corrected_actual(content, [fixed], HOME, PARIS, 20.0)
    cleaned, discarded = plausible_actual(corrected, 20.0)

    assert discarded == []
    cache = cleaned["donnees_reelles_cache"]
    assert cache["production_reelle_horaire"][9] == 0.05
    assert cache["consommation_reelle_horaire"][9] == 0.25  # refaite : 0,05 + 0,2
    assert cache["reseau_reel_soutire_horaire"][9] == 0.2  # pas touchée


def test_two_meters_of_a_role_are_corrected_each_with_its_own_shift() -> None:
    """Deux compteurs d'un même rôle (heures creuses et pleines d'un Linky) : la première
    correction laisse la mesure de l'autre, la deuxième retire l'heure entière."""
    home = HomeModel(
        devices=[
            HomeDevice(
                key="grid",
                kind=DeviceKind.GRID,
                name="Réseau",
                sensors=[
                    HomeSensor(entity_id="sensor.linky_hp", role=Role.ENERGY_IMPORTED),
                    HomeSensor(entity_id="sensor.linky_hc", role=Role.ENERGY_IMPORTED),
                ],
            )
        ]
    )
    content: dict[str, Any] = {
        "date_cible": DAY,
        "donnees_reelles_cache": {
            "reseau_reel_soutire_horaire": {9: 40933.63},
            "consommation_reelle_horaire": {9: 40933.63},
        },
    }
    hp = correction_of("sensor.linky_hp", H9, 40933.23, None, Method.DISCARD)
    hc = correction_of("sensor.linky_hc", H9, 0.4, None, Method.DISCARD)

    one = corrected_actual(content, [hp], home, PARIS, 20.0)["donnees_reelles_cache"]
    both = corrected_actual(content, [hp, hc], home, PARIS, 20.0)["donnees_reelles_cache"]

    assert one["reseau_reel_soutire_horaire"] == {9: 0.4}
    assert one["consommation_reelle_horaire"] == {9: 0.4}
    assert both["reseau_reel_soutire_horaire"] == {}
    assert both["consommation_reelle_horaire"] == {}


def test_rounding_corrections_of_the_old_threshold_are_undone_by_the_migration(
    tmp_path: Path,
) -> None:
    """Migration du seuil (16) : les corrections automatiques de -0,01 kWh sont annulées, pas
    les autres."""
    database = open_database(tmp_path)
    store = CorrectionStore(database)
    for hour, (value, automatic) in enumerate([(-0.01, True), (-0.54, True), (-0.01, False)]):
        anomaly = Anomaly(
            entity_id=LINKY,
            device="grid",
            period=HOUR,
            start=T0 + timedelta(hours=hour),
            kind=Kind.NEGATIVE,
            energy_kwh=value,
        )
        store.add(anomaly, Method.DISCARD, None, automatic=automatic)
    # La migration du seuil elle-même, rejouée sur ces corrections.
    threshold = next(m for m in MIGRATIONS if "UPDATE quality_corrections" in m)
    with database:
        database.execute(threshold)

    assert sorted((c.original_kwh, c.automatic) for c in store.list()) == [
        (-0.54, True),
        (-0.01, False),  # faite à la main : gardée
    ]


def test_corrections_are_read_from_several_threads_at_once(tmp_path: Path) -> None:
    """Les vues, le calcul et la surveillance lisent les corrections en même temps : chaque fil a
    sa propre connexion (la connexion partagée échouait sous Linux : « bad parameter or other API
    misuse »), et une correction écrite par l'un se lit dans les autres."""
    database = open_database(tmp_path)
    store = CorrectionStore(database)
    anomaly = Anomaly(
        entity_id=LINKY, device="grid", period=HOUR, start=T0, kind=Kind.SPIKE, energy_kwh=40918.0
    )
    store.add(anomaly, Method.DISCARD, None, automatic=True)
    seen: list[object] = []
    errors: list[Exception] = []

    def read() -> None:
        try:
            for _ in range(50):
                assert T0 in store.active(LINKY, HOUR, T0, T0 + timedelta(hours=1))
            seen.append(store._database)
        except Exception as error:  # noqa: BLE001 — relevée par l'assertion du test
            errors.append(error)

    threads = [threading.Thread(target=read) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    assert len({id(connection) for connection in seen}) == 6  # une connexion par fil
    assert store._database is not database  # pas la connexion partagée de l'application
