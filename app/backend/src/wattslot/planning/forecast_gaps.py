"""Écarts de la première prévision, expliqués : à quelles heures ils se sont creusés, et ce que les
mesures en disent.

``forecast_accuracy.py`` dit de combien une grandeur s'écarte ; ce module dit quand, et n'avance que
des faits. **Aucune cause n'est supposée** :

- un appareil n'explique un écart que face à ses propres heures de la première prévision
  (``DEVICES_KEY``, gardées depuis le 29/12/2026) ; sans elles, il est seulement dit en marche ;
- ce que les appareils suivis n'ont pas consommé est dit « non attribué », sans deviner à quoi ;
- une charge réglée ou programmée après la première prévision n'est pas une erreur de prévision, et
  un départ choisi, demandé ou annulé ensuite non plus : la décision est dite (``Decisions``).

**Plages** (``ranges``) : heures qui se suivent, avec un écart de même signe d'au moins
``HOUR_KWH``. Une plage est montrée si elle pèse au moins ``RANGE_KWH``, et au moins ``RANGE_SHARE``
de tous les écarts du jour, additionnés sans signe : ceux qui se compensent comptent aussi. Les
trois plus fortes sont gardées, dans l'ordre du jour ; le reste est ``others``, sur les valeurs non
arrondies.

**Batterie** : son niveau s'écarte en points, ses échanges en kWh. Les plages sont celles des
échanges (charge moins décharge), jamais additionnées aux écarts de niveau.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from pydantic import BaseModel

from wattslot.upstream import ancestors, counted

DEVICES_KEY = "appareils"  # dans ``prevision_initiale`` : kWh de chaque heure, par appareil
HOUR_KWH = 0.1  # en dessous, l'écart d'une heure est du bruit
RANGE_KWH = 0.3
RANGE_SHARE = 0.1
MOST_RANGES = 3
MOST_DEVICES = 3
DEVICE_KWH = 0.05  # en dessous, un appareil n'a rien fait
REASON_KWH = 0.1  # un fait n'est cité qu'à partir de là…
REASON_SHARE = 0.2  # … et de cette part de l'écart de la plage
UNATTRIBUTED_SHARE = 0.5
LEVEL_POINTS = 10.0  # niveau de départ assez différent pour changer la suite
OFFSET_SHARE = 0.4  # écarts additionnés sans signe, face à l'énergie de la journée

# Ce que la batterie a fait, face à la prévision : sa charge et sa décharge mesurées, chacune pour
# elle-même. Leur écart net seul dirait « moins chargée » d'une batterie qui s'est déchargée.
Sense = Literal[
    "charged",  # rien n'était prévu
    "charge_more",
    "charge_less",
    "not_charged",  # prévu, pas fait
    "discharged",
    "discharge_more",
    "discharge_less",
    "not_discharged",
    "charged_instead",  # devait se décharger
    "discharged_instead",  # devait se charger
    "both_more",  # plus de charge et moins de décharge
    "both_less",
    "cycled_more",  # plus de l'une et de l'autre
    "cycled_less",
]

Decision = Literal["chosen", "asked", "cancelled", "replanned", "programmed", "set"]


class GapReason(BaseModel):
    """Un fait mesuré pendant une plage. Énergies en kWh, sur les heures de la plage."""

    code: Literal[
        "unplanned",  # a tourné, absent de la première prévision du jour
        "moved",  # a tourné, prévu à d'autres heures (``start_hour`` à ``end_hour``)
        "more",  # prévu à ces heures, a consommé plus
        "less",
        "absent",  # prévu à ces heures, n'a pas tourné du tout
        "elsewhere",  # prévu à ces heures, a tourné à d'autres
        "running",  # a tourné ; la première prévision ne garde pas ses heures
        "announced",  # annoncé ensuite à ces heures : ``kwh`` de plus que cette prévision
        "announced_off",  # annoncé ensuite à l'arrêt, ou à d'autres heures : ``kwh`` de moins
        "unattributed",  # consommé hors des appareils suivis (``total_kwh`` : la maison)
        "grid_charge",  # batterie chargée depuis le réseau, plus que prévu
        "grid_charge_less",
        "flows",  # batterie : écarts de la maison et du soleil aux mêmes heures
        "level",  # batterie : plus pleine, ou plus vide, que prévu au début de la plage
    ]
    device: str | None = None
    kwh: float | None = None
    planned_kwh: float | None = None
    total_kwh: float | None = None
    # Part de ``kwh`` qui pourrait correspondre à ces équipements déclarés sans capteur.
    estimated_kwh: float | None = None
    estimated_for: list[str] = []
    consumption_kwh: float | None = None
    production_kwh: float | None = None
    level_percent: float | None = None
    planned_percent: float | None = None
    start_hour: int | None = None
    end_hour: int | None = None
    # Décision prise après la première prévision ; ``at_min`` : heure de la demande.
    decision: Decision | None = None
    at_min: int | None = None


class GapRange(BaseModel):
    start_hour: int
    end_hour: int
    gap_kwh: float  # mesuré moins prévu
    sense: Sense | None = None  # batterie seulement
    reasons: list[GapReason] = []


@dataclass(frozen=True)
class Decisions:
    """Ce que l'utilisateur, ou un calcul suivant, a décidé après la première prévision."""

    chosen: frozenset[str] = frozenset()  # appareils dont le départ a été choisi
    asked: Mapping[str, int] = field(default_factory=dict)  # appareil → minute de la demande
    cancelled: frozenset[str] = frozenset()
    replanned: Mapping[str, Sequence[tuple[float, float]]] = field(default_factory=dict)
    charge: Mapping[int, Literal["programmed", "set"]] = field(default_factory=dict)
    # Équipement que WattSlot ne place pas → ce que son annonce a changé à la consommation prévue.
    announced: Mapping[str, Mapping[int, float]] = field(default_factory=dict)


