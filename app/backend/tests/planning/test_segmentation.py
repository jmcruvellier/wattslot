"""Charges enchaînées, reconnues d'après l'habitude de l'équipement (``segmentation``).

Puissances simulées à la minute : un sèche-linge (palier de 480 W, 150 min) et un lave-linge
(chauffe, long brassage, essorage), détectés par les vraies règles de leur type.
"""

import json
from datetime import UTC, date, datetime, timedelta

import pytest

from wattslot.detection import DeviceKind
from wattslot.house_history import cycle_records, unusual, usual_of
from wattslot.planning.appliances import (
    RULES,
    Cycle,
    Observation,
    activity_segments,
    cycle_shape,
    measure_cycles,
    pauses_of,
    profile_from_cycles,
)
from wattslot.planning.journal import CycleJournal, appliances, separated_actual
from wattslot.planning.segmentation import Habit, habit_of, separate

from .test_journal import MODEL, TODAY, setup  # noqa: F401

START = datetime(2026, 9, 1, 8, tzinfo=UTC)
DRYER = [330.0] * 15 + [390.0] * 15 + [440.0] * 15 + [485.0] * 75 + [430.0] * 20 + [110.0] * 10
WASHER = [900.0] * 25 + [80.0] * 60 + [220.0] * 12


def readings(watts: list[float], start: datetime = START) -> list[Observation]:
    return [(start + timedelta(minutes=i), value) for i, value in enumerate(watts)]


def measured(kind: DeviceKind, watts: list[float], start: datetime = START) -> list[Cycle]:
    points = readings([*watts, 0.0], start)
    return measure_cycles(kind, points, [], points[-1][0] + timedelta(hours=1))


def usual_loads(kind: DeviceKind, load: list[float]) -> list[Cycle]:
    """Huit charges d'une semaine sur l'autre, de durée et de puissance un peu différentes."""
    found = []
    for week in range(8):
        cut = [w * (0.94 + 0.015 * week) for w in load[: len(load) - week]]
        found += measured(kind, cut, START - timedelta(days=7 * (week + 1), minutes=4 * week))
    return found


def habit(kind: DeviceKind = DeviceKind.DRYER, load: list[float] = DRYER) -> Habit:
    found = habit_of(usual_loads(kind, load))
    assert found is not None
    return found


def loads(kind: DeviceKind, watts: list[float], known: Habit) -> list[Cycle]:
    """Charges reconnues ; l'énergie mesurée est toujours conservée."""
    cycles: list[Cycle] = []
    for cycle in measured(kind, watts):
        split = separate(cycle, known)
        assert sum(c.energy_kwh for c in split.cycles) + split.outside_kwh == pytest.approx(
            cycle.energy_kwh
        )
        assert split.outside_kwh >= -1e-9
        cycles += split.cycles
    return cycles


@pytest.mark.parametrize(
    ("kind", "load"), [(DeviceKind.DRYER, DRYER), (DeviceKind.WASHING_MACHINE, WASHER)]
)
@pytest.mark.parametrize("gap", [4, 10, 18])
@pytest.mark.parametrize("between_w", [0.0, 24.0])
def test_two_loads_in_a_row(
    kind: DeviceKind, load: list[float], gap: int, between_w: float
) -> None:
    watts = [*load, *[between_w] * gap, *load]
    assert len(measured(kind, watts)) == 1  # la détection seule n'en voit qu'un
    first, second = loads(kind, watts, habit(kind, load))
    assert first.split and second.split and not first.uncertain
    assert first.start == START
    assert first.minutes == pytest.approx(len(load), abs=1)  # borné à la minute par la pause
    assert second.start == START + timedelta(minutes=len(load) + gap)
    # Le quart d'heure du changement va à une seule charge : partage à 12 % près, total exact.
    assert first.energy_kwh == pytest.approx(second.energy_kwh, rel=0.12)


def test_two_loads_well_apart() -> None:
    found = loads(DeviceKind.DRYER, [*DRYER, *[0.0] * 90, *DRYER], habit())
    assert len(found) == 2 and not any(c.split or c.uncertain for c in found)


def test_three_loads_in_a_row() -> None:
    watts = [*DRYER, *[20.0] * 8, *DRYER, *[20.0] * 12, *DRYER]
    assert len(loads(DeviceKind.DRYER, watts, habit())) == 3


def test_long_cycle_stays_whole() -> None:
    """Programme deux fois plus long, sans creux : un seul cycle, et rien de douteux."""
    watts = [*DRYER[:120], *[470.0] * 170, *DRYER[120:]]
    (found,) = loads(DeviceKind.DRYER, watts, habit())
    assert not found.split and not found.uncertain
    assert found.minutes == len(watts)


