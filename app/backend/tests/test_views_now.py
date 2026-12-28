"""« En ce moment » et prochaine action de la vue Aujourd'hui (lot 6b.3)."""

from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_views_day import state_of
from tests.v1_oracle import STATES, state_named
from wattslot import home_model
from wattslot.aggregation import QUARTER
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor, Phase, Supply
from wattslot.languages import LANGUAGES
from wattslot.main import create_app
from wattslot.planning.declared import Launch
from wattslot.planning.plan import Alternative, Explanation, Reason
from wattslot.planning.store import PlanStore
from wattslot.storage.database import open_database
from wattslot.storage.graph import GraphStore
from wattslot.views.display import Context
from wattslot.views.now import (
    TEXTS,
    confirmed_starts,
    idle_reason,
    measure_now,
    next_action,
    phase_gap,
    sentence,
    upcoming_actions,
)
from wattslot.views.timeline import Timeline

ZONE = ZoneInfo("Europe/Paris")
CONTEXT = Context(zone=ZONE, off_peak=((0, 6), (22, 24)))
NOON = datetime(2026, 10, 15, 10, 7, tzinfo=UTC)  # 12 h 07 à Paris


# --- Phrase du moment -------------------------------------------------------------------------


def test_every_language_has_every_sentence() -> None:
    assert set(TEXTS) == set(LANGUAGES)
    for texts in TEXTS.values():
        assert set(texts) == set(TEXTS["fr"])
        assert "{share}" in texts["sun_share"]


@pytest.mark.parametrize(
    ("flows", "off_peak", "expected"),
    [
        (
            {"production_w": 1800, "consumption_w": 2200},
            False,
            "Le soleil couvre 82 % de la maison",
        ),
        (
            {"production_w": 3000, "consumption_w": 1000, "charge_w": 1500, "export_w": 500},
            False,
            "Le soleil couvre toute la maison, le surplus charge la batterie",
        ),
        (
            {"production_w": 3000, "consumption_w": 1000, "export_w": 2000},
            False,
            "Le soleil couvre toute la maison, le surplus part sur le réseau",
        ),
        (
            {"production_w": 0, "consumption_w": 600, "discharge_w": 550, "import_w": 50},
            False,
            "La batterie alimente la maison",
        ),
        (
            {"production_w": 10, "consumption_w": 600, "import_w": 600},
            True,
            "La maison tire sur le réseau, en heures creuses",
        ),
        (
            {"production_w": 0, "consumption_w": 600, "import_w": 600},
            False,
            "La maison tire sur le réseau, en heures pleines",
        ),
        ({"production_w": 0, "consumption_w": 0}, False, None),
        ({"consumption_w": 500}, False, None),
    ],
)
def test_sentence_follows_the_flows(
    flows: dict[str, float], off_peak: bool, expected: str | None
) -> None:
    assert sentence(flows, off_peak, "fr") == expected


def test_without_panels_the_home_is_on_the_grid_or_the_battery() -> None:
    """Sans panneaux, pas de production mesurée : la phrase parle du réseau ou de la batterie au
    lieu de laisser la place au texte du plan (essai d'installation du 21/10/2026)."""
    assert sentence({"consumption_w": 500, "import_w": 500}, True, "fr", solar=False) == (
        "La maison tire sur le réseau, en heures creuses"
    )
    assert sentence({"consumption_w": 500, "import_w": 500}, True, "fr") is None


def test_sentence_in_english() -> None:
    flows = {"production_w": 1800, "consumption_w": 2200}
    assert sentence(flows, False, "en") == "The sun covers 82% of the home"


# --- Flux du dernier quart d'heure ------------------------------------------------------------