@dataclass(frozen=True)
class Facts:
    """Mesures et prévisions par heure, pour expliquer ; ``planned`` absent : la première
    prévision ne garde pas le détail par appareil."""

    consumption: Mapping[int, float] = field(default_factory=dict)
    consumption_gap: Mapping[int, float] = field(default_factory=dict)
    production_gap: Mapping[int, float] = field(default_factory=dict)
    devices: Mapping[str, Mapping[int, float]] = field(default_factory=dict)
    managed: frozenset[str] = frozenset()  # appareils que le calcul place
    # Appareil → celui dont la mesure le compte déjà (``upstream.py``).
    upstream: Mapping[str, str] = field(default_factory=dict)
    # Équipement déclaré sans capteur → son énergie estimée : jamais une mesure, ni une cause sûre.
    estimated: Mapping[str, Mapping[int, float]] = field(default_factory=dict)
    planned: Mapping[str, Sequence[float]] | None = None
    grid_charge: Mapping[int, float] = field(default_factory=dict)
    planned_grid_charge: Mapping[int, float] = field(default_factory=dict)
    levels: Mapping[int, tuple[float, float]] = field(default_factory=dict)  # (mesuré, prévu)
    decisions: Decisions = field(default_factory=Decisions)


def _kwh(value: float) -> float:
    return round(value, 3)


def ranges(gaps: Mapping[int, float]) -> list[tuple[int, int, float]]:
    """Plages (début, fin, écart) à montrer, dans l'ordre du jour."""
    runs: list[list[int]] = []
    for hour in sorted(gaps):
        if abs(gaps[hour]) < HOUR_KWH:
            continue
        last = runs[-1] if runs else None
        if last and last[-1] == hour - 1 and gaps[last[-1]] * gaps[hour] > 0:
            last.append(hour)
        else:
            runs.append([hour])
    least = max(RANGE_KWH, RANGE_SHARE * sum(abs(gap) for gap in gaps.values()))
    found = [(run[0], run[-1] + 1, sum(gaps[h] for h in run)) for run in runs]
    strong = sorted(
        (item for item in found if abs(item[2]) >= least), key=lambda i: abs(i[2]), reverse=True
    )
    return sorted(strong[:MOST_RANGES])


def offset(gaps: Mapping[int, float], total: float) -> bool:
    """Des écarts de sens contraire se cachent-ils dans une grandeur bien prévue au total ?"""
    return bool(ranges(gaps)) and sum(abs(g) for g in gaps.values()) >= OFFSET_SHARE * total > 0


