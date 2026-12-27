"""Diagnostic pour tous (lot 4.8) : ce qui ne va pas, en clair, et le rapport anonymisé."""

import asyncio
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from tests.fake_home_assistant import default_responses, fake_home_assistant, running_client
from tests.test_health import _settings
from wattslot import home_model, profiles, report
from wattslot.aggregation import AggregationStatus, HistoryStatus
from wattslot.battery_settings import BatterySettings
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Issue, Role
from wattslot.diagnostic import DeviceIssue, Diagnostic
from wattslot.home_assistant import ConnectionState
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.ingestion import EntityStatus, IngestionStatus
from wattslot.main import create_app
from wattslot.notifications import DeviceNowRule, NotificationSettings, Rule, WeekRule
from wattslot.objective_settings import ObjectiveSettings, Preset
from wattslot.planning.runner import ImpossibleData, RunReport
from wattslot.planning.scheduler import SchedulerStatus
from wattslot.planning.sources import PlanningSettings
from wattslot.problems import Problem, Severity, collect
from wattslot.resources import Resources
from wattslot.setup import Setup, setup_status
from wattslot.storage.database import open_database
from wattslot.storage.graph import GraphStore
from wattslot.tariff import Tariff, TariffKind

PARIS = ZoneInfo("Europe/Paris")
NOW = datetime(2026, 10, 17, 10, 0, tzinfo=UTC)
SOLAR = HomeDevice(
    key="solar",
    kind=DeviceKind.SOLAR,
    name="Toiture",
    sensors=[
        HomeSensor(entity_id="sensor.solar_energy", role=Role.ENERGY_PRODUCED),
        HomeSensor(entity_id="sensor.solar_gone", role=Role.ENERGY_PRODUCED),
    ],
)
HOME = HomeModel(devices=[SOLAR])


def codes(found: list[Problem]) -> list[str]:
    return [p.code for p in found]


async def _with_client(
    tmp_path: Path, responses: dict[str, Any], home: HomeModel = HOME
) -> list[Problem]:
    graph = GraphStore(tmp_path)
    home_model.save(graph, home)
    database = open_database(tmp_path)
    async with running_client(fake_home_assistant(responses)) as client:
        setup = await setup_status(client, graph, database, None, PARIS)
        return collect(setup, Diagnostic(generated_at=NOW), home, Configuration(), client)


def test_a_missing_meter_names_its_device(tmp_path: Path) -> None:
    responses: dict[str, Any] = default_responses() | {"energy/solar_forecast": {}}
    found = asyncio.run(_with_client(tmp_path, responses))

    missing = next(p for p in found if p.code == "sensor_missing")
    assert missing.params["device"] == "Toiture" and missing.params["entity"] == "sensor.solar_gone"
    assert missing.severity is Severity.DEGRADED and missing.target == "home"


def test_a_cut_forecast_blocks_the_plan_and_says_where_to_act(tmp_path: Path) -> None:
    responses: dict[str, Any] = default_responses() | {"energy/solar_forecast": {}}
    found = asyncio.run(_with_client(tmp_path, responses))

    assert found[0].code == "no_forecast" and found[0].severity is Severity.BLOCKING
    # Pas encore de premier plan : une étape de la mise en route (« Mise en route »).
    assert found[0].setup
    assert found[0].target == "home#solar" and found[0].doc is not None


def test_home_assistant_not_configured_or_disconnected(tmp_path: Path) -> None:
    graph, database = GraphStore(tmp_path), open_database(tmp_path)
    setup = asyncio.run(setup_status(None, graph, database, None, PARIS))
    found = collect(setup, Diagnostic(generated_at=NOW), HomeModel(), Configuration(), None)
    assert codes(found)[0] == "ha_not_configured" and found[0].doc is not None

    async def disconnected() -> list[Problem]:
        handler = fake_home_assistant()
        async with running_client(handler, token="mauvais", until=ConnectionState.ERROR) as client:
            setup = await setup_status(client, graph, database, None, PARIS)
            return collect(
                setup, Diagnostic(generated_at=NOW), HomeModel(), Configuration(), client
            )

    found = asyncio.run(disconnected())
    # Le code d'erreur remplace le message technique : l'interface le traduit.
    assert codes(found)[0] == "ha_disconnected" and found[0].params["error_code"] == "token_refused"