class QuarterAggregator:
    """Dernier quart d'heure clos à ``until`` : énergie par compteur, en kWh."""

    def __init__(self, until: datetime, energies: dict[str, float]) -> None:
        self.until = until
        self.energies = energies

    def status(self) -> Any:
        return SimpleNamespace(complete_until={QUARTER: self.until})

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Any]:
        assert period == QUARTER and end == self.until and end - start == timedelta(minutes=15)
        kwh = self.energies.get(entity_id)
        return [] if kwh is None else [SimpleNamespace(energy_kwh=kwh, start=start)]


def _home(tmp_path: Path) -> GraphStore:
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    devices = {
        "solar": ([("sensor.pv", Role.ENERGY_PRODUCED)], DeviceKind.SOLAR),
        "grid": (
            [("sensor.import", Role.ENERGY_IMPORTED), ("sensor.export", Role.ENERGY_EXPORTED)],
            DeviceKind.GRID,
        ),
        "battery": (
            [("sensor.charge", Role.ENERGY_CHARGED), ("sensor.discharge", Role.ENERGY_DISCHARGED)],
            DeviceKind.BATTERY,
        ),
    }
    home_model.save(
        graph,
        HomeModel(
            devices=[
                HomeDevice(
                    key=key,
                    kind=kind,
                    name=key,
                    sensors=[HomeSensor(entity_id=e, role=r) for e, r in sensors],
                )
                for key, (sensors, kind) in devices.items()
            ]
        ),
    )
    return graph


def _ingestor(soc: float | None) -> Any:
    entities = [SimpleNamespace(role=Role.STATE_OF_CHARGE, last_value=soc)]
    return SimpleNamespace(status=lambda: SimpleNamespace(entities=entities))


def test_flows_of_the_last_closed_quarter(tmp_path: Path) -> None:
    until = datetime(2026, 10, 15, 10, 0, tzinfo=UTC)
    # Sur 15 minutes : 0,45 kWh produits (1 800 W), 0,1 acheté (400 W), 0,05 rendu par la batterie.
    aggregator = QuarterAggregator(
        until,
        {"sensor.pv": 0.45, "sensor.import": 0.1, "sensor.discharge": 0.05, "sensor.export": 0.0},
    )
    state = SimpleNamespace(aggregator=aggregator, ingestor=_ingestor(64.4), graph=_home(tmp_path))
    found = measure_now(state, NOON, CONTEXT, "fr")
    assert (found.since, found.until) == (until - timedelta(minutes=15), until)
    assert (found.production_w, found.consumption_w) == (1800, 2400)
    assert (found.battery_w, found.grid_w, found.soc_percent) == (-200, 400, 64)
    assert found.off_peak is False
    assert found.sentence == "Le soleil couvre 75 % de la maison"


def test_no_flows_when_the_last_quarter_is_too_old(tmp_path: Path) -> None:
    until = NOON - timedelta(minutes=45)
    state = SimpleNamespace(
        aggregator=QuarterAggregator(until, {"sensor.pv": 0.45}),
        ingestor=_ingestor(50.0),
        graph=_home(tmp_path),
    )
    found = measure_now(state, NOON, CONTEXT, "fr")
    assert (found.production_w, found.sentence, found.soc_percent) == (None, None, 50)


def test_no_flows_without_home_assistant() -> None:
    state = SimpleNamespace(aggregator=None, ingestor=None)
    night = datetime(2026, 10, 15, 21, 30, tzinfo=UTC)  # 23 h 30 à Paris, heures creuses
    found = measure_now(state, night, CONTEXT, "fr")
    assert found.model_dump(exclude_none=True) == {"off_peak": True, "batteries": []}


# --- Plusieurs batteries ----------------------------------------------------------------------


