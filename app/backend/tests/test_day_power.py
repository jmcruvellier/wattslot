"""Puissance d'aujourd'hui d'une marche continue, pour sa fiche."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

from tests.planning.test_journal import MODEL, TODAY, local
from tests.planning.test_under_way import WASHER, Day
from wattslot.configuration import Behavior, Configuration, DeviceSettings
from wattslot.day_power import power_points
from wattslot.house_history import House, power_today
from wattslot.runtime_settings import RuntimeSettings, Speed

PARIS = ZoneInfo("Europe/Paris")
MIDNIGHT = datetime(2026, 12, 29, tzinfo=PARIS)


def minute(value: float) -> datetime:
    return MIDNIGHT + timedelta(minutes=value)


def segment(start: float, end: float, mode: str) -> dict[str, Any]:
    return {
        "debut_iso": minute(start).isoformat(),
        "fin_iso": minute(end).isoformat(),
        "mode": mode,
    }


def test_each_step_has_its_mean_and_its_speed() -> None:
    power = [(minute(-60), 0.0), (minute(10), 130.0), (minute(17), 420.0), (minute(20), 0.0)]
    segments = [segment(10, 17, "Silence"), segment(17, 20, "Éco")]

    found = power_points(power, segments, ["Silence", "Éco"], MIDNIGHT, minute(27))

    assert [(p.watts, p.mode, p.speed) for p in found] == [
        (0, None, None),
        (0, None, None),
        (130, "Silence", 0),
        (304, "Éco", 1),  # deux minutes en silence, trois en éco
        (0, None, None),
        (0, None, None),
    ]
    assert found[0].hour == 0.0417 and found[-1].hour == 0.4333  # rien après le dernier relevé


def test_nothing_is_invented_before_the_first_reading() -> None:
    found = power_points([(minute(60), 130.0)], [], ["normal"], MIDNIGHT, minute(70))
    assert [p.watts for p in found] == [130, 130] and found[0].speed is None
    assert power_points([], [], [], MIDNIGHT, minute(70)) == []


def test_the_noise_of_a_sensor_at_rest_is_zero() -> None:
    power = [(minute(0), -3.0), (minute(5), 130.0), (minute(10), -40.0)]
    found = power_points(power, [], [], MIDNIGHT, minute(15))
    assert [p.watts for p in found] == [0, 130, -40]  # au-delà du bruit, la mesure reste visible


def test_hours_are_those_of_the_clock_when_the_time_changes() -> None:
    for day, last in ((date(2026, 3, 29), 4.0), (date(2026, 10, 25), 4.0)):
        midnight = datetime(day.year, day.month, day.day, tzinfo=PARIS)
        until = midnight.replace(hour=4)
        hours = [p.hour for p in power_points([(midnight, 50.0)], [], [], midnight, until)]
        assert hours == sorted(set(hours)) and last - 0.1 < hours[-1] < last


def test_the_file_of_a_continuous_run(tmp_path: Path) -> None:
    day = Day(tmp_path)
    day.run(local(TODAY, 10), 30, 130.0)
    now = local(TODAY, 11).astimezone(UTC)
    ingestor = SimpleNamespace(
        status=lambda: SimpleNamespace(entities=[SimpleNamespace(last_time=now)])
    )
    state = SimpleNamespace(raw=day.raw, ingestor=ingestor)
    device = next(d for d in MODEL.devices if d.key == WASHER.key)
    speeds = [Speed(name="Éco", kw=0.4), Speed(name="Silence", kw=0.13)]

    def points(behavior: Behavior) -> list[Any]:
        runtime = RuntimeSettings(speeds=speeds) if behavior is Behavior.RUNTIME else None
        saved = Configuration(
            devices=[DeviceSettings(key=WASHER.key, behavior=behavior, runtime=runtime)]
        )
        house = cast(House, SimpleNamespace(home=MODEL, saved=saved, zone=PARIS))
        return list(power_today(state, house, device, now))

    running = [p for p in points(Behavior.RUNTIME) if p.mode]
    assert len(running) == 6 and {(p.watts, p.mode, p.speed) for p in running} == {
        (130, "Silence", 0)
    }
    assert points(Behavior.CYCLE) == []  # ses cycles ont leur propre courbe
