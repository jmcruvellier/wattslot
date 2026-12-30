"""Affectation des tâches en attente à un seul jour (planning sur plusieurs jours).

Réécriture de ``affectation.py`` (v1), son oracle dans les tests. Une tâche en attente
(lave-linge, sèche-linge, lave-vaisselle sans échéance) est affectée à un jour, entre
aujourd'hui et sa date limite :

- **date de référence** : le besoin détecté (description de la tâche dans HA), sinon le jour
  où l'application a vu la tâche pour la première fois (mémorisé) ; elle ne bouge plus, une
  tâche ne peut donc pas être reportée indéfiniment ;
- **jours candidats** : d'aujourd'hui à référence + ``MAX_DELAY_DAYS`` (aujourd'hui seulement
  une fois la limite dépassée), parmi ceux dont la prévision est connue ;
- **couverture** d'un jour : part de l'énergie du cycle couverte par le surplus solaire sur
  le meilleur créneau de ce jour (pour aujourd'hui, sur les heures restantes) ;
- **score** = couverture moins ``DAY_PENALTY`` par jour de retard ; à égalité, le plus tôt ;
- **stabilité** : un jour déjà choisi n'est quitté que pour un score meilleur d'au moins
  ``STABILITY_MARGIN`` ;
- **verrouillage** : une tâche lancée aujourd'hui (bloc gelé ou cycle réel reconnu), ou qui
  dépend d'une tâche lancée, reste aujourd'hui ; une tâche dont l'utilisateur a choisi le départ
  un jour donné (``choices.py``) reste ce jour-là ;
- **contraintes horaires** strictes de l'équipement (``time_constraints.py``) : un départ
  qu'elles interdisent ne compte pas, et un jour où elles n'en laissent aucun n'est pas
  candidat. Sans cela, une demande faite le soir pour un équipement « terminé avant 12 h »
  restait sur aujourd'hui, où le calcul ne pouvait plus la placer (issue 273) ;
- **heure limite** d'une demande (``TaskRequest.finish_hour``) : comptée ici comme une
  contrainte stricte, pour choisir un jour où elle tient ; si aucun ne convient, la tâche
  reste sur aujourd'hui, où le calcul la place au mieux et signale le dépassement ;
- **demande datée** (``TaskRequest.latest``, lot 2 de l'issue 427) : candidate d'aujourd'hui à
  sa date, sans tolérance de report ; son heure limite ne vaut que le jour de sa date
  (``finish_on``) — demandée le soir pour demain avant 19 h, elle peut tourner ce soir.

Un sèche-linge qui dépend d'un lave-linge en attente lui est lié : le couple est évalué
ensemble et affecté au même jour. Le surplus est celui du jour avant la batterie, comme en v1.

**Selon l'objectif** (``weights``, lot 1 de l'issue 427) : chaque jour candidat est noté comme
le moteur notera son plan, avec les mêmes poids par heure (``engine.hourly_terms``) — en coût,
les heures creuses de ce soir et la couleur Tempo de demain comptent, là où la couverture
solaire les ignorait. Note d'un départ : l'énergie tirée du réseau pondérée par le poids d'un kWh
soutiré, moins le surplus absorbé pondéré par celui d'un kWh injecté ; le soleil prévu des jours
suivants n'y compte qu'en partie (``SOLAR_TRUST``) : une vaisselle ne quitte pas les heures
creuses sûres de ce soir pour un soleil incertain. Pénalité de retard et marge de stabilité
gardent leur sens, ramenées au poids moyen d'un kWh aujourd'hui fois l'énergie du cycle. Sans
``weights`` : la couverture solaire seule, comme la v1 (oracle des tests).
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

from wattslot.planning.cycles import DAY_MIN, mean_scale, ran_around
from wattslot.planning.inputs import PlanningInput, TaskRequest
from wattslot.planning.occurrences import numbered, today_tasks
from wattslot.planning.problem import characteristics, real_cycles
from wattslot.planning.reference import REFERENCE, Reference, task_key
from wattslot.time_constraints import TimeConstraint

DAY_PENALTY = 0.25
STABILITY_MARGIN = 0.10
MAX_DELAY_DAYS = 2

# Part du surplus prévu comptée selon le jour : aujourd'hui, demain, puis au-delà.
SOLAR_TRUST = (1.0, 0.8)
SOLAR_TRUST_LATER = 0.7

Surplus = Mapping[int, float]  # kWh de surplus par heure (heures sans donnée absentes)
Cycle = tuple[int, float]  # (durée du créneau en minutes, puissance en kW)
# Créneau [début, fin) en minutes interdit par une contrainte stricte de l'équipement ?
Blocked = Callable[[int, int], bool]
# Note d'un départ (début, durée en minutes, puissance en kW), à maximiser.
Score = Callable[[int, int, float], tuple[float, ...]]


@dataclass(frozen=True)
class DayWeights:
    """Poids d'un kWh soutiré (``imported``) et d'un kWh injecté (``exported``) à chaque heure
    d'un jour candidat, selon l'objectif (``engine.hourly_terms``)."""

    imported: Mapping[int, float]
    exported: Mapping[int, float]


def solar_trust(offset: int) -> float:
    """Part du surplus prévu comptée ``offset`` jours après aujourd'hui."""
    return SOLAR_TRUST[offset] if offset < len(SOLAR_TRUST) else SOLAR_TRUST_LATER


