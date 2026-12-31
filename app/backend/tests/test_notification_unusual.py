"""Notification « cycle inhabituel » (31/12/2026) : une fois par cycle, après les heures de silence
plutôt que perdue, jamais pour un cycle d'avant son activation ; contre un faux HA."""

import asyncio
import sqlite3
from datetime import UTC, datetime, time, timedelta
from itertools import product
from pathlib import Path
from typing import Any

import pytest

from tests.test_notifications import PARIS, PHONE, FakeHA
from wattslot.languages import LANGUAGES
from wattslot.notification_events import UnusualCycle, unusual_cycle
from wattslot.notifications import (
    NotificationSettings,
    QuietHours,
    UnusualRule,
    dispatch,
    save,
    send_test,
)
from wattslot.storage.database import open_database


def _at(day: int, hour: int, minute: int = 59) -> datetime:
    return datetime(2026, 10, day, hour, minute, tzinfo=PARIS)


HEATER = UnusualCycle("heater", "Chauffe-eau", _at(16, 0, 0), _at(16, 2, 25), 2050, 720)


@pytest.fixture
def database(tmp_path: Path) -> sqlite3.Connection:
    return open_database(tmp_path)


def _activate(database: sqlite3.Connection, now: datetime, **rule: Any) -> None:
    rule_ = UnusualRule(enabled=True, **rule)
    save(database, NotificationSettings(service=PHONE, unusual_cycle=rule_), now)


def _run(
    client: FakeHA, database: sqlite3.Connection, now: datetime, *cycles: UnusualCycle
) -> list[str]:
    async def unusual_of(since: datetime) -> list[UnusualCycle]:
        return [c for c in cycles if c.end >= since]

    before = len(client.sent)
    asyncio.run(
        dispatch(client, database, now.astimezone(UTC), PARIS, unusual_of=unusual_of)  # type: ignore[arg-type]
    )
    return client.messages()[before:]


def test_it_is_off_by_default(database: sqlite3.Connection) -> None:
    save(database, NotificationSettings(service=PHONE))
    assert _run(FakeHA(), database, _at(16, 2), HEATER) == []


def test_it_is_sent_once_for_each_cycle(database: sqlite3.Connection) -> None:
    client = FakeHA()
    _activate(database, _at(15, 12))
    assert _run(client, database, _at(16, 2), HEATER) == [
        "Aujourd'hui, de 0h à 2h25 : 2\u202f050 W en moyenne, au lieu de 720 W d'habitude. "
        "Est-ce normal ? Répondez dans sa fiche."
    ]
    assert client.sent[0]["service_data"]["title"] == "Chauffe-eau : puissance inhabituelle"
    # Son départ a bougé depuis, d'après des relevés arrivés plus tard : c'est le même cycle.
    moved = UnusualCycle("heater", "Chauffe-eau", _at(16, 0, 15), HEATER.end, 2100, 720)
    assert _run(client, database, _at(16, 3), moved) == []
    # Un autre le même jour, ou celui d'un autre appareil, est annoncé.
    second = UnusualCycle("heater", "Chauffe-eau", _at(16, 12, 0), _at(16, 14, 0), 2050, 720)
    washer = UnusualCycle("washer", "Lave-linge", _at(16, 12, 0), _at(16, 14, 0), 500, 230)
    assert len(_run(client, database, _at(16, 14), second, washer)) == 2


def test_quiet_hours_delay_it(database: sqlite3.Connection) -> None:
    client = FakeHA()
    _activate(database, _at(15, 12), quiet_hours=QuietHours(start=time(22), end=time(7)))
    evening = UnusualCycle("heater", "Chauffe-eau", _at(15, 23, 0), _at(16, 1, 0), 2050, 720)
    assert _run(client, database, _at(16, 1), evening) == []
    assert _run(client, database, _at(16, 7), evening)[0].startswith("Hier, de 23h à 1h : ")


def test_cycles_before_the_activation_or_too_old_are_not_sent(
    database: sqlite3.Connection,
) -> None:
    client = FakeHA()
    _activate(database, _at(16, 8))
    assert _run(client, database, _at(16, 8), HEATER) == []
    # Enregistrer d'autres réglages ne repousse pas le moment de l'activation.
    later = UnusualCycle("heater", "Chauffe-eau", _at(16, 9, 0), _at(16, 10, 0), 2050, 720)
    _activate(database, _at(16, 12), service=PHONE)
    assert _run(client, database, _at(17, 11), later) == []  # fini depuis plus d'un jour
    assert len(_run(client, database, _at(16, 12), later)) == 1


LONG = UnusualCycle(
    "heater", "Chauffe-eau", _at(16, 4, 0), _at(16, 9, 20), 700, 720, 320, 150, long=True
)


def test_long_cycles_only_on_request(database: sqlite3.Connection) -> None:
    client = FakeHA()
    _activate(database, _at(15, 12))
    assert _run(client, database, _at(16, 9), LONG) == []
    # Cochée après sa fin : il n'est pas annoncé non plus.
    _activate(database, _at(16, 10), long=True)
    assert _run(client, database, _at(16, 10), LONG) == []


def test_a_long_cycle_says_its_length(database: sqlite3.Connection) -> None:
    client = FakeHA()
    _activate(database, _at(15, 12), long=True)
    assert _run(client, database, _at(16, 9), LONG) == [
        "Aujourd'hui, de 4h à 9h20 : 5h20 de marche, au lieu de 2h30. "
        "C'est souvent dû à l'usage. Détail dans sa fiche."
    ]
    title = client.sent[0]["service_data"]["title"]
    assert title == "Chauffe-eau : cycle plus long que d'habitude"
    assert _run(client, database, _at(16, 10), LONG) == []


def test_test_send_uses_the_last_one_or_a_sample(database: sqlite3.Connection) -> None:
    client = FakeHA()
    _activate(database, _at(15, 12))

    async def found(since: datetime) -> list[UnusualCycle]:
        return [HEATER]

    now = _at(16, 12)
    sent = asyncio.run(send_test(client, database, "unusual_cycle", now, PARIS, unusual_of=found))  # type: ignore[arg-type]
    assert sent.message.startswith("[Essai] Aujourd'hui, de 0h à 2h25")
    sent = asyncio.run(send_test(client, database, "unusual_cycle", now, PARIS))  # type: ignore[arg-type]
    assert sent.message.startswith("[Essai] Aujourd'hui, de 10h34 à 12h59")


@pytest.mark.parametrize("lang", LANGUAGES)
def test_texts_in_every_language(lang: str) -> None:
    for days, cycle in product((0, 1, 3), (HEATER, LONG)):
        said = unusual_cycle(cycle, _at(16, 12) + timedelta(days=days), lang)
        assert "{" not in said.message and "Chauffe-eau" in str(said.title)