def _two_batteries(tmp_path: Path) -> GraphStore:
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)

    def battery(key: str, name: str, capacity: float | None, phase: Phase | None) -> HomeDevice:
        return HomeDevice(
            key=key,
            kind=DeviceKind.BATTERY,
            name=name,
            capacity_kwh=capacity,
            phase=phase,
            sensors=[
                HomeSensor(entity_id=f"sensor.{key}_soc", role=Role.STATE_OF_CHARGE),
                HomeSensor(entity_id=f"sensor.{key}_in", role=Role.ENERGY_CHARGED),
                HomeSensor(entity_id=f"sensor.{key}_out", role=Role.ENERGY_DISCHARGED),
            ],
        )

    home_model.save(
        graph,
        HomeModel(
            supply=Supply.THREE,
            devices=[
                battery("small", "Petite batterie", 2.0, Phase.L2),
                battery("large", "Grande batterie", 6.0, Phase.L3),
                HomeDevice(
                    key="grid",
                    kind=DeviceKind.GRID,
                    name="Réseau",
                    sensors=[HomeSensor(entity_id="sensor.import", role=Role.ENERGY_IMPORTED)],
                ),
            ],
        ),
    )
    return graph


def _levels(**soc: float) -> Any:
    entities = [
        SimpleNamespace(role=Role.STATE_OF_CHARGE, entity_id=f"sensor.{key}_soc", last_value=value)
        for key, value in soc.items()
    ]
    return SimpleNamespace(status=lambda: SimpleNamespace(entities=entities))


def test_each_battery_has_its_own_level_and_the_home_their_weighted_mean(tmp_path: Path) -> None:
    until = datetime(2026, 10, 15, 10, 0, tzinfo=UTC)
    # Sur 15 minutes : la petite charge 0,1 kWh (400 W), la grande rend 0,25 kWh (1 000 W).
    aggregator = QuarterAggregator(
        until,
        {
            "sensor.small_in": 0.1,
            "sensor.large_out": 0.25,
            "sensor.large_in": 0.0,
            "sensor.import": 0.05,
        },
    )
    state = SimpleNamespace(
        aggregator=aggregator,
        ingestor=_levels(small=40.0, large=80.0),
        graph=_two_batteries(tmp_path),
    )

    found = measure_now(state, NOON, CONTEXT, "fr")

    # 2 kWh à 40 % et 6 kWh à 80 % : 70 % pour la maison, pas les 40 % du premier capteur.
    assert found.soc_percent == 70
    by_name = {battery.name: battery for battery in found.batteries}
    small, large = by_name["Petite batterie"], by_name["Grande batterie"]
    assert (small.soc_percent, small.stored_kwh, small.power_w) == (40.0, 0.8, 400)
    assert (large.soc_percent, large.stored_kwh, large.power_w) == (80.0, 4.8, -1000)
    assert (small.phase, large.phase) == (Phase.L2, Phase.L3)
    assert found.battery_w == -600


def test_a_battery_without_a_reading_is_listed_without_a_level(tmp_path: Path) -> None:
    state = SimpleNamespace(
        aggregator=None, ingestor=_levels(large=80.0), graph=_two_batteries(tmp_path)
    )

    found = measure_now(state, NOON, CONTEXT, "fr")

    assert found.soc_percent == 80  # la seule batterie mesurée
    assert {b.name: b.soc_percent for b in found.batteries} == {
        "Petite batterie": None,
        "Grande batterie": 80.0,
    }


def test_three_batteries_of_different_sizes(tmp_path: Path) -> None:
    """Trois batteries de 3,6, 4 et 10 kWh à 23, 24 et 48 % : 37 % pour la maison. La tuile
    affichait les 24 % d'une seule (issue 52)."""
    graph = GraphStore(tmp_path)
    home_model.load_vocabulary(graph)
    sizes = {"portable": 3.6, "second": 4.0, "large": 10.0}
    home_model.save(
        graph,
        HomeModel(
            devices=[
                HomeDevice(
                    key=key,
                    kind=DeviceKind.BATTERY,
                    name=key,
                    capacity_kwh=capacity,
                    sensors=[HomeSensor(entity_id=f"sensor.{key}_soc", role=Role.STATE_OF_CHARGE)],
                )
                for key, capacity in sizes.items()
            ]
        ),
    )
    # L'ordre des relevés n'est pas celui des batteries : la plus grosse n'est pas la première.
    state = SimpleNamespace(
        aggregator=None, ingestor=_levels(second=24.0, portable=23.0, large=48.0), graph=graph
    )

    found = measure_now(state, NOON, CONTEXT, "fr")

    assert found.soc_percent == 37
    assert [b.soc_percent for b in found.batteries] == [48.0, 23.0, 24.0]  # triées par clé
    assert [b.stored_kwh for b in found.batteries] == [4.8, 0.83, 0.96]


