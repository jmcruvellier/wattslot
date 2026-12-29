"""Frise des vues (lot 5.1, PR 2) : barres prévues identiques à la v1 sur les 13 états, et bilan
des équipements (repris du JavaScript de la page de la v1) cas par cas."""

from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.test_views_day import PARIS, V1_CONTEXT, state_of
from tests.v1_oracle import STATES, v1
from wattslot.views.display import Context, planned_devices_hourly
from wattslot.views.now import next_action
from wattslot.views.timeline import (
    MIN_BATTERY_BAR_KWH,
    build_timeline,
    planned_devices,
    running_at_midnight,
    split_carried,
    statuses,
)

IDS = [p.stem for p in STATES]
ECO_KW = v1("noeud_calcul.PUISSANCE_ECO_KW")
SILENCE_KW = v1("noeud_calcul.PUISSANCE_SILENCE_KW")


@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_planned_bars_are_those_of_the_v1(path: Path) -> None:
    state = state_of(path)
    planning = state["planning"]
    timeline = build_timeline(state, None, 12.0, 10.0, 8.0, V1_CONTEXT)
    rows = {row.device: row for row in timeline.rows}

    battery = next((i for i in planning if i["equipement"] == "Batterie"), None)
    if battery is not None and battery.get("mouvements"):
        blocks = v1("dashboard._grouper_mouvements_batterie", battery["mouvements"])
        assert [
            (b.start_hour, b.end_hour, b.energy_kwh, b.action) for b in rows["Batterie"].planned
        ] == [
            (
                b["debut"],
                b["fin"],
                round(b["energie_kwh"], 3),
                "charge" if b["action"] == "charge" else "discharge",
            )
            for b in blocks
            if b["energie_kwh"] >= MIN_BATTERY_BAR_KWH
        ]
    for item in planning:
        if "heure_debut" in item and item["equipement"] != "Batterie":
            start, end = v1("recalage_cycles.bornes_minutes", item)
            bar = rows[item["equipement"]].planned[0]
            assert (bar.start_hour, bar.end_hour) == (start / 60, end / 60)
        if "segments" in item:
            expected = [
                round(
                    (s["heure_fin"] - s["heure_debut"])
                    * (ECO_KW if s["mode"] == "eco" else SILENCE_KW),
                    3,
                )
                for s in item["segments"]
                if s["mode"] != "off"
            ]
            found = rows.get(item["equipement"])
            assert ([b.energy_kwh for b in found.planned] if found else []) == expected
    assert planned_devices(planning, V1_CONTEXT) == v1("dashboard._equipements_prevus", planning)


def test_an_empty_timeline_says_why() -> None:
    state = {"planning": [{"equipement": "Batterie", "mouvements": []}]}
    assert build_timeline(state, None, 12.0, 2.0, 5.0, V1_CONTEXT).empty == "no_surplus"
    assert build_timeline(state, None, 12.0, 6.0, 5.0, V1_CONTEXT).empty == "nothing"
    assert "tl-vide-etat" in v1(
        "dashboard._construire_lignes_gantt", state["planning"], False, 2.0, 5.0
    )


def iso(hour: int, minute: int = 0) -> str:
    return datetime(2026, 10, 17, hour, minute, tzinfo=PARIS).isoformat()


PLANNED = [
    {"nom": "Lave-linge", "debut_min": 600, "fin_min": 690, "energie_kwh": 1.0},
    {"nom": "Lave-vaisselle", "debut_min": 720, "fin_min": 840, "energie_kwh": 1.2},
    {"nom": "Chauffe-eau", "debut_min": 780, "fin_min": 900, "energie_kwh": 2.0},
    {"nom": "Sèche-linge", "debut_min": 1080, "fin_min": 1200, "energie_kwh": 2.5},
    {"nom": "Piscine (filtration)", "debut_min": 660, "fin_min": 900, "energie_kwh": 1.2},
]


def segment(start: str, end: str, kwh: float, running: bool = False) -> dict[str, Any]:
    return {
        "debut_iso": start,
        "fin_iso": end,
        "energie_kwh": kwh,
        **({"en_cours": True} if running else {}),
    }


