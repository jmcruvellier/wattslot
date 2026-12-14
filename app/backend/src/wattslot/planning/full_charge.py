"""Charge complète de la batterie : une autre plage quand le plan ne l'atteint pas à temps
(issue 462, lot 1).

Les réglages de la batterie peuvent demander une charge complète au moins tous les N jours (elle
recale la mesure de son état de charge). Le calcul en fait une forte prime le jour où elle est due,
mais il n'agit que sur ce qu'il place : si le soleil ne suffit pas, l'objectif est manqué sans
rien proposer. Après le calcul de l'horizon, ce module regarde si un jour, jusqu'à l'échéance,
atteint 100 % ; sinon, il cherche une **variante** : pas de décharge de l'ouverture de la plage
active jusqu'à une heure donnée, un jour donné (plancher à 100 % sur ces heures, le levier des
plages où le plancher est plus haut). La batterie garde alors ce qu'elle a et ne fait que charger.

Recherche : les jours les plus ensoleillés d'abord, à partir de demain ; pour chacun, d'abord la
plage active entière sans décharge (le plus que ce jour permet), puis l'heure de fin la plus tôt
qui suffit encore (dichotomie). Au plus ``MAX_DAYS_FOUND`` jours retenus, la variante la moins
chère l'emporte ; son coût est l'écart du plan de ce jour avec et sans elle. WattSlot ne pilote
pas la batterie : c'est une recommandation, à régler dans l'application de la batterie ; le plan
affiché reste celui de la batterie telle qu'elle est réglée.
"""

from collections.abc import Callable, Sequence
from dataclasses import replace
from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel

from wattslot.planning.engine import Goal, Objective, Result, plan_day
from wattslot.planning.inputs import PlanningInput, RecentHistory
from wattslot.planning.plan import BatteryPlan
from wattslot.planning.problem import from_input

ADVICE_KEY = "charge_complete"  # clé de l'horizon gardé
FULL_RATIO = 0.995  # 99,5 % : charge complète, comme ``past.FULL_CHARGE_PERCENT``
MAX_DAYS_FOUND = 2  # jours où une variante suffit, comparés avant d'en garder une

Status = Literal["reached", "variant", "impossible"]


class FullChargeAdvice(BaseModel):
    """Où en est la charge complète due : atteinte par le plan, possible avec une variante, ou
    impossible d'ici l'échéance avec le soleil prévu."""

    due: date
    status: Status
    day: date | None = None  # jour où le plan l'atteint, ou jour de la variante
    from_hour: int | None = None  # variante : pas de décharge de ``from_hour``…
    to_hour: int | None = None  # … à ``to_hour`` (exclue)
    cost_eur: float | None = None  # variante : coût en plus pour ce jour-là
    max_percent: float | None = None  # variante : plus haut de la batterie ce jour-là
    late: bool = False  # échéance aujourd'hui ou passée : cherchée sur toute la semaine


def due_date(last_full: date | None, every: int | None, today: date) -> date | None:
    """Échéance de la charge complète : la dernière plus ``every`` jours, aujourd'hui si elle
    est passée ou inconnue ; None sans charge complète périodique."""
    if every is None:
        return None
    if last_full is None:
        return today
    return max(today, last_full + timedelta(days=every))


def max_percent(result: Result, capacity_kwh: float) -> float | None:
    """Plus haut état de charge du plan (fin d'heure), en % de ``capacity_kwh`` ; None sans
    batterie."""
    if capacity_kwh <= 0:
        return None
    for item in result.day.items:
        if isinstance(item, BatteryPlan) and item.soc_kwh:
            return float(max(item.soc_kwh.values())) / capacity_kwh * 100
    return None


def reached(result: Result, capacity_kwh: float) -> bool:
    found = max_percent(result, capacity_kwh)
    return found is not None and found >= FULL_RATIO * 100


