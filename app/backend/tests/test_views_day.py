"""Vues des jours (lot 5.1) : mêmes nombres que le dashboard de la v1 d'origine (résultats figés),
sur les 13 journées types, avec et sans données réelles."""

from dataclasses import replace
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.v1_oracle import STATES, load, v1
from wattslot import home_model
from wattslot.aggregation import HOUR
from wattslot.battery_settings import BatterySettings
from wattslot.corrections import CorrectionStore, Kind, Method
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.main import create_app
from wattslot.planning.appliances import Cycle
from wattslot.planning.journal import _encode
from wattslot.planning.store import PlanStore
from wattslot.quality import Anomaly
from wattslot.storage.database import open_database
from wattslot.tariff import PriceBand, Tariff, TariffKind
from wattslot.unmetered import AnnouncedRun
from wattslot.views import display
from wattslot.views.banners import Indicators
from wattslot.views.day import build_day, whole_day
from wattslot.views.display import Context

IDS = [p.stem for p in STATES]
PARIS = ZoneInfo("Europe/Paris")
# Réglages de la v1 : plancher de 12 %, plage active de 6 h à 24 h, vitesses de la filtration.
V1_CONTEXT = Context(
    zone=PARIS, battery=BatterySettings(floor_percent=12, active_from_hour=6, active_to_hour=24)
)


def state_of(path: Path) -> dict[str, Any]:
    entree, sortie = load(path)
    return {**entree, **sortie}


def actual_of(state: dict[str, Any], hour: int = 14) -> dict[str, Any]:
    """Données réelles plausibles jusqu'à ``hour`` h 20 : production 10 % au-dessus de la
    prévision, SoC 3 points au-dessus du plan, premier cycle prévu lancé 30 min en retard et
    encore en cours."""
    day = state["date_cible"]
    now = datetime.combine(day, datetime.min.time(), PARIS) + timedelta(hours=hour, minutes=20)
    production = state.get("production_solaire_horaire") or {}
    battery = display.find_item(state["planning"], "Batterie")
    capacity = state.get("capacite_batterie_kwh") or 1.0
    soc = (
        {
            h: min(100.0, battery["soc_horaire_kwh"].get(h, 0) / capacity * 100 + 3)
            for h in range(hour + 1)
        }
        if battery
        else {}
    )
    segments: dict[str, list[dict[str, Any]]] = {}
    cycle = next(
        (i for i in state["planning"] if "heure_debut" in i and i["equipement"] != "Batterie"),
        None,
    )
    if cycle is not None and cycle["heure_debut"] < hour:
        start = datetime.combine(day, datetime.min.time(), PARIS) + timedelta(
            minutes=cycle.get("debut_min", cycle["heure_debut"] * 60) + 30
        )
        segments[cycle["equipement"]] = [
            {
                "debut_iso": start.isoformat(),
                "fin_iso": now.isoformat(),
                "energie_kwh": round(cycle.get("energie_kwh", 1.0) * 0.6, 3),
                "en_cours": True,
            }
        ]
    return {
        "heure_maj_iso": now.isoformat(),
        "production_reelle_horaire": {h: production.get(h, 0) * 1.1 for h in range(hour)},
        "soc_pct_fin_heure": soc,
        "equipements_reels_horaire": segments,
    }


