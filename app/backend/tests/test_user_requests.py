"""Demandes déclarées dans l'application (lot 4.5)."""

import asyncio
import json
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from tests.planning.test_assemble import MODEL, NOW, TODAY, Reader, client, local
from tests.test_health import _settings
from wattslot import user_requests
from wattslot.aggregation import HOUR, QUARTER
from wattslot.home_model import HomeModel
from wattslot.main import create_app
from wattslot.planning import cancelled, declared
from wattslot.planning.assemble import build_input
from wattslot.planning.engine import Objective, plan_day
from wattslot.planning.inputs import PlanningInput, TaskRequest
from wattslot.planning.journal import Appliance, CycleJournal, appliances
from wattslot.planning.problem import from_input
from wattslot.planning.sources import PlanningSettings
from wattslot.storage.database import open_database
from wattslot.storage.raw import RawStores
from wattslot.user_requests import Status

CREATED = datetime(2026, 10, 15, 18, 0, tzinfo=UTC)
# Le lave-linge du modèle porte le nom que la liste de HA donne à la tâche.
HOME = HomeModel(
    devices=[
        d.model_copy(update={"name": "Lave-linge"}) if d.key == "washer" else d
        for d in MODEL.devices
    ]
)
WASHER = next(a for a in appliances(HOME) if a.key == "washer")


