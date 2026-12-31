"""« Fait » : la fin d'un cycle confirmée à la main (``planning/ended.py``, 28/12/2026)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from mcp.client import Client

from tests.test_health import _settings
from tests.test_views_day import state_of
from tests.v1_oracle import state_named
from wattslot import home_model, user_requests
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.main import _day_plan, create_app
from wattslot.planning import ended
from wattslot.planning.store import PlanStore
from wattslot.published_sensors import DayCycle
from wattslot.storage.database import open_database
from wattslot.views.display import Context
from wattslot.views.now import idle_reason, next_action, with_waits
from wattslot.views.timeline import Timeline

ZONE = ZoneInfo("Europe/Paris")
POWER = "sensor.washer_power"


class House:
    """Lave-linge en cours d'après le dernier relevé gardé, demandé, puis sèche-linge."""

    def __init__(self, api: TestClient, folder: Path) -> None:
        self.api, self.state = api, cast(Any, api.app).state
        self.database = open_database(folder)
        home_model.save(
            self.state.graph,
            HomeModel(
                devices=[
                    HomeDevice(
                        key="washer",
                        kind=DeviceKind.WASHING_MACHINE,
                        name="Lave-linge",
                        sensors=[HomeSensor(entity_id=POWER, role=Role.POWER_CONSUMED)],
                    )
                ]
            ),
        )
        asked = user_requests.ask(self.database, "washer", None, datetime.now(UTC))
        self.request = asked.id
        self.day = datetime.now(UTC).date()  # l'application de test est à l'heure UTC
        start = datetime.combine(self.day, time(), UTC)
        plan = {**state_of(state_named("tomorrow_laundry")), "date_cible": self.day}
        for item in plan["planning"]:
            if item["equipement"] == "Lave-linge":
                item["demande"] = f"app-{asked.id}"
        self.segment = {
            "debut_iso": start.isoformat(),
            "fin_iso": (start + timedelta(minutes=1)).isoformat(),
            "energie_kwh": 0.9,
            "en_cours": True,
        }
        plan["donnees_reelles_cache"] = {
            "heure_maj_iso": datetime.now(UTC).isoformat(),
            "equipements_reels_horaire": {"Lave-linge": [self.segment]},
        }
        self.plan = plan
        self.keep()
        self.power(0.0)

    def keep(self) -> None:
        PlanStore(self.database).save("today", self.day, self.plan, 1.0, False)

    def power(self, watts: float, age: timedelta = timedelta()) -> None:
        entity = SimpleNamespace(
            entity_id=POWER,
            role=Role.POWER_CONSUMED,
            last_value=watts,
            last_time=datetime.now(UTC) - age,
        )
        self.state.ingestor = SimpleNamespace(status=lambda: SimpleNamespace(entities=[entity]))

    def done(self) -> dict[str, Any]:
        answer = self.api.post(f"/api/requests/{self.request}/done", json={})
        assert answer.status_code == 200
        return cast(dict[str, Any], answer.json())

    def view(self) -> dict[str, Any]:
        return cast(dict[str, Any], self.api.get("/api/views/today").json())

    def washer(self) -> dict[str, Any]:
        statuses: list[dict[str, Any]] = self.view()["timeline"]["statuses"]
        return next(s for s in statuses if s["device"] == "Lave-linge")

    def published(self) -> DayCycle:
        """Ce que Home Assistant reçoit du lave-linge."""
        plan = asyncio.run(_day_plan(self.state))
        assert plan is not None
        return next(c for c in plan.cycles if c.cycle == "Lave-linge")

    def ask(self, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
        async def run() -> dict[str, Any]:
            async with Client(self.state.mcp) as client:
                result = await client.call_tool(tool, arguments)
                assert not result.is_error, result
                return dict(result.structured_content or {})

        return asyncio.run(run())


@pytest.fixture
def house(tmp_path: Path) -> Iterator[House]:
    with TestClient(create_app(_settings(tmp_path))) as api:
        found = House(api, tmp_path / "data")
        yield found
        found.state.ingestor = None  # l'arrêt de l'application attend le vrai


def test_done_ends_the_cycle_at_once_and_keeps_its_measures(house: House) -> None:
    before = house.washer()
    assert before["running"] and before["ended_min"] is None

    assert house.done()["still_w"] is None

    after = house.washer()
    assert not after["running"] and after["ended_min"] is not None and after["still_w"] is None
    assert after["actual_start_min"] == before["actual_start_min"]
    assert after["actual_kwh"] == before["actual_kwh"]
    # Rien n'est réécrit dans les mesures gardées.
    kept = PlanStore(house.database).load("today")
    assert kept is not None
    drawn = kept.content["donnees_reelles_cache"]["equipements_reels_horaire"]
    assert drawn["Lave-linge"] == [house.segment]


def test_done_twice_keeps_the_first_moment(house: House) -> None:
    house.done()
    (first,) = ended.load(house.database, house.day)
    assert house.done()["status"] == "done"
    assert ended.load(house.database, house.day) == [first]


def test_a_cancelled_request_confirms_no_end(house: House) -> None:
    house.api.delete(f"/api/requests/{house.request}")
    assert house.done()["status"] == "cancelled"
    assert ended.load(house.database, house.day) == []
    assert house.washer()["running"]
    assert house.api.post("/api/requests/999/done", json={}).status_code == 404


def test_an_appliance_still_drawing_power_stays_running_with_a_warning(house: House) -> None:
    house.power(412.4)
    answer = house.done()
    assert (answer["status"], answer["still_w"]) == ("done", 412)
    found = house.washer()
    assert found["running"] and found["still_w"] == 412
    said = house.ask("explain_device", {"device": "Lave-linge"})["status"]
    assert "412 W" in said and "toujours en marche" in said
    # Il s'arrête : plus rien ne contredit la confirmation.
    house.power(2.0)
    found = house.washer()
    assert not found["running"] and found["still_w"] is None


def test_a_silent_sensor_does_not_contradict(house: House) -> None:
    house.power(412.0, age=timedelta(hours=3))
    assert house.done()["still_w"] is None
    assert not house.washer()["running"]


def test_a_stopped_cycle_is_neither_running_nor_over(house: House) -> None:
    """Il ne consomme plus, sa fin n'est pas établie : l'écran et l'assistant le disent."""
    assert not house.washer()["waiting"]
    house.segment["fin_a_confirmer"] = True
    house.keep()
    washer = house.washer()
    assert (
        washer["running"]
        and washer["waiting"]
        and washer["actual_end_min"] == washer["actual_start_min"] + 1
    )
    said = house.ask("explain_device", {"device": "Lave-linge"})
    assert "reste à confirmer" in said["status"]
    # « Fait » tranche : terminé, sans attendre.
    house.done()
    washer = house.washer()
    assert not washer["running"] and not washer["waiting"] and washer["ended_min"] is not None


def test_home_assistant_receives_the_measured_end(house: House) -> None:
    """Un cycle fini plus tôt que prévu était publié jusqu'à sa fin prévue (31/12/2026)."""
    washer = house.washer()
    length = washer["planned_end_min"] - washer["planned_start_min"]
    assert length > 1
    # En marche : la fin prévue, depuis le départ réel.
    found = house.published()
    assert (found.status, found.start_min, found.end_min) == ("started", 0, length)
    # Arrêté, fin à confirmer : l'heure de l'arrêt, encore « lancé ».
    house.segment["fin_a_confirmer"] = True
    house.keep()
    found = house.published()
    assert (found.status, found.end_min) == ("started", 1)
    # Fini de lui-même.
    del house.segment["fin_a_confirmer"]
    house.segment["en_cours"] = False
    house.keep()
    found = house.published()
    assert (found.status, found.end_min) == ("done", 1)


def test_home_assistant_receives_the_stop_not_the_click(house: House) -> None:
    house.segment["fin_a_confirmer"] = True
    house.keep()
    house.done()
    clicked = house.washer()["ended_min"]
    found = house.published()
    assert (found.status, found.end_min) == ("done", 1)
    assert clicked is not None


def test_home_assistant_keeps_the_planned_end_without_a_measure(house: House) -> None:
    house.plan["donnees_reelles_cache"]["equipements_reels_horaire"] = {}
    house.keep()
    house.done()
    washer, found = house.washer(), house.published()
    assert found.status == "done"
    assert (found.start_min, found.end_min) == (
        washer["planned_start_min"],
        washer["planned_end_min"],
    )


def test_the_assistant_says_the_confirmed_end(house: House) -> None:
    house.done()
    said = house.ask("explain_device", {"device": "Lave-linge"})["status"]
    assert said.startswith("Fin confirmée")
    plan = house.ask("get_day_plan", {"day": "today"})
    assert [item["status"] for item in plan["confirmed_finished"]] == [said]


def test_a_cycle_never_seen_is_not_proposed_again(house: House) -> None:
    house.plan["donnees_reelles_cache"]["equipements_reels_horaire"] = {}
    house.keep()
    house.done()
    found = house.view()
    assert (found["next_action"] or {}).get("device") != "Lave-linge"
    assert house.washer()["ended_min"] is not None and not house.washer()["running"]


def test_confirmed_ends_are_kept_for_the_day_only(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    at = datetime(2026, 12, 28, 10, 35, tzinfo=UTC)
    one = ended.End(request="app-1", device="Lave-linge", at=at)
    two = ended.End(request="app-2", device="Lave-linge", at=at + timedelta(hours=3))
    for end in (one, two):
        ended.record(database, date(2026, 12, 28), end)
    assert ended.load(database, date(2026, 12, 28)) == [one, two]
    assert ended.moments([one, two]) == {"Lave-linge": two.at}
    ended.record(database, date(2026, 12, 29), one.model_copy(update={"request": "app-3"}))
    assert ended.load(database, date(2026, 12, 28)) == []


def _chain(**washer: Any) -> Timeline:
    def status(device: str, start: int, end: int, **more: Any) -> dict[str, Any]:
        base = {"device": device, "status": "planned", "planned_kwh": 1.0}
        return {**base, "planned_start_min": start, "planned_end_min": end, **more}

    rows: list[dict[str, Any]] = [
        {"device": name, "kind": "cycle", "planned": [], "actual": []}
        for name in ("Lave-linge", "Sèche-linge")
    ]
    return Timeline.model_validate(
        {
            "rows": rows,
            "production_kwh": 0,
            "consumption_kwh": 0,
            "statuses": [
                status("Lave-linge", 600, 697, **washer),
                status("Sèche-linge", 720, 870),
            ],
            "unplanned": [],
            "links": [
                {
                    "source": "Lave-linge",
                    "target": "Sèche-linge",
                    "from_hour": 697 / 60,
                    "to_hour": 12.0,
                    "started": False,
                }
            ],
        }
    )


@pytest.mark.parametrize(
    ("washer", "waits"),
    [
        ({"status": "on_time", "running": True}, True),
        ({"status": "on_time", "ended_min": 692}, False),
        ({"ended_min": 692}, False),  # jamais vu, mais dit fait
        ({"status": "on_time", "running": True, "ended_min": 692, "still_w": 300}, True),
    ],
)
def test_the_dryer_waits_only_for_a_washer_that_is_not_over(
    washer: dict[str, Any], waits: bool
) -> None:
    context = Context(zone=ZONE)
    moment = datetime(2026, 12, 28, 11, 36, tzinfo=ZONE)
    action = next_action(_chain(**washer), {}, moment, context)
    assert action is not None and action.device == "Sèche-linge"
    assert (action.waits_for == "Lave-linge") is waits
    # La même attente sur sa ligne : « Mes demandes » pose la même question.
    marked = with_waits(_chain(**washer), moment, context)
    assert {x.device: x.waits_for for x in marked.statuses if x.waits_for} == (
        {"Sèche-linge": "Lave-linge"} if waits else {}
    )


def test_a_confirmed_end_counts_as_started() -> None:
    assert idle_reason(_chain(ended_min=692), {"Sèche-linge"}, set()) == "all_started"
