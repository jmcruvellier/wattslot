"""Énergie d'un chauffe-eau thermodynamique selon l'heure de départ (issue 455, lot 3)."""

import math
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from tests.planning.test_time_constraints import HEATER, planned, slot, state
from wattslot.languages import LANGUAGES
from wattslot.planning.assignment import DayWeights, decide
from wattslot.planning.cycles import mean_scale
from wattslot.planning.engine import Objective, hourly_terms
from wattslot.planning.explain import render
from wattslot.planning.heater_learning import CycleTemperature
from wattslot.planning.heater_scale import (
    HOURS,
    SCALE_RANGE,
    day_scales,
    reference_temperature,
    temperature_source,
)
from wattslot.planning.inputs import TaskRequest
from wattslot.planning.weather import WeatherForecast, hours_of

PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 12, 15)


def test_the_factor_of_a_slot_is_the_mean_of_its_hours() -> None:
    scales = [1.0] * HOURS
    scales[2], scales[3] = 1.5, 0.5

    assert mean_scale(scales, 120, 240) == 1.0  # 2 h à 1,5 puis 0,5
    assert mean_scale(scales, 150, 210) == (30 * 1.5 + 30 * 0.5) / 60
    assert mean_scale(scales, 60, 150) == (60 * 1.0 + 30 * 1.5) / 90
    assert mean_scale(scales, 23 * 60, 25 * 60) == 1.0  # après minuit : le lendemain (24, 25)
    assert mean_scale([], 0, 60) == 1.0


def test_each_hour_gets_the_factor_of_its_forecast_temperature() -> None:
    """Pente apprise -0,03 par °C, référence 10 °C : 0 °C coûte e^0,3 = 1,35 fois plus,
    20 °C e^-0,3 = 0,74 fois ; une heure sans température garde 1 ; bornes ``SCALE_RANGE``."""

    def temperature(moment: datetime) -> float | None:
        hour = moment.astimezone(PARIS).hour
        if moment.astimezone(PARIS).date() > DAY:
            return None
        return 0.0 if hour < 8 else 20.0 if hour < 18 else -100.0

    found = day_scales(-0.03, 10.0, temperature, DAY, PARIS)

    assert len(found) == HOURS
    assert found[3] == round(math.exp(0.3), 4) and found[12] == round(math.exp(-0.3), 4)
    assert found[20] == SCALE_RANGE[1]  # -100 °C : borné
    assert found[30] == 1.0  # le lendemain, sans température


def test_the_reference_is_the_temperature_of_the_profile_cycles() -> None:
    since = datetime(2026, 11, 15, tzinfo=UTC)
    old = CycleTemperature(since - timedelta(days=10), 180, 2.5, 20.0)
    recent = [
        CycleTemperature(since + timedelta(days=k), 200, 2.7, t) for k, t in ((1, 6.0), (2, 8.0))
    ]

    assert reference_temperature([old, *recent], since) == 7.0
    assert reference_temperature([old], since) == 20.0  # rien de récent : tous les cycles
    assert reference_temperature([], since) is None


def test_the_weather_entity_comes_first_then_open_meteo() -> None:
    weather = WeatherForecast(
        entity="weather.x",
        read_at=datetime(2026, 12, 14, tzinfo=UTC),
        hours=hours_of([{"datetime": "2026-12-15T12:00:00+00:00", "temperature": 14.0}], PARIS),
    )
    outdoor = {
        datetime(2026, 12, 15, 12, tzinfo=UTC): 9.0,
        datetime(2026, 12, 16, 3, tzinfo=UTC): 2.0,
    }
    at = temperature_source(weather, outdoor)

    assert at(datetime(2026, 12, 15, 12, tzinfo=UTC)) == 14.0  # l'entité météo
    assert at(datetime(2026, 12, 16, 3, tzinfo=UTC)) == 2.0  # hors de l'entité : Open-Meteo
    assert temperature_source(None, None)(datetime(2026, 12, 15, tzinfo=UTC)) is None


