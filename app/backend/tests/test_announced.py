"""Annoncé pour un jour : un équipement sans capteur ne tournera pas, ou tournera à ces heures."""

import asyncio
import random
from dataclasses import replace
from datetime import date, datetime, timedelta
from typing import Any, cast

import pytest

from tests.test_unmetered import (
    NOW,
    PARIS,
    TODAY,
    Meters,
    World,
    habits,
    keys,
    one,
    plan_flows,
    total,
    world,
)
from wattslot import unmetered, unmetered_history
from wattslot.planning import announced
from wattslot.planning.forecast_archive import _decisions, _dumps, decisions_of
from wattslot.planning.forecast_gaps import Decisions, Facts, consumption_reasons
from wattslot.storage.database import MIGRATIONS
from wattslot.unmetered import Slot

__all__ = ["world"]
TOMORROW = TODAY + timedelta(days=1)


def cooking(day: date) -> dict[int, float]:
    """De 18h à 20h, tous les jours jusqu'à la mi-décembre, puis plus du tout."""
    return {18: 1.0, 19: 1.1} if date(2026, 10, 1) <= day < date(2026, 12, 14) else {}


@pytest.fixture
def oven(world: World) -> str:
    world.meters = Meters(cooking)
    return world.declare("Four", habit={"slots": [{"start": 18, "end": 20}]})


def shown(world: World, day: date = TOMORROW) -> dict[str, Any]:
    answer = world.api.get(f"/api/unmetered/days/{day}")
    assert answer.status_code == 200, answer.text
    (found,) = answer.json()["devices"]
    return cast(dict[str, Any], found)


def tell(world: World, key: str, day: date = TOMORROW, code: int = 200, **form: Any) -> Any:
    answer = world.api.put(f"/api/unmetered/days/{day}/{key}", json=form)
    assert answer.status_code == code, answer.text
    return answer.json()


def withdraw(world: World, key: str, day: date = TOMORROW) -> None:
    assert world.api.delete(f"/api/unmetered/days/{day}/{key}").status_code == 200


def change(world: World, day: date = TOMORROW) -> dict[int, float]:
    found = unmetered_history._change(world.state, world.house, day, world.now)
    return {hour: kwh for hour, kwh in found.items() if abs(kwh) > 1e-9}


def rows(world: World, day: date = TOMORROW, measured: int = 0) -> list[unmetered.UnmeteredRow]:
    return unmetered_history.timeline_rows(
        world.state, world.house, day, plan_flows(day, measured), {}, True, world.now
    )


def test_nothing_changes_without_an_announcement(world: World) -> None:
    world.declare()
    assert change(world) == {}
    # Sans annonce, le calcul ne lit même pas la maison.
    assert asyncio.run(unmetered_history.change_of(world.state, TOMORROW)) == {}
    found = shown(world)
    # Deux jours sur trois : la prévision n'en compte qu'une partie, les deux choix ont un sens.
    assert (found["runs"], found["can_skip"], found["can_run"]) == (None, True, True)
    assert found["usual"] == [[4, 6]]


def test_a_device_announced_off_leaves_the_forecast_that_day_only(world: World) -> None:
    key = world.declare()
    (before,) = rows(world)
    tell(world, key, runs=False)
    found = change(world)
    assert found == pytest.approx({h: -kwh for h, kwh in before.planned_hours.items()}, abs=0.001)
    assert change(world, TODAY) == change(world, TOMORROW + timedelta(days=1)) == {}
    (row,) = rows(world)
    assert (row.runs, row.bars, row.planned_hours) == (False, [], {})
    assert [(b.start_hour, b.end_hour) for b in row.skipped] == [(4, 6)]
    assert row.skipped[0].energy_kwh == pytest.approx(before.bars[0].energy_kwh)
    # Plan recalculé sans lui : le bloc garde toute l'énergie retirée, pas le peu qui reste.
    left = [replace(flow, consumption=0.1) for flow in plan_flows(TOMORROW, 0)]
    (after,) = unmetered_history.timeline_rows(
        world.state, world.house, TOMORROW, left, {}, True, world.now
    )
    assert after.skipped == row.skipped
    # Ses heures passées, la frise ne montre plus que ce qui est mesuré.
    assert rows(world, measured=6) == []