def test_cycle_with_pauses_stays_whole() -> None:
    watts = [*DRYER[:40], *[0.0] * 6, *DRYER[40:80], *[0.0] * 8, *DRYER[80:]]
    (found,) = loads(DeviceKind.DRYER, watts, habit())
    assert not found.split and not found.uncertain


def test_washer_phases_are_not_loads() -> None:
    (found,) = loads(DeviceKind.WASHING_MACHINE, WASHER, habit(DeviceKind.WASHING_MACHINE, WASHER))
    assert not found.split and not found.uncertain


def test_doubtful_cycle_is_kept_whole_and_left_out() -> None:
    """Deux périodes de travail dont l'une ne ressemble pas à une charge : dit, pas corrigé."""
    odd = [*DRYER, *[0.0] * 15, *[900.0] * 20, *[150.0] * 160]
    (found,) = loads(DeviceKind.DRYER, odd, habit())
    assert found.uncertain and not found.split
    usual = usual_loads(DeviceKind.DRYER, DRYER)
    assert profile_from_cycles([*usual, found]) == profile_from_cycles(usual)
    assert usual_of([*usual, found]) == usual_of(usual)
    assert unusual(found, usual) is None
    assert cycle_records([*usual, found], [], UTC)[0].uncertain  # type: ignore[arg-type]


def test_drum_turning_after_the_end() -> None:
    """Fonction anti-froissage : 1 h 30 au ralenti, avec de courtes pointes, après la charge."""
    tail = ([20.0] * 14 + [90.0]) * 6
    (alone,) = loads(DeviceKind.DRYER, [*DRYER, *tail], habit())
    assert alone.minutes < len(DRYER) + 20
    assert len(loads(DeviceKind.DRYER, [*DRYER, *tail, *DRYER], habit())) == 2


def test_standby_above_the_threshold() -> None:
    """Veille à 18 W, au-dessus du seuil d'arrêt : elle relie les deux charges sans les cacher."""
    watts = [*DRYER, *[18.0] * 75, *DRYER, *[18.0] * 100]
    first, second = loads(DeviceKind.DRYER, watts, habit())
    assert first.minutes == pytest.approx(150, abs=1)
    assert second.minutes == pytest.approx(150, abs=15)


def running(watts: list[float]) -> list[Cycle]:
    points = readings(watts)
    until = points[-1][0] + timedelta(minutes=1)
    rules = RULES[DeviceKind.DRYER]
    (cycle,) = activity_segments(points, until, rules.threshold_w, rules.merge_min, 0.01)
    assert cycle.running
    whole = Cycle(
        cycle.start,
        cycle.end,
        cycle.energy_kwh,
        True,
        shape=cycle_shape(points, cycle.start, cycle.end),
        pauses=pauses_of(points, cycle, rules.threshold_w),
    )
    split = separate(whole, habit())
    assert sum(c.energy_kwh for c in split.cycles) + split.outside_kwh == pytest.approx(
        whole.energy_kwh
    )
    return list(split.cycles)


def test_running_cycle() -> None:
    assert [c.running for c in running(DRYER[:90])] == [True]
    # Reprise trop récente pour être sûr : rien n'est coupé.
    assert [c.running for c in running([*DRYER, *[20.0] * 10, *DRYER[:10]])] == [True]
    first, second = running([*DRYER, *[20.0] * 10, *DRYER[:60]])
    assert (first.running, second.running) == (False, True)
    assert second.start == START + timedelta(minutes=160)
    # Au ralenti depuis une heure : la charge est finie.
    assert [c.running for c in running([*DRYER, *[20.0] * 60])] == [False]


def test_missing_readings() -> None:
    """Une heure sans relevé garde la dernière valeur : pas de creux, donc pas de coupure."""
    points = readings([*DRYER, *[20.0] * 10, *DRYER, 0.0])
    holed = [p for p in points if not timedelta(minutes=125) <= p[0] - START < timedelta(hours=3)]
    until = points[-1][0] + timedelta(hours=1)
    (cycle,) = measure_cycles(DeviceKind.DRYER, holed, [], until)
    assert not separate(cycle, habit()).cycles[0].split
    assert separate(Cycle(START, START + timedelta(hours=5), 2.0), habit()).cycles[0].minutes == 300


def test_no_habit_no_cut() -> None:
    """Trop peu de cycles, ou des cycles trop différents (chauffe-eau) : rien n'est touché."""
    usual = usual_loads(DeviceKind.DRYER, DRYER)
    assert habit_of(usual[:4]) is None
    varied = [
        c for m in (40, 90, 150, 200, 260, 330) for c in measured(DeviceKind.DRYER, [800] * m)
    ]
    assert habit_of(varied) is None
    (whole,) = measured(DeviceKind.DRYER, [*DRYER, *[0.0] * 10, *DRYER])
    assert separate(whole, None).cycles == (whole,)