def test_device_statuses_at_the_last_reading() -> None:
    actual = {
        "equipements_reels_horaire": {
            "Lave-linge": [segment(iso(10, 5), iso(11, 30), 1.3)],  # à l'heure, +30 %
            "Lave-vaisselle": [segment(iso(12, 50), iso(14, 50), 0.8, running=True)],  # +50 min
            "Piscine (filtration)": [
                segment(iso(11), iso(12), 0.4),
                segment(iso(13), iso(14), 0.4),
            ],
            "Déshumidificateur": [segment(iso(9), iso(10), 0.3)],  # hors planning
        }
    }
    found, unplanned, badge = statuses(
        PLANNED, actual, 15.0, {"Piscine (filtration)"}, Context(zone=PARIS)
    )
    by_device = {s.device: s for s in found}

    washer = by_device["Lave-linge"]
    assert (washer.status, washer.actual_start_min, washer.energy_gap_percent) == (
        "on_time",
        605,
        30,
    )
    dishwasher = by_device["Lave-vaisselle"]
    assert (dishwasher.status, dishwasher.shift_min, dishwasher.running) == ("shifted", 50, True)
    assert dishwasher.energy_gap_percent is None  # en cours : pas d'écart d'énergie
    assert by_device["Chauffe-eau"].status == "no_cycle"  # créneau passé à 15 h, rien mesuré
    assert by_device["Sèche-linge"].status == "planned"  # créneau à venir
    pool = by_device["Piscine (filtration)"]
    assert (pool.status, pool.actual_start_min, pool.actual_kwh) == ("on_time", 660, 0.8)
    assert [(u.device, u.start_min, u.energy_kwh) for u in unplanned] == [
        ("Déshumidificateur", 540, 0.3)
    ]
    assert badge == "shifted"


def test_an_activity_before_a_request_is_not_its_cycle() -> None:
    """20/11/2026 : lessive faite à 3 h, nouvelle lessive demandée à 8 h 21 et prévue à 10 h.
    La frise la disait « lancée à 3 h » : « Prochaine action » ne la proposait pas."""
    planning = [
        {
            "equipement": "Lave-linge",
            "heure_debut": 10,
            "heure_fin": 12,
            "debut_min": 600,
            "fin_min": 720,
            "energie_kwh": 0.4,
            "demande": "app-47",
        }
    ]
    actual = {"equipements_reels_horaire": {"Lave-linge": [segment(iso(3), iso(4, 15), 0.37)]}}
    context = Context(zone=PARIS)

    def status(asked: dict[str, str]) -> str:
        found, _, _ = statuses(
            planned_devices(planning, context, asked), actual, 9.9, set(), context
        )
        return found[0].status

    assert status({"app-47": iso(8, 21)}) == "planned"
    assert status({"app-47": iso(2)}) == "shifted"  # demandée avant : c'est bien son cycle
    assert status({}) == "shifted"  # tâche sans moment de demande : comme avant


def test_without_actual_data_nothing_is_judged() -> None:
    found, unplanned, badge = statuses(PLANNED, None, 23.0, set(), Context(zone=PARIS))
    assert {s.status for s in found} == {"planned"} and unplanned == [] and badge is None


def test_rows_show_actual_bars_and_hide_empty_appliances() -> None:
    state = {
        "planning": [
            {
                "equipement": "Batterie",
                "mouvements": [{"heure": 11, "action": "charge", "energie_kwh": 0.5}],
            },
            {"equipement": "Lave-linge", "heure_debut": 10, "heure_fin": 12, "energie_kwh": 1.0},
        ]
    }
    actual = {
        "heure_maj_iso": iso(15),
        "batterie_reelle_segments": [{**segment(iso(11), iso(12, 30), 0.6), "action": "charge"}],
        "equipements_reels_horaire": {"Sèche-linge": [segment(iso(13), iso(14), 1.0)]},
    }
    context = Context(
        zone=PARIS,
        appliances=("Lave-linge", "Sèche-linge", "Lave-vaisselle"),
        kinds={"Batterie": "Battery", "Lave-linge": "WashingMachine"},
    )
    timeline = build_timeline(state, actual, 15.0, 10.0, 8.0, context)

    assert [row.device for row in timeline.rows] == ["Batterie", "Lave-linge", "Sèche-linge"]
    # Type de l'équipement pour l'icône de sa ligne : aucun pour la batterie ni pour un inconnu.
    assert [row.type for row in timeline.rows] == [None, "WashingMachine", None]
    battery = timeline.rows[0].actual[0]
    assert (battery.start_hour, battery.end_hour, battery.action) == (11.0, 12.5, "charge")
    assert timeline.rows[2].planned == [] and timeline.rows[2].actual[0].energy_kwh == 1.0


def test_an_appliance_started_unplanned_is_still_running() -> None:
    """28/12/2026 : un sèche-linge lancé sans demande, en marche, était dit terminé."""
    actual = {
        "heure_maj_iso": iso(13),
        "equipements_reels_horaire": {
            "Lave-linge": [segment(iso(10), iso(11), 0.5)],
            "Sèche-linge": [{**segment(iso(12), iso(13), 0.4), "en_cours": True}],
        },
    }
    context = Context(zone=PARIS, appliances=("Lave-linge", "Sèche-linge"))
    timeline = build_timeline({"planning": []}, actual, 13.0, 0.0, 1.0, context)
    assert {row.device: row.actual[0].running for row in timeline.rows} == {
        "Lave-linge": False,
        "Sèche-linge": True,
    }


