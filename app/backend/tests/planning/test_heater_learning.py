"""Durée de chauffe d'un chauffe-eau thermodynamique selon la température (issue 455, lot 2)."""

import asyncio
import math
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from tests.fake_home_assistant import default_responses, fake_home_assistant, running_client
from tests.test_health import _settings
from wattslot.detection import DeviceKind
from wattslot.home_model import HomeDevice, HomeModel
from wattslot.main import create_app
from wattslot.planning.appliances import Cycle
from wattslot.planning.heater_learning import (
    PRIOR_SLOPE,
    CycleTemperature,
    cycle_temperatures,
    learn,
    open_meteo_history,
    sensor_history,
)

START = datetime(2026, 12, 1, tzinfo=UTC)


def cycle(hour: int, minutes: float, kwh: float = 1.0, running: bool = False) -> Cycle:
    begin = START + timedelta(hours=hour)
    return Cycle(
        start=begin, end=begin + timedelta(minutes=minutes), energy_kwh=kwh, running=running
    )


def test_each_cycle_takes_the_mean_air_temperature_while_it_ran() -> None:
    hourly = {START + timedelta(hours=h): float(t) for h, t in ((2, 4.0), (3, 6.0), (13, 12.0))}

    found = cycle_temperatures(
        [
            cycle(2, 90),  # 60 min à 4 °C, 30 min à 6 °C
            cycle(13, 60),
            cycle(20, 60),  # aucune heure connue : écarté
            cycle(13, 30, running=True),  # encore en marche : écarté
            cycle(13, 3),  # trop court
        ],
        hourly,
    )

    assert [round(c.temperature, 2) for c in found] == [4.67, 12.0]


def _points(pairs: list[tuple[float, float]]) -> list[CycleTemperature]:
    return [
        CycleTemperature(START, minutes, minutes / 60, temperature)
        for temperature, minutes in pairs
    ]


def test_the_measured_cycles_pull_the_default_curve_toward_them() -> None:
    """Comme chez un utilisateur : environ 3 h vers 5 °C la nuit, 1 h 40 vers 12 °C le jour."""
    pairs = [(4.0, 185.0), (5.0, 180.0), (6.0, 170.0), (5.5, 175.0)] * 3
    pairs += [(11.0, 105.0), (12.0, 100.0), (13.0, 95.0)] * 3
    learned = learn(_points(pairs))

    assert learned is not None and learned.cycles == 21 and learned.measured_slope
    measured = math.log(100 / 180) / 7  # pente des seuls cycles mesurés
    assert measured < learned.minutes_slope < PRIOR_SLOPE  # entre les deux, près des mesures
    assert learned.minutes_at(5) > 160 and learned.minutes_at(12) < 115
    # Aperçu : aux températures repères, à 5 °C de part et d'autre de celles vues.
    assert [p.temperature for p in learned.preview()] == [0, 5, 10, 15]
    assert learned.preview()[0].minutes > learned.preview()[-1].minutes


def test_without_spread_of_temperatures_the_default_curve_is_kept() -> None:
    learned = learn(_points([(5.0, 180.0), (6.0, 170.0), (5.0, 175.0)]))

    assert learned is not None and not learned.measured_slope
    assert learned.minutes_slope == PRIOR_SLOPE
    # La durée moyenne mesurée tient à la température moyenne vue.
    assert round(learned.minutes_at(16 / 3)) == round(
        math.exp(sum(map(math.log, [180, 170, 175])) / 3)
    )


def test_a_heat_pump_never_heats_faster_in_the_cold() -> None:
    """Des cycles plus longs par temps doux (eau tirée en été, par exemple) : la pente ne
    s'inverse pas."""
    learned = learn(_points([(5.0, 60.0), (20.0, 200.0)] * 20))

    assert learned is not None and learned.minutes_slope == 0.0


def test_no_cycle_no_learning() -> None:
    assert learn([]) is None


def test_open_meteo_gives_the_outdoor_temperature_by_hour() -> None:
    found = open_meteo_history(
        {
            "hourly": {
                "time": ["2026-12-01T02:00", "2026-12-01T03:00"],
                "temperature_2m": [4.5, None],
            }
        }
    )

    assert found == {START + timedelta(hours=2): 4.5}


def test_the_sensor_history_is_asked_in_celsius() -> None:
    asked: list[dict[str, Any]] = []

    def answer(message: dict[str, Any]) -> dict[str, Any]:
        asked.append(message)
        return {"sensor.dehors": [{"start": "2026-12-01T02:00:00+00:00", "mean": 4.2}]}

    responses = default_responses() | {"recorder/statistics_during_period": answer}

    async def go() -> dict[datetime, float]:
        async with running_client(fake_home_assistant(responses)) as client:
            return await sensor_history(client, "sensor.dehors", START, START + timedelta(days=1))

    found = asyncio.run(go())

    assert found == {START + timedelta(hours=2): 4.2}
    assert asked[0]["units"] == {"temperature": "°C"} and asked[0]["types"] == ["mean"]


def test_the_route_is_for_a_heat_pump_water_heater_only(tmp_path: Path) -> None:
    home = HomeModel(
        devices=[
            HomeDevice(key="heater", kind=DeviceKind.WATER_HEATER, name="Chauffe-eau", sensors=[]),
            HomeDevice(
                key="washer", kind=DeviceKind.WASHING_MACHINE, name="Lave-linge", sensors=[]
            ),
        ]
    )
    with TestClient(create_app(_settings(tmp_path))) as api:
        api.put("/api/home", json=home.model_dump(mode="json"))
        assert api.get("/api/home/water-heater/inconnu/learning").status_code == 404
        assert api.get("/api/home/water-heater/washer/learning").status_code == 404
        # À résistance (par défaut) : pas d'aperçu.
        assert api.get("/api/home/water-heater/heater/learning").json()["reason"] == "resistive"
        heat_pump = {"type": "HeatPumpWaterHeater", "air": "OutdoorAir"}
        api.put(
            "/api/configuration",
            json={
                "devices": [
                    {"key": "heater", "behavior": "CycleBehavior", "water_heater": heat_pump}
                ]
            },
        )
        # Thermodynamique, mais sans HA ni agrégation : pas d'historique.
        found = api.get("/api/home/water-heater/heater/learning").json()
        assert (found["available"], found["reason"]) == (False, "no_history")