@pytest.mark.parametrize("with_actual", [False, True], ids=["prévu", "réel"])
@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_series_and_summary_are_those_of_the_v1(path: Path, with_actual: bool) -> None:
    state = state_of(path)
    actual = actual_of(state) if with_actual else None
    view = build_day({**state, "donnees_reelles_cache": actual}, "today", V1_CONTEXT)

    soc, production, baseline, planned = v1("dashboard._courbe_soc_affichee", state, actual)
    assert [h.production_kwh for h in view.hours] == production
    for h in range(24):
        point = view.hours[h]
        assert point.consumption_kwh == pytest.approx(
            round(baseline.get(h, 0) + planned.get(h, 0), 3), abs=1e-9
        )
        if point.soc_percent is not None:
            assert point.soc_percent == pytest.approx(soc[h], abs=1e-9)
        exchange = -round(state.get("residu_reseau_horaire", {}).get(h, 0), 3)
        assert point.grid_import_kwh == round(max(exchange, 0), 3)
        assert point.grid_export_kwh == round(max(-exchange, 0), 3)

    expected = v1("dashboard._resume_journee", state, soc)
    # Totaux arrondis au Wh : la somme des flottants de Python 3.12 (compensée) peut changer le
    # dernier chiffre par rapport aux résultats figés de la v1, calculés en 3.11.
    assert view.summary.model_dump(exclude={"consumption_kwh"}) == pytest.approx(
        {
            "soc_end_kwh": expected["soc_final_kwh"],
            "soc_end_percent": expected["soc_final_pct"],
            "soc_max_kwh": expected["soc_max_kwh"],
            "soc_max_percent": expected["soc_max_pct"],
            "soc_max_hour": expected["heure_soc_max"],
            "charge_kwh": expected["charge_total"],
            "discharge_kwh": expected["decharge_total"],
            "grid_import_kwh": expected["soutire_total"],
            "grid_export_kwh": expected["injecte_total"],
            "production_kwh": expected["production_totale"],
        },
        abs=1.001e-3,
    )
    recalculated = v1("dashboard._production_recalee", production, actual)
    assert view.production_recalculated_kwh == (
        pytest.approx(recalculated) if recalculated is not None else None
    )
    assert (
        display.initial_forecast_summary(state)["soc_end_kwh"]
        == (v1("dashboard.resume_prevision_initiale", state)["soc_final_kwh"])
    )


def test_a_home_without_battery_shows_no_battery() -> None:
    """Le calcul garde une ligne « Batterie » de 0 kWh sans batterie : ni capacité, ni plancher,
    ni ligne « Batterie » dans le texte du plan (essai d'installation du 21/10/2026)."""
    state = {**state_of(STATES[0]), "capacite_batterie_kwh": 0}

    view = build_day(state, "today", V1_CONTEXT)

    assert view.battery_capacity_kwh is None and view.battery_floor_percent is None
    assert view.recommendation is not None and "Batterie" not in view.recommendation
    with_battery = build_day(state_of(STATES[0]), "today", V1_CONTEXT)
    assert with_battery.battery_capacity_kwh and "Batterie" in (with_battery.recommendation or "")


def test_a_provisional_plan_says_so() -> None:
    state = state_of(STATES[0])

    assert (
        build_day({**state, "historique_en_reprise": 3}, "today", V1_CONTEXT).history_pending == 3
    )
    assert build_day(state, "today", V1_CONTEXT).history_pending is None


def test_tomorrow_ignores_actual_data() -> None:
    state = state_of(STATES[0])
    view = build_day({**state, "donnees_reelles_cache": actual_of(state)}, "tomorrow", V1_CONTEXT)

    assert view.actual_updated_at is None and view.initial_forecast is None
    assert view.battery_floor_percent == 12
    assert all(h.production_actual_kwh is None for h in view.hours)


