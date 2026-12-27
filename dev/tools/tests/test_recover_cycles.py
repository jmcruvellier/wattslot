"""Récupération des cycles détaillés : seulement ce qui manque, sans perte et réversible."""

import json
import sqlite3
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest

from tools import recover_cycles
from tools.recover_cycles import BACKUP, UNDO, main, plan_of, rows_of
from wattslot.aggregation import HOUR, Aggregate
from wattslot.detection import DeviceKind
from wattslot.planning.journal import Appliance, CycleJournal
from wattslot.storage.database import DATABASE_FILENAME, open_database

PARIS = ZoneInfo("Europe/Paris")
DRYER = "dryer-sensor-example"
TODAY = datetime.now(PARIS).date()
OLD = TODAY - timedelta(days=85)  # au-delà des quarts d'heure gardés


def cycle(day: date, start: float, end: float, kwh: float) -> dict[str, Any]:
    midnight = datetime(day.year, day.month, day.day, tzinfo=PARIS)
    quarters = round((end - start) * 4)
    return {
        "start": (midnight + timedelta(hours=start)).isoformat(),
        "end": (midnight + timedelta(hours=end)).isoformat(),
        "energy_kwh": kwh,
        "from_counter": True,
        "shape": [1 / quarters] * quarters,
        "pauses": [],
    }


TWO = [cycle(OLD, 12.75, 15, 0.93), cycle(OLD, 15.5, 18, 1.10)]
BLOCK = [cycle(OLD, 12, 19, 2.06) | {"shape": []}]
Given = tuple[str, date, str, Sequence[dict[str, Any]]]


def base(folder: Path, rows: Sequence[Given], sensor: str = "sensor.example") -> Path:
    folder.mkdir()
    database = open_database(folder)
    with database:
        database.executemany(
            "INSERT INTO appliance_days VALUES (?, ?, ?, ?)",
            [(key, day.isoformat(), source, json.dumps(c)) for key, day, source, c in rows],
        )
    database.close()
    home = {"devices": [{"key": DRYER, "sensors": [{"role": "Energy", "entity_id": sensor}]}]}
    (folder / "home.json").write_text(json.dumps(home), encoding="utf-8")
    return folder / DATABASE_FILENAME


def content(path: Path) -> dict[tuple[str, str], tuple[str, str]]:
    database = sqlite3.connect(path)
    try:
        return rows_of(database)
    finally:
        database.close()


def run(action: str, production: Path, trial: Path, out: Path, *more: str) -> int:
    paths = {
        "--production": production,
        "--essai": trial,
        "--sortie": out,
        "--appareils-production": production.with_name("home.json"),
        "--appareils-essai": trial.with_name("home.json"),
    }
    return main([action, *(str(x) for pair in paths.items() for x in pair), *more])


def day(back: int) -> date:
    return OLD + timedelta(days=back)


@pytest.fixture
def pair(tmp_path: Path) -> tuple[Path, Path]:
    production = base(
        tmp_path / "production",
        [
            (DRYER, OLD, "hours", BLOCK),
            (DRYER, day(4), "raw", [cycle(day(4), 10, 12, 1.0)]),
            (DRYER, day(6), "hours", [cycle(day(6), 22, 26, 1.5)]),  # passe minuit
            (DRYER, day(8), "hours", [cycle(day(8), 9, 12, 3.0)]),
            (DRYER, TODAY - timedelta(days=1), "raw", [cycle(TODAY - timedelta(1), 9, 11, 1.2)]),
        ],
    )
    trial = base(
        tmp_path / "essai",
        [
            (DRYER, OLD, "recheck", TWO),
            (DRYER, day(2), "quarters", [cycle(day(2), 8, 10, 1.1)]),  # absente
            (DRYER, day(3), "recheck", []),  # vide et douteuse
            (DRYER, day(4), "raw", [cycle(day(4), 10, 12, 9.9)]),  # détaillée des deux côtés
            (DRYER, day(6), "quarters", []),  # le détail écarte un cycle coupé par minuit
            (DRYER, day(8), "quarters", [cycle(day(8), 9, 11, 1.0)]),  # énergies différentes
            (DRYER, day(10), "hours", [cycle(day(10), 9, 12, 1.0)]),
            ("autre", day(2), "raw", [cycle(day(2), 8, 10, 1.1)]),
        ],
    )
    return production, trial


def plan_id(out: Path) -> str:
    return str(json.loads((out / "simulation.json").read_text(encoding="utf-8"))["fingerprint"])


