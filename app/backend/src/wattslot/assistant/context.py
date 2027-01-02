"""Contexte d'une question posée depuis l'interface : l'écran que l'utilisateur regarde.

La page n'envoie que des repères (écran, jour, appareil, départ d'un cycle) ; le texte joint à la
question est écrit ici, dans la langue de l'interface, d'après les mêmes rapports que ces écrans.
Seuls partent les quelques chiffres utiles à l'écran en question : le fournisseur du modèle
(Open WebUI, agent de Home Assistant) les reçoit. Une mesure absente est dite, jamais remplacée.
"""

from collections.abc import Sequence
from datetime import UTC, date, datetime
from typing import Any, Literal

import anyio
from pydantic import BaseModel, Field

from wattslot import house_history
from wattslot.assistant.tools import cost_text, now_text, share_text
from wattslot.languages import duration, energy_text, percent
from wattslot.planning.explain import catalog
from wattslot.planning.warning_texts import long_date

Screen = Literal["now", "day", "week", "period", "device", "cycle", "battery", "home", "settings"]


class ScreenContext(BaseModel):
    screen: Screen
    day: date | None = None  # le jour regardé, ou le premier de la semaine, du mois ou de l'année
    period: house_history.Span | None = None
    device: str | None = Field(default=None, max_length=200)  # clé de l'équipement
    cycle: datetime | None = None  # départ du cycle


def _energy(value: float, lang: str) -> str:
    return energy_text(value, lang)


def balance_facts(
    balance: house_history.Balance,
    lang: str,
    only: Sequence[str] | None = None,
    cost: bool = False,
) -> list[str]:
    """``only`` : ces énergies seulement, et le coût si ``cost``."""
    texts = catalog(lang)
    energies = {
        "consumption": balance.consumption_kwh,
        "production": balance.production_kwh,
        "bought": balance.import_kwh,
        "sent": balance.export_kwh,
        "charged": balance.charge_kwh,
        "discharged": balance.discharge_kwh,
    }
    found = [
        texts[f"assistant.context.fact.{name}"].format(value=_energy(value, lang))
        for name, value in energies.items()
        if value is not None and (only is None or name in only)
    ]
    if only is None and (share := share_text(balance, lang)) is not None:
        found.append(share)
    if (only is None or cost) and balance.cost_eur is not None:
        value = cost_text(balance.cost_eur, balance.subscription_eur, lang)
        found.append(texts["assistant.context.fact.cost"].format(value=value))
    elif cost and only is not None:
        found.append(texts["assistant.facts.cost_unknown"])
    if found and balance.hours_missing:
        found.append(texts["assistant.context.fact.missing"].format(value=balance.hours_missing))
    if found and balance.hours_planned:
        found.append(texts["assistant.context.fact.planned"].format(value=balance.hours_planned))
    return found


def _cycle(cycle: house_history.CycleRecord, history: Any, lang: str) -> list[str]:
    texts = catalog(lang)

    def measures(of: house_history.CycleRecord | house_history.Usual) -> dict[str, str]:
        return {
            "duration": duration(of.minutes, lang),
            "energy": _energy(of.energy_kwh, lang),
            "power": f"{of.mean_w} W",
        }

    if cycle.hourly:  # ni durée ni puissance : ses bornes ne sont connues qu'à l'heure près
        kwh = _energy(cycle.energy_kwh, lang)
        energy = texts["assistant.context.fact.energy"].format(value=kwh)
        return [energy, texts["assistant.context.fact.rebuilt"]]
    found = [
        texts[f"assistant.context.fact.{name}"].format(value=value)
        for name, value in measures(cycle).items()
    ]
    usual: house_history.Usual | None = history.usual
    if usual is not None:
        found.append(
            texts["assistant.context.fact.usual"].format(cycles=usual.cycles, **measures(usual))
        )
    if cycle.unusual:
        found.append(texts[f"assistant.context.fact.unusual.{cycle.unusual}"])
    return found


def _moment(moment: datetime, zone: Any, lang: str) -> dict[str, str]:
    local = moment.astimezone(zone)
    return {"date": long_date(local.date(), lang), "time": local.strftime("%H:%M")}


async def _day(state: Any, day: date, lang: str, only: Sequence[str] | None = None) -> list[str]:
    from wattslot.views.routes import day_view_of

    house = await house_history.house_of(state)
    now = datetime.now(UTC)
    kind = house_history.view_kind(day, now.astimezone(house.zone).date())
    view = await day_view_of(state, kind, lang, counted=False) if kind is not None else None
    if view is not None and view.day != day:
        view = None
    before = await house_history.views_before(state, house, day, now)
    report = await anyio.to_thread.run_sync(
        house_history.day_report, state, house, day, view, now, None, before
    )
    return balance_facts(report.balance, lang, only)


