"""Types précis d'une « Autre consommation » (note 36, 01/01/2027)."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import get_args

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_shapes import shacl_issues
from wattslot import configuration, home_model, natures
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Nature
from wattslot.home_model import HomeDevice, HomeModel
from wattslot.main import create_app
from wattslot.storage.database import open_database
from wattslot.storage.graph import GraphStore


def load(key: str, name: str, nature: Nature | None = None, **more: object) -> HomeDevice:
    return HomeDevice.model_validate(
        {"key": key, "kind": "OtherLoad", "name": name, "sensors": [], "nature": nature, **more}
    )


@pytest.mark.parametrize(
    ("name", "nature"),
    [
        ("Frigo", Nature.REFRIGERATOR),
        ("Cave à Vin", Nature.WINE_COOLER),
        ("TV du salon", Nature.TELEVISION),
        ("Réfrigérateur-congélateur", Nature.REFRIGERATOR),
        ("Four micro-ondes", Nature.MICROWAVE),
        ("Pompe à chaleur", Nature.HEAT_PUMP),
        ("Kühlschrank", Nature.REFRIGERATOR),
        ("Wine fridge", Nature.WINE_COOLER),
        ("Horno", Nature.OVEN),
        ("Lavastoviglie", None),  # un autre type de la bibliothèque, jamais proposé ici
        ("Luidspreker", Nature.SPEAKER),
        ("E-bike", Nature.ELECTRIC_BIKE),
        # Un nom qui ne dit rien, ou deux choses à la fois.
        ("Bureau", None),
        ("PC cuisine", None),
        ("Pompe à chaleur piscine", None),
        ("TV et lampe", None),
        ("Multiprise TV", None),
        ("Apple TV", None),
        ("Fire TV", None),
        ("Plug Four", None),
        ("Aire portátil", None),
        ("Water heater", None),
        ("Fourgon", None),
    ],
)
def test_the_name_tells_the_type(name: str, nature: Nature | None) -> None:
    assert natures.recognize(name) is nature


def test_every_type_has_an_icon_words_and_a_class() -> None:
    assert set(get_args(natures.Icon)) == {*Nature, "OtherLoad"}
    assert {*Nature} <= set(natures.words())
    library = Path(home_model.__file__).parent / "ontology/library/home-energy.ttl"
    text = library.read_text("utf-8")
    for nature in Nature:
        assert f"<#{nature}> a owl:Class ;\n    rdfs:subClassOf <#OtherLoad> ;" in text
    # Un mot ne désigne qu'un type.
    known = [word for found in natures.words().values() for word in found]
    assert sorted(known) == sorted(set(known))


def test_a_type_is_kept_in_the_graph(tmp_path: Path) -> None:
    graph = GraphStore(tmp_path)
    home = HomeModel(devices=[load("a", "Frigo", Nature.REFRIGERATOR), load("b", "Bureau")])

    home_model.save(graph, home)

    assert home_model.load(graph).devices == home.devices


def test_only_an_other_load_has_one() -> None:
    assert load("a", "x", Nature.HOB, kind="Dryer").nature is None
    assert load("a", "x", Nature.HOB, custom_type="mine").nature is None


def test_proposals_are_accepted_kept_or_stopped(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as client:
        devices = [
            load("fridge", "Frigo"),
            load("tv", "TV"),
            load("desk", "Bureau"),
            load("dryer", "Sèche-linge", kind="Dryer"),
        ]
        home = HomeModel(devices=devices).model_dump(mode="json")
        assert client.put("/api/home", json=home).status_code == 200

        found = client.get("/api/home/natures").json()
        assert {p["key"]: p["nature"] for p in found["proposals"]} == {
            "fridge": "Refrigerator",
            "tv": "Television",
        }
        assert found["others"] == 1
        saved = client.get("/api/home").json()
        assert all(d["nature"] is None for d in saved["devices"])  # rien sans accord

        # Un type accepté, l'autre laissé tel quel : plus rien à proposer.
        choices = {"fridge": "Refrigerator", "tv": None}
        left = client.post("/api/home/natures", json={"choices": choices}).json()
        assert left == {"proposals": [], "others": 1}
        saved = {d["key"]: d for d in client.get("/api/home").json()["devices"]}
        assert (saved["fridge"]["kind"], saved["fridge"]["nature"]) == ("OtherLoad", "Refrigerator")

        # Un formulaire qui ne connaît pas ce champ le garde ; « Autre consommation » l'enlève.
        for device in home["devices"]:
            del device["nature"]
        kept = client.put("/api/home", json=home).json()
        assert next(d for d in kept["devices"] if d["key"] == "fridge")["nature"] == "Refrigerator"
        home["devices"][0]["nature"] = None
        client.put("/api/home", json=home)
        assert client.get("/api/home/natures").json()["proposals"] == []

        home["devices"].append({**home["devices"][1], "key": "lamp", "name": "Lampe"})
        client.put("/api/home", json=home)
        assert len(client.get("/api/home/natures").json()["proposals"]) == 1
        client.post("/api/home/natures/off")
        assert client.get("/api/home/natures").json() == {"proposals": [], "others": 0}


def test_a_type_alone_does_not_change_the_plan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        changes: list[dict[str, object]] = []

        async def changed(**told: object) -> None:
            changes.append(told)

        monkeypatch.setattr(app.state.recalculation, "changed", changed)
        home = HomeModel(devices=[load("fridge", "Frigo")]).model_dump(mode="json")
        client.put("/api/home", json=home)
        assert len(changes) == 1

        home["devices"][0]["nature"] = "Refrigerator"
        saved = client.put("/api/home", json=home).json()
        assert saved["devices"][0]["nature"] == "Refrigerator"
        assert len(changes) == 1

        home["devices"][0]["name"] = "Réfrigérateur"
        client.put("/api/home", json=home)
        assert len(changes) == 2


def test_a_typed_home_conforms_to_the_shapes() -> None:
    home = HomeModel(devices=[load(n.value, n.value, n) for n in Nature])

    assert shacl_issues(home, configuration.effective(home, Configuration())) == set()


def test_a_device_kind_is_never_a_type() -> None:
    assert not {*DeviceKind} & {*Nature}


def test_simultaneous_refusals_add_up(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    keys = [f"d{i}" for i in range(24)]
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda key: natures.refuse(database, keys={key}), keys))
        natures.refuse(database, off=True)
    saved = natures.refusals(database)
    assert saved.off and saved.kept == sorted(keys)
