"""Jour et nuit d'après le soleil : le mot du ciel dégagé, à l'écran comme pour l'assistant."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

from wattslot import day_weather
from wattslot.assistant.tools import _sky
from wattslot.daylight import daylight_of, matched, night_at, night_hour, sun_elevation
from wattslot.planning.weather import WeatherDay, WeatherForecast, WeatherHour, days_from_hours
from wattslot.storage.database import open_database
from wattslot.views.sky import sky_of

PARIS = ZoneInfo("Europe/Paris")
HOUSE = (48.86, 2.35)  # Paris
WINTER, SUMMER = date(2026, 12, 28), date(2026, 6, 21)


def at(day: date, hour: int, minute: int = 0, zone: ZoneInfo = PARIS) -> datetime:
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone)


def crossing(day: date, first: int, zone: ZoneInfo, position: tuple[float, float]) -> datetime:
    """Minute où le jour devient nuit, ou l'inverse, à partir de ``first`` heures."""
    start = at(day, first, zone=zone).astimezone(UTC)
    before = night_at(start, position)
    minutes = (start + timedelta(minutes=k) for k in range(12 * 60))
    return next(m for m in minutes if night_at(m, position) is not before).astimezone(zone)


@pytest.mark.parametrize(
    ("day", "zone", "position", "rise", "fall"),
    [
        # Heures publiées du lever et du coucher, à deux minutes près.
        (WINTER, "Europe/Paris", HOUSE, (8, 44), (17, 0)),
        (SUMMER, "Europe/Paris", HOUSE, (5, 47), (21, 58)),
        (SUMMER, "Australia/Sydney", (-33.87, 151.21), (7, 0), (16, 54)),
        (SUMMER, "America/New_York", (40.71, -74.01), (5, 25), (20, 31)),
    ],
)
def test_the_sun_rises_and_sets_where_the_house_is(
    day: date,
    zone: str,
    position: tuple[float, float],
    rise: tuple[int, int],
    fall: tuple[int, int],
) -> None:
    local = ZoneInfo(zone)
    for found, (hour, minute) in (
        (crossing(day, 2, local, position), rise),
        (crossing(day, 13, local, position), fall),
    ):
        assert abs(found - at(day, hour, minute, local)) <= timedelta(minutes=2), found


def test_an_hour_where_the_sun_shows_is_a_day_hour() -> None:
    nights = {h for h in range(24) if night_hour(at(WINTER, h), HOUSE)}
    # Lever à 8 h 44, coucher à 17 h à quelques secondes près : 17 h, au choix.
    assert nights - {17} == {*range(8), *range(18, 24)}
    assert {h for h in range(24) if night_hour(at(SUMMER, h), HOUSE)} == {0, 1, 2, 3, 4, 22, 23}
    # Au-delà du cercle polaire : ni lever en décembre, ni coucher en juin.
    north = (69.65, 18.96)
    assert all(night_hour(at(WINTER, h), north) for h in range(24))
    assert not any(night_hour(at(SUMMER, h), north) for h in range(24))


def test_the_clock_change_does_not_move_the_sun() -> None:
    """Le lever est une heure plus tard à l'horloge le jour du passage à l'heure d'été."""
    saturday, sunday = date(2026, 3, 28), date(2026, 3, 29)
    assert night_hour(at(saturday, 6), HOUSE) is False  # lever vers 6 h 38
    assert night_hour(at(sunday, 6), HOUSE) is True  # vers 7 h 36
    assert night_hour(at(sunday, 7), HOUSE) is False
    october = date(2026, 10, 25)  # retour à l'heure d'hiver
    assert night_hour(at(october - timedelta(days=1), 18), HOUSE) is False
    assert night_hour(at(october, 18), HOUSE) is True


def test_only_the_word_of_a_clear_sky_follows_the_sun() -> None:
    assert (matched("clear-night", False), matched("sunny", True)) == ("sunny", "clear-night")
    for condition in ("rainy", "cloudy", "partlycloudy", "fog", "brume-de-mer", None):
        assert matched(condition, True) == matched(condition, False) == condition
    # Sans la position de la maison : le mot reçu, rien de supposé.
    assert night_hour(at(WINTER, 9), None) is None and night_at(at(WINTER, 9), None) is None
    assert matched("clear-night", None) == "clear-night"
    assert -90 <= sun_elevation(at(WINTER, 0), HOUSE) < 0