def explained(
    gaps: Mapping[int, float], reasons: Callable[[range, float], list[GapReason]]
) -> tuple[list[GapRange], float | None]:
    """Plages expliquées, et l'écart des autres heures."""
    found = ranges(gaps)
    if not found:
        return [], None
    rest = sum(gaps.values()) - sum(gap for _, _, gap in found)
    return [
        GapRange(
            start_hour=start,
            end_hour=end,
            gap_kwh=_kwh(gap),
            reasons=reasons(range(start, end), gap),
        )
        for start, end, gap in found
    ], _kwh(rest)


def sense(
    hours: range,
    charged: Mapping[int, float],
    discharged: Mapping[int, float],
    planned: Mapping[int, float],
) -> Sense:
    """Ce que la batterie a fait pendant ces heures. ``planned`` : charge moins décharge prévue,
    qui ne fait que l'une des deux dans une heure."""
    known = [h for h in hours if h in charged and h in discharged]
    filled, given = sum(charged[h] for h in known), sum(discharged[h] for h in known)
    due_in = sum(max(planned[h], 0.0) for h in known)
    due_out = sum(max(-planned[h], 0.0) for h in known)
    more_in, more_out = filled - due_in, given - due_out
    gap = more_in - more_out
    by_charge, by_discharge = _counts(more_in, gap), _counts(more_out, gap)
    if by_charge and by_discharge:
        if more_in * more_out > 0:
            return "cycled_more" if more_in > 0 else "cycled_less"
        if gap > 0:
            return "charged_instead" if max(due_in, given) < REASON_KWH else "both_more"
        return "discharged_instead" if max(due_out, filled) < REASON_KWH else "both_less"
    if by_charge if by_charge != by_discharge else abs(more_in) >= abs(more_out):
        if more_in > 0:
            return "charged" if due_in < REASON_KWH else "charge_more"
        return "not_charged" if filled < REASON_KWH else "charge_less"
    if more_out > 0:
        return "discharged" if due_out < REASON_KWH else "discharge_more"
    return "not_discharged" if given < REASON_KWH else "discharge_less"


def _counts(value: float, gap: float) -> bool:
    return abs(value) >= max(REASON_KWH, REASON_SHARE * abs(gap))


def _over(series: Mapping[int, float], hours: range) -> float:
    return sum(series.get(h, 0.0) for h in hours)


def _planned_span(series: Sequence[float]) -> tuple[int, int]:
    """Premier bloc prévu de la journée."""
    start = next(h for h, kwh in enumerate(series) if kwh > 0)
    end = start
    while end < len(series) and series[end] > 0:
        end += 1
    return start, end


def _decision(name: str, hours: range, facts: Facts, ran: bool) -> dict[str, object]:
    """Décision qui déplace la marche d'un appareil, ou qui l'annule."""
    made = facts.decisions
    if not ran:
        if name in made.cancelled:
            return {"decision": "cancelled"}
        # Pas à ses heures prévues parce qu'une autre heure a été choisie.
        moved = name in made.chosen and sum(facts.devices[name].values()) >= DEVICE_KWH
        return {"decision": "chosen"} if moved else {}
    if name in made.chosen:
        return {"decision": "chosen"}
    if name in made.asked:
        return {"decision": "asked", "at_min": made.asked[name]}
    if any(start < hours.stop and end > hours.start for start, end in made.replanned.get(name, ())):
        return {"decision": "replanned"}
    return {}


def _device(
    name: str, hours: range, facts: Facts, planned: Sequence[float]
) -> tuple[float, GapReason]:
    """Écart d'un appareil pendant ces heures, face à ses heures de la première prévision."""
    measured = facts.devices[name]
    ran, due = _over(measured, hours), sum(planned[h] for h in hours)
    values: dict[str, object] = {
        "device": name,
        "kwh": _kwh(ran),
        "planned_kwh": _kwh(due),
    }
    if due < DEVICE_KWH or ran < DEVICE_KWH:  # à ses heures prévues, rien n'a été décidé
        values |= _decision(name, hours, facts, ran >= DEVICE_KWH)
    if due < DEVICE_KWH:
        if sum(planned) < DEVICE_KWH:
            code = "unplanned"
        else:
            code = "moved"
            values["start_hour"], values["end_hour"] = _planned_span(planned)
    elif ran < DEVICE_KWH:
        code = "elsewhere" if sum(measured.values()) >= DEVICE_KWH else "absent"
    else:
        code = "more" if ran > due else "less"
    return ran - due, GapReason.model_validate({"code": code, **values})


