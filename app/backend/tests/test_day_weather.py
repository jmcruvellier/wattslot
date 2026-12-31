"""Temps de chaque heure gardé : relevés, dernières prévisions, heures inconnues."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from wattslot import day_weather
from wattslot.planning.weather import WeatherForecast, WeatherHour
from wattslot.storage.database import open_database

PARIS = ZoneInfo("Europe/Paris")
DAY = date(2026, 6, 10)


def at(hour: int, day: int = 10, minute: int = 0) -> datetime:
    return datetime(2026, 6, day, hour, minute, tzinfo=PARIS)


def forecast(first: int, temperature: float) -> WeatherForecast:
    """Prévision horaire à partir de ``first`` : HA ne donne jamais les heures passées."""
    return WeatherForecast(
        entity="weather.home",
        read_at=at(first),
        hours=[
            WeatherHour(
                at=at(first) + timedelta(hours=k), condition="sunny", temperature=temperature
            )
            for k in range(24)
        ],
    )


def hours_of(found: day_weather.DayWeather | None) -> dict[int, tuple[float | None, str]]:
    return {h.hour: (h.temperature, h.source) for h in found.hours} if found else {}


def test_hours_already_forecast_stay_once_they_are_past(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    day_weather.record(database, forecast(8, 15.0), [], "°C", at(8), PARIS)
    day_weather.record(database, forecast(12, 20.0), [], "°C", at(12), PARIS)

    found = day_weather.weather_of(database, forecast(12, 20.0), DAY, at(12), PARIS)
    hours = hours_of(found)
    # Rien avant la première prévision reçue : ces heures ne se reconstituent pas.
    assert min(hours) == 9
    assert hours[10] == (15.0, "forecast")
    assert hours[14] == (20.0, "forecast")
    assert found is not None
    assert [h.past for h in found.hours if h.hour in (10, 14)] == [True, False]
    # Le lendemain, la journée entière reste lisible, sans plus rien demander à HA.
    later = day_weather.weather_of(database, None, DAY, at(9, day=12), PARIS)
    assert hours_of(later)[14] == (20.0, "forecast")
    assert later is not None and later.temperature_max == 20.0
    assert day_weather.weather_of(database, None, date(2026, 6, 1), at(9), PARIS) is None


def test_a_reading_replaces_a_forecast_and_never_the_other_way(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    states: list[day_weather.State] = [(at(6, minute=40), "cloudy", 12.0), (at(9), None, None)]
    day_weather.record(database, forecast(7, 15.0), [], "°C", at(6), PARIS)
    day_weather.record(database, None, states, "°C", at(10), PARIS)
    day_weather.record(database, forecast(7, 30.0), [], "°C", at(6), PARIS)

    hours = hours_of(day_weather.weather_of(database, None, DAY, at(11), PARIS))
    # L'état tient jusqu'au suivant ; une entité indisponible ne relève rien.
    assert (hours[7], hours[8]) == ((12.0, "observed"), (12.0, "observed"))
    assert hours[10][1] == "forecast"


def test_the_latest_reading_carries_its_own_time(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    day_weather.record(database, None, [(at(6), "rainy", 9.5)], "°C", at(14, minute=5), PARIS)

    found = day_weather.weather_of(database, None, DAY, at(15), PARIS)
    assert found is not None and found.now is not None
    assert (found.now.condition, found.now.temperature, found.now.at) == (
        "rainy",
        9.5,
        at(14, minute=5),
    )
    # Un relevé d'aujourd'hui n'est pas le temps d'un autre jour.
    assert day_weather.weather_of(database, None, date(2026, 6, 11), at(15), PARIS) is None


class Client:
    def __init__(self, answer: Any) -> None:
        self.answer = answer
        self.asked: dict[str, Any] = {}

    async def command(self, name: str, **params: Any) -> Any:
        self.asked = {"name": name, **params}
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


def test_states_are_read_with_their_temperature() -> None:
    row = {"s": "cloudy", "a": {"temperature": 11}, "lu": at(6).timestamp()}
    gone = {"s": "unavailable", "a": {}, "lu": at(7).timestamp()}
    client: Any = Client({"weather.home": [gone, row]})

    states = asyncio.run(day_weather.read_states(client, "weather.home", at(0), at(8)))

    assert states == [(at(6).astimezone(UTC), "cloudy", 11.0), (at(7).astimezone(UTC), None, None)]
    assert client.asked["entity_ids"] == ["weather.home"]
    refused: Any = Client(RuntimeError("no recorder"))
    assert asyncio.run(day_weather.read_states(refused, "weather.home", at(0), at(8))) == []


def test_a_day_ends_with_the_weather_of_the_next_midnight(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    day_weather.record(database, forecast(12, 20.0), [], "°C", at(12), PARIS)

    found = day_weather.weather_of(database, None, DAY, at(13), PARIS)
    assert found is not None and found.midnight is not None
    assert (found.midnight.hour, found.midnight.temperature) == (0, 20.0)
    assert len(found.hours) == 11
    following = day_weather.weather_of(database, None, DAY + timedelta(days=1), at(13), PARIS)
    assert following is not None and following.midnight is None


def test_the_weather_pushed_since_the_last_computation_wins(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    day_weather.record(database, None, [(at(9), "sunny", 15.0)], "°C", at(10), PARIS)
    live = day_weather.CurrentWeather(condition="rainy", temperature=12.0, at=at(10, minute=40))

    def now(day: date, pushed: day_weather.CurrentWeather | None) -> Any:
        found = day_weather.weather_of(database, None, day, at(11), PARIS, None, pushed)
        return found and found.now

    assert (now(DAY, None).condition, now(DAY, None).at) == ("sunny", at(10))
    assert (now(DAY, live).condition, now(DAY, live).at) == ("rainy", at(10, minute=40))
    # Seulement pour aujourd'hui.
    assert now(date(2026, 6, 9), live) is None


def test_the_rain_of_the_moment_is_the_forecast_one_per_hour() -> None:
    def rate(unit: str, step: int, moment: datetime, amount: float | None = 6.0) -> float | None:
        hours = [
            WeatherHour(at=at(9) + timedelta(hours=k * step), precipitation=amount)
            for k in range(3)
        ]
        found = WeatherForecast(
            entity="weather.home", read_at=at(8), precipitation_unit=unit, hours=hours
        )
        return found.rate_at(moment)

    assert rate("mm", 1, at(10, minute=30)) == 6.0
    assert rate("mm", 3, at(10, minute=30)) == 2.0  # cumul de trois heures
    assert rate("in", 1, at(10), 0.1) == 2.54
    # La prévision commence à l'heure suivante : la première vaut pour maintenant, pas avant.
    assert rate("mm", 1, at(8, minute=20)) == 6.0
    assert rate("mm", 1, at(7)) is None
    assert rate("mm", 1, at(20)) is None
    assert rate("mm", 1, at(10), None) is None