def test_a_reading_kept_with_the_word_of_the_night_shows_the_sun(tmp_path: Path) -> None:
    """28/12/2026 : « nuit claire » à 9 h quand les panneaux produisaient, et l'inverse le soir."""
    database = open_database(tmp_path)
    states: list[day_weather.State] = [
        (at(WINTER, 0), "clear-night", 6.0),
        (at(WINTER, 9, 40), "sunny", 7.0),
        (at(WINTER, 14, 10), "cloudy", 9.0),
        (at(WINTER, 16, 10), "sunny", 8.0),
        (at(WINTER, 19, 30), "partlycloudy", 5.0),
    ]
    now = at(WINTER, 22, 30)
    day_weather.record(database, None, states, "°C", now, PARIS)

    found = day_weather.weather_of(database, None, WINTER, now, PARIS, HOUSE)
    assert found is not None and found.now is not None
    hours = {h.hour: h for h in found.hours}
    assert [hours[h].condition for h in (7, 9, 12, 15, 18)] == [
        "clear-night",
        "sunny",
        "sunny",
        "cloudy",
        "clear-night",
    ]
    assert (hours[9].night, hours[9].temperature, hours[9].source) == (False, 6.0, "observed")
    assert (hours[20].condition, hours[20].night) == ("partlycloudy", True)
    assert (found.now.condition, found.now.night) == ("partlycloudy", True)
    assert found.condition == "sunny"  # la journée se résume sur ses heures de jour
    # Les relevés gardés restent ceux de Home Assistant : sans position, rien n'est changé.
    kept = day_weather.weather_of(database, None, WINTER, now, PARIS)
    assert kept is not None and kept.hours[9].condition == "clear-night"
    assert kept.hours[9].night is None
    # Un jour passé, bien après ; un jour sans aucun relevé n'a toujours pas de temps.
    later = at(WINTER + timedelta(days=5), 12)
    past = day_weather.weather_of(database, None, WINTER, later, PARIS, HOUSE)
    assert past is not None and past.hours[9].condition == "sunny" and past.now is None
    empty = WINTER + timedelta(days=2)
    assert day_weather.weather_of(database, None, empty, later, PARIS, HOUSE) is None


def test_the_forecast_and_the_assistant_follow_the_same_sun(tmp_path: Path) -> None:
    """Une prévision au pas de six heures : chaque heure prend le mot du point le plus proche."""
    hours = [
        WeatherHour(at=at(WINTER, 6), condition="clear-night", temperature=3.0),
        WeatherHour(at=at(WINTER, 12), condition="sunny", temperature=9.0),
        WeatherHour(at=at(WINTER, 18), condition="sunny", temperature=6.0),
        WeatherHour(at=at(WINTER, 23), condition="partlycloudy", temperature=4.0),
    ]
    forecast = WeatherForecast(entity="weather.x", read_at=at(WINTER, 5), hours=hours)

    sky = sky_of(forecast, WINTER, PARIS, at(WINTER, 8), HOUSE)
    day = day_weather.weather_of(
        open_database(tmp_path), forecast, WINTER, at(WINTER, 5), PARIS, HOUSE
    )
    assert sky is not None and sky.now is not None and day is not None
    marks = {h.hour: (h.condition, h.night) for h in sky.hours}
    assert marks[9] == ("sunny", False) and marks[18] == ("clear-night", True)
    assert marks[21] == ("partlycloudy", True)
    assert (sky.now.condition, sky.now.night) == ("clear-night", True)  # 8 h : avant le lever
    assert marks == {h.hour: (h.condition, h.night) for h in day.hours if h.hour in marks}

    told = _sky(sky, "fr", hourly_of=WINTER)["sky"]["hours"]
    assert told["09:00"].startswith("ensoleillé") and told["18:00"].startswith("nuit claire")
    assert told["21:00"].startswith("passages nuageux")


def test_a_whole_day_is_not_a_clear_night() -> None:
    """Le mot de la journée entière, sauf quand il n'en reste que la nuit."""
    days = [WeatherDay(day=WINTER, condition="clear-night", temperature_max=9.0)]
    daily = WeatherForecast(entity="weather.x", read_at=at(WINTER, 5), days=days)
    evening = daily.model_copy(
        update={"hours": [WeatherHour(at=at(WINTER, h), condition="clear-night") for h in (22, 23)]}
    )
    words = [
        sky.condition if (sky := sky_of(f, WINTER, PARIS, position=HOUSE)) is not None else None
        for f in (daily, evening)
    ]
    assert words == ["sunny", "clear-night"]
    # Heures de jour d'après le soleil, pas de 8 h à 20 h : la pluie d'un soir d'hiver, plus
    # longue que les heures claires connues, n'est pas le temps de la journée.
    points = [
        WeatherHour(at=at(WINTER, h), condition="sunny" if h < 12 else "rainy")
        for h in (10, 11, 18, 19, 20, 21)
    ]
    assert days_from_hours(points, HOUSE)[0].condition == "sunny"
    july = [h.model_copy(update={"at": h.at.replace(month=6)}) for h in points]
    assert days_from_hours(july, HOUSE)[0].condition == "rainy"


def test_sunrise_and_sunset_of_a_day() -> None:
    def times(day: date) -> tuple[str, str]:
        found = daylight_of(day, PARIS, HOUSE)
        assert found is not None and found.sunrise is not None and found.sunset is not None
        return f"{found.sunrise:%H:%M}", f"{found.sunset:%H:%M}"

    # Éphéméride de Paris, à deux minutes près.
    for day, expected in ((WINTER, ("08:44", "17:00")), (SUMMER, ("05:47", "21:58"))):
        for read, wanted in zip(times(day), expected, strict=True):
            gap = datetime.strptime(read, "%H:%M") - datetime.strptime(wanted, "%H:%M")
            assert abs(gap) <= timedelta(minutes=2)
    assert daylight_of(WINTER, PARIS, None) is None
    # Au nord du cercle polaire : ni lever ni coucher.
    north = (78.2, 15.6)
    for day, up in ((WINTER, False), (SUMMER, True)):
        found = daylight_of(day, PARIS, north)
        assert found is not None
        assert (found.sunrise, found.sunset, found.up) == (None, None, up)
