"""Heure limite d'une demande (issue 273) : « terminé avant 12 h », propre à la demande."""

from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from tests.planning.test_time_constraints import HEATER, codes, planned, slot, state
from tests.test_health import _settings
from tests.test_user_requests import CREATED, WASHER
from wattslot import user_requests
from wattslot.languages import LANGUAGES
from wattslot.main import create_app
from wattslot.planning.assignment import decide
from wattslot.planning.explain import render
from wattslot.planning.inputs import PlanningInput, TaskRequest
from wattslot.planning.occurrences import today_tasks
from wattslot.planning.problem import from_input
from wattslot.planning.warning_texts import short_warning, warning_text
from wattslot.storage.database import open_database

TODAY = date(2026, 10, 12)
TOMORROW = TODAY + timedelta(days=1)
CYCLES = {"Lave-vaisselle": (1.2, 120.0)}
DULL: dict[date, dict[int, float]] = {TODAY: {}, TOMORROW: {}}


def dishwasher(finish_hour: int | None) -> TaskRequest:
    return TaskRequest(
        name="Lave-vaisselle",
        uid="app-1",
        on_demand=True,
        needed_since=TODAY,
        finish_hour=finish_hour,
    )


def with_limit(hour: int) -> PlanningInput:
    """État capturé n° 0 (calcul à partir de 6 h), le chauffe-eau à finir avant ``hour``."""
    data = state()
    tasks = tuple(replace(t, finish_hour=hour) if t.name == HEATER else t for t in data.due_tasks)
    assert any(t.finish_hour == hour for t in tasks)
    return replace(data, due_tasks=tasks)


