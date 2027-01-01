"""La nuit qui vient : sa fin, et le premier cycle à lancer, pour « À venir » et pour le capteur."""

import asyncio
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_views_day import V1_CONTEXT, state_of
from tests.v1_oracle import state_named
from wattslot import published_sensors as sensors
from wattslot.main import _day_plan, create_app
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database
from wattslot.views import routes
from wattslot.views.day import DayView, build_day
from wattslot.views.night import first_of_night, night_end
from wattslot.views.now import NextAction
from wattslot.views.sky import SkyDay, SkyHour
from wattslot.views.timeline import Bar, TimelineRow

DAY = date(2026, 10, 18)
BASE = build_day(state_of(state_named("tomorrow_laundry")), "tomorrow", V1_CONTEXT)


def view(
    off: Callable[[int], bool] = lambda h: h < 6 or h >= 22,
    sun: int = 8,
    rows: tuple[TimelineRow, ...] = (),
    **values: Any,
) -> DayView:
    hours = [
        h.model_copy(update={"off_peak": off(h.hour), "production_kwh": float(sun <= h.hour < 18)})
        for h in BASE.hours
    ]
    timeline = BASE.timeline.model_copy(update={"rows": list(rows), "statuses": []})
    found = BASE.model_copy(
        update={"day": DAY, "hours": hours, "timeline": timeline, "solar": True} | values
    )
    return found.model_copy(update={"night_end_hour": night_end(found)})


def line(device: str, *bars: Bar, kind: Any = "cycle") -> TimelineRow:
    return TimelineRow(device=device, kind=kind, planned=list(bars), actual=[])


def bar(start: float, end: float, **values: Any) -> Bar:
    return Bar(start_hour=start, end_hour=end, energy_kwh=1, **values)


@pytest.mark.parametrize(
    ("off", "sun", "expected"),
    [
        (lambda h: h < 6 or h >= 22, 8, 6),
        (lambda h: 2 <= h < 7, 8, 7),
        (lambda h: 12 <= h < 16, 8, 8),  # creuses de l'après-midi seulement : lever du soleil
        (lambda h: False, 8, 8),
        (lambda h: True, 7, 7),  # jour entier en heures creuses
    ],
)
def test_the_night_ends_with_off_peak_hours_or_sunrise(
    off: Callable[[int], bool], sun: int, expected: int
) -> None:
    assert view(off, sun).night_end_hour == expected


def test_the_night_end_follows_the_sky_and_is_never_invented() -> None:
    flat = view(lambda h: False, solar=False)
    assert flat.night_end_hour is None
    assert first_of_night(flat) is None
    # Sans lever connu, seules des heures creuses qui commencent à minuit disent la nuit.
    assert view(lambda h: h < 6, solar=False).night_end_hour == 6
    assert view(lambda h: 2 <= h < 6, solar=False).night_end_hour is None
    assert view(lambda h: 8 <= h < 10, sun=8).night_end_hour == 8  # creuses dès le lever
    sky = SkyDay(hours=[SkyHour(hour=h, night=h < 6) for h in (0, 5, 6)])
    seen = flat.model_copy(update={"weather": flat.weather.model_copy(update={"sky": sky})})
    assert night_end(seen) == 6


def test_the_first_start_of_the_night() -> None:
    found = view(
        rows=(
            line("Batterie", bar(0, 3), kind="battery"),
            line("Piscine", bar(0.5, 3), kind="runtime"),
            line("Sèche-linge", bar(0, 1, carried=True), bar(1, 2, launched=True), bar(3, 4)),
            line("Chauffe-eau", bar(1, 3.75, cycle="Chauffe-eau #2")),
            line("Lave-linge", bar(1, 2)),
        )
    )
    start = first_of_night(found)
    # À la même heure, l'ordre de la frise.
    assert start == ("Chauffe-eau #2", "Chauffe-eau", 60, 225)
    # La fin de la nuit n'en est plus ; l'après-midi, encore moins.
    assert first_of_night(view(rows=(line("Four", bar(6, 7)), line("Four", bar(14, 15))))) is None


