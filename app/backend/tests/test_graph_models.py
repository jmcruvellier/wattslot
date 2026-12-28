"""Maison et réglages lus une fois tant que le graphe ne change pas (``GraphStore.model``)."""

from pathlib import Path

import pytest

from wattslot import home_model
from wattslot.detection import DeviceKind
from wattslot.home_model import HomeDevice, HomeModel
from wattslot.storage.graph import GraphStore


def _home(name: str) -> HomeModel:
    return HomeModel(
        devices=[HomeDevice(key="a", kind=DeviceKind.OTHER_LOAD, name=name, sensors=[])]
    )


def test_a_model_is_read_again_only_after_a_change(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    graph = GraphStore(tmp_path)
    home_model.save(graph, _home("Four"))
    reads: list[int] = []
    read = home_model._load

    def counted(store: GraphStore) -> HomeModel:
        reads.append(1)
        return read(store)

    monkeypatch.setattr(home_model, "_load", counted)

    first = home_model.load(graph)
    first.devices[0].name = "Modifié par un écran"  # sa copie, pas celle des autres
    assert home_model.load(graph).devices[0].name == "Four"
    assert len(reads) == 1

    home_model.save(graph, _home("Plaque"))
    assert home_model.load(graph).devices[0].name == "Plaque"
    assert len(reads) == 2
