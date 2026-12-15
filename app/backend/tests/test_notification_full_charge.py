"""Notification de la charge complète de la batterie (issue 462, lot 4)."""

import asyncio
import sqlite3
from datetime import date, datetime, time

from tests.test_notifications import PARIS, PHONE, FakeHA, _at, _run, _titles, database
from wattslot import notification_events as events
from wattslot import notifications
from wattslot.notifications import FullChargeRule, NotificationSettings, save
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice, FullChargeOption
from wattslot.planning.store import PlanStore

__all__ = ["database"]  # fixture de ``test_notifications``

EVENING = datetime(2026, 10, 16, 18, 30, tzinfo=PARIS)
TOMORROW = date(2026, 10, 17)


def _grid(cost: float = 0.0, day: date = TOMORROW) -> FullChargeOption:
    return FullChargeOption(
        kind="grid", day=day, from_hour=4, to_hour=6, cost_eur=cost, full_hour=6, energy_kwh=2
    )


def _hold(cost: float = 0.4) -> FullChargeOption:
    return FullChargeOption(
        kind="hold", day=TOMORROW, from_hour=6, to_hour=13, cost_eur=cost, full_hour=13
    )


def _advice(*options: FullChargeOption, late: bool = False) -> FullChargeAdvice:
    return FullChargeAdvice(
        due=TOMORROW, status="variant", late=late, options=list(options), from_grid=True
    )


def test_tonight_s_grid_charge_with_its_cost_and_full_hour() -> None:
    [found] = events.full_charge(_advice(_grid(-0.07)), EVENING, "fr")
    assert found.title == "Charge complète : à régler ce soir"
    assert found.key == "option:2026-10-17" and found.day == "2026-10-16"
    assert found.message.replace("\u00a0", " ") == (
        "Cette nuit : charge réseau de 4h à 6h, environ 0,07 € d'économie. Batterie pleine "
        "demain vers 6h. À régler dans l'application de la batterie."
    )


def test_tomorrow_s_range_without_discharge_and_the_other_options() -> None:
    advice = _advice(_hold(0.4), FullChargeOption(kind="wait"))
    [found] = events.full_charge(advice, EVENING, "fr")
    assert found.title == "Charge complète : à régler pour demain"
    assert found.message.replace("\u00a0", " ") == (
        "Demain : pas de décharge de 6h à 13h, environ 0,40 € de plus. Batterie pleine vers "
        "13h. À régler dans l'application de la batterie. Autres options dans Planning \u203a "
        "Semaine."
    )


def test_no_extra_cost_and_english() -> None:
    [found] = events.full_charge(_advice(_grid(0.004)), EVENING, "en")
    assert found.message.startswith("Tonight: grid charge from 4:00 to 6:00, no extra cost.")


def test_only_an_option_of_tomorrow_is_sent() -> None:
    later = _grid(day=date(2026, 10, 19))
    assert events.full_charge(_advice(later), EVENING, "fr") == []
    reached = FullChargeAdvice(due=TOMORROW, status="reached", day=TOMORROW)
    assert events.full_charge(reached, EVENING, "fr") == []
    assert events.full_charge(None, EVENING, "fr") == []


def test_impossible_once_per_due_date_with_the_grid_hint() -> None:
    advice = FullChargeAdvice(due=date(2026, 10, 14), status="impossible", late=True)
    [found] = events.full_charge(advice, EVENING, "fr")
    assert found.title == "Charge complète en retard"
    assert found.key == "impossible:2026-10-14" and found.day == "2026-10-14"
    assert found.message == (
        "Pas possible cette semaine avec le soleil prévu, même sans décharge. Une charge "
        "depuis le réseau peut être proposée : réglage de la batterie dans WattSlot."
    )
    allowed = advice.model_copy(update={"from_grid": True})
    [found] = events.full_charge(allowed, EVENING, "fr")
    assert "réseau" not in found.message


def _store(database: sqlite3.Connection, advice: FullChargeAdvice) -> None:
    PlanStore(database).save(
        "horizon", TOMORROW, {ADVICE_KEY: advice.model_dump(mode="json")}, 1.0, False
    )


def test_sent_once_the_day_before_from_its_hour(database: sqlite3.Connection) -> None:
    _store(database, _advice(_grid()))
    save(database, NotificationSettings(service=PHONE, full_charge=FullChargeRule(enabled=True)))
    client = FakeHA()

    _run(client, database, _at(17))  # avant 18h
    _run(client, database, _at(18))
    _run(client, database, _at(19))  # déjà envoyée ce soir

    assert _titles(client) == ["Charge complète : à régler ce soir"]


def test_off_by_default_and_its_hour_can_be_changed(database: sqlite3.Connection) -> None:
    _store(database, _advice(_grid()))
    client = FakeHA()
    _run(client, database, _at(20))
    assert client.sent == []
    rule = FullChargeRule(enabled=True, at=time(21, 0))
    save(database, NotificationSettings(service=PHONE, full_charge=rule))
    _run(client, database, _at(20))
    assert client.sent == []
    _run(client, database, _at(21))
    assert len(client.sent) == 1


def test_test_send_uses_a_sample_without_advice(database: sqlite3.Connection) -> None:
    save(database, NotificationSettings(service=PHONE))
    client = FakeHA()
    sent = asyncio.run(notifications.send_test(client, database, "full_charge", EVENING, PARIS))  # type: ignore[arg-type]
    assert sent.message.startswith("[Essai] Cette nuit : charge réseau de 4h à 6h, sans surcoût.")
    assert _titles(client) == ["Charge complète : à régler ce soir"]
    assert notifications.last_sent(database, "full_charge", "option:2026-10-17") is None


def test_nothing_is_sent_once_the_option_is_programmed(database: sqlite3.Connection) -> None:
    from wattslot.battery_control import Programmed
    from wattslot.battery_control import save as program

    _store(database, _advice(_grid()))
    save(database, NotificationSettings(service=PHONE, full_charge=FullChargeRule(enabled=True)))
    program(database, Programmed(option=_grid(), script="script.batterie"))
    client = FakeHA()
    _run(client, database, _at(18))
    assert client.sent == []
