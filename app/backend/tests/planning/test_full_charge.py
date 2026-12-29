"""Charge complète : une autre plage quand le plan ne l'atteint pas à temps (issue 462)."""

from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import pytest

from tests.planning.test_time_constraints import state
from wattslot.planning.engine import Result, plan_day
from wattslot.planning.full_charge import (
    due_date,
    grid_hours,
    max_percent,
    reached,
    search,
    with_priority,
    without_discharge,
)
from wattslot.planning.inputs import PlanningInput
from wattslot.planning.plan import RuntimePlan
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

    assert advice.status == "variant"
    [hold] = advice.options  # sans le réglage de la charge réseau : ni réseau, ni attendre
    assert hold.kind == "hold" and hold.day == data.day
    assert hold.from_hour == from_input(data).battery.active_from
    assert hold.to_hour is not None and hold.to_hour > hold.from_hour + longer_than
    assert hold.cost_eur is not None and hold.cost_eur > 0
    assert hold.max_percent is not None and hold.max_percent >= 99.5
    assert hold.full_hour is not None and hold.to_hour <= hold.full_hour + 1
    assert hold.end_percent is not None and 0 <= hold.end_percent <= hold.max_percent


def test_too_little_sun_is_impossible() -> None:
    data = day(0.2, 0.2)

    advice = search(planned(data), data.day, TODAY)

    assert advice.status == "impossible" and advice.options == []


def test_moving_an_appliance_can_be_enough() -> None:
    """Ce jour-là, la charge complète due écarte le chauffe-eau du soleil : 100 % sans rien
    changer à la batterie."""
    data = day(0.8, 0.15, tasks=True)
    days = planned(data)
    assert (max_percent(days[0][1], data.battery.capacity_kwh) or 0) < 99.5
    prioritized = planned(with_priority(data))[0][1]
    assert (max_percent(prioritized, data.battery.capacity_kwh) or 0) >= 99.5

    assert search(days, data.day, TODAY).status == "reached"


def test_today_counts_only_after_the_computation_hour() -> None:
    """Calcul après minuit (16/12/2026) : la plage d'aujourd'hui qui n'a pas commencé reste
    proposée ; plus rien le soir, quand elle est passée."""
    data = day(0.55, 0.4)

    advice = search(planned(data), data.day, data.day)  # calcul à 0 h

    assert advice.status == "variant" and advice.options[0].day == data.day
    hold = advice.options[0]
    assert hold.from_hour is not None and hold.from_hour >= data.first_hour
    evening = replace(data, first_hour=21)
    assert search(planned(evening), data.day, data.day).status == "impossible"


def test_tonight_s_grid_charge_stays_after_midnight() -> None:
    """La charge réseau de la nuit en cours : seulement sur les heures qui restent."""
    data = from_grid(day(0.2, 0.12))
    active_from = from_input(data).battery.active_from
    advice = search(planned(data), data.day, data.day)
    grid = next(o for o in advice.options if o.kind == "grid")
    assert grid.day == data.day and grid.to_hour == active_from
    later = replace(data, first_hour=active_from - 1)
    found = search(planned(later), data.day, data.day)
    grids = [o for o in found.options if o.kind == "grid"]
    assert all(o.from_hour is not None and o.from_hour >= active_from - 1 for o in grids)


def test_a_late_full_charge_is_searched_over_the_week() -> None:
    """Échéance passée : la variante se cherche sur les jours suivants, au plus tôt."""
    data = day(0.55, 0.4)

    advice = search(planned(data), data.day - timedelta(days=3), TODAY)

    assert advice.late and advice.status == "variant" and advice.options[0].day == data.day


def from_grid(data: PlanningInput) -> PlanningInput:
    return replace(data, battery=replace(data.battery, full_charge_from_grid=True))


@pytest.mark.parametrize("sun", [0.2, 0.5])
def test_the_grid_charges_what_the_sun_cannot(sun: float) -> None:
    """Hiver : batterie au plancher, trop peu de soleil, même sans décharge. Avec le réglage, la
    charge depuis le réseau, la nuit avant l'ouverture de la plage active ; puis attendre."""
    data = from_grid(day(sun, 0.12))
    assert search(planned(day(sun, 0.12)), data.day, TODAY).status == "impossible"

    advice = search(planned(data), data.day, TODAY)

    assert advice.status == "variant"
    assert [o.kind for o in advice.options] == ["grid", "wait"]
    grid = advice.options[0]
    active_from = from_input(data).battery.active_from
    assert grid.day == data.day and grid.from_hour is not None and grid.to_hour == active_from
    assert grid.energy_kwh is not None and grid.energy_kwh > 0
    assert grid.cost_eur is not None and grid.cost_eur > 0
    assert grid.max_percent is not None and grid.max_percent >= 99.5
    assert grid.full_hour is not None and active_from <= grid.full_hour <= 24  # pas avant la fin
    assert grid.end_percent is not None and 0 <= grid.end_percent <= grid.max_percent
    assert advice.options[1].day is None  # pas d'autre jour dans la semaine


