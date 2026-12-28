"""Relevés bruts : ``flush`` espacés (volume ou temps écoulé), relevés lisibles avant."""

import threading
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from wattslot.storage import raw as raw_module
from wattslot.storage.raw import (
    FLUSH_INTERVAL,
    TRIPLES_PER_READING,
    RawStores,
    Reading,
)

START = datetime(2026, 10, 16, 8, tzinfo=UTC)


def readings(count: int, offset: int = 0) -> list[Reading]:
    return [
        Reading("sensor.p", "http://example.org/p", float(i), START + timedelta(seconds=offset + i))
        for i in range(count)
    ]


def test_flush_after_an_interval_and_readings_readable_before(tmp_path: Path) -> None:
    clock = [0.0]
    stores = RawStores(tmp_path, "Europe/Paris", clock=lambda: clock[0])
    day = stores.day_of(START)

    stores.write(readings(10))
    assert stores._unflushed[day] == 10 * TRIPLES_PER_READING  # pas encore vidé sur disque
    assert len(stores.readings(START, START + timedelta(hours=1))) == 10  # mais lisible

    clock[0] = FLUSH_INTERVAL.total_seconds()
    stores.write(readings(5, offset=100))
    assert stores._unflushed[day] == 0


def test_flush_after_a_volume(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(raw_module, "FLUSH_TRIPLES", 40)
    stores = RawStores(tmp_path, "Europe/Paris", clock=lambda: 0.0)
    day = stores.day_of(START)

    stores.write(readings(9))
    assert stores._unflushed[day] == 36
    stores.write(readings(1, offset=50))
    assert stores._unflushed[day] == 0


def test_explicit_flush_and_removal(tmp_path: Path) -> None:
    stores = RawStores(tmp_path, "Europe/Paris", clock=lambda: 0.0)
    day = stores.day_of(START)
    stores.write(readings(3))
    stores.flush()
    assert stores._unflushed[day] == 0
    stores.write(readings(3, offset=10))
    stores.remove_day(day)
    assert day not in stores._unflushed and stores.days() == []


def test_a_store_in_use_is_not_closed_by_another_thread(tmp_path: Path) -> None:
    """Conservation de 30 jours : un fil ouvre plus de journées que ``OPEN_STORES`` pendant
    qu'un autre se sert encore d'un magasin. Fermé puis rouvert, ce magasin était refusé par le
    verrou de RocksDB ; il reste ouvert jusqu'à ce qu'il soit rendu."""
    stores = RawStores(tmp_path)
    days = [START + timedelta(days=d) for d in range(raw_module.OPEN_STORES + 3)]
    for moment in days:
        stores.write([Reading("sensor.p", "http://example.org/p", 1.0, moment)])
    first = stores.day_of(days[0])

    with stores._using(first) as held:
        for moment in days[1:]:
            assert stores.count(stores.day_of(moment)) == 1  # ouvre les autres journées
        assert first in stores._open  # pas fermé : un fil s'en sert
        held.flush()

    # Rendu : la limite est de nouveau tenue, et la journée se relit (rouverte sans verrou).
    assert len(stores._open) <= raw_module.OPEN_STORES
    assert stores.count(first) == 1


def test_removal_waits_for_a_reader(tmp_path: Path) -> None:
    """La conservation supprime une journée qu'un autre fil lit encore : elle attend qu'il l'ait
    rendue, au lieu d'effacer le dossier d'un magasin ouvert."""
    stores = RawStores(tmp_path)
    stores.write(readings(3))
    day = stores.day_of(START)

    with stores._using(day):
        remover = threading.Thread(target=stores.remove_day, args=(day,))
        remover.start()
        remover.join(0.3)
        assert remover.is_alive()  # attend le lecteur
        assert stores.days() == [day]
    remover.join(5)

    assert not remover.is_alive()
    assert stores.days() == [] and day not in stores._open


def test_a_read_during_removal_waits_and_does_not_recreate_the_day(tmp_path: Path) -> None:
    """Une lecture demandée pendant la suppression attend qu'elle soit finie, puis ne trouve
    rien : elle ne recrée pas un dossier vide pour la journée supprimée."""
    stores = RawStores(tmp_path)
    stores.write(readings(3))
    day = stores.day_of(START)
    found: list[object] = []

    with stores._using(day):
        remover = threading.Thread(target=stores.remove_day, args=(day,))
        remover.start()
        remover.join(0.3)  # la suppression a commencé : elle attend le premier lecteur
        reader = threading.Thread(
            target=lambda: found.append(stores.readings(START, START + timedelta(hours=1)))
        )
        reader.start()
        reader.join(0.3)
        assert reader.is_alive()  # attend la fin de la suppression
    remover.join(5)
    reader.join(5)

    assert found == [[]]
    assert stores.days() == [] and stores.count(day) == 0 and stores.days() == []
    assert not stores._users


def test_a_copy_for_a_run_reads_each_day_once_and_returns_the_same_readings(
    tmp_path: Path,
) -> None:
    """Copie d'un calcul (``kept``) : mêmes relevés que la lecture par requête, bornes à la
    milliseconde comprises ; chaque journée lue une fois ; l'original relit toujours tout."""
    stores = RawStores(tmp_path, "Europe/Paris")
    two_days = [
        Reading("sensor.p", "http://example.org/p", float(i), START + timedelta(minutes=37 * i))
        for i in range(80)
    ]
    stores.write([*two_days, *readings(5, offset=7200)])
    kept = stores.kept()
    windows = [
        (START, START + timedelta(days=2)),
        (START + timedelta(hours=3), START + timedelta(hours=30, microseconds=1500)),
        (START + timedelta(minutes=37, microseconds=400), START + timedelta(minutes=74)),
        (START - timedelta(days=3), START - timedelta(days=2)),  # aucune journée
    ]

    for start, end in windows:
        assert sorted(kept.readings(start, end)) == sorted(stores.readings(start, end))

    assert kept.days_read == 3 and kept.seconds_reading >= 0.0  # du 16 au 18, heure de Paris
    assert stores.days_read == 0
    later = Reading("sensor.p", "http://example.org/p", 99.0, START + timedelta(hours=1, seconds=1))
    stores.write([later])
    window = (START, START + timedelta(hours=2))
    assert later.time in {t for _, t, _ in stores.readings(*window)}
    assert later.time not in {t for _, t, _ in kept.readings(*window)}  # lu avant : figé


def _asked(stores: RawStores, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Journées demandées aux magasins, donc relues sur disque."""
    asked: list[str] = []
    reserve = stores._reserve

    def noted(day: date, create: bool) -> Any:
        if not create:
            asked.append(day.isoformat())
        return reserve(day, create)

    monkeypatch.setattr(stores, "_reserve", noted)
    return asked


def _one(value: float, moment: datetime, sensor: str = "urn:a") -> Reading:
    return Reading(f"sensor.{sensor[-1]}", sensor, value, moment)


def test_a_sensor_is_read_once_then_followed_in_memory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Les écrans relisent les mêmes capteurs chaque minute : le magasin n'est lu qu'une fois."""
    stores = RawStores(tmp_path)
    noon = datetime(2026, 12, 28, 12, 0, 0, 123456, tzinfo=UTC)
    first = [_one(i, noon + timedelta(minutes=i)) for i in range(5)]
    stores.write([_one(-1, noon - timedelta(days=1)), *first])
    asked = _asked(stores, monkeypatch)
    start, end = noon - timedelta(days=2), noon + timedelta(days=1)
    before = stores.readings_of(["urn:a"], start, end)["urn:a"]
    assert [value for _, value in before] == [-1, 0, 1, 2, 3, 4]
    assert len(asked) == 2
    stores.write([_one(9, noon + timedelta(minutes=9)), _one(5, noon, "urn:b")])
    after = stores.readings_of(["urn:a"], start, end)["urn:a"]
    assert after == [*before, (noon.replace(microsecond=123000) + timedelta(minutes=9), 9)]
    assert len(asked) == 2
    assert after == without_memory(stores).readings_of(["urn:a"], start, end)["urn:a"]
    # Bornes : début compris, fin exclue, comme le magasin.
    window = (noon + timedelta(minutes=1), noon + timedelta(minutes=3))
    assert [v for _, v in stores.readings_of(["urn:a"], *window)["urn:a"]] == [1, 2]


def without_memory(stores: RawStores) -> RawStores:
    """Les mêmes magasins, sans rien en mémoire."""
    found = stores.kept()
    found._held = {}
    return found


def test_older_readings_written_later_are_read_again(tmp_path: Path) -> None:
    stores = RawStores(tmp_path)
    noon = datetime(2026, 12, 28, 12, tzinfo=UTC)
    start, end = noon - timedelta(hours=2), noon + timedelta(hours=1)
    stores.write([_one(1, noon)])
    stores.readings_of(["urn:a"], start, end)
    stores.write([_one(0, noon - timedelta(hours=1)), _one(2, noon + timedelta(minutes=1))])
    assert [v for _, v in stores.readings_of(["urn:a"], start, end)["urn:a"]] == [0, 1, 2]
    stores.write([_one(2, noon + timedelta(minutes=1))])  # lot rejoué : un seul relevé
    assert [v for _, v in stores.readings_of(["urn:a"], start, end)["urn:a"]] == [0, 1, 2]


def test_only_the_last_days_stay_in_memory(tmp_path: Path) -> None:
    stores = RawStores(tmp_path)
    noon = datetime(2026, 12, 28, 12, tzinfo=UTC)
    stores.write([_one(i, noon - timedelta(days=i)) for i in range(4)])
    stores.readings_of(["urn:a"], noon - timedelta(days=9), noon + timedelta(days=1))
    assert sorted(day.day for day in stores._held) == [27, 28]
    stores.write([_one(9, noon + timedelta(days=1))])
    found = stores.readings_of(["urn:a"], noon - timedelta(days=9), noon + timedelta(days=2))
    assert [v for _, v in found["urn:a"]] == [3, 2, 1, 0, 9]
    assert sorted(day.day for day in stores._held) == [28, 29]
    stores.remove_day(date(2026, 12, 28))
    assert sorted(day.day for day in stores._held) == [29]
    stores.set_time_zone("Europe/Paris")
    assert stores._held == {}


def test_readings_written_during_a_reading_are_not_lost(tmp_path: Path) -> None:
    stores = RawStores(tmp_path)
    start = datetime(2026, 12, 28, tzinfo=UTC)
    end = start + timedelta(days=1)
    stores.write([_one(0, start)])

    def write() -> None:
        for i in range(1, 300):
            stores.write([_one(i, start + timedelta(seconds=i))])

    writer = threading.Thread(target=write)
    writer.start()
    while writer.is_alive():
        values = [v for _, v in stores.readings_of(["urn:a"], start, end)["urn:a"]]
        assert values == list(range(len(values)))
    writer.join()
    assert len(stores.readings_of(["urn:a"], start, end)["urn:a"]) == 300
