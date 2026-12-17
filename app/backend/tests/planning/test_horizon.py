"""Horizon et tâches récurrentes : la réécriture donne les mêmes entrées que la v1."""

import asyncio
import random
import time
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.v1_oracle import STATES, V1Raised, load, state_named, v1
from wattslot.planning import horizon
from wattslot.planning.engine import Goal, ImpossibleDataError, NoPlanError, Result, plan_day
from wattslot.planning.horizon import (
    DayForecast,
    compute_horizon,
    end_soc_kwh,
    next_day_input,
)
from wattslot.planning.inputs import from_v1
from wattslot.planning.problem import Problem, from_input
from wattslot.planning.recurrence import UnsupportedRule, occurrences, tasks_of_day

DAY = date(2026, 10, 12)
RULES = [
    "FREQ=DAILY",
    "FREQ=DAILY;INTERVAL=2",
    "FREQ=DAILY;INTERVAL=3;UNTIL=20261020",
    "FREQ=WEEKLY",
    "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH",
    "RRULE:FREQ=WEEKLY;BYDAY=SA,SU",
    "FREQ=WEEKLY;BYDAY=XX",
    "FREQ=DAILY;BYDAY=MO",
    "FREQ=MONTHLY",
    "FREQ=DAILY;COUNT=3",
    "FREQ=DAILY;INTERVAL=0",
    "FREQ=DAILY;INTERVAL=deux",
    "FREQ=DAILY;UNTIL=2026",
    "freq=daily;interval=4",
]


@pytest.mark.parametrize("seed", range(300))
def test_occurrences_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    due = DAY + timedelta(days=rng.randint(-10, 10))
    rule = rng.choice(RULES)
    first = DAY + timedelta(days=rng.randint(-3, 5))
    last = first + timedelta(days=rng.randint(0, 20))
    try:
        expected = v1("recurrences.occurrences", due, rule, first, last)
    except V1Raised:  # RegleNonGeree
        with pytest.raises(UnsupportedRule):
            occurrences(due, rule, first, last)
        return
    assert occurrences(due, rule, first, last) == expected


def tasks(rng: random.Random) -> list[dict[str, Any]]:
    found = []
    for name in ("Chauffe-eau", "Lave-vaisselle", "Lave-linge"):
        if rng.random() < 0.8:
            description: dict[str, Any] = rng.choice(
                [{"type": "recurrent", "regle": rng.choice(RULES)}, {"type": "a_la_demande"}, {}]
            )
            due = rng.choice(
                [(DAY + timedelta(days=rng.randint(-5, 5))).isoformat(), "", "illisible", None]
            )
            found.append({"summary": name, "uid": name, "due": due, "description": description})
    return found


