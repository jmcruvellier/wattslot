"""Intensité carbone gardée heure par heure, et CO₂ des achats dans les bilans."""

import asyncio
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from tests.test_house_history import GRID, SOLAR, house
from wattslot import day_carbon
from wattslot.day_carbon import recorded_carbon
from wattslot.day_weather import State
from wattslot.house_history import Flow, attribute, balance
from wattslot.planning.co2_sources import Co2Context
from wattslot.storage.database import open_database

PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 6, 10)


def at(hour: int, minute: int = 0, day: int = 10) -> datetime:
    return datetime(2026, 6, day, hour, minute, tzinfo=PARIS)


def test_readings_forecasts_and_held_values_stay_apart(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    context = Co2Context(by_day={DAY: {8: 40.0, 9: 50.0, 10: 60.0}}, current=70.0)
    day_carbon.record(database, context, [], at(8, 10), PARIS)
    kept = recorded_carbon(database)[DAY]
    assert (kept[8], kept[10], kept[11]) == (
        (40.0, "forecast"),
        (60.0, "forecast"),
        (70.0, "assumed"),
    )
    # Heures d'avant le premier relevé : inconnues, jamais remplies.
    assert 7 not in kept

    # Deux valeurs pendant l'heure : leur moyenne dans le temps.
    states: list[State] = [(at(8), "20", None), (at(8, 45), "60", None), (at(9), None, None)]
    day_carbon.record(database, Co2Context(), states, at(12, 5), PARIS)
    kept = recorded_carbon(database)[DAY]
    assert kept[8] == (30.0, "observed")
    assert kept[9] == (50.0, "forecast")  # entité muette : la dernière prévision reste
    assert 11 not in kept  # la valeur prolongée ne vaut plus une fois l'heure passée
    # Une prévision ne remplace pas un relevé.
    day_carbon.record(database, Co2Context(by_day={DAY: {8: 99.0}}), [], at(12, 5), PARIS)
    assert recorded_carbon(database)[DAY][8] == (30.0, "observed")


def test_an_entity_silent_most_of_the_hour_gives_no_mean() -> None:
    states: list[State] = [(at(8), "40", None), (at(8, 20), None, None)]
    assert day_carbon.hour_mean(states, at(8), at(9)) is None
    assert day_carbon.hour_mean([], at(8), at(9)) is None
    assert day_carbon.hour_mean([(at(6), "40", None)], at(8), at(9)) == 40.0


def test_following_asks_only_for_what_is_missing_and_never_fails(tmp_path: Path) -> None:
    database = open_database(tmp_path)

    class Client:
        def __init__(self) -> None:
            self.asked: dict[str, Any] | None = None
            self.answer: Any = {"sensor.co2": [{"s": "55", "lu": at(0, day=9).timestamp()}]}

        async def command(self, name: str, **params: Any) -> Any:
            self.asked = params
            if isinstance(self.answer, Exception):
                raise self.answer
            return self.answer

    client: Any = Client()
    follow = day_carbon.follow
    asyncio.run(follow(database, client, "sensor.co2", Co2Context(), at(10, 5), PARIS))
    assert recorded_carbon(database)[DAY][9] == (55.0, "observed")
    assert day_carbon.missing_since(database, at(10, 30), PARIS) is None
    client.asked = None
    asyncio.run(follow(database, client, "sensor.co2", Co2Context(), at(10, 30), PARIS))
    assert client.asked is None
    client.answer = RuntimeError("no recorder")
    asyncio.run(follow(database, client, "sensor.co2", Co2Context(), at(12), PARIS))
    # Sans entité choisie : rien.
    asyncio.run(follow(database, client, None, Co2Context(current=9.0), at(12), PARIS))
    assert 12 not in recorded_carbon(database)[DAY]


def test_the_co2_of_purchases_counts_only_known_hours() -> None:
    flows = [
        Flow(at(2), imported=1.0, exported=0.0),
        Flow(at(3), imported=2.0, exported=0.0),
        Flow(at(12), production=3.0, imported=0.0, exported=1.0),
        Flow(at(20), measured=False, imported=1.0, exported=0.0),
        Flow(at(21), imported=4.0, exported=0.0),
    ]
    attribute(flows, 0.0, solar=True, battery=False)
    home = house(SOLAR, GRID)
    assert balance(flows, home).co2_kg is None  # aucune intensité : inconnu, pas nul

    home.carbon = {
        DAY: {
            2: (50.0, "observed"),
            12: (30.0, "forecast"),
            20: (100.0, "assumed"),
            21: (80.0, "assumed"),  # heure mesurée : une valeur prolongée ne la chiffre pas
        }
    }
    found = balance(flows, home)
    assert found.co2_kg == pytest.approx(0.050 + 0.0 + 0.100)
    assert found.co2_import_kwh == 2.0
    assert (found.co2_hours, found.co2_hours_estimated) == (3, 2)
    assert found.co2_reference_kg == pytest.approx(0.050 + 2 * 0.030 + 0.100)


def test_a_house_without_its_own_energy_has_no_co2_reference() -> None:
    flows = [Flow(at(2), imported=1.0)]
    attribute(flows, 0.0, solar=False, battery=False)
    home = house(GRID)
    home.carbon = {DAY: {2: (50.0, "observed")}}
    found = balance(flows, home)
    assert (found.co2_kg, found.co2_reference_kg) == (0.05, None)


def test_the_plan_and_the_report_use_the_same_intensity(tmp_path: Path) -> None:
    """Objectif CO₂ : le reste du jour est chiffré avec les valeurs qu'emploie le calcul."""
    database = open_database(tmp_path)
    context = Co2Context(by_day={DAY: {9: 50.0}}, current=70.0)
    day_carbon.record(database, context, [], at(9), PARIS)
    kept = recorded_carbon(database)
    tomorrow = DAY + timedelta(days=1)
    for day, hours in ((DAY, range(9, 24)), (tomorrow, range(24))):
        used = context.hourly(day)
        assert {h: kept[day][h][0] for h in hours} == {h: used[h] for h in hours}
