"""Charge complète de la batterie : les options qui l'atteignent quand le plan ne l'atteint pas à
temps (issue 462, lots 1 et 2).

Les réglages de la batterie peuvent demander une charge complète au moins tous les N jours (elle
recale la mesure de son état de charge). Le calcul en fait une forte prime le jour où elle est due,
mais il n'agit que sur ce qu'il place : si le soleil ne suffit pas, l'objectif est manqué sans
rien proposer. Après le calcul de l'horizon, ce module regarde si un jour, jusqu'à l'échéance,
atteint 100 % ; sinon, il cherche des **options**, que l'utilisateur choisit :

- **sans décharge** (lot 1) : pas de décharge de l'ouverture de la plage active jusqu'à une heure
  donnée, un jour donné (plancher à 100 % sur ces heures). La batterie garde ce qu'elle a et ne
  fait que charger. La plage active entière d'abord (le plus que ce jour permet), puis l'heure de
  fin la plus tôt qui suffit encore (dichotomie) ;
- **charge depuis le réseau** (lot 2, si le réglage de la batterie le permet) : avant
  l'ouverture de la plage active, sur les heures les moins chères de la nuit. Le moteur ne charge
  la batterie que sur le surplus : la charge s'ajoute à la consommation de ces heures, et la
  batterie, qui ne fonctionne pas encore, part plus haut. Le coût sort ainsi du plan, au prix de
  ces heures. L'énergie la plus petite qui suffit est cherchée par dichotomie ;
- **attendre** (avec la charge réseau) : le premier jour après l'échéance qui l'atteint sans
  rien changer, s'il y en a un dans la semaine.

Les jours les plus ensoleillés d'abord, à partir d'aujourd'hui (seulement après l'heure du
calcul) ; au plus ``MAX_DAYS_FOUND`` jours par
option, la moins chère l'emporte (en retard : toute la semaine, au plus tôt). Le coût d'une
option est l'écart du plan de ce jour avec et sans elle. WattSlot ne pilote pas la batterie : ce
sont des recommandations, à régler dans l'application de la batterie ; le plan affiché reste
celui de la batterie telle qu'elle est réglée.
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import date, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from wattslot.planning.engine import Goal, Objective, Result, plan_day
from wattslot.planning.inputs import PlanningInput, RecentHistory
from wattslot.planning.merge import GRID_CHARGE
from wattslot.planning.plan import BATTERY, BatteryPlan
from wattslot.planning.problem import from_input

ADVICE_KEY = "charge_complete"  # clé de l'horizon gardé
FULL_RATIO = 0.995  # 99,5 % : charge complète, comme ``past.FULL_CHARGE_PERCENT``
MAX_DAYS_FOUND = 2  # jours où une option suffit, comparés avant d'en garder un
GRID_STEP_KWH = 0.1  # précision de l'énergie chargée depuis le réseau

Status = Literal["reached", "variant", "impossible"]
Kind = Literal["hold", "grid", "wait"]


class FullChargeOption(BaseModel):
    """Une façon d'atteindre la charge complète : pas de décharge (``hold``), charge depuis le
    réseau (``grid``) de ``from_hour`` à ``to_hour`` (exclue) ce jour-là, ou attendre
    (``wait``) le jour qui l'atteint sans rien changer (aucun : pas dans la semaine)."""

    kind: Kind
    day: date | None = None
    from_hour: int | None = None
    to_hour: int | None = None
    cost_eur: float | None = None  # en plus ce jour-là
    max_percent: float | None = None  # plus haut de la batterie ce jour-là
    full_hour: int | None = None  # fin de la première heure où elle est pleine
    end_percent: float | None = None  # batterie en fin de journée avec l'option
    energy_kwh: float | None = None  # charge réseau : énergie stockée
    power_w: float | None = None  # charge réseau : puissance de charge, tirée du réseau


class FullChargeAdvice(BaseModel):
    """Où en est la charge complète due : atteinte par le plan, possible (options), ou
    impossible d'ici l'échéance."""

    due: date
    status: Status
    day: date | None = None  # jour où le plan l'atteint
    late: bool = False  # échéance aujourd'hui ou passée : cherchée sur toute la semaine
    options: list[FullChargeOption] = []  # de la moins chère à la plus chère, attendre en dernier
    from_grid: bool = False  # charge réseau permise par le réglage de la batterie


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