def test_an_announcement_is_withdrawn(world: World) -> None:
    key = world.declare()
    before = rows(world)
    tell(world, key, runs=False)
    assert shown(world)["can_cancel"]
    withdraw(world, key)
    assert change(world) == {} and rows(world) == before
    assert not shown(world)["can_cancel"]
    assert world.api.delete(f"/api/unmetered/days/{TOMORROW}/{key}").status_code == 409


def test_a_rarely_used_device_is_announced_at_its_usual_hours(world: World, oven: str) -> None:
    found = shown(world)
    assert (found["can_skip"], found["can_run"], found["can_move"]) == (False, True, True)
    assert (found["day_kwh"], found["length"]) == (pytest.approx(2.1, abs=0.1), 2)
    tell(world, oven, runs=True)
    assert shown(world)["told"] == [[18, 20]]
    # La part que la prévision comptait déjà n'est pas comptée deux fois.
    part = unmetered_history.expected_of(world.state, world.house, TOMORROW, NOW).parts[oven]
    assert sum(change(world).values()) + sum(part.values()) == pytest.approx(2.1, abs=0.1)
    (row,) = rows(world)
    assert (row.runs, row.bars[0].start_hour, row.bars[0].end_hour) == (True, 18, 20)


def test_other_hours_keep_the_usual_power(world: World, oven: str) -> None:
    tell(world, oven, runs=True, start=12, end=15)
    (row,) = rows(world)
    assert [(b.start_hour, b.end_hour) for b in row.bars] == [(12, 15)]
    assert row.bars[0].energy_kwh == pytest.approx(3.15, abs=0.15)
    assert shown(world)["told_kwh"] == pytest.approx(3.15, abs=0.15)
    # Déplacé de nouveau : le premier choix ne reste pas.
    tell(world, oven, runs=True, start=10, end=11)
    assert {h for h, kwh in change(world).items() if kwh > 0} == {10}


def test_a_moved_device_leaves_its_usual_hours(world: World) -> None:
    key = world.declare()
    tell(world, key, runs=True, start=10, end=12)
    found = change(world)
    assert found[4] < 0 and found[5] < 0 and found[10] > 0 and found[11] > 0


def test_what_cannot_be_announced_is_refused(world: World, oven: str) -> None:
    assert tell(world, oven, code=409, runs=False)["detail"] == "nothing_to_skip"
    assert tell(world, oven, code=422, runs=True, start=15, end=12)["detail"] == "hours_invalid"
    assert tell(world, "inconnu", code=404, runs=True)["detail"] == "unmetered_unknown"
    for day in (TODAY - timedelta(days=1), TODAY + timedelta(days=7)):
        assert tell(world, oven, day=day, code=422, runs=True)["detail"] == "day_out_of_horizon"
    # 18 h 05 : l'heure en cours s'annonce encore, pas celle d'avant.
    assert tell(world, oven, day=TODAY, code=422, runs=True, start=17, end=19)
    tell(world, oven, day=TODAY, runs=True, start=18, end=19)


def test_an_unknown_power_is_never_invented(world: World) -> None:
    key = world.declare("Four", habit={"slots": [{"start": 14, "end": 16}]})
    found = shown(world)
    assert (found["day_kwh"], found["can_run"], found["can_move"]) == (None, False, False)
    assert tell(world, key, code=409, runs=True, start=10, end=11)["detail"] == "power_unknown"


def test_a_declared_power_is_enough(world: World) -> None:
    habit = {"slots": [{"start": 14, "end": 16}], "power_w": 2000}
    key = world.declare("Four", habit=habit)
    tell(world, key, runs=True)
    assert change(world) == pytest.approx({14: 2.0, 15: 2.0})


