"""Configuration de la maison : réglages par défaut, enregistrement, validation, API."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot import configuration, home_model, profiles
from wattslot.configuration import Automation, Behavior, Configuration, DeviceSettings
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.main import create_app
from wattslot.runtime_settings import RuntimeSettings, Speed
from wattslot.storage.graph import GraphStore
from wattslot.water_heater import AirSource, HeaterType, WaterHeaterSettings

HOME = HomeModel(
    devices=[
        HomeDevice(
            key="solar",
            kind=DeviceKind.SOLAR,
            name="Panneaux",
            sensors=[HomeSensor(entity_id="sensor.pv", role=Role.ENERGY_PRODUCED)],
        ),
        HomeDevice(key="heater", kind=DeviceKind.WATER_HEATER, name="Chauffe-eau", sensors=[]),
        HomeDevice(key="washer", kind=DeviceKind.WASHING_MACHINE, name="Lave-linge", sensors=[]),
        HomeDevice(key="pool", kind=DeviceKind.POOL_PUMP, name="Piscine", sensors=[]),
    ]
)


def codes(issues: list[configuration.Issue]) -> list[tuple[str, str | None]]:
    return [(i.code, i.device) for i in issues]


def test_defaults_follow_the_kind_of_device() -> None:
    found = {d.key: d for d in configuration.effective(HOME, Configuration()).devices}

    assert found["solar"].behavior is Behavior.PRODUCTION
    assert found["solar"].automation is Automation.INFORM  # observé seulement
    assert (
        found["heater"].behavior is Behavior.CYCLE
    )  # comme la v1 ; besoin d.énergie à régler (lot 3.4)
    assert found["washer"].behavior is Behavior.CYCLE
    assert found["washer"].automation is Automation.RECOMMEND
    assert found["pool"].behavior is Behavior.RUNTIME
    assert all(d.default and d.planned for d in found.values())
    assert configuration.validate(HOME, configuration.effective(HOME, Configuration())) == []


def test_saved_settings_survive_a_new_home_model(tmp_path: Path) -> None:
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    home_model.save(graph, HOME)
    wanted = Configuration(
        devices=[
            DeviceSettings(
                key="pool", behavior=Behavior.UNCONTROLLED, automation=Automation.INFORM
            ),
            DeviceSettings(key="washer", behavior=Behavior.CYCLE, planned=False),
        ]
    )

    configuration.save(graph, wanted)
    home_model.save(graph, HOME)  # réenregistrer la maison n'efface pas la configuration

    assert configuration.load(graph) == wanted
    found = {d.key: d for d in configuration.effective(HOME, configuration.load(graph)).devices}
    assert found["pool"].behavior is Behavior.UNCONTROLLED and not found["pool"].default
    assert found["washer"].planned is False
    assert found["heater"].default  # rien d'enregistré : réglages par défaut

    # Équipement retiré de la maison : ses réglages ne sont plus proposés.
    smaller = HomeModel(devices=[d for d in HOME.devices if d.key != "pool"])
    assert [d.key for d in configuration.effective(smaller, configuration.load(graph)).devices] == [
        "solar",
        "heater",
        "washer",
    ]


def test_settings_follow_the_device_that_replaces_theirs(tmp_path: Path) -> None:
    """21/11/2026 : le compteur de la filtration est remplacé, l'équipement revient sous une
    autre clé. Ses vitesses restaient sous l'ancienne : il repartait des réglages par défaut."""
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    home_model.save(graph, HOME)
    speeds = RuntimeSettings(speeds=[Speed(name="silence", kw=0.13), Speed(name="eco", kw=0.4)])
    configuration.save(
        graph,
        Configuration(
            devices=[
                DeviceSettings(key="pool", behavior=Behavior.RUNTIME, runtime=speeds),
                DeviceSettings(key="washer", behavior=Behavior.CYCLE, planned=False),
                DeviceSettings(key="heater", behavior=Behavior.CYCLE, after="washer"),
            ]
        ),
    )

    def with_new(key: str, kind: DeviceKind) -> HomeModel:
        old = next(d for d in HOME.devices if d.kind is kind)
        return HomeModel(
            devices=[d if d is not old else d.model_copy(update={"key": key}) for d in HOME.devices]
        )

    # La filtration revient sous une autre clé, dans le même enregistrement de la maison.
    home = with_new("poolpump-sensor-new", DeviceKind.POOL_PUMP)
    home_model.save(graph, home)
    assert configuration.follow_replaced(graph, HOME, home) == {"pool": "poolpump-sensor-new"}
    found = configuration.load(graph)
    assert found.of("pool") is None
    assert found.of("poolpump-sensor-new") == DeviceSettings(
        key="poolpump-sensor-new", behavior=Behavior.RUNTIME, runtime=speeds
    )
    assert configuration.follow_replaced(graph, home, home) == {}  # rien de plus à suivre

    # Le lave-linge aussi : le chauffe-eau qui démarre après lui suit le nouveau.
    again = HomeModel(
        devices=[
            d if d.key != "washer" else d.model_copy(update={"key": "washer-2"})
            for d in home.devices
        ]
    )
    home_model.save(graph, again)
    assert configuration.follow_replaced(graph, home, again) == {"washer": "washer-2"}
    found = configuration.load(graph)
    washer, heater = found.of("washer-2"), found.of("heater")
    assert washer is not None and washer.planned is False
    assert heater is not None and heater.after == "washer-2"