def full_hour(result: Result, capacity_kwh: float) -> int | None:
    """Fin de la première heure où la batterie est pleine (99,5 %) ; None si elle ne l'est pas."""
    if capacity_kwh <= 0:
        return None
    for item in result.day.items:
        if isinstance(item, BatteryPlan) and item.soc_kwh:
            for hour in sorted(item.soc_kwh):
                if item.soc_kwh[hour] >= FULL_RATIO * capacity_kwh:
                    return int(hour) + 1
    return None


def end_percent(result: Result, capacity_kwh: float) -> float | None:
    """État de charge en fin de journée du plan, en % de ``capacity_kwh`` ; None sans batterie."""
    if capacity_kwh <= 0:
        return None
    for item in result.day.items:
        if isinstance(item, BatteryPlan) and item.soc_kwh:
            last = item.soc_kwh[max(item.soc_kwh)]
            return round(float(last) / capacity_kwh * 100, 1)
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


def grid_hours(
    data: PlanningInput, active_from: int, count: int, first: int = 0
) -> tuple[int, int] | None:
    """Les ``count`` heures consécutives les moins chères avant ``active_from``, à partir de
    ``first`` (heure du calcul, pour aujourd'hui) ; la plus proche du matin à prix égal. None si
    la nuit qui reste n'en a pas autant."""
    if count <= 0 or count > active_from - first:
        return None
    prices = data.tariff.expected_hourly(data.day, data.tariff_context)
    starts = range(first, active_from - count + 1)
    best = min(starts, key=lambda s: (sum(prices.get(h, 0.0) for h in range(s, s + count)), -s))
    return best, best + count


def with_grid_charge(
    data: PlanningInput, stored_kwh: float, hours: tuple[int, int], efficiency: float
) -> PlanningInput:
    """Entrée du jour avec ``stored_kwh`` chargés depuis le réseau sur ``hours`` : soutirés ces
    heures-là (avec les pertes), et la batterie, qui ne fonctionne pas encore, part plus haut."""
    start, end = hours
    drawn = stored_kwh / efficiency / (end - start)
    net = {h: v - drawn if start <= h < end else v for h, v in data.net_kwh.items()}
    battery = data.battery
    stored = battery.stored_kwh + stored_kwh
    percent = stored / battery.capacity_kwh * 100 if battery.capacity_kwh > 0 else 0.0
    return replace(
        data, net_kwh=net, battery=replace(battery, stored_kwh=stored, soc_percent=percent)
    )


def with_programmed(data: PlanningInput, option: FullChargeOption) -> PlanningInput:
    """Entrée du jour avec une option programmée (lot 5) : le script la fera appliquer, le plan
    la compte donc comme réglée. Pour aujourd'hui, seulement ce qui reste de ses heures : la
    part déjà faite est dans le niveau mesuré de la batterie."""
    if option.day != data.day or option.from_hour is None or option.to_hour is None:
        return data
    # Avec la prime du jour où la charge complète est due, comme quand l'option a été cherchée
    # (``search``) : sans elle, le plan d'un jour de l'horizon, qui ne connaît pas la dernière
    # charge, dépensait dès le matin l'énergie de la nuit et n'atteignait jamais 100 % (constaté
    # le 17/12/2026 : 71 % à 6h, puis 61 % au plus haut, pour « pleine vers 16h »).
    data = with_priority(data)
    start = max(option.from_hour, data.first_hour)
    if start >= option.to_hour:
        return data
    if option.kind == "hold":
        return without_discharge(data, start, option.to_hour)
    if option.kind != "grid" or not option.energy_kwh:
        return data
    share = (option.to_hour - start) / (option.to_hour - option.from_hour)
    efficiency = from_input(data).battery.charge_efficiency
    room = max(0.0, data.battery.capacity_kwh - data.battery.stored_kwh)
    energy = min(option.energy_kwh * share, room)
    if energy <= 0 or efficiency <= 0:
        return data
    return with_grid_charge(data, energy, (start, option.to_hour), efficiency)


def set_apart(
    state: Mapping[str, Any], before: PlanningInput, after: PlanningInput
) -> dict[str, Any]:
    """Plan gardé dont la consommation de la maison ne compte plus la charge réseau.

    Le calcul l'ajoute à la consommation pour l'acheter (``with_grid_charge``) ; gardée telle
    quelle, la « Maison » prévue montait de 0,9 kW pendant la charge, alors que la mesurée n'en
    compte rien (constaté le 29/12/2026). L'achat prévu et les coûts ne changent pas."""
    drawn = {h: v - after.net_kwh.get(h, 0.0) for h, v in before.net_kwh.items()}
    drawn = {h: v for h, v in drawn.items() if v > 1e-9}
    home = {int(h): float(v) for h, v in (state.get("consommation_baseline_horaire") or {}).items()}
    return {
        **state,
        "consommation_baseline_horaire": {h: v - drawn.get(h, 0.0) for h, v in home.items()},
        GRID_CHARGE: drawn,
    }


