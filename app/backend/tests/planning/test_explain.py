"""Explications du plan (lot 3.7) : chaque élément du plan de la maison de référence a la sienne,
en français et en anglais ; alternative chiffrée des cycles."""

from dataclasses import replace
from pathlib import Path

import pytest

from tests.v1_oracle import STATES, load, state_named
from wattslot import currency, profiles
from wattslot.languages import LANGUAGES
from wattslot.planning.assemble import configured
from wattslot.planning.engine import Objective, load_kwh, plan_day
from wattslot.planning.explain import catalog, clock, render, solar_percent
from wattslot.planning.inputs import from_v1
from wattslot.planning.plan import Alternative, Explanation, Plan, Reason, RuntimePlan, Slot
from wattslot.planning.problem import from_input

REFERENCE = profiles.load("reference")
IDS = [p.stem for p in STATES]


def test_the_catalogs_have_the_same_texts() -> None:
    assert set(catalog("fr")) == set(catalog("en"))


@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_every_item_of_the_reference_plan_is_explained(path: Path) -> None:
    state, _ = load(path)
    data = configured(from_v1(state), REFERENCE.home, REFERENCE.configuration)

    day = plan_day(from_input(data)).day

    for item in day.items:
        assert item.explanation is not None and item.explanation.reasons, item.device
        texts = {lang: render(item.explanation, lang) for lang in LANGUAGES}
        assert all(texts.values()) and texts["fr"] != texts["en"]
        assert item.justification == texts["fr"]


@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_a_runtime_that_does_not_run_is_not_said_to_be_placed(path: Path) -> None:
    """Filtration à l'arrêt toute la journée : son explication le dit, au lieu de « placé pour
    le coût le plus bas » (constaté le 23/11/2026) ; placée, elle garde l'objectif en tête."""
    state, _ = load(path)
    data = configured(from_v1(state), REFERENCE.home, REFERENCE.configuration)

    day = plan_day(from_input(data)).day

    for item in day.items:
        if not isinstance(item, RuntimePlan) or item.explanation is None:
            continue
        codes = [reason.code for reason in item.explanation.reasons]
        text = render(item.explanation, "fr")
        assert codes[0] == "objective", item.device  # le texte du plan y lit l'objectif du jour
        if any(segment.mode != "off" for segment in item.segments):
            assert "runtime_off" not in codes
            assert text.startswith("Placé pour")
        else:
            assert "runtime_off" in codes or "skipped_full_charge" in codes, item.device
            assert "Placé pour" not in text and text


def test_a_runtime_off_all_day_says_so_in_each_language() -> None:
    objective = Reason(code="objective", params={"objective": "cost"})
    explanation = Explanation(reasons=[objective, Reason(code="runtime_off")])

    assert render(explanation, "fr") == "Aucune heure de marche prévue."
    assert len({render(explanation, lang) for lang in LANGUAGES}) == len(LANGUAGES)


@pytest.mark.parametrize("path", STATES, ids=IDS)
def test_no_alternative_is_better_for_the_cost_objective(path: Path) -> None:
    state, _ = load(path)

    day = plan_day(from_input(from_v1(state)), Objective.COST).day

    for slot in day.items:
        if isinstance(slot, Slot) and slot.explanation and slot.explanation.alternative:
            assert slot.explanation.alternative.cost_eur_delta >= -0.01, slot.device
            assert slot.explanation.alternative.start_min != slot.start_min


def test_a_cycle_explains_its_solar_share_and_its_order() -> None:
    """Raisons fidèles au départ retenu, quel qu'il soit (à coût égal, le solveur peut en
    choisir un autre selon la plateforme)."""
    state, _ = load(STATES[11])  # lave-linge et sèche-linge à placer, journée ensoleillée
    problem = from_input(from_v1(state))

    result = plan_day(problem)

    consumption = load_kwh(problem, result.plan)
    tasks = {t.name: t for t in problem.tasks}
    explained = {
        i.device: i.explanation.reasons
        for i in result.day.items
        if isinstance(i, Slot) and i.explanation is not None and i.device in tasks
    }
    assert len(explained) == 3  # chauffe-eau, lave-linge, sèche-linge
    for name, reasons in explained.items():
        codes = [r.code for r in reasons]
        hourly = tasks[name].hourly_kwh(result.plan.starts[name])
        solar = solar_percent(hourly, problem, consumption)
        assert codes[0] == "objective"
        assert ("solar_share" in codes) == (solar > 0), name
        if solar:
            share = next(r for r in reasons if r.code == "solar_share")
            assert share.params == {"percent": solar}
        assert ("after" in codes) == (tasks[name].depends_on is not None), name