def test_settings_are_not_guessed_between_several_devices(tmp_path: Path) -> None:
    """Deux équipements du même type sans réglage, ou un nouvel équipement d'un autre type :
    les réglages de l'ancien ne sont donnés à personne."""
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    home_model.save(graph, HOME)
    configuration.save(
        graph, Configuration(devices=[DeviceSettings(key="pool", behavior=Behavior.UNCONTROLLED)])
    )
    others = [d for d in HOME.devices if d.key != "pool"]

    def pool(key: str) -> HomeDevice:
        return HomeDevice(key=key, kind=DeviceKind.POOL_PUMP, name=key, sensors=[])

    two = HomeModel(devices=[*others, pool("pool-a"), pool("pool-b")])
    assert configuration.follow_replaced(graph, HOME, two) == {}
    dryer = HomeDevice(key="dryer", kind=DeviceKind.DRYER, name="Sèche-linge", sensors=[])
    assert configuration.follow_replaced(graph, HOME, HomeModel(devices=[*others, dryer])) == {}
    # Retiré dans un enregistrement précédent : le type se lit dans la clé de l'ancien.
    configuration.save(
        graph,
        Configuration(
            devices=[DeviceSettings(key="poolpump-sensor-old", behavior=Behavior.UNCONTROLLED)]
        ),
    )
    later = HomeModel(devices=[*others, pool("poolpump-sensor-new")])
    assert configuration.follow_replaced(graph, HomeModel(devices=others), later) == {
        "poolpump-sensor-old": "poolpump-sensor-new"
    }


def test_defaults_are_not_written(tmp_path: Path) -> None:
    graph = GraphStore(tmp_path)
    configuration.save(graph, configuration.effective(HOME, Configuration()))
    assert configuration.load(graph) == Configuration()


def test_validation_reports_each_problem() -> None:
    proposed = Configuration(
        version=99,
        devices=[
            DeviceSettings(key="ghost", behavior=Behavior.CYCLE),
            DeviceSettings(key="washer", behavior=Behavior.STORAGE),
            DeviceSettings(key="washer", behavior=Behavior.CYCLE),
            DeviceSettings(key="solar", behavior=Behavior.PRODUCTION),  # observé : pas recommandé
            DeviceSettings(key="heater", behavior=Behavior.CYCLE, automation=Automation.CONTROL),
        ],
    )

    issues = configuration.validate(HOME, proposed)

    assert codes(issues) == [
        ("unsupported_version", None),
        ("unknown_device", "ghost"),
        ("behavior_not_allowed", "washer"),
        ("duplicate_device", "washer"),
        ("observed_automation", "solar"),
        ("automation_not_available", "heater"),
    ]
    assert issues[2].params["allowed"] == "CycleBehavior, UncontrolledBehavior"


def test_configuration_api(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/configuration").json() == {
            "version": 1,
            "devices": [],
            "tariff": None,
            "battery": None,
            "objective": None,
        }
        api.put("/api/home", json=HOME.model_dump(mode="json"))

        defaults = api.get("/api/configuration").json()
        # Ordre du modèle de la maison relu (type, puis clé).
        assert [d["key"] for d in defaults["devices"]] == ["pool", "solar", "washer", "heater"]
        assert all(d["default"] for d in defaults["devices"])

        bad = {"devices": [{"key": "washer", "behavior": "StorageBehavior"}]}
        check = api.post("/api/configuration/validate", json=bad).json()
        assert [i["code"] for i in check["issues"]] == ["behavior_not_allowed"]
        refused = api.put("/api/configuration", json=bad)
        assert refused.status_code == 422
        assert refused.json()["detail"][0]["code"] == "behavior_not_allowed"

        good = {"devices": [{"key": "washer", "behavior": "CycleBehavior", "planned": False}]}
        saved = api.put("/api/configuration", json=good).json()
        washer = next(d for d in saved["devices"] if d["key"] == "washer")
        assert washer == {
            "key": "washer",
            "behavior": "CycleBehavior",
            "automation": "RecommendAutomation",
            "planned": False,
            "default": False,
            "runtime": None,
            "panels": None,
            "energy": None,
            "constraints": [],
            "after": None,
            "max_delay_days": None,
            "after_max_hours": None,
            "recurrence": None,
            "battery": None,
            "water_heater": None,
        }
        assert api.get("/api/configuration").json() == saved