def test_a_request_is_stored_with_its_finish_hour(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    first = user_requests.ask(database, "washer", None, CREATED, finish_hour=12)
    assert first.finish_hour == 12

    _, waiting = user_requests.tasks(database, [WASHER], [], TODAY)
    assert [t.finish_hour for t in waiting] == [12]

    # Redemander change la date et l'heure limite de la demande en attente.
    again = user_requests.ask(database, "washer", TOMORROW, CREATED, finish_hour=18)
    assert (again.id, again.latest, again.finish_hour) == (first.id, TOMORROW, 18)
    cleared = user_requests.ask(database, "washer", TOMORROW, CREATED)
    assert cleared.id == first.id and cleared.finish_hour is None


def test_the_route_refuses_an_hour_out_of_the_day(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        for hour in (0, 25):
            answer = api.post("/api/requests", json={"device": "washer", "finish_hour": hour})
            assert answer.status_code == 422
            assert answer.json()["detail"][0]["loc"] == ["body", "finish_hour"]


def test_the_cycle_of_a_request_ends_before_its_finish_hour() -> None:
    free = slot(planned(state()), HEATER)
    day = planned(with_limit(10))
    found = slot(day, HEATER)

    assert free.end_min is not None and free.end_min > 10 * 60  # sans limite : plus tard
    assert found.end_min is not None and found.end_min <= 10 * 60
    assert "heure_limite_depassee" not in codes(day)
    assert found.explanation is not None
    reason = next(r for r in found.explanation.reasons if r.code == "finish_before")
    assert reason.params == {"hour": 10}
    assert "Terminé avant 10h, comme demandé." in render(found.explanation, "fr")
    for lang in LANGUAGES:
        assert "{" not in render(found.explanation, lang)


def test_a_finish_hour_that_cannot_be_met_is_reported_and_the_cycle_placed() -> None:
    """Calcul à partir de 6 h, cycle à finir avant 6 h : placé quand même, et signalé."""
    day = planned(with_limit(6))
    found = slot(day, HEATER)

    assert found.end_min is not None and found.end_min > 6 * 60
    warning = next(
        w for w in day.warnings if isinstance(w, dict) and w["code"] == "heure_limite_depassee"
    )
    assert warning["params"] == {
        "equipement": HEATER,
        "heure_limite": 6,
        "fin_min": found.end_min % (24 * 60),
    }
    assert found.explanation is not None
    assert "finish_before" not in [r.code for r in found.explanation.reasons]
    assert warning_text(warning, "fr").startswith(
        "Chauffe-eau : ne sera pas terminé avant 6h comme demandé (fin prévue à "
    )
    for lang in LANGUAGES:
        text = warning_text(warning, lang)
        assert text != "heure_limite_depassee" and "{" not in text
        short = short_warning(warning, lang)  # la même chose en une ligne, pour la semaine
        assert short is not None and "{" not in short and len(short) < len(text)
    assert short_warning({"code": "horizon_interrompu"}, "fr") is None


def test_a_finish_hour_that_cannot_be_met_starts_the_cycle_at_the_earliest() -> None:
    """Limite intenable : le cycle finit au plus tôt, pas au créneau le moins cher. Essai du
    22/11/2026 : « avant 13 h » demandé à 12 h 37, cycle placé à 22 h, onze heures trop tard."""
    data = with_limit(6)
    free = slot(planned(state()), HEATER)
    late = slot(planned(data), HEATER)
    earliest = next(t.earliest_min for t in from_input(data).tasks if t.label == HEATER)

    # Sans limite, le calcul choisit un créneau plus tardif (soleil) ; avec, l'instant du calcul.
    assert free.start_min is not None and free.start_min > earliest
    assert late.start_min == earliest


def test_no_other_start_is_proposed_further_past_the_finish_hour() -> None:
    """Essai du 22/11/2026 : cycle fini à 15 h 46 au lieu de 14 h, signalé, et son explication
    proposait « Autre départ possible à 22h », encore plus tard."""
    free = slot(planned(state()), HEATER)
    on_time = slot(planned(with_limit(10)), HEATER)
    late = slot(planned(with_limit(6)), HEATER)

    assert free.explanation is not None and free.explanation.alternatives  # sans limite : oui
    # Limite tenue : les autres départs la tiennent aussi.
    assert on_time.explanation is not None and on_time.cycle_min is not None
    for other in on_time.explanation.alternatives:
        assert other.start_min + round(on_time.cycle_min) <= 10 * 60
    # Limite intenable, cycle au plus tôt : tout autre départ serait plus en retard.
    assert late.explanation is not None
    assert late.explanation.alternatives == [] and late.explanation.alternative is None
    assert "Autre départ" not in render(late.explanation, "fr")


def test_a_late_cycle_is_explained_by_its_finish_hour_not_by_the_objective() -> None:
    """Essai du 22/11/2026 : cycle parti aussitôt faute de pouvoir finir avant 15 h, et son
    explication commençait par « Placé pour le coût le plus bas »."""
    on_time = slot(planned(with_limit(10)), HEATER)
    late = slot(planned(with_limit(6)), HEATER)

    assert on_time.explanation is not None and late.explanation is not None
    # Limite tenue : l'objectif explique le créneau, comme avant.
    assert "objective" in [r.code for r in on_time.explanation.reasons]
    codes_late = [r.code for r in late.explanation.reasons]
    assert codes_late[0] == "finish_late" and "objective" not in codes_late
    assert late.explanation.reasons[0].params == {"hour": 6}
    text = render(late.explanation, "fr")
    assert text.startswith(
        "Placé au plus tôt : il ne peut pas être terminé avant 6h, comme demandé."
    )
    assert "Placé pour" not in text
    for lang in LANGUAGES:
        assert "{" not in render(late.explanation, lang)


def test_an_evening_request_to_finish_before_noon_goes_to_tomorrow() -> None:
    """Demande faite à 20 h, à finir avant 12 h : aucun cycle d'aujourd'hui ne la tient, la
    tâche va à demain."""
    free, _ = decide([dishwasher(None)], DULL, TODAY, 20, CYCLES, {}, set())
    limited, reports = decide([dishwasher(12)], DULL, TODAY, 20, CYCLES, {}, set())

    assert free["app-1"].day == TODAY
    assert limited["app-1"].day == TOMORROW
    assert [r["params"]["equipement"] for r in reports] == ["Lave-vaisselle"]


def test_a_dated_request_may_run_tonight_its_finish_hour_counts_on_its_date() -> None:
    """Issue 427 : demandée à 20 h, « au plus tard demain, terminé avant 19 h ». L'heure limite
    ne vaut que demain : ce soir reste candidat, et l'emporte à coût égal (pénalité de retard).
    Sans date, la même heure limite vaut aujourd'hui et la renvoie à demain."""
    dated = replace(dishwasher(19), latest=TOMORROW)
    undated = dishwasher(19)

    tonight, reports = decide([dated], DULL, TODAY, 20, CYCLES, {}, set())
    later, _ = decide([undated], DULL, TODAY, 20, CYCLES, {}, set())

    assert tonight["app-1"].day == TODAY and reports == []
    assert later["app-1"].day == TOMORROW
    assert dated.finish_on(TODAY) is None and dated.finish_on(TOMORROW) == 19
    assert undated.finish_on(TODAY) == 19


def test_a_dated_request_is_a_candidate_until_its_date_only() -> None:
    """Datée d'après-demain : candidate jusqu'à cette date, même sans tolérance de report ; un
    soleil après sa date ne compte pas."""
    sunny = {h: 2.0 for h in range(10, 16)}
    after = TOMORROW + timedelta(days=1)
    surplus = {TODAY: {}, TOMORROW: {}, after: sunny, after + timedelta(days=1): sunny}
    request = replace(dishwasher(None), latest=after)

    found, _ = decide([request], surplus, TODAY, 8, CYCLES, {}, set(), delays={"Lave-vaisselle": 0})
    early, _ = decide([replace(request, latest=TOMORROW)], surplus, TODAY, 8, CYCLES, {}, set())

    assert found["app-1"].day == after
    assert early["app-1"].day == TODAY  # après-demain est hors de sa date


def test_dated_requests_of_one_device_keep_their_days_apart() -> None:
    """09/12/2026 : des demandes datées des jours suivants se regroupaient toutes sur le jour le
    moins cher. Chacune peut avancer, mais pas au jour de la demande d'avant du même équipement ;
    deux demandes de la même date peuvent tourner le même jour."""
    days = [TODAY + timedelta(days=n) for n in range(4)]
    sunny = {h: 2.0 for h in range(10, 16)}
    surplus: dict[date, dict[int, float]] = {TODAY: sunny, **{d: {} for d in days[1:]}}
    requests = [
        replace(dishwasher(None), uid=f"app-{n}", latest=days[n], needed_since=TODAY)
        for n in (3, 1, 2)
    ]

    found, reports = decide(requests, surplus, TODAY, 8, CYCLES, {}, set())
    alone, _ = decide([requests[0]], surplus, TODAY, 8, CYCLES, {}, set())
    # Placées d'ici leur date : pas « reportées » (09/12/2026, cinq messages « plus assez de
    # temps aujourd'hui » pour des demandes des jours suivants).
    assert reports == []
    twice, _ = decide(
        [requests[1], replace(requests[1], uid="app-1b")], surplus, TODAY, 8, CYCLES, {}, set()
    )

    assert [found[f"app-{n}"].day for n in (1, 2, 3)] == [TODAY, days[2] - timedelta(1), days[2]]
    assert alone["app-3"].day == TODAY  # seule, elle avance au jour du soleil, comme avant
    assert twice["app-1"].day == twice["app-1b"].day == TODAY


def test_a_task_moved_to_another_day_is_not_one_of_the_day() -> None:
    """09/12/2026 : une demande affectée au lendemain comptait encore parmi les tâches du jour,
    et son bloc gelé du plan précédent restait dans la journée."""
    data = state()
    today_one = TaskRequest(name=HEATER, uid="app-1", on_demand=True)
    later = TaskRequest(name=HEATER, uid="app-2", on_demand=True, rank=2)
    unknown = TaskRequest(name=HEATER, uid="app-3", on_demand=True, rank=3)
    moved = replace(
        data,
        due_tasks=(),
        waiting_tasks=(today_one, later, unknown),
        assignments={"app-1": data.day, "app-2": data.day + timedelta(days=1)},
    )

    assert [t.uid for t in today_tasks(moved)] == ["app-1", "app-3"]
    assert [t.uid for t in today_tasks(replace(moved, assignments=None))] == [
        "app-1",
        "app-2",
        "app-3",
    ]


def test_the_engine_keeps_the_finish_hour_for_the_date_only() -> None:
    """Placée un jour d'avant sa date, la demande n'a pas d'heure limite dans le calcul."""
    data = state()
    request = TaskRequest(
        name=HEATER, uid="app-9", on_demand=True, finish_hour=12, latest=data.day + timedelta(1)
    )

    def finish(latest: date) -> list[int | None]:
        task = replace(request, latest=latest)
        problem = from_input(replace(data, due_tasks=(), waiting_tasks=(task,)))
        return [t.finish_min for t in problem.tasks if t.uid == "app-9"]

    assert finish(data.day + timedelta(days=1)) == [None]
    assert finish(data.day) == [720]


def test_a_dated_request_says_the_day_the_plan_chose(tmp_path: Path) -> None:
    """« Mes demandes » : une demande datée tourne le jour choisi (ce soir), plus à sa date."""
    database = open_database(tmp_path)
    asked = user_requests.ask(database, "washer", TOMORROW, CREATED)
    requests = user_requests.recent(database, CREATED)

    chosen = user_requests.with_days(requests, {f"app-{asked.id}": TODAY}, TODAY)
    unplaced = user_requests.with_days(requests, {}, TODAY)

    assert chosen[0].planned_day == TODAY
    assert unplaced[0].planned_day == TOMORROW


def test_a_finish_hour_no_day_can_meet_keeps_the_request_today() -> None:
    """Cycle de 2 h à finir avant 1 h : aucun jour ne convient, la tâche reste sur aujourd'hui,
    où le calcul la place au mieux et signale le dépassement."""
    found, reports = decide([dishwasher(1)], DULL, TODAY, 20, CYCLES, {}, set())

    assert found["app-1"].day == TODAY and reports == []