def _published(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, today: DayView, tomorrow: DayView | None
) -> dict[str, sensors.SensorState]:
    async def of(state: Any, kind: str, *_: Any, **__: Any) -> DayView | None:
        return today if kind == "today" else tomorrow

    monkeypatch.setattr(routes, "day_view_of", of)
    plan = asyncio.run(_day_plan(SimpleNamespace(database=open_database(tmp_path))))
    evening = datetime(2026, 10, 17, 20, tzinfo=V1_CONTEXT.zone)
    return sensors.plan_states(plan, evening)


def test_the_sensor_tells_the_start_of_the_night_once_the_day_is_over(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    night = view(
        rows=(line("Chauffe-eau", bar(1, 3.75)),),
        computed_at=datetime(2026, 10, 17, 17, tzinfo=UTC),
    )
    today = view(day=DAY - timedelta(days=1), computed_at=None)

    found = _published(monkeypatch, tmp_path, today, night)
    action = found[sensors.NEXT_ACTION]
    assert action.state == "Chauffe-eau"
    assert {k: action.attributes[k] for k in ("start", "end", "plan_date", "computed_at")} == {
        "start": "2026-10-18T01:00:00+02:00",
        "end": "2026-10-18T03:45:00+02:00",
        "plan_date": "2026-10-18",
        "computed_at": "2026-10-17T17:00:00+00:00",
    }
    assert action.attributes["late"] is False and action.attributes["waits_for"] is None
    # Le plan du jour, lui, ne parle que d'aujourd'hui.
    assert found[sensors.PLAN_TODAY].state == "0"
    assert found[sensors.PLAN_TODAY].attributes["plan_date"] == "2026-10-17"

    # Un départ d'aujourd'hui passe avant, même en retard.
    late = NextAction(device="Lave-linge", start_min=900, end_min=990, late=True)
    found = _published(monkeypatch, tmp_path, today.model_copy(update={"next_action": late}), night)
    assert found[sensors.NEXT_ACTION].state == "Lave-linge"
    assert found[sensors.NEXT_ACTION].attributes["plan_date"] == "2026-10-17"

    # Sans plan de demain, ou avec celui d'un autre jour : rien d'annoncé.
    for other in (None, night.model_copy(update={"day": DAY + timedelta(days=1)})):
        found = _published(monkeypatch, tmp_path, today, other)
        assert found[sensors.NEXT_ACTION].state == "unavailable"


@pytest.mark.parametrize(
    ("day", "instant"),
    [
        (date(2027, 3, 28), datetime(2027, 3, 28, 1, 30, tzinfo=UTC)),  # 2 h 30 n'existe pas
        (date(2027, 10, 31), datetime(2027, 10, 31, 0, 30, tzinfo=UTC)),  # 2 h 30, la première
    ],
)
def test_a_start_of_the_nights_when_the_clock_changes_is_a_real_moment(
    day: date, instant: datetime
) -> None:
    start = sensors.NextStart("Four", "Four", 150, 300, day=day)
    eve = day - timedelta(days=1)
    evening = datetime(eve.year, eve.month, eve.day, 20, tzinfo=V1_CONTEXT.zone)
    found = sensors.plan_states(sensors.DayPlan(eve, start, ()), evening)[sensors.NEXT_ACTION]
    assert datetime.fromisoformat(found.attributes["start"]) == instant


def test_the_view_of_tomorrow_tells_when_the_night_ends(tmp_path: Path) -> None:
    tomorrow = datetime.now(UTC).date() + timedelta(days=1)
    with TestClient(create_app(_settings(tmp_path))) as client:
        PlanStore(open_database(tmp_path / "data")).save(
            "tomorrow",
            tomorrow,
            {**state_of(state_named("tomorrow_laundry")), "date_cible": tomorrow},
            1.0,
            False,
        )
        found = client.get("/api/views/tomorrow").json()
    assert found["night_end_hour"] == night_end(DayView.model_validate(found))
    assert isinstance(found["night_end_hour"], int)
