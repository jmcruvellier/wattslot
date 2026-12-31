"""Équipements sans capteur annoncés, dans la recommandation du jour et le planning de la semaine :
ajoutés au message, sans jamais en faire partir un."""

import asyncio
import sqlite3
from datetime import date, time

import pytest

from tests.test_notification_week import PARIS, PHONE, _day, _local, _view
from tests.test_notifications import FakeHA, _at, _plan, _run, _with, database  # noqa: F401
from wattslot import notification_events as events
from wattslot import notifications
from wattslot.notifications import DeviceNowRule, NotificationSettings, save
from wattslot.planning.recommendation import recommendation
from wattslot.planning.store import PlanStore
from wattslot.unmetered import AnnouncedRun
from wattslot.views.week import WeekView

FRIDAY, SATURDAY = date(2026, 10, 16), date(2026, 10, 17)


def _runs(*hours: tuple[int, int], device: str = "Climatisation") -> list[AnnouncedRun]:
    return [
        AnnouncedRun(id="clim", device=device, icon="AirConditioner", start_hour=a, end_hour=b)
        for a, b in hours
    ]


def _texts(lang: str, *hours: tuple[int, int]) -> list[str]:
    return [events.announced_text(run, lang) for run in _runs(*hours)]


@pytest.fixture
def told(monkeypatch: pytest.MonkeyPatch) -> dict[date, list[AnnouncedRun]]:
    found: dict[date, list[AnnouncedRun]] = {}
    monkeypatch.setattr(
        notifications,
        "announced_runs",
        lambda _database, first, last: {d: r for d, r in found.items() if first <= d <= last},
    )
    return found


def test_the_recommendation_lists_what_was_announced() -> None:
    for lang in events.TEXTS:
        assert "{" not in recommendation(_plan(), lang, _texts(lang, (14, 16)))
    message = recommendation(_plan(), "fr", _texts("fr", (14, 16), (22, 24)))
    assert (
        "Déjà annoncé pour aujourd'hui :\n"
        "- Climatisation de 14h à 16h\n"
        "- Climatisation de 22h à 24h\n"
    ) in message
    assert "annoncé" not in recommendation(_plan(), "fr")


def test_only_what_is_still_to_come_and_never_a_message_for_it(
    database: sqlite3.Connection,  # noqa: F811
    told: dict[date, list[AnnouncedRun]],
) -> None:
    save(database, _with(cadence="when_changed"))
    client = FakeHA()
    told[FRIDAY] = _runs((8, 9), (14, 16))
    _run(client, database, _at(10))
    assert "de 14h à 16h" in client.messages()[0] and "de 8h à 9h" not in client.messages()[0]
    told[FRIDAY] = _runs((18, 20))
    _run(client, database, _at(11))
    assert len(client.sent) == 1  # une annonce de plus ne le fait pas repartir


def test_the_evening_message_gives_those_of_tomorrow(
    database: sqlite3.Connection,  # noqa: F811
    told: dict[date, list[AnnouncedRun]],
) -> None:
    tomorrow = {**_plan(), "date_cible": "2026-10-17"}
    PlanStore(database).save("tomorrow", SATURDAY, tomorrow, 1.0, False)
    save(database, _with(cadence="daily", daily_at=time(7, 0), evening_at=time(21, 0)))
    told[SATURDAY] = _runs((1, 3))
    client = FakeHA()
    _run(client, database, _at(21))
    today, evening = client.messages()
    assert "annoncé" not in today
    assert "Déjà annoncé pour demain :\n- Climatisation de 1h à 3h" in evening


def _week(*days: tuple[date, list[AnnouncedRun]]) -> WeekView:
    told = dict(days)
    view = _view()
    return view.model_copy(
        update={
            "days": [d.model_copy(update={"announced": told.get(d.day, [])}) for d in view.days]
        }
    )


def test_the_week_adds_a_line_under_the_day() -> None:
    view = _week((FRIDAY, _runs((14, 16))), (SATURDAY, _runs((14, 16), (20, 22))))
    assert events.week(view, _local(18), "fr") == (
        "Vendredi 16 Octobre : Sèche-linge 20h\u201321h\n"
        "Samedi 17 Octobre : Lave-linge 11h\u201313h, Lave-vaisselle 13h30\u201315h\n"
        "Annoncé · Climatisation de 14h à 16h, Climatisation de 20h à 22h\n"
        "Dimanche 18 Octobre : rien à lancer"
    )


def test_today_with_an_announcement_only() -> None:
    view = _week((FRIDAY, _runs((22, 24))))
    message = events.week(view, _local(21, 30), "fr")
    assert message is not None
    assert message.splitlines()[:2] == [
        "Vendredi 16 Octobre : rien à lancer",
        "Annoncé · Climatisation de 22h à 24h",
    ]
    alone = view.model_copy(
        update={"days": [_day(FRIDAY).model_copy(update={"announced": _runs((22, 24))})]}
    )
    assert events.week(alone, _local(21, 30), "fr") is None


@pytest.mark.parametrize("asked", [False, True])
def test_the_trial_shows_the_message_of_the_option(
    database: sqlite3.Connection,  # noqa: F811
    told: dict[date, list[AnnouncedRun]],
    asked: bool,
) -> None:
    """« Envoyer un essai » de « Lancez X » : le message des équipements sans capteur aussi, une
    fois l'option activée."""
    rule = DeviceNowRule(enabled=True, announced=asked)
    save(database, NotificationSettings(service=PHONE, device_now=rule))
    dated = {**_plan(), "date_cible": FRIDAY.isoformat()}
    PlanStore(database).save("today", FRIDAY, dated, 1.0, False)
    told[FRIDAY] = _runs((20, 22))
    client = FakeHA()
    asyncio.run(
        notifications.send_test(client, database, "device_now", _at(12), PARIS)  # type: ignore[arg-type]
    )
    (message,) = client.messages()
    line = "Lancez Climatisation maintenant : vous avez annoncé sa marche de 20h à 22h."
    assert (line in message) is asked
    assert message.startswith("[Essai] Lancez ")
