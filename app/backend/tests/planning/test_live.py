"""Cycle en cours, même réponse partout (28/12/2026) : à 13 h 12, un séchage valait 0,38, 0,46 et
0,48 kWh selon l'écran, et un lave-linge arrêté était « en marche » sur sa carte."""

from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from tests.planning.test_journal import ENERGY, MODEL, POWER, TODAY, local
from tests.planning.test_under_way import BEFORE, WASHER, Day
from wattslot.aggregation import QUARTER, Aggregate
from wattslot.configuration import Behavior, Configuration, DeviceSettings
from wattslot.cycle_history import CycleLog, with_today
from wattslot.home_model import sensor_iri
from wattslot.house_history import LatestCycle, _live_runtimes, cycle_records, latest_cycle
from wattslot.planning import live
from wattslot.planning.appliances import Cycle
from wattslot.storage.raw import Reading

PARIS = ZoneInfo("Europe/Paris")
NAME = WASHER.name


@pytest.fixture
def day(tmp_path: Path) -> Day:
    return Day(tmp_path)


def drawn(
    day: Day, hour: int, minute: int = 0, ended: datetime | None = None
) -> list[dict[str, Any]]:
    """Les cycles de la frise à cet instant."""
    until = local(TODAY, hour, minute).astimezone(UTC)
    ends = {NAME: ended} if ended is not None else {}
    found = live.cycles_until(MODEL, None, day.raw, day.journal, until, {}, ends)
    return found.get(NAME, [])


def file(
    day: Day, hour: int, minute: int = 0, now: datetime | None = None, ended: datetime | None = None
) -> LatestCycle | None:
    """Le cycle en cours de la fiche, au même instant."""
    log = with_today(CycleLog(), day.at(hour, minute, ended))
    moment = now or local(TODAY, hour, minute).astimezone(UTC)
    return latest_cycle(log, day.raw.zone, moment)


def test_a_running_cycle_is_the_same_everywhere(day: Day) -> None:
    """Lancé sans demande : la frise et la fiche donnent le même départ et la même énergie."""
    day.run(local(TODAY, 10), 90)
    (bar,) = drawn(day, 10, 40)
    shown = file(day, 10, 40)
    assert bar["en_cours"] and "fin_a_confirmer" not in bar
    assert shown is not None and shown.state == "running" and shown.start is not None
    assert datetime.fromisoformat(bar["debut_iso"]) == shown.start
    assert bar["energie_kwh"] == pytest.approx(shown.energy_kwh, abs=0.01)
    # Sa courbe : un point par quart d'heure écoulé, rien au-delà de la dernière mesure.
    assert shown.minutes == 40 and len(shown.watts) == 3
    assert shown.watts == pytest.approx([600] * 3, abs=1) and shown.mean_w == pytest.approx(600, 2)
    assert shown.unheard_since is None


@pytest.mark.parametrize("steps", [True, False])
def test_the_curve_does_not_fall_when_a_quarter_begins(day: Day, steps: bool) -> None:
    """28/12/2026 : à puissance constante, la courbe tombait à chaque quart d'heure entamé, puis
    remontait minute après minute."""
    day.run(local(TODAY, 10), 90, steps=steps)
    for minute in range(2, 50):
        shown = file(day, 10, minute)
        assert shown is not None and shown.state == "running", minute
        assert shown.watts == pytest.approx([600] * len(shown.watts), abs=2), minute
        whole, begun = divmod(minute, 15)
        assert len(shown.watts) == max(1, whole + (begun >= 5)), minute


def test_a_slow_counter_does_not_flatten_the_curve(day: Day) -> None:
    """Compteur sans nouvelle valeur depuis le départ : la courbe suit la puissance mesurée, et
    l'énergie reste celle du compteur, partout la même."""
    day.run(local(TODAY, 10), 90, steps=False)
    shown = file(day, 10, 40)
    assert shown is not None and shown.watts == pytest.approx([600] * 3, abs=1)
    assert shown.energy_kwh == drawn(day, 10, 40)[0]["energie_kwh"]