def test_the_measured_speed_of_a_runtime_is_not_shown_as_a_mode() -> None:
    """21/11/2026 : une filtration sans vitesse réglée n'a qu'une vitesse, nommée « normal »
    par le calcul. La frise disait « mode normal », un mode que l'utilisateur ne connaît pas."""
    state = {
        "planning": [
            {
                "equipement": "Piscine",
                "segments": [
                    {"heure_debut": 0, "heure_fin": 10, "mode": "off"},
                    {"heure_debut": 10, "heure_fin": 12, "mode": "normal"},
                    {"heure_debut": 12, "heure_fin": 24, "mode": "off"},
                ],
            },
            {
                "equipement": "Spa",
                "segments": [{"heure_debut": 14, "heure_fin": 15, "mode": "eco"}],
            },
        ]
    }
    actual = {
        "heure_maj_iso": iso(15),
        "equipements_reels_horaire": {
            "Piscine": [{**segment(iso(9), iso(9, 30), 0.05), "mode": "normal"}],
            "Spa": [{**segment(iso(14), iso(15), 0.4), "mode": "eco"}],
        },
    }

    timeline = build_timeline(state, actual, 15.0, 10.0, 8.0, Context(zone=PARIS))

    rows = {row.device: row for row in timeline.rows}
    assert [bar.mode for bar in rows["Piscine"].planned + rows["Piscine"].actual] == [None, None]
    # Une vitesse réglée garde son nom.
    assert [bar.mode for bar in rows["Spa"].planned + rows["Spa"].actual] == ["eco", "eco"]


def test_a_battery_movement_of_a_few_wh_is_not_shown() -> None:
    """« 0,0 kWh » : quelques Wh au-dessus du plancher, pas un mouvement à montrer."""
    state = {
        "planning": [
            {
                "equipement": "Batterie",
                "mouvements": [
                    {"heure": 11, "action": "charge", "energie_kwh": 0.5},
                    {"heure": 13, "action": "decharge", "energie_kwh": 0.012},
                ],
            }
        ]
    }
    timeline = build_timeline(state, None, 12.0, 10.0, 8.0, V1_CONTEXT)

    assert [(b.start_hour, b.action) for b in timeline.rows[0].planned] == [(11, "charge")]


def test_a_cycle_carried_from_the_day_before_starts_the_timeline() -> None:
    """Débordement après minuit : la fin du chauffe-eau d'hier (0 h-1 h) ouvre la frise, sur la
    ligne de l'appareil s'il est aussi prévu aujourd'hui, sans action à lancer."""
    state = state_of(STATES[0])
    state["suite_veille"] = [
        {"equipement": "Chauffe-eau", "fin_min": 60, "energie_kwh": 0.6, "horaire": {"0": 0.6}},
        {"equipement": "Sèche-linge", "fin_min": 30, "energie_kwh": 0.2, "horaire": {"0": 0.2}},
    ]
    timeline = build_timeline(state, None, 12.0, 10.0, 8.0, V1_CONTEXT)

    rows = {row.device: row for row in timeline.rows}
    first = rows["Sèche-linge"].planned[0]
    assert (first.start_hour, first.end_hour, first.carried) == (0, 0.5, True)
    heater = rows["Chauffe-eau"].planned
    assert heater[0].carried and heater[0].end_hour == 1.0
    assert all(not bar.carried for bar in heater[1:])


def test_an_activity_running_past_midnight_ends_after_24() -> None:
    """07/12/2026, vue Hier : chauffe-eau lancé à 22 h, en cours à minuit (fin mesurée au
    lendemain, 0 h). Sa barre finissait à 0 h, avant son début : un simple trait sur la frise."""
    tomorrow = datetime(2026, 10, 18, 0, 0, tzinfo=PARIS).isoformat()
    state = {"planning": [cycle("Chauffe-eau", 22, 24)]}
    actual = {
        "equipements_reels_horaire": {
            "Chauffe-eau": [segment(iso(22), tomorrow, 2.1, running=True)]
        }
    }
    timeline = build_timeline(state, actual, 24.0, 10.0, 8.0, Context(zone=PARIS))

    bar = next(row for row in timeline.rows if row.device == "Chauffe-eau").actual[0]
    assert (bar.start_hour, bar.end_hour) == (22.0, 24.0)