def test_a_launched_cycle_keeps_the_reasons_of_its_placement() -> None:
    """Journée 02, chauffe-eau lancé : sans plan précédent, « Lancé à » seul ; avec les raisons
    de son placement dans le plan précédent, elles suivent le démarrage réel."""
    data = from_v1(load(state_named("today_h12_water_heater"))[0])
    alone = plan_day(from_input(data)).day
    planned = (
        Reason(code="solar_share", params={"percent": 80}),
        Reason(code="cheap_hours", params={"price": 0.138}),
    )
    kept = plan_day(from_input(replace(data, planned_reasons={"Chauffe-eau": planned}))).day

    def reasons(day: Plan) -> list[str]:
        slot = next(i for i in day.items if isinstance(i, Slot) and i.device == "Chauffe-eau")
        assert slot.explanation is not None
        return [r.code for r in slot.explanation.reasons]

    assert reasons(alone) == ["launched"]
    assert reasons(kept) == ["launched", "solar_share", "cheap_hours"]
    slot = next(i for i in kept.items if isinstance(i, Slot) and i.device == "Chauffe-eau")
    assert slot.justification is not None
    assert slot.justification.startswith("Démarrage constaté à ")
    assert "80 % de son énergie vient du surplus solaire." in slot.justification


def test_rendering_in_each_language() -> None:
    explanation = Explanation(
        reasons=[
            Reason(code="objective", params={"objective": "cost"}),
            Reason(code="cheap_hours", params={"price": 0.138252}),
        ],
        alternative=Alternative(start_min=600, cost_eur_delta=0.18, import_kwh_delta=0.6),
    )

    assert render(explanation, "fr") == (
        "Placé pour le coût le plus bas. Aux heures les moins chères (0,138\u00a0€/kWh). "
        "Autre départ possible à 10h : +0,18\u00a0€ et +0,6 kWh soutirés par rapport à ce plan."
    )
    assert render(explanation, "en").endswith(
        "+0.18\u00a0€ and +0.6 kWh imported compared with this plan."
    )


def test_the_hours_are_written_as_on_the_screen_of_each_language() -> None:
    """« Start seen at 10h00 » et « Starting at 16h » se lisaient dans un écran anglais dont
    toutes les autres heures étaient en « 10:00 » (constaté le 02/12/2026)."""
    explanation = Explanation(
        reasons=[Reason(code="launched", params={"time": "10h05"})],
        alternative=Alternative(start_min=960, cost_eur_delta=0.001, import_kwh_delta=0.0),
    )

    french = render(explanation, "fr")
    assert "10h05" in french and "16h " in french
    for lang in LANGUAGES:
        if lang != "fr":
            text = render(explanation, lang)
            assert "10:05" in text and "16:00" in text, lang
            assert "10h05" not in text and "16h" not in text, lang
    assert clock(25 * 60 + 20, "fr") == "1h20" and clock(25 * 60 + 20, "en") == "1:20"
    # Une heure gardée sous une autre forme est rendue telle quelle.
    odd = Explanation(reasons=[Reason(code="launched", params={"time": "midi"})])
    assert "midi" in render(odd, "en")


def test_a_round_start_seen_is_written_like_the_other_french_hours() -> None:
    """« Démarrage constaté à 10h00 » se lisait à côté de « 10h-11h53 » (constaté le
    02/12/2026) ; l'heure gardée dans un plan déjà écrit, « 09h05 », perd aussi son zéro."""
    round_hour = Explanation(reasons=[Reason(code="launched", params={"time": "10h00"})])
    assert "constaté à 10h :" in render(round_hour, "fr")
    assert "10:00" in render(round_hour, "en")
    padded = Explanation(reasons=[Reason(code="launched", params={"time": "09h05"})])
    assert "constaté à 9h05 :" in render(padded, "fr")


