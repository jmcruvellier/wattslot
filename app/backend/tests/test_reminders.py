"""Rappels « Me le rappeler » (lot 6b.3)."""

import asyncio
import contextlib
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_views_day import actual_of, state_of
from tests.v1_oracle import state_named
from wattslot import notifications, reminders
from wattslot.home_assistant import ConnectionState, HomeAssistantClient
from wattslot.main import create_app
from wattslot.notifications import NotificationSettings
from wattslot.planning import declared
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database, schema_version

PARIS = ZoneInfo("Europe/Paris")
LINGE = state_named("tomorrow_laundry")
DAY = date(2025, 10, 15)  # lave-linge prévu à 11 h, sèche-linge à 12 h 10


def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2025, 10, 15, hour, minute, tzinfo=PARIS).astimezone(UTC)


class RecordingClient:
    read_only = False

    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def command(self, kind: str, **payload: Any) -> Any:
        self.calls.append({"type": kind, **payload})
        return None


def test_migration_adds_the_reminders_table(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    assert schema_version(database) >= 10
    reminders.ask(database, "Lave-linge", DAY, at(9))
    reminders.ask(database, "Lave-linge", DAY, at(9, 5))  # reposé : un seul rappel
    assert reminders.pending(database, DAY) == {"Lave-linge"}
    assert reminders.cancel(database, "Lave-linge", DAY)
    assert not reminders.cancel(database, "Lave-linge", DAY)
    assert reminders.pending(database, DAY) == set()


def test_due_at_the_start_planned_by_the_current_plan() -> None:
    plan = state_of(LINGE)
    waiting = {"Lave-linge", "Sèche-linge"}
    before, _ = reminders.due(plan, waiting, at(10, 59).astimezone(PARIS), PARIS, "fr")
    assert before == []
    found, launched = reminders.due(plan, waiting, at(11).astimezone(PARIS), PARIS, "fr")
    assert [(d.device, d.start_min) for d in found] == [("Lave-linge", 660)]
    assert found[0].message.startswith("Lancez Lave-linge maintenant : son cycle est prévu à 11h")
    assert launched == []


def test_a_launched_appliance_closes_its_reminder_without_sending() -> None:
    plan = {**state_of(LINGE), "donnees_reelles_cache": actual_of(state_of(LINGE), hour=14)}
    found, launched = reminders.due(plan, {"Lave-linge"}, at(14, 20).astimezone(PARIS), PARIS, "fr")
    assert found == [] and launched == ["Lave-linge"]


def _scenario(
    tmp_path: Path, service: str | None, moments: list[datetime]
) -> tuple[Any, list[Any]]:
    database = open_database(tmp_path)
    PlanStore(database).save("today", DAY, state_of(LINGE), 1.0, False)
    notifications.save(database, NotificationSettings(service=service))
    reminders.ask(database, "Lave-linge", DAY, at(9))
    client = RecordingClient()
    sent = [
        asyncio.run(reminders.send_due(cast(HomeAssistantClient, client), database, moment, PARIS))
        for moment in moments
    ]
    return client, [sent, database]


def test_sent_once_at_its_time_even_with_the_notification_disabled(tmp_path: Path) -> None:
    client, (sent, database) = _scenario(
        tmp_path, "notify.mobile_app_phone", [at(10, 30), at(11, 1), at(11, 2)]
    )
    assert sent == [[], ["Lave-linge"], []]
    assert len(client.calls) == 1
    call = client.calls[0]
    assert (call["type"], call["domain"], call["service"]) == (
        "call_service",
        "notify",
        "mobile_app_phone",
    )
    assert "Lancez Lave-linge maintenant" in call["service_data"]["message"]
    # Gardé jusqu'au lancement : il repartira si le plan déplace l'appareil.
    assert reminders.pending(database, DAY) == {"Lave-linge"}
    # La notification « appareil à lancer » ne repartira pas en double.
    assert notifications.already_sent(database, "device_now", "Lave-linge@660", "2025-10-15")


def _moved(plan: dict[str, Any], device: str, minutes: int) -> dict[str, Any]:
    """Plan où ``device`` part ``minutes`` plus tard."""
    planning = []
    for item in plan["planning"]:
        if item.get("equipement") == device:
            item = {
                **item,
                "heure_debut": item["heure_debut"] + minutes // 60,
                "heure_fin": item["heure_fin"] + minutes // 60,
                "debut_min": item["debut_min"] + minutes,
                "fin_min": item["fin_min"] + minutes,
            }
        planning.append(item)
    return {**plan, "planning": planning}


def test_sent_again_when_the_plan_moves_the_start(tmp_path: Path) -> None:
    """13/12/2026 : pas lancé à l'heure, l'appareil est replacé par un calcul ; le rappel repart
    à la nouvelle heure, une fois."""
    client, (_, database) = _scenario(tmp_path, "notify.mobile_app_phone", [at(11, 1)])
    assert len(client.calls) == 1
    PlanStore(database).save("today", DAY, _moved(state_of(LINGE), "Lave-linge", 240), 1.0, False)

    def run(moment: datetime) -> list[str]:
        return asyncio.run(
            reminders.send_due(cast(HomeAssistantClient, client), database, moment, PARIS)
        )

    assert run(at(14, 59)) == []
    assert run(at(15, 0)) == ["Lave-linge"] and run(at(15, 1)) == []
    assert len(client.calls) == 2
    assert "15h" in client.calls[-1]["service_data"]["message"]


def test_a_confirmed_start_holds_the_reminder_until_it_is_withdrawn(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    PlanStore(database).save("today", DAY, state_of(LINGE), 1.0, False)
    notifications.save(database, NotificationSettings(service="notify.mobile_app_phone"))
    reminders.ask(database, "Lave-linge", DAY, at(9))
    declared.declare(database, DAY, "Lave-linge", at(10))  # « C'est lancé »
    client = RecordingClient()
    sent = asyncio.run(
        reminders.send_due(cast(HomeAssistantClient, client), database, at(11, 1), PARIS)
    )
    assert sent == [] and client.calls == []
    assert reminders.pending(database, DAY) == {"Lave-linge"}  # posé, en attente

    declared.withdraw(database, DAY, "Lave-linge")  # confirmé par erreur : il vaut de nouveau
    again = reminders.send_due(cast(HomeAssistantClient, client), database, at(11, 1), PARIS)
    assert asyncio.run(again) == ["Lave-linge"]


def test_a_start_already_announced_is_not_reminded_again(tmp_path: Path) -> None:
    """13/12/2026 : « À lancer maintenant » reçu deux fois, la notification du calcul de 9 h 59
    pour 10 h puis le rappel « Me le rappeler » à 10 h, avec le même texte."""
    database = open_database(tmp_path)
    PlanStore(database).save("today", DAY, state_of(LINGE), 1.0, False)
    notifications.save(database, NotificationSettings(service="notify.mobile_app_phone"))
    reminders.ask(database, "Lave-linge", DAY, at(9))
    # Le calcul de 10 h 59 a déjà annoncé le départ de 11 h.
    notifications.record(database, "device_now", "Lave-linge@660", at(10, 59), "2025-10-15", "…")
    client = RecordingClient()

    sent = asyncio.run(
        reminders.send_due(cast(HomeAssistantClient, client), database, at(11, 1), PARIS)
    )

    assert sent == [] and client.calls == []
    assert reminders.pending(database, DAY) == {"Lave-linge"}  # pour un départ déplacé


def test_kept_until_a_notification_service_is_chosen(tmp_path: Path) -> None:
    client, (sent, database) = _scenario(tmp_path, None, [at(11, 1)])
    assert sent == [[]] and client.calls == []
    assert reminders.pending(database, DAY) == {"Lave-linge"}


def test_routes_ask_and_cancel_a_reminder(tmp_path: Path) -> None:
    today = datetime.now(UTC).date()  # l'application de test est à l'heure UTC
    with TestClient(create_app(_settings(tmp_path))) as client:
        assert client.post("/api/reminders", json={"device": "Lave-linge"}).status_code == 404
        PlanStore(open_database(tmp_path / "data")).save(
            "today", today, {**state_of(LINGE), "date_cible": today}, 1.0, False
        )
        created = client.post("/api/reminders", json={"device": "Lave-linge"})
        assert created.status_code == 201
        assert created.json() == {"device": "Lave-linge", "day": today.isoformat()}
        refused = client.post("/api/reminders", json={"device": "Piscine"})
        assert (refused.status_code, refused.json()["detail"]) == (422, "not_planned")
        view = client.get("/api/views/today").json()
        if view["next_action"] is not None and view["next_action"]["device"] == "Lave-linge":
            assert view["next_action"]["reminder"] is True
            assert view["next_action"]["can_remind"] is False  # aucun service réglé
        assert client.delete("/api/reminders/Lave-linge").status_code == 204
        assert client.delete("/api/reminders/Lave-linge").status_code == 404


def test_the_second_cycle_of_the_day_can_be_reminded(tmp_path: Path) -> None:
    """28/11/2026 : premier lave-linge déclaré lancé, « Me le rappeler » pour le second
    répondait « Le rappel n'a pas pu être enregistré » : la route cherchait « Lave-linge #2 »
    parmi les lignes de la frise, qui portent le nom de l'équipement."""
    today = datetime.now(UTC).date()
    state = state_of(LINGE)
    washer = next(item for item in state["planning"] if item["equipement"] == "Lave-linge")
    second = {**washer, "rang": 2, "heure_debut": 15, "heure_fin": 17}
    second.pop("debut_min", None)
    second.pop("fin_min", None)
    plan = {**state, "planning": [*state["planning"], second], "date_cible": today}
    with TestClient(create_app(_settings(tmp_path))) as client:
        PlanStore(open_database(tmp_path / "data")).save("today", today, plan, 1.0, False)

        created = client.post("/api/reminders", json={"device": "Lave-linge #2"})

        assert created.status_code == 201
        assert created.json() == {"device": "Lave-linge #2", "day": today.isoformat()}
        refused = client.post("/api/reminders", json={"device": "Lave-linge #3"})
        assert (refused.status_code, refused.json()["detail"]) == (422, "not_planned")
        assert client.delete("/api/reminders/Lave-linge%20%232").status_code == 204

    # À son heure, le rappel part au nom du cycle.
    database = open_database(tmp_path / "data")
    reminders.ask(database, "Lave-linge #2", today, datetime.now(UTC))
    late = datetime(today.year, today.month, today.day, 15, 30, tzinfo=PARIS)
    to_send, launched = reminders.due(plan, {"Lave-linge #2"}, late, PARIS, "fr")
    assert [(found.device, found.start_min) for found in to_send] == [("Lave-linge #2", 900)]
    assert launched == []


def test_reminder_window_is_the_plan_day_only(tmp_path: Path) -> None:
    client, (sent, _) = _scenario(tmp_path, "notify.phone", [at(11) + timedelta(days=1)])
    assert sent == [[]] and client.calls == []


def test_the_loop_follows_the_home_time_zone_known_after_its_start(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """La boucle démarre avant la connexion à HA (fuseau encore UTC) : elle relit le fuseau de
    la maison à chaque tour au lieu de garder celui du démarrage."""
    current = {"zone": ZoneInfo("UTC")}
    seen: list[ZoneInfo] = []

    async def record(client: Any, database: Any, now: datetime, zone: ZoneInfo) -> list[str]:
        seen.append(zone)
        if len(seen) == 2:
            raise asyncio.CancelledError  # fin de la boucle
        current["zone"] = PARIS  # connexion à HA : fuseau de la maison
        return []

    monkeypatch.setattr(reminders, "send_due", record)
    monkeypatch.setattr(reminders, "INTERVAL_S", 0)
    client = SimpleNamespace(status=SimpleNamespace(state=ConnectionState.CONNECTED))

    async def run() -> None:
        loop = reminders.ReminderLoop(
            cast(HomeAssistantClient, client), open_database(tmp_path), lambda: current["zone"]
        )
        loop.start()
        with contextlib.suppress(asyncio.CancelledError):
            await cast(asyncio.Task[None], loop._task)

    asyncio.run(run())

    assert seen == [ZoneInfo("UTC"), PARIS]


def test_the_launch_notification_goes_ahead_then_reminds(tmp_path: Path) -> None:
    """« Appareil à lancer » à la minute (18/12/2026) : 10 min avant, rappel toutes les 5 min,
    puis « maintenant » à l'heure ; une seule fois par marque, et plus rien une fois lancé."""
    from wattslot.notifications import DeviceNowRule

    database = open_database(tmp_path)
    PlanStore(database).save("today", DAY, state_of(LINGE), 1.0, False)
    rule = DeviceNowRule(enabled=True, lead_min=10, repeat_min=5)
    notifications.save(
        database, NotificationSettings(service="notify.mobile_app_phone", device_now=rule)
    )
    client = RecordingClient()

    def run(moment: datetime) -> list[str]:
        ha = cast(HomeAssistantClient, client)
        return asyncio.run(reminders.send_ahead(ha, database, moment, PARIS))

    assert run(at(10, 49)) == []
    assert run(at(10, 50))[0].startswith("Lancez Lave-linge à 11h, dans 10 min")
    assert run(at(10, 51)) == []  # déjà envoyée
    assert run(at(10, 55))[0].startswith("Lancez Lave-linge à 11h, dans 5 min")
    assert run(at(11, 0))[0].startswith("Lancez Lave-linge maintenant")
    assert len(client.calls) == 3
    # Désactivée : rien.
    notifications.save(database, NotificationSettings(service="notify.mobile_app_phone"))
    assert run(at(12, 0)) == []


def test_the_repeat_is_shorter_than_the_lead() -> None:
    import pytest
    from pydantic import ValidationError

    from wattslot.notifications import DeviceNowRule

    assert DeviceNowRule().lead_min == 15 and DeviceNowRule().repeat_min is None
    for bad in (
        {"lead_min": 10, "repeat_min": 10},
        {"lead_min": 0, "repeat_min": 5},
        {"lead_min": 7},
    ):
        with pytest.raises(ValidationError):
            DeviceNowRule.model_validate(bad)


def test_announced_devices_are_notified_only_on_request(tmp_path: Path, monkeypatch: Any) -> None:
    """Équipements sans capteur (31/12/2026) : rien sans l'option ; avec elle, aux mêmes minutes
    que les cycles, une fois par marque, aussi sans plan et la veille pour un départ de nuit."""
    from wattslot.notifications import DeviceNowRule
    from wattslot.unmetered import AnnouncedRun

    assert DeviceNowRule().announced is False
    database = open_database(tmp_path)
    told = {
        day: [
            AnnouncedRun(id="clim", device="Climatisation", icon="AirConditioner", **hours)
            for hours in those
        ]
        for day, those in {
            DAY: [{"start_hour": 16, "end_hour": 18}],
            DAY + timedelta(days=1): [{"start_hour": 0, "end_hour": 2}],
        }.items()
    }
    monkeypatch.setattr(
        reminders, "announced_runs", lambda _db, first, _last: {first: told.get(first, [])}
    )
    client = RecordingClient()

    def keep(**options: Any) -> None:
        rule = DeviceNowRule(enabled=True, lead_min=10, repeat_min=5, **options)
        notifications.save(
            database, NotificationSettings(service="notify.mobile_app_phone", device_now=rule)
        )

    def run(moment: datetime) -> list[str]:
        ha = cast(HomeAssistantClient, client)
        return asyncio.run(reminders.send_ahead(ha, database, moment, PARIS))

    keep()
    assert run(at(15, 50)) == []
    keep(announced=True)
    assert run(at(15, 49)) == []
    assert run(at(15, 50)) == [
        "Lancez Climatisation à 16h, dans 10 min : vous avez annoncé sa marche de 16h à 18h."
    ]
    assert run(at(15, 51)) == []
    assert len(run(at(15, 55))) == 1
    assert run(at(16, 0)) == [
        "Lancez Climatisation maintenant : vous avez annoncé sa marche de 16h à 18h."
    ]
    assert run(at(23, 50)) == [
        "Lancez Climatisation à 0h, dans 10 min : vous avez annoncé sa marche de 0h à 2h."
    ]
    # Annonce retirée : plus rien.
    told[DAY + timedelta(days=1)] = []
    assert run(at(23, 55)) == []