def test_the_end_of_a_cycle_of_the_day_before_is_not_the_launch_of_the_day() -> None:
    """07/12/2026 : chauffe-eau lancé la veille à 22 h, fin prévue à 1 h 21, mesuré de 0 h à
    3 h 40 ; le calcul replace le cycle du jour à 22 h. Le bilan prenait l'activité de 0 h pour
    son lancement (« lancé à 0 h ») : elle est la suite de la veille, montrée sur la frise."""
    state = {
        "planning": [cycle("Chauffe-eau", 22, 24)],
        "suite_veille": [{"equipement": "Chauffe-eau", "fin_min": 81, "energie_kwh": 1.2}],
    }
    actual = {"equipements_reels_horaire": {"Chauffe-eau": [segment(iso(0), iso(3, 40), 3.2)]}}
    timeline = build_timeline(state, actual, 7.0, 10.0, 8.0, Context(zone=PARIS))

    status = timeline.statuses[0]
    assert (status.status, status.actual_start_min, status.running) == ("planned", None, False)
    assert timeline.unplanned == []
    row = next(row for row in timeline.rows if row.device == "Chauffe-eau")
    assert [(bar.start_hour, bar.end_hour) for bar in row.actual] == [(0.0, 3.6667)]
    # Ni lancement ni « hors planning » : la suite de la veille, dite à part.
    assert [(c.device, c.end_min, c.energy_kwh, c.running) for c in timeline.carried_over] == [
        ("Chauffe-eau", 220, 3.2, False)
    ]

    # Une activité commencée après la fin prévue de la suite est bien le cycle du jour.
    actual["equipements_reels_horaire"]["Chauffe-eau"].append(segment(iso(22, 5), iso(23), 1.0))
    timeline = build_timeline(state, actual, 23.0, 10.0, 8.0, Context(zone=PARIS))
    assert timeline.statuses[0].actual_start_min == 22 * 60 + 5


def test_yesterday_finishes_a_cycle_running_at_midnight_with_its_suite() -> None:
    """07/12/2026, vue Hier gardée à minuit : « lancé à 22h, en cours, 1,13 kWh » pour un
    chauffe-eau fini à 3 h 40 avec 4,35 kWh. Un seul cycle, fini avec sa suite du lendemain."""
    midnight = datetime(2026, 10, 18, 0, 0, tzinfo=PARIS)
    state = {"planning": [cycle("Chauffe-eau", 22, 24)]}
    actual = {
        "equipements_reels_horaire": {
            "Chauffe-eau": [segment(iso(22), midnight.isoformat(), 1.13, running=True)]
        }
    }
    suite = {
        "Chauffe-eau": [
            segment(midnight.isoformat(), midnight.replace(hour=3, minute=40).isoformat(), 3.22)
        ]
    }
    timeline = build_timeline(state, actual, 24.0, 10.0, 8.0, Context(zone=PARIS), suite)

    status = timeline.statuses[0]
    assert (status.actual_start_min, status.actual_kwh, status.running) == (1320, 4.35, False)
    bar = next(row for row in timeline.rows if row.device == "Chauffe-eau").actual[0]
    assert (bar.start_hour, bar.end_hour, bar.energy_kwh) == (22.0, 27.6667, 4.35)

    # Sans suite (aucun plan d'aujourd'hui), le cycle reste en cours, comme gardé à minuit.
    timeline = build_timeline(state, actual, 24.0, 10.0, 8.0, Context(zone=PARIS))
    assert (timeline.statuses[0].actual_kwh, timeline.statuses[0].running) == (1.13, True)


def test_today_tells_the_whole_cycle_started_the_day_before() -> None:
    """17/12/2026 : chauffe-eau lancé la veille à 22 h, fini à 0 h 10. La vue Aujourd'hui disait
    « Réel 0h01 → 0h10, 0,11 kWh », comme un nouveau cycle ; la vue Hier, « 22h → 0h10 ». La
    barre part de 0 h, et dit le départ de la veille et l'énergie du cycle entier."""
    yesterday = {
        "equipements_reels_horaire": {
            "Chauffe-eau": [
                segment(
                    datetime(2026, 10, 17, 22, 0, tzinfo=PARIS).isoformat(),
                    datetime(2026, 10, 18, 0, 0, tzinfo=PARIS).isoformat(),
                    1.14,
                    running=True,
                )
            ]
        }
    }
    heads = running_at_midnight(yesterday)
    state = {
        "planning": [cycle("Chauffe-eau", 22, 24)],
        "suite_veille": [{"equipement": "Chauffe-eau", "fin_min": 73, "energie_kwh": 0.9}],
    }
    actual = {"equipements_reels_horaire": {"Chauffe-eau": [segment(iso(0, 1), iso(0, 10), 0.11)]}}

    timeline = build_timeline(
        state, actual, 0.2, 10.0, 8.0, Context(zone=PARIS), previous_day=heads
    )

    bar = next(row for row in timeline.rows if row.device == "Chauffe-eau").actual[0]
    assert (bar.start_hour, bar.end_hour, bar.energy_kwh) == (0.0, 0.1667, 0.11)
    assert (bar.since_hour, bar.whole_kwh) == (22.0, 1.25)
    over = timeline.carried_over[0]
    assert (over.since_min, over.whole_kwh, over.energy_kwh) == (1320, 1.25, 0.11)

    # Sans la vue Hier (rien de gardé), comme avant : la suite seule.
    timeline = build_timeline(state, actual, 0.2, 10.0, 8.0, Context(zone=PARIS))
    bar = next(row for row in timeline.rows if row.device == "Chauffe-eau").actual[0]
    assert (bar.start_hour, bar.since_hour, bar.whole_kwh) == (0.0167, None, None)
    assert timeline.carried_over[0].since_min is None


