"""Historique consultable des cycles : complet, partiel ou inconnu, le même pour tous les écrans."""

from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

from wattslot.assistant.tools import cycles_text
from wattslot.cycle_history import CycleLog, as_big_as, shown
from wattslot.detection import DeviceKind
from wattslot.planning.appliances import Cycle
from wattslot.planning.journal import Appliance, CycleJournal
from wattslot.storage.database import open_database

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


class Hours:
    """Compteur dont seules quelques heures ont consommé."""

    def __init__(self, used: dict[datetime, float], until: datetime) -> None:
        self.used = {m.astimezone(UTC): kwh for m, kwh in used.items()}
        self.until = until

    def hour_energy(self, _: str, start: datetime, end: datetime) -> dict[datetime, float]:
        found, moment = {}, start.astimezone(UTC)
        while moment < min(end, self.until):
            found[moment] = self.used.get(moment, 0.0)
            moment += timedelta(hours=1)
        return found


def test_a_cycle_across_midnight_is_counted_once(tmp_path: Path) -> None:
    """Chauffe-eau lancé à 22h, fini à 5h : la mesure de chaque journée l'écarte, et le mois
    en annonçait deux de moins que le compteur."""

    def at(day: int, hour: int) -> datetime:
        return datetime(2026, 11, day, tzinfo=PARIS) + timedelta(hours=hour)

    def run(day: int, hour: int, length: int, kwh: float) -> dict[datetime, float]:
        return {at(day, hour + k): kwh / length for k in range(length)}

    used = {
        **run(11, 22, 7, 2.8),  # passe minuit : absent des deux journées
        **run(14, 23, 5, 2.5),  # passe minuit, mais déjà mesuré à partir de minuit
        **run(16, 10, 3, 2.0),  # en pleine journée : la mesure fait foi
        **run(17, 23, 3, 0.2),  # trop petit pour un cycle de cette saison
        **run(19, 22, 5, 2.5),  # encore en marche à la dernière heure connue
    }
    database = open_database(tmp_path)
    measured = [replace(cycle(date(2026, 11, 15), 2.4), start=at(15, 0), end=at(15, 4))]
    with database:
        database.executemany(
            "INSERT INTO appliance_days VALUES ('ballon', ?, 'raw', '[]')",
            [(date(2026, 11, day).isoformat(),) for day in range(10, 20)],
        )
    journal = CycleJournal(
        database,
        cast(Any, SimpleNamespace(zone=PARIS)),
        cast(Any, Hours(used, at(20, 3).astimezone(UTC))),
    )
    heater = Appliance("ballon", "Ballon", DeviceKind.WATER_HEATER, (), (("sensor.x", "x"),))
    nights = journal.night_cycles(heater, date(2026, 11, 1), date(2026, 11, 30), measured)
    found = as_big_as(nights, measured)
    kept = [c for c in shown([*measured, *found]) if c.hourly]
    assert [(c.start.astimezone(PARIS), round(c.energy_kwh, 2)) for c in kept] == [
        (at(11, 22), 2.8)
    ]
    # L'apprentissage ne le voit pas, et le compte le dit reconstitué sans devenir un minimum.
    assert journal.cycles(heater, date(2026, 11, 1), date(2026, 11, 30)) == []
    log = CycleLog(cycles=shown([*measured, *found]), sources=journal.known_days(heater))
    tally = log.tally(date(2026, 11, 10), date(2026, 11, 19), TODAY, PARIS)
    assert (tally.count, tally.rebuilt, tally.at_least) == (2, 1, False)
    assert cycles_text(tally, "fr").startswith("2, dont 1 reconstitué")
    database.close()


def test_a_cycle_is_judged_by_those_of_its_season() -> None:
    summer = cycle(date(2026, 7, 1), 0.8)
    winter = cycle(date(2026, 12, 1), 3.0)
    small = cycle(date(2026, 12, 3), 0.2)
    assert shown([summer, winter, small]) == (summer, winter)
    # Un bloc de deux charges, reconstruit, n'écarte pas un cycle mesuré à côté de lui.
    block = cycle(date(2026, 12, 2), 4.0, hourly=True)
    assert shown([block, cycle(date(2026, 12, 3), 1.0)]) == (block, cycle(date(2026, 12, 3), 1.0))