def test_a_share_that_is_not_known_is_not_removed_alone(world: World) -> None:
    first = world.declare()
    world.declare("Sèche-serviettes")
    answer = world.api.get(f"/api/unmetered/days/{TOMORROW}").json()["devices"]
    assert [found["shared_with"] for found in answer] == [["Sèche-serviettes"], ["Climatisation"]]
    assert not any(found["can_skip"] or found["can_move"] for found in answer)
    assert tell(world, first, code=409, runs=False)["detail"] == "nothing_to_skip"


def test_past_hours_of_today_are_left_alone(world: World) -> None:
    """À 18 h, la climatisation du matin a déjà tourné : l'annoncer le soir ne retire rien à 4 h."""
    key = world.declare()
    tell(world, key, day=TODAY, runs=True, start=20, end=22)
    assert set(change(world, TODAY)) == {20, 21}
    changed = announced.changes_since(world.state.database, TODAY, NOW - timedelta(hours=9))
    assert set(changed["Climatisation"]) == {20, 21}


def test_a_deleted_device_changes_nothing_any_more(world: World) -> None:
    key = world.declare()
    tell(world, key, runs=False)
    assert world.api.delete(f"/api/unmetered/{key}").status_code == 204
    assert change(world) == {}


# --- Les mesures ont le dernier mot -----------------------------------------------------------


def lunch(day: date) -> dict[int, float]:
    return {12: 1.0, 13: 1.0} if day == date(2026, 12, 12) else {}


def test_a_consumption_is_looked_for_at_the_announced_hours() -> None:
    """Une cuisson de midi, jamais vue à cette heure, serait restée un pic sans nom."""
    day = date(2026, 12, 12)
    found, _ = habits(lunch, lambda d: {} if d == day else cooking(d))
    device = one("a", None, Slot(start=18, end=20))
    assert unmetered.estimate(found, day, [device]) == {}
    told = unmetered.estimate(found, day, [device], {"a": {12: 1.05, 13: 1.05}})
    assert {m.astimezone(PARIS).hour for m in told} == {12, 13}
    assert keys(told)["a"] == pytest.approx(2.0, abs=0.1)


def test_announced_but_not_seen_gives_nothing_there() -> None:
    day = date(2026, 12, 12)
    found, _ = habits(cooking)
    device = one("a", None, Slot(start=18, end=20))
    told = unmetered.estimate(found, day, [device], {"a": {12: 1.05, 13: 1.05}})
    # Rien à midi, mais son habitude s'est vue le soir : c'est elle qui est dite.
    assert {m.astimezone(PARIS).hour for m in told} == {18, 19}


def test_an_announcement_never_takes_more_than_expected() -> None:
    day = date(2026, 12, 12)
    found, _ = habits(lambda d: {12: 6.0} if d == day else {})
    told = unmetered.estimate(found, day, [one("a", None, Slot(start=18, end=20))], {"a": {12: 1}})
    assert keys(told)["a"] == pytest.approx(1.5)


def test_two_announced_devices_share_what_is_not_known() -> None:
    day = date(2026, 12, 12)
    found, _ = habits(lunch)
    those = [one("a", None, Slot(start=18, end=20)), one("b", None, Slot(start=20, end=21))]
    told = unmetered.estimate(found, day, those, {"a": {12: 1.0}, "b": {12: 1.0}})
    assert set(keys(told)) == {"a+b"}


def test_the_totals_of_an_announced_day_hold(world: World) -> None:
    key = world.declare(since="2026-12-02")
    day = date(2026, 12, 29)
    plain = total(world.day(day))
    entry = announced.Entry(at=NOW, runs=True, hours={9: 1.0}, told=[9])
    one_ = announced.Announced(device=key, name="Climatisation", usual={}, entries=[entry])
    announced.save(world.state.database, day, one_)
    assert total(world.day(day)) == pytest.approx(plain, abs=0.003)