def test_the_engine_moves_the_heater_to_the_warmer_hours() -> None:
    """Le même chauffe-eau, la même journée : avec des heures froides deux fois plus coûteuses
    en énergie (et une seule fenêtre douce à 13 h), le moteur l'y place ; l'énergie du créneau
    est celle de ce départ."""
    data = state()
    free = slot(planned(data), HEATER)
    scales = [2.0] * HOURS
    for hour in range(13, 17):
        scales[hour] = 0.6
    warm = slot(planned(replace(data, heater_scales={data.day: {HEATER: tuple(scales)}})), HEATER)

    assert warm.start_min is not None and 13 * 60 <= warm.start_min < 17 * 60
    assert warm.energy_kwh is not None and free.energy_kwh is not None
    assert warm.energy_kwh < free.energy_kwh


def test_the_plan_says_why_the_heater_starts_there() -> None:
    """Lot 4 : la raison de la pompe à chaleur, dans les six langues ; aucune sans facteurs."""
    data = state()
    scales = [1.3] * HOURS
    for hour in range(13, 17):
        scales[hour] = 0.9
    mild = slot(planned(replace(data, heater_scales={data.day: {HEATER: tuple(scales)}})), HEATER)
    flat = slot(planned(replace(data, heater_scales={data.day: {HEATER: (1.0,) * HOURS}})), HEATER)
    plain = slot(planned(data), HEATER)

    codes = {r.code for r in (mild.explanation.reasons if mild.explanation else [])}
    assert "heater_air_mild" in codes
    reason = next(r for r in mild.explanation.reasons if r.code == "heater_air_mild")  # type: ignore[union-attr]
    assert reason.params["percent"] == round((1.3 - 0.9) / 1.3 * 100)
    assert "heater_air_even" in {
        r.code for r in (flat.explanation.reasons if flat.explanation else [])
    }
    assert not {r.code for r in (plain.explanation.reasons if plain.explanation else [])} & {
        "heater_air_mild",
        "heater_air_cold",
        "heater_air_even",
    }
    for lang in LANGUAGES:
        assert "{" not in render(mild.explanation, lang)  # type: ignore[arg-type]
    assert "31 % de moins qu'au plus froid" in render(mild.explanation, "fr")  # type: ignore[arg-type]


def test_a_cold_start_says_what_outweighs_the_air() -> None:
    """Départ gardé dans le froid (départ choisi par l'utilisateur, ici) : la raison dit
    l'énergie en plus."""
    data = state()
    scales = [1.0] * HOURS
    for hour in range(13, 17):
        scales[hour] = 0.5
    chosen = replace(
        data,
        heater_scales={data.day: {HEATER: tuple(scales)}},
        chosen_starts={HEATER: 8 * 60},
    )
    found = slot(planned(chosen), HEATER)

    reason = next(r for r in found.explanation.reasons if r.code == "heater_air_cold")  # type: ignore[union-attr]
    assert reason.params["percent"] == 100


def test_the_day_of_a_waiting_heater_follows_the_temperature() -> None:
    """Demain plus doux : à soleil et prix égaux, le jour le moins coûteux en énergie gagne,
    malgré la pénalité de retard."""
    today = date(2026, 12, 12)
    tomorrow = today + timedelta(days=1)
    heater = TaskRequest(name=HEATER, uid="h", on_demand=True, needed_since=today)
    cycles = {HEATER: (3.0, 240.0)}
    flat = dict.fromkeys(range(24), 0.2)
    imported, exported, _ = hourly_terms(
        range(24), flat, dict.fromkeys(range(24), 0.0), {}, Objective.COST
    )
    weights = {d: DayWeights(imported=imported, exported=exported) for d in (today, tomorrow)}
    surplus: dict[date, dict[int, float]] = {today: {}, tomorrow: {}}

    same, _ = decide([heater], surplus, today, 8, cycles, {}, set(), weights=weights)
    colder_today, _ = decide(
        [heater],
        surplus,
        today,
        8,
        cycles,
        {},
        set(),
        weights=weights,
        scales={today: {HEATER: (1.6,) * HOURS}, tomorrow: {HEATER: (0.9,) * HOURS}},
    )

    assert same["h"].day == today
    assert colder_today["h"].day == tomorrow