def test_less_sun_needs_more_from_the_grid() -> None:
    def energy(sun: float) -> float:
        data = from_grid(day(sun, 0.12))
        found = search(planned(data), data.day, TODAY).options[0].energy_kwh
        assert found is not None
        return found

    assert energy(0.2) > energy(0.5)


def test_the_options_are_sorted_by_cost() -> None:
    """Sans décharge et depuis le réseau : les deux options, la moins chère d'abord."""
    data = from_grid(day(0.55, 0.4))

    options = search(planned(data), data.day, TODAY).options

    assert sorted(o.kind for o in options[:2]) == ["grid", "hold"]
    assert (options[0].cost_eur or 0) <= (options[1].cost_eur or 0)
    assert options[-1].kind == "wait"


def test_the_grid_charge_takes_the_cheapest_night_hours() -> None:
    data = day(0.5, 0.12)
    prices = data.tariff.expected_hourly(data.day, data.tariff_context)
    start, end = grid_hours(data, 6, 2) or (0, 0)

    assert end - start == 2 and end <= 6
    assert sum(prices[h] for h in range(start, end)) == min(
        prices[h] + prices[h + 1] for h in range(5)
    )
    assert grid_hours(data, 6, 7) is None  # la nuit n'a pas assez d'heures


def test_no_night_hour_no_grid_charge() -> None:
    """Batterie active dès minuit : pas d'heure de nuit avant elle, pas de charge réseau."""
    data = from_grid(day(0.2, 0.12))
    data = replace(data, battery=replace(data.battery, active_from_hour=0, schedules=()))
    assert from_input(data).battery.active_from == 0

    assert search(planned(data), data.day, TODAY).status == "impossible"


# Journée sautée par la filtration un jour de charge complète due (retour du 15/12/2026).


def runtime_codes(result: Result) -> list[str]:
    found = next(i for i in result.day.items if isinstance(i, RuntimePlan))
    assert found.explanation is not None
    return [reason.code for reason in found.explanation.reasons]


def running_hours(result: Result) -> int:
    found = next(i for i in result.day.items if isinstance(i, RuntimePlan))
    return sum(s.end_hour - s.start_hour for s in found.segments if s.mode != "off")


def test_off_season_runtime_is_not_skipped_for_the_full_charge() -> None:
    # Saison réglée sur 0 h : l'arrêt vient de la saison, pas de la batterie.
    pool = replace(DATA.runtimes[0], minimum_hours={"summer": 0, "mid_season": 0, "winter": 0})
    data = with_priority(replace(day(1.0, 0.5), runtimes=(pool,)))
    [runtime] = from_input(data).runtimes
    assert not runtime.skipped and runtime.off_season
    assert "skipped_full_charge" not in runtime_codes(plan_day(from_input(data)))


def test_runtime_keeps_its_minimum_when_the_full_charge_is_out_of_reach() -> None:
    # Trop peu de soleil pour 100 % : sauter la filtration ne servirait à rien.
    data = with_priority(replace(day(0.05, 0.1), runtimes=DATA.runtimes))
    problem = from_input(data)
    assert problem.runtimes[0].skipped  # jour de charge complète due, saut permis
    result = plan_day(problem)
    assert not reached(result, data.battery.capacity_kwh)
    assert "skipped_full_charge" not in runtime_codes(result)
    assert running_hours(result) >= problem.runtimes[0].skipped_hours > 0


def test_runtime_is_skipped_when_the_full_charge_is_reached() -> None:
    data = with_priority(replace(day(1.0, 0.9), runtimes=DATA.runtimes))
    result = plan_day(from_input(data))
    assert reached(result, data.battery.capacity_kwh)
    assert "skipped_full_charge" in runtime_codes(result)


def test_full_charge_first_only_when_the_plan_reaches_it() -> None:
    data = with_priority(day(0.05, 0.1, tasks=True))
    result = plan_day(from_input(data))
    assert not reached(result, data.battery.capacity_kwh)
    for item in result.day.items:
        if item.explanation is not None:
            assert "full_charge_first" not in [r.code for r in item.explanation.reasons]


# Option programmée (lot 5) : le calcul la compte comme réglée.