def spread_grid_charge(
    state: dict[str, Any], before: PlanningInput, after: PlanningInput, option: FullChargeOption
) -> dict[str, Any]:
    """Plan gardé dont la courbe de la batterie monte pendant la charge réseau réglée.

    Le calcul la compte en faisant partir la batterie plus haut (``with_grid_charge``) : sans
    cela, la courbe du lendemain sautait à minuit (16/12/2026). Chaque heure perd ici la part de
    la charge pas encore faite à sa fin, sans descendre sous le plancher."""
    added = after.battery.stored_kwh - before.battery.stored_kwh
    if option.kind != "grid" or option.to_hour is None or option.from_hour is None or added <= 0:
        return state
    start, end = max(option.from_hour, before.first_hour), option.to_hour
    if start >= end:
        return state
    state = set_apart(state, before, after)
    floor = after.battery.capacity_kwh * after.battery.floor_percent / 100

    def pending(hour: int) -> float:
        return added * min(1.0, max(0.0, (end - 1 - hour) / (end - start)))

    planning = []
    for item in state.get("planning") or []:
        if item.get("equipement") == BATTERY and "soc_horaire_kwh" in item:
            soc = {
                h: round(max(min(float(v), floor), float(v) - pending(int(h))), 3)
                for h, v in item["soc_horaire_kwh"].items()
            }
            item = {**item, "soc_horaire_kwh": soc}
            if item.get("soc_initial_kwh") is not None:
                start_kwh = float(item["soc_initial_kwh"])
                item["soc_initial_kwh"] = round(max(min(start_kwh, floor), start_kwh - added), 3)
        planning.append(item)
    return {**state, "planning": planning}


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


def _hold(data: PlanningInput, base: Result, run: Solve) -> FullChargeOption | None:
    """Pas de décharge de l'ouverture de la plage active jusqu'à l'heure la plus tôt qui
    suffit ; None si même la plage entière ne suffit pas."""
    battery = from_input(data).battery
    # Aujourd'hui, à partir de l'heure du calcul : une plage déjà commencée ne se règle plus.
    low, high = max(battery.active_from, data.first_hour), battery.active_to
    if low >= high:
        return None
    capacity = data.battery.capacity_kwh
    whole = run(without_discharge(data, low, high))
    if not reached(whole, capacity):
        return None
    # Plus la plage sans décharge est courte, moins la batterie manque à la maison.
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
    return FullChargeOption(
        kind="hold",
        day=data.day,
        from_hour=low,
        to_hour=best_end,
        cost_eur=round(_cost(best) - _cost(base), 3),
        max_percent=round(max_percent(best, capacity) or 0.0, 1),
        full_hour=full_hour(best, capacity),
        end_percent=end_percent(best, capacity),
    )


def _grid(data: PlanningInput, base: Result, run: Solve) -> FullChargeOption | None:
    """La plus petite charge depuis le réseau, avant l'ouverture de la plage active, qui
    suffit ; None sans heure de nuit avant elle, ou si même la batterie pleine ne suffit pas."""
    model = from_input(data).battery
    low, capacity = model.active_from, data.battery.capacity_kwh
    power, efficiency = model.charge_max_kw, model.charge_efficiency
    # Puissance choisie pour cette charge, jamais au-delà de la charge maximale.
    chosen = data.battery.full_charge_grid_power_w
    if chosen:
        power = min(power, chosen / 1000)
    # Aujourd'hui (calcul après minuit), seulement les heures de nuit qui restent.
    first = data.first_hour
    if low - first <= 0 or power <= 0 or efficiency <= 0:
        return None
    room = capacity - data.battery.stored_kwh
    most = min(room, power * efficiency * (low - first))
    if most <= 0:
        return None

    def trial(energy: float) -> tuple[Result, tuple[int, int]] | None:
        count = max(1, math.ceil(energy / efficiency / power - 1e-9))
        hours = grid_hours(data, low, count, first)
        if hours is None:
            return None
        found = run(with_grid_charge(data, energy, hours, efficiency))
        return (found, hours) if reached(found, capacity) else None

    best = trial(most)
    if best is None:
        return None
    energy, lower = most, 0.0
    while energy - lower > GRID_STEP_KWH:
        middle = (lower + energy) / 2
        found = trial(middle)
        if found is not None:
            energy, best = middle, found
        else:
            lower = middle
    result, (start, end) = best
    return FullChargeOption(
        kind="grid",
        day=data.day,
        from_hour=start,
        to_hour=end,
        cost_eur=round(_cost(result) - _cost(base), 3),
        max_percent=round(max_percent(result, capacity) or 0.0, 1),
        # Pleine au plus tôt à la fin de la charge : le calcul la fait partir de minuit.
        full_hour=max(full_hour(result, capacity) or end, end),
        energy_kwh=round(energy, 1),
        end_percent=end_percent(result, capacity),
        power_w=round(power * 1000),
    )


