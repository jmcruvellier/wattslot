"""Écarts de la première prévision expliqués : plages, faits mesurés et décisions."""

from collections.abc import Sequence
from random import Random
from typing import Any

import pytest

from wattslot.planning.forecast_accuracy import HOURLY_KEY, AccuracyItem, MeasuredHour, assess
from wattslot.planning.forecast_gaps import DEVICES_KEY, Decisions, Facts, GapRange, ranges, sense

FLAT = [0.4] * 24
NOTHING = [0.0] * 24


def at(hours: dict[int, float], base: list[float] | None = None) -> list[float]:
    return [(base or NOTHING)[h] + hours.get(h, 0.0) for h in range(24)]


def initial(
    consumption: list[float],
    production: list[float] = NOTHING,
    grid: list[float] | None = None,
    devices: dict[str, list[float]] | None = None,
    at_: str = "00:01",
    soc: float = 12.0,
) -> dict[str, Any]:
    found: dict[str, Any] = {
        "heure_iso": f"2026-12-29T{at_}:00+01:00",
        HOURLY_KEY: {
            "production": production,
            "consommation": consumption,
            "soc_pct": [soc] * 24,
            "soutire": grid
            or [max(0.0, c - p) for c, p in zip(consumption, production, strict=True)],
            "injecte": [max(0.0, p - c) for c, p in zip(consumption, production, strict=True)],
        },
    }
    return found if devices is None else {**found, DEVICES_KEY: devices}


def judge(
    first: dict[str, Any],
    consumption: Sequence[float | None],
    production: Sequence[float | None] | None = None,
    today: bool = False,
    battery: dict[int, tuple[float, float]] | None = None,  # heure → (énergie, niveau)
    capacity: float = 5.0,  # 0 : sans recherche des recalages du niveau
    **facts: Any,
) -> dict[str, AccuracyItem]:
    level = 12.0
    measured = {}
    for h, used in enumerate(consumption):
        stored, level = (battery or {}).get(h, (0.0, level))
        sun = production[h] if production else 0.0
        measured[h] = MeasuredHour(sun, used, level, stored)
    found = assess(
        first,
        measured,
        today=today,
        solar=production is not None,
        battery=battery is not None,
        capacity_kwh=capacity,
        start_percent=12.0,
        facts=Facts(**{"planned": first.get(DEVICES_KEY), **facts}),
    )
    assert found.status == "ok"
    return {item.key: item for item in found.items}


def said(item: AccuracyItem) -> list[tuple[int, int, list[str]]]:
    return [(r.start_hour, r.end_hour, [x.code for x in r.reasons]) for r in item.ranges]


def test_the_strongest_ranges_are_told_in_the_order_of_the_day() -> None:
    gaps = {h: 0.0 for h in range(24)} | {1: 0.5, 4: 1.2, 5: 1.6, 9: -0.6, 13: 0.9, 20: -0.05}

    assert ranges(gaps) == [(4, 6, pytest.approx(2.8)), (9, 10, -0.6), (13, 14, 0.9)]
    # Le même écart répandu sur la journée n'a pas de moment à montrer.
    assert ranges({h: 0.09 for h in range(24)}) == []
    # Une heure sans mesure coupe la plage : rien n'est supposé d'elle.
    assert [r[:2] for r in ranges({4: 1.0, 6: 1.0})] == [(4, 5), (6, 7)]


def test_what_no_device_explains_is_not_attributed() -> None:
    used = at({4: 1.4, 5: 1.6}, FLAT)
    item = judge(
        initial(FLAT, devices={"Lave-linge": NOTHING}),
        [*used],
        devices={"Lave-linge": {4: 0.0, 5: 0.0}, "Télévision": {4: 0.2, 5: 0.2}},
        managed=frozenset({"Lave-linge"}),
    )["consumption"]

    assert said(item) == [(4, 6, ["unattributed"])]
    reason = item.ranges[0].reasons[0]
    assert (reason.kwh, reason.total_kwh) == (3.4, 3.8)
    assert item.ranges[0].gap_kwh == 3.0