def test_a_stopped_cycle_waits_everywhere_then_ends(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    (bar,) = drawn(day, 11, 45)
    shown = file(day, 11, 45)
    assert bar["en_cours"] and bar["fin_a_confirmer"]
    assert shown is not None and shown.state == "pending" and shown.end is not None
    assert datetime.fromisoformat(bar["fin_iso"]) == shown.end == local(TODAY, 11, 30)
    assert len(shown.watts) == 6  # la dernière courbe reste
    # Fenêtre de fusion passée : fini, sur la frise comme dans l'historique.
    (bar,) = drawn(day, 12, 1)
    assert not {"en_cours", "fin_a_confirmer"} & bar.keys() and file(day, 12, 1) is None


def test_a_short_pause_is_not_a_stop(day: Day) -> None:
    """29/12/2026 : quelques secondes sous le seuil entre deux brassages, et le lave-linge était
    dit « vient de s'arrêter » alors qu'il tournait."""
    day.run(local(TODAY, 10), 90)
    for minute in (31, 35):
        (bar,) = drawn(day, 11, minute)
        shown = file(day, 11, minute)
        assert bar["en_cours"] and "fin_a_confirmer" not in bar, minute
        assert shown is not None and shown.state == "running" and shown.end is None, minute
        assert bar["energie_kwh"] == pytest.approx(shown.energy_kwh, abs=0.01)
        assert shown.watts == pytest.approx([600] * 6, abs=2)
    # Au-delà, il est bien dit arrêté, à l'heure de sa dernière activité.
    (bar,) = drawn(day, 11, 36)
    shown = file(day, 11, 36)
    assert bar["fin_a_confirmer"] and shown is not None and shown.state == "pending"
    assert shown.end == local(TODAY, 11, 30)


def test_done_during_a_short_pause_ends_at_once(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    said = local(TODAY, 11, 31).astimezone(UTC)
    (bar,) = drawn(day, 11, 32, said)
    assert "en_cours" not in bar and file(day, 11, 32, ended=said) is None


def test_a_paused_cycle_goes_on_as_the_same_one(day: Day) -> None:
    day.run(local(TODAY, 10), 30)
    first = file(day, 10, 45)
    day.run(local(TODAY, 10, 55), 30)
    again = file(day, 11, 10)
    assert first is not None and again is not None
    assert (first.state, again.state) == ("pending", "running") and first.start == again.start
    (bar,) = drawn(day, 11, 10)
    assert bar["en_cours"] and "fin_a_confirmer" not in bar
    assert min(again.watts) < 300 and again.minutes == 70  # la pause se voit, le cycle est un


def test_consumption_after_done_continues_the_cycle(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    said = local(TODAY, 11, 33).astimezone(UTC)
    assert file(day, 11, 34, ended=said) is None
    day.run(local(TODAY, 11, 50), 40)
    again = file(day, 12, 10, ended=said)
    assert again is not None and again.state == "running" and again.start == local(TODAY, 10)
    bars = drawn(day, 12, 10, said)
    assert len(bars) == 1 and datetime.fromisoformat(bars[0]["debut_iso"]) == again.start


def test_interrupted_measures_keep_the_last_ones_and_say_so(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    now = local(TODAY, 13).astimezone(UTC)
    # Maison muette depuis 10 h 40 : ni fini, ni prolongé.
    shown = file(day, 10, 40, now)
    assert shown is not None and shown.state == "running" and shown.minutes == 40
    assert shown.unheard_since == local(TODAY, 10, 40)


def test_a_cycle_across_midnight_is_drawn_from_its_real_start(tmp_path: Path) -> None:
    day = Day(tmp_path, asleep=False)
    day.run(local(BEFORE, 23), 100)
    shown = file(day, 0, 20)
    assert shown is not None and shown.state == "running"
    assert shown.start == local(BEFORE, 23) and shown.day == BEFORE and shown.minutes == 80
    assert shown.energy_kwh == pytest.approx(0.8, abs=0.05) and len(shown.watts) == 6
    # Il n'entre pour autant ni dans les cycles établis, ni dans l'habitude.
    log = with_today(CycleLog(), day.at(0, 20))
    assert log.cycles == () and log.measured == ()


def test_a_cycle_across_midnight_keeps_its_own_measure(tmp_path: Path) -> None:
    """Chauffe-eau parti à 22 h, arrêté à 2 h 04 : l'historique le disait de 5 h, sans courbe, et
    seulement après 4 h ; d'ici là, sa fiche le disait encore à confirmer (29/12/2026)."""
    day = Day(tmp_path, asleep=False)
    day.run(local(BEFORE, 22), 244)
    waiting = with_today(CycleLog(), day.at(2, 20))
    assert waiting.cycles == () and waiting.under_way.latest is not None

    hourly = Cycle(local(BEFORE, 22), local(TODAY, 3), 2.4, hourly=True)
    found = day.at(2, 40)
    log = with_today(CycleLog(cycles=(hourly,)), found)
    (night,) = log.cycles
    assert (night.start, night.end) == (local(BEFORE, 22), local(TODAY, 2, 4))
    assert night.minutes == 244 and night.energy_kwh == pytest.approx(2.44, abs=0.02)
    assert len(night.shape) == 17 and night.night and not night.hourly
    now = local(TODAY, 2, 40).astimezone(UTC)
    assert latest_cycle(log, day.raw.zone, now) is None  # plus rien n'attend
    assert log.tally(BEFORE, BEFORE, TODAY, PARIS).count == 0  # veille inconnue du journal ici
    # Ni le plan ni l'habitude ne le voient.
    assert found.done == () and log.measured == ()

    # Une autre marche le même jour ne le fait pas disparaître.
    day.run(local(TODAY, 10), 90)
    later = with_today(CycleLog(), day.at(10, 40))
    assert later.cycles == (night,) and later.under_way.state == "running"


def test_the_night_is_recorded_apart_once_both_days_are_over(tmp_path: Path) -> None:
    day = Day(tmp_path, asleep=False)
    day._power(BEFORE - timedelta(days=1), [(local(BEFORE - timedelta(days=1), 12), 0.0)])
    day.run(local(BEFORE, 22), 244)
    after = TODAY + timedelta(days=1)
    day.journal.record_nights(WASHER, TODAY)
    assert day.journal.nights(WASHER) == []  # la seconde journée n'est pas finie
    day.journal.record_nights(WASHER, after)
    (night,) = day.journal.nights(WASHER)
    assert (night.start, night.end) == (local(BEFORE, 22), local(TODAY, 2, 4)) and night.night
    assert night.energy_kwh == pytest.approx(2.44, abs=0.02) and len(night.shape) == 17
    day.journal.record(WASHER, [BEFORE, TODAY])
    assert day.journal.cycles(WASHER, BEFORE, TODAY) == []
    assert day.journal.profile(WASHER, after).cycles == ()
    # Relu : la même ligne, rien de plus.
    changes = day.database.total_changes
    day.journal.record_nights(WASHER, after)
    assert day.database.total_changes == changes


def test_an_older_night_is_measured_on_the_quarters(tmp_path: Path) -> None:
    day = Day(tmp_path)
    start = datetime.combine(TODAY - timedelta(days=10), datetime.min.time(), PARIS)
    for k in range(192):
        on = 88 <= k < 105  # de 22 h à 2 h 15
        for entity, values in ((POWER, {"mean": 600.0 * on}), (ENERGY, {"energy_kwh": 0.15 * on})):
            day.reader.data[entity].append(
                Aggregate(
                    entity_id=entity,
                    period=QUARTER,
                    start=start + timedelta(minutes=15 * k),
                    **values,
                )
            )
    day.journal.record_nights(WASHER, TODAY)
    (night,) = day.journal.nights(WASHER)
    assert night.start == start + timedelta(hours=22) and night.minutes == 255
    assert night.energy_kwh == pytest.approx(2.55, abs=0.01)


def test_a_night_is_compared_but_teaches_nothing() -> None:
    def cycle(day: int, minutes: int, night: bool = False) -> Cycle:
        start = local(TODAY - timedelta(days=day), 10)
        return Cycle(start, start + timedelta(minutes=minutes), minutes / 100, night=night)

    usual = [cycle(k, 90) for k in range(20, 8, -1)]
    nights, last = [cycle(k, 250, True) for k in (7, 6, 5, 4, 3)], cycle(1, 250)
    alone = {r.start: r for r in cycle_records([*usual, last], [], PARIS)}
    log = CycleLog(cycles=(*usual, *nights, last), measured=(*usual, last))
    mixed = {r.start: r for r in cycle_records([*usual, *nights, last], [], PARIS, log)}
    assert all(mixed[c.start].unusual == "duration" for c in nights)
    assert mixed[last.start] == alone[last.start] and alone[last.start].unusual == "duration"


def test_an_unfinished_cycle_is_in_no_statistics(day: Day) -> None:
    day.run(local(TODAY, 8), 60)
    day.run(local(TODAY, 10), 90)
    for hour, minute in ((10, 40), (11, 45)):
        log = with_today(CycleLog(), day.at(hour, minute))
        assert len(log.cycles) == len(log.measured) == 1
        assert log.tally(TODAY, TODAY, TODAY, PARIS).count == 1
    assert len(with_today(CycleLog(), day.at(12, 1)).cycles) == 2
    assert len(day.recorded()) == 2  # la nuit inscrit les mêmes, une seule fois


def test_energy_since_the_last_closed_hour(day: Day) -> None:
    iri = sensor_iri("washer", ENERGY)
    points = [(9, 50, 1.0), (10, 0, 1.1), (10, 10, 1.2), (10, 30, 0.1), (10, 40, 0.3)]
    day.raw.write([Reading(ENERGY, iri, value, local(TODAY, h, m)) for h, m, value in points])
    start, until = local(TODAY, 10).astimezone(UTC), local(TODAY, 10, 45).astimezone(UTC)
    counters = {"washer": [iri], "dryer": ["urn:sans-releve"]}
    # 10 h pile compte dans l'heure qui commence ; remise à zéro à 10 h 30 ; sans relevé, rien.
    assert live.counted_since(day.raw, counters, start, until) == {"washer": 0.4}


def test_heard_until_is_the_last_reading_of_the_house() -> None:
    now = datetime(2026, 12, 28, 12, tzinfo=UTC)

    def state(*ages: int | None) -> SimpleNamespace:
        entities = [
            SimpleNamespace(last_time=None if age is None else now - timedelta(minutes=age))
            for age in ages
        ]
        return SimpleNamespace(
            ingestor=SimpleNamespace(status=lambda: SimpleNamespace(entities=entities))
        )

    assert live.heard_until(state(40, 3, None), now) == now - timedelta(minutes=3) + timedelta(
        microseconds=1
    )
    assert live.heard_until(state(None), now) is None
    assert live.heard_until(SimpleNamespace(), now) is None


def test_the_kept_plan_changes_only_by_its_cycles() -> None:
    content: dict[str, Any] = {
        "donnees_reelles_cache": {"autre": 1, live.DRAWN: {"a": [1], "b": [2]}},
        "plan": 3,
    }
    found = live.with_cycles(content, {"a": [{"energie_kwh": 1}]})
    assert found["plan"] == 3 and found["donnees_reelles_cache"]["autre"] == 1
    assert found["donnees_reelles_cache"][live.DRAWN] == {"a": [{"energie_kwh": 1}], "b": [2]}
    assert content["donnees_reelles_cache"][live.DRAWN]["a"] == [1]  # rien n'est réécrit


@pytest.mark.parametrize("aggregated", [True, False])
def test_a_cycle_goes_on_at_midnight_without_a_new_reading(
    tmp_path: Path, aggregated: bool
) -> None:
    """29/12/2026 : parti à 22 h, « en cours » à 23 h 59, il ne l'était plus à 0 h 01. Sa puissance
    ne changeait pas : rien n'était encore reçu du jour."""
    day = Day(tmp_path, asleep=False)
    power, energy = sensor_iri("washer", POWER), sensor_iri("washer", ENERGY)
    start = local(BEFORE, 22)
    moments = [start + timedelta(minutes=10 * n) for n in range(12)]  # jusqu'à 23 h 50
    day.raw.write([Reading(POWER, power, 700.0, moment) for moment in moments])
    day.raw.write([Reading(ENERGY, energy, 5 + 0.1 * n, m) for n, m in enumerate(moments)])
    if aggregated:
        quarter = local(TODAY, 0) - timedelta(minutes=15)
        day.reader.data[POWER].append(
            Aggregate(entity_id=POWER, period=QUARTER, start=quarter, mean=700.0, last=700.0)
        )
    shown = file(day, 0, 1)
    assert shown is not None and shown.state == "running" and shown.start == start
    assert shown.energy_kwh is not None and shown.energy_kwh >= 1.1
    (bar,) = drawn(day, 0, 1)
    assert bar["en_cours"] and datetime.fromisoformat(bar["debut_iso"]) == local(TODAY, 0)
    # Trop ancienne, la dernière valeur ne prouve plus rien (capteur débranché).
    assert day.at(1, 30).latest is None and drawn(day, 1, 30) == []


def test_a_cycle_over_before_midnight_does_not_come_back(tmp_path: Path) -> None:
    day = Day(tmp_path, asleep=False)
    iri = sensor_iri("washer", POWER)
    points = [(22, 0, 700.0), (23, 0, 700.0), (23, 40, 0.0)]
    day.raw.write([Reading(POWER, iri, watts, local(BEFORE, h, m)) for h, m, watts in points])
    assert day.at(0, 1).latest is None and drawn(day, 0, 1) == []


def test_a_continuous_run_is_read_at_the_same_moment(day: Day) -> None:
    """29/12/2026 : une filtration lancée à la main n'apparaissait qu'à la relecture du plan."""
    saved = Configuration(devices=[DeviceSettings(key=WASHER.key, behavior=Behavior.RUNTIME)])

    def bars(hour: int, minute: int) -> list[dict[str, Any]]:
        until = local(TODAY, hour, minute).astimezone(UTC)
        return _live_runtimes(SimpleNamespace(raw=day.raw), MODEL, saved, until).get(NAME, [])

    day.run(local(TODAY, 10), 30, 130.0)
    (running,) = bars(10, 3)
    assert running["en_cours"] and running["debut_iso"] == local(TODAY, 10).isoformat()
    (over,) = bars(10, 40)
    assert "en_cours" not in over and over["energie_kwh"] == pytest.approx(0.065, abs=0.001)