# --- Prévision et écarts ----------------------------------------------------------------------


def test_the_baseline_takes_the_change_and_never_goes_below_zero() -> None:
    assert announced.apply({4: 1.0, 5: 0.2}, {4: -0.4, 5: -0.5, 12: 1.0}) == pytest.approx(
        {4: 0.6, 5: 0.0, 12: 1.0}
    )
    chance = random.Random(1)
    before = {h: chance.uniform(0.1, 2) for h in range(24)}
    phases = {n: {h: kwh * n / 6 for h, kwh in before.items()} for n in (1, 2, 3)}
    after = announced.apply(before, {4: 1.0, 7: -0.05})
    split = announced.by_phase(phases, before, after)
    for hour in range(24):
        assert sum(hours[hour] for hours in split.values()) == pytest.approx(after[hour])


def told(database: Any, *entries: tuple[int, bool | None, dict[int, float]]) -> datetime:
    """Annonces de demain à ces heures d'aujourd'hui ; rend 12 h, l'heure de la prévision."""
    noon = NOW.replace(hour=12, minute=0)
    made = [
        announced.Entry(at=noon.replace(hour=hour), runs=runs, hours=hours)
        for hour, runs, hours in entries
    ]
    one_ = announced.Announced(device="a", name="Four", usual={18: 0.3}, entries=made)
    announced.save(database, TOMORROW, one_)
    return noon


def test_only_what_was_announced_after_the_forecast_explains_a_gap(world: World) -> None:
    database = world.state.database
    noon = told(database, (9, True, {12: 1.0}))
    assert announced.changes_since(database, TOMORROW, noon) == {}
    noon = told(database, (9, True, {12: 1.0}), (15, None, {18: 0.3}))
    assert announced.changes_since(database, TOMORROW, noon) == {"Four": {12: -1.0, 18: 0.3}}
    noon = told(database, (15, False, {}))
    plan = {"prevision_initiale": {"heure_iso": noon.isoformat()}, "planning": []}
    found = decisions_of(database, world.house.home, TOMORROW, plan)
    assert found.announced == {"Four": {18: -0.3}}
    with database:
        database.execute(
            "INSERT INTO day_decisions VALUES (?, ?)", (TOMORROW.isoformat(), _dumps(found))
        )
    assert _decisions(database, TOMORROW) == found


@pytest.mark.parametrize(
    "hour, gap, code, kwh", [(12, 1.0, "announced", 1.0), (18, -0.8, "announced_off", 0.8)]
)
def test_a_gap_says_what_was_announced(hour: int, gap: float, code: str, kwh: float) -> None:
    decisions = Decisions(announced={"Four": {12: 1.0, 18: -0.8}})
    facts = Facts(consumption={hour: 1.2}, decisions=decisions)
    (reason,) = consumption_reasons(facts)(range(hour, hour + 1), gap)
    assert (reason.code, reason.device, reason.kwh) == (code, "Four", kwh)
    # Contraire à l'écart, l'annonce ne l'explique pas.
    assert consumption_reasons(facts)(range(hour, hour + 1), -gap) == []


def test_the_last_migrations_stay_in_order() -> None:
    """Une migration insérée avant une autre bloque les bases déjà à jour : on ajoute à la fin."""
    for statement, table in zip(
        MIGRATIONS[-4:],
        ("announced_days", "day_balances", "day_accuracies", "device_notes"),
        strict=True,
    ):
        assert table in statement


def test_only_the_hours_of_its_own_are_removed(world: World) -> None:
    """Le partage n'est inconnu qu'à 5 h : l'heure de 4 h peut être retirée, pas l'autre."""
    first = world.declare()
    second = world.declare("Sèche-serviettes", habit={"slots": [{"start": 5, "end": 6}]})
    answer = world.api.get(f"/api/unmetered/days/{TOMORROW}").json()["devices"]
    assert [found["can_skip"] for found in answer] == [True, False]
    tell(world, first, runs=False)
    assert set(change(world)) == {4}
    alone, both = rows(world)
    assert (alone.devices, alone.runs, alone.bars) == ([first], False, [])
    assert (sorted(both.devices), both.bars[0].start_hour) == (sorted([first, second]), 5)