def test_a_device_explains_a_gap_only_against_its_own_first_forecast() -> None:
    """Le chauffe-eau tourne comme prévu à 0 h : l'écart de 0 h n'est pas le sien."""
    heater = at({0: 0.8, 1: 0.8})
    first = initial(at({0: 0.8, 1: 0.8}, FLAT), devices={"Chauffe-eau": heater})
    options: dict[str, Any] = {
        "devices": {"Chauffe-eau": {0: 0.8, 1: 0.8}},
        "managed": frozenset({"Chauffe-eau"}),
    }
    used = at({0: 2.8, 1: 2.8}, FLAT)

    assert said(judge(first, [*used], **options)["consumption"]) == [(0, 2, ["unattributed"])]
    # Journée d'avant ce détail : l'appareil est dit en marche, rien de plus.
    old = {key: value for key, value in first.items() if key != DEVICES_KEY}
    assert said(judge(old, [*used], **options)["consumption"])[0][2] == ["running", "unattributed"]


@pytest.mark.parametrize(
    ("planned", "ran", "decisions", "code", "decision"),
    [
        ({}, {13: 1.5, 14: 1.5}, Decisions(), "unplanned", None),
        ({}, {13: 1.5, 14: 1.5}, Decisions(asked={"Lave-linge": 501}), "unplanned", "asked"),
        ({18: 1.5, 19: 1.5}, {13: 1.5, 14: 1.5}, Decisions(), "moved", None),  # en avance
        ({9: 1.5, 10: 1.5}, {13: 1.5, 14: 1.5}, Decisions(), "moved", None),  # en retard
        (
            {9: 1.5, 10: 1.5},
            {13: 1.5, 14: 1.5},
            Decisions(chosen=frozenset({"Lave-linge"})),
            "moved",
            "chosen",
        ),
        (
            {9: 1.5, 10: 1.5},
            {13: 1.5, 14: 1.5},
            Decisions(replanned={"Lave-linge": [(13.0, 15.0)]}),
            "moved",
            "replanned",
        ),
        ({13: 0.4, 14: 0.4}, {13: 1.5, 14: 1.5}, Decisions(), "more", None),
    ],
)
def test_a_start_moved_or_not_planned(
    planned: dict[int, float],
    ran: dict[int, float],
    decisions: Decisions,
    code: str,
    decision: str | None,
) -> None:
    item = judge(
        initial(at(planned, FLAT), devices={"Lave-linge": at(planned)}),
        [*at(ran, FLAT)],
        devices={"Lave-linge": ran},
        managed=frozenset({"Lave-linge"}),
        decisions=decisions,
    )["consumption"]
    # Des écarts qui se compensent : la grandeur est bien prévue au total, et c'est dit.
    if item.level == "good":
        assert item.offset and item.ranges == []
        return
    found = next(r for r in item.ranges if r.start_hour == 13).reasons
    assert [(r.code, r.decision) for r in found] == [(code, decision)]


def _moved(decisions: Decisions, ran: dict[int, float]) -> list[GapRange]:
    planned = {9: 1.5, 10: 1.5}
    return judge(
        initial(at(planned, FLAT), devices={"Lave-linge": at(planned)}),
        [*at({**ran, 4: 6.0}, FLAT)],  # assez d'autre chose pour que la journée soit mal prévue
        devices={"Lave-linge": ran or {9: 0.0}},
        managed=frozenset({"Lave-linge"}),
        decisions=decisions,
    )["consumption"].ranges


def test_a_planned_device_that_ran_later_or_not_at_all() -> None:
    late = _moved(Decisions(chosen=frozenset({"Lave-linge"})), {13: 1.5, 14: 1.5})
    assert [(r.start_hour, r.reasons[0].code, r.reasons[0].decision) for r in late] == [
        (4, "unattributed", None),
        (9, "elsewhere", "chosen"),
        (13, "moved", "chosen"),
    ]
    assert (late[2].reasons[0].start_hour, late[2].reasons[0].end_hour) == (9, 11)
    never = _moved(Decisions(cancelled=frozenset({"Lave-linge"})), {})
    assert [(r.start_hour, r.reasons[0].code, r.reasons[0].decision) for r in never] == [
        (4, "unattributed", None),
        (9, "absent", "cancelled"),
    ]


