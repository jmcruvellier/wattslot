"""Fusion passé/futur et bascule de minuit : la réécriture donne les mêmes résultats que la v1."""

import itertools
import random
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from tests.v1_oracle import v1
from wattslot.planning.cycles import Segment
from wattslot.planning.merge import keep_announced, merge_plans
from wattslot.planning.rollover import next_rollover, seconds_until

DAY = date(2026, 10, 13)
NAMES = ["Chauffe-eau", "Lave-linge", "Sèche-linge", "Lave-vaisselle"]
PARIS = ZoneInfo("Europe/Paris")


def hourly(rng: random.Random) -> dict[int, float]:
    return {h: rng.uniform(-2, 2) for h in range(24) if rng.random() < 0.8}


def battery(rng: random.Random) -> dict[str, Any]:
    movements = [
        {"heure": h, "action": rng.choice(["charge", "decharge"]), "energie_kwh": rng.uniform(0, 1)}
        for h in range(24)
        if rng.random() < 0.4
    ]
    item: dict[str, Any] = {
        "equipement": "Batterie",
        "mouvements": movements,
        "soc_horaire_kwh": {h: rng.uniform(0, 5) for h in range(24) if rng.random() < 0.9},
        "priorite": 2,
    }
    for key in ("soc_initial_kwh", "soc_final_kwh"):
        if rng.random() < 0.8:
            item[key] = rng.uniform(0, 5)
    return item


def pool(rng: random.Random) -> dict[str, Any]:
    cuts = sorted(rng.sample(range(1, 24), rng.randint(0, 5)))
    bounds = [0, *cuts, 24]
    segments = [
        {"heure_debut": a, "heure_fin": b, "mode": rng.choice(["off", "silence", "eco"])}
        for a, b in itertools.pairwise(bounds)
    ]
    return {"equipement": "Piscine (filtration)", "segments": segments, "priorite": 4}


def plan(rng: random.Random, day: date) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    if rng.random() < 0.9:
        items.append(battery(rng))
    if rng.random() < 0.9:
        items.append(pool(rng))
    for name in NAMES:
        if rng.random() < 0.5:
            start = rng.randint(0, 22)
            items.append(
                {
                    "equipement": name,
                    "heure_debut": start,
                    "heure_fin": start + 2,
                    "energie_kwh": rng.uniform(0.2, 2),
                }
            )
    warnings = [
        rng.choice([{"code": "a", "params": {"x": 1}}, {"code": "b", "params": {}}, "texte"])
        for _ in range(rng.randint(0, 3))
    ]
    result: dict[str, Any] = {
        "date_cible": day,
        "planning": items,
        "avertissements": warnings,
        "avertissements_prevision": warnings[:1],
        "taches_placees": [
            {"summary": n, "due": rng.choice([day.isoformat(), "2026-10-20"])}
            for n in NAMES
            if rng.random() < 0.3
        ],
        "taches_en_attente": [{"summary": n} for n in NAMES if rng.random() < 0.3],
    }
    for field in ("surplus_horaire", "net_horaire_signe", "residu_reseau_horaire"):
        result[field] = hourly(rng)
    return result


def real(rng: random.Random) -> dict[str, list[dict[str, Any]]]:
    found: dict[str, list[dict[str, Any]]] = {}
    for name in NAMES:
        if rng.random() < 0.3:
            start = datetime(2026, 10, 13, rng.randint(0, 20), tzinfo=PARIS)
            found[name] = [
                {
                    "debut_iso": start.isoformat(),
                    "fin_iso": (start + timedelta(minutes=90)).isoformat(),
                    "energie_kwh": rng.uniform(0, 2),
                    "en_cours": False,
                }
            ]
    return found


def segments(raw: dict[str, list[dict[str, Any]]]) -> dict[str, list[Segment]]:
    return {
        name: [
            Segment(
                datetime.fromisoformat(s["debut_iso"]),
                datetime.fromisoformat(s["fin_iso"]),
                s["energie_kwh"],
                s["en_cours"],
            )
            for s in segs
        ]
        for name, segs in raw.items()
    }


