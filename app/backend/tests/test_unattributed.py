"""Répartition de la consommation non attribuée, sur des maisons inventées dont la vraie
répartition est connue."""

import random
from collections import defaultdict
from collections.abc import Callable, Iterable
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

from wattslot.unattributed import Habits, Unattributed, breakdown

PARIS = ZoneInfo("Europe/Paris")
FIRST = date(2026, 1, 5)  # un lundi
DAYS = 70
TODAY = FIRST + timedelta(days=DAYS + 60)

Devices = Callable[[int], dict[int, float]]


def rests(
    devices: Devices, base: float | Callable[[int], float] = 0.15, first: date = FIRST
) -> dict[datetime, float]:
    """Heures d'une maison : un fond qui varie d'un dixième, et ce que ``devices`` y ajoute
    chaque jour, heure par heure."""
    chance = random.Random(1)
    found = {}
    for index in range(DAYS):
        start = datetime.combine(first + timedelta(days=index), time(), PARIS).astimezone(UTC)
        end = datetime.combine(first + timedelta(days=index + 1), time(), PARIS).astimezone(UTC)
        level = base(index) if callable(base) else base
        added = devices(index)
        while start < end:
            hour = start.astimezone(PARIS).hour
            found[start] = level * max(0.3, chance.gauss(1, 0.1)) + added.get(hour, 0.0)
            start += timedelta(hours=1)
    return found


def days(first: int = 0, count: int = DAYS) -> list[date]:
    return [FIRST + timedelta(days=first + n) for n in range(count)]


def split(
    hours: dict[datetime, float], wanted: Iterable[date] | None = None
) -> tuple[dict[str, float], Unattributed]:
    found = breakdown(Habits(hours, PARIS), wanted or days(), TODAY, "hour")
    assert found is not None
    return defaultdict(float, {part.kind: part.energy_kwh for part in found.parts}), found


def heating(hours: Iterable[int]) -> Devices:
    return lambda _: dict.fromkeys(hours, 1.0)


@pytest.mark.parametrize(
    ("devices", "base", "recurring"),
    [
        (lambda _: {}, 0.15, 0.0),
        (lambda n: {4: 1.4, 5: 1.4} if n % 3 else {}, 0.15, 2.8 * 46),
        (heating([*range(6, 11), *range(14, 23)]), 0.15, 14.0 * DAYS),  # plus de la moitié du jour
        (heating(range(3, 23)), 0.15, 20.0 * DAYS),
        (lambda _: {18: 0.4, 19: 0.4}, 0.6, 0.8 * DAYS),  # sous le fond, mais bien au-dessus de lui
        (lambda _: {18: 0.4}, 0.02, 0.4 * DAYS),
        (lambda n: {10: 1.2} if n % 7 == 5 else {}, 0.15, 1.2 * 10),  # chaque samedi
        (lambda n: {4: 1.4} if n >= DAYS - 12 else {}, 0.15, 1.4 * 12),  # habitude récente
    ],
    ids=[
        "rien",
        "habitude",
        "chauffage",
        "chauffage long",
        "fond élevé",
        "fond faible",
        "samedi",
        "récente",
    ],
)
def test_what_is_known_of_a_home_is_found_again(
    devices: Devices, base: float, recurring: float
) -> None:
    parts, _ = split(rests(devices, base))

    assert parts["base"] == pytest.approx(base * 24 * DAYS, rel=0.08)
    assert parts["recurring"] == pytest.approx(recurring, rel=0.08, abs=0.5)
    assert parts["peak"] < 0.5


def test_a_rare_use_is_a_peak_and_does_not_prove_itself() -> None:
    parts, found = split(rests(lambda n: {13: 1.0} if n == 30 else {}), days(30, 1))

    assert parts["recurring"] == 0
    assert parts["peak"] == pytest.approx(1.0, abs=0.1)
    (peak,) = [part for part in found.parts if part.kind == "peak"]
    assert [(slot.start, slot.end, slot.days) for slot in peak.slots] == [(13, 14, 1)]


def test_a_small_habit_stays_in_the_rest_rather_than_being_guessed() -> None:
    parts, _ = split(rests(lambda _: {6: 0.05, 7: 0.05}))

    assert parts["recurring"] == parts["peak"] == 0
    assert parts["other"] > 0.05 * DAYS


def test_the_level_follows_the_season() -> None:
    hours = rests(lambda _: {}, lambda n: 0.1 + 0.2 * n / DAYS)

    start, _ = split(hours, days(0, 7))
    end, _ = split(hours, days(DAYS - 7, 7))

    assert end["base"] > 1.6 * start["base"]


def test_missing_hours_are_absent_never_null() -> None:
    whole = rests(lambda n: {4: 1.4, 5: 1.4})
    chance = random.Random(2)
    holed = {m: kwh for m, kwh in whole.items() if chance.random() > 0.2}

    parts, found = split(holed)

    assert sum(parts.values()) == pytest.approx(sum(holed.values()), abs=0.01)
    base = next(part for part in found.parts if part.kind == "base")
    assert base.mean_w == pytest.approx(150, rel=0.05)  # sur les seules heures mesurées
    # La moyenne d'une heure ne porte que sur les jours où elle est mesurée.
    bar = next(bar for bar in found.bars if bar.start == 4)
    assert sum(bar.parts.values()) == pytest.approx(1.55, rel=0.05)


