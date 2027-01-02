"""Préparation d'une version : main n'annonce jamais une version pas encore publiée (issue 624)."""

import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

SCRIPT = Path(__file__).parents[3] / "app" / "scripts" / "version.py"


@pytest.fixture
def version(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    spec = importlib.util.spec_from_file_location("version_script", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    files = {
        "ADDON": 'name: WattSlot\nversion: "1.1.0"\nslug: wattslot\n',
        "BACKEND": '[project]\nversion = "1.1.0"\n',
        "FRONTEND": json.dumps({"version": "1.1.0"}),
        "LOCK": json.dumps({"version": "1.1.0", "packages": {"": {"version": "1.1.0"}}}),
        "CHANGELOG": "# Changelog\n\n## 1.1.1\n\n- Done\n",
    }
    for name, text in files.items():
        path = tmp_path / name
        path.write_text(text, encoding="utf-8")
        monkeypatch.setattr(module, name, path)
    return module


def _run(module: ModuleType, *arguments: str) -> int:
    code: int = module.main(["version.py", *arguments])
    return code


def test_preparing_leaves_the_published_version_to_home_assistant(version: ModuleType) -> None:
    assert _run(version, "1.1.1") == 0
    assert version.current() == {
        "extension": "1.1.0",
        "serveur": "1.1.1",
        "interface": "1.1.1",
        "verrou": "1.1.1",
    }
    assert _run(version, "--check") == 0


def test_announced_once_published(version: ModuleType) -> None:
    _run(version, "1.1.1")
    assert _run(version, "--publiee") == 0
    assert set(version.current().values()) == {"1.1.1"}


def test_check_refuses_an_extension_ahead_or_files_apart(version: ModuleType) -> None:
    version.ADDON.write_text('version: "1.1.10"\n', encoding="utf-8")
    assert _run(version, "--check") == 1
    version.ADDON.write_text('version: "1.1.0"\n', encoding="utf-8")
    version.FRONTEND.write_text('{"version": "1.0.9"}', encoding="utf-8")
    assert _run(version, "--check") == 1
