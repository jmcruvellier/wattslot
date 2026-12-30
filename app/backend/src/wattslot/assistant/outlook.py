"""Journée d'aujourd'hui ou de demain jointe à une question sur elle : coût, temps, production,
batterie et appareils prévus, tels que Planning les montre.

Constaté le 28/12/2026 : à « Quel temps et quel soleil aujourd'hui ? », puis « et demain ? », un
modèle a répondu « aucune donnée de météo » et « le plan n'est pas encore calculé », sans appeler
d'outil, alors que les deux étaient à l'écran. Comme les chiffres du passé (``facts``), ceux-ci
sont donc écrits devant la question. Un jour sans plan n'est pas joint : les outils le disent.
"""

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from wattslot import configuration
from wattslot.assistant.context import ScreenContext
from wattslot.assistant.tools import WEATHER, _battery_day, _sky, clock, cost_text
from wattslot.languages import Language, energy_text
from wattslot.planning.explain import catalog
from wattslot.planning.warning_texts import long_date


@dataclass(frozen=True)
class Words:
    """Sur un texte sans accents, sans majuscules et sans tirets, comme ``words.py``."""

    tomorrow: str  # jamais « après-demain » ni « le matin »
    weather: str
    that_day: str  # la journée regardée


WORDS: dict[Language, Words] = {
    "fr": Words(
        tomorrow=r"(?<!apres )demain",
        weather=r"quel temps|meteo|soleil|ensoleill\w*|pluie|pleuv\w*|pleut|temperatures?",
        that_day=r"la journee|ce jour la",
    ),
    "en": Words(
        tomorrow=r"(?<!day after )tomorrow",
        weather=r"weather|sun|sunny|sunshine|rain\w*|temperatures?",
        that_day=r"the day|that day",
    ),
    "de": Words(
        tomorrow=r"(?<!heute )(?<!am )(?<!guten )(?<!jeden )morgen",
        weather=r"wetter|sonne|sonnig\w*|regen|regnet|temperatur\w*",
        that_day=r"der tag|diesem tag",
    ),
    "es": Words(
        tomorrow=r"(?<!pasado )(?<!la )(?<!esta )(?<!cada )manana",
        weather=r"que tiempo|clima|sol|soleado|lluvia|llov\w*|llover\w*|temperaturas?",
        that_day=r"el dia|ese dia",
    ),
    "it": Words(
        tomorrow=r"(?<!dopo )domani",
        weather=r"che tempo|meteo|sole|soleggiat\w*|pioggia|piov\w*|temperatur\w*",
        that_day=r"la giornata|quel giorno",
    ),
    "nl": Words(
        tomorrow=r"(?<!goede )(?<!elke )(?<!over )morgen",
        weather=r"weer|zon|zonnig\w*|zonneschijn|regen\w*|temperatu\w+",
        that_day=r"de dag|die dag",
    ),
}


@dataclass(frozen=True)
class Outlook:
    head: str
    items: list[tuple[str, str]]  # (cost, weather, production…, phrase)
    rule: str

    @property
    def text(self) -> str:
        """Joint à la question, quand un modèle y répond."""
        return f"{self.head} {' ; '.join(value for _, value in self.items)}. {self.rule}"


def _has(pattern: str, text: str) -> bool:
    return re.search(rf"\b(?:{pattern})\b", text) is not None


def day_asked(
    plain: str,
    screen: ScreenContext | None,
    today: date,
    lang: Language,
    says_today: bool,
    planned_figure: bool,
) -> date | None:
    """Le jour, aujourd'hui ou demain, dont la question demande le plan ou le temps.
    ``planned_figure`` : elle demande un coût ou une énergie à venir."""
    words = WORDS[lang]
    tomorrow = today + timedelta(days=1)
    if _has(words.tomorrow, plain):
        return tomorrow
    looked = screen.day if screen is not None and screen.screen == "day" else None
    that_day = _has(words.that_day, plain) and not says_today
    if that_day and looked == tomorrow:
        return tomorrow
    if (says_today or (that_day and looked in (None, today))) and (
        planned_figure or _has(words.weather, plain)
    ):
        return today
    return None


def _weather(view: Any, lang: str) -> str:
    sky = _sky(view.weather.sky, lang).get("sky", {})
    parts = [
        # Le ciel de HA, à défaut la qualité tirée de la prévision solaire : pas les deux.
        sky.get("condition") or (WEATHER[lang].get(view.weather.quality) if view.solar else None),
        sky.get("temperature"),
        sky.get("precipitation"),
    ]
    return ", ".join(part for part in parts if part)


def _planned(view: Any, after: float) -> list[str]:
    """Appareils encore à venir : « Lave-linge 10:00-12:00 »."""
    return [
        f"{row.device} {clock(bar.start_hour)}-{clock(bar.end_hour)}"
        for row in view.timeline.rows
        if row.kind != "battery"
        for bar in row.planned
        if not bar.launched and not bar.carried and bar.start_hour >= after
    ]


async def outlook(
    state: Any, day: date, lang: Language, cyclic: Sequence[str] = ()
) -> Outlook | None:
    """``cyclic`` : appareils dont la question demande les cycles, comptés en premier."""
    from wattslot.views.routes import day_view_of

    now = datetime.now(UTC).astimezone(state.raw.zone)
    name: Literal["today", "tomorrow"] = "today" if day == now.date() else "tomorrow"
    view = await day_view_of(state, name, lang)
    if view is None or view.day != day:
        return None
    texts = catalog(lang)
    facts: list[tuple[str, str]] = []
    if view.indicators is not None:
        tariff = configuration.tariff_of(configuration.load(state.graph))
        cost = cost_text(view.indicators.cost_eur, tariff.subscription_eur(day), lang)
        facts.append(("cost", texts["assistant.outlook.cost"].format(value=cost)))
    if weather := _weather(view, lang):
        facts.append(("weather", texts["assistant.outlook.weather"].format(value=weather)))
    if view.solar:
        value = energy_text(view.summary.production_kwh, lang)
        facts.append(("production", texts["assistant.context.fact.production"].format(value=value)))
    used = view.summary.consumption_kwh
    if used is None:
        used = sum(
            h.consumption_kwh if h.consumption_actual_kwh is None else h.consumption_actual_kwh
            for h in view.hours
        )
    value = energy_text(used, lang)
    facts.append(("consumption", texts["assistant.context.fact.consumption"].format(value=value)))
    bought = energy_text(view.summary.grid_import_kwh, lang)
    facts.append(("bought", texts["assistant.context.fact.bought"].format(value=bought)))
    if view.battery_capacity_kwh is not None:
        facts.append(("battery", _battery_day(view, lang).rstrip(".")))
    planned = _planned(view, now.hour + now.minute / 60 if name == "today" else 0)
    for device in cyclic:
        count = sum(text.startswith(f"{device} ") for text in planned)
        text = texts["assistant.outlook.cycles"].format(device=device, count=count)
        facts.insert(0, ("cycles", text))
    text = (
        texts["assistant.outlook.devices"].format(devices=", ".join(planned))
        if planned
        else texts["assistant.outlook.no_device"]
    )
    facts.append(("devices", text))
    head = texts[f"assistant.outlook.{name}"].format(date=long_date(day, lang))
    return Outlook(head, facts, texts["assistant.outlook.rule"])