def by_name(merged: dict[str, Any]) -> dict[str, Any]:
    return {**merged, "planning": sorted(merged["planning"], key=lambda i: i["equipement"])}


@pytest.mark.parametrize("seed", range(400))
def test_merge_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    new = plan(rng, DAY)
    old = rng.choice([None, plan(rng, DAY), plan(rng, DAY), plan(rng, DAY - timedelta(days=1))])
    first_hour = rng.randint(0, 23)
    raw = real(rng) if rng.random() < 0.7 else {}

    expected = v1("fusion_planning.fusionner_etats", new, old, first_hour, raw)
    actual = merge_plans(new, old, first_hour, segments(raw))
    # Écart à la v1 : l'échange prévu de l'heure du calcul reste celui du plan précédent.
    kept = (old or {}).get("residu_reseau_horaire", {})
    if old and old["date_cible"] == new["date_cible"] and first_hour in kept:
        expected["residu_reseau_horaire"][first_hour] = kept[first_hour]
    # Écart à la v1 : un bloc encore à venir que le nouveau calcul ne place plus n'est pas gardé.
    placed = {item["equipement"] for item in new.get("planning", [])}
    expected["planning"] = [
        item
        for item in expected["planning"]
        if item["equipement"] in placed
        or "heure_debut" not in item
        or item["heure_debut"] <= first_hour
    ]

    assert by_name(actual) == by_name(expected)


def test_the_planned_exchange_of_the_hour_being_computed_is_kept() -> None:
    """Calcul de 10 h 59 : il compte pour 10 h la prévision de l'heure entière (0,8 kWh de
    surplus) moins la charge mesurée de la batterie (0,28 kWh), soit 0,52 kWh d'injection que
    le plan de 9 h 59 (tout le surplus dans la batterie) n'a jamais prévue."""
    old = {
        "date_cible": DAY,
        "residu_reseau_horaire": {9: -0.3, 10: 0.0, 11: 0.0},
        "residu_reseau_par_phase": {1: {9: -0.3, 10: 0.0, 11: 0.0}},
    }
    new = {
        "date_cible": DAY,
        "residu_reseau_horaire": {10: 0.52, 11: 0.1},
        "residu_reseau_par_phase": {1: {10: 0.52, 11: 0.1}},
    }

    merged = merge_plans(new, old, 10)

    assert merged["residu_reseau_horaire"] == {9: -0.3, 10: 0.0, 11: 0.1}
    assert merged["residu_reseau_par_phase"] == {1: {9: -0.3, 10: 0.0, 11: 0.1}}


def test_the_planned_exchange_of_the_first_computation_of_the_day_is_the_new_one() -> None:
    """Pas de plan précédent pour cette heure (redémarrage, premier calcul) : celui du calcul."""
    old = {"date_cible": DAY, "residu_reseau_horaire": {}}
    new = {"date_cible": DAY, "residu_reseau_horaire": {10: 0.52, 11: 0.1}}

    assert merge_plans(new, old, 10)["residu_reseau_horaire"] == {10: 0.52, 11: 0.1}


def test_a_block_to_come_that_the_new_plan_no_longer_places_is_dropped() -> None:
    """20/11/2026 : le calcul de 8 h ne place plus le sèche-linge (avertissement « non
    placé »), mais son bloc de 11 h du plan précédent restait affiché, et « Prochaine action »
    demandait encore de le lancer à 11 h."""
    dryer = {"equipement": "Sèche Linge", "heure_debut": 11, "heure_fin": 15, "energie_kwh": 1.5}
    washer = {"equipement": "Lave Linge", "heure_debut": 3, "heure_fin": 5, "energie_kwh": 0.4}
    started = {"equipement": "Chauffe-Eau", "heure_debut": 8, "heure_fin": 11, "energie_kwh": 2.0}
    old = {"date_cible": DAY, "planning": [dryer, washer, started]}
    waiting = [{"summary": item["equipement"]} for item in (dryer, washer, started)]
    new = {"date_cible": DAY, "planning": [], "taches_en_attente": waiting}

    merged = merge_plans(new, old, 8)

    # Le passé et le cycle parti dans l'heure du calcul restent ; le bloc à venir, non.
    assert sorted(i["equipement"] for i in merged["planning"]) == ["Chauffe-Eau", "Lave Linge"]