def without_discharge(data: PlanningInput, from_hour: int, to_hour: int) -> PlanningInput:
    """Entrée du jour avec un plancher à 100 % de ``from_hour`` à ``to_hour`` : pas de
    décharge, charge seule."""
    battery = data.battery
    ranges = (*battery.floor_ranges, (from_hour, to_hour, 100.0))
    return replace(data, battery=replace(battery, floor_ranges=ranges))


def with_priority(data: PlanningInput) -> PlanningInput:
    """Entrée du jour où la charge complète est due (dernière charge il y a ``every`` jours) :
    le calcul lui donne alors sa forte prime."""
    every = data.battery.full_charge_every_days
    if every is None:
        return data
    history = data.history or RecentHistory()
    return replace(
        data, history=replace(history, last_full_charge=data.day - timedelta(days=every))
    )


Solve = Callable[[PlanningInput], Result]


def _solver(objective: Goal) -> Solve:
    return lambda data: plan_day(from_input(data), objective, False)


def _cost(result: Result) -> float:
    return result.day.indicators.cost_eur if result.day.indicators is not None else 0.0


def search(
    days: Sequence[tuple[PlanningInput, Result]],
    due: date,
    today: date,
    objective: Goal = Objective.COST,
    solve: Solve | None = None,
) -> FullChargeAdvice:
    """Charge complète d'ici ``due`` d'après les plans des ``days`` (aujourd'hui, demain, puis
    l'horizon) ; une variante sinon, cherchée à partir de demain. Déjà en retard (échéance
    aujourd'hui ou passée) : sur toute la semaine, au plus tôt."""
    run = solve or _solver(objective)
    late = due <= today
    until = [(data, result) for data, result in days if late or data.day <= due]
    for data, result in until:
        if reached(result, data.battery.capacity_kwh):
            return FullChargeAdvice(due=due, status="reached", day=data.day, late=late)
    later = [entry for entry in until if entry[0].day > today]
    candidates = (
        sorted(later, key=lambda entry: entry[0].day)
        if late
        else sorted(later, key=lambda entry: -sum(entry[0].production_kwh.values()))
    )
    found: list[FullChargeAdvice] = []
    for data, result in candidates:
        # Ce jour-là, la charge complète est due : le calcul écarte les appareils du soleil
        # pour la batterie (les jours de l'horizon ne connaissent pas la dernière charge).
        data = with_priority(data)
        battery = from_input(data).battery
        low, high = battery.active_from, battery.active_to
        capacity = data.battery.capacity_kwh
        if high <= low or capacity <= 0:
            continue
        base = run(data)
        if reached(base, capacity):
            # Atteinte sans rien changer à la batterie, dès que le calcul la sait due.
            return FullChargeAdvice(due=due, status="reached", day=data.day, late=late)
        result = base
        whole = run(without_discharge(data, low, high))
        if not reached(whole, capacity):
            continue
        # L'heure de fin la plus tôt qui suffit encore : plus la plage sans décharge est courte,
        # moins la batterie manque à la maison.
        best_end, best = high, whole
        first, last = low + 1, high - 1
        while first <= last:
            middle = (first + last) // 2
            trial = run(without_discharge(data, low, middle))
            if reached(trial, capacity):
                best_end, best = middle, trial
                last = middle - 1
            else:
                first = middle + 1
        found.append(
            FullChargeAdvice(
                due=due,
                status="variant",
                late=late,
                day=data.day,
                from_hour=low,
                to_hour=best_end,
                cost_eur=round(_cost(best) - _cost(result), 2),
                max_percent=round(max_percent(best, capacity) or 0.0, 1),
            )
        )
        if len(found) >= MAX_DAYS_FOUND:
            break
    if not found:
        return FullChargeAdvice(due=due, status="impossible", late=late)
    if late:
        return found[0]  # au plus tôt
    return min(found, key=lambda advice: (advice.cost_eur or 0.0, (advice.day or due).toordinal()))