def unplanned_across_midnight() -> tuple[dict[str, Any], dict[str, Any]]:
    """29/12/2026 : chauffe-eau parti la veille à 22 h sans être au plan (les deux jours)."""
    midnight = datetime(2026, 10, 17, 0, 0, tzinfo=PARIS)
    start = midnight - timedelta(hours=2)
    eve = [segment(start.isoformat(), midnight.isoformat(), 1.317, running=True)]
    return (
        {"equipements_reels_horaire": {"Chauffe-eau": eve}},
        {"equipements_reels_horaire": {"Chauffe-eau": [segment(iso(0, 1), iso(2, 4), 1.591)]}},
    )


def test_the_suite_of_a_cycle_nobody_planned_tells_the_whole_cycle() -> None:
    """La frise disait « 0h01 à 2h04, 1,6 kWh », hors planning, comme un départ du jour."""
    eve, actual = unplanned_across_midnight()
    context = Context(zone=PARIS, appliances=("Chauffe-eau",))
    state: dict[str, Any] = {"planning": []}
    heads = running_at_midnight(eve)

    timeline = build_timeline(state, actual, 7.0, 10.0, 8.0, context, previous_day=heads)
    bar = timeline.rows[0].actual[0]
    assert (bar.start_hour, bar.since_hour, bar.whole_kwh) == (0.0, 22.0, 2.908)
    assert timeline.unplanned == []
    over = timeline.carried_over[0]
    assert (over.since_min, over.end_min, over.whole_kwh) == (1320, 124, 2.908)

    # Le cycle prévu ce soir n'est pas lancé pour autant ; un autre passage de la nuit reste à part.
    state = {"planning": [cycle("Chauffe-eau", 22, 24)]}
    day = actual["equipements_reels_horaire"]["Chauffe-eau"]
    day.append(segment(iso(5), iso(6), 0.8))
    timeline = build_timeline(state, actual, 7.0, 10.0, 8.0, context, previous_day=heads)
    assert timeline.statuses[0].actual_start_min == 5 * 60
    assert [bar.since_hour for bar in timeline.rows[0].actual] == [22.0, None]

    # Fini à minuit pile, puis relancé plus tard : ce n'est plus lui.
    del day[0]
    timeline = build_timeline(state, actual, 7.0, 10.0, 8.0, context, previous_day=heads)
    assert timeline.carried_over == []
    assert timeline.rows[0].actual[0].since_hour is None


def test_yesterday_finishes_a_cycle_nobody_planned() -> None:
    eve, actual = unplanned_across_midnight()
    context = Context(zone=PARIS, appliances=("Chauffe-eau",))
    _, suite = split_carried(actual, [], context, running_at_midnight(eve))

    timeline = build_timeline({"planning": []}, eve, 24.0, 10.0, 8.0, context, suite)
    bar = timeline.rows[0].actual[0]
    assert (bar.start_hour, bar.end_hour, bar.energy_kwh, bar.running) == (
        22.0,
        26.0667,
        2.908,
        False,
    )


def test_a_suite_the_plan_took_for_the_launch_of_the_day_keeps_its_measure() -> None:
    eve, actual = unplanned_across_midnight()
    block = {**cycle("Chauffe-eau", 0, 3), "debut_min": 1, "fin_min": 181}
    block["explication"] = {"raisons": [{"code": "launched"}]}
    timeline = build_timeline(
        {"planning": [block]},
        actual,
        7.0,
        10.0,
        8.0,
        Context(zone=PARIS),
        previous_day=running_at_midnight(eve),
    )
    assert (timeline.statuses[0].actual_start_min, timeline.carried_over) == (1, [])


def test_a_filtration_running_at_midnight_is_not_a_cycle_of_the_day_before() -> None:
    running = {**segment(iso(20), iso(23, 59), 0.6, running=True), "mode": "Éco"}
    assert running_at_midnight({"equipements_reels_horaire": {"Piscine": [running]}}) == {}


