"""Première version de l'installation : notée à la création de la base, jamais devinée."""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from wattslot import __version__, installation
from wattslot.main import create_app
from wattslot.runtime import RunMode, Settings
from wattslot.storage.database import DATABASE_FILENAME, LEGACY_DATABASE_FILENAME, open_database


def _served(data_dir: Path) -> object:
    settings = Settings(
        mode=RunMode.STANDALONE, data_dir=data_dir, static_dir=None, home_assistant=None
    )
    with TestClient(create_app(settings)) as client:
        return client.get("/api/health").json()["first_version"]


def test_a_new_installation_keeps_its_first_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert _served(tmp_path) == __version__
    assert not installation.is_new(tmp_path)
    monkeypatch.setattr(installation, "__version__", "9.9.9")
    database = open_database(tmp_path)
    installation.record_first_version(database)  # déjà notée : elle ne change plus
    assert installation.first_version(database) == __version__
    database.close()


@pytest.mark.parametrize("name", [DATABASE_FILENAME, LEGACY_DATABASE_FILENAME])
def test_an_updated_installation_has_no_first_version(tmp_path: Path, name: str) -> None:
    open_database(tmp_path).close()
    source = sqlite3.connect(tmp_path / DATABASE_FILENAME)
    source.execute("PRAGMA journal_mode=DELETE")
    source.close()
    (tmp_path / DATABASE_FILENAME).rename(tmp_path / name)
    assert _served(tmp_path) is None
