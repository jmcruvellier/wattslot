import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from wattslot import __version__
from wattslot.home_assistant import ConnectionState, HomeAssistantStatus, HomeSnapshot
from wattslot.ingress import SUPERVISOR_INGRESS_ADDRESS
from wattslot.main import SWITCH_INTERVAL_S, create_app
from wattslot.runtime import RunMode, Settings
from wattslot.storage.database import DATABASE_FILENAME
from wattslot.storage.graph import GRAPH_DIRNAME


def _settings(tmp_path: Path, **overrides: object) -> Settings:
    values: dict[str, object] = {
        "mode": RunMode.STANDALONE,
        "data_dir": tmp_path / "data",
        "static_dir": None,
        "home_assistant": None,
    }
    values.update(overrides)
    return Settings(**values)  # type: ignore[arg-type]


def test_health_without_home_assistant(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json() == {
        "version": __version__,
        "mode": "standalone",
        "read_only": False,
        "first_version": __version__,
        "connections": {
            "home_assistant": {
                "state": "not_configured",
                "version": None,
                "error": None,
                "error_code": None,
            }
        },
        "time_zone": None,
    }


def test_startup_creates_the_data_directory(tmp_path: Path) -> None:
    settings = _settings(tmp_path)

    with TestClient(create_app(settings)):
        pass

    assert (settings.data_dir / DATABASE_FILENAME).is_file()
    assert (settings.data_dir / GRAPH_DIRNAME).is_dir()


def test_startup_shortens_the_wait_behind_a_calculation(tmp_path: Path) -> None:
    """Une page attendait des secondes derrière la lecture anticipée des bilans (31/12/2026)."""
    before = sys.getswitchinterval()
    sys.setswitchinterval(0.005)  # valeur de Python, quoi qu'aient réglé les tests précédents
    try:
        with TestClient(create_app(_settings(tmp_path))):
            assert sys.getswitchinterval() == pytest.approx(SWITCH_INTERVAL_S)
    finally:
        sys.setswitchinterval(before)


def test_health_reports_addon_mode(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path, mode=RunMode.ADDON))
    with TestClient(app, client=(SUPERVISOR_INGRESS_ADDRESS, 50000)) as client:
        assert client.get("/api/health").json()["mode"] == "addon"


def test_serves_the_interface_when_built(tmp_path: Path) -> None:
    static_dir = tmp_path / "static"
    static_dir.mkdir()
    (static_dir / "index.html").write_text("<p>interface</p>", encoding="utf-8")

    with TestClient(create_app(_settings(tmp_path, static_dir=static_dir))) as client:
        assert client.get("/").text == "<p>interface</p>"
        assert client.get("/api/health").status_code == 200


def test_version_is_the_one_of_pyproject() -> None:
    """Une seule source pour la version (lot 6t.1) : celle de pyproject.toml."""
    import tomllib

    from wattslot import __version__

    pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
    assert __version__ == tomllib.loads(pyproject.read_text(encoding="utf-8"))["project"]["version"]


def test_health_gives_the_home_time_zone(tmp_path: Path) -> None:
    """Fuseau de HA, pour que l'interface affiche les heures du plan à l'heure de la maison."""
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        app.state.home_assistant = SimpleNamespace(
            status=HomeAssistantStatus(ConnectionState.CONNECTED, version="2026.9.4"),
            snapshot=HomeSnapshot(config={"time_zone": "Pacific/Auckland"}),
        )
        found = client.get("/api/health").json()

    assert found["time_zone"] == "Pacific/Auckland"