# --- Prochaine action -------------------------------------------------------------------------


def _timeline(*statuses: tuple[str, str, int, int]) -> Timeline:
    return Timeline.model_validate(
        {
            "rows": [
                {"device": "Lave-linge", "kind": "cycle", "planned": [], "actual": []},
                {"device": "Lave-vaisselle", "kind": "cycle", "planned": [], "actual": []},
                {"device": "Sèche-linge", "kind": "cycle", "planned": [], "actual": []},
                {"device": "Piscine", "kind": "runtime", "planned": [], "actual": []},
            ],
            "empty": None,
            "production_kwh": 10.0,
            "consumption_kwh": 8.0,
            "statuses": [
                {
                    "device": device,
                    "status": status,
                    "planned_start_min": start,
                    "planned_end_min": end,
                    "planned_kwh": 1.0,
                }
                for device, status, start, end in statuses
            ],
            "unplanned": [],
            "badge": None,
        }
    )


def test_next_action_is_the_next_cycle_still_to_start() -> None:
    timeline = _timeline(
        ("Lave-vaisselle", "on_time", 600, 700),  # déjà lancé
        ("Piscine", "planned", 700, 900),  # pas un cycle
        ("Lave-linge", "planned", 780, 900),
        ("Lave-vaisselle", "planned", 1320, 1400),
    )
    explanations = {"Lave-linge": "Au plus fort du soleil."}
    found = next_action(timeline, explanations, NOON, CONTEXT)
    assert found is not None
    assert (found.device, found.start_min, found.end_min) == ("Lave-linge", 780, 900)
    assert found.explanation == "Au plus fort du soleil."
    assert not found.late  # 13 h, il est midi


def test_next_action_offers_the_other_starts_still_to_come() -> None:
    timeline = _timeline(("Lave-linge", "planned", 1260, 1402))
    detail = Explanation(
        reasons=[Reason(code="full_charge_first")],
        alternatives=[
            Alternative(start_min=1200, cost_eur_delta=-0.099, import_kwh_delta=-0.732),
            Alternative(start_min=600, cost_eur_delta=-0.2, import_kwh_delta=-1.0),  # passé
        ],
    )

    found = next_action(timeline, {}, NOON, CONTEXT, {"Lave-linge": detail})

    assert found is not None and not found.chosen
    assert [(a.start_min, a.end_min, a.cost_eur_delta) for a in found.alternatives] == [
        (1200, 1342, -0.099)
    ]


def test_next_action_while_its_slot_is_running_then_none() -> None:
    timeline = _timeline(("Lave-linge", "planned", 700, 760))  # 11 h 40 - 12 h 40
    found = next_action(timeline, {}, NOON, CONTEXT)
    assert found is not None and found.explanation is None
    assert found.late  # départ prévu à 11 h 40, il est midi et le cycle n'est pas vu
    late = datetime(2026, 10, 15, 11, 0, tzinfo=UTC)  # 13 h, plage finie
    assert next_action(timeline, {}, late, CONTEXT) is None


def test_next_action_skips_a_device_declared_launched() -> None:
    """« C'est lancé » : l'appareil suivant prend la place, sans attendre les mesures."""
    timeline = _timeline(
        ("Lave-linge", "planned", 780, 900),
        ("Lave-vaisselle", "planned", 1320, 1400),
    )
    found = next_action(timeline, {}, NOON, CONTEXT, declared={"Lave-linge"})
    assert found is not None and found.device == "Lave-vaisselle"
    both = {"Lave-linge", "Lave-vaisselle"}
    assert next_action(timeline, {}, NOON, CONTEXT, declared=both) is None


