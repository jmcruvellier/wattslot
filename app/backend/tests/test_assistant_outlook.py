"""La journée prévue jointe à une question sur aujourd'hui ou demain, pour tout fournisseur."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast
from zoneinfo import ZoneInfo

import pytest

from wattslot.assistant.context import ScreenContext
from wattslot.assistant.facts import said
from wattslot.assistant.outlook import WORDS, day_asked, outlook
from wattslot.assistant.tools import _plain
from wattslot.languages import LANGUAGES, Language

TODAY = date(2026, 12, 28)
TOMORROW = TODAY + timedelta(days=1)
PARIS = ZoneInfo("Europe/Paris")


def _asked(text: str, lang: Language = "fr", looked: date | None = TODAY) -> date | None:
    state = SimpleNamespace(raw=SimpleNamespace(zone=PARIS))
    own = said(state, text, [], TODAY, lang)
    return day_asked(
        _plain(text),
        ScreenContext(screen="day", day=looked) if looked else None,
        TODAY,
        lang,
        says_today=own.span == (TODAY, TODAY),
        planned_figure=own.other and bool(own.topics & {"cost", "energy"}),
    )


@pytest.mark.parametrize(
    ("lang", "weather", "cost", "tomorrow", "after"),
    [
        (
            "fr",
            "Quel temps et quel soleil aujourd'hui ?",
            "Combien va coûter la journée ?",
            "et demain?",
            "Et après-demain ?",
        ),
        (
            "en",
            "What will the weather and the sun be like today?",
            "How much will the day cost?",
            "And tomorrow?",
            "And the day after tomorrow?",
        ),
        (
            "de",
            "Wie werden Wetter und Sonne heute?",
            "Was wird der Tag kosten?",
            "Und morgen?",
            "Und übermorgen?",
        ),
        (
            "es",
            "¿Qué tiempo y cuánto sol habrá hoy?",
            "¿Cuánto costará el día?",
            "¿Y mañana?",
            "¿Y pasado mañana?",
        ),
        (
            "it",
            "Che tempo e quanto sole oggi?",
            "Quanto costerà la giornata?",
            "E domani?",
            "E dopodomani?",
        ),
        (
            "nl",
            "Hoe worden het weer en de zon vandaag?",
            "Hoeveel gaat de dag kosten?",
            "En morgen?",
            "En overmorgen?",
        ),
    ],
)
def test_the_day_asked(lang: Language, weather: str, cost: str, tomorrow: str, after: str) -> None:
    assert _asked(weather, lang) == TODAY
    assert _asked(cost, lang) == TODAY
    assert _asked(cost, lang, looked=TOMORROW) == TOMORROW  # la même question, sur l'autre jour
    assert _asked(tomorrow, lang) == TOMORROW
    assert _asked(after, lang) is None  # l'affaire des outils


def test_a_measured_figure_and_another_day_are_not_an_outlook() -> None:
    for text in (
        "Combien ai-je dépensé aujourd'hui ?",
        "Combien de cycles ce mois-ci ?",
        "Quel temps fera-t-il ces prochains jours ?",
        "Combien va coûter la journée ?",
    ):
        assert _asked(text, looked=TODAY - timedelta(days=9)) is None, text


def _view(day: date) -> Any:
    bar = SimpleNamespace(start_hour=10.0, end_hour=12.5, launched=False, carried=False)
    hour = SimpleNamespace(consumption_kwh=0.5, consumption_actual_kwh=None)
    return SimpleNamespace(
        day=day,
        solar=True,
        indicators=SimpleNamespace(cost_eur=1.436),
        weather=SimpleNamespace(quality="sunny", sky=None),
        summary=SimpleNamespace(
            consumption_kwh=None,
            production_kwh=6.037,
            grid_import_kwh=5.265,
            soc_max_percent=70.0,
            soc_max_hour=15,
            soc_end_percent=12.0,
        ),
        hours=[hour] * 24,
        battery_capacity_kwh=5.12,
        timeline=SimpleNamespace(
            rows=[
                SimpleNamespace(device="Batterie", kind="battery", planned=[bar]),
                SimpleNamespace(device="Lave-linge", kind="cycle", planned=[bar]),
            ]
        ),
    )


def _text(
    monkeypatch: pytest.MonkeyPatch,
    view: Any,
    day: date,
    lang: Language = "fr",
    cyclic: tuple[str, ...] = (),
) -> str:
    async def day_view_of(*_: Any) -> Any:
        return view

    monkeypatch.setattr("wattslot.views.routes.day_view_of", day_view_of)
    contract = SimpleNamespace(subscription_eur=lambda day: 0.5)
    monkeypatch.setattr("wattslot.configuration.load", lambda graph: None)
    monkeypatch.setattr("wattslot.configuration.tariff_of", lambda saved: contract)
    state = cast(Any, SimpleNamespace(raw=SimpleNamespace(zone=PARIS), graph=None))
    found = asyncio.run(outlook(state, day, lang, cyclic))
    return found.text if found else ""


def test_tomorrow_is_said_computed_with_its_figures(monkeypatch: pytest.MonkeyPatch) -> None:
    """28/12/2026 : « Le plan n'est pas encore calculé pour demain », affiché à côté."""
    day = datetime.now(UTC).astimezone(PARIS).date() + timedelta(days=1)
    text = _text(monkeypatch, _view(day), day)
    assert "pour demain" in text and "déjà calculé" in text
    assert "coût de la journée 1,44\u00a0€ (dont abonnement 0,50\u00a0€)" in text
    assert "journée ensoleillée" in text
    assert "production solaire 6,04" in text and "consommation 12,00" in text
    assert "Lave-linge 10:00-12:30" in text and "Batterie 10:00" not in text
    assert "prévisions, pas des mesures" in text and "cycles encore prévus" not in text
    text = _text(monkeypatch, _view(day), day, cyclic=("Lave-linge", "Chauffe-eau"))
    assert "cycles encore prévus pour Lave-linge : 1" in text
    assert "cycles encore prévus pour Chauffe-eau : 0" in text
    for lang in ("en", "de", "es", "it", "nl"):
        assert "{" not in _text(monkeypatch, _view(day), day, lang, ("X",))


def test_a_day_without_a_plan_is_left_to_the_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    day = datetime.now(UTC).astimezone(PARIS).date() + timedelta(days=1)
    assert _text(monkeypatch, None, day) == ""
    # Une vue restée sur l'autre jour, au passage de minuit, n'est pas donnée pour demain.
    assert _text(monkeypatch, _view(day - timedelta(days=1)), day) == ""


def test_the_words_exist_in_every_language() -> None:
    assert set(WORDS) == set(LANGUAGES)