def test_the_old_block_of_a_task_moved_to_another_day_is_dropped() -> None:
    """09/12/2026 : « Chauffe-Eau #2 », prévu à 9 h, puis affecté au lendemain, restait gelé à
    9 h dans le plan de 9 h 31, à côté du premier chauffe-eau du jour."""
    first = {"equipement": "Chauffe-Eau", "heure_debut": 0, "heure_fin": 3, "energie_kwh": 2.4}
    second = {
        "equipement": "Chauffe-Eau",
        "rang": 2,
        "heure_debut": 9,
        "heure_fin": 12,
        "energie_kwh": 2.4,
    }
    old = {"date_cible": DAY, "planning": [first, second]}
    waiting = [{"summary": "Chauffe-Eau"}, {"summary": "Chauffe-Eau", "rang": 2}]
    new = {"date_cible": DAY, "planning": [], "taches_en_attente": waiting}

    kept = merge_plans(new, old, 9)
    moved = merge_plans(new, old, 9, elsewhere=frozenset({"Chauffe-Eau #2"}))

    assert len(kept["planning"]) == 2  # sans affectation connue : gelé, comme avant
    assert [i.get("rang") for i in moved["planning"]] == [None]


def test_an_old_warning_about_a_device_now_placed_is_dropped() -> None:
    missing = {"code": "profil_indisponible_attente", "params": {"equipement": "Chauffe-Eau"}}
    other = {"code": "profil_indisponible_attente", "params": {"equipement": "Lave Linge"}}
    old = {"date_cible": DAY, "planning": [], "avertissements": [missing, other, "texte"]}
    heater = {"equipement": "Chauffe-Eau", "heure_debut": 3, "heure_fin": 6, "energie_kwh": 1.7}
    new = {"date_cible": DAY, "planning": [heater], "avertissements": []}

    merged = merge_plans(new, old, 2)

    # Le chauffe-eau est placé : son ancien avertissement est périmé ; les autres restent.
    assert merged["avertissements"] == [other, "texte"]


def test_an_old_warning_about_a_request_since_cancelled_is_dropped() -> None:
    """22/11/2026 : demande du lave-vaisselle annulée après un calcul qui l'avait signalée
    (« ne sera pas terminé avant 13h »). L'avertissement restait affiché jusqu'à minuit."""
    late = {
        "code": "heure_limite_depassee",
        "params": {"equipement": "Lave-vaisselle", "heure_limite": 13, "fin_min": 2},
    }
    waiting = {"code": "heures_insuffisantes_attente", "params": {"equipement": "Lave-linge"}}
    pool = {"code": "duree_minimale_non_tenue", "params": {"equipement": "Piscine (filtration)"}}
    old = {
        "date_cible": DAY,
        "planning": [],
        "avertissements": [late, waiting, pool, "texte"],
        "taches_placees": [{"summary": "Lave-vaisselle", "due": DAY.isoformat()}],
        "taches_en_attente": [{"summary": "Lave-linge"}],
    }
    new = {
        "date_cible": DAY,
        "planning": [],
        "avertissements": [],
        "taches_en_attente": [{"summary": "Lave-linge"}],
    }

    merged = merge_plans(new, old, 13)

    # Le lave-vaisselle n'est plus demandé : son avertissement part. Celui du lave-linge,
    # toujours demandé, et celui d'un élément sans tâche restent.
    assert merged["avertissements"] == [waiting, pool, "texte"]


@pytest.mark.parametrize("seed", range(300))
def test_rollover_same_as_v1(seed: int) -> None:
    rng = random.Random(seed)
    now = datetime(2026, 1, 1, tzinfo=UTC) + timedelta(seconds=rng.randint(0, 366 * 86_400))
    if rng.random() < 0.2:  # autour des changements d'heure et de minuit
        now = rng.choice(
            [
                datetime(2026, 3, 28, 23, 0, 30, tzinfo=UTC),
                datetime(2026, 10, 24, 22, 0, 59, tzinfo=UTC),
            ]
        )

    expected = v1("bascule_jour.prochaine_bascule", now)
    actual = next_rollover(now, PARIS)

    assert actual == expected
    assert seconds_until(actual, now) == v1("bascule_jour.secondes_avant", expected, now)