def test_upcoming_lists_every_start_left_in_their_order() -> None:
    """« À venir » : tous les départs du jour, le prochain en tête ; ni ce qui tourne ou a tourné,
    ni ce qui est déclaré lancé, ni une durée à placer."""
    timeline = _timeline(
        ("Lave-vaisselle", "planned", 1320, 1400),
        ("Lave-linge", "planned", 700, 780),
        ("Sèche-linge", "planned", 900, 1000),
        ("Lave-vaisselle", "on_time", 600, 700),
        ("Piscine", "planned", 800, 900),
    )
    found = upcoming_actions(timeline, {}, NOON, CONTEXT)
    starts = [(a.device, a.start_min, a.late) for a in found if a.device != "Sèche-linge"]
    assert starts == [("Lave-linge", 700, True), ("Lave-vaisselle", 1320, False)]
    assert found[0] == next_action(timeline, {}, NOON, CONTEXT)
    rest = upcoming_actions(timeline, {}, NOON, CONTEXT, declared={"Lave-linge"})
    assert "Lave-linge" not in [a.device for a in rest]


def test_a_confirmed_start_stays_open_until_its_cycle_is_seen() -> None:
    timeline = _timeline(
        ("Lave-vaisselle", "on_time", 600, 700),  # cycle reconnu : plus rien à reprendre
        ("Lave-linge", "planned", 780, 900),
        ("Sèche-linge", "no_cycle", 500, 600),  # plage finie sans rien voir : encore à reprendre
        ("Piscine", "planned", 700, 900),  # pas un cycle
    )
    said = [
        Launch(device=device, request=f"app-{rank}", at=NOON)
        for rank, device in enumerate(("Lave-vaisselle", "Lave-linge", "Sèche-linge", "Piscine"))
    ]
    found = confirmed_starts(timeline, said, CONTEXT)
    assert [(start.device, start.request) for start in found] == [
        ("Lave-linge", "app-1"),
        ("Sèche-linge", "app-2"),
    ]
    local = NOON.astimezone(CONTEXT.zone)
    assert found[0].at_min == local.hour * 60 + local.minute
    assert confirmed_starts(timeline, [], CONTEXT) == []


def test_idle_reason_says_why_nothing_is_to_start() -> None:
    seen = _timeline(("Lave-linge", "on_time", 600, 700), ("Piscine", "planned", 700, 900))
    assert idle_reason(seen, set(), set()) == "all_started"
    said = _timeline(("Lave-linge", "planned", 780, 900))
    assert idle_reason(said, {"Lave-linge"}, {"Lave-vaisselle"}) == "all_started"
    only_pool = _timeline(("Piscine", "planned", 700, 900))  # pas un cycle
    assert idle_reason(only_pool, set(), {"Lave-linge"}) == "cancelled"
    assert idle_reason(only_pool, set(), set()) == "nothing_planned"
    # Heure prévue passée sans cycle vu : aucun de ces motifs.
    missed = _timeline(("Lave-linge", "no_cycle", 600, 700))
    assert idle_reason(missed, set(), set()) is None


# --- Route ------------------------------------------------------------------------------------


def test_a_declared_launch_reaches_the_today_view(tmp_path: Path) -> None:
    """Gardé par le serveur : vrai pour tous les navigateurs, et après un nouveau calcul."""
    today = {**state_of(state_named("tomorrow_laundry")), "date_cible": date.today()}
    with TestClient(create_app(_settings(tmp_path))) as client:
        PlanStore(open_database(tmp_path / "data")).save(
            "today", today["date_cible"], today, 1.0, False
        )
        for device in ("Lave-linge", "Sèche-linge"):
            created = client.post("/api/planning/launched", json={"device": device})
            assert created.status_code == 201
        found = client.get("/api/views/today").json()
    assert found["next_action"] is None
    assert [start["device"] for start in found["confirmed_starts"]] == found["declared_launches"]