def _state(raw_tasks: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    return {
        "date_cible": DAY,
        "taches_placees": raw_tasks,
        "capacite_batterie_kwh": 5.0,
        "stored_energy_kwh": 1.0,
        "soc_percent": 20.0,
        "puissance_charge_max_w": 2500,
        "puissance_decharge_max_w": 800,
        **extra,
    }


@pytest.mark.parametrize("seed", range(300))
def test_tasks_of_day_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    raw = tasks(rng)
    day = DAY + timedelta(days=rng.randint(0, 6))
    expected, expected_unsupported = v1("recurrences.taches_du_jour", raw, day)

    kept, unsupported = tasks_of_day(list(from_v1(_state(raw)).due_tasks), day)

    assert kept == list(from_v1(_state(expected)).due_tasks)
    assert unsupported == expected_unsupported


def forecast(rng: random.Random) -> dict[str, Any]:
    net = {h: rng.uniform(-1, 2) for h in range(24)}
    return {
        "surplus_horaire": {h: max(0.0, v) for h, v in net.items()},
        "net_horaire_signe": net,
        "production_solaire_horaire": {h: max(0.0, v + 0.3) for h, v in net.items()},
        "consommation_baseline_horaire": {h: 0.3 for h in range(24)},
        "avertissements": [{"code": "prevision_repli", "params": {}}] if rng.random() < 0.3 else [],
    }


@pytest.mark.parametrize("path", STATES, ids=[p.stem for p in STATES])
def test_next_day_input_same_as_v1(path: Path) -> None:
    first, _ = load(path)
    rng = random.Random(path.stem)
    for offset in range(1, 6):
        day = first["date_cible"] + timedelta(days=offset)
        surplus, soc = forecast(rng), rng.uniform(0, first["capacite_batterie_kwh"])
        expected = v1("horizon.etat_jour_suivant", first, day, surplus, soc)

        actual = next_day_input(
            from_v1(first),
            day,
            DayForecast(
                surplus["net_horaire_signe"],
                surplus["production_solaire_horaire"],
                tuple(surplus["avertissements"]),
            ),
            soc,
        )

        assert actual == from_v1(expected)


def test_horizon_chains_the_battery_and_stops_without_forecast() -> None:
    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 4)}

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]  # KeyError au-delà : prévision indisponible
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    result = asyncio.run(compute_horizon(first, plan_day(from_input(first)), forecast_of, days=6))

    assert [data.day for data, _ in result.days] == [
        first.day + timedelta(days=k) for k in range(4)
    ]
    for (_, previous), (data, _) in zip(result.days, result.days[1:], strict=False):
        assert data.battery.stored_kwh == end_soc_kwh(previous)
        assert data.first_hour == 0
    assert result.warnings == [
        {
            "code": "horizon_sans_prevision",
            "params": {
                "jour": (first.day + timedelta(days=4)).isoformat(),
                "raison": f"KeyError : {first.day + timedelta(days=4)!r}",
            },
        }
    ]
    assert len(result.seconds) == 3


def test_horizon_days_take_the_starts_chosen_for_them() -> None:
    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 3)}
    later = first.day + timedelta(days=2)

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    result = asyncio.run(
        compute_horizon(
            first,
            plan_day(from_input(first)),
            forecast_of,
            days=3,
            chosen={later: {"Lave-linge": 60}},
        )
    )

    by_day = {data.day: data for data, _ in result.days}
    assert by_day[later].chosen_starts == {"Lave-linge": 60}
    assert by_day[first.day + timedelta(days=1)].chosen_starts == {}


def test_a_confirmed_grid_charge_counts_on_its_horizon_day() -> None:
    """Une charge réseau confirmée pour un jour de l'horizon : il part plus haut ; son
    plan gardé la porte, et sa courbe monte pendant la charge au lieu de partir pleine (17/12/2026 :
    de J+2 à J+6, l'option confirmée n'était comptée nulle part)."""
    from wattslot.planning.full_charge import FullChargeOption
    from wattslot.planning.runner import PROGRAMMED_KEY, horizon_state

    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 3)}
    later = first.day + timedelta(days=1)  # le premier jour de l'horizon après « demain »

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    energy = 1.0
    option = FullChargeOption(kind="grid", day=later, from_hour=2, to_hour=4, energy_kwh=energy)
    first_result = plan_day(from_input(first))
    plain = asyncio.run(compute_horizon(first, first_result, forecast_of, days=3))
    found = asyncio.run(
        compute_horizon(first, first_result, forecast_of, days=3, programmed=option)
    )

    assert list(found.before_programmed) == [later]
    before = found.before_programmed[later]
    data, result = found.days[1]
    assert data.battery.stored_kwh == pytest.approx(
        before.battery.stored_kwh + energy * 0.95, abs=0.1
    )
    assert before.battery.stored_kwh == plain.days[1][0].battery.stored_kwh
    state = horizon_state(data, result, option, before)
    assert state[PROGRAMMED_KEY]["day"] == later.isoformat()
    battery = next(item for item in state["planning"] if item.get("equipement") == "Batterie")
    assert battery["soc_initial_kwh"] == pytest.approx(before.battery.stored_kwh, abs=1e-3)
    # Les autres jours : rien de gardé ni de changé.
    other = horizon_state(*found.days[2], option, None)
    assert PROGRAMMED_KEY not in other


