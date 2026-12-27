"""Historique consultable des cycles : complet, partiel ou inconnu, le même pour tous les écrans."""

from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from wattslot.cycle_history import CycleLog, shown
from wattslot.planning.appliances import Cycle

PARIS = ZoneInfo("Europe/Paris")
TODAY = date(2026, 12, 27)


def cycle(day: date, kwh: float = 1.0, hourly: bool = False) -> Cycle:
    start = datetime(day.year, day.month, day.day, 10, tzinfo=PARIS)
    return Cycle(start, start + timedelta(hours=1), kwh, hourly=hourly)


def days(first: date, last: date, source: str) -> dict[date, str]:
    return {first + timedelta(days=k): source for k in range((last - first).days + 1)}


def test_a_month_known_from_the_17th_is_said_partial() -> None:
    """Le journal d'une installation commençait le 17 novembre : huit cycles étaient annoncés
    pour tout le mois."""
    first = date(2026, 11, 17)
    log = CycleLog(
        cycles=tuple(cycle(first + timedelta(days=k)) for k in range(0, 14, 2)),
        sources=days(first, TODAY - timedelta(days=1), "raw"),
    )

    november = log.tally(date(2026, 11, 1), date(2026, 11, 30), TODAY, PARIS)
    assert (november.count, november.known, november.days) == (7, 14, 30)
    assert (november.knowledge, november.since) == ("partial", first)

    december = log.tally(date(2026, 12, 1), date(2026, 12, 31), TODAY, PARIS)
    assert (december.count, december.knowledge, december.days) == (0, "complete", 26)

    october = log.tally(date(2026, 10, 1), date(2026, 10, 31), TODAY, PARIS)
    assert (october.count, october.knowledge, october.since) == (0, "unknown", None)


def test_a_count_from_the_hours_is_a_minimum() -> None:
    day = date(2026, 10, 3)
    log = CycleLog(cycles=(cycle(day, hourly=True),), sources={day: "hours"})
    found = log.tally(day, day, TODAY, PARIS)
    assert (found.count, found.at_least, found.knowledge) == (1, True, "complete")


def test_a_cycle_is_judged_by_those_of_its_season() -> None:
    summer = cycle(date(2026, 7, 1), 0.8)
    winter = cycle(date(2026, 12, 1), 3.0)
    small = cycle(date(2026, 12, 3), 0.2)
    assert shown([summer, winter, small]) == (summer, winter)
    # Un bloc de deux charges, reconstruit, n'écarte pas un cycle mesuré à côté de lui.
    block = cycle(date(2026, 12, 2), 4.0, hourly=True)
    assert shown([block, cycle(date(2026, 12, 3), 1.0)]) == (block, cycle(date(2026, 12, 3), 1.0))
