"""Énergie horaire des bilans (energy_hours) : jours établis lus une fois, derniers jours relus."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from wattslot.energy_hours import EnergyHours, Saved
from wattslot.storage.database import open_database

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


def test_settled_days_are_read_once_even_in_the_current_month() -> None:
    source = Source()
    hours = EnergyHours(source)
    first = hours.of("sensor.a", local(4, 10), local(6, 2), PARIS, "x", NOW)
    second = hours.of("sensor.a", local(4, 10), local(6, 2), PARIS, "x", NOW)

    assert first == second == source.__class__()("", *_utc(local(4, 10), local(6, 2)))
    assert len(source.reads) == 3  # avril, mai et le début de juin, une fois chacun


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


def test_the_last_days_are_read_each_time() -> None:
    """Le brut peut encore les compléter : quatre jours."""
    source = Source()
    hours = EnergyHours(source)
    for _ in range(2):
        found = hours.of("sensor.a", local(6, 1), local(6, 20), PARIS, "x", NOW)

    assert found == Source()("", *_utc(local(6, 1), local(6, 20)))
    assert source.reads == [
        _utc(local(6, 1), local(6, 16)),
        _utc(local(6, 16), local(6, 20)),
        _utc(local(6, 16), local(6, 20)),
    ]


def test_the_next_day_completes_what_is_kept() -> None:
    source = Source()
    hours = EnergyHours(source)
    hours.of("sensor.a", local(6, 1), local(6, 10), PARIS, "x", NOW)
    later = hours.of("sensor.a", local(6, 1), local(6, 17), PARIS, "x", NOW + timedelta(days=1))

    assert later == Source()("", *_utc(local(6, 1), local(6, 17)))
    assert source.reads[1:] == [_utc(local(6, 16), local(6, 17))]


def test_a_month_that_just_ended_waits_for_its_last_days() -> None:
    source = Source()
    hours = EnergyHours(source)
    just_after = datetime(2026, 6, 2, tzinfo=UTC)
    for _ in range(2):
        hours.of("sensor.a", local(5, 30), local(5, 31), PARIS, "x", just_after)

    assert source.reads == [_utc(local(5, 30), local(5, 31))] * 2


def test_settled_months_survive_a_restart(tmp_path: Path) -> None:
    """Rouverts depuis la base : le graphe n'est relu que pour les derniers jours."""
    database = open_database(tmp_path)
    source = Source()
    span = (local(4, 10), local(6, 18))
    first = EnergyHours(source, Saved(database)).of("sensor.a", *span, PARIS, ("x", None), NOW)
    source.reads.clear()

    again = EnergyHours(source, Saved(database)).of("sensor.a", *span, PARIS, ("x", None), NOW)

    assert again == first == Source()("", *_utc(*span))
    assert source.reads == [_utc(local(6, 16), local(6, 18))]
    # Autre reprise de l'historique : rien de gardé ne vaut plus.
    source.reads.clear()
    EnergyHours(source, Saved(database)).of("sensor.a", *span, PARIS, ("y", None), NOW)
    assert len(source.reads) == 4


def test_late_statistics_are_seen_in_settled_days(tmp_path: Path) -> None:
    """Un fournisseur muet une semaine, puis de retour : ses heures ne restent pas absentes."""
    known: dict[datetime, float] = {}

    def read(_: str, start: datetime, end: datetime) -> dict[datetime, float]:
        return {m: v for m, v in known.items() if start <= m < end}

    hours = EnergyHours(read, Saved(open_database(tmp_path)))
    span = (local(6, 1), local(6, 19))
    assert hours.of("linky:a", *span, PARIS, "x", NOW) == {}

    late = datetime(2026, 6, 3, 10, tzinfo=UTC)
    known[late] = 1.5
    hours.forget("linky:a", late, PARIS, NOW)

    assert hours.of("linky:a", *span, PARIS, "x", NOW) == {late: 1.5}


def test_the_last_hours_forget_nothing(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    hours = EnergyHours(Source(), Saved(database))
    hours.of("sensor.a", local(6, 1), local(6, 10), PARIS, "x", NOW)
    hours.forget("sensor.a", NOW - timedelta(hours=2), PARIS, NOW)

    rows = database.execute("SELECT entity_id, month, length(hours) FROM energy_months").fetchall()
    assert rows == [("sensor.a", date(2026, 6, 1).isoformat(), 15 * 24 * 8)]


def test_the_first_read_tells_how_far_it_went(tmp_path: Path) -> None:
    """Mois établis en entier seulement ; ceux d'une reprise de l'historique sont à relire."""
    saved = Saved(open_database(tmp_path))
    hours = EnergyHours(Source(), saved)

    def progress(own: EnergyHours, **marks: str) -> tuple[int, int]:
        return own.progress(marks, date(2026, 1, 1), date(2026, 12, 31), PARIS, NOW)

    assert progress(hours, a="x", b="x") == (0, 10)  # janvier à mai, deux compteurs
    hours.of("a", local(1, 1), local(6, 19), PARIS, "x", NOW)
    assert progress(hours, a="x", b="x") == (5, 10)
    # Après un redémarrage, d'après la base ; reprise refaite : rien n'est plus à jour.
    again = EnergyHours(Source(), saved)
    assert progress(again, a="x", b="x") == (5, 10)
    assert progress(again, a="y", b="x") == (0, 10)