def test_several_cycles_of_one_device_share_a_row() -> None:
    """Deux lessives le même jour : une ligne « Lave-linge », une barre par cycle, et chaque
    cycle prévu jugé sur son propre cycle réel."""
    washer = {"equipement": "Lave-linge", "energie_kwh": 1.0, "duree_cycle_min": 90}
    state = {
        "planning": [
            {**washer, "heure_debut": 14, "heure_fin": 16, "debut_min": 840, "fin_min": 930}
            | {"rang": 2, "demande": "app-7"},
            {**washer, "heure_debut": 10, "heure_fin": 12, "debut_min": 600, "fin_min": 690},
        ]
    }
    timeline = build_timeline(state, None, 12.0, 10.0, 8.0, Context(zone=PARIS))
    rows = [row for row in timeline.rows if row.device == "Lave-linge"]
    assert len(rows) == 1
    assert [(bar.start_hour, bar.end_hour) for bar in rows[0].planned] == [(10, 11.5), (14, 15.5)]
    # Chaque barre dit la demande que visent ses actions.
    assert [(bar.cycle, bar.request) for bar in rows[0].planned] == [
        ("Lave-linge", None),
        ("Lave-linge #2", "app-7"),
    ]

    # À 13 h, seul le premier cycle a tourné : il n'est pas compté aussi pour le second.
    planned = [
        {"nom": "Lave-linge", "debut_min": 600, "fin_min": 690, "energie_kwh": 1.0},
        {"nom": "Lave-linge", "debut_min": 840, "fin_min": 930, "energie_kwh": 1.0},
    ]
    actual = {"equipements_reels_horaire": {"Lave-linge": [segment(iso(10, 5), iso(11, 30), 1.0)]}}
    found, _, badge = statuses(planned, actual, 13.0, set(), Context(zone=PARIS))
    assert [(s.status, s.actual_start_min) for s in found] == [("on_time", 605), ("planned", None)]
    assert badge == "on_time"


def cycle(device: str, start: int, end: int, rank: int | None = None) -> dict[str, Any]:
    return {
        "equipement": device,
        "heure_debut": start,
        "heure_fin": end,
        "energie_kwh": 1.0,
        **({"rang": rank} if rank else {}),
    }


LAUNDRY = Context(
    zone=PARIS,
    appliances=("Lave-vaisselle", "Sèche-linge", "Lave-linge", "Chauffe-eau"),
    follows={"Sèche-linge": "Lave-linge"},
)


def test_rows_follow_the_first_start_of_the_day_after_the_batteries() -> None:
    """Demande du 20/11/2026 : les batteries d'abord, puis les équipements dans l'ordre de leur
    premier lancement prévu ou réel ; un équipement qui en suit un autre juste après lui, même
    s'il a tourné plus tôt ; la filtration en dernier."""
    state = {
        "planning": [
            {
                "equipement": "Piscine",
                "segments": [{"heure_debut": 1, "heure_fin": 3, "mode": "eco"}],
            },
            cycle("Sèche-linge", 12, 14),
            cycle("Lave-linge", 10, 12),
            cycle("Chauffe-eau", 13, 15),
            {
                "equipement": "Batterie",
                "mouvements": [{"heure": 11, "action": "charge", "energie_kwh": 0.5}],
            },
        ]
    }
    actual = {
        "heure_maj_iso": iso(9),
        "equipements_reels_horaire": {
            # Réveil de veille à 1 h (pas un cycle), vrai cycle à 5 h.
            "Lave-vaisselle": [segment(iso(1), iso(1, 5), 0.01), segment(iso(5), iso(7), 0.9)],
            # Le sèche-linge a tourné à 2 h : il reste sous le lave-linge.
            "Sèche-linge": [segment(iso(2), iso(4), 1.0)],
        },
    }
    timeline = build_timeline(state, actual, 9.0, 10.0, 8.0, LAUNDRY)

    assert [row.device for row in timeline.rows] == [
        "Batterie",
        "Lave-vaisselle",  # 5 h, mesuré
        "Lave-linge",  # 10 h, prévu
        "Sèche-linge",  # juste après celui qu'il suit
        "Chauffe-eau",  # 13 h
        "Piscine",
    ]
    assert [row.follows for row in timeline.rows] == [None, None, None, "Lave-linge", None, None]


def test_a_dependent_row_without_its_parent_row_is_ordered_like_the_others() -> None:
    state = {"planning": [cycle("Chauffe-eau", 13, 15), cycle("Sèche-linge", 9, 11)]}
    timeline = build_timeline(state, None, 8.0, 10.0, 8.0, LAUNDRY)
    assert [(row.device, row.follows) for row in timeline.rows] == [
        ("Sèche-linge", None),
        ("Chauffe-eau", None),
    ]
    assert timeline.links == []


def test_the_dependency_written_in_the_tasks_orders_the_rows_too() -> None:
    """Maison sans réglage « démarre après » : la dépendance des tâches gardées avec le plan."""
    state = {
        "planning": [
            cycle("Sèche-linge", 12, 14),
            cycle("Chauffe-eau", 11, 12),
            cycle("Lave-linge", 10, 12),
        ],
        "taches_placees": [
            {"summary": "Sèche-linge", "uid": "a", "description": {"depend_de": "Lave-linge"}}
        ],
    }
    timeline = build_timeline(state, None, 8.0, 10.0, 8.0, Context(zone=PARIS))
    assert [row.device for row in timeline.rows] == ["Lave-linge", "Sèche-linge", "Chauffe-eau"]
    assert [
        (link.source, link.target, link.from_hour, link.to_hour, link.started)
        for link in timeline.links
    ] == [("Lave-linge", "Sèche-linge", 12.0, 12.0, False)]