def test_the_simulation_changes_nothing_and_says_why(
    pair: tuple[Path, Path], tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    production, trial = pair
    before = production.read_bytes(), trial.read_bytes()
    assert run("simuler", production, trial, tmp_path / "out") == 0
    assert (production.read_bytes(), trial.read_bytes()) == before
    result = json.loads((tmp_path / "out" / "simulation.json").read_text(encoding="utf-8"))
    assert [c[1] for c in result["copies"]] == [OLD.isoformat(), day(2).isoformat()]
    assert {(d, reason) for _, d, reason in result["left_days"]} == {
        (day(2).isoformat(), "appareil_different"),
        (day(3).isoformat(), "essai_a_revoir"),
        (day(6).isoformat(), "cycle_non_couvert"),
        (day(8).isoformat(), "energie_differente"),
    }
    assert all(result["checks"].values()), result["checks"]
    assert "NON" not in capsys.readouterr().out


def test_it_applies_once_and_can_be_undone(pair: tuple[Path, Path], tmp_path: Path) -> None:
    production, trial = pair
    out = tmp_path / "out"
    before = content(production)
    assert run("appliquer", production, trial, out, "--plan", "autre") == 2
    assert content(production) == before and not (out / UNDO).exists()
    run("simuler", production, trial, out)
    assert run("appliquer", production, trial, out, "--plan", plan_id(out)) == 0
    after = content(production)
    assert json.loads(after[DRYER, OLD.isoformat()][1]) == TWO
    kept = {k: v for k, v in before.items() if k[1] != OLD.isoformat()}
    assert kept.items() <= after.items() and len(after) == len(before) + 1
    assert content(out / BACKUP) == before
    # Recommencer ne change rien, et n'écrase pas la sauvegarde.
    again = tmp_path / "again"
    run("simuler", production, trial, again)
    assert run("appliquer", production, trial, again, "--plan", plan_id(again)) == 0
    assert content(production) == after and not (again / UNDO).exists()
    # Une journée mesurée depuis reste, et une reprise de l'historique n'empêche pas d'annuler.
    database = sqlite3.connect(production)
    new = (DRYER, TODAY.isoformat(), "raw", "[]")
    with database:
        database.execute("INSERT INTO appliance_days VALUES (?, ?, ?, ?)", new)
        database.execute("UPDATE appliance_days SET source = 'recheck' WHERE source = 'quarters'")
    database.close()
    assert run("annuler", production, trial, out) == 0
    assert content(production) == {**before, new[:2]: new[2:]}


def test_it_refuses_what_would_be_lost_or_mixed_up(tmp_path: Path) -> None:
    detail: list[Given] = [(DRYER, OLD, "raw", TWO)]
    trial = base(tmp_path / "essai", detail)
    # Version d'avant le correctif : aucune journée reconstituée, le journal serait effacé.
    old = base(tmp_path / "ancienne", [])
    assert run("simuler", old, trial, tmp_path / "a") == 0
    assert run("appliquer", old, trial, tmp_path / "a", "--plan", plan_id(tmp_path / "a")) == 2
    assert content(old) == {}
    # Même clé, autre capteur : ce n'est pas le même appareil.
    other = base(tmp_path / "autre", [(DRYER, OLD, "hours", BLOCK)], sensor="sensor.other")
    before = content(other)
    run("simuler", other, trial, tmp_path / "b")
    assert run("appliquer", other, trial, tmp_path / "b", "--plan", plan_id(tmp_path / "b")) == 0
    assert content(other) == before


def test_a_recovered_cycle_does_not_overlap_its_neighbours() -> None:
    night = [cycle(OLD - timedelta(days=1), 22, 25, 1.0)]
    early = [cycle(OLD, 0.5, 2, 1.0)]
    production = {(DRYER, (OLD - timedelta(days=1)).isoformat()): ("hours", json.dumps(night))}
    trial = {(DRYER, OLD.isoformat()): ("raw", json.dumps(early))}
    copies, left = plan_of(production, trial, None, TODAY)
    assert copies == [] and list(left.values()) == ["chevauche_un_voisin"]


def test_a_recovered_day_survives_what_the_application_does_next(
    pair: tuple[Path, Path], tmp_path: Path
) -> None:
    """Reprise de l'historique, puis journal complété : les heures ne remplacent pas le détail."""
    production, trial = pair
    out = tmp_path / "out"
    run("simuler", production, trial, out)
    run("appliquer", production, trial, out, "--plan", plan_id(out))

    class Hours:
        """Plus de quarts d'heure ; les heures d'un seul bloc, chaque jour."""

        def read(self, entity: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
            found = []
            moment = start.astimezone(UTC)
            while period == HOUR and moment < end:
                kwh = 0.3 if 12 <= moment.astimezone(PARIS).hour < 19 else 0.0
                found.append(Aggregate(entity_id=entity, period=HOUR, start=moment, energy_kwh=kwh))
                moment += timedelta(hours=1)
            return found

    database = open_database(production.parent)
    with database:
        database.execute("UPDATE appliance_days SET source = 'recheck' WHERE source = 'quarters'")
    raw = SimpleNamespace(zone=PARIS, days=lambda: [])
    journal = CycleJournal(cast(Any, database), cast(Any, raw), cast(Any, Hours()))
    dryer = Appliance(DRYER, "Sèche-linge", DeviceKind.DRYER, (), (("sensor.example", "x"),))
    for _ in range(2):
        journal.record_recent(dryer, TODAY)
        journal.complete(dryer, OLD - timedelta(days=5), TODAY - timedelta(days=1))
        found = journal.recorded_cycles(dryer, OLD, day(2))
        assert [round(c.energy_kwh, 2) for c in found] == [0.93, 1.10, 1.1]
        assert all(c.shape for c in found)
    assert journal.hourly_cycles(dryer, day(3), day(3))  # une journée inconnue, elle, se complète
    database.close()


def test_the_real_schema_is_the_one_read(tmp_path: Path) -> None:
    path = base(tmp_path / "vide", [])
    assert recover_cycles.inventory(rows_of(recover_cycles.read_only(path))) == {}
