"""Texte de recommandation construit à partir des explications du plan (lot 3.7) ; envoi par un
service ``notify.*`` de HA."""

import asyncio
import copy
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from tests.v1_oracle import STATES, load, state_named
from wattslot.home_assistant import HomeSnapshot
from wattslot.planning.engine import plan_day
from wattslot.planning.inputs import from_v1
from wattslot.planning.plan import Plan, Slot
from wattslot.planning.problem import from_input
from wattslot.planning.recommendation import recommendation, send, title
from wattslot.planning.sources import PlanningSettings

IDS = [p.stem for p in STATES]


def output(path: Path) -> dict[str, Any]:
    """Plan de la v2 (sortie au format de la v1, explications comprises) d'un état capturé."""
    state, _ = load(path)
    found: dict[str, Any] = plan_day(from_input(from_v1(state))).output
    return found


@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_text_from_the_explanations_in_both_languages(path: Path) -> None:
    state = output(path)
    day = Plan.from_v1(state)

    texts = {lang: recommendation(state, lang) for lang in ("fr", "en")}

    assert texts["fr"].startswith("Objectif : le coût le plus bas.")
    assert texts["en"].startswith("Objective: the lowest cost.")
    for slot in day.items:
        if isinstance(slot, Slot):
            assert f"- {slot.device} :" in texts["fr"] and f"- {slot.device}:" in texts["en"]
    assert "Bilan prévu :" in texts["fr"] and "Expected balance:" in texts["en"]
    assert "Jamais sous" in texts["fr"]  # raisons de la batterie


@pytest.mark.parametrize("path", STATES, ids=[p.stem for p in STATES])
def test_a_runtime_off_all_day_is_said_once(path: Path) -> None:
    """« Piscine : aucune heure de marche prévue. » : la raison ne le répète pas derrière."""
    text = recommendation(output(path))

    assert "aucune heure de marche prévue. Aucune heure de marche prévue." not in text
    assert "à l'arrêt" not in text  # lancée à la main, elle tourne quand même


def test_a_battery_that_does_not_move_has_no_maximum() -> None:
    """Jour couvert, batterie au plancher : pas de « maximum prévu 0,61 kWh vers 0 h » entre
    un départ et une fin à 0,61 kWh (constaté le 23/11/2026)."""
    state = copy.deepcopy(output(STATES[0]))
    battery = next(item for item in state["planning"] if "soc_horaire_kwh" in item)
    battery["soc_horaire_kwh"] = {hour: 0.61 for hour in battery["soc_horaire_kwh"]}
    battery["soc_initial_kwh"] = battery["soc_final_kwh"] = 0.61

    text = recommendation(state)

    assert "Batterie : pas de mouvement prévu." in text
    assert "maximum prévu" not in text


def test_the_maximum_is_said_at_the_end_of_its_hour() -> None:
    """Le niveau de 15h est celui de la fin de l'heure : atteint vers 16h, comme le disent « La
    journée » et la carte « SoC max » (17/12/2026 : « vers 15h » contre 16h ailleurs)."""
    state = copy.deepcopy(output(STATES[0]))
    battery = next(item for item in state["planning"] if "soc_horaire_kwh" in item)
    battery["soc_horaire_kwh"] = {hour: 1.0 for hour in battery["soc_horaire_kwh"]}
    battery["soc_horaire_kwh"][15] = 5.12

    assert "maximum prévu 5,12 kWh vers 16h" in recommendation(state)


@pytest.mark.parametrize("lang", ["fr", "en", "de", "es", "it", "nl"])
def test_the_text_does_not_say_today(lang: str) -> None:
    """Le même texte se lit sous Demain et les jours suivants : « Équipements à lancer
    aujourd'hui » y était faux."""
    text = recommendation(output(STATES[0]), lang)
    today = {
        "fr": "aujourd'hui",
        "en": "today",
        "de": "heute",
        "es": "hoy",
        "it": "oggi",
        "nl": "vandaag",
    }

    head = next(line for line in text.splitlines() if line.endswith(":") and "bjecti" not in line)
    assert today[lang] not in head.lower()