# Durée de chauffe selon la température (issue 464).


def _durations(night: float, afternoon: float) -> tuple[float, ...]:
    """Facteurs de durée : ``night`` hors de 13 h à 17 h, ``afternoon`` dedans."""
    return tuple(afternoon if 13 <= hour % 24 < 17 else night for hour in range(HOURS))


def test_the_slot_length_follows_the_start() -> None:
    from wattslot.planning.problem import from_input

    data = state()
    scaled = replace(data, heater_duration_scales={data.day: {HEATER: _durations(1.3, 0.8)}})
    task = next(t for t in from_input(scaled).tasks if t.name == HEATER)
    base = task.slot_min
    assert task.slot_at(2 * 60) == round(base * 1.3 / 5) * 5  # la nuit : plus long
    assert task.slot_at(13 * 60) <= round(base * 0.8 / 5) * 5 + 5  # l'après-midi : plus court
    assert task.end_at(2 * 60) == 2 * 60 + task.slot_at(2 * 60)
    assert task.longest_min == task.slot_at(2 * 60)
    plain = next(t for t in from_input(data).tasks if t.name == HEATER)
    assert plain.slot_at(2 * 60) == plain.slot_min  # sans facteurs : durée fixe


def test_the_planned_slot_has_the_length_of_its_start() -> None:
    data = state()
    durations = _durations(1.3, 0.8)
    scaled = replace(
        data,
        heater_duration_scales={data.day: {HEATER: durations}},
        chosen_starts={HEATER: 13 * 60},
    )
    found = slot(planned(scaled), HEATER)
    plain = slot(planned(replace(data, chosen_starts={HEATER: 13 * 60})), HEATER)
    assert found.start_min == plain.start_min == 13 * 60
    assert found.end_min is not None and plain.end_min is not None
    assert found.end_min < plain.end_min  # plus court dans l'air doux
    assert found.cycle_min is not None and plain.cycle_min is not None
    assert found.cycle_min < plain.cycle_min


def test_a_finish_before_counts_the_length_of_each_start() -> None:
    """Terminé avant 12 h : un départ de nuit qui tenait en durée fixe déborde avec la durée
    du froid, il est signalé en retard."""
    from wattslot.planning.problem import from_input

    data = state()
    scaled = replace(data, heater_duration_scales={data.day: {HEATER: _durations(1.5, 1.0)}})
    task = next(t for t in from_input(scaled).tasks if t.name == HEATER)
    finish = 6 * 60 + task.slot_min + 10
    timed = replace(task, finish_min=finish)
    fixed = replace(task, duration_scale=None, finish_min=finish)
    assert not fixed.late(6 * 60)
    assert timed.late(6 * 60)


def test_the_plan_says_the_heating_time() -> None:
    data = state()
    energy = [1.3] * HOURS
    for hour in range(13, 17):
        energy[hour] = 0.9
    scaled = replace(
        data,
        heater_scales={data.day: {HEATER: tuple(energy)}},
        heater_duration_scales={data.day: {HEATER: _durations(1.3, 0.9)}},
    )
    found = slot(planned(scaled), HEATER)
    assert found.explanation is not None
    reason = next(r for r in found.explanation.reasons if r.code.startswith("heater_air"))
    assert reason.code.endswith("_time")
    assert {"duration", "other_duration", "other_at"} <= set(reason.params)
    for lang in LANGUAGES:
        assert "{" not in render(found.explanation, lang)
    assert " de chauffe à ce départ" in render(found.explanation, "fr")


def test_durations_are_written_like_the_screen() -> None:
    from wattslot.planning.explain import duration_text

    assert duration_text(280, "fr") == "4 h 40"
    assert duration_text(180, "fr") == "3 h"
    assert duration_text(285, "en") == "4 h 45 min"
