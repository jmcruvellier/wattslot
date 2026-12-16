"""Recalage de la prévision sur la sonde d'un chauffe-eau thermodynamique (issue 464, point 2)."""

import math
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from wattslot.planning.heater_air import FIT_DAYS, MIN_DAYS, corrected, fit, summary

ZONE = ZoneInfo("Europe/Paris")
NOW = datetime(2026, 12, 16, 12, tzinfo=UTC)


def outdoor_of(days: int) -> dict[datetime, float]:
    """Extérieur de ``days`` jours : 0 à 15 °C selon le jour, plus un cycle sur la journée."""
    start = NOW - timedelta(days=days)
    return {
        start + timedelta(hours=h): (h // 24) % 16 + 3 * math.sin(h / 24 * 2 * math.pi)
        for h in range(days * 24)
    }


def sensor_of(
    outdoor: dict[datetime, float], rule: Callable[[datetime, float], float]
) -> dict[datetime, float]:
    return {moment: rule(moment, value) for moment, value in outdoor.items()}


def test_a_sensor_that_follows_outdoors_is_an_offset() -> None:
    """Une sonde dans un abri, 3,3 °C au-dessus de l'extérieur (mesuré le 15/12/2026)."""
    outdoor = outdoor_of(FIT_DAYS)
    air = fit(sensor_of(outdoor, lambda _, x: x + 3.3), outdoor, ZONE, NOW)

    assert air is not None
    assert air.slope == pytest.approx(1.0) and air.gap == pytest.approx(3.3)
    assert air.at(-5.0, 3) == pytest.approx(-1.7)
    found = summary(air)
    assert found.follows and found.gap == 3.3 and found.at_0 == 3.3


def test_a_cellar_damps_the_outdoor_temperature() -> None:
    """Une cave vers 11 °C, qui ne suit qu'un cinquième de l'extérieur : un froid annoncé n'y
    descend pas (un écart constant l'aurait fait geler)."""
    outdoor = outdoor_of(FIT_DAYS)
    air = fit(sensor_of(outdoor, lambda _, x: 11 + 0.2 * x), outdoor, ZONE, NOW)

    assert air is not None
    assert air.slope == pytest.approx(0.2) and air.at(-5.0, 3) == pytest.approx(10.0)
    found = summary(air)
    assert not found.follows and (found.at_0, found.at_15) == (11.0, 14.0)


def test_each_hour_keeps_what_the_line_misses() -> None:
    """Un abri chauffé par le soleil de 13 h à 16 h (heure locale) : 2 °C de plus ces heures-là."""
    outdoor = outdoor_of(FIT_DAYS)

    def sunny(moment: datetime, x: float) -> float:
        return x + (2.0 if 13 <= moment.astimezone(ZONE).hour <= 16 else 0.0)

    air = fit(sensor_of(outdoor, sunny), outdoor, ZONE, NOW)

    assert air is not None
    assert air.at(10.0, 14) - air.at(10.0, 3) == pytest.approx(2.0, abs=0.05)


def test_the_line_stays_within_its_bounds() -> None:
    """Une sonde qui varierait à l'envers de l'extérieur (relevés faux) : jamais inversée."""
    outdoor = outdoor_of(FIT_DAYS)
    air = fit(sensor_of(outdoor, lambda _, x: 20 - x), outdoor, ZONE, NOW)

    assert air is not None and air.slope == 0.0


def test_too_few_days_correct_nothing() -> None:
    outdoor = outdoor_of(MIN_DAYS - 1)
    sensor = sensor_of(outdoor, lambda _, x: x + 3)

    assert fit(sensor, outdoor, ZONE, NOW) is None
    assert fit({}, outdoor_of(FIT_DAYS), ZONE, NOW) is None
    # Les relevés plus anciens que la fenêtre ne comptent pas.
    old = {moment - timedelta(days=FIT_DAYS): v for moment, v in outdoor_of(FIT_DAYS).items()}
    assert fit(old, old, ZONE, NOW) is None


def test_the_forecast_goes_through_the_line() -> None:
    outdoor = outdoor_of(FIT_DAYS)
    air = fit(sensor_of(outdoor, lambda _, x: 11 + 0.2 * x), outdoor, ZONE, NOW)
    forecast = {NOW + timedelta(hours=1): -5.0}

    def source(moment: datetime) -> float | None:
        return forecast.get(moment)

    found = corrected(source, air, ZONE)
    assert found(NOW + timedelta(hours=1)) == pytest.approx(10.0, abs=0.05)
    assert found(NOW + timedelta(hours=2)) is None  # sans prévision : rien
    assert corrected(source, None, ZONE) is source  # sans recalage : la prévision telle quelle