def test_the_number_and_location_of_the_panels_are_kept_with_them(tmp_path: Path) -> None:
    """Nombre et emplacement des panneaux : gardés avec leur description, pour le dessin du toit."""
    with TestClient(create_app(_settings(tmp_path))) as api:
        api.put("/api/home", json=HOME.model_dump(mode="json"))
        solar = {"key": "solar", "behavior": "ProductionBehavior", "automation": "InformAutomation"}
        panels = {"arrays": [{"kwp": 1}], "inverter_kw": 1, "count": 2, "location": " Garage "}
        panels |= {"roof_rows": 1, "roof_row": "bottom", "roof_order": 1, "roof_rank": 3}
        body = {"devices": [{**solar, "panels": panels}]}
        assert api.put("/api/configuration", json=body).status_code == 200
        read = api.get("/api/configuration").json()["devices"]
        kept = next(d for d in read if d["key"] == "solar")["panels"]
        assert (kept["count"], kept["location"]) == (2, "Garage")
        assert kept["roof_rank"] == 3
        assert (kept["roof_rows"], kept["roof_row"], kept["roof_order"]) == (1, "bottom", 1)
        for wrong in (
            {"count": 0},
            {"count": 1.5},
            {"location": "x" * 61},
            {"roof_rows": 3},
            {"roof_row": "left"},
        ):
            refused = {"devices": [{**solar, "panels": {**panels, **wrong}}]}
            assert api.put("/api/configuration", json=refused).status_code == 422


@pytest.mark.parametrize("name", profiles.names())
def test_default_settings_are_valid_for_every_profile(name: str) -> None:
    """Lot 4.7 : qui ne déplie aucun réglage avancé enregistre les réglages par défaut, valides."""
    home = profiles.load(name).home
    defaults = configuration.effective(home, Configuration())
    assert all(settings.default for settings in defaults.devices)
    assert configuration.validate(home, defaults) == []


def test_water_heater_settings_are_saved_and_checked(tmp_path: Path) -> None:
    """Issue 455 : chauffe-eau thermodynamique, air extérieur, sonde et appoint ; à résistance,
    seul le type est gardé. Ces réglages n'ont de sens que sur un chauffe-eau."""
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    home_model.save(graph, HOME)
    heat_pump = WaterHeaterSettings(
        type=HeaterType.HEAT_PUMP,
        air=AirSource.OUTDOOR,
        air_sensor="sensor.outdoor_temperature",
        backup_below=-5,
    )
    wanted = Configuration(
        devices=[DeviceSettings(key="heater", behavior=Behavior.CYCLE, water_heater=heat_pump)]
    )

    configuration.save(graph, wanted)
    assert configuration.load(graph) == wanted
    assert configuration.validate(HOME, wanted) == []

    # À résistance : l'air, la sonde et l'appoint ne sont pas enregistrés.
    resistive = heat_pump.model_copy(update={"type": HeaterType.RESISTIVE})
    configuration.save(
        graph,
        Configuration(
            devices=[DeviceSettings(key="heater", behavior=Behavior.CYCLE, water_heater=resistive)]
        ),
    )
    found = configuration.load(graph).of("heater")
    assert found is not None and found.water_heater == WaterHeaterSettings()

    # Écart minimal entre deux chauffes : gardé quel que soit le type (17/12/2026).
    spaced = Configuration(
        devices=[
            DeviceSettings(
                key="heater",
                behavior=Behavior.CYCLE,
                water_heater=WaterHeaterSettings(min_gap_hours=12),
            )
        ]
    )
    configuration.save(graph, spaced)
    assert configuration.load(graph) == spaced

    misplaced = Configuration(
        devices=[DeviceSettings(key="washer", behavior=Behavior.CYCLE, water_heater=heat_pump)]
    )
    assert codes(configuration.validate(HOME, misplaced)) == [("water_heater_not_used", "washer")]
