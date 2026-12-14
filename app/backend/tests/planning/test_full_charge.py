"""Charge complète : une autre plage quand le plan ne l'atteint pas à temps (issue 462)."""

from dataclasses import replace
from datetime import date, timedelta

import pytest

from tests.planning.test_time_constraints import state
from wattslot.planning.engine import Result, plan_day
from wattslot.planning.full_charge import (
    due_date,
    max_percent,
    search,
    with_priority,
    without_discharge,
)
from wattslot.planning.inputs import PlanningInput
from wattslot.planning.problem import from_input

DATA = state()
TODAY = DATA.day - timedelta(days=1)


def day(sun: float, start: float, tasks: bool = False) -> PlanningInput:
    """Le jour de l'état capturé, soleil multiplié par ``sun``, batterie à ``start`` au départ ;
    sans appareil à placer, pour que seule la batterie compte (sauf ``tasks``)."""
    net = {h: (v * sun if v > 0 else v) for h, v in DATA.net_kwh.items()}
    production = {h: v * sun for h, v in DATA.production_kwh.items()}
    battery = replace(
        DATA.battery,
        stored_kwh=DATA.battery.capacity_kwh * start,
        soc_percent=start * 100,
    )
    found = replace(DATA, first_hour=0, net_kwh=net, production_kwh=production, battery=battery)
    if tasks:
        return found
    return replace(found, due_tasks=(), waiting_tasks=(), runtimes=(), needs=())


def planned(data: PlanningInput) -> list[tuple[PlanningInput, Result]]:
    return [(data, plan_day(from_input(data), explained=False))]


def test_the_due_date_follows_the_last_full_charge() -> None:
    today = date(2026, 12, 14)
    assert due_date(date(2026, 12, 10), 7, today) == date(2026, 12, 17)
    assert due_date(date(2026, 12, 1), 7, today) == today  # passée : aujourd'hui
    assert due_date(None, 7, today) == today  # inconnue : aujourd'hui
    assert due_date(date(2026, 12, 10), None, today) is None  # pas de charge périodique


def test_no_discharge_raises_the_floor_on_those_hours() -> None:
    data = without_discharge(day(1.0, 0.5), 6, 13)
    battery = from_input(data).battery

    assert (
        battery.floor_at(8) == battery.capacity_kwh and battery.floor_at(13) < battery.capacity_kwh
    )


def test_a_day_already_full_needs_nothing() -> None:
    data = day(1.0, 0.7)
    advice = search(planned(data), data.day, TODAY)

    assert (advice.status, advice.day) == ("reached", data.day)


@pytest.mark.parametrize(("sun", "longer_than"), [(0.75, 0), (0.55, 1)])
def test_less_sun_needs_a_longer_morning_without_discharge(sun: float, longer_than: int) -> None:
    """Soleil moyen, batterie à 40 % : le plan n'atteint pas 100 % ; sans décharge le matin, si.
    Moins de soleil : la plage sans décharge s'allonge, et coûte plus."""
    data = day(sun, 0.4)
    days = planned(data)
    assert (max_percent(days[0][1], data.battery.capacity_kwh) or 0) < 99.5

    advice = search(days, data.day, TODAY)

    assert advice.status == "variant" and advice.day == data.day
    assert advice.from_hour == from_input(data).battery.active_from
    assert advice.to_hour is not None and advice.to_hour > advice.from_hour + longer_than
    assert advice.cost_eur is not None and advice.cost_eur > 0
    assert advice.max_percent is not None and advice.max_percent >= 99.5


def test_too_little_sun_is_impossible() -> None:
    data = day(0.2, 0.2)

    advice = search(planned(data), data.day, TODAY)

    assert advice.status == "impossible" and advice.day is None


def test_moving_an_appliance_can_be_enough() -> None:
    """Ce jour-là, la charge complète due écarte le chauffe-eau du soleil : 100 % sans rien
    changer à la batterie."""
    data = day(0.8, 0.15, tasks=True)
    days = planned(data)
    assert (max_percent(days[0][1], data.battery.capacity_kwh) or 0) < 99.5
    prioritized = planned(with_priority(data))[0][1]
    assert (max_percent(prioritized, data.battery.capacity_kwh) or 0) >= 99.5

    assert search(days, data.day, TODAY).status == "reached"


def test_today_is_not_changed() -> None:
    """Aujourd'hui est déjà commencé : la variante se cherche à partir de demain."""
    data = day(0.55, 0.4)

    advice = search(planned(data), data.day, data.day)

    assert advice.status == "impossible"


def test_a_late_full_charge_is_searched_over_the_week() -> None:
    """Échéance passée : la variante se cherche sur les jours suivants, au plus tôt."""
    data = day(0.55, 0.4)

    advice = search(planned(data), data.day - timedelta(days=3), TODAY)

    assert advice.late and advice.status == "variant" and advice.day == data.day