def test_links_pair_the_cycles_of_the_day_in_order() -> None:
    """Journée du 20/11/2026 : deux lessives (3 h et 10 h) et deux séchages (10 h et 12 h 45)
    mesurés, puis une troisième lessive et son séchage prévus. Chaque séchage est relié à la
    première lessive finie avant lui et pas encore prise ; plein s'il est lancé, pointillé
    (``started`` faux) s'il est prévu."""
    state = {
        "planning": [
            {**cycle("Sèche-linge", 19, 21, 3), "demande": "app-2"},
            {**cycle("Lave-linge", 17, 19, 3), "demande": "app-1"},
        ],
        # Demandes faites à 16 h : les activités d'avant ne sont pas leurs cycles.
        "taches_placees": [
            {"summary": "Lave-linge", "uid": "app-1", "rang": 3, "demandee_iso": iso(16)},
            {"summary": "Sèche-linge", "uid": "app-2", "rang": 3, "demandee_iso": iso(16)},
        ],
    }
    actual = {
        "heure_maj_iso": iso(16, 30),
        "equipements_reels_horaire": {
            "Lave-linge": [
                segment(iso(3), iso(4, 15), 0.4),
                segment(iso(6, 50), iso(7), 0.01),  # réveil de veille : pas un cycle
                segment(iso(10, 5), iso(11, 45), 0.4),
            ],
            "Sèche-linge": [
                segment(iso(10), iso(12, 30), 1.0),
                segment(iso(12, 45), iso(15, 30), 1.1),
            ],
        },
    }
    timeline = build_timeline(state, actual, 16.5, 10.0, 8.0, LAUNDRY)

    assert [(link.from_hour, link.to_hour, link.started) for link in timeline.links] == [
        (4.25, 10.0, True),
        (11.75, 12.75, True),
        (19.0, 19.0, False),
    ]
    assert {(link.source, link.target) for link in timeline.links} == {
        ("Lave-linge", "Sèche-linge")
    }


def test_the_next_action_says_which_appliance_its_cycle_waits_for() -> None:
    """21/11/2026 : lave-linge en cours, sèche-linge prévu derrière lui. La carte « Prochaine
    action » proposait « C'est lancé » pour le sèche-linge, qui ne peut pas avoir été lancé."""
    state = {"planning": [cycle("Lave-linge", 10, 12), cycle("Sèche-linge", 12, 14)]}
    running = {
        "heure_maj_iso": iso(10, 15),
        "equipements_reels_horaire": {
            "Lave-linge": [segment(iso(10, 5), iso(10, 15), 0.1, running=True)]
        },
    }
    timeline = build_timeline(state, running, 10.25, 10.0, 8.0, LAUNDRY)

    action = next_action(timeline, {}, datetime.fromisoformat(iso(10, 15)), LAUNDRY)

    assert action is not None
    assert (action.device, action.waits_for) == ("Sèche-linge", "Lave-linge")
    # Lessive finie : le sèche-linge n'attend plus, il peut être déclaré lancé.
    done = {
        "heure_maj_iso": iso(11, 50),
        "equipements_reels_horaire": {"Lave-linge": [segment(iso(10, 5), iso(11, 40), 0.9)]},
    }
    timeline = build_timeline(state, done, 11.83, 10.0, 8.0, LAUNDRY)
    action = next_action(timeline, {}, datetime.fromisoformat(iso(11, 50)), LAUNDRY)
    assert action is not None and (action.device, action.waits_for) == ("Sèche-linge", None)
    # Un cycle qui ne suit rien n'attend personne.
    alone = build_timeline(
        {"planning": [cycle("Lave-linge", 12, 14)]}, None, 10.0, 10.0, 8.0, LAUNDRY
    )
    action = next_action(alone, {}, datetime.fromisoformat(iso(10, 15)), LAUNDRY)
    assert action is not None and action.waits_for is None


def test_a_cycle_started_before_the_other_appliance_has_no_link() -> None:
    """Séchage du linge de la veille à 8 h, lessive à 10 h, séchage à 14 h : seul le second
    séchage suit la lessive."""
    actual = {
        "heure_maj_iso": iso(18),
        "equipements_reels_horaire": {
            "Lave-linge": [segment(iso(10), iso(12), 0.5)],
            "Sèche-linge": [segment(iso(8), iso(9), 1.0), segment(iso(14), iso(16), 1.0)],
        },
    }
    timeline = build_timeline({"planning": []}, actual, 18.0, 10.0, 8.0, LAUNDRY)
    assert [row.device for row in timeline.rows] == ["Lave-linge", "Sèche-linge"]
    assert [(link.from_hour, link.to_hour) for link in timeline.links] == [(12.0, 14.0)]


