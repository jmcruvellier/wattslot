"""Météo de HA (issue 454, lot 1) : lecture de ``weather.get_forecasts`` et prévision gardée."""

import asyncio
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from tests.fake_home_assistant import default_responses, fake_home_assistant, running_client
from tests.test_health import _settings
from wattslot.main import create_app
from wattslot.planning.store import PlanStore
from wattslot.planning.weather import (
    WEATHER_KEY,
    WeatherForecast,
    days_from_hours,
    hours_of,
    read_weather,
    stored,
)

PARIS = ZoneInfo("Europe/Paris")
NOW = datetime(2026, 12, 14, 18, 0, tzinfo=UTC)
DAY = date(2026, 12, 15)

Points = list[dict[str, Any]]

HOURLY: Points = [
    {"datetime": "2026-12-15T06:00:00+00:00", "condition": "fog", "temperature": -1.5},
    {
        "datetime": "2026-12-15T11:00:00+00:00",
        "condition": "snowy",
        "temperature": 0.5,
        "precipitation": 1.2,
        "precipitation_probability": 80,
    },
    {
        "datetime": "2026-12-15T12:00:00+00:00",
        "condition": "snowy",
        "temperature": 1.0,
        "precipitation": 0.8,
        "precipitation_probability": 60,
    },
    {"datetime": "2026-12-15T15:00:00+00:00", "condition": "cloudy", "temperature": 2.0},
    {"datetime": "pas une date", "condition": "sunny"},
]
DAILY: Points = [
    {
        "datetime": "2026-12-15T00:00:00+01:00",
        "condition": "snowy",
        "temperature": 2.0,
        "templow": -1.5,
        "precipitation": 2.0,
        "precipitation_probability": 80,
    },
]


def _service(kinds: dict[str, Points | None]) -> Any:
    """Réponse de ``call_service`` selon le type demandé ; None : type non pris en charge."""

    def answer(message: dict[str, Any]) -> dict[str, Any]:
        points = kinds.get(message["service_data"]["type"])
        if points is None:
            return {"error": {"code": "service_validation_error", "message": "not supported"}}
        return {"response": {"weather.maison": {"forecast": points}}}

    return answer


def _read(
    kinds: dict[str, Points | None], entity: str | None = "weather.maison"
) -> WeatherForecast | None:
    responses = default_responses() | {"call_service": _service(kinds)}

    async def go() -> WeatherForecast | None:
        async with running_client(fake_home_assistant(responses)) as client:
            return await read_weather(client, entity, PARIS, NOW)

    return asyncio.run(go())


def test_the_forecast_is_read_by_hour_and_by_day() -> None:
    found = _read({"hourly": HOURLY, "daily": DAILY})

    assert found is not None and found.entity == "weather.maison"
    # Heure locale de la maison ; un point illisible est ignoré.
    assert [(h.at.hour, h.condition) for h in found.hours] == [
        (7, "fog"),
        (12, "snowy"),
        (13, "snowy"),
        (16, "cloudy"),
    ]
    assert found.hourly_temperatures(DAY) == {7: -1.5, 12: 0.5, 13: 1.0, 16: 2.0}
    day = found.day(DAY)
    assert day is not None
    assert (day.condition, day.temperature_max, day.temperature_min) == ("snowy", 2.0, -1.5)
    assert day.precipitation == 2.0 and day.precipitation_probability == 80


def test_without_daily_forecast_the_days_come_from_the_hours() -> None:
    """Une intégration sans prévision journalière : extrêmes, cumul de pluie, et le temps le
    plus fréquent de la journée (le brouillard de 7 h n'est pas dans la journée)."""
    found = _read({"hourly": HOURLY, "daily": None})

    assert found is not None
    day = found.day(DAY)
    assert day is not None
    assert (day.condition, day.temperature_max, day.temperature_min) == ("snowy", 2.0, -1.5)
    assert day.precipitation == 2.0 and day.precipitation_probability == 80


def test_without_hourly_forecast_the_days_remain() -> None:
    found = _read({"hourly": None, "daily": DAILY})

    assert found is not None and found.hours == [] and found.day(DAY) is not None


def test_no_entity_or_no_forecast_gives_nothing() -> None:
    assert _read({"hourly": HOURLY, "daily": DAILY}, entity=None) is None
    assert _read({"hourly": None, "daily": None}) is None


def test_a_night_only_day_takes_its_night_condition() -> None:
    hours = hours_of([{"datetime": "2026-12-15T22:00:00+00:00", "condition": "clear-night"}], PARIS)
    assert days_from_hours(hours)[0].condition == "clear-night"


def test_the_route_gives_the_forecast_kept_with_todays_plan(tmp_path: Path) -> None:
    found = _read({"hourly": HOURLY, "daily": DAILY})
    assert found is not None
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/weather").json() is None  # pas encore de plan
        app_state = api.app.state  # type: ignore[attr-defined]
        today = datetime.now(UTC).astimezone(app_state.raw.zone).date()
        store = PlanStore(app_state.database)
        store.save("today", today, {WEATHER_KEY: found.model_dump(mode="json")}, 1.0, False)

        answer = api.get("/api/weather").json()

    assert answer["entity"] == "weather.maison"
    assert [d["condition"] for d in answer["days"]] == ["snowy"]


def test_the_stored_forecast_is_read_back() -> None:
    found = _read({"hourly": HOURLY, "daily": DAILY})
    assert found is not None

    content = {WEATHER_KEY: found.model_dump(mode="json")}

    assert stored(content) == found
    assert stored({}) is None and stored({WEATHER_KEY: {"hours": "illisible"}}) is None
