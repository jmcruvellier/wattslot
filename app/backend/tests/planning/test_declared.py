"""Lancements déclarés par l'utilisateur (« C'est lancé ») : gardés en base pour la journée,
puis oubliés ; routes de l'écran Aujourd'hui."""

from datetime import UTC, date, datetime
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import FastAPI
from fastapi.testclient import TestClient

from wattslot.planning import declared
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database


def test_declared_launches_are_kept_for_the_day_only(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    now = datetime(2026, 10, 21, 8, 0, tzinfo=UTC)
    declared.declare(database, date(2026, 10, 20), "Chauffe-eau", now)
    declared.declare(database, date(2026, 10, 21), "Lave-linge", now)
    declared.declare(database, date(2026, 10, 21), "Lave-linge", now)  # deux clics : une ligne

    assert declared.load(database, date(2026, 10, 21)) == {"Lave-linge"}
    assert declared.load(database, date(2026, 10, 20)) == set()  # jour passé : oublié
    assert declared.withdraw(database, date(2026, 10, 21), "Lave-linge")  # retour en arrière
    assert not declared.withdraw(database, date(2026, 10, 21), "Lave-linge")
    assert declared.load(database, date(2026, 10, 21)) == set()


def test_a_declaration_is_forgotten_with_its_request(tmp_path: Path) -> None:
    """21/11/2026 : sèche-linge déclaré lancé par erreur, sa demande annulée puis refaite. La
    déclaration, attachée au seul nom de l'appareil, valait pour la nouvelle demande : elle
    était aussitôt dite « marquée comme lancée »."""
    database = open_database(tmp_path)
    day, now = date(2026, 11, 21), datetime(2026, 11, 21, 9, 0, tzinfo=UTC)
    declared.declare(database, day, "Sèche-linge", now, request="app-1")
    declared.declare(database, day, "Lave-linge", now, request="app-2")
    declared.declare(database, day, "Chauffe-eau", now)  # sans demande connue

    assert declared.forget_request(database, "app-1") == 1  # demande annulée
    assert declared.load(database, day) == {"Lave-linge", "Chauffe-eau"}
    # Au calcul : les déclarations des demandes closes entre-temps ; sans demande, gardée.
    assert declared.forget_closed(database, day, {"app-3"}) == 1
    assert declared.load(database, day) == {"Chauffe-eau"}
    # Redéclaré pour la demande suivante : l'instant d'avant est gardé, la demande suivie.
    declared.declare(database, day, "Chauffe-eau", now, request="app-3")
    assert declared.forget_closed(database, day, {"app-3"}) == 0
    assert declared.forget_request(database, "app-3") == 1


def test_a_done_request_keeps_the_declared_moment_for_the_day(tmp_path: Path) -> None:
    """28/11/2026 : deux séchages enchaînés, séparés dans les mesures par l'instant déclaré du
    second. « Fait » effaçait la déclaration : ils redevenaient une seule activité, et le
    second était dit « pas lancé ». L'instant reste, la déclaration n'est plus en vigueur."""
    database = open_database(tmp_path)
    day = date(2026, 11, 28)
    first, second = (datetime(2026, 11, 28, hour, 3, tzinfo=UTC) for hour in (11, 14))
    declared.declare(database, day, "Sèche-linge", first, request="app-1")
    declared.declare(database, day, "Sèche-linge #2", second, request="app-2")
    declared.declare(database, day, "Lave-linge", first, request="app-3")

    assert declared.forget_request(database, "app-2", keep_moment=True) == 1  # « Fait »
    assert declared.forget_closed(database, day, {"app-3"}) == 1  # « app-1 » close ailleurs
    assert declared.forget_closed(database, day, {"app-3"}) == 0  # déjà close

    assert declared.load(database, day) == {"Lave-linge"}
    assert declared.moments(database, day) == {
        "Sèche-linge": first,
        "Sèche-linge #2": second,
        "Lave-linge": first,
    }
    # Rien à retirer pour une demande close ; une demande annulée efface sa déclaration.
    assert not declared.withdraw(database, day, "Sèche-linge #2")
    assert declared.forget_request(database, "app-3") == 1
    assert "Lave-linge" not in declared.moments(database, day)

    # Nouvelle demande du même cycle, déclarée à son tour : en vigueur, à son propre instant.
    later = datetime(2026, 11, 28, 16, 0, tzinfo=UTC)
    declared.declare(database, day, "Sèche-linge #2", later, request="app-9")
    assert declared.load(database, day) == {"Sèche-linge #2"}
    assert declared.moments(database, day)["Sèche-linge #2"] == later


def test_the_route_ties_the_declaration_to_the_request_of_the_cycle(tmp_path: Path) -> None:
    app = FastAPI()
    app.include_router(declared.router)
    app.state.database = database = open_database(tmp_path)
    app.state.raw = SimpleNamespace(zone=ZoneInfo("Europe/Paris"))
    today = datetime.now(UTC).astimezone(ZoneInfo("Europe/Paris")).date()
    planning = [
        {"equipement": "Sèche-linge", "demande": "app-1"},
        {"equipement": "Sèche-linge", "rang": 2, "demande": "app-7"},
    ]
    PlanStore(database).save("today", today, {"planning": planning}, 0.1, False)
    with TestClient(app) as api:
        for device in ("Sèche-linge #2", "Lave-linge"):
            assert api.post("/api/planning/launched", json={"device": device}).status_code == 201

    assert declared.forget_request(database, "app-7") == 1
    assert declared.load(database, today) == {"Lave-linge"}  # hors du plan : sans demande


def _api(tmp_path: Path, planning: list[dict[str, object]]) -> FastAPI:
    app = FastAPI()
    app.include_router(declared.router)
    app.state.database = open_database(tmp_path)
    app.state.raw = SimpleNamespace(zone=ZoneInfo("Europe/Paris"))
    today = datetime.now(UTC).astimezone(ZoneInfo("Europe/Paris")).date()
    PlanStore(app.state.database).save("today", today, {"planning": planning}, 0.1, False)
    return app


def test_a_confirmation_is_worth_for_the_request_shown_only(tmp_path: Path) -> None:
    """28/12/2026 : un double clic confirmait le lave-linge, puis le sèche-linge venu à sa place.
    Répétée, une confirmation ne change rien ; sa demande partie, elle est refusée."""
    url = "/api/planning/launched"
    app = _api(
        tmp_path,
        [
            {"equipement": "Lave-linge", "demande": "app-1"},
            {"equipement": "Sèche-linge", "demande": "app-2"},
            {"equipement": "Sèche-linge", "rang": 2, "demande": "app-3"},
        ],
    )
    with TestClient(app) as api:
        first = api.post(url, json={"device": "Lave-linge", "request": "app-1"})
        again = api.post(url, json={"device": "Lave-linge", "request": "app-1"})
        assert (first.status_code, again.status_code) == (201, 200)
        assert again.json() == first.json()  # même instant
        assert [said["device"] for said in api.get(url).json()] == ["Lave-linge"]

        # Le nom ne suffit pas : la demande dit de quel cycle il s'agit.
        second = api.post(url, json={"device": "Sèche-linge", "request": "app-3"})
        assert second.json()["device"] == "Sèche-linge #2"

        gone = api.post(url, json={"device": "Lave-linge", "request": "app-9"})
        assert (gone.status_code, gone.json()["detail"]) == (409, "request_not_planned")
        assert len(api.get(url).json()) == 2


def test_withdrawing_a_confirmation_only_touches_its_own_request(tmp_path: Path) -> None:
    url = "/api/planning/launched"
    app = _api(tmp_path, [{"equipement": "Sèche-linge", "demande": "app-2"}])
    with TestClient(app) as api:
        api.post(url, json={"device": "Sèche-linge", "request": "app-2"})
        assert api.delete(f"{url}/Sèche-linge?uid=app-1").status_code == 404
        assert len(api.get(url).json()) == 1
        assert api.delete(f"{url}/Sèche-linge?uid=app-2").status_code == 204
        assert api.get(url).json() == []
        # Confirmée de nouveau : un autre instant, la même demande.
        assert api.post(url, json={"device": "x", "request": "app-2"}).status_code == 201


def test_routes(tmp_path: Path) -> None:
    app = FastAPI()
    app.include_router(declared.router)
    app.state.database = open_database(tmp_path)
    app.state.raw = SimpleNamespace(zone=ZoneInfo("Europe/Paris"))
    with TestClient(app) as api:
        assert api.get("/api/planning/launched").json() == []
        assert api.post("/api/planning/launched", json={"device": "Lave-linge"}).status_code == 201
        assert api.get("/api/planning/launched").json() == [
            {"device": "Lave-linge", "request": None}
        ]
        assert api.delete("/api/planning/launched/Lave-linge").status_code == 204
        assert api.delete("/api/planning/launched/Lave-linge").status_code == 404
        assert api.get("/api/planning/launched").json() == []