def test_components_silent_sensors_and_statistics() -> None:
    old = NOW - timedelta(days=2)
    diagnostic = Diagnostic(
        generated_at=NOW,
        ingestion=IngestionStatus(
            running=True,
            entities=[
                EntityStatus(
                    entity_id="sensor.solar_energy", role=Role.ENERGY_PRODUCED, last_time=old
                )
            ],
            received=0,
            written=0,
            pending=5000,
            last_error="boom sur sensor.solar_energy",
        ),
        aggregation=AggregationStatus(
            running=True, history=HistoryStatus(without_statistics=["sensor.solar_energy"])
        ),
        planning=SchedulerStatus(
            running=True, enabled=True, last_success_at=NOW - timedelta(hours=3)
        ),
    )
    home = HomeModel(devices=[SOLAR.model_copy(update={"sensors": SOLAR.sensors[:1]})])
    found = collect(_ready(), diagnostic, home, Configuration(), None)

    assert set(codes(found)) >= {
        "internal_error",
        "writes_behind",
        "no_statistics",
        "plan_stale",
        "sensor_silent",
    }
    statistics = next(p for p in found if p.code == "no_statistics")
    assert statistics.params["devices"] == "Toiture (sensor.solar_energy)"
    assert [p.severity for p in found] == sorted(
        (p.severity for p in found), key=lambda s: list(Severity).index(s)
    )


def _ready() -> Setup:
    return Setup(steps=[], ready=True)


def test_configuration_issues_name_the_device() -> None:
    profile = profiles.load("reference")
    wrong = profile.configuration.model_copy(
        update={
            "devices": [
                d.model_copy(update={"after": "nowhere"}) if d.key == "dryer" else d
                for d in profile.configuration.devices
            ]
        }
    )
    found = collect(_ready(), Diagnostic(generated_at=NOW), profile.home, wrong, None)

    issue = next(p for p in found if p.code == "configuration_issue")
    dryer = next(d for d in profile.home.devices if d.key == "dryer")
    assert issue.params["issue"] == "after_unknown" and issue.params["device"] == dryer.name


def test_the_report_has_no_identifier_of_the_home() -> None:
    profile = profiles.load("heat_pump")
    home = profile.home
    saved = profile.configuration.model_copy(
        update={
            "tariff": Tariff(
                kind=TariffKind.DYNAMIC,
                base_eur_kwh=0.25,
                price_entity="sensor.spot_price_maison",
                export_entity="sensor.spot_export_maison",
            ),
            "objective": ObjectiveSettings(preset=Preset.CO2, co2_entity="sensor.co2_maison"),
        }
    )
    first = home.devices[2]
    entity = first.sensors[0].entity_id
    diagnostic = Diagnostic(
        generated_at=NOW,
        planning=SchedulerStatus(
            running=True, enabled=True, last_error=f"{first.name} : {entity} illisible, light.salon"
        ),
    )
    problems = [
        Problem(
            code="sensor_missing",
            severity=Severity.DEGRADED,
            params={"device": first.name, "role": "EnergyConsumed", "entity": entity},
        )
    ]
    settings = PlanningSettings(todo_entity="todo.maison", notify_service="notify.mobile_app_jm")

    found = report.build(
        mode="standalone",
        ha_version="2026.10.1",
        ha_state="connected",
        diagnostic=diagnostic,
        problems=problems,
        home=home,
        saved=saved,
        settings=settings,
    )
    text = json.dumps(found, ensure_ascii=False)

    identifiers = [s.entity_id for d in home.devices for s in d.sensors]
    identifiers += [d.name for d in home.devices] + [t.name for t in home.types]
    identifiers += ["sensor.spot_price_maison", "sensor.co2_maison", "todo.maison", "light.salon"]
    identifiers += ["notify.mobile_app_jm", "mobile_app"]
    assert [i for i in identifiers if i in text] == []
    assert {d["key"] for d in found["home"]["devices"]} >= {"Battery_1", "OtherLoad_1"}
    alias = f"{first.kind.value}_1.{first.sensors[0].role.value}"
    assert found["problems"][0]["params"]["entity"] == alias
    assert "latitude" not in text and "longitude" not in text
    assert found["settings"]["notification"] is True