def test_a_programmed_grid_charge_is_counted_by_the_plan() -> None:
    from wattslot.planning.full_charge import FullChargeOption, with_programmed

    data = with_priority(day(0.05, 0.1))
    capacity = data.battery.capacity_kwh
    option = FullChargeOption(
        kind="grid", day=data.day, from_hour=2, to_hour=5, energy_kwh=capacity * 0.9
    )
    found = with_programmed(data, option)
    assert found.battery.stored_kwh == pytest.approx(data.battery.stored_kwh + capacity * 0.9)
    assert reached(plan_day(from_input(found), explained=False), capacity)
    # La recherche ne propose plus rien : le jour l'atteint tel qu'il est calculé.
    advice = search(planned(found), found.day, TODAY)
    assert advice.status == "reached"
    # Un autre jour : rien ne change ; des heures déjà passées : la prime seule.
    assert with_programmed(data, option.model_copy(update={"day": TODAY})) is data
    later = replace(data, first_hour=6)
    assert with_programmed(later, option) == with_priority(later)


def test_a_confirmed_option_brings_the_priority_of_its_day() -> None:
    """Comme quand l'option a été cherchée : sans la prime, un jour de l'horizon dépensait dès
    le matin l'énergie de la nuit et n'atteignait pas 100 % (constaté le 17/12/2026)."""
    from wattslot.planning.full_charge import FullChargeOption, with_programmed

    data = day(0.05, 0.1)  # sans dernière charge connue, comme un jour de l'horizon
    capacity = data.battery.capacity_kwh
    option = FullChargeOption(
        kind="grid", day=data.day, from_hour=2, to_hour=5, energy_kwh=capacity * 0.9
    )
    found = with_programmed(data, option)

    assert found.history == with_priority(data).history
    assert reached(plan_day(from_input(found), explained=False), capacity)


def test_a_programmed_grid_charge_under_way_counts_what_remains() -> None:
    from wattslot.planning.full_charge import FullChargeOption, with_programmed

    data = replace(day(0.05, 0.1), first_hour=3)
    option = FullChargeOption(kind="grid", day=data.day, from_hour=2, to_hour=5, energy_kwh=3.0)
    found = with_programmed(data, option)
    assert found.battery.stored_kwh == pytest.approx(data.battery.stored_kwh + 2.0)  # 2 h sur 3


def test_a_programmed_range_without_discharge_raises_the_floor() -> None:
    from wattslot.planning.full_charge import FullChargeOption, with_programmed

    data = day(1.0, 0.5)
    option = FullChargeOption(kind="hold", day=data.day, from_hour=6, to_hour=13)
    assert with_programmed(data, option).battery.floor_ranges[-1] == (6, 13, 100.0)


def test_the_grid_charge_uses_the_chosen_power() -> None:
    """Puissance choisie pour la charge réseau, plus basse que la charge maximale : plus d'heures
    de nuit pour la même énergie ; au-delà de la charge maximale, celle-ci reste la limite."""
    data = from_grid(day(0.2, 0.12))
    fast = search(planned(data), data.day, TODAY).options[0]
    maximum = from_input(data).battery.charge_max_kw * 1000
    slow_data = replace(data, battery=replace(data.battery, full_charge_grid_power_w=maximum / 2))
    slow = search(planned(slow_data), data.day, TODAY).options[0]
    assert fast.kind == slow.kind == "grid"
    assert fast.power_w == round(maximum) and slow.power_w == round(maximum / 2)
    assert fast.from_hour is not None and fast.to_hour is not None
    assert slow.from_hour is not None and slow.to_hour is not None
    assert slow.to_hour - slow.from_hour > fast.to_hour - fast.from_hour
    above = replace(data, battery=replace(data.battery, full_charge_grid_power_w=maximum * 4))
    assert search(planned(above), data.day, TODAY).options[0].power_w == round(maximum)