def test_learning_without_the_doubles() -> None:
    """Quatre doubles parmi douze cycles : l'habitude est celle d'une seule charge."""
    usual = usual_loads(DeviceKind.DRYER, DRYER)
    doubles = [
        c
        for k in range(4)
        for c in measured(
            DeviceKind.DRYER, [*DRYER, *[20.0] * 10, *DRYER], START + timedelta(days=k)
        )
    ]
    known = habit_of([*usual, *doubles])
    split = [load for c in [*usual, *doubles] for load in separate(c, known).cycles]
    assert len(split) == 16
    before, after = usual_of([*usual, *doubles]), usual_of(split)
    assert before is not None and after is not None
    assert len(before.high_w) > 20 and len(after.high_w) <= 11
    assert after.minutes == pytest.approx(148, abs=4)


def test_journal_is_never_rewritten(setup: tuple[CycleJournal, object, object]) -> None:  # noqa: F811
    """La séparation se refait à la lecture : le journal garde la mesure, le résultat est le même
    à chaque fois."""
    journal, _, _ = setup
    appliance = next(a for a in appliances(MODEL) if a.kind is DeviceKind.WASHING_MACHINE)
    known = usual_loads(DeviceKind.WASHING_MACHINE, WASHER)
    double = measured(DeviceKind.WASHING_MACHINE, [*WASHER, *[0.0] * 10, *WASHER])
    from wattslot.planning.journal import _encode

    with journal._database as database:
        database.executemany(
            "INSERT INTO appliance_days VALUES (?, ?, 'raw', ?)",
            [(appliance.key, c.start.date().isoformat(), _encode([c])) for c in [*known, *double]],
        )
    stored = database.execute("SELECT * FROM appliance_days ORDER BY day").fetchall()
    first, last = date(2026, 1, 1), date(2026, 12, 31)
    found = journal.cycles(appliance, first, last)
    assert len(journal.recorded_cycles(appliance, first, last)) == 9 and len(found) == 10
    assert journal.cycles(appliance, first, last) == found
    assert database.execute("SELECT * FROM appliance_days ORDER BY day").fetchall() == stored
    # Journal écrit par une version précédente : sans pauses, la coupure est au quart d'heure.
    for key, day, _, text in stored:
        old = [{k: v for k, v in c.items() if k != "pauses"} for c in json.loads(text)]
        database.execute(
            "UPDATE appliance_days SET cycles = ? WHERE device_key = ? AND day = ?",
            (json.dumps(old), key, day),
        )
    assert len(journal.cycles(appliance, first, last)) == 10


QUICK = [900.0] * 15 + [80.0] * 25 + [220.0] * 10  # lavage rapide : la moitié d'un ordinaire


def quick_alone() -> list[Cycle]:
    return [
        c
        for k in range(3)
        for c in measured(
            DeviceKind.WASHING_MACHINE, QUICK, START - timedelta(days=3 * k + 2, hours=3)
        )
    ]


def test_two_short_loads() -> None:
    """Deux lavages rapides durent comme un lavage ordinaire : reconnus parce que l'équipement
    en a déjà fait seuls, et qu'une vraie pause les sépare."""
    usual = usual_loads(DeviceKind.WASHING_MACHINE, WASHER)
    known = habit_of([*usual, *quick_alone()])
    assert known is not None
    pair = [*QUICK, *[0.0] * 10, *QUICK]
    assert len(pair) < 1.6 * known.minutes
    first, second = loads(DeviceKind.WASHING_MACHINE, pair, known)
    assert first.split and second.split
    assert first.minutes == pytest.approx(50, abs=2)
    assert second.minutes == pytest.approx(50, abs=2)
    assert first.energy_kwh == pytest.approx(second.energy_kwh, rel=0.12)
    # Sans vraie pause entre les deux, ou sans programme court connu : rien n'est coupé.
    assert len(loads(DeviceKind.WASHING_MACHINE, [*QUICK, *QUICK], known)) == 1
    unknown = habit_of(usual)
    assert unknown is not None
    assert len(loads(DeviceKind.WASHING_MACHINE, pair, unknown)) == 1


def test_idle_start_is_not_a_load() -> None:
    """Une première demi-heure presque à l'arrêt : rien à comparer, et pas d'erreur."""
    late = [*[12.0] * 35, *[900.0] * 5, *[0.0] * 10, *DRYER[:60]]
    assert len(loads(DeviceKind.DRYER, late, habit())) == 1


