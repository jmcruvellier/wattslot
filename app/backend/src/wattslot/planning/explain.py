"""Explications du plan (lot 3.7).

Chaque élément du plan reçoit une explication **structurée** (codes et paramètres, sans texte) :

- ses **raisons** : objectif en jeu, part de son énergie couverte par le surplus solaire, heures
  les moins chères, « après la fin de », contraintes respectées, démarrage réel, échéance, durée
  minimale, autoconsommation et plancher de la batterie, charge complète due ;
- pour un cycle placé, l'**alternative** : le meilleur autre départ permis selon l'objectif, avec
  ce qu'il changerait au coût et au soutirage, le reste du plan inchangé (batterie rejouée).

Le texte (``justification``, recommandation) en est tiré dans la langue voulue, à partir des
catalogues ``planning/locales/{fr,en}.json`` : un code sans texte est une erreur, pas un trou.
"""

import json
import math
import re
from collections.abc import Callable, Mapping
from functools import cache
from pathlib import Path
from typing import Any

from wattslot import currency
from wattslot.languages import language_of, number
from wattslot.planning.plan import (
    Alternative,
    BatteryPlan,
    Explanation,
    Indicators,
    Reason,
    RuntimePlan,
    Slot,
)
from wattslot.planning.plan import Plan as DayPlan
from wattslot.planning.problem import Problem, Task
from wattslot.time_constraints import labels, labels_in

LOCALES = Path(__file__).parent / "locales"
PRICE_SPREAD_EUR = 0.005  # en dessous, toutes les heures coûtent pareil : pas d'« heures creuses »
ALTERNATIVES = 3  # autres départs proposés au plus, par cycle

# Départs (tâche → minutes) → indicateurs du plan ainsi modifié ; indicateurs → note (plus bas :
# meilleur) selon l'objectif.
Evaluate = Callable[[dict[str, int]], Indicators]
Score = Callable[[Indicators], float]


# --- Raisons ---------------------------------------------------------------------------------


def solar_percent(hourly: Mapping[int, float], problem: Problem, load: Mapping[int, float]) -> int:
    """Part de l'énergie de l'élément couverte par le surplus solaire de ses heures, avant la
    batterie, sa propre consommation mise à part. Les heures d'après minuit d'un cycle qui
    déborde (24, 25…) se lisent dans la prévision du lendemain ; ``load`` ne les connaît pas,
    et comptées sans autre consommation ni production, elles passaient pour couvertes en entier
    (« 30 % du surplus solaire » pour un chauffe-eau lancé à 22 h)."""
    total = sum(hourly.values())
    if total <= 0:
        return 0
    night = problem.overnight
    covered = 0.0
    for hour, kwh in hourly.items():
        if hour < 24:
            net = problem.net_kwh.get(hour, 0.0)
        else:
            net = night.net_kwh.get(hour - 24, 0.0) if night is not None else 0.0
        others = max(0.0, load.get(hour, kwh) - kwh)
        covered += min(kwh, max(0.0, net - others))
    return round(100 * covered / total)


def _cheap(hourly: Mapping[int, float], problem: Problem) -> Reason | None:
    prices = problem.prices_eur_kwh
    hours = [h for h, kwh in hourly.items() if kwh > 0 and h in prices]
    if not hours or max(prices.values()) - min(prices.values()) < PRICE_SPREAD_EUR:
        return None
    lowest = min(prices[h] for h in problem.hours)
    if all(abs(prices[h] - lowest) < 1e-9 for h in hours):
        return Reason(code="cheap_hours", params={"price": round(lowest, 4)})
    return None


def _common(
    name: str,
    hourly: Mapping[int, float],
    problem: Problem,
    load: Mapping[int, float],
    objective: str,
) -> list[Reason]:
    reasons = [Reason(code="objective", params={"objective": objective})]
    solar = solar_percent(hourly, problem, load)
    if solar > 0:
        reasons.append(Reason(code="solar_share", params={"percent": solar}))
    cheap = _cheap(hourly, problem)
    if cheap is not None:
        reasons.append(cheap)
    constraints = problem.constraints.get(name, ())
    if constraints:
        reasons.append(Reason(code="constraints", params={"constraints": labels(constraints)}))
    return reasons