def test_the_plan_curve_rises_during_a_programmed_grid_charge() -> None:
    """La courbe gardée ne part plus de la batterie déjà chargée : elle monte de 2 h à 5 h, sans
    descendre sous le plancher (saut à minuit sur la courbe du lendemain, 16/12/2026)."""
    from wattslot.planning.full_charge import FullChargeOption, spread_grid_charge, with_programmed

    data = day(0.05, 0.5)
    capacity = data.battery.capacity_kwh
    energy = capacity * 0.3
    option = FullChargeOption(kind="grid", day=data.day, from_hour=2, to_hour=5, energy_kwh=energy)
    after = with_programmed(data, option)
    high = after.battery.stored_kwh
    battery: dict[str, Any] = {"equipement": "Batterie", "soc_initial_kwh": high}
    battery["soc_horaire_kwh"] = {str(h): high for h in range(24)}
    state = {"planning": [{"equipement": "Lave-linge"}, battery]}
    found = spread_grid_charge(state, data, after, option)
    soc = found["planning"][1]["soc_horaire_kwh"]
    start = data.battery.stored_kwh
    assert found["planning"][1]["soc_initial_kwh"] == pytest.approx(start, abs=1e-3)
    assert [soc[str(h)] for h in range(6)] == pytest.approx(
        [start, start, start + energy / 3, start + energy * 2 / 3, high, high], abs=1e-3
    )
    assert found["planning"][0] == {"equipement": "Lave-linge"}
    assert battery["soc_horaire_kwh"]["0"] == high  # l'état reçu n'est pas modifié
    # Une heure du plan au plancher y reste : la charge n'est pas encore faite.
    floor = capacity * data.battery.floor_percent / 100
    low = {**battery, "soc_horaire_kwh": {"0": floor}}
    assert spread_grid_charge({"planning": [low]}, data, after, option)["planning"][0][
        "soc_horaire_kwh"
    ]["0"] == pytest.approx(floor, abs=1e-3)
    # Une plage sans décharge, ou rien d'ajouté : le plan tel quel.
    hold = option.model_copy(update={"kind": "hold"})
    assert spread_grid_charge(state, data, after, hold) is state
    assert spread_grid_charge(state, data, data, option) is state


def test_a_programmed_grid_charge_is_not_consumed_by_the_house() -> None:
    """Plan entier : la « Maison » prévue ne compte pas la charge réseau, le réseau et la
    batterie si, et chaque heure reste équilibrée (constaté le 29/12/2026)."""
    from wattslot.planning.full_charge import FullChargeOption, spread_grid_charge, with_programmed
    from wattslot.planning.runner import plan_state
    from wattslot.views.display import battery_charge, grid_exchange

    data = day(0.05, 0.5)
    option = FullChargeOption(
        kind="grid",
        day=data.day,
        from_hour=2,
        to_hour=5,
        energy_kwh=data.battery.capacity_kwh * 0.3,
    )
    after = with_programmed(data, option)
    result = plan_day(from_input(after), explained=False)
    raw = plan_state(after, result)
    state = spread_grid_charge(raw, data, after, option)

    usual = {h: data.production_kwh.get(h, 0.0) - data.net_kwh[h] for h in range(24)}
    assert state["consommation_baseline_horaire"] == pytest.approx(usual)
    assert raw["consommation_baseline_horaire"][3] > usual[3] + 0.1  # le calcul, lui, l'achète
    assert grid_exchange(state) == grid_exchange(raw)
    charge, bought = battery_charge(state), grid_exchange(state)[0]
    for h in (2, 3, 4):
        assert charge[h] == pytest.approx(data.net_kwh[h] - after.net_kwh[h])
        assert bought[h] - charge[h] == pytest.approx(usual[h], abs=2e-3)
    assert charge.get(5, 0.0) == battery_charge(raw).get(5, 0.0)


def test_a_grid_charge_already_measured_is_not_counted_twice() -> None:
    from wattslot.planning.merge import GRID_CHARGE
    from wattslot.views.display import battery_charge

    def state(charge: float, sun: float) -> dict[str, Any]:
        moves = [{"heure": 2, "action": "charge", "energie_kwh": charge}]
        return {
            "planning": [{"equipement": "Batterie", "mouvements": moves}],
            "production_solaire_horaire": {2: sun},
            "consommation_baseline_horaire": {2: 0.3},
            GRID_CHARGE: {2: 0.9},
        }

    assert battery_charge(state(0.8, 0.0)) == {2: pytest.approx(0.9)}  # mesuré, même charge
    assert battery_charge(state(0.5, 0.8)) == {2: pytest.approx(1.4)}  # soleil et réseau


def test_the_past_hours_of_a_grid_charge_stay_in_the_merged_plan() -> None:
    from wattslot.planning.merge import GRID_CHARGE, merge_plans

    old = {"date_cible": "2026-12-29", GRID_CHARGE: {2: 0.9, 3: 0.9, 4: 0.9}}
    new = {"date_cible": "2026-12-29", GRID_CHARGE: {4: 0.7}}
    assert merge_plans(new, old, 4)[GRID_CHARGE] == {2: 0.9, 3: 0.9, 4: 0.7}
    # Annulée en cours de route : plus rien à venir.
    assert merge_plans({"date_cible": "2026-12-29"}, old, 4)[GRID_CHARGE] == {2: 0.9, 3: 0.9}
