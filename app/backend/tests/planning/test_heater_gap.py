"""Écart minimal entre deux chauffes d'un chauffe-eau : un cycle fini à 1h ne laisse plus placer
celui du jour à 2h, ballon encore chaud (17/12/2026)."""

import math
from dataclasses import replace
from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

from tests.v1_oracle import STATES, load
from wattslot.planning import heater_gap
from wattslot.planning.cycles import DAY_MIN
from wattslot.planning.engine import plan_day
from wattslot.planning.inputs import CarriedCycle, PlanningInput, from_v1
from wattslot.planning.plan import Plan, Slot
from wattslot.planning.problem import Task, from_input

HEATER = "Chauffe-eau"  # tâche due de l'état capturé n° 0
KEY = "chauffeeau"
GAP = 12 * 60


def day(**changes: object) -> PlanningInput:
    """L'état n° 0 (chauffe-eau à placer, heures creuses 22 h-6 h) calculé dès minuit."""
    data, _ = load(STATES[0])
    found = from_v1(data)
    found = replace(
        found,
        first_hour=0,
        due_tasks=tuple(t for t in found.due_tasks if t.name == HEATER),
        waiting_tasks=(),
        frozen=(),
        real_segments={},
    )
    return replace(found, **changes)  # type: ignore[arg-type]


def heater(data: PlanningInput) -> Task:
    return next(t for t in from_input(data).tasks if t.label == HEATER)


CARRIED = (CarriedCycle(name=HEATER, end_min=73, hourly_kwh={0: 0.6, 1: 0.3}, energy_kwh=2.3),)


def test_without_a_gap_the_heater_may_start_right_after_the_cycle_of_the_day_before() -> None:
    assert heater(day(carried=CARRIED)).earliest_min == 73


def test_the_gap_pushes_the_start_after_a_carried_cycle() -> None:
    assert heater(day(carried=CARRIED, min_gaps={KEY: GAP})).earliest_min == 73 + GAP


def test_the_gap_counts_from_a_cycle_ended_before_midnight() -> None:
    data = day(min_gaps={KEY: GAP}, previous_ends={KEY: -60})  # fini la veille à 23 h
    assert heater(data).earliest_min == GAP - 60


def test_no_gap_without_a_cycle_the_day_before() -> None:
    assert heater(day(min_gaps={KEY: GAP})).earliest_min == 0


def test_the_gap_never_makes_the_day_impossible() -> None:
    data = day(min_gaps={KEY: GAP}, previous_ends={KEY: 20 * 60})
    task = heater(data)
    assert task.earliest_min == DAY_MIN - math.ceil(task.cycle_min)
    plan = plan_day(from_input(data)).day
    assert any(isinstance(i, Slot) and i.device == HEATER for i in plan.items)


def test_a_start_chosen_by_the_user_is_kept() -> None:
    data = day(carried=CARRIED, min_gaps={KEY: GAP}, chosen_starts={HEATER: 2 * 60})
    assert heater(data).earliest_min < 2 * 60


def test_the_heater_is_placed_after_the_gap() -> None:
    plan = plan_day(from_input(day(carried=CARRIED, min_gaps={KEY: GAP}))).day
    slot = next(i for i in plan.items if isinstance(i, Slot) and i.device == HEATER)
    assert slot.start_min is not None and slot.start_min >= 73 + GAP


def test_the_last_ends_of_a_plan_are_seen_from_the_next_day() -> None:
    plan = Plan.model_validate(
        {
            "planning": [
                {"equipement": HEATER, "debut_min": 600, "fin_min": 780, "energie_kwh": 2.0},
                {"equipement": HEATER, "debut_min": 1320, "fin_min": 1393, "energie_kwh": 2.3},
                {"equipement": "Lave-linge", "debut_min": 600, "fin_min": 690, "energie_kwh": 1.0},
            ]
        }
    )
    assert heater_gap.ends_of_plan(plan) == {KEY: -47, "lavelinge": 690 - DAY_MIN}
    assert heater_gap.ends_of_plan(None) == {}


def test_minutes_are_counted_from_the_midnight_of_the_day() -> None:
    zone = ZoneInfo("UTC")
    moment = datetime(2026, 12, 16, 23, 0, tzinfo=UTC)
    assert heater_gap.minutes_from(moment, date(2026, 12, 17), zone) == -60
