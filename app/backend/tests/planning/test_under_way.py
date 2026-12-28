"""Cycles de la journée en cours (28/12/2026 : fini à 11 h 32, absent de l'historique à 11 h 55,
et jusqu'à minuit). Établis à la demande, sans rien inscrire, tels que la nuit les inscrira."""

from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from tests.planning.test_journal import ENERGY, MODEL, POWER, TODAY, QuarterReader, local
from wattslot.aggregation import QUARTER, Aggregate
from wattslot.cycle_history import CycleLog, with_today
from wattslot.home_model import sensor_iri
from wattslot.house_history import latest_cycle
from wattslot.planning.appliances import Cycle
from wattslot.planning.journal import CycleJournal, DayUnderWay, appliances
from wattslot.storage.database import open_database
from wattslot.storage.raw import RawStores, Reading

WASHER = appliances(MODEL)[0]
PARIS = ZoneInfo("Europe/Paris")
BEFORE = TODAY - timedelta(days=1)


class Day:
    def __init__(self, folder: Path, asleep: bool = True) -> None:
        self.raw, self.reader = RawStores(folder, "Europe/Paris"), QuarterReader()
        self.database = open_database(folder)
        self.journal = CycleJournal(self.database, self.raw, self.reader)
        self.counter = 50.0
        self._power(BEFORE, [(local(BEFORE, 12), 0.0)])  # la veille : la première du brut
        if asleep:  # sinon, déjà en marche à minuit
            self._power(TODAY, [(local(TODAY, 0, 1), 0.0)])

    def _power(self, day: date, points: list[tuple[datetime, float]]) -> None:
        iri = sensor_iri("washer", POWER)
        self.raw.write([Reading(POWER, iri, watts, moment) for moment, watts in points])

    def run(self, start: datetime, minutes: int, watts: float = 600.0, steps: bool = True) -> None:
        """Marche à puissance constante, puis l'arrêt ; le compteur suit."""
        moments = [start + timedelta(minutes=m) for m in range(minutes)]
        end = start + timedelta(minutes=minutes)
        self._power(TODAY, [*((m, watts) for m in moments), (end, 0.0)])
        iri, kwh = sensor_iri("washer", ENERGY), watts * minutes / 60_000
        self.raw.write(
            [
                Reading(ENERGY, iri, self.counter + kwh * m / minutes, start + timedelta(minutes=m))
                for m in (range(minutes + 1) if steps else (0, minutes))
            ]
        )
        self.counter += kwh

    def at(self, hour: int, minute: int = 0, ended: datetime | None = None) -> DayUnderWay:
        return self.journal.under_way(WASHER, local(TODAY, hour, minute).astimezone(UTC), ended)

    def recorded(self) -> list[Cycle]:
        self.journal.record(WASHER, [TODAY])
        return self.journal.cycles(WASHER, TODAY, TODAY)


@pytest.fixture
def day(tmp_path: Path) -> Day:
    return Day(tmp_path)


def hours(cycles: tuple[Cycle, ...] | list[Cycle]) -> list[tuple[str, str]]:
    return [
        (f"{c.start.astimezone(PARIS):%H:%M}", f"{c.end.astimezone(PARIS):%H:%M}") for c in cycles
    ]


