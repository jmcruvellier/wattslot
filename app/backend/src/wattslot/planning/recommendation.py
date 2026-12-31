"""Texte de recommandation du jour, envoyé en notification par HA (lot 3.7).

Construit à partir des **explications** du plan (``planning/explain.py``) et de ses indicateurs,
dans la langue voulue (catalogues ``planning/locales``), à la place des textes par règles de la
v1 : objectif du calcul, équipements à lancer avec les bornes exactes de leur cycle et pourquoi
(surplus solaire, heures creuses, ordre, contraintes, autre départ possible), tâches reportées,
batterie (SoC initial, maximum prévu, final, et son fonctionnement), durées à placer, bilan prévu,
avertissements. Texte entièrement déterministe, sans LLM : il ne peut pas inventer une heure ni
un avertissement. Un plan sans explications (calculé avant le lot 3.7) donne le même texte, sans
les raisons.
"""

import json
from collections.abc import Mapping, Sequence
from typing import Any

from wattslot import currency
from wattslot.home_assistant import HomeAssistantClient
from wattslot.languages import clock, end_clock, number
from wattslot.notify_target import notify
from wattslot.planning.explain import catalog, render
from wattslot.planning.plan import Explanation, Indicators, RuntimePlan, Slot
from wattslot.planning.plan import Plan as DayPlan
from wattslot.planning.warning_texts import warning_text
from wattslot.unmetered import AnnouncedRun
from wattslot.views.timeline import cycle_bounds


def _text(lang: str, key: str, **params: Any) -> str:
    return catalog(lang)[f"recommendation.{key}"].format(**params)


def _bounds(item: Mapping[str, Any]) -> tuple[int, int]:
    """Bornes exactes du cycle (``bornes_minutes`` de la v1, reprise par la frise)."""
    start, end = cycle_bounds(item)
    return int(start), int(end)


def _why(explanation: Explanation | None, lang: str, without: tuple[str, ...] = ()) -> str:
    """Raisons d'un élément, l'objectif mis à part (dit une fois en tête), et celles de codes
    ``without`` que la ligne dit déjà."""
    if explanation is None:
        return ""
    text = render(explanation, lang, without=("objective", *without))
    return f" {text}" if text else ""


def _objective(day: DayPlan) -> str | None:
    for item in day.items:
        if item.explanation is None:
            continue
        for reason in item.explanation.reasons:
            if reason.code == "objective":
                return str(reason.params["objective"])
    return None


def _appliances(day: DayPlan, raw: Sequence[Mapping[str, Any]], lang: str) -> list[str]:
    found = []
    for item, source in zip(day.items, raw, strict=True):
        if not isinstance(item, Slot):
            continue
        start, end = _bounds(source)
        line = _text(
            lang,
            "appliance",
            device=item.device,
            start=clock(start, lang),
            end=end_clock(end, lang),
            energy=number(item.energy_kwh or 0.0, lang, 2),
        )
        found.append((start, line + _why(item.explanation, lang)))
    return [line for _, line in sorted(found, key=lambda f: f[0])]  # dans l'ordre de la journée


# Écart de niveau sous lequel la batterie est dite sans mouvement sur la journée.
STILL_KWH = 0.05


def _battery(day: DayPlan, lang: str) -> str:
    battery = day.battery
    if battery is None:
        return _text(lang, "battery_unknown")
    soc = battery.soc_kwh
    # Niveau qui ne bouge pas de la journée (jour couvert, batterie au plancher) : pas de
    # « maximum prévu 0,61 kWh vers 0 h » entre un départ et une fin à 0,61 kWh.
    ends = [v for v in (battery.start_kwh, battery.end_kwh) if v is not None]
    levels = [*soc.values(), *ends]
    if not soc or max(levels) - min(levels) < STILL_KWH:
        return _text(lang, "battery_still") + _why(battery.explanation, lang)
    hour = max(soc, key=lambda h: soc[h])
    # Niveau de fin d'heure : atteint à la fin de l'heure ``hour``, comme le disent « La
    # journée » et la carte « SoC max » (« vers 15h » contre 16h ailleurs, 17/12/2026).
    return _text(
        lang,
        "battery",
        start=number(battery.start_kwh or 0.0, lang, 2),
        top=number(soc[hour], lang, 2),
        hour=hour + 1,
        end=number(battery.end_kwh or 0.0, lang, 2),
    ) + _why(battery.explanation, lang)


def _runtime(item: RuntimePlan, lang: str) -> str:
    active = [s for s in item.segments if s.mode != "off"]
    if not active:
        # Ce que le plan prévoit, pas ce que fait l'appareil : lancée à la main, une filtration
        # était dite « à l'arrêt toute la journée » (29/12/2026). La raison ne le répète pas.
        return _text(lang, "runtime_off", device=item.device) + _why(
            item.explanation, lang, without=("runtime_off",)
        )
    spans: list[list[Any]] = []  # [début, fin, modes] : segments contigus réunis
    for segment in active:
        if spans and spans[-1][1] == segment.start_hour:
            spans[-1][1] = segment.end_hour
            spans[-1][2].append(segment.mode)
        else:
            spans.append([segment.start_hour, segment.end_hour, [segment.mode]])
    ranges = ", ".join(
        f"{start}h-{end}h ({'/'.join(dict.fromkeys(modes))})" for start, end, modes in spans
    )
    return _text(lang, "runtime", device=item.device, ranges=ranges) + _why(item.explanation, lang)