def test_the_next_action_carries_its_request(tmp_path: Path) -> None:
    """« C'est lancé » renvoie la demande que l'écran montrait."""
    today = {**state_of(state_named("tomorrow_laundry")), "date_cible": date.today()}
    for rank, item in enumerate(today["planning"]):
        item["demande"] = f"app-{rank}"
    with TestClient(create_app(_settings(tmp_path))) as client:
        PlanStore(open_database(tmp_path / "data")).save(
            "today", today["date_cible"], today, 1.0, False
        )
        view = client.get("/api/views/today").json()
        found = view["next_action"]
        assert view["upcoming"][:1] == ([] if found is None else [found])
        # Chaque départ porte sa propre demande.
        requests = [start["request"] for start in view["upcoming"]]
        assert None not in requests and len(set(requests)) == len(requests)
        if found is None:  # le soir, plus rien à lancer dans ce plan
            return
        said = client.post(
            "/api/planning/launched", json={"device": found["device"], "request": found["request"]}
        )
        after = client.get("/api/views/today").json()
    assert said.json()["request"] == found["request"]
    assert after["next_action"] is None or after["next_action"]["request"] != found["request"]
    assert found["device"] in [start["device"] for start in after["confirmed_starts"]]


def test_today_view_carries_now_and_next_action_other_days_do_not(tmp_path: Path) -> None:
    today = {**state_of(STATES[0]), "date_cible": date.today()}
    with TestClient(create_app(_settings(tmp_path))) as client:
        store = PlanStore(open_database(tmp_path / "data"))
        store.save("today", today["date_cible"], today, 1.0, False)
        store.save("yesterday", today["date_cible"] - timedelta(days=1), today, 1.0, False)
        found = client.get("/api/views/today").json()
        other = client.get("/api/views/yesterday").json()
    assert found["now"]["sentence"] is None  # sans Home Assistant, pas de flux
    assert "next_action" in found
    assert other["now"] is None and other["next_action"] is None


def test_a_single_phase_home_does_not_say_the_phase_of_its_batteries(tmp_path: Path) -> None:
    """Une maison repassée en monophasé garde les phases saisies, sans les afficher."""
    graph = _two_batteries(tmp_path)
    home_model.save(graph, home_model.load(graph).model_copy(update={"supply": Supply.SINGLE}))
    until = datetime(2026, 10, 15, 10, 0, tzinfo=UTC)
    state = SimpleNamespace(
        aggregator=QuarterAggregator(until, {"sensor.import": 0.05}),
        ingestor=_levels(small=40.0, large=80.0),
        graph=graph,
    )

    found = measure_now(state, NOON, CONTEXT, "fr")

    assert len(found.batteries) == 2
    assert [battery.phase for battery in found.batteries] == [None, None]
    assert found.soc_percent == 70