def test_the_report_reads_the_notification_settings() -> None:
    """02/12/2026 : le rapport lisait l'ancien réglage du calcul et disait les notifications
    coupées alors qu'un service était choisi dans leurs réglages."""
    chosen = NotificationSettings(
        service="notify.mobile_app_maison",
        language="en",
        device_now=DeviceNowRule(enabled=True),
        resources=Rule(enabled=True),
        week=WeekRule(enabled=True, service="notify.mobile_app_autre"),
        plan_gap=Rule(enabled=False),
    )
    old = PlanningSettings()  # ancien réglage vide

    found = report._notifications(old, chosen)

    assert found["notification"] is True and found["notify_language"] == "en"
    assert found["notifications"] == ["device_now", "resources", "week"]
    assert "mobile_app" not in json.dumps(found)
    # Rien d'activé avec un service : coupées.
    # Ni service commun ni le sien.
    silent = NotificationSettings(device_now=DeviceNowRule(enabled=True))
    off = report._notifications(old, silent)
    assert off["notification"] is False and off["notifications"] == []


def test_routes_without_home_assistant(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        problems = api.get("/api/diagnostic/problems").json()
        found = api.get("/api/diagnostic/report").json()

    assert problems[0]["code"] == "ha_not_configured"
    assert found["format"] == "wattslot/report"
    assert found["home_assistant"] == {"version": None, "state": "not_configured"}
    assert found["problems"][0]["code"] == "ha_not_configured"


def test_energy_dashboard_issues_of_a_sensor() -> None:
    """Une anomalie d'un capteur du tableau Énergie porte déjà son entité : elle ne doit pas
    faire échouer la liste des problèmes (erreur 500 constatée sur une vraie installation)."""
    issue = Issue(code="not_energy_unit", params={"entity": "sensor.pv_power", "unit": "W"})
    diagnostic = Diagnostic(
        generated_at=NOW,
        issues=[
            DeviceIssue(device="Toiture", entity_id="sensor.pv_power", issue=issue),
            DeviceIssue(device="Batterie", issue=Issue(code="battery_soc_missing")),
        ],
    )

    found = collect(_ready(), diagnostic, HomeModel(), Configuration(), None)

    assert [p.params for p in found] == [
        {"entity": "sensor.pv_power", "unit": "W", "issue": "not_energy_unit", "device": "Toiture"},
        {"issue": "battery_soc_missing", "device": "Batterie", "entity": ""},
    ]
    built = report.build(
        mode="addon",
        ha_version=None,
        ha_state="connected",
        diagnostic=diagnostic,
        problems=found,
        home=HOME,
        saved=Configuration(),
        settings=PlanningSettings(),
    )
    assert "sensor.pv_power" not in json.dumps(built) and "Toiture" not in json.dumps(built)


def test_dashboard_issues_follow_the_saved_home() -> None:
    """Maison enregistrée : les anomalies d'un équipement ou d'un capteur écarté ne sont plus
    signalées, et l'équipement prend son nom dans la maison (« Grid » constaté au lieu du nom
    donné par l'utilisateur)."""
    cost = Issue(code="name_suggests_cost", params={"entity": "sensor.cout_abonnement"})
    unit = Issue(code="not_energy_unit", params={"entity": "sensor.solar_energy", "unit": "W"})
    unused = Issue(code="not_energy_unit", params={"entity": "sensor.pv_unused", "unit": "W"})
    diagnostic = Diagnostic(
        generated_at=NOW,
        issues=[
            DeviceIssue(device="Grid", key="grid", entity_id="sensor.cout_abonnement", issue=cost),
            DeviceIssue(device="Solar", key="solar", entity_id="sensor.pv_unused", issue=unused),
            DeviceIssue(device="Solar", key="solar", entity_id="sensor.solar_energy", issue=unit),
        ],
    )

    found = [
        p
        for p in collect(_ready(), diagnostic, HOME, Configuration(), None)
        if p.code == "energy_dashboard_issue"
    ]

    assert [(p.params["device"], p.params["entity"]) for p in found] == [
        ("Toiture", "sensor.solar_energy")
    ]


def test_a_cost_sensor_kept_by_the_home_is_told_to_be_unticked() -> None:
    """Capteur au nom de coût retenu dans la maison : il compte comme une énergie, la phrase
    dit de le décocher, pas « Recochez-le » (issue 422)."""
    grid = HomeDevice(
        key="grid",
        kind=DeviceKind.GRID,
        name="Réseau EDF",
        sensors=[
            HomeSensor(entity_id="sensor.linky_energy", role=Role.ENERGY_IMPORTED),
            HomeSensor(entity_id="sensor.cout_abonnement", role=Role.ENERGY_IMPORTED),
        ],
    )
    home = HomeModel(devices=[SOLAR, grid])
    cost = Issue(code="name_suggests_cost", params={"entity": "sensor.cout_abonnement"})
    diagnostic = Diagnostic(
        generated_at=NOW,
        issues=[
            DeviceIssue(device="Grid", key=grid.key, entity_id="sensor.cout_abonnement", issue=cost)
        ],
    )

    found = [
        p
        for p in collect(_ready(), diagnostic, home, Configuration(), None)
        if p.code == "energy_dashboard_issue"
    ]

    assert [p.params["issue"] for p in found] == ["name_suggests_cost_kept"]


def test_a_missing_sensor_of_the_home_is_reported_once() -> None:
    """Capteur de la maison disparu de HA : « sensor_missing » (avec son geste) suffit, sans la
    même anomalie du tableau Énergie en plus (essai d'installation du 21/10/2026)."""
    gone = Issue(code="entity_missing", params={"entity": "sensor.solar_gone"})
    diagnostic = Diagnostic(
        generated_at=NOW,
        issues=[
            DeviceIssue(device="Solar", key="solar", entity_id="sensor.solar_gone", issue=gone)
        ],
    )

    found = collect(_ready(), diagnostic, HOME, Configuration(), None)

    assert "energy_dashboard_issue" not in codes(found)


def test_a_missing_forecast_is_not_an_internal_error() -> None:
    """Calcul planifié sans prévision : déjà signalé par « no_forecast » (constaté au banc
    d'intégration, calcul de hh:59 pendant le contrôle)."""
    planning = SchedulerStatus(
        running=True,
        enabled=True,
        last_error="ForecastUnavailable: 2026-10-17",
        last_error_code="no_forecast",
    )
    found = collect(
        _ready(),
        Diagnostic(generated_at=NOW, planning=planning),
        HomeModel(),
        Configuration(),
        None,
    )
    assert "internal_error" not in codes(found)


def test_an_impossible_day_names_the_meter_jump() -> None:
    """Jour non calculé, consommation de base impossible (lot 7.3) : le saut de compteur à
    l'origine, ou seulement l'heure s'il n'est pas retrouvé."""
    paris = ZoneInfo("Europe/Paris")
    found_jump = ImpossibleData(
        day=date(2026, 10, 23),
        hour=20,
        consumption_kwh=10674.1,
        limit_kwh=11.5,
        device="Réseau",
        entity_id="sensor.grid_import",
        source_start=datetime(2026, 10, 16, 20, tzinfo=paris),
        source_kwh=64045.0,
        until=date(2026, 11, 27),
    )
    unknown = ImpossibleData(day=date(2026, 10, 24), hour=7, consumption_kwh=80.0, limit_kwh=11.5)
    last = RunReport(
        day=date(2026, 10, 19),
        started_at=NOW,
        manual=False,
        seconds_today=1.0,
        impossible=[found_jump, unknown],
    )
    planning = SchedulerStatus(running=True, enabled=True, last_report=last)

    found = collect(
        _ready(),
        Diagnostic(generated_at=NOW, planning=planning),
        HomeModel(),
        Configuration(),
        None,
    )

    jump, bare = (p for p in found if p.code.startswith("impossible_data"))
    assert (jump.code, jump.severity) == ("impossible_data", Severity.DEGRADED)
    assert jump.params == {
        "day": "2026-10-23",
        "hour": "20",
        "kwh": "10674.1",
        "limit": "11.5",
        "device": "Réseau",
        "entity": "sensor.grid_import",
        "when": "2026-10-16",
        "when_hour": "20",
        "source_kwh": "64045",
        "until": "2026-11-27",
    }
    assert bare.code == "impossible_data_unknown"
    assert bare.params == {"day": "2026-10-24", "hour": "7", "kwh": "80", "limit": "11.5"}
    assert "internal_error" not in codes(found)


def _resources_diagnostic(**resources: Any) -> Diagnostic:
    return Diagnostic(generated_at=NOW, resources=Resources(**resources))


def _resource_codes(diagnostic: Diagnostic) -> dict[str, Problem]:
    found = collect(_ready(), diagnostic, HomeModel(), Configuration(), None)
    return {p.code: p for p in found}


def test_a_nearly_full_disk_is_to_watch() -> None:
    gb = 10**9
    assert (
        _resource_codes(_resources_diagnostic(disk_free_bytes=20 * gb, disk_total_bytes=33 * gb))
        == {}
    )
    low = _resource_codes(_resources_diagnostic(disk_free_bytes=gb, disk_total_bytes=33 * gb))
    assert low["disk_low"].params == {"free": "1.0", "percent": "3"}
    assert low["disk_low"].severity is Severity.WATCH
    # Moins de 20 % libres alertent, même au-delà de 2 Go ; au plus 20 Go sur un gros disque.
    share = _resource_codes(_resources_diagnostic(disk_free_bytes=6 * gb, disk_total_bytes=33 * gb))
    assert "disk_low" in share
    big = _resource_codes(_resources_diagnostic(disk_free_bytes=25 * gb, disk_total_bytes=500 * gb))
    assert big == {}


def test_a_backup_that_would_not_fit_is_said_first() -> None:
    gb = 10**9
    diagnostic = _resources_diagnostic(
        disk_free_bytes=5 * gb, disk_total_bytes=33 * gb, disk_backup_bytes=6 * gb
    )
    found = _resource_codes(diagnostic)
    assert set(found) == {"backup_space"}
    assert found["backup_space"].params == {"free": "5.0", "needed": "6.0"}


def test_memory_against_the_container_limit_or_on_its_own() -> None:
    mb = 10**6
    container: dict[str, Any] = {
        "memory_limit_bytes": 1000 * mb,
        "memory_limit_source": "container",
    }
    assert _resource_codes(_resources_diagnostic(memory_floor_bytes=700 * mb, **container)) == {}
    high = _resource_codes(_resources_diagnostic(memory_floor_bytes=800 * mb, **container))
    assert high["memory_high"].params == {"used": "800", "percent": "80"}
    # Mémoire de la machine, partagée : pas de pourcentage, la consommation de WattSlot seule.
    machine: dict[str, Any] = {"memory_limit_bytes": 2100 * mb, "memory_limit_source": "machine"}
    assert _resource_codes(_resources_diagnostic(memory_floor_bytes=900 * mb, **machine)) == {}
    heavy = _resource_codes(_resources_diagnostic(memory_floor_bytes=1100 * mb, **machine))
    assert heavy["memory_heavy"].params == {"used": "1100"}


def test_a_slow_plan_computation_is_to_watch() -> None:
    def with_seconds(today: float, horizon: float) -> Diagnostic:
        report = RunReport(
            day=date(2026, 10, 17),
            started_at=NOW,
            manual=False,
            seconds_today=today,
            seconds_horizon=horizon,
        )
        planning = SchedulerStatus(running=True, enabled=True, last_report=report)
        return Diagnostic(generated_at=NOW, planning=planning)

    assert "plan_slow" not in _resource_codes(with_seconds(20, 40))
    slow = _resource_codes(with_seconds(300, 420))
    assert slow["plan_slow"].params == {"minutes": "12"}


def test_an_external_statistic_is_not_a_missing_sensor() -> None:
    """Statistique externe du tableau Énergie (« linky:… », issue #224) : pas « sensor_missing »
    mais « sensor_statistic », une seule fois même avec l'anomalie de la détection."""
    grid = HomeDevice(
        key="grid",
        kind=DeviceKind.GRID,
        name="Compteur",
        sensors=[HomeSensor(entity_id="linky:grid_import", role=Role.ENERGY_IMPORTED)],
    )
    home = HomeModel(devices=[grid])
    issue = Issue(code="external_statistic", params={"entity": "linky:grid_import"})
    diagnostic = Diagnostic(
        generated_at=NOW,
        issues=[DeviceIssue(device="Grid", key="grid", entity_id="linky:grid_import", issue=issue)],
    )

    async def scenario() -> list[Problem]:
        async with running_client(fake_home_assistant()) as client:
            return collect(_ready(), diagnostic, home, Configuration(), client)

    found = asyncio.run(scenario())

    assert codes(found) == ["sensor_statistic"]
    assert found[0].severity is Severity.WATCH and found[0].params["device"] == "Compteur"


def test_a_refused_subscription_degrades_the_plan() -> None:
    diagnostic = Diagnostic(
        generated_at=NOW,
        ingestion=IngestionStatus(
            running=True,
            entities=[],
            received=0,
            written=0,
            pending=0,
            subscription_error="CommandError: invalid_format",
        ),
    )

    found = collect(_ready(), diagnostic, HOME, Configuration(), None)

    refused = next(p for p in found if p.code == "live_readings_refused")
    assert refused.severity is Severity.DEGRADED
    assert refused.params["error"] == "CommandError: invalid_format"


def test_an_external_statistic_that_stops_publishing_is_reported() -> None:
    """Statistique externe suivie (issue #224) : publiée la veille, rien à dire ; plus de deux
    jours sans nouvelle heure, l'intégration ne publie plus."""
    grid = HomeDevice(
        key="grid",
        kind=DeviceKind.GRID,
        name="Compteur",
        sensors=[HomeSensor(entity_id="linky:grid_import", role=Role.ENERGY_IMPORTED)],
    )
    home = HomeModel(devices=[grid])

    def found_with(until: datetime) -> list[Problem]:
        aggregation = AggregationStatus(running=True, statistics_until={"linky:grid_import": until})
        diagnostic = Diagnostic(generated_at=NOW, aggregation=aggregation)
        return collect(_ready(), diagnostic, home, Configuration(), None)

    assert codes(found_with(NOW - timedelta(hours=30))) == ["sensor_statistic"]
    stale = found_with(NOW - timedelta(days=3))
    assert codes(stale) == ["statistic_stale"]
    assert stale[0].severity is Severity.DEGRADED
    assert stale[0].params["since"] == (NOW - timedelta(days=3)).isoformat()


# --- Triphasé : plan demandé phase par phase, et batteries écartées du calcul -------------------


def _battery(key: str, name: str, phase: home_model.Phase | None) -> HomeDevice:
    return HomeDevice(
        key=key,
        kind=DeviceKind.BATTERY,
        name=name,
        capacity_kwh=5.0,
        phase=phase,
        sensors=[
            HomeSensor(entity_id=f"sensor.{key}_charge", role=Role.ENERGY_CHARGED),
            HomeSensor(entity_id=f"sensor.{key}_discharge", role=Role.ENERGY_DISCHARGED),
            HomeSensor(entity_id=f"sensor.{key}_soc", role=Role.STATE_OF_CHARGE),
        ],
    )


def _grid(lines: tuple[home_model.Phase, ...]) -> HomeDevice:
    return HomeDevice(
        key="grid",
        kind=DeviceKind.GRID,
        name="Réseau",
        sensors=[
            HomeSensor(entity_id="sensor.grid_import", role=Role.ENERGY_IMPORTED),
            *(
                HomeSensor(
                    entity_id=f"sensor.grid_import_{index}", role=Role.ENERGY_IMPORTED, phase=line
                )
                for index, line in enumerate(lines)
            ),
        ],
    )


def _three_phase(
    lines: tuple[home_model.Phase, ...] = home_model.LINES,
    garage: home_model.Phase | None = home_model.Phase.L3,
    **change: Any,
) -> HomeModel:
    """Maison en triphasé : une batterie sur la phase 2, une autre au garage."""
    return HomeModel(
        supply=home_model.Supply.THREE,
        devices=[
            _grid(lines),
            _battery("house", "Batterie maison", home_model.Phase.L2),
            _battery("garage", "Batterie du garage", garage),
        ],
        **change,
    )


def _planned(by_phase: bool | None) -> Diagnostic:
    report = RunReport(
        day=NOW.date(), started_at=NOW, manual=False, seconds_today=1.0, by_phase=by_phase
    )
    return Diagnostic(
        generated_at=NOW,
        planning=SchedulerStatus(
            running=True, enabled=True, last_success_at=NOW, last_report=report
        ),
    )


def _phase_problems(home: HomeModel, diagnostic: Diagnostic | None = None) -> list[Problem]:
    found = collect(
        _ready(), diagnostic or Diagnostic(generated_at=NOW), home, Configuration(), None
    )
    return [p for p in found if p.code.startswith("phase_")]


def test_a_plan_asked_by_phase_says_which_phase_meters_are_missing() -> None:
    (missing,) = _phase_problems(_three_phase(lines=(home_model.Phase.L2,)))

    assert missing.code == "phase_meters_missing" and missing.params == {"phases": "1, 3"}
    assert missing.severity is Severity.WATCH and missing.target == "home#device-grid"


def test_a_plan_asked_by_phase_names_the_devices_without_a_phase() -> None:
    (unknown,) = _phase_problems(_three_phase(garage=None))

    assert unknown.code == "phase_unknown" and unknown.params == {"devices": "Batterie du garage"}
    assert unknown.severity is Severity.DEGRADED and unknown.target == "home#device-garage"


def test_a_plan_still_on_the_total_waits_for_the_history_of_each_phase() -> None:
    home = _three_phase()

    assert codes(_phase_problems(home, _planned(by_phase=False))) == ["phase_history_short"]
    # Plan calculé par phase, ou pas encore de calcul depuis le démarrage : rien à signaler.
    assert _phase_problems(home, _planned(by_phase=True)) == []
    assert _phase_problems(home) == []


def test_a_home_that_does_not_ask_for_phases_has_no_phase_problem() -> None:
    lines = (home_model.Phase.L2,)
    single = _three_phase(lines=lines).model_copy(update={"supply": home_model.Supply.SINGLE})
    # Batteries qui compensent le total des trois phases : le plan n'a pas à distinguer les phases.
    whole = Configuration(battery=BatterySettings(all_phases=True))

    assert _phase_problems(single) == []
    assert [
        p
        for p in collect(
            _ready(), Diagnostic(generated_at=NOW), _three_phase(lines=lines), whole, None
        )
        if p.code.startswith("phase_")
    ] == []
    # Compteur qui compte chaque phase à part : le coût se calcule par phase, même sans batterie.
    separate = HomeModel(
        supply=home_model.Supply.THREE, meter_sums_phases=False, devices=[_grid(lines)]
    )
    assert codes(_phase_problems(separate)) == ["phase_meters_missing"]


def test_a_battery_whose_level_cannot_be_read_is_said_left_out(tmp_path: Path) -> None:
    def state(entity_id: str, value: str) -> dict[str, Any]:
        return {"entity_id": entity_id, "state": value, "attributes": {}}

    responses = default_responses() | {
        "get_states": [
            state("sensor.house_soc", "64"),
            state("sensor.garage_soc", "unavailable"),
        ]
    }
    found = asyncio.run(_with_client(tmp_path, responses, _three_phase()))

    (left_out,) = [p for p in found if p.code == "battery_not_counted"]
    assert left_out.params == {"device": "Batterie du garage"}
    assert left_out.severity is Severity.DEGRADED and left_out.target == "home#device-garage"
    # Sans Home Assistant, rien n'est dit des batteries : la connexion est déjà signalée.
    offline = collect(_ready(), Diagnostic(generated_at=NOW), _three_phase(), Configuration(), None)
    assert "battery_not_counted" not in codes(offline)


def test_the_report_tells_the_supply_and_the_phases() -> None:
    """Sans alimentation ni phases, un rapport ne disait pas pourquoi un plan en triphasé
    n'était pas calculé phase par phase (premier rapport d'une installation réelle)."""
    home = _three_phase(lines=(home_model.Phase.L2,), meter_sums_phases=False)
    saved = Configuration(battery=BatterySettings(all_phases=True))

    found = report.build(
        mode="addon",
        ha_version="2026.11.1",
        ha_state="connected",
        diagnostic=_planned(by_phase=False),
        problems=[],
        home=home,
        saved=saved,
        settings=PlanningSettings(),
    )

    described = found["home"]
    assert described["supply"] == "ThreePhaseSupply" and described["meter_sums_phases"] is False
    devices = {device["key"]: device for device in described["devices"]}
    assert devices["Battery_1"]["phase"] == "PhaseL2" and devices["Battery_2"]["phase"] == "PhaseL3"
    # Le raccordement n'a pas de phase ; ses capteurs disent celle qu'ils mesurent.
    assert devices["GridConnection_1"]["phase"] is None
    assert [sensor["phase"] for sensor in devices["GridConnection_1"]["sensors"]] == [
        None,
        "PhaseL2",
    ]
    assert found["configuration"]["battery"]["all_phases"] is True
    assert found["components"]["planning"]["by_phase"] is False
    # Une maison en monophasé le dit aussi, sans phase nulle part.
    single = report.build(
        mode="addon",
        ha_version=None,
        ha_state="connected",
        diagnostic=Diagnostic(generated_at=NOW),
        problems=[],
        home=HOME,
        saved=Configuration(),
        settings=PlanningSettings(),
    )
    assert single["home"]["supply"] == "SinglePhaseSupply"
    assert single["home"]["devices"][0]["phase"] is None


def test_a_home_that_produces_without_an_export_sensor_is_told_so() -> None:
    def grid(*roles: Role) -> HomeDevice:
        return HomeDevice(
            key="grid",
            kind=DeviceKind.GRID,
            name="Réseau",
            sensors=[
                HomeSensor(entity_id=f"sensor.grid_{n}", role=role) for n, role in enumerate(roles)
            ],
        )

    def found(*devices: HomeDevice) -> list[Problem]:
        every = collect(
            _ready(),
            Diagnostic(generated_at=NOW),
            HomeModel(devices=list(devices)),
            Configuration(),
            None,
        )
        return [p for p in every if p.code == "export_sensor_missing"]

    solar = SOLAR.model_copy(update={"sensors": SOLAR.sensors[:1]})
    # Deux capteurs de soutirage (heures pleines et creuses), aucun d'injection : cas du premier
    # rapport d'une installation réelle.
    (missing,) = found(solar, grid(Role.ENERGY_IMPORTED, Role.ENERGY_IMPORTED))
    assert missing.severity is Severity.WATCH and missing.target == "home#device-grid"
    assert missing.params == {}
    # Avec un capteur d'injection, sans production, ou sans raccordement mesuré : rien.
    assert found(solar, grid(Role.ENERGY_IMPORTED, Role.ENERGY_EXPORTED)) == []
    assert found(grid(Role.ENERGY_IMPORTED)) == []
    assert found(solar) == [] and found(solar, grid()) == []


def test_an_inverter_off_at_night_is_not_a_problem() -> None:
    """Soleil couché : les capteurs de production indisponibles ne sont pas à surveiller
    (« 2 problèmes à regarder » chaque soir, constaté le 23/11/2026) ; de jour, si."""
    from types import SimpleNamespace

    from wattslot.problems import _sensor_problems

    home = HomeModel(devices=[SOLAR.model_copy(update={"sensors": SOLAR.sensors[:1]})])
    diagnostic = Diagnostic(generated_at=NOW)

    def found(sun: str | None) -> list[str]:
        states: dict[str, dict[str, str]] = {"sensor.solar_energy": {"state": "unavailable"}}
        if sun:
            states["sun.sun"] = {"state": sun}
        client = SimpleNamespace(snapshot=SimpleNamespace(states=states))
        return codes(_sensor_problems(home, client, diagnostic))  # type: ignore[arg-type]

    assert found("below_horizon") == []
    assert found("above_horizon") == ["sensor_unavailable"]
    assert found(None) == ["sensor_unavailable"]