def test_horizon_stops_at_the_day_without_plan_and_hands_it_over(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Un jour que HiGHS déclare impossible arrête l'horizon, comme une prévision manquante :
    les jours calculés restent, le problème est passé à ``on_no_plan`` (lot 7.3)."""
    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 6)}
    failing = first.day + timedelta(days=3)

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    def plan_or_fail(problem: Problem, objective: Goal, explained: bool = True) -> Result:
        if problem.day == failing:
            raise NoPlanError("Infeasible", problem, objective)
        return plan_day(problem, objective, explained)

    first_result = plan_day(from_input(first))
    monkeypatch.setattr(horizon, "plan_day", plan_or_fail)
    captured: list[NoPlanError] = []

    result = asyncio.run(
        compute_horizon(first, first_result, forecast_of, days=6, on_no_plan=captured.append)
    )

    assert [data.day for data, _ in result.days] == [
        first.day + timedelta(days=k) for k in range(3)
    ]
    assert result.warnings == [
        {
            "code": "horizon_sans_solution",
            "params": {
                "jour": failing.isoformat(),
                "raison": "NoPlanError : pas de plan : Infeasible",
            },
        }
    ]
    assert [error.problem.day for error in captured] == [failing]


def test_an_impossible_day_gets_its_own_warning(monkeypatch: pytest.MonkeyPatch) -> None:
    """Consommation de base impossible (lot 7.3) : l'avertissement vient de ``on_impossible``,
    qui retrouve le saut de compteur, à la place de « horizon_interrompu »."""
    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 6)}
    failing = first.day + timedelta(days=2)

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    def plan_or_fail(problem: Problem, objective: Goal, explained: bool = True) -> Result:
        if problem.day == failing:
            raise ImpossibleDataError(problem.day, 20, 10674.1, 11.5)
        return plan_day(problem, objective, explained)

    first_result = plan_day(from_input(first))
    monkeypatch.setattr(horizon, "plan_day", plan_or_fail)
    told: list[ImpossibleDataError] = []

    def on_impossible(error: ImpossibleDataError) -> dict[str, Any]:
        told.append(error)
        return {"code": "donnees_impossibles_sans_origine", "params": {"jour": "x"}}

    result = asyncio.run(
        compute_horizon(first, first_result, forecast_of, days=6, on_impossible=on_impossible)
    )

    assert len(result.days) == 2
    assert result.warnings == [
        {"code": "donnees_impossibles_sans_origine", "params": {"jour": "x"}}
    ]
    assert [(e.day, e.hour) for e in told] == [(failing, 20)]


def test_the_solver_leaves_the_server_free(monkeypatch: pytest.MonkeyPatch) -> None:
    """Le solveur tourne hors de la boucle : pendant le calcul, les autres requêtes (les vues, qui
    lisent le dernier plan gardé) avancent au lieu d'attendre la fin de l'horizon."""
    first_state, _ = load(state_named("tomorrow_laundry"))
    first = from_v1(first_state)
    rng = random.Random(0)
    available = {first.day + timedelta(days=k): forecast(rng) for k in range(1, 3)}

    async def forecast_of(day: date) -> DayForecast:
        surplus = available[day]
        return DayForecast(surplus["net_horaire_signe"], surplus["production_solaire_horaire"])

    def slow_plan(problem: Problem, objective: Goal, explained: bool = True) -> Result:
        time.sleep(0.2)
        return plan_day(problem, objective, explained)

    first_result = plan_day(from_input(first))
    monkeypatch.setattr(horizon, "plan_day", slow_plan)

    async def scenario() -> int:
        ticks = 0

        async def other_request() -> None:
            nonlocal ticks
            while True:
                await asyncio.sleep(0.01)
                ticks += 1

        other = asyncio.create_task(other_request())
        await compute_horizon(first, first_result, forecast_of, days=3)
        other.cancel()
        return ticks

    # Deux jours de 0,2 s : une boucle gelée n'aurait avancé qu'entre les deux.
    assert asyncio.run(scenario()) >= 10