def test_a_charge_set_afterwards_is_not_a_forecast_error() -> None:
    charge = {h: (1.0, 12.0 + 20 * (h - 1)) for h in (2, 3, 4)}
    levels: dict[int, tuple[float, float]] = {**charge, **{h: (0.0, 72.0) for h in range(5, 24)}}
    item = judge(
        initial(FLAT),
        [*FLAT],
        battery=levels,
        grid_charge={2: 1.0, 3: 1.0, 4: 1.0},
        decisions=Decisions(charge={3: "set", 4: "set"}),
    )["battery"]

    assert item.final_gap == 60.0 and item.others is None
    assert said(item) == [(2, 5, ["grid_charge"])]
    assert item.ranges[0].gap_kwh == 3.0  # des kWh échangés, jamais des points de niveau
    assert item.ranges[0].reasons[0].decision == "set"
    assert item.ranges[0].sense == "charged"


def test_a_charge_already_planned_is_no_gap() -> None:
    bought = at({2: 1.0, 3: 1.0, 4: 1.0}, FLAT)
    levels = {h: (1.0 if h in (2, 3, 4) else 0.0, 40.0) for h in range(24)}
    item = judge(initial(FLAT, grid=bought), [*FLAT], battery=levels, grid_charge={2: 1.0})
    assert item["battery"].level == "poor" and item["battery"].ranges == []


def test_only_measured_hours_count_and_the_total_is_not_adjusted() -> None:
    used: list[float | None] = [*at({4: 2.0}, FLAT)]
    used[10] = None  # sans mesure : ni zéro, ni écart
    item = judge(initial([0.4333] * 24), used)["consumption"]

    assert item.forecast == pytest.approx(0.4333 * 23, abs=1e-3)
    assert item.others is not None
    assert sum(r.gap_kwh for r in item.ranges) + item.others == pytest.approx(item.gap, abs=0.002)
    # En cours de journée, à partir de l'heure de la première prévision seulement.
    later = judge(initial(FLAT, at_="06:10"), [*at({4: 2.0, 8: 2.0}, FLAT)][:15], today=True)
    assert said(later["consumption"]) == [(8, 9, [])]


def test_a_day_without_sun_has_neither_percentage_nor_ranges() -> None:
    item = judge(initial(FLAT), [*FLAT], production=[*at({12: 0.2})])["production"]
    assert (item.percent, item.level, item.ranges) == (None, "good", [])


def test_the_level_follows_the_percentage_that_is_shown() -> None:
    """28/12/2026 : +23,5 % était dit « moyenne », et l'écart principal était le soleil (+12 %)."""
    day = initial([0.558] * 24, production=[0.233] * 24)
    measured = {h: MeasuredHour(0.2606, 0.689, None, None) for h in range(24)}
    found = assess(day, measured, today=False, solar=True, battery=False)
    percents = {item.key: (item.percent, item.level) for item in found.items}

    assert {key: level for key, (_, level) in percents.items()} == {
        "production": "fair",
        "consumption": "poor",
    }
    assert percents["production"][0] == pytest.approx(11.8, abs=0.05)
    assert percents["consumption"][0] == pytest.approx(23.5, abs=0.05)
    assert (found.level, found.worst) == ("poor", "consumption")
    # À niveau égal : celui qui dépasse le plus son propre seuil.
    both = assess(
        day,
        {h: MeasuredHour(0.2606, 0.64, None, None) for h in range(24)},
        today=False,
        solar=True,
        battery=False,
    )
    assert [item.level for item in both.items] == ["fair", "fair"]
    assert both.worst == "consumption"


def test_the_ranges_and_the_other_hours_make_the_whole_gap() -> None:
    """Avant arrondi : aux millièmes près, quels que soient les écarts et les heures sans mesure."""
    draw = Random(1)
    told = 0
    for _ in range(300):
        planned = [draw.uniform(0, 1.5) for _ in range(24)]
        used: list[float | None] = [draw.uniform(0, 1.8) for _ in range(24)]
        for hour in draw.sample(range(24), draw.randint(0, 3)):
            used[hour] = None
        sun = [draw.uniform(0, 1.2) for _ in range(24)]
        for item in judge(initial(planned, [0.5] * 24), used, production=sun).values():
            if item.ranges:
                told += 1
                assert item.others is not None
                parts = sum(one.gap_kwh for one in item.ranges) + item.others
                assert parts == pytest.approx(item.gap, abs=0.0025)
                assert item.gap == pytest.approx(item.measured - item.forecast, abs=0.0015)
    assert told > 200