def test_a_plan_asked_by_phase_but_computed_on_the_total_says_what_is_missing() -> None:
    def battery(phase: Phase | None) -> HomeDevice:
        return HomeDevice(
            key="battery",
            kind=DeviceKind.BATTERY,
            name="Batterie du garage",
            capacity_kwh=5.0,
            phase=phase,
            sensors=[HomeSensor(entity_id="sensor.battery_charge", role=Role.ENERGY_CHARGED)],
        )

    def grid(lines: tuple[Phase, ...]) -> HomeDevice:
        return HomeDevice(
            key="grid",
            kind=DeviceKind.GRID,
            name="Réseau",
            sensors=[
                HomeSensor(entity_id=f"sensor.import_{n}", role=Role.ENERGY_IMPORTED, phase=line)
                for n, line in enumerate(lines)
            ],
        )

    def gap(home: HomeModel, by_phase: bool = False) -> tuple[str, dict[str, str]] | None:
        found = phase_gap(home, None, by_phase)
        return (found.code, found.params) if found is not None else None

    every = (Phase.L1, Phase.L2, Phase.L3)
    home = HomeModel(supply=Supply.THREE, devices=[grid((Phase.L1,)), battery(Phase.L2)])
    assert gap(home) == ("meters", {"phases": "2, 3"})
    measured = HomeModel(supply=Supply.THREE, devices=[grid(every), battery(Phase.L2)])
    assert gap(measured) == ("history", {})
    # Plan calculé par phase : rien à dire.
    assert gap(measured, by_phase=True) is None
    # Une batterie sans phase compense le total : sans compteur par phase à part, la maison ne
    # demande pas de calcul par phase ; avec un compteur qui compte chaque phase à part, si.
    unknown = [grid(every), battery(None)]
    assert gap(HomeModel(supply=Supply.THREE, devices=unknown)) is None
    separate = HomeModel(supply=Supply.THREE, meter_sums_phases=False, devices=unknown)
    assert gap(separate) == ("devices", {"devices": "Batterie du garage"})
    # Maison en monophasé : jamais.
    assert gap(HomeModel(devices=[grid(()), battery(Phase.L2)])) is None


# --- Mesure nulle, absente ou ancienne (28/12/2026) ---------------------------------------------


def _read(tmp_path: Path, **energies: float) -> Any:
    until = datetime(2026, 10, 15, 10, 0, tzinfo=UTC)
    aggregator = QuarterAggregator(until, {f"sensor.{k}": v for k, v in energies.items()})
    state = SimpleNamespace(aggregator=aggregator, ingestor=_ingestor(64.4), graph=_home(tmp_path))
    return measure_now(state, NOON, CONTEXT, "fr")


def test_a_measured_zero_is_a_value(tmp_path: Path) -> None:
    now = _read(tmp_path, pv=0.0, charge=0.0, discharge=0.0, **{"import": 0.1, "export": 0.0})
    assert (now.battery_w, now.production_w, now.grid_w) == (0, 0, 400)
    assert now.consumption_w == 400 and now.last_at is None


@pytest.mark.parametrize("known", [{}, {"charge": 0.0}, {"discharge": 0.0}])
def test_an_unread_battery_is_not_at_rest(tmp_path: Path, known: dict[str, float]) -> None:
    """Compteur pas encore relu (redémarrage) : « au repos » n'était pas mesuré."""
    now = _read(tmp_path, pv=0.45, **known, **{"import": 0.1, "export": 0.0})
    assert now.battery_w is None and now.grid_w == 400 and now.production_w == 1800
    assert now.consumption_w is None  # la maison dépend de la batterie : pas de total inventé
    assert now.soc_percent == 64


def test_one_side_enough_to_see_a_movement(tmp_path: Path) -> None:
    now = _read(tmp_path, pv=0.45, discharge=0.05, **{"import": 0.1, "export": 0.0})
    assert (now.battery_w, now.consumption_w) == (-200, 2400)


def test_an_unread_production_leaves_the_house_unknown(tmp_path: Path) -> None:
    now = _read(tmp_path, charge=0.0, discharge=0.0, **{"import": 0.1, "export": 0.0})
    assert now.production_w is None and now.consumption_w is None and now.battery_w == 0


def test_old_measures_give_their_last_moment(tmp_path: Path) -> None:
    last = NOON - timedelta(hours=2)
    entities = [SimpleNamespace(role=Role.STATE_OF_CHARGE, last_value=50.0, last_time=last)]
    state = SimpleNamespace(
        aggregator=QuarterAggregator(NOON - timedelta(hours=2), {"sensor.pv": 0.45}),
        ingestor=SimpleNamespace(status=lambda: SimpleNamespace(entities=entities)),
        graph=_home(tmp_path),
    )
    now = measure_now(state, NOON, CONTEXT, "fr")
    assert now.production_w is None and now.battery_w is None and now.last_at == last