def test_one_open_request_per_device(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    first = user_requests.ask(database, "washer", None, CREATED)
    again = user_requests.ask(database, "washer", date(2026, 10, 18), CREATED + timedelta(hours=1))

    assert again.id == first.id and again.latest == date(2026, 10, 18)
    assert [r.id for r in user_requests.open_requests(database)] == [first.id]

    cancelled = user_requests.close(
        database, first.id, Status.CANCELLED, CREATED + timedelta(hours=2)
    )
    assert cancelled is not None and cancelled.status is Status.CANCELLED
    assert user_requests.open_requests(database) == []
    assert [r.id for r in user_requests.recent(database, CREATED + timedelta(days=1))] == [first.id]
    assert user_requests.recent(database, CREATED + timedelta(days=9)) == []


def test_requests_become_on_demand_tasks(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    dryer = Appliance("dryer", "Sèche-linge", WASHER.kind, (), ())
    user_requests.ask(database, "washer", date(2026, 10, 18), CREATED, flexible=True)
    user_requests.ask(database, "dryer", None, CREATED)
    user_requests.ask(database, "unknown", None, CREATED)

    due, waiting = user_requests.tasks(database, [WASHER, dryer], [], TODAY)
    # « Au plus tard » : en attente jusqu'à sa date (issue 427).
    assert due == []
    assert waiting[0] == TaskRequest(
        name="Lave-linge",
        uid="app-1",
        on_demand=True,
        needed_since=CREATED.date(),
        asked_at=CREATED,
        latest=date(2026, 10, 18),
    )
    assert [t.name for t in waiting] == ["Lave-linge", "Sèche-linge"]

    # Déjà demandé par la liste de HA : la demande de l'application est ignorée.
    due, waiting = user_requests.tasks(
        database, [WASHER, dryer], [TaskRequest(name="Lave linge")], TODAY
    )
    assert due == [] and [t.name for t in waiting] == ["Sèche-linge"]


def test_a_request_on_a_day_runs_that_day(tmp_path: Path) -> None:
    """09/12/2026 : lessive demandée pour vendredi, placée jeudi, quand toute date valait « au
    plus tard ». « Ce jour-là » (par défaut, et pour les demandes d'avant le choix) : une tâche
    datée, placée ce jour-là seulement ; redemander peut changer le sens de la date."""
    database = open_database(tmp_path)
    asked = user_requests.ask(database, "washer", date(2026, 10, 18), CREATED)

    due, waiting = user_requests.tasks(database, [WASHER], [], TODAY)

    assert not asked.flexible
    assert [(t.name, t.due, t.latest) for t in due] == [("Lave-linge", date(2026, 10, 18), None)]
    assert waiting == []
    again = user_requests.ask(database, "washer", date(2026, 10, 18), CREATED, flexible=True)
    assert again.id == asked.id and again.flexible


def test_a_request_whose_date_has_passed_is_planned_today(tmp_path: Path) -> None:
    """19/11/2026 : sèche-linge demandé « au plus tard » un jour où il n'a pas tourné. La
    demande restait ouverte, absente de tous les plans, et le formulaire la disait en attente."""
    database = open_database(tmp_path)
    user_requests.ask(database, "washer", TODAY - timedelta(days=3), CREATED)
    user_requests.ask(database, "dryer", TODAY - timedelta(days=3), CREATED, flexible=True)
    dryer = Appliance("dryer", "Sèche-linge", WASHER.kind, (), ())

    due, waiting = user_requests.tasks(database, [WASHER, dryer], [], TODAY)

    assert [(t.name, t.due) for t in due] == [("Lave-linge", TODAY)]
    assert [(t.name, t.latest) for t in waiting] == [("Sèche-linge", TODAY)]
    # L'échéance demandée n'est pas réécrite : la demande garde sa date.
    assert user_requests.open_requests(database)[0].latest == TODAY - timedelta(days=3)


def test_a_device_whose_cycle_is_unknown_cannot_be_placed() -> None:
    """20/11/2026 : chauffe-eau demandé alors que son cycle n'est pas connu. La demande était
    acceptée, puis absente du plan."""
    heater = Appliance("heater", "Chauffe-eau", WASHER.kind, (), ())
    known = {"washer"}

    def profile_ok(appliance: Appliance) -> bool:
        return appliance.key in known

    found = user_requests.placeable([WASHER, heater], set(), profile_ok)
    assert found == {"washer": True, "heater": False}
    # Réglé en besoin d'énergie : placé sans cycle mesuré.
    assert user_requests.placeable([heater], {"heater"}, profile_ok) == {"heater": True}
    # Sans journal des cycles : on ne peut pas juger, la demande reste possible.
    assert user_requests.placeable([heater], set(), None) == {"heater": True}


def test_a_launched_request_closes_the_next_day(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    request = user_requests.ask(database, "washer", None, CREATED)

    assert user_requests.mark_launched(database, {f"app-{request.id}"}, TODAY) == [request.id]
    assert user_requests.settle(database, TODAY, NOW) == []  # le plan du jour garde le cycle
    assert len(user_requests.tasks(database, [WASHER], [], TODAY)[1]) == 1

    assert user_requests.settle(database, TODAY + timedelta(days=1), NOW) == [request.id]
    found = user_requests.get(database, request.id)
    assert found is not None and found.status is Status.DONE


def test_a_new_request_after_a_launch_opens_another_one(tmp_path: Path) -> None:
    """Chauffe-eau lancé cette nuit, puis demandé pour demain : la demande lancée est faite et
    une nouvelle est ouverte ; clore la première ne touche plus à celle de demain."""
    database = open_database(tmp_path)
    tonight = user_requests.ask(database, "washer", None, CREATED)
    user_requests.mark_launched(database, {f"app-{tonight.id}"}, TODAY)

    tomorrow = user_requests.ask(database, "washer", TODAY + timedelta(days=1), NOW)
    assert tomorrow.id != tonight.id and tomorrow.latest == TODAY + timedelta(days=1)
    first = user_requests.get(database, tonight.id)
    assert first is not None and first.status is Status.DONE
    assert user_requests.close(database, tonight.id, Status.DONE, NOW) == first
    assert [r.id for r in user_requests.open_requests(database)] == [tomorrow.id]

    # Le lancement de cette nuit ne compte pas pour la nouvelle demande : un cycle réel n'est
    # attribué qu'à une tâche, et celle de la demande close n'est plus dans le calcul.
    assert user_requests.mark_launched(database, {f"app-{tonight.id}"}, TODAY) == []
    assert user_requests.settle(database, TODAY + timedelta(days=1), NOW) == []
    assert [r.id for r in user_requests.open_requests(database)] == [tomorrow.id]
    later = TODAY + timedelta(days=1)
    assert user_requests.mark_launched(database, {f"app-{tomorrow.id}"}, later) == [tomorrow.id]


def test_another_request_for_the_same_device_is_one_more_cycle(tmp_path: Path) -> None:
    """Deux lessives le même jour : la seconde demande s'ajoute à la première, chacune devient
    une tâche du calcul, et le lancement de l'une ne marque pas l'autre."""
    database = open_database(tmp_path)
    assert not user_requests.waiting(database, "washer")
    first = user_requests.ask(database, "washer", None, CREATED)
    assert user_requests.waiting(database, "washer")
    assert not user_requests.waiting(database, "dryer")
    second = user_requests.ask(database, "washer", None, NOW, another=True)
    assert second.id != first.id
    assert [r.id for r in user_requests.open_requests(database)] == [first.id, second.id]

    waiting = user_requests.tasks(database, [WASHER], [], TODAY)[1]
    assert [t.uid for t in waiting] == [f"app-{first.id}", f"app-{second.id}"]
    assert [t.asked_at for t in waiting] == [first.created_at, second.created_at]

    # Sans « un cycle de plus », redemander change la date de la plus récente pas encore lancée.
    assert user_requests.ask(database, "washer", TODAY, NOW).id == second.id
    assert user_requests.mark_launched(database, {f"app-{first.id}"}, TODAY) == [first.id]
    assert user_requests.mark_launched(database, {f"app-{first.id}"}, TODAY) == []
    found = user_requests.get(database, second.id)
    assert found is not None and found.launched_on is None
    # Une demande lancée n'est plus en attente : seule la seconde l'est encore.
    user_requests.mark_launched(database, {f"app-{second.id}"}, TODAY)
    assert not user_requests.waiting(database, "washer")


def _input(tmp_path: Path, items: list[dict[str, Any]], with_requests: bool) -> PlanningInput:
    reader = Reader()
    for k in range(1, 15):
        day = TODAY - timedelta(days=k)
        for hour in range(24):
            start = local(day, hour)
            for entity in ("sensor.imp", "sensor.exp", "sensor.chg", "sensor.dis"):
                reader.add(entity, HOUR, start, energy_kwh=0.4 if entity == "sensor.imp" else 0)
        for q in range(-1, 7):
            start = local(day, 10) + timedelta(minutes=15 * q)
            on = 0 <= q < 6
            reader.add("sensor.washer_power", QUARTER, start, mean=800.0 if on else 1.0)
            reader.add("sensor.washer_energy", QUARTER, start, energy_kwh=0.05 if on else 0.0)
    raw = RawStores(tmp_path, "Europe/Paris")
    database = open_database(tmp_path)
    if with_requests:
        user_requests.ask(database, "washer", None, CREATED)
    ha = client(
        {
            "energy/solar_forecast": {"x": {"wh_hours": {local(TODAY, 12).isoformat(): 2000}}},
            "call_service": {"response": {"todo.maison": {"items": items}}},
            "get_states": [{"entity_id": "sensor.soc", "state": "60"}],
        }
    )
    journal = CycleJournal(database, raw, reader)
    settings = PlanningSettings(todo_entity="todo.maison")
    return asyncio.run(
        build_input(TODAY, NOW, ha, HOME, reader, raw, journal, settings, database=database)
    )


def test_requests_give_the_same_plan_as_the_home_assistant_list(tmp_path: Path) -> None:
    """Fin du lot 4.5 : la demande saisie dans l'application à la place de la tâche « à la
    demande » de la liste de HA donne la même entrée et le même plan. Sans date : une demande
    datée de l'application peut tourner avant sa date (issue 427), une tâche datée de HA non."""
    task = {
        "uid": "ll",
        "summary": "Lave-linge",
        "description": json.dumps({"type": "a_la_demande", "besoin_detecte": "2026-10-15"}),
    }
    (tmp_path / "ha").mkdir()
    (tmp_path / "app").mkdir()
    from_ha = _input(tmp_path / "ha", [task], with_requests=False)
    from_app = _input(tmp_path / "app", [], with_requests=True)

    def without_uid(data: PlanningInput) -> PlanningInput:
        # Sans ce qui désigne la demande : son uid et le moment où elle a été faite.
        return replace(
            data,
            due_tasks=tuple(replace(t, uid=None, asked_at=None) for t in data.due_tasks),
            waiting_tasks=tuple(replace(t, uid=None, asked_at=None) for t in data.waiting_tasks),
        )

    assert [t.name for t in from_app.waiting_tasks] == ["Lave-linge"]
    assert without_uid(from_app) == without_uid(from_ha)
    plan_ha = plan_day(from_input(without_uid(from_ha)), Objective.COST)
    plan_app = plan_day(from_input(without_uid(from_app)), Objective.COST)
    assert plan_app.output == plan_ha.output


def test_an_open_request_says_its_cycle_of_the_day(tmp_path: Path) -> None:
    """« Mes demandes » propose « C'est lancé » : une demande placée dans le plan du jour dit
    l'identité de son cycle, celle que prend la déclaration."""
    database = open_database(tmp_path)
    first = user_requests.ask(database, "dryer", None, CREATED)
    second = user_requests.ask(database, "dryer", None, CREATED, another=True)
    other = user_requests.ask(database, "washer", None, CREATED)
    done = user_requests.close(database, first.id, Status.DONE, CREATED)
    assert done is not None
    planning: list[dict[str, object]] = [
        {"equipement": "Batterie"},
        {"equipement": "Sèche-linge", "heure_debut": 12, "demande": f"app-{first.id}"},
        {
            "equipement": "Sèche-linge",
            "rang": 2,
            "heure_debut": 15,
            "debut_min": 904,
            "demande": f"app-{second.id}",
        },
    ]

    found = {r.id: r for r in user_requests.with_cycles([done, second, other], planning, set())}

    assert (found[second.id].cycle, found[second.id].declared) == ("Sèche-linge #2", False)
    # 29/11/2026 : une demande close garde son cycle (« Mes demandes » la nomme par lui), mais
    # n'est jamais dite déclarée.
    assert (found[first.id].cycle, found[first.id].declared) == ("Sèche-linge", False)
    assert found[other.id].cycle is None  # pas dans le plan du jour
    # Départ du cycle (à la minute s'il est connu, sinon l'heure du bloc) : l'ordre de « Mes
    # demandes » sous un jour.
    starts = [found[request.id].start_min for request in (first, second, other)]
    assert starts == [720, 904, None]
    said = user_requests.with_cycles([done, second], planning, {"Sèche-linge", "Sèche-linge #2"})
    assert [request.declared for request in said] == [False, True]


def test_a_request_placed_tomorrow_says_its_start_in_tomorrows_plan(tmp_path: Path) -> None:
    """08/12/2026 : une demande reportée à demain disparaissait de « Mes demandes » sous
    Aujourd'hui ; elle y revient avec son départ prévu dans le plan de demain, sans cycle ni
    déclaration (rien ne s'y lance encore)."""
    database = open_database(tmp_path)
    tomorrow = date(2026, 12, 9)
    asked = user_requests.ask(database, "dishwasher", tomorrow, CREATED)
    other_day = user_requests.ask(database, "washer", None, CREATED)
    unplanned = user_requests.ask(database, "dryer", None, CREATED)
    requests = [
        asked.model_copy(update={"planned_day": tomorrow}),
        other_day.model_copy(update={"planned_day": tomorrow + timedelta(days=2)}),
        unplanned,
    ]
    planning: list[dict[str, object]] = [
        {"equipement": "Lave-vaisselle", "heure_debut": 12, "demande": f"app-{asked.id}"},
        {"equipement": "Lave-linge", "debut_min": 610, "demande": f"app-{other_day.id}"},
        {"equipement": "Batterie"},
    ]

    found = user_requests.with_starts_of(requests, tomorrow, planning)

    assert [r.start_min for r in found] == [720, None, None]
    assert all(r.cycle is None and not r.declared for r in found)


def test_an_open_request_says_the_day_it_runs(tmp_path: Path) -> None:
    """« Mes demandes » liste sous chaque jour les demandes de ce jour : lancée, le jour du
    lancement ; datée, son échéance (aujourd'hui si elle est passée) ; sans date, le jour que
    le calcul lui a affecté, aucun tant qu'il ne l'a pas placée."""
    database = open_database(tmp_path)
    today = date(2026, 11, 22)
    tomorrow = today + timedelta(days=1)
    dated = user_requests.ask(database, "heater", tomorrow, CREATED)
    late = user_requests.ask(database, "dishwasher", today - timedelta(days=2), CREATED)
    placed = user_requests.ask(database, "washer", None, CREATED)
    waiting = user_requests.ask(database, "dryer", None, CREATED)
    done = user_requests.close(
        database, user_requests.ask(database, "pool", None, CREATED).id, Status.DONE, CREATED
    )
    assert done is not None
    launched = waiting.model_copy(update={"id": 99, "launched_on": today - timedelta(days=1)})
    assigned = {f"app-{placed.id}": today + timedelta(days=3), f"app-{waiting.id}": None}

    found = user_requests.with_days([dated, late, placed, waiting, done, launched], assigned, today)

    assert {r.id: r.planned_day for r in found} == {
        dated.id: tomorrow,
        late.id: today,
        placed.id: today + timedelta(days=3),
        waiting.id: None,
        done.id: None,  # demande close
        99: today - timedelta(days=1),
    }


def test_closing_a_request_forgets_its_declared_launch(tmp_path: Path) -> None:
    """21/11/2026 : « C'est lancé » d'une demande annulée valait pour la demande suivante du
    même appareil. La déclaration part avec la demande, annulée ou faite."""
    with TestClient(create_app(_settings(tmp_path))) as api:
        database = api.app.state.database  # type: ignore[attr-defined]
        today = TODAY
        for close in ("delete", "done"):
            asked = user_requests.ask(database, "dryer", None, CREATED, another=True)
            declared.declare(database, today, "Sèche-linge", CREATED, request=f"app-{asked.id}")
            other = user_requests.ask(database, "washer", None, CREATED, another=True)
            declared.declare(database, today, "Lave-linge", CREATED, request=f"app-{other.id}")
            if close == "delete":
                assert api.delete(f"/api/requests/{asked.id}").status_code == 200
            else:
                assert api.post(f"/api/requests/{asked.id}/done").status_code == 200
            assert declared.load(database, today) == {"Lave-linge"}  # celle de l'autre reste
            # 28/11/2026 : faite, l'instant déclaré reste (il sépare deux cycles enchaînés dans
            # les mesures) ; annulée, il est effacé.
            kept = "Sèche-linge" in declared.moments(database, today)
            assert kept is (close == "done")
            declared.forget_request(database, f"app-{asked.id}")
            declared.forget_request(database, f"app-{other.id}")


def test_closing_a_request_forgets_its_cancelled_planning(tmp_path: Path) -> None:
    """21/11/2026 : « Annuler » de la frise valait encore pour la demande suivante du même
    appareil, qui n'était pas placée. L'annulation part avec la demande, annulée ou faite."""
    with TestClient(create_app(_settings(tmp_path))) as api:
        database = api.app.state.database  # type: ignore[attr-defined]
        for close in ("delete", "done"):
            asked = user_requests.ask(database, "dryer", None, CREATED, another=True)
            cancelled.cancel(database, TODAY, "Sèche-linge", CREATED, request=f"app-{asked.id}")
            other = user_requests.ask(database, "washer", None, CREATED, another=True)
            cancelled.cancel(database, TODAY, "Lave-linge", CREATED, request=f"app-{other.id}")
            if close == "delete":
                assert api.delete(f"/api/requests/{asked.id}").status_code == 200
            else:
                assert api.post(f"/api/requests/{asked.id}/done").status_code == 200
            assert cancelled.load(database, TODAY) == {"Lave-linge"}  # celle de l'autre reste
            cancelled.forget_request(database, f"app-{other.id}")


def test_routes(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/requests/devices").json() == []
        assert api.post("/api/requests", json={"device": "washer"}).status_code == 422
        assert api.get("/api/requests").json() == []
        assert api.delete("/api/requests/42").status_code == 404