def hard_blocked(
    constraints: Sequence[TimeConstraint], finish_min: int | None = None
) -> Blocked | None:
    """Test des contraintes strictes d'un équipement, comme ``Problem.hard_blocks``, et de
    l'heure limite de la demande (``finish_min``, minute du jour) ; None sans l'un ni l'autre."""
    hard = [c for c in constraints if c.hard]
    if not hard and finish_min is None:
        return None
    return lambda start_min, end_min: (
        (finish_min is not None and end_min > finish_min)
        or any(c.blocks(start_min, end_min) for c in hard)
    )


@dataclass(frozen=True)
class Assignment:
    day: date
    reference: date
    task: str
    coverage: float | None  # couverture du jour choisi
    coverage_today: float | None


@dataclass(frozen=True)
class Previous:
    """Ce qu'on retient d'une affectation d'une exécution à l'autre."""

    day: date | None = None
    reference: date | None = None


def slot_minutes(cycle_min: float, reference: Reference = REFERENCE) -> int:
    return max(1, min(reference.cycle_max_hours * 60, round(cycle_min)))


def _starts(earliest_min: int) -> list[int]:
    first_full_hour = math.ceil(earliest_min / 60) * 60
    return [earliest_min] + [m for m in range(first_full_hour, DAY_MIN, 60) if m != earliest_min]