def test_twin_halves_are_doubtful() -> None:
    """Deux périodes identiques, une vraie pause, et rien de tel dans l'habitude : peut-être deux
    charges courtes. C'est dit, pas corrigé."""
    half = [900.0] * 10 + [350.0] * 35
    (found,) = loads(DeviceKind.DRYER, [*half, *[0.0] * 15, *half], habit())
    assert found.uncertain and not found.split


def test_paused_programme_done_before_stays_whole() -> None:
    """Un programme qui marque toujours sa pause : ses deux moitiés ne sont pas deux charges."""
    paused = [*QUICK, *[0.0] * 10, *QUICK]
    usual = usual_loads(DeviceKind.WASHING_MACHINE, paused)
    known = habit_of([*usual, *quick_alone()])
    assert known is not None
    (found,) = loads(DeviceKind.WASHING_MACHINE, paused, known)
    assert not found.split and not found.uncertain


def _write(journal: CycleJournal, key: str, cycles: list[Cycle]) -> None:
    from wattslot.planning.journal import _encode

    with journal._database as database:
        database.executemany(
            "INSERT INTO appliance_days VALUES (?, ?, 'raw', ?)",
            [(key, c.start.date().isoformat(), _encode([c])) for c in cycles],
        )


def test_old_cycles_keep_their_cut(setup: tuple[CycleJournal, object, object]) -> None:  # noqa: F811
    """Un an plus tard, l'équipement fait des cycles deux fois plus longs : ceux d'avant restent
    séparés comme ils l'étaient, avec les mêmes départs (les notes du carnet y tiennent)."""
    journal, _, _ = setup
    appliance = next(a for a in appliances(MODEL) if a.kind is DeviceKind.WASHING_MACHINE)
    double = measured(DeviceKind.DRYER, [*DRYER, *[20.0] * 10, *DRYER])
    _write(journal, appliance.key, [*usual_loads(DeviceKind.DRYER, DRYER), *double])
    after = [
        c
        for k in range(6)
        for c in measured(DeviceKind.DRYER, DRYER, START + timedelta(days=5 * k + 3))
    ]
    _write(journal, appliance.key, after)
    first, last = date(2026, 1, 1), date(2026, 10, 31)
    before = journal.cycles(appliance, first, last)
    assert sum(c.split for c in before) == 2

    long = [w for w in DRYER for _ in range(2)]
    later = [
        c
        for k in range(80)
        for c in measured(DeviceKind.DRYER, long, START + timedelta(days=4 * k + 90))
    ]
    _write(journal, appliance.key, later)
    assert journal.cycles(appliance, first, last) == before
    # Les nouveaux ne sont pas pris pour deux charges d'autrefois.
    recent = journal.cycles(appliance, date(2027, 3, 1), date(2027, 12, 31))
    assert recent and not any(c.split or c.uncertain for c in recent)


def test_archived_day_is_drawn_from_the_journal(
    setup: tuple[CycleJournal, object, object],  # noqa: F811
) -> None:
    """Vue Hier d'avant la correction : la barre unique devient deux charges à la lecture, et le
    plan archivé n'est pas modifié."""
    journal, _, _ = setup
    appliance = next(a for a in appliances(MODEL) if a.kind is DeviceKind.WASHING_MACHINE)
    (double,) = measured(DeviceKind.DRYER, [*DRYER, *[20.0] * 10, *DRYER])
    _write(journal, appliance.key, [*usual_loads(DeviceKind.DRYER, DRYER), double])
    midnight = {  # coupé par minuit : le journal ne l'a pas, l'archive le garde
        "debut_iso": "2026-09-01T00:00:00+02:00",
        "fin_iso": "2026-09-01T01:00:00+02:00",
        "energie_kwh": 0.4,
    }
    bar = {
        "debut_iso": double.start.isoformat(),
        "fin_iso": double.end.isoformat(),
        "energie_kwh": round(double.energy_kwh, 3),
    }
    drawn = {appliance.name: [midnight, bar], "Autre": [bar]}
    content = {"donnees_reelles_cache": {"equipements_reels_horaire": drawn}, "x": 1}
    kept = json.dumps(content)

    found = separated_actual(content, journal, MODEL, None, START.date())
    bars = found["donnees_reelles_cache"]["equipements_reels_horaire"]
    assert bars[appliance.name][0] == midnight and len(bars[appliance.name]) == 3
    assert sum(b["energie_kwh"] for b in bars[appliance.name][1:]) == pytest.approx(
        double.energy_kwh, abs=0.05
    )
    assert bars["Autre"] == [bar] and found["x"] == 1
    assert json.dumps(content) == kept
    assert separated_actual({"x": 1}, journal, MODEL, None, START.date()) == {"x": 1}