def test_the_appliances_come_in_the_order_of_the_day() -> None:
    text = recommendation(output(STATES[11]))

    lines = [line for line in text.splitlines() if line.startswith("- ")]
    starts = [line.split(" : ")[1].split("-")[0] for line in lines]
    assert starts == sorted(starts, key=lambda s: int(s.split("h")[0]))
    assert any("aussi bon" in line or "Autre départ" in line for line in lines)


def test_a_plan_without_explanations_still_gives_its_text() -> None:
    """Plan gardé avant le lot 3.7 (sortie de la v1) : mêmes lignes, sans les raisons."""
    _, plan = load(STATES[11])

    text = recommendation(dict(plan))

    assert not text.startswith("Objectif") and "Équipements à lancer :" in text
    assert "surplus solaire" not in text


def test_missing_parts_reports_and_warnings() -> None:
    state = copy.deepcopy(output(STATES[0]))
    state["planning"] = [i for i in state["planning"] if i["equipement"] != "Batterie"]
    for item in state["planning"]:
        for segment in item.get("segments", []):
            segment["mode"] = "off"
    state["reports"] = [
        {
            "code": "tache_reportee_sans_creneau",
            "params": {"equipement": "Lave-linge", "jour": "2026-10-18"},
        }
    ]
    state["avertissements"] = [{"code": "prevision_horaire_indisponible", "params": {"jours": 7}}]

    text = recommendation(state)

    assert "Batterie : aucune information disponible." in text
    assert "Piscine (filtration) : aucune heure de marche prévue." in text
    assert "Reportés :" in text and "Avertissements :" in text


def test_titles() -> None:
    assert title("en") == "Today's energy plan" and title("fr") == "Planning énergétique du jour"


class Client:
    read_only = False

    def __init__(self) -> None:
        self.sent: list[dict[str, Any]] = []

    async def command(self, command: str, **params: Any) -> None:
        self.sent.append({"command": command, **params})


def test_send_calls_the_chosen_notify_service() -> None:
    client = Client()
    asyncio.run(send(client, "notify.mobile_app_phone", "Texte", "fr"))  # type: ignore[arg-type]
    assert client.sent == [
        {
            "command": "call_service",
            "domain": "notify",
            "service": "mobile_app_phone",
            "service_data": {"title": "Planning énergétique du jour", "message": "Texte"},
        }
    ]


class EntityClient(Client):
    """HA avec une entité ``notify.telegram_jean`` (Telegram Bot), sans service de ce nom."""

    def __init__(self, services: dict[str, Any]) -> None:
        super().__init__()
        self.services = services
        self.snapshot = HomeSnapshot(states={"notify.telegram_jean": {"state": "unknown"}})

    async def command(self, command: str, **params: Any) -> Any:
        await super().command(command, **params)
        return self.services if command == "get_services" else None


def test_send_to_a_notify_entity_uses_send_message() -> None:
    """10/12/2026 : Telegram Bot crée une entité notify par chat ; il fallait un groupe de
    notification en YAML pour la viser. Elle reçoit le message par ``notify.send_message``."""
    client = EntityClient({"notify": {"mobile_app_phone": {}}})
    asyncio.run(send(client, "notify.telegram_jean", "Texte", "fr"))  # type: ignore[arg-type]

    assert client.sent[-1] == {
        "command": "call_service",
        "domain": "notify",
        "service": "send_message",
        "service_data": {"title": "Planning énergétique du jour", "message": "Texte"},
        "target": {"entity_id": "notify.telegram_jean"},
    }
    # Une entité qui a aussi un service du même nom garde l'appel du service, comme avant.
    both = EntityClient({"notify": {"telegram_jean": {}}})
    asyncio.run(send(both, "notify.telegram_jean", "Texte", "fr"))  # type: ignore[arg-type]
    assert both.sent[-1]["service"] == "telegram_jean" and "target" not in both.sent[-1]


def test_send_to_a_script_passes_title_message_and_kind() -> None:
    """Issue #444 : notifications centralisées dans un script de HA. Il est lancé par
    ``script.turn_on`` (sans attendre sa fin), avec le type de notification en plus."""
    client = Client()
    asyncio.run(send(client, "script.notifier", "Texte", "fr"))  # type: ignore[arg-type]
    assert client.sent == [
        {
            "command": "call_service",
            "domain": "script",
            "service": "turn_on",
            "service_data": {
                "variables": {
                    "title": "Planning énergétique du jour",
                    "message": "Texte",
                    "kind": "recommendation",
                }
            },
            "target": {"entity_id": "script.notifier"},
        }
    ]