def test_a_day_when_it_runs_follows_the_recent_days(world: World) -> None:
    """Le chauffage a doublé depuis dix jours : déplacé, il garde l'énergie que la prévision lui
    compte, et non la moyenne de tous les jours vus."""

    def stronger(day: date) -> dict[int, float]:
        if day < TODAY - timedelta(days=35):
            return {}
        each = 1.6 if day >= TODAY - timedelta(days=10) else 0.6
        return {4: each, 5: each}

    world.meters = Meters(stronger)
    key = world.declare()
    found = shown(world)
    assert found["length"] == 2
    assert 2.6 < found["counted_kwh"] <= found["day_kwh"] + 0.001 < 3.3
    tell(world, key, runs=True, start=10, end=12)
    assert sum(change(world).values()) >= -0.001


def test_a_day_when_it_runs_is_never_less_than_the_forecast_counts() -> None:
    device = one()
    seen = {TODAY - timedelta(days=age): {4: 1.0, 5: 1.0} for age in range(1, 8)}
    usual = unmetered_history._usual_day(device, TOMORROW, seen, {4: 1.2, 5: 1.8})
    assert usual is not None and usual.length == 2
    assert usual.kwh == pytest.approx(3.0)
    less = unmetered_history._usual_day(device, TOMORROW, seen, {4: 0.5})
    assert less is not None and less.kwh == pytest.approx(2.0)


def test_a_device_counted_in_full_is_confirmed_too(world: World) -> None:
    """Prévu tous les jours : « tournera » est proposé comme aux autres, sans rien compter deux
    fois."""
    world.meters = Meters(lambda day: {4: 1.5, 5: 1.5})
    key = world.declare()
    found = shown(world)
    assert (found["can_skip"], found["can_run"], found["can_move"]) == (True, True, True)
    tell(world, key, runs=True)
    assert sum(abs(kwh) for kwh in change(world).values()) == pytest.approx(0.0, abs=0.1)
    (row,) = rows(world)
    assert (row.runs, row.bars[0].start_hour, row.bars[0].end_hour) == (True, 4, 6)
    assert shown(world)["can_cancel"] and not shown(world)["can_run"]
    tell(world, key, code=409, runs=True)


def test_the_week_lists_only_what_will_run(world: World) -> None:
    """Semaine, départs : « tournera » y est, avec ses heures ; ni l'habitude, ni « ne tournera
    pas », ni une annonce retirée."""

    def told() -> dict[date, list[tuple[str, str, int, int]]]:
        found = unmetered.announced_runs(world.state.database, TODAY, TODAY + timedelta(days=6))
        return {
            day: [(one.device, one.icon, one.start_hour, one.end_hour) for one in runs if one.id]
            for day, runs in found.items()
        }

    key = world.declare()
    assert told() == {}
    tell(world, key, runs=True, start=14, end=16)
    assert told() == {TOMORROW: [("Climatisation", "OtherLoad", 14, 16)]}
    withdraw(world, key)
    assert told() == {}
    tell(world, key, runs=False)
    assert told() == {}


def test_the_announced_devices_are_in_the_order_of_the_day(world: World, oven: str) -> None:
    """Notifications et Semaine : l'ordre des heures, pas celui des équipements."""
    other = world.declare(habit={"slots": [{"start": 4, "end": 6}], "power_w": 1000})
    tell(world, oven, runs=True, start=16, end=18)
    tell(world, other, runs=True, start=9, end=11)
    (runs,) = unmetered.announced_runs(world.state.database, TOMORROW, TOMORROW).values()
    assert [(run.id, run.start_hour) for run in runs] == [(other, 9), (oven, 16)]
