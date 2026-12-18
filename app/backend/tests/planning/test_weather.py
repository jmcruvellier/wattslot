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
from wattslot.views.sky import sky_of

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


# Lot 2 : forme variable selon l'intégration (pas de 1, 3 ou 6 heures, unités de la maison).
SPARSE: Points = [
    {"datetime": "2026-12-17T01:00:00+01:00", "condition": "cloudy", "temperature": 8.0},
    {"datetime": "2026-12-17T07:00:00+01:00", "condition": "rainy", "temperature": 9.0},
    {"datetime": "2026-12-17T13:00:00+01:00", "condition": "rainy", "temperature": 12.0},
    {"datetime": "2026-12-18T07:00:00+01:00", "condition": "sunny", "temperature": 4.0},
]


def _sparse() -> WeatherForecast:
    return WeatherForecast(entity="weather.x", read_at=NOW, hours=hours_of(SPARSE, PARIS))


def test_the_temperature_is_interpolated_whatever_the_step() -> None:
    forecast = _sparse()
    at = datetime(2026, 12, 17, 10, tzinfo=PARIS)

    assert forecast.temperature_at(at) == 10.5  # à mi-chemin entre 9 °C (7 h) et 12 °C (13 h)
    assert forecast.temperature_at(datetime(2026, 12, 17, 7, tzinfo=PARIS)) == 9.0
    # 18 heures entre deux points : pas d'interpolation ; hors de la prévision : rien.
    assert forecast.temperature_at(datetime(2026, 12, 17, 20, tzinfo=PARIS)) is None
    assert forecast.temperature_at(datetime(2026, 12, 19, 12, tzinfo=PARIS)) is None
    assert forecast.condition_at(at) == "rainy"
    assert forecast.condition_at(datetime(2026, 12, 17, 18, tzinfo=PARIS)) is None


def test_the_sky_of_a_day_keeps_the_marks_it_can_give() -> None:
    sky = sky_of(_sparse(), date(2026, 12, 17), PARIS)

    assert sky is not None and sky.condition == "rainy"
    assert (sky.temperature_min, sky.temperature_max) == (8.0, 12.0)
    # 6 h, 9 h, 12 h et 15 h ont un point proche ou une température ; 18 h et 21 h, rien.
    assert [(h.hour, h.condition, h.temperature) for h in sky.hours] == [
        (6, "rainy", 8.8),
        (9, "rainy", 10.0),
        (12, "rainy", 11.5),
        (15, "rainy", None),
    ]
    assert sky_of(_sparse(), date(2026, 12, 25), PARIS) is None
    assert sky_of(None, date(2026, 12, 17), PARIS) is None


def test_the_coldest_hour_of_the_following_night() -> None:
    """« Fera-t-il froid cette nuit ? » : l'heure la plus froide de 21 h au lendemain 7 h ; les
    heures repères s'arrêtaient à 21 h (18/12/2026)."""
    night: Points = [
        {"datetime": "2026-12-17T21:00:00+01:00", "condition": "clear-night", "temperature": 7.0},
        {"datetime": "2026-12-18T00:00:00+01:00", "condition": "clear-night", "temperature": 5.0},
        {"datetime": "2026-12-18T03:00:00+01:00", "condition": "clear-night", "temperature": 3.0},
        {"datetime": "2026-12-18T06:00:00+01:00", "condition": "cloudy", "temperature": 4.0},
    ]
    forecast = WeatherForecast(entity="weather.x", read_at=NOW, hours=hours_of(night, PARIS))

    sky = sky_of(forecast, date(2026, 12, 17), PARIS)

    assert sky is not None and sky.night is not None
    assert (sky.night.hour, sky.night.condition, sky.night.temperature) == (27, "clear-night", 3.0)
    # Pas de température la nuit (18 heures sans point) : rien.
    sparse = sky_of(_sparse(), date(2026, 12, 17), PARIS)
    assert sparse is not None and sparse.night is None


def test_the_hours_of_rain_of_a_day() -> None:
    """Pluie à partir de 15 h : annoncée dès 6 h par un modèle, d'après les heures repères
    (18/12/2026). Une heure sans pluie ne coupe pas la plage, deux la coupent."""

    def wet(rainy: set[int]) -> list[tuple[int, int]]:
        points: Points = [
            {
                "datetime": f"2026-12-17T{hour:02d}:00:00+01:00",
                "condition": "rainy" if hour in rainy else "cloudy",
                "temperature": 8.0,
            }
            for hour in range(24)
        ]
        forecast = WeatherForecast(entity="weather.x", read_at=NOW, hours=hours_of(points, PARIS))
        sky = sky_of(forecast, date(2026, 12, 17), PARIS)
        assert sky is not None
        return sky.wet

    assert wet(set(range(15, 24))) == [(15, 24)]
    assert wet({8, 10, 13}) == [(8, 11), (13, 14)]
    assert wet(set()) == []


def test_the_current_hour_is_given_for_today_only() -> None:
    now = datetime(2026, 12, 17, 9, 30, tzinfo=PARIS)

    today = sky_of(_sparse(), date(2026, 12, 17), PARIS, now)
    other = sky_of(_sparse(), date(2026, 12, 18), PARIS, now)

    assert today is not None and today.now is not None
    assert (today.now.hour, today.now.condition, today.now.temperature) == (9, "rainy", 10.2)
    assert other is not None and other.now is None


def test_the_units_of_the_entity_are_kept() -> None:
    """Une maison en °F et en pouces : les unités de l'entité, pas des °C supposés."""
    states = [
        {
            "entity_id": "weather.maison",
            "state": "sunny",
            "attributes": {"temperature_unit": "°F", "precipitation_unit": "in"},
        }
    ]
    responses = default_responses() | {
        "get_states": states,
        "call_service": _service({"hourly": HOURLY, "daily": DAILY}),
    }

    async def go() -> WeatherForecast | None:
        async with running_client(fake_home_assistant(responses)) as client:
            return await read_weather(client, "weather.maison", PARIS, NOW)

    found = asyncio.run(go())

    assert found is not None
    assert (found.temperature_unit, found.precipitation_unit) == ("°F", "in")
    sky = sky_of(found, DAY, PARIS)
    assert sky is not None and sky.temperature_unit == "°F"
    assert _read({"hourly": HOURLY, "daily": DAILY}).temperature_unit == "°C"  # type: ignore[union-attr]