def _after_min(task: Task, starts: Mapping[str, int], problem: Problem) -> int | None:
    """Fin du cycle à suivre, None sans cycle à suivre : celui dont ``task`` dépend, même si son
    départ choisi l'en dispense, ou le précédent du même équipement ; à placer ou déjà fixé."""
    by_key = {t.key: t for t in problem.tasks}
    by_name = {t.name: t for t in problem.tasks}
    parents = (
        by_key.get(task.depends_on or task.released_from or ""),
        by_name.get(task.follows or ""),
    )
    ends = [p.end_at(starts[p.name]) for p in parents if p is not None and p.name in starts]
    if task.after_end_min is not None:
        ends.append(task.after_end_min)
    return max(ends, default=None)


def _alternatives(
    task: Task,
    starts: dict[str, int],
    problem: Problem,
    base: Indicators,
    evaluate: Evaluate,
    score: Score,
) -> tuple[list[Alternative], bool]:
    """Meilleurs autres départs permis du cycle (contraintes dures, ordre avec les cycles liés),
    le reste du plan inchangé, et si le meilleur d'entre eux note mieux que le départ du plan.
    Le départ choisi par l'utilisateur n'en retire aucun."""
    earliest = max(task.earliest_min, _after_min(task, starts, problem) or 0)
    children = [
        starts[t.name]
        for t in problem.tasks
        if (task.key in (t.depends_on, t.released_from) or t.follows == task.name)
        and t.name in starts
    ]
    latest_end = min(children) if children else math.inf
    found: list[tuple[float, int, Indicators]] = []
    for start in task.candidates(earliest, chosen=False):
        if start == starts[task.name] or task.end_at(start) > latest_end:
            continue
        if problem.hard_blocks(task.label, start, task.end_at(start)):
            continue
        # Heure limite de la demande : pas d'autre départ qui la dépasse quand le plan la
        # tient, ni qui la dépasse davantage quand il est déjà en retard (« Autre départ
        # possible à 22h » sous l'avertissement d'un cycle fini à 15 h 46 au lieu de 14 h,
        # essai du 22/11/2026).
        if task.late_min(start) > task.late_min(starts[task.name]):
            continue
        indicators = evaluate({**starts, task.name: start})
        found.append((score(indicators), start, indicators))
    found.sort(key=lambda item: (item[0], item[1]))
    alternatives = [
        Alternative(
            start_min=start,
            cost_eur_delta=round(indicators.cost_eur - base.cost_eur, 3),
            import_kwh_delta=round(indicators.import_kwh - base.import_kwh, 3),
        )
        for _, start, indicators in found[:ALTERNATIVES]
    ]
    better = bool(found) and found[0][0] < score(base) - 1e-6
    return alternatives, better


def _reaches_full(problem: Problem, day: DayPlan) -> bool:
    """Le plan remplit-il la batterie (seuil de la charge complète) dans la journée ?"""
    battery = problem.battery
    if battery.capacity_kwh <= 0:
        return False
    return any(
        kwh >= battery.full_kwh - 1e-3  # niveaux du plan arrondis au Wh
        for item in day.items
        if isinstance(item, BatteryPlan)
        for hour, kwh in item.soc_kwh.items()
        if hour < 24
    )