def test_notifications_are_off_by_default_and_need_a_notify_service() -> None:
    assert PlanningSettings().notify_service is None
    assert PlanningSettings(notify_service="notify.mobile_app_x").notify_service
    with pytest.raises(ValidationError):
        PlanningSettings(notify_service="light.turn_on")


def test_notify_route_without_home_assistant(tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from tests.test_health import _settings
    from wattslot.main import create_app

    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.post("/api/planning/notify").status_code == 503


def test_scheduled_run_sends_the_plan_text(tmp_path: Path) -> None:
    """Réglages d'avant le lot 5.6 (service choisi dans les réglages du calcul)."""
    from datetime import UTC, date, datetime
    from zoneinfo import ZoneInfo

    from wattslot.main import _notify
    from wattslot.planning.runner import RunReport
    from wattslot.planning.sources import save_settings
    from wattslot.planning.store import PlanStore
    from wattslot.storage.database import open_database

    database = open_database(tmp_path)
    now = datetime(2026, 10, 16, 12, 59, tzinfo=UTC)
    zone = ZoneInfo("Europe/Paris")
    report = RunReport(day=date(2026, 10, 16), started_at=now, manual=False, seconds_today=1)
    client = Client()
    on = PlanningSettings(notify_service="notify.mobile_app_phone", notify_language="en")

    save_settings(database, on)
    asyncio.run(_notify(client, database, now, zone, report))  # type: ignore[arg-type]
    assert client.sent == []  # pas encore de plan

    state = output(STATES[0])
    PlanStore(database).save("today", date(2026, 10, 16), state, 1.0, False)
    save_settings(database, PlanningSettings())
    asyncio.run(_notify(client, database, now, zone, report))  # type: ignore[arg-type]
    assert client.sent == []  # désactivé par défaut
    save_settings(database, on)

    class Failing(Client):
        async def command(self, command: str, **params: Any) -> None:
            raise RuntimeError("service inconnu")

    # Envoi en échec d'abord : il n'est pas noté, le plan part donc au calcul suivant (rythme
    # « quand le plan change » par défaut, qui ne renvoie pas un plan déjà envoyé).
    asyncio.run(_notify(Failing(), database, now, zone, report))  # type: ignore[arg-type]
    assert report.errors == ["notification recommendation : RuntimeError: service inconnu"]
    asyncio.run(_notify(client, database, now, zone, report))  # type: ignore[arg-type]
    assert client.sent[0]["service_data"]["title"] == "Today's energy plan"
    assert client.sent[0]["service_data"]["message"].startswith("Objective: the lowest cost.")


def test_the_balance_says_when_it_only_covers_the_rest_of_the_day() -> None:
    """Le plan ne chiffre que les heures qui restaient à son calcul : passé minuit, le texte le
    dit, pour ne pas être lu comme le bilan de la journée entière."""
    # Plan calculé à 7 h : enregistré avec son heure de calcul (``assemble.plan_state``).
    state = {**output(state_named("05_today_h07_morning")), "heure_execution": 7}

    assert "Reste de la journée, à partir de 7h :" in recommendation(state, "fr")
    assert "Rest of the day, from 7:00:" in recommendation(state, "en")
    assert "Bilan prévu" not in recommendation(state, "fr")
    midnight = {**state, "heure_execution": 0}
    assert "Bilan prévu :" in recommendation(midnight, "fr")


def test_the_rest_of_the_day_leaves_out_the_subscription_of_the_whole_day() -> None:
    """« À partir de 22h : 0,75 € » pour 0,12 € d'achat (29/12/2026)."""
    from wattslot.planning.plan import Indicators
    from wattslot.planning.recommendation import _balance

    found = Indicators(
        cost_eur=0.75,
        subscription_eur=0.633,
        import_kwh=0.8,
        export_kwh=0,
        end_soc_percent=38,
        battery_throughput_kwh=0,
    )
    assert "0,12\u00a0€" in str(_balance(found, "fr", 22))
    assert "0,75\u00a0€" in str(_balance(found, "fr"))