def consumption_reasons(facts: Facts) -> Callable[[range, float], list[GapReason]]:
    def reasons(hours: range, gap: float) -> list[GapReason]:
        followed = facts.managed.intersection(facts.devices)
        # Derrière un autre appareil piloté : l'écart de celui-ci le compte déjà.
        names = [
            name
            for name in facts.devices
            if name in followed and followed.isdisjoint(ancestors(name, facts.upstream))
        ]
        found: list[tuple[float, GapReason]] = []
        if facts.planned is not None:
            for name in names:
                if name in facts.planned:
                    own, reason = _device(name, hours, facts, facts.planned[name])
                    if own * gap > 0 and _counts(own, gap):
                        found.append((abs(own), reason))
        elif gap > 0:
            for name in names:
                ran = _over(facts.devices[name], hours)
                if _counts(ran, gap):
                    found.append((ran, GapReason(code="running", device=name, kwh=_kwh(ran))))
        found.sort(key=lambda item: item[0], reverse=True)
        kept = [reason for _, reason in found[:MOST_DEVICES]]
        for name, change in facts.decisions.announced.items():
            told = _over(change, hours)
            if told * gap > 0 and _counts(told, gap):
                code: Literal["announced", "announced_off"] = (
                    "announced" if told > 0 else "announced_off"
                )
                kept.append(GapReason(code=code, device=name, kwh=_kwh(abs(told))))
        total = _over(facts.consumption, hours)
        once = counted(facts.devices, facts.upstream)
        rest = total - sum(_over(series, hours) for series in once.values())
        # Sans les heures prévues des appareils, rien ne dit ce qu'ils expliquent : le reste n'est
        # cité que s'il fait la plus grande part de la consommation.
        missing = (
            min(rest, gap - sum(size for size, _ in found)) >= UNATTRIBUTED_SHARE * gap
            if facts.planned is not None
            else rest >= UNATTRIBUTED_SHARE * total
        )
        if gap > 0 and facts.devices and missing and _counts(rest, gap):
            guessed = {
                name: own
                for name, series in facts.estimated.items()
                if (own := _over(series, hours)) >= REASON_KWH
            }
            kept.append(
                GapReason(
                    code="unattributed",
                    kwh=_kwh(rest),
                    total_kwh=_kwh(total),
                    estimated_kwh=_kwh(min(rest, sum(guessed.values()))) if guessed else None,
                    estimated_for=sorted(guessed, key=lambda name: -guessed[name]),
                )
            )
        return kept

    return reasons


def battery_reasons(facts: Facts) -> Callable[[range, float], list[GapReason]]:
    def reasons(hours: range, gap: float) -> list[GapReason]:
        bought, due = _over(facts.grid_charge, hours), _over(facts.planned_grid_charge, hours)
        kept = []
        if (bought - due) * gap > 0 and _counts(bought - due, gap):
            decided = {facts.decisions.charge[h] for h in hours if h in facts.decisions.charge}
            more = bought > due
            kept.append(
                GapReason(
                    code="grid_charge" if more else "grid_charge_less",
                    kwh=_kwh(bought),
                    planned_kwh=_kwh(due),
                    # Réglée ensuite : la première prévision ne pouvait pas la connaître.
                    decision=min(decided) if more and due < REASON_KWH and decided else None,
                )
            )
        left = gap - (bought - due)
        used, sun = _over(facts.consumption_gap, hours), _over(facts.production_gap, hours)
        if (sun - used) * left > 0 and _counts(left, gap) and _counts(sun - used, gap):
            kept.append(
                GapReason(code="flows", consumption_kwh=_kwh(used), production_kwh=_kwh(sun))
            )
        # Niveaux à la fin de l'heure d'avant. Plus pleine que prévu, elle décharge davantage.
        level, due_level = facts.levels.get(hours.start - 1, (0.0, 0.0))
        if not kept and abs(level - due_level) >= LEVEL_POINTS and (level - due_level) * gap < 0:
            kept.append(
                GapReason(
                    code="level",
                    level_percent=round(level, 1),
                    planned_percent=round(due_level, 1),
                    start_hour=hours.start,
                )
            )
        return kept

    return reasons