def explain(
    problem: Problem,
    day: DayPlan,
    starts: Mapping[str, int],
    load: Mapping[int, float],
    objective: str,
    evaluate: Evaluate,
    score: Score,
) -> DayPlan:
    """Plan avec l'explication de chaque élément ; sa ``justification`` en est le texte
    français."""
    tasks = {t.name: t for t in problem.tasks}
    by_key = {t.key: t for t in problem.tasks}
    launched = {c.name: c for c in problem.launched}
    needs = {n.name: n for n in problem.needs}
    runtimes = {r.name: r for r in problem.runtimes}
    # Avec un calcul prolongé après minuit, les autres départs se comparent sur la journée et
    # le prolongement : le plan retenu aussi.
    base = evaluate(dict(starts)) if problem.overnight and day.indicators else day.indicators
    # Charge complète atteinte par ce plan : seule raison de dire qu'elle « passe d'abord ».
    full_first = problem.battery.full_priority and _reaches_full(problem, day)
    items = []
    for item in day.items:
        explanation = Explanation()
        if isinstance(item, BatteryPlan):
            battery = problem.battery
            reasons = [
                Reason(
                    code="self_consumption_mode",
                    params={"start": battery.active_from, "end": battery.active_to},
                )
            ]
            if battery.capacity_kwh > 0:
                floor = round(100 * battery.floor_kwh / battery.capacity_kwh)
                reasons.append(Reason(code="floor", params={"percent": floor}))
            if battery.full_priority:
                reasons.append(Reason(code="full_charge_due"))
            explanation = Explanation(reasons=reasons)
        elif isinstance(item, RuntimePlan):
            model = runtimes.get(item.device)
            running = {
                h: 1.0
                for s in item.segments
                if s.mode != "off"
                for h in range(s.start_hour, s.end_hour)
            }
            # L'objectif reste la première raison : le texte du plan y lit l'objectif du jour.
            # À l'arrêt toute la journée, ``render`` ne le rédige pas (rien n'est « placé »).
            reasons = [Reason(code="objective", params={"objective": objective})]
            if model is not None and model.skipped:
                reasons.append(Reason(code="skipped_full_charge"))
            elif not running:
                reasons.append(Reason(code="runtime_off"))
                if model is not None and model.off_season:
                    reasons.append(Reason(code="season_off"))  # le pourquoi de l'arrêt
            elif model is not None and model.min_hours > 0:
                reasons.append(Reason(code="minimum_hours", params={"hours": model.min_hours}))
            surplus = sum(1 for h in running if problem.net_kwh.get(h, 0.0) > 0)
            if surplus:
                reasons.append(Reason(code="solar_hours", params={"hours": surplus}))
            if problem.constraints.get(item.device):
                constraints = labels(problem.constraints[item.device])
                reasons.append(Reason(code="constraints", params={"constraints": constraints}))
            explanation = Explanation(reasons=reasons)
        elif isinstance(item, Slot) and item.ident in launched:
            moment = launched[item.ident].start
            # Le démarrage réel, puis les raisons du placement d'origine (solaire, heures
            # creuses, départ choisi…) : sans elles, on ne savait plus pourquoi ce créneau.
            launch = Reason(code="launched", params={"time": f"{moment:%H}h{moment:%M}"})
            explanation = Explanation(reasons=[launch, *launched[item.ident].planned])
        elif isinstance(item, Slot) and item.hourly_kwh is not None and item.device in needs:
            need = needs[item.device]
            reasons = [
                Reason(
                    code="deadline",
                    params={"energy_kwh": need.energy_kwh, "hour": need.deadline_hour},
                ),
                *_common(item.device, item.hourly_kwh, problem, load, objective),
            ]
            explanation = Explanation(reasons=reasons)
        elif isinstance(item, Slot) and item.ident in tasks and item.ident in starts:
            task = tasks[item.ident]
            hourly = task.hourly_kwh(starts[task.name])
            reasons = _common(task.label, hourly, problem, load, objective)
            parent = by_key.get(task.depends_on or "")
            if parent is not None:
                reasons.append(Reason(code="after", params={"device": parent.label}))
            if task.finish_min is not None and not task.late(starts[task.name]):
                reasons.append(Reason(code="finish_before", params={"hour": task.finish_min // 60}))
            air = heater_air(task, starts[task.name])
            if air is not None:
                reasons.append(air)
            alternatives, better = (
                _alternatives(task, dict(starts), problem, base, evaluate, score)
                if base is not None
                else ([], False)
            )
            chosen = task.chosen_min is not None and starts[task.name] == task.chosen_min
            if chosen:
                # Départ choisi par l'utilisateur : ni objectif ni « batterie d'abord ».
                reasons = [Reason(code="chosen")] + [r for r in reasons if r.code != "objective"]
            elif task.finish_min is not None and task.late(starts[task.name]):
                # Heure limite intenable : le cycle est placé au plus tôt, pas pour l'objectif
                # (« Placé pour le coût le plus bas » sous un cycle parti aussitôt, essai du
                # 22/11/2026).
                late = Reason(code="finish_late", params={"hour": task.finish_min // 60})
                reasons = [late] + [r for r in reasons if r.code != "objective"]
            elif better and full_first:
                # Un autre départ coûterait moins : le surplus va d'abord à la charge complète.
                reasons = [Reason(code="full_charge_first")] + [
                    r for r in reasons if r.code != "objective"
                ]
            elif better and (starts[task.name] == task.announced_min or task.held_min is not None):
                # Un autre départ noterait un peu mieux : l'heure déjà annoncée est gardée,
                # le gain ne passe pas la marge du moteur, ou le départ est imminent
                # (``Task.held_min``) et ne bouge plus.
                reasons = [Reason(code="announced_kept")] + [
                    r for r in reasons if r.code != "objective"
                ]
            explanation = Explanation(
                reasons=reasons,
                alternative=alternatives[0] if alternatives else None,
                alternatives=alternatives,
                chosen=chosen,
            )
            after = _after_min(task, starts, problem)
            if after is not None:
                explanation.after_min = after
        if explanation.reasons:
            item = item.model_copy(
                update={"explanation": explanation, "justification": render(explanation, "fr")}
            )
        items.append(item)
    return day.model_copy(update={"items": items})


AIR_EVEN = 0.03  # écart d'énergie entre les départs en dessous duquel l'air ne départage pas
AIR_MILD = 0.01  # à 1 % près de l'énergie la plus basse : le départ est le plus doux


def heater_air(task: Task, start: int) -> Reason | None:
    """Raison d'un chauffe-eau thermodynamique (issue 455, lot 4) : l'énergie de ce départ
    selon la température prévue, comparée aux autres départs permis du jour. ``heater_air_mild``
    : moins qu'au plus froid ; ``heater_air_cold`` : plus qu'à l'heure la plus douce (le prix,
    le soleil ou la batterie l'emportent) ; ``heater_air_even`` : l'air ne départage pas.
    Aucune sans facteurs d'énergie (chauffe-eau à résistance, température inconnue)."""
    if task.energy_scale is None:
        return None
    starts = task.candidates(chosen=False) or [start]
    energies = [task.energy_at(s) for s in starts]
    energy = task.energy_at(start)
    low, high = min(energies), max(energies)
    params: dict[str, Any] = {"energy_kwh": round(energy, 1)}
    # Durée selon la température (issue 464) : celle de ce départ, et celle du départ comparé
    # (le plus doux, ou le plus froid) avec son heure ; codes « _time ».
    timed = task.duration_scale is not None
    suffix = "_time" if timed else ""
    if timed:
        params["duration"] = task.slot_at(start)
    if high <= 0 or (high - low) / high < AIR_EVEN:
        return Reason(code=f"heater_air_even{suffix}", params=params)
    if energy <= low * (1 + AIR_MILD):
        other = starts[energies.index(high)]
        params["percent"] = round((high - energy) / high * 100)
    else:
        other = starts[energies.index(low)]
        params["percent"] = round((energy - low) / low * 100)
    if timed:
        params |= {"other_duration": task.slot_at(other), "other_at": other}
    code = "heater_air_mild" if energy <= low * (1 + AIR_MILD) else "heater_air_cold"
    return Reason(code=f"{code}{suffix}", params=params)


# --- Texte -----------------------------------------------------------------------------------


@cache
def catalog(lang: str) -> dict[str, str]:
    """Textes d'une langue des six (lot 5.7), le français pour une langue inconnue."""
    found: dict[str, str] = json.loads(
        (LOCALES / f"{language_of(lang)}.json").read_text(encoding="utf-8")
    )
    return found


def _param(name: str, value: Any, lang: str) -> str:
    if name == "objective":
        return catalog(lang)[f"objective.{value}"]
    if name == "price":
        return currency.per_kwh(float(value), lang)
    if name == "energy_kwh":
        return number(float(value), lang, 1)
    if name == "time":
        return _clock(str(value), lang)
    if name == "constraints":
        return labels_in(str(value), lang)
    if name in ("duration", "other_duration"):
        return duration_text(int(value), lang)
    if name == "other_at":
        return clock(int(value), lang)
    return str(value)


def duration_text(minutes: int, lang: str) -> str:
    """Durée d'un créneau : « 4 h 40 » en français, « 4 h 40 min » ailleurs ; « 3 h » ronde."""
    hours, rest = divmod(minutes, 60)
    if rest == 0:
        return f"{hours} h"
    return f"{hours} h {rest:02d}" if lang == "fr" else f"{hours} h {rest:02d} min"


def clock(minutes: int, lang: str) -> str:
    """Heure d'un texte du plan, écrite comme sur l'écran : « 10h » et « 11h20 » en français,
    « 10:00 » et « 11:20 » dans les autres langues. Après minuit, l'heure du lendemain :
    « 1h », pas « 25h »."""
    hours, rest = divmod(int(minutes) % (24 * 60), 60)
    if lang == "fr":
        return f"{hours}h{rest:02d}" if rest else f"{hours}h"
    return f"{hours}:{rest:02d}"


# Heure d'un démarrage constaté, gardée dans le plan sous la forme « 10h00 ».
_STORED_TIME = re.compile(r"(\d{1,2})h(\d{2})")


def _clock(stored: str, lang: str) -> str:
    """Heure gardée dans le plan, écrite comme les autres heures du texte : « 10h00 » devient
    « 10h » en français (il se lisait à côté de « 10h-11h53 », constaté le 02/12/2026) et
    « 10:00 » ailleurs ; inchangée quand elle n'a pas la forme attendue."""
    found = _STORED_TIME.fullmatch(stored)
    if found is None:
        return stored
    return clock(int(found[1]) * 60 + int(found[2]), lang)


# Raisons d'un élément qui ne tourne pas de la journée : il n'est pas « placé pour » un objectif.
NOT_PLACED = ("runtime_off", "skipped_full_charge")


def render(explanation: Explanation, lang: str = "fr", without: tuple[str, ...] = ()) -> str:
    """Texte de l'explication, sans les raisons de codes ``without`` ; ``KeyError`` pour un
    code sans texte dans la langue. Un élément à l'arrêt toute la journée ne dit pas l'objectif :
    « Filtration : placé pour le coût le plus bas » alors qu'elle ne tournait pas (constaté le
    23/11/2026)."""
    texts = catalog(lang)
    skipped = set(without)
    if any(r.code in NOT_PLACED for r in explanation.reasons):
        skipped.add("objective")
    sentences = [
        texts[f"reason.{r.code}"].format(**{k: _param(k, v, lang) for k, v in r.params.items()})
        for r in explanation.reasons
        if r.code not in skipped
    ]
    alternative = explanation.alternative
    if alternative is not None:
        same = abs(alternative.cost_eur_delta) < 0.005 and abs(alternative.import_kwh_delta) < 0.05
        sentences.append(
            texts["alternative_same" if same else "alternative"].format(
                time=clock(alternative.start_min, lang),
                cost=currency.amount(alternative.cost_eur_delta, lang, signed=True),
                grid=number(alternative.import_kwh_delta, lang, 1, signed=True),
            )
        )
    return " ".join(sentences)