def test_route(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/views/today").status_code == 404
        assert api.get("/api/views/someday").status_code == 422
        state = state_of(STATES[0])
        state["indicateurs"] = {"cout_eur": 1.23, "soutirage_kwh": 4.5, "injection_kwh": 0.7}
        PlanStore(open_database(tmp_path / "data")).save(
            "today", date(2026, 10, 12), state, 1.0, False
        )
        found = api.get("/api/views/today").json()
        # Sans objectif dans la configuration : celui du réglage du calcul.
        settings = api.get("/api/settings/planning").json()
        api.put("/api/settings/planning", json={**settings, "objective": "import"})
        autonomy = api.get("/api/views/today").json()["objective"]

    assert found["kind"] == "today" and len(found["hours"]) == 24
    assert found["objective"] == "cost" and autonomy == "autonomy"
    assert found["indicators"]["cost_eur"] == 1.23 and found["indicators"]["import_kwh"] == 4.5
    assert found["summary"]["production_kwh"] > 0


@pytest.mark.parametrize("kind", ["today", "tomorrow"])
def test_the_day_gives_its_announced_devices(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    """« À venir » : ceux de ce jour-là, et pas d'un autre."""
    day = date(2026, 10, 12)
    run = AnnouncedRun(
        id="clim", device="Climatisation", icon="AirConditioner", start_hour=16, end_hour=18
    )
    asked: list[tuple[date, date]] = []

    def runs(_database: object, first: date, last: date) -> dict[date, list[AnnouncedRun]]:
        asked.append((first, last))
        return {day: [run]}

    monkeypatch.setattr("wattslot.views.routes.announced_runs", runs)
    with TestClient(create_app(_settings(tmp_path))) as api:
        PlanStore(open_database(tmp_path / "data")).save(kind, day, state_of(STATES[0]), 1.0, False)
        found = api.get(f"/api/views/{kind}").json()
    assert found["announced"] == [run.model_dump()]
    assert asked == [(day, day)]


def test_route_of_the_following_days(tmp_path: Path) -> None:
    """J+2 à J+6 : jours de l'horizon (gardé sous la date de demain), affichés comme Demain."""
    tomorrow = date(2026, 10, 13)
    # Historique repris de demain, sans dernière charge complète connue (comme en démo) : il
    # donnait « Aucune charge à 100 % depuis jours ».
    history = {"derniere_charge_complete": None, "nb_jours": None}
    days = [
        {
            **state_of(path),
            "date_cible": tomorrow + timedelta(days=i + 1),
            "historique_recent": history,
        }
        for i, path in enumerate(STATES[1:3])
    ]
    execution = {"heure_iso": "2026-10-12T21:00:00+02:00", "manuel": False}
    horizon = {"jours": days, "avertissements": [], "derniere_execution": execution}
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/views/d2").status_code == 404
        PlanStore(open_database(tmp_path / "data")).save("horizon", tomorrow, horizon, 1.0, False)
        d2 = api.get("/api/views/d2").json()
        d3 = api.get("/api/views/d3").json()
        assert api.get("/api/views/d4").status_code == 404  # horizon arrêté avant
        assert api.get("/api/views/d7").status_code == 422

    assert d2["kind"] == "d2" and d2["day"] == "2026-10-14" and d3["day"] == "2026-10-15"
    assert d2["actual_updated_at"] is None and d2["cards"] is None
    assert d2["computed_at"] is not None
    assert d2["departure"]["source"] == "eve" and d2["departure"]["badge"] is None
    assert d2["departure"]["full_charge"] is None


def test_route_sets_aside_impossible_measurements(tmp_path: Path) -> None:
    """Qualité des données : un compteur coupé un instant (tout son index compté en une heure)
    ne cache plus les autres mesures ; l'heure est écartée des courbes et des totaux."""
    state = state_of(STATES[0])
    actual = actual_of(state)
    imported = dict(actual.get("reseau_reel_soutire_horaire") or {})
    imported["0"] = 64073.34
    state["donnees_reelles_cache"] = {**actual, "reseau_reel_soutire_horaire": imported}
    with TestClient(create_app(_settings(tmp_path))) as api:
        PlanStore(open_database(tmp_path / "data")).save(
            "yesterday", date(2026, 10, 12), state, 1.0, False
        )
        found = api.get("/api/views/yesterday").json()

    assert found["discarded_hours"] == [0]
    assert found["hours"][0]["grid_import_actual_kwh"] is None
    total = sum(h["grid_import_actual_kwh"] or 0 for h in found["hours"])
    assert total < 1000


def test_route_yesterday_finishes_a_cycle_with_its_suite_of_today(tmp_path: Path) -> None:
    """07/12/2026 : chauffe-eau lancé la veille à 22 h, en cours à minuit, fini à 3 h 40. La
    vue Hier le finit avec la suite mesurée dans le plan d'aujourd'hui (maison à l'heure UTC,
    celle de l'application de test)."""
    heater = {"equipement": "Chauffe-eau", "heure_debut": 22, "heure_fin": 24, "energie_kwh": 3.2}
    eve = state_of(STATES[0])
    eve["planning"] = [*eve["planning"], heater]
    eve["donnees_reelles_cache"] = {
        **actual_of(eve),
        "equipements_reels_horaire": {
            "Chauffe-eau": [
                {
                    "debut_iso": "2026-10-12T22:00:00+00:00",
                    "fin_iso": "2026-10-13T00:00:00+00:00",
                    "energie_kwh": 1.13,
                    "en_cours": True,
                }
            ]
        },
    }
    today = state_of(STATES[0])
    today["date_cible"] = date(2026, 10, 13)
    today["suite_veille"] = [{"equipement": "Chauffe-eau", "fin_min": 81, "energie_kwh": 1.2}]
    today["donnees_reelles_cache"] = {
        **actual_of(today),
        "equipements_reels_horaire": {
            "Chauffe-eau": [
                {
                    "debut_iso": "2026-10-13T00:00:00+00:00",
                    "fin_iso": "2026-10-13T03:40:00+00:00",
                    "energie_kwh": 3.22,
                }
            ]
        },
    }
    with TestClient(create_app(_settings(tmp_path))) as api:
        store = PlanStore(open_database(tmp_path / "data"))
        store.save("yesterday", date(2026, 10, 12), eve, 1.0, False)
        store.save("today", date(2026, 10, 13), today, 1.0, False)
        found = api.get("/api/views/yesterday").json()

    status = next(s for s in found["timeline"]["statuses"] if s["device"] == "Chauffe-eau")
    assert (status["actual_kwh"], status["running"]) == (4.35, False)


def test_route_yesterday_tells_the_start_of_a_cycle_begun_the_day_before(tmp_path: Path) -> None:
    """30/12/2026 : chauffe-eau parti l'avant-veille à 22 h sans être au plan. La vue Hier disait
    « 0h01 à 2h04, 1,6 kWh », hors planning, comme un départ du jour."""
    sensor = HomeSensor(entity_id="sensor.heater_energy", role=Role.ENERGY_CONSUMED)
    heater = HomeDevice(
        key="heater", kind=DeviceKind.WATER_HEATER, name="Chauffe-eau", sensors=[sensor]
    )
    state = state_of(STATES[0])
    state["planning"] = []
    measured = {
        "debut_iso": "2026-10-12T00:01:00+00:00",
        "fin_iso": "2026-10-12T02:04:00+00:00",
        "energie_kwh": 1.591,
    }
    state["donnees_reelles_cache"] = {
        **actual_of(state),
        "equipements_reels_horaire": {"Chauffe-eau": [measured]},
    }

    def cycle(day: int, energy_kwh: float) -> Cycle:
        start = datetime(2026, 10, day, 22, tzinfo=ZoneInfo("UTC"))
        return Cycle(start, start + timedelta(minutes=244), energy_kwh)

    with TestClient(create_app(_settings(tmp_path))) as api:
        home_model.save(api.app.state.graph, HomeModel(devices=[heater]))  # type: ignore[attr-defined]
        database = open_database(tmp_path / "data")
        PlanStore(database).save("yesterday", date(2026, 10, 12), state, 1.0, False)
        before = api.get("/api/views/yesterday").json()["timeline"]
        with database:
            for found in (cycle(10, 9.9), cycle(11, 2.921)):
                database.execute(
                    "INSERT INTO appliance_nights VALUES (?, ?, 'raw', ?)",
                    ("heater", found.start.date().isoformat(), _encode([found])),
                )
        after = api.get("/api/views/yesterday").json()["timeline"]

    # L'historique ne connaît pas encore cette nuit : la mesure du jour, telle quelle.
    (bar,) = before["rows"][0]["actual"]
    assert (bar["since_hour"], len(before["unplanned"])) == (None, 1)
    (bar,) = after["rows"][0]["actual"]
    assert (bar["start_hour"], bar["since_hour"]) == (0.0, 22.0)
    assert (bar["energy_kwh"], bar["whole_kwh"]) == (1.591, 2.921)
    assert after["unplanned"] == []
    assert after["carried_over"][0]["since_min"] == 1320


def test_route_applies_the_corrections_of_my_home_data(tmp_path: Path) -> None:
    """Corrections de Ma maison, onglet Données : « Estimer » comble le trou des courbes du jour
    et fait disparaître le message « Mesure impossible écartée », « Écarter » retire l'heure
    (la courbe garde son trou, sans message : c'est le choix de l'utilisateur)."""
    home = HomeModel(
        devices=[
            HomeDevice(
                key="solar",
                kind=DeviceKind.SOLAR,
                name="Panneaux",
                sensors=[HomeSensor(entity_id="sensor.solar_energy", role=Role.ENERGY_PRODUCED)],
            )
        ]
    )
    state = state_of(STATES[0])
    day = state["date_cible"]
    actual = actual_of(state)
    produced = dict(actual.get("production_reelle_horaire") or {})
    consumed = dict(actual.get("consommation_reelle_horaire") or {})
    produced[9] = 45.0  # capteur coupé : tout son index compté en une heure
    consumed[9] = 45.0
    state["donnees_reelles_cache"] = {
        **actual,
        "production_reelle_horaire": produced,
        "consommation_reelle_horaire": consumed,
    }
    with TestClient(create_app(_settings(tmp_path))) as api:
        home_model.save(api.app.state.graph, home)  # type: ignore[attr-defined]
        spike = Anomaly(
            entity_id="sensor.solar_energy",
            device="solar",
            period=HOUR,
            start=datetime.combine(day, time(9), api.app.state.raw.zone),  # type: ignore[attr-defined]
            kind=Kind.SPIKE,
            energy_kwh=45.0,
        )
        store = PlanStore(open_database(tmp_path / "data"))
        store.save("yesterday", day, state, 1.0, False)
        aside = api.get("/api/views/yesterday").json()  # sans correction

        corrections = CorrectionStore(open_database(tmp_path / "data"))
        corrections.add(spike, Method.ESTIMATE, 1.1, automatic=False)
        estimated = api.get("/api/views/yesterday").json()

        corrections.add(spike.model_copy(), Method.DISCARD, None, automatic=False)
        discarded = api.get("/api/views/yesterday").json()

    assert aside["discarded_hours"] == [9]
    assert aside["hours"][9]["production_actual_kwh"] is None
    assert estimated["discarded_hours"] == []
    assert estimated["hours"][9]["production_actual_kwh"] == 1.1
    assert estimated["hours"][9]["consumption_actual_kwh"] == 1.1  # 45 - 45 + 1,1
    assert discarded["discarded_hours"] == []
    assert discarded["hours"][9]["production_actual_kwh"] is None
    assert discarded["hours"][9]["consumption_actual_kwh"] is None


def test_indicators_cover_the_whole_day() -> None:
    """Le plan calculé à 21 h ne chiffre que 21 h → minuit ; la vue y ajoute les heures d'avant,
    mesurées, au tarif de la maison (heures creuses de 0 h à 6 h)."""
    planned = Indicators(
        cost_eur=1.0, import_kwh=1.3, export_kwh=0.0, end_soc_percent=7.0, co2_kg=0.1
    )
    state = {"date_cible": "2026-10-20", "heure_execution": 21}
    actual = {
        "reseau_reel_soutire_horaire": {"0": 1.0, "12": 2.0, "21": 9.0},  # 21 h : déjà dans le plan
        "reseau_reel_injecte_horaire": {"13": 0.5},
        "production_reelle_horaire": {"13": 1.0},
    }
    tariff = Tariff(
        kind=TariffKind.TIME_OF_USE,
        base_eur_kwh=0.2,
        bands=[PriceBand(start_hour=0, end_hour=6, eur_kwh=0.1)],
        export_eur_kwh=0.05,
    )

    found = whole_day(planned, state, actual, replace(V1_CONTEXT, tariff=tariff))

    assert found.import_kwh == 4.3
    assert found.export_kwh == 0.5
    assert found.cost_eur == round(1.0 + 1.0 * 0.1 + 2.0 * 0.2 - 0.5 * 0.05, 3)
    assert found.self_consumption_percent == 50.0
    assert found.end_soc_percent == 7.0  # celui du plan
    assert found.co2_kg is None  # heures passées sans intensité connue
    # Sans tarif ou sans mesure : le plan seul.
    assert whole_day(planned, state, actual, V1_CONTEXT) == planned
    assert whole_day(planned, state, None, replace(V1_CONTEXT, tariff=tariff)) == planned


def test_the_following_days_take_the_weather_reference_of_tomorrow(tmp_path: Path) -> None:
    """Un jour de l'horizon n'a pas la meilleure production récente : celle du plan de demain
    qualifie sa météo, comme dans la vue Semaine. La tuile disait « Météo : Production » de
    J+2 à J+6 (23/11/2026)."""
    tomorrow = date(2026, 10, 13)
    day = {**state_of(STATES[1]), "date_cible": tomorrow + timedelta(days=1)}
    day.pop("production_max_recente", None)
    reference = {"max_kwh": 20.0, "nb_jours": 30}
    kept = {**state_of(STATES[0]), "date_cible": tomorrow, "production_max_recente": reference}
    with TestClient(create_app(_settings(tmp_path))) as api:
        store = PlanStore(open_database(tmp_path / "data"))
        store.save("horizon", tomorrow, {"jours": [day], "avertissements": []}, 1.0, False)
        without = api.get("/api/views/d2").json()
        store.save("tomorrow", tomorrow, kept, 1.0, False)
        found = api.get("/api/views/d2").json()

    assert without["weather"]["quality"] is None
    assert found["weather"]["quality"] in ("sunny", "mixed", "cloudy")
    assert found["weather"]["best_kwh"] == 20.0


def test_the_soc_curve_counts_a_grid_charge_that_is_set() -> None:
    """« C'est réglé » (16/12/2026) : le calcul compte la charge réseau, mais la courbe du SoC,
    resimulée sur le réel, ne voyait que le soleil et la maison ; elle restait au niveau mesuré."""
    state = state_of(STATES[0])
    actual = actual_of(state, hour=1)
    capacity = state.get("capacite_batterie_kwh") or 1.0
    plain = display.displayed_soc(state, actual, V1_CONTEXT).soc_percent
    option = {"kind": "grid", "from_hour": 2, "to_hour": 6, "energy_kwh": capacity * 0.6}
    found = display.displayed_soc(
        {**state, "charge_complete_programmee": option}, actual, V1_CONTEXT
    ).soc_percent
    assert found[0] == plain[0]  # heure mesurée : inchangée
    assert found[5] >= plain[5] + 55  # 60 % de plus à 6 h (à la capacité près)
    assert all(found[h] <= found[h + 1] for h in range(2, 5))  # monte pendant la charge
    hold = {**option, "kind": "hold"}
    same = display.displayed_soc({**state, "charge_complete_programmee": hold}, actual, V1_CONTEXT)
    assert same.soc_percent == plain  # pas de décharge : déjà dans le plan, rien à ajouter