def test_the_french_hours_of_the_day_have_no_space_before_the_h() -> None:
    """« de 0 h à 24 h » et « vers 14 h » se lisaient à côté de « 10h-11h53 » et de la frise
    en « 15h » (constaté le 02/12/2026). Les durées gardent leur espace : « 3 h »."""
    french = catalog("fr")
    for key in (
        "reason.deadline",
        "reason.finish_before",
        "reason.finish_late",
        "reason.self_consumption_mode",
        "recommendation.battery",
        "recommendation.balance_rest",
        "problem.hour",
    ):
        assert "{hour}h" in french[key] or "{start}h à {end}h" in french[key], key
        assert "} h" not in french[key], key
    assert "{hours} h" in french["reason.minimum_hours"]


def test_the_spanish_hours_of_the_day_are_written_as_on_the_screen() -> None:
    """« antes de las 18 h » restait dans le texte espagnol du plan, dans un écran en « 18:00 »
    (constaté le 02/12/2026). Les durées gardent « 3 h »."""
    spanish = catalog("es")
    for key in (
        "reason.deadline",
        "reason.finish_before",
        "reason.finish_late",
        "recommendation.battery",
        "recommendation.balance_rest",
    ):
        assert "las {hour}:00" in spanish[key], key
    assert "de las {start}:00 a las {end}:00" in spanish["reason.self_consumption_mode"]
    assert "{hours} h" in spanish["reason.minimum_hours"]


def test_the_round_hours_of_the_english_text_are_written_as_on_the_screen() -> None:
    """« from 0h to 24h », « before 18h » et « ≥15h » restaient dans le texte anglais du plan
    (constaté le 02/12/2026)."""
    explanation = Explanation(
        reasons=[
            Reason(code="self_consumption_mode", params={"start": 0, "end": 24}),
            Reason(code="finish_before", params={"hour": 18}),
            Reason(code="constraints", params={"constraints": "≥15h, 22h-7h"}),
        ]
    )

    english = render(explanation, "en")
    assert "from 0:00 to 24:00" in english and "before 18:00" in english
    assert "≥15:00, 22:00-7:00" in english
    french = render(explanation, "fr")
    assert "≥15h, 22h-7h" in french and "de 0h à 24h" in french
    for lang in LANGUAGES:
        if lang != "fr":
            assert "15h" not in render(explanation, lang), lang
    assert "around 14:00" in catalog("en")["recommendation.battery"].format(
        start=1, top=5, hour=14, end=1
    )


def test_rendering_in_the_currency_of_the_home() -> None:
    """Devise de la maison (lot 7.3) : symbole et place selon la langue, sans conversion."""
    explanation = Explanation(
        reasons=[Reason(code="cheap_hours", params={"price": 0.138252})],
        alternative=Alternative(start_min=600, cost_eur_delta=-0.18, import_kwh_delta=0.6),
    )
    currency.use_saved("USD")
    try:
        assert render(explanation, "en") == (
            "At the cheapest hours ($0.138/kWh). Other possible start at 10:00: \u2212$0.18 and "
            "+0.6 kWh imported compared with this plan."
        )
        assert "(0,138\u00a0$/kWh)" in render(explanation, "fr")
        currency.use_saved("CHF")
        assert "\u22120,18\u00a0CHF" in render(explanation, "de")
    finally:
        currency.use_saved(None)
    same = Alternative(start_min=600, cost_eur_delta=0.001, import_kwh_delta=0.0)
    assert "aussi bon" in render(explanation.model_copy(update={"alternative": same}), "fr")
    with pytest.raises(KeyError):
        render(Explanation(reasons=[Reason(code="unknown")]), "fr")


def test_the_far_horizon_days_are_not_explained() -> None:
    state, _ = load(STATES[11])

    day = plan_day(from_input(from_v1(state)), explained=False).day

    assert all(item.explanation is None for item in day.items)


def test_the_hours_after_midnight_of_a_night_cycle_are_not_solar() -> None:
    """Chauffe-eau de 22 h à 1 h 15 : rien ne vient du soleil. Les heures d'après minuit (24,
    25), absentes de la consommation du jour, passaient pour couvertes en entier."""
    state, _ = load(STATES[11])
    problem = from_input(from_v1(state))
    consumption = load_kwh(problem, plan_day(problem).plan)
    assert problem.net_kwh[22] <= 0 and problem.net_kwh[23] <= 0  # la nuit : aucun surplus

    night_cycle = {22: 0.8, 23: 0.8, 24: 0.6, 25: 0.2}

    assert solar_percent(night_cycle, problem, consumption) == 0