def test_an_hour_never_measured_has_no_bar() -> None:
    hours = {m: k for m, k in rests(lambda _: {}).items() if m.astimezone(PARIS).hour != 9}

    _, found = split(hours)

    assert [bar.start for bar in found.bars] == [h for h in range(24) if h != 9]


def test_a_day_under_way_is_split_from_the_other_days() -> None:
    whole = rests(lambda _: {4: 1.4})
    last = days()[-1]
    so_far = {
        m: k
        for m, k in whole.items()
        if m.astimezone(PARIS) < datetime.combine(last, time(7), PARIS)
    }

    parts, found = split(so_far, [last])

    assert len(found.bars) == 7
    assert parts["recurring"] == pytest.approx(1.4, abs=0.1)
    assert parts["base"] == pytest.approx(0.15 * 7, rel=0.1)


def test_too_few_days_give_a_total_and_no_split() -> None:
    whole = rests(lambda _: {4: 1.4})
    few = {m: k for m, k in whole.items() if m.astimezone(PARIS).date() in days(0, 13)}
    enough = {m: k for m, k in whole.items() if m.astimezone(PARIS).date() in days(0, 14)}

    found = breakdown(Habits(few, PARIS), days(0, 13), TODAY, "hour")

    assert found is not None
    assert (found.days, found.parts, found.bars) == (13, [], [])
    assert split(enough)[1].parts
    assert breakdown(Habits({}, PARIS), days(), TODAY, "hour") is None


def test_isolated_days_are_kept_apart_inside_a_longer_period() -> None:
    whole = rests(lambda _: {})
    kept = {*days(0, 20), days()[-1]}  # le dernier jour n'a aucun voisin mesuré
    hours = {m: k for m, k in whole.items() if m.astimezone(PARIS).date() in kept}

    parts, _ = split(hours)

    assert parts["unsplit"] == pytest.approx(0.15 * 24, rel=0.1)
    assert sum(parts.values()) == pytest.approx(sum(hours.values()), abs=0.01)


@pytest.mark.parametrize(("first", "length"), [(date(2026, 3, 1), 23), (date(2026, 9, 27), 25)])
def test_the_clock_change_loses_nothing(first: date, length: int) -> None:
    hours = rests(lambda _: {}, first=first)
    change = date(2026, 3, 29) if length == 23 else date(2026, 10, 25)
    own = [kwh for m, kwh in hours.items() if m.astimezone(PARIS).date() == change]
    assert len(own) == length

    found = breakdown(Habits(hours, PARIS), [change], TODAY + timedelta(days=300), "hour")

    assert found is not None
    assert sum(part.energy_kwh for part in found.parts) == pytest.approx(sum(own), abs=0.005)
    # L'heure répétée réunit ses deux heures réelles ; celle qui n'existe pas n'a pas de barre.
    assert len(found.bars) == min(length, 24)


def test_months_add_up_their_days_and_a_year_its_months() -> None:
    hours = rests(lambda n: {4: 1.4} if n % 3 else {13: 0.9} if n % 11 == 0 else {})
    habits = Habits(hours, PARIS)

    def sums(wanted: list[date]) -> dict[str, float]:
        found = breakdown(habits, wanted, TODAY, "month")
        assert found is not None
        return defaultdict(float, {part.kind: part.energy_kwh for part in found.parts})

    single = [sums([day]) for day in days()]
    months = [sums([d for d in days() if d.month == month]) for month in (1, 2, 3)]
    year = sums(days())

    for kind in ("base", "recurring", "peak", "other"):
        assert sum(day[kind] for day in single) == pytest.approx(year[kind], abs=0.05)
        assert sum(month[kind] for month in months) == pytest.approx(year[kind], abs=0.01)
    assert sum(year.values()) == pytest.approx(sum(hours.values()), abs=0.01)


def test_shifted_counters_keep_their_negative_hours() -> None:
    """Compteurs relevés à quelques minutes d'écart : une heure négative compense sa voisine."""
    hours = rests(lambda _: {})
    moment = next(
        m for m in hours if m.astimezone(PARIS) == datetime.combine(days()[30], time(9), PARIS)
    )
    hours[moment] = -0.2

    parts, _ = split(hours, days(30, 1))

    total = sum(k for m, k in hours.items() if m.astimezone(PARIS).date() == days()[30])
    assert sum(parts.values()) == pytest.approx(total, abs=0.005)


def test_a_home_that_uses_nothing_unknown() -> None:
    parts, _ = split(dict.fromkeys(rests(lambda _: {}), 0.0))

    assert sum(parts.values()) == 0


def test_slots_name_the_usual_hours_only() -> None:
    def devices(n: int) -> dict[int, float]:
        return {4: 1.0, 5: 1.0} | ({19: 0.8} if n % 2 else {}) | ({6: 0.6} if n % 28 == 3 else {})

    _, found = split(rests(devices))

    usual = next(part for part in found.parts if part.kind == "recurring")
    assert [(slot.start, slot.end) for slot in usual.slots] == [(4, 6), (19, 20)]
    assert usual.slots[0].days == DAYS


def test_the_last_two_weeks_may_still_move() -> None:
    habits = Habits(rests(lambda _: {}), PARIS)
    last = days()[-1]

    recent = breakdown(habits, [last], last + timedelta(days=3), "hour")
    settled = breakdown(habits, [last], last + timedelta(days=15), "hour")

    assert recent is not None and recent.refining
    assert settled is not None and not settled.refining