def _rank(option: FullChargeOption) -> float:
    """Coût comparé au centime : à égalité, le jour le plus proche. ``cost_eur`` en garde plus,
    pour dire « moins d'un centime » et non « sans surcoût »."""
    return round(option.cost_eur or 0.0, 2)


def _best(found: list[FullChargeOption], late: bool) -> FullChargeOption | None:
    if not found:
        return None
    if late:
        return found[0]  # au plus tôt
    return min(found, key=lambda o: (_rank(o), o.day.toordinal() if o.day else 0))


def search(
    days: Sequence[tuple[PlanningInput, Result]],
    due: date,
    today: date,
    objective: Goal = Objective.COST,
    solve: Solve | None = None,
) -> FullChargeAdvice:
    """Charge complète d'ici ``due`` d'après les plans des ``days`` (aujourd'hui, demain, puis
    l'horizon) ; des options sinon, aujourd'hui (après l'heure du calcul : la charge réseau de
    la nuit en cours, constaté le 16/12/2026) puis les jours suivants. Déjà en retard (échéance
    aujourd'hui ou passée) : sur toute la semaine, au plus tôt."""
    run = solve or _solver(objective)
    late = due <= today
    from_grid = any(data.battery.full_charge_from_grid for data, _ in days)
    until = [(data, result) for data, result in days if late or data.day <= due]
    for data, result in until:
        if reached(result, data.battery.capacity_kwh):
            return FullChargeAdvice(due=due, status="reached", day=data.day, late=late)
    later = [entry for entry in until if entry[0].day >= today]
    candidates = (
        sorted(later, key=lambda entry: entry[0].day)
        if late
        else sorted(later, key=lambda entry: -sum(entry[0].production_kwh.values()))
    )
    holds: list[FullChargeOption] = []
    grids: list[FullChargeOption] = []
    for data, _ in candidates:
        if len(holds) >= MAX_DAYS_FOUND and (not from_grid or len(grids) >= MAX_DAYS_FOUND):
            break
        # Ce jour-là, la charge complète est due : le calcul écarte les appareils du soleil
        # pour la batterie (les jours de l'horizon ne connaissent pas la dernière charge).
        data = with_priority(data)
        battery = from_input(data).battery
        if battery.active_to <= battery.active_from or data.battery.capacity_kwh <= 0:
            continue
        base = run(data)
        if reached(base, data.battery.capacity_kwh):
            # Atteinte sans rien changer à la batterie, dès que le calcul la sait due.
            return FullChargeAdvice(due=due, status="reached", day=data.day, late=late)
        if len(holds) < MAX_DAYS_FOUND and (hold := _hold(data, base, run)) is not None:
            holds.append(hold)
        if from_grid and len(grids) < MAX_DAYS_FOUND and (grid := _grid(data, base, run)):
            grids.append(grid)
    options = [o for o in (_best(holds, late), _best(grids, late)) if o is not None]
    if not options:
        return FullChargeAdvice(due=due, status="impossible", late=late, from_grid=from_grid)
    options.sort(key=_rank)
    if from_grid:
        options.append(_wait(days, due, late, run))
    return FullChargeAdvice(
        due=due, status="variant", late=late, options=options, from_grid=from_grid
    )


def _wait(
    days: Sequence[tuple[PlanningInput, Result]], due: date, late: bool, run: Solve
) -> FullChargeOption:
    """Attendre : le premier jour après l'échéance qui atteint la charge complète sans rien
    changer, dans la semaine ; aucun en retard (toute la semaine est déjà cherchée)."""
    if not late:
        for data, _ in sorted(days, key=lambda entry: entry[0].day):
            if data.day <= due:
                continue
            data = with_priority(data)
            if reached(run(data), data.battery.capacity_kwh):
                return FullChargeOption(kind="wait", day=data.day)
    return FullChargeOption(kind="wait")