def _balance(indicators: Indicators | None, lang: str, first_hour: int = 0) -> str | None:
    """Bilan du plan. Il ne chiffre que les heures qui restaient à son calcul : passé
    minuit, le texte le dit (« Reste de la journée, à partir de 14 h »), sinon il se lisait
    comme le bilan de la journée, à côté d'indicateurs qui, eux, comptent les heures
    déjà mesurées."""
    if indicators is None:
        return None
    # L'abonnement est celui de la journée entière : hors du coût des heures qui restent
    # (« à partir de 22h : 0,75 € » pour 0,12 € d'achat, 29/12/2026).
    subscription = (indicators.subscription_eur or 0.0) if first_hour > 0 else 0.0
    text = _text(
        lang,
        "balance_rest" if first_hour > 0 else "balance",
        hour=first_hour,
        cost=currency.amount(indicators.cost_eur - subscription, lang),
        grid=number(indicators.import_kwh, lang, 1),
    )
    if indicators.self_consumption_percent is not None:
        percent = round(indicators.self_consumption_percent)
        text += " " + _text(lang, "balance_self", percent=percent)
    if indicators.co2_kg is not None:
        text += " " + _text(lang, "balance_co2", co2=number(indicators.co2_kg, lang, 2))
    return text


def title(lang: str = "fr", tomorrow: bool = False) -> str:
    """Titre de la recommandation ; ``tomorrow`` : celle du soir, sur le plan de demain."""
    return _text(lang, "title_tomorrow" if tomorrow else "title")


def has_appliances(state: Mapping[str, Any]) -> bool:
    """Un départ d'équipement au moins ; sinon la recommandation dit « Aucun équipement à
    placer »."""
    return any(isinstance(item, Slot) for item in DayPlan.from_v1(dict(state)).items)


def signature(state: Mapping[str, Any]) -> str:
    """Ce que le plan demande de faire, sans ses chiffres : jour, départ de chaque équipement,
    plages des durées à placer, reports et avertissements. La recommandation envoyée « quand le
    plan change » se juge là-dessus : le texte entier changeait pour un centième de kWh de
    batterie ou un autre départ possible, et repartait sans rien de neuf à faire."""
    day = DayPlan.from_v1(dict(state))
    warnings = [
        [w.get("code"), (w.get("params") or {}).get("equipement")] if isinstance(w, Mapping) else w
        for w in state.get("avertissements") or []
    ]
    found = {
        "day": str(state.get("date_cible")),
        "slots": sorted([slot.device, slot.start_min] for slot in day.slots),
        "runtimes": sorted(
            [
                item.device,
                [[s.start_hour, s.end_hour, s.mode] for s in item.segments if s.mode != "off"],
            ]
            for item in day.runtimes
        ),
        "reports": state.get("reports") or [],
        "warnings": warnings,
    }
    return json.dumps(found, ensure_ascii=False, sort_keys=True, default=str)


def announced_text(run: AnnouncedRun, lang: str) -> str:
    """« Climatisation de 14h à 16h »."""
    return _text(
        lang,
        "announced_run",
        device=run.device,
        start=clock(run.start_hour * 60, lang),
        end=end_clock(run.end_hour * 60, lang),
    )


def recommendation(
    state: Mapping[str, Any],
    lang: str = "fr",
    announced: Sequence[AnnouncedRun] = (),
    tomorrow: bool = False,
) -> str:
    """Texte du plan du jour (format de la v1, explications comprises), dans la langue voulue.
    ``announced`` : équipements sans capteur dont l'utilisateur a dit qu'ils tourneront."""
    raw = list(state.get("planning", []))
    day = DayPlan.from_v1(dict(state))
    lines = []
    objective = _objective(day)
    if objective is not None:
        lines += [_text(lang, "objective", objective=catalog(lang)[f"objective.{objective}"]), ""]
    appliances = _appliances(day, raw, lang)
    lines += [_text(lang, "appliances"), *(appliances or [_text(lang, "none")])]
    reports = state.get("reports") or []
    if reports:
        lines += [
            "",
            _text(lang, "postponed"),
            *(f"- {warning_text(r, lang)}" for r in reports),
        ]
    if announced:
        lines += [
            "",
            _text(lang, "announced_tomorrow" if tomorrow else "announced"),
            *(f"- {announced_text(run, lang)}" for run in announced),
        ]
    capacity = state.get("capacite_batterie_kwh")
    # Sans batterie (capacité nulle), rien à en dire ; plan ancien sans capacité : comme avant.
    lines += ["", _battery(day, lang)] if capacity is None or capacity > 0 else [""]
    runtimes = day.runtimes
    lines += [_runtime(item, lang) for item in runtimes] or [_text(lang, "runtime_none")]
    first_hour = state.get("heure_execution")
    balance = _balance(day.indicators, lang, first_hour if isinstance(first_hour, int) else 0)
    if balance is not None:
        lines += ["", balance]
    warnings = state.get("avertissements", [])
    if warnings:
        lines += [
            "",
            _text(lang, "warnings"),
            *(f"- {warning_text(w, lang)}" for w in warnings),
        ]
    return "\n".join(lines)


async def send(client: HomeAssistantClient, service: str, message: str, lang: str = "fr") -> None:
    """Notification par un service ``notify.*`` de HA, une entité ``notify.*`` ou un script."""
    await notify(client, service, title(lang), message, "recommendation")