def test_running_then_pending_then_established(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    running = day.at(10, 40)
    assert running.state == "running" and running.latest is not None and running.done == ()

    pending = day.at(11, 45)
    assert pending.state == "pending" and pending.done == ()
    assert pending.latest is not None and hours([pending.latest]) == [("10:00", "11:30")]
    # Rechargé pendant l'attente : la même réponse, rien n'est inscrit.
    assert day.at(11, 45) == pending
    assert day.database.execute("SELECT COUNT(*) FROM appliance_days").fetchone() == (0,)

    done = day.at(12, 1)
    assert hours(done.done) == [("10:00", "11:30")] and done.latest is None


def test_the_night_records_the_very_same_cycles(day: Day) -> None:
    day.run(local(TODAY, 8), 60)
    day.run(local(TODAY, 10), 90, 900.0)
    day.run(local(TODAY, 15), 45)
    today = day.at(23, 50).done
    assert len(today) == 3
    assert list(today) == day.recorded()


def test_done_spares_the_wait_but_a_new_start_brings_it_back(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    said = local(TODAY, 11, 33).astimezone(UTC)
    assert hours(day.at(11, 34, said).done) == [("10:00", "11:30")]
    # Reparti : même programme, un seul cycle, et sa pause suivante attend comme les autres.
    day.run(local(TODAY, 11, 50), 40)
    assert day.at(12, 10, said).state == "running" and day.at(12, 10, said).done == ()
    again = day.at(12, 40, said)
    assert again.done == () and again.latest is not None
    assert hours([again.latest]) == [("10:00", "12:30")]
    assert hours(day.at(13, 5, said).done) == [("10:00", "12:30")]


def test_a_long_pause_does_not_split_the_cycle(day: Day) -> None:
    day.run(local(TODAY, 10), 30)
    day.run(local(TODAY, 10, 55), 30)  # trempage de 25 min
    assert day.at(10, 50).done == ()
    assert hours(day.at(12).done) == [("10:00", "11:25")]


def test_cycles_that_follow_one_another(day: Day) -> None:
    day.run(local(TODAY, 8), 60)
    day.run(local(TODAY, 9, 40), 60)
    second = day.at(10, 50)
    assert hours(second.done) == [("08:00", "09:00")] and second.state == "pending"
    day.run(local(TODAY, 11, 20), 60)
    third = day.at(11, 40)
    assert hours(third.done) == [("08:00", "09:00"), ("09:40", "10:40")]
    assert third.state == "running" and third.latest is not None
    assert hours([third.latest])[0][0] == "11:20"


def test_a_house_gone_silent_proves_no_end(day: Day) -> None:
    """``now`` est le dernier instant mesuré : coupée à 11 h 35, la maison ne dit rien de plus."""
    day.run(local(TODAY, 10), 90)
    assert day.at(11, 35).state == "pending" and day.at(11, 35).done == ()


def test_no_reading_today_says_nothing(tmp_path: Path) -> None:
    empty = CycleJournal(
        open_database(tmp_path), RawStores(tmp_path, "Europe/Paris"), QuarterReader()
    )
    assert empty.under_way(WASHER, local(TODAY, 12).astimezone(UTC)) == DayUnderWay()


def test_a_cycle_across_midnight_has_no_start_of_its_own(day: Day) -> None:
    before = datetime.combine(TODAY, time(), PARIS) - timedelta(minutes=15)
    day.reader.data[POWER].append(
        Aggregate(entity_id=POWER, period=QUARTER, start=before, mean=600.0, last=600.0)
    )
    day.raw.write([Reading(POWER, sensor_iri("washer", POWER), 600.0, local(TODAY, 0, 0))])
    zone, now = day.raw.zone, local(TODAY, 0, 20).astimezone(UTC)
    found = day.at(0, 20)
    assert found.done == () and found.since_yesterday and found.latest is not None
    log = with_today(CycleLog(), found)
    shown = latest_cycle(log, zone, now)
    assert shown is not None
    assert (shown.day, shown.start, shown.energy_kwh) == (BEFORE, None, None)
    # Relu sur les heures : il est dans l'historique, plus rien n'attend.
    hourly = Cycle(local(BEFORE, 23), local(TODAY, 1), 1.0, hourly=True)
    assert latest_cycle(with_today(CycleLog(cycles=(hourly,)), found), zone, now) is None


def test_today_enters_the_counts_once(day: Day) -> None:
    day.run(local(TODAY, 10), 90)
    past = tuple(
        Cycle(local(BEFORE - timedelta(days=k), 9), local(BEFORE - timedelta(days=k), 10), 0.9)
        for k in (5, 3, 1)
    )
    log = CycleLog(cycles=past, measured=past, sources={c.start.date(): "raw" for c in past})
    first = TODAY.replace(day=1)
    # Rien d'établi : aujourd'hui n'est pas dit sans cycle.
    before = with_today(log, day.at(11, 45)).tally(first, TODAY, TODAY, PARIS)
    assert before.count == 3 and before.until == past[-1].start.date()
    after = with_today(log, day.at(12, 1))
    assert after.tally(first, TODAY, TODAY, PARIS).count == 4
    assert after.tally(TODAY, TODAY, TODAY, PARIS).count == 1
    assert after.tally(first, BEFORE, TODAY, PARIS).count == 3
    assert len(after.measured) == len({c.start for c in after.measured}) == 4


def test_an_hourly_reading_gives_way_to_the_measured_cycle(day: Day) -> None:
    day.run(local(TODAY, 1, 30), 60)
    hourly = Cycle(local(BEFORE, 23), local(TODAY, 3), 2.0, hourly=True)
    log = with_today(CycleLog(cycles=(hourly,)), day.at(5))
    assert [c.hourly for c in log.cycles] == [False]