async def _device(state: Any, context: ScreenContext, lang: str) -> tuple[str, list[str]] | None:
    """Ce que l'écran montre et ses données ; ``None`` si l'équipement n'existe plus."""
    texts = catalog(lang)
    house = await house_history.house_of(state)
    device = next((d for d in house.home.devices if d.key == context.device), None)
    if device is None:
        return None
    history = await anyio.to_thread.run_sync(
        house_history.device_history, state, house, device, datetime.now(UTC)
    )
    if context.screen == "cycle":
        cycle = next((c for c in history.cycles if c.start == context.cycle), None)
        if cycle is not None:
            what = texts["assistant.context.cycle"].format(
                device=device.name, **_moment(cycle.start, house.zone, lang)
            )
            return what, _cycle(cycle, history, lang)
    facts: list[str] = []
    measured = [d.energy_kwh for d in history.days if d.energy_kwh is not None]
    if measured:
        facts.append(
            texts["assistant.context.fact.days"].format(
                days=len(measured), energy=_energy(sum(measured), lang)
            )
        )
    if history.cycles and not history.cycles[0].hourly:
        last = history.cycles[0]
        facts.append(
            texts["assistant.context.fact.last_cycle"].format(
                duration=duration(last.minutes, lang),
                energy=_energy(last.energy_kwh, lang),
                **_moment(last.start, house.zone, lang),
            )
        )
    if history.latest is not None:
        key = f"assistant.context.fact.cycle_{history.latest.state}"
        facts.append(texts[key].format(date=long_date(history.latest.day, lang)))
        if history.latest.minutes is not None and history.latest.energy_kwh is not None:
            facts.append(
                texts["assistant.context.fact.cycle_so_far"].format(
                    duration=duration(history.latest.minutes, lang),
                    energy=_energy(history.latest.energy_kwh, lang),
                )
            )
    return texts["assistant.context.device"].format(device=device.name), facts


async def _battery(state: Any, lang: str) -> list[str]:
    from wattslot.views.routes import day_view_of

    texts = catalog(lang)
    view = await day_view_of(state, "today", lang)
    level = view.now.soc_percent if view is not None and view.now is not None else None
    facts = []
    if level is not None:
        value = percent(level, lang)
        facts.append(texts["assistant.context.fact.level"].format(value=value))
    house = await house_history.house_of(state)
    today = datetime.now(UTC).astimezone(house.zone).date()
    return facts + await _day(state, today, lang, ("charged", "discharged"))


async def flow_facts(state: Any, lang: str) -> str | None:
    """Les flux du moment et leur quart d'heure, et ce qui les distingue d'un relevé de HA."""
    from wattslot.views.routes import day_view_of

    view = await day_view_of(state, "today", lang)
    text = now_text(view.now, state.raw.zone, lang) if view is not None else None
    return f"{text}. {catalog(lang)['assistant.flow.instant']}" if text else None


async def describe(state: Any, context: ScreenContext, lang: str) -> str | None:
    """Texte joint à la question ; ``None`` quand l'écran ne dit rien d'utile."""
    texts = catalog(lang)
    facts: Sequence[str] | None = None  # aucune donnée jointe : les outils les donnent
    if context.screen == "day" and context.day is not None:
        what = texts["assistant.context.day"].format(
            date=long_date(context.day, lang), iso=context.day.isoformat()
        )
        facts = await _day(state, context.day, lang)
    elif context.screen == "period" and context.day is not None and context.period is not None:
        house = await house_history.house_of(state)
        report = await anyio.to_thread.run_sync(
            house_history.period_report,
            state,
            house,
            context.period,
            context.day,
            datetime.now(UTC),
        )
        what = texts["assistant.context.period"].format(
            start=long_date(report.start, lang), end=long_date(report.end, lang)
        )
        facts = balance_facts(report.balance, lang)
    elif context.screen in ("device", "cycle"):
        found = await _device(state, context, lang)
        if found is None:
            return None
        what, facts = found
    elif context.screen == "battery":
        what = texts["assistant.context.battery"]
        facts = await _battery(state, lang)
    elif context.screen == "now":
        what = texts["assistant.context.now"]
        flows = await flow_facts(state, lang)
        if flows:
            head = texts["assistant.context.screen"].format(what=what)
            return f"{head} {flows} {texts['assistant.context.rule']}"
    elif context.screen in ("week", "home", "settings"):
        what = texts[f"assistant.context.{context.screen}"]
    else:
        return None
    lines = [texts["assistant.context.screen"].format(what=what)]
    if facts:
        lines.append(texts["assistant.context.data"].format(facts=" ; ".join(facts)))
    elif facts is not None:
        lines.append(texts["assistant.context.no_data"])
    lines.append(texts["assistant.context.rule"])
    return " ".join(lines)