def test_a_runtime_that_ran_this_morning_is_not_said_off_all_day() -> None:
    """Le calcul du soir ne voit plus d'heure à faire tourner (« à l'arrêt toute la journée »),
    mais la journée garde l'heure du matin : l'explication ne le dit plus (23/11/2026)."""
    from wattslot.planning.merge import _merge_pool

    objective = {"code": "objective", "params": {"objective": "cost"}}
    off = {"raisons": [objective, {"code": "runtime_off", "params": {}}]}
    placed = {"raisons": [objective, {"code": "minimum_hours", "params": {"hours": 1}}]}
    morning = [
        {"heure_debut": 0, "heure_fin": 9, "mode": "off"},
        {"heure_debut": 9, "heure_fin": 10, "mode": "boost"},
        {"heure_debut": 10, "heure_fin": 24, "mode": "off"},
    ]
    evening = [{"heure_debut": 0, "heure_fin": 24, "mode": "off"}]
    new = {"equipement": "Piscine", "segments": evening, "explication": off}

    kept = _merge_pool(
        {"equipement": "Piscine", "segments": morning, "explication": placed}, new, 19
    )
    without = _merge_pool(
        {"equipement": "Piscine", "segments": morning, "explication": off}, new, 19
    )
    still_off = _merge_pool(
        {"equipement": "Piscine", "segments": evening, "explication": off}, new, 19
    )

    assert kept is not None and kept["explication"] == placed
    assert without is not None and without["explication"]["raisons"] == [objective]
    assert still_off is not None and still_off["explication"] == off


def test_a_launched_cycle_keeps_the_slot_announced_before_its_launch() -> None:
    """25/11/2026 : le bloc d'un cycle lancé est recalé sur le réel, et le « prévu » de la frise
    le suivait. Il garde le créneau annoncé par le plan d'avant, de calcul en calcul."""
    launched = {"explication": {"raisons": [{"code": "launched", "params": {"time": "02h11"}}]}}
    before = [
        {"equipement": "Lave-vaisselle", "heure_debut": 2, "heure_fin": 5, "duree_cycle_min": 124},
        {"equipement": "Chauffe-eau", "heure_debut": 0, "heure_fin": 4, "fin_min": 237},
        {"equipement": "Lave-linge", "heure_debut": 10, "heure_fin": 12},
        {"equipement": "Sèche-linge", "heure_debut": 9, "heure_fin": 11, **launched},
    ]
    planning = [
        {"equipement": "Lave-vaisselle", "heure_debut": 2, "debut_min": 131, "fin_min": 255}
        | launched,
        {"equipement": "Chauffe-eau", "heure_debut": 0, "debut_min": 0, "fin_min": 297} | launched,
        {"equipement": "Lave-linge", "heure_debut": 11, "heure_fin": 13},  # pas lancé : déplacé
        {"equipement": "Sèche-linge", "heure_debut": 9, "heure_fin": 11, **launched},
        {"equipement": "Piscine", "heure_debut": 8, "heure_fin": 9, **launched},  # sans plan avant
    ]

    first = keep_announced(planning, before)

    assert [item.get("annonce") for item in first] == [
        {"debut_min": 120, "fin_min": 244},
        {"debut_min": 0, "fin_min": 237},
        None,
        None,  # déjà lancé dans le plan d'avant, sans annonce (plan d'une version précédente)
        None,
    ]
    assert "annonce" not in planning[0]  # les blocs reçus ne sont pas modifiés
    # Calcul suivant : la fin du bloc a encore suivi le cycle, l'annonce ne bouge pas.
    later = [{**planning[1], "fin_min": 310}, {**planning[0]}]
    again = keep_announced(later, first)
    assert [item["annonce"] for item in again] == [
        {"debut_min": 0, "fin_min": 237},
        {"debut_min": 120, "fin_min": 244},
    ]
    assert keep_announced(planning, None) == planning