def slot_score(
    start_min: int, duration_min: int, surplus: Surplus, power_kw: float
) -> tuple[float, float]:
    """(surplus absorbable, surplus brut) sur le créneau, chaque heure pondérée par la part
    qu'en occupe le cycle."""
    end_min = start_min + duration_min
    raw = absorbed = 0.0
    for hour in range(start_min // 60, math.ceil(end_min / 60)):
        part = (min(end_min, (hour + 1) * 60) - max(start_min, hour * 60)) / 60
        raw += part * surplus.get(hour, 0.0)
        absorbed += part * min(surplus.get(hour, 0.0), power_kw)
    return absorbed, raw


def slot_cost(
    start_min: int,
    duration_min: int,
    surplus: Surplus,
    power_kw: float,
    weights: DayWeights,
    trust: float = 1.0,
) -> float:
    """Note d'un départ selon l'objectif (plus bas : meilleur) : par heure du créneau, l'énergie
    tirée du réseau fois le poids d'un kWh soutiré, moins le surplus absorbé (compté à
    ``trust``) fois celui d'un kWh injecté — l'injection qu'il évite. En coût : ce que le cycle
    coûte, revente perdue comprise."""
    end_min = start_min + duration_min
    total = 0.0
    for hour in range(start_min // 60, math.ceil(end_min / 60)):
        part = (min(end_min, (hour + 1) * 60) - max(start_min, hour * 60)) / 60
        absorbed = part * min(surplus.get(hour, 0.0), power_kw) * trust
        drawn = part * power_kw - absorbed
        imported, exported = weights.imported.get(hour, 0.0), weights.exported.get(hour, 0.0)
        total += drawn * imported - absorbed * exported
    return total


def best_start(
    duration_min: int,
    surplus: Surplus,
    earliest_min: int,
    power_kw: float,
    blocked: Blocked | None = None,
    score_of: Score | None = None,
) -> int | None:
    """Départ qui absorbe le plus de surplus (au plus tôt, puis chaque heure pile), ou None
    si le cycle ne tient plus dans la journée ou si ``blocked`` interdit tous les départs ;
    ``score_of`` : une autre note à maximiser (selon l'objectif)."""
    best: int | None = None
    best_score: tuple[float, ...] | None = None
    for start in _starts(earliest_min):
        if start + duration_min > DAY_MIN:
            break
        if blocked is not None and blocked(start, start + duration_min):
            continue
        score = (
            score_of(start, duration_min, power_kw)
            if score_of is not None
            else slot_score(start, duration_min, surplus, power_kw)
        )
        if best_score is None or score > best_score:
            best, best_score = start, score
    return best


def best_start_with_next(
    duration_min: int,
    power_kw: float,
    following: Cycle,
    surplus: Surplus,
    earliest_min: int,
    blocked: Blocked | None = None,
    following_blocked: Blocked | None = None,
    score_of: Score | None = None,
) -> int | None:
    """Départ d'une tâche choisi avec celui de la suivante (qui démarre dès sa fin au plus
    tôt) ; repli sur la tâche seule si aucun couple ne tient. ``score_of`` : comme
    ``best_start``."""
    following_min, following_kw = following

    def scored(start: int, duration: int, power: float) -> tuple[float, ...]:
        if score_of is not None:
            return score_of(start, duration, power)
        return slot_score(start, duration, surplus, power)

    best: int | None = None
    best_score: tuple[float, ...] | None = None
    for start in _starts(earliest_min):
        if start + duration_min > DAY_MIN:
            break
        if blocked is not None and blocked(start, start + duration_min):
            continue
        next_start = best_start(
            following_min, surplus, start + duration_min, following_kw, following_blocked, score_of
        )
        if next_start is None:
            if following_blocked is None:
                break  # la suivante ne tient plus dans la journée, ni après un départ plus tardif
            continue  # écartée par ses contraintes : un départ plus tardif peut lui convenir
        first = scored(start, duration_min, power_kw)
        second = scored(next_start, following_min, following_kw)
        score = tuple(x + y for x, y in zip(first, second, strict=True))
        if best_score is None or score > best_score:
            best_score, best = score, start
    if best is None:
        return best_start(duration_min, surplus, earliest_min, power_kw, blocked, score_of)
    return best


def coverage(
    surplus: Surplus,
    cycles: Sequence[Cycle],
    earliest_min: int,
    blocked: Sequence[Blocked | None] = (),
) -> float | None:
    """Part (0 à 1) de l'énergie des cycles (un seul, ou un couple) couverte par le surplus
    sur le meilleur créneau du jour ; None s'ils ne tiennent pas. ``blocked`` : par cycle,
    le test de ses contraintes strictes (``hard_blocked``)."""
    (duration, power), *following = cycles
    first_blocked = blocked[0] if blocked else None
    if following:
        next_duration, next_power = following[0]
        next_blocked = blocked[1] if len(blocked) > 1 else None
        start = best_start_with_next(
            duration,
            power,
            (next_duration, next_power),
            surplus,
            earliest_min,
            first_blocked,
            next_blocked,
        )
        if start is None:
            return None
        next_start = best_start(next_duration, surplus, start + duration, next_power, next_blocked)
        if next_start is None:
            return None
        absorbed = (
            slot_score(start, duration, surplus, power)[0]
            + slot_score(next_start, next_duration, surplus, next_power)[0]
        )
        energy = power * duration / 60 + next_power * next_duration / 60
    else:
        start = best_start(duration, surplus, earliest_min, power, first_blocked)
        if start is None:
            return None
        absorbed = slot_score(start, duration, surplus, power)[0]
        energy = power * duration / 60
    return min(1.0, absorbed / energy) if energy > 0 else None


def day_cost(
    surplus: Surplus,
    cycles: Sequence[Cycle],
    earliest_min: int,
    weights: DayWeights,
    trust: float = 1.0,
    blocked: Sequence[Blocked | None] = (),
    scale: Sequence[float] | None = None,
) -> float | None:
    """Note du jour selon l'objectif (plus bas : meilleur) : celle des meilleurs départs des
    cycles (un seul, ou un couple), comme ``coverage`` ; None s'ils ne tiennent pas.
    ``scale`` : facteurs d'énergie horaires d'un chauffe-eau thermodynamique (issue 455), une
    tâche seule : la puissance d'un départ est multipliée par le facteur moyen de son créneau."""

    def cost(start: int, duration: int, power: float) -> float:
        if scale is not None:
            power *= mean_scale(scale, start, start + duration)
        return slot_cost(start, duration, surplus, power, weights, trust)

    def score_of(start: int, duration: int, power: float) -> tuple[float, ...]:
        return (-cost(start, duration, power),)

    (duration, power), *following = cycles
    first_blocked = blocked[0] if blocked else None
    if following:
        next_duration, next_power = following[0]
        next_blocked = blocked[1] if len(blocked) > 1 else None
        start = best_start_with_next(
            duration,
            power,
            (next_duration, next_power),
            surplus,
            earliest_min,
            first_blocked,
            next_blocked,
            score_of,
        )
        if start is None:
            return None
        next_start = best_start(
            next_duration, surplus, start + duration, next_power, next_blocked, score_of
        )
        if next_start is None:
            return None
        return cost(start, duration, power) + cost(next_start, next_duration, next_power)
    start = best_start(duration, surplus, earliest_min, power, first_blocked, score_of)
    return None if start is None else cost(start, duration, power)


def _groups(tasks: Sequence[TaskRequest]) -> list[list[TaskRequest]]:
    """Un lave-linge et le sèche-linge en attente qui en dépend forment un groupe (le
    lave-linge d'abord) ; les autres tâches sont seules. Avec plusieurs cycles d'un même
    équipement, ils sont appariés dans l'ordre : le premier sèche-linge en attente avec le
    premier lave-linge en attente, le deuxième avec le deuxième."""
    by_key: dict[str, list[TaskRequest]] = {}
    for t in tasks:
        by_key.setdefault(task_key(t.name), []).append(t)
    parents: dict[int, TaskRequest] = {}
    taken: dict[tuple[str, str], int] = {}  # (équipement, équipement suivi) → déjà appariés
    for t in tasks:
        parent = task_key(t.depends_on or "")
        if parent and parent != task_key(t.name) and parent in by_key:
            index = taken.get((task_key(t.name), parent), 0)
            taken[task_key(t.name), parent] = index + 1
            if index < len(by_key[parent]):
                parents[id(t)] = by_key[parent][index]
    groups: list[list[TaskRequest]] = []
    seen: set[int] = set()
    for t in tasks:
        if id(t) in seen or id(t) in parents:
            continue
        group = [t] + [d for d in tasks if parents.get(id(d)) is t]
        seen.update(id(x) for x in group)
        groups.append(group)
    groups += [[t] for t in tasks if id(t) not in seen]  # chaîne ou cycle : seules
    return groups


def reference_day(task: TaskRequest, memory: Mapping[str, Previous], today: date) -> date:
    if task.needed_since is not None:
        return task.needed_since
    known = memory.get(task.uid or "")
    return known.reference if known is not None and known.reference is not None else today


def decide(
    tasks: Sequence[TaskRequest],
    surplus_by_day: Mapping[date, Surplus],
    today: date,
    first_hour: int,
    cycles: Mapping[str, tuple[float, float]],
    memory: Mapping[str, Previous],
    locked: set[str],
    reference: Reference = REFERENCE,
    delays: Mapping[str, int] | None = None,
    pinned: Mapping[str, date] | None = None,
    launched: set[str] | None = None,
    constraints: Mapping[str, Sequence[TimeConstraint]] | None = None,
    weights: Mapping[date, DayWeights] | None = None,
    in_money: bool = False,
    scales: Mapping[date, Mapping[str, Sequence[float]]] | None = None,
) -> tuple[dict[str, Assignment], list[dict[str, Any]]]:
    """(affectations par uid, avertissements de report).

    ``cycles`` : (énergie, durée en minutes) par nom de tâche, pour celles qui ont un profil ;
    ``memory`` : affectations précédentes ; ``locked`` : clés des équipements lancés ;
    ``delays`` : tolérance de report par nom de tâche (lot 3.5), sinon ``MAX_DELAY_DAYS`` ;
    ``pinned`` : jour du départ choisi par l'utilisateur, par nom de tâche ;
    ``launched`` : uid des tâches lancées (``launched_uids``) — avec lui, une tâche n'est
    verrouillée que si elle-même est lancée, pas une autre du même équipement ; celle qui en
    suit une autre, sans tâche en attente à suivre, reste verrouillée par ``locked`` ;
    ``constraints`` : contraintes horaires par nom de tâche — un jour où les strictes ne
    laissent aucun départ n'est pas candidat ;
    ``weights`` : poids par heure de chaque jour selon l'objectif — les jours sont alors notés
    comme le moteur notera leur plan (un jour sans poids n'est pas candidat), sinon sur la
    couverture solaire comme la v1 ; ``in_money`` : ces notes sont des coûts (objectif coût),
    l'avertissement de report les cite.
    """
    assignments: dict[str, Assignment] = {}
    reports: list[dict[str, Any]] = []
    # Demandes datées d'un même équipement : dans l'ordre de leurs dates, chacune pas avant le
    # jour de la précédente, ni ce jour-là si sa date est plus tardive. Chacune choisissait son
    # jour seule : les demandes des jours suivants se regroupaient toutes sur le meilleur jour
    # (09/12/2026 : trois chauffe-eau, deux lave-linge et deux sèche-linge le même jour).
    placed: dict[str, tuple[date, date | None]] = {}  # équipement → (jour, date de sa demande)

    def order(group: list[TaskRequest]) -> date:
        return min((t.latest for t in group if t.latest is not None), default=date.max)

    for group in sorted(_groups([t for t in tasks if t.uid]), key=order):
        if any(t.name not in cycles for t in group):
            continue  # profil indisponible : le calcul l'avertit déjà
        group_cycles: list[Cycle] = []
        for t in group:
            energy, cycle_min = cycles[t.name]
            duration = slot_minutes(cycle_min, reference)
            group_cycles.append((duration, energy * 60 / duration))

        def blocked_on(day: date, group: list[TaskRequest] = group) -> list[Blocked | None]:
            # Heure limite d'une demande datée : le jour de sa date seulement (``finish_on``).
            return [
                hard_blocked(
                    (constraints or {}).get(t.name, ()),
                    finish * 60 if (finish := t.finish_on(day)) is not None else None,
                )
                for t in group
            ]

        ref = min(reference_day(t, memory, today) for t in group)
        dated = [t.latest for t in group if t.latest is not None]
        earliest = today
        if dated:
            # Demande datée : d'aujourd'hui à sa date, sans tolérance de report, et pas avant
            # la demande datée précédente du même équipement.
            limit = max(today, min(dated))
            for key in {task_key(t.name) for t in group}:
                if key in placed:
                    day_before, date_before = placed[key]
                    later = date_before is not None and date_before < min(dated)
                    earliest = max(
                        earliest, day_before + timedelta(days=1) if later else day_before
                    )
            earliest = min(earliest, limit)
        else:
            delay = min((delays or {}).get(t.name, MAX_DELAY_DAYS) for t in group)
            limit = max(today, ref + timedelta(days=delay))
        candidates = sorted(d for d in surplus_by_day if earliest <= d <= limit)
        coverages = {
            d: coverage(
                surplus_by_day[d],
                group_cycles,
                first_hour * 60 if d == today else 0,
                blocked_on(d),
            )
            for d in candidates
        }
        margin = STABILITY_MARGIN
        costs: dict[date, float] = {}
        if weights is None:
            scores = {
                d: c - DAY_PENALTY * (d - today).days for d, c in coverages.items() if c is not None
            }
        else:
            # Chauffe-eau thermodynamique : l'énergie de chaque départ selon la température
            # prévue ce jour-là (une tâche seule ; issue 455).
            single = group[0].name if len(group) == 1 else None

            def scale_on(day: date, single: str | None = single) -> Sequence[float] | None:
                return (scales or {}).get(day, {}).get(single) if single else None

            costs = _costs(
                group_cycles,
                blocked_on,
                surplus_by_day,
                weights,
                candidates,
                today,
                first_hour,
                scale_on,
            )
            # Pénalité et marge au poids moyen d'un kWh aujourd'hui (ou du premier jour noté),
            # fois l'énergie du cycle : « un quart du cycle au prix moyen par jour de retard ».
            unit = _unit(group_cycles, weights, today, sorted(costs))
            scores = {d: -(c + DAY_PENALTY * unit * (d - today).days) for d, c in costs.items()}
            margin = STABILITY_MARGIN * unit
        keys = {task_key(t.name) for t in group}
        is_locked = any(
            (t.uid in launched if launched is not None else task_key(t.name) in locked)
            or (
                task_key(t.depends_on or "") in locked
                and (launched is None or task_key(t.depends_on or "") not in keys)
            )
            for t in group
        )
        chosen_days = sorted((pinned or {})[t.ident] for t in group if t.ident in (pinned or {}))
        if is_locked:
            day = today  # lancé
        elif not scores:
            day = earliest  # aucun jour ne convient : au plus tôt
        elif chosen_days and chosen_days[0] >= today:
            day = chosen_days[0]  # départ choisi ce jour-là
        else:
            day = max(scores, key=lambda d: (scores[d], -d.toordinal()))
            previous = memory.get(group[0].uid or "")
            before = previous.day if previous is not None else None
            if before in scores and before != day and scores[day] < scores[before] + margin:
                day = before
        if dated:
            for key in {task_key(t.name) for t in group}:
                placed[key] = (day, min(dated))
        for t in group:
            assignments[t.uid or ""] = Assignment(
                day=day,
                reference=ref,
                task=t.name,
                coverage=coverages.get(day),
                coverage_today=coverages.get(today),
            )
            # Demande datée « au plus tard » placée d'ici sa date : pas reportée, elle tourne avant
            # sa limite ; « Chauffe-eau reporté au jeudi : plus assez de temps aujourd'hui » ne
            # voulait rien dire pour elle (09/12/2026).
            if day > today and not dated:
                if in_money and day in costs and today in costs:
                    # Coût du groupe, cité pour la première tâche seulement : un couple
                    # lave-linge et sèche-linge coûte ensemble.
                    reports.append(
                        _report_cost(t.name, day, costs[day], costs[today])
                        if t is group[0]
                        else _report(t.name, day, coverages.get(day), coverages.get(today))
                    )
                else:
                    reports.append(_report(t.name, day, coverages.get(day), coverages.get(today)))
    return assignments, reports


def _costs(
    group_cycles: Sequence[Cycle],
    blocked_on: Callable[[date], Sequence[Blocked | None]],
    surplus_by_day: Mapping[date, Surplus],
    weights: Mapping[date, DayWeights],
    candidates: Sequence[date],
    today: date,
    first_hour: int,
    scale_on: Callable[[date], Sequence[float] | None] = lambda _: None,
) -> dict[date, float]:
    """Note de chaque jour candidat qui a ses poids et où les cycles tiennent."""
    found: dict[date, float] = {}
    for d in candidates:
        if d not in weights:
            continue
        cost = day_cost(
            surplus_by_day[d],
            group_cycles,
            first_hour * 60 if d == today else 0,
            weights[d],
            solar_trust((d - today).days),
            blocked_on(d),
            scale_on(d),
        )
        if cost is not None:
            found[d] = cost
    return found


def _unit(
    group_cycles: Sequence[Cycle],
    weights: Mapping[date, DayWeights],
    today: date,
    noted: Sequence[date],
) -> float:
    """Énergie des cycles fois le poids moyen d'un kWh soutiré aujourd'hui (à défaut, le
    premier jour noté) : l'unité de la pénalité de retard et de la marge de stabilité."""
    energy = sum(power * duration / 60 for duration, power in group_cycles)
    day = today if today in weights else (noted[0] if noted else None)
    if day is None:
        return 0.0
    imported = weights[day].imported
    return energy * (sum(imported.values()) / len(imported) if imported else 0.0)


def _report_cost(task: str, day: date, cost_day: float, cost_today: float) -> dict[str, Any]:
    return {
        "code": "tache_reportee_cout",
        "params": {
            "equipement": task,
            "jour": day.isoformat(),
            # Le texte seul arrondit : un coût de 0,004 € n'est pas nul.
            "cout_jour": round(cost_day, 6),
            "cout_auj": round(cost_today, 6),
        },
    }


def _report(
    task: str, day: date, coverage_day: float | None, coverage_today: float | None
) -> dict[str, Any]:
    if coverage_today is None:
        return {
            "code": "tache_reportee_sans_creneau",
            "params": {"equipement": task, "jour": day.isoformat()},
        }
    return {
        "code": "tache_reportee",
        "params": {
            "equipement": task,
            "jour": day.isoformat(),
            "pct_jour": f"{(coverage_day or 0.0) * 100:.0f}",
            "pct_auj": f"{coverage_today * 100:.0f}",
        },
    }


def task_cycles(
    data: PlanningInput, reference: Reference = REFERENCE
) -> dict[str, tuple[float, float]]:
    """(énergie, durée en minutes) des tâches en attente qui ont un profil exploitable."""
    found = {}
    for task in data.waiting_tasks:
        cycle = characteristics(task.name, data, reference)
        if cycle is not None:
            found[task.name] = cycle
    return found


def launched_tasks(data: PlanningInput, reference: Reference = REFERENCE) -> list[TaskRequest]:
    """Tâches lancées aujourd'hui : bloc gelé d'une tâche active (pour un appareil mesuré,
    seulement s'il a tourné autour du départ annoncé), ou cycle réel reconnu d'une tâche en
    attente (même seuil que le recalage). Un cycle réel ne compte que pour une tâche : celle
    d'un autre cycle du même équipement n'est pas lancée par lui."""
    data = numbered(data)
    active = {t.ident: t for t in today_tasks(data)}
    blocks = [item for item in data.frozen if item.ident in active]
    now = data.real_updated_at
    if now is None or now.date() != data.day:
        return [active[item.ident] for item in blocks]
    real = real_cycles(data, reference)
    # Appareil mesuré : un départ annoncé resté sans activité n'est pas un lancement.
    found = [
        active[item.ident]
        for item in blocks
        if item.name not in data.measured
        or ran_around(
            real.around(item.ident, item.name),
            item.start_min if item.start_min is not None else item.start_hour * 60,
            now,
        )
    ]
    seen = {task.ident for task in found}
    for task in data.waiting_tasks:
        if task.ident not in seen and real.of(task.ident) is not None:
            found.append(task)
            seen.add(task.ident)
    return found


def launched_keys(data: PlanningInput, reference: Reference = REFERENCE) -> set[str]:
    """Clés des équipements lancés aujourd'hui (``launched_tasks``)."""
    return {task_key(task.name) for task in launched_tasks(data, reference)}


def launched_uids(data: PlanningInput, reference: Reference = REFERENCE) -> set[str]:
    """Uid des tâches lancées aujourd'hui (``launched_tasks``), et des tâches datées du jour
    dont le cycle réel est reconnu sans bloc gelé : un départ dans l'heure du calcul n'a pas
    encore de bloc gelé (celui de 10 h au calcul de 10 h 59). La demande « ce jour-là » d'un
    lave-linge en cours depuis 10 h restait sans lancement noté jusqu'au calcul de 11 h 59 ;
    marquée « Fait » entre-temps, elle disparaissait de la journée (13/12/2026)."""
    found = {task.uid for task in launched_tasks(data, reference) if task.uid}
    data = numbered(data)
    now = data.real_updated_at
    if now is None or now.date() != data.day:
        return found
    real = real_cycles(data, reference)
    found.update(
        task.uid
        for task in today_tasks(data)
        if task.uid and task.due == data.day and real.of(task.ident) is not None
    )
    return found