def test_a_launched_planned_cycle_is_linked_from_its_measured_start() -> None:
    """Lessive prévue à 10 h, lancée à 10 h 20 et finie ; séchage prévu à 13 h, lancé à
    13 h 10 : la liaison va de la fin mesurée au départ mesuré, pleine."""
    state = {"planning": [cycle("Lave-linge", 10, 12), cycle("Sèche-linge", 13, 15)]}
    actual = {
        "heure_maj_iso": iso(13, 30),
        "equipements_reels_horaire": {
            "Lave-linge": [segment(iso(10, 20), iso(12, 15), 0.9)],
            "Sèche-linge": [segment(iso(13, 10), iso(13, 30), 0.2, running=True)],
        },
    }
    timeline = build_timeline(state, actual, 13.5, 10.0, 8.0, LAUNDRY)
    assert [(link.from_hour, link.to_hour, link.started) for link in timeline.links] == [
        (12.25, 13.1667, True)
    ]


def test_the_planned_bar_of_a_launched_cycle_is_the_announced_slot() -> None:
    """25/11/2026 : chauffe-eau annoncé de 0 h à 3 h 57, qui a tourné jusqu'à 4 h 56 ;
    lave-vaisselle annoncé à 2 h, lancé à 2 h 41. Le « prévu » reste l'annonce, pas le bloc
    recalé sur le réel, et le bilan dit le décalage."""
    launched = {"explication": {"raisons": [{"code": "launched"}]}}
    state = {
        "planning": [
            {
                **cycle("Chauffe-eau", 0, 5),
                "debut_min": 0,
                "fin_min": 297,
                "annonce": {"debut_min": 0, "fin_min": 237},
                **launched,
            },
            {
                **cycle("Lave-vaisselle", 2, 5),
                "debut_min": 161,
                "fin_min": 285,
                "annonce": {"debut_min": 120, "fin_min": 244},
                **launched,
            },
            cycle("Lave-linge", 10, 12),
        ]
    }
    actual = {
        "heure_maj_iso": iso(9),
        "equipements_reels_horaire": {
            "Chauffe-eau": [segment(iso(0), iso(4, 56), 1.5)],
            "Lave-vaisselle": [segment(iso(2, 41), iso(4, 45), 1.0)],
        },
    }

    timeline = build_timeline(state, actual, 9.0, 10.0, 8.0, LAUNDRY)

    bars = {row.device: row.planned[0] for row in timeline.rows if row.kind == "cycle"}
    assert (bars["Chauffe-eau"].start_hour, bars["Chauffe-eau"].end_hour) == (0.0, 3.95)
    assert (bars["Lave-vaisselle"].start_hour, round(bars["Lave-vaisselle"].end_hour, 2)) == (
        2.0,
        4.07,
    )
    assert bars["Chauffe-eau"].launched and bars["Lave-vaisselle"].launched
    assert not bars["Lave-linge"].launched
    found = {status.device: status for status in timeline.statuses}
    assert (found["Chauffe-eau"].planned_end_min, found["Chauffe-eau"].status) == (237, "on_time")
    dishwasher = found["Lave-vaisselle"]
    assert (dishwasher.planned_start_min, dishwasher.status, dishwasher.shift_min) == (
        120,
        "shifted",
        41,
    )


def test_a_cycle_launched_early_is_not_counted_again_at_its_announced_hour() -> None:
    """19/12/2026 : second sèche-linge annoncé à 19 h, lancé à 14 h 01 et fini à 16 h 44. La
    consommation prévue le compte à son heure réelle, plus rien le soir."""
    launched = {"explication": {"raisons": [{"code": "launched"}]}, "duree_cycle_min": 155}
    planning = [
        {**cycle("Sèche-linge", 11, 14), "debut_min": 683, "fin_min": 838, **launched},
        {
            **cycle("Sèche-linge", 14, 17),
            "rang": 2,
            "debut_min": 841,
            "fin_min": 1004,
            "annonce": {"debut_min": 1140, "fin_min": 1295},
            **launched,
        },
    ]
    actual = {
        "heure_maj_iso": iso(18, 59),
        "equipements_reels_horaire": {
            "Sèche-linge": [
                segment(iso(11, 23), iso(13, 58), 1.07),
                segment(iso(14, 1), iso(16, 44), 1.13),
            ]
        },
    }

    by_hour = planned_devices_hourly(planning, actual, LAUNDRY)

    assert sorted(by_hour) == [11, 12, 13, 14, 15, 16]
    assert sum(by_hour.values()) == pytest.approx(2.2)