@pytest.mark.parametrize(
    ("measured", "shown", "level"),
    [
        (10.44, 10, "good"),
        (10.5, 11, "fair"),
        (50.49, 50, "poor"),  # 29/12/2026 : 50 % dans le tableau, 51 % dans la fenêtre
        (20.44, 20, "fair"),
        (20.5, 21, "poor"),
        (-10.44, -10, "good"),
        (-20.5, -21, "poor"),
    ],
)
def test_the_level_agrees_with_the_rounded_percentage(
    measured: float, shown: int, level: str
) -> None:
    """« 10 % » à côté de « bonne jusqu'à 10 % » : jamais « moyenne »."""
    item = judge(initial([1.0] * 24), [1 + measured / 100] * 24)["consumption"]
    assert item.percent is not None
    assert (int(abs(item.percent) + 0.5) * (1 if shown > 0 else -1), item.level) == (shown, level)


@pytest.mark.parametrize(
    ("points", "level"), [(5.4, "good"), (5.5, "fair"), (12.4, "fair"), (12.5, "poor")]
)
def test_the_mean_gap_of_the_battery_has_no_sign(points: float, level: str) -> None:
    """La moitié du jour au-dessus, l'autre en dessous : rien ne se compense."""
    levels = {h: (0.0, 50 + (points if h % 2 else -points)) for h in range(24)}
    item = judge(initial(FLAT, soc=50.0), [*FLAT], battery=levels, capacity=0)["battery"]
    assert (item.gap, item.level, item.final_gap) == (points, level, points)


def test_the_last_level_is_told_at_its_own_hour() -> None:
    hours = {h: MeasuredHour(None, 0.4, None if h > 21 else 60.0, None) for h in range(24)}
    found = assess(initial(FLAT, soc=20.0), hours, today=False, solar=False, battery=True)
    battery = next(item for item in found.items if item.key == "battery")
    assert (found.until, battery.final_hour, battery.final_gap) == (24, 22, 40.0)


@pytest.mark.parametrize(
    ("planned", "charged", "discharged", "expected"),
    [
        (0.0, 1.0, 0.0, "charged"),
        (0.5, 1.0, 0.0, "charge_more"),
        (0.5, 0.2, 0.0, "charge_less"),
        (0.5, 0.0, 0.0, "not_charged"),
        (0.0, 0.0, 0.3, "discharged"),
        (-0.3, 0.0, 0.8, "discharge_more"),
        (-0.8, 0.0, 0.3, "discharge_less"),
        (-0.8, 0.0, 0.0, "not_discharged"),
        (-0.5, 0.6, 0.0, "charged_instead"),
        (0.36, 0.0, 0.28, "discharged_instead"),  # 29/12/2026, 13h à 15h
        (-0.5, 0.6, 0.2, "both_more"),
        (0.5, 0.1, 0.3, "both_less"),
        (0.2, 0.9, 0.3, "cycled_more"),  # l'écart net (+0,4) cacherait la décharge
    ],
)
def test_what_the_battery_did_is_said_not_its_net_gap(
    planned: float, charged: float, discharged: float, expected: str
) -> None:
    hours = (2, 3)
    found = sense(
        range(2, 4),
        dict.fromkeys(hours, charged),
        dict.fromkeys(hours, discharged),
        dict.fromkeys(hours, planned),
    )
    assert found == expected


def test_quantities_go_from_the_worst_to_the_best() -> None:
    levels = {h: (0.0, 60.0) for h in range(24)}
    found = judge(
        initial(at({}, [0.5] * 24), [0.3] * 24),
        [0.62] * 24,
        production=[0.31] * 24,
        battery=levels,
        capacity=0,
    )
    assert list(found) == ["battery", "consumption", "production"]


def test_the_purchase_is_compared_on_the_measured_hours() -> None:
    hours = {
        h: MeasuredHour(None, 0.4, None, None, bought=None if h == 5 else 0.6) for h in range(24)
    }
    first = initial(FLAT, grid=[0.25] * 24)

    def purchase(measured: dict[int, MeasuredHour]) -> list[float] | None:
        found = assess(first, measured, today=False, solar=False, battery=False).purchase
        return [found.forecast, found.measured] if found else None

    assert purchase(hours) == pytest.approx([5.75, 13.8])
    # Trop peu d'heures d'achat connues : rien n'est dit.
    assert purchase({h: MeasuredHour(None, 0.4, None, None) for h in range(24)}) is None
