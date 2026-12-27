"""Énergie horaire des bilans (energy_hours) : mois terminés lus une fois, mois en cours relu."""

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from wattslot.energy_hours import EnergyHours

PARIS = ZoneInfo("Europe/Paris")
NOW = datetime(2026, 6, 20, 12, tzinfo=UTC)


class Source:
    """Compteur qui compte 1 kWh par heure, sauf à 3 h UTC (pas de mesure)."""

    def __init__(self) -> None:
        self.reads: list[tuple[datetime, datetime]] = []

    def __call__(self, _: str, start: datetime, end: datetime) -> dict[datetime, float]:
        self.reads.append((start, end))
        found, moment = {}, start
        while moment < end:
            if moment.hour != 3:
                found[moment] = 1.0
            moment += timedelta(hours=1)
        return found


def local(month: int, day: int, hour: int = 0) -> datetime:
    return datetime(2026, month, day, hour, tzinfo=PARIS)


def test_a_finished_month_is_read_once_and_the_current_one_each_time() -> None:
    source = Source()
    hours = EnergyHours(source)
    first = hours.of("sensor.a", local(4, 10), local(6, 2), PARIS, "x", NOW)
    second = hours.of("sensor.a", local(4, 10), local(6, 2), PARIS, "x", NOW)

    assert first == second == source.__class__()("", *_utc(local(4, 10), local(6, 2)))
    assert len(source.reads) == 4  # avril et mai une fois, juin deux fois


def _utc(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    return start.astimezone(UTC), end.astimezone(UTC)


def test_missing_hours_stay_missing_and_clock_changes_are_kept() -> None:
    hours = EnergyHours(Source())
    # Passage à l'heure d'été : 23 heures, moins celle sans mesure.
    day = hours.of("sensor.a", local(3, 29), local(3, 30), PARIS, "x", NOW)

    assert len(day) == 22
    assert datetime(2026, 3, 29, 3, tzinfo=UTC) not in day


def test_a_new_import_of_the_history_is_read_again() -> None:
    source = Source()
    hours = EnergyHours(source)
    hours.of("sensor.a", local(4, 1), local(4, 2), PARIS, "x", NOW)
    hours.of("sensor.a", local(4, 1), local(4, 2), PARIS, "y", NOW)

    assert len(source.reads) == 2


def test_a_month_that_just_ended_is_not_kept() -> None:
    source = Source()
    hours = EnergyHours(source)
    just_after = datetime(2026, 6, 2, tzinfo=UTC)
    for _ in range(2):
        hours.of("sensor.a", local(5, 1), local(5, 2), PARIS, "x", just_after)

    assert len(source.reads) == 2
