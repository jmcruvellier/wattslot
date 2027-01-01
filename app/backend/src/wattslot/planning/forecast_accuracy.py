"""Précision constatée : la première prévision du jour face à ce qui a été mesuré.

À ne pas confondre avec la confiance (``forecast_quality.py``), qui juge d'avance les données dont
le calcul disposait. Ici rien n'est supposé : sans première prévision gardée, ou sans assez de
mesures, il n'y a pas de résultat.

**Trois grandeurs, jugées chacune pour elle-même** : la production, la consommation de la maison et
le niveau de la batterie. Achat, envoi, charge et décharge n'entrent pas dans le jugement : ils
découlent des trois autres (réseau = consommation moins production, batterie comprise), les compter
reviendrait à compter deux fois la même erreur. **La plus mauvaise des trois donne le résultat** :
une bonne prévision du soleil ne masque pas une consommation ou une batterie manquées. Il n'y a donc
ni moyenne ni poids à choisir.

À niveau égal, l'écart principal est celui qui dépasse le plus son propre seuil « faible » : 44
points de batterie (3,7 fois 12 points) passent avant 25 % de consommation (1,3 fois 20 %). Des
points et des pourcentages ne se comparent pas entre eux.

**Mêmes heures des deux côtés** : aujourd'hui, seules les heures closes et mesurées se comparent aux
mêmes heures de la première prévision.

**Seuils**, relevés sur 196 jours d'une maison réelle (juin à décembre 2026) :

- énergies : la moyenne des six mêmes jours de la semaine, celle qu'emploie le calcul, se trompe de
  5,5 % un jour sur deux, de 12 % trois jours sur quatre, de 18 % neuf jours sur dix. Jusqu'à 10 %
  la prévision est bonne ; au-delà de 20 %, elle se trompe plus qu'une journée ordinaire ;
- batterie : supposer que la journée ressemble à la veille trompe de 7,7 points en moyenne un jour
  sur deux, et de 12 points trois jours sur quatre. Une bonne prévision fait nettement mieux
  (5 points) ; au-delà de 12, elle ne vaut pas mieux que « comme hier ».

**Très petites énergies** : l'écart se rapporte à la prévision, comme le pourcentage affiché ; mais
au moins au quart de la consommation des mêmes heures. 0,2 kWh de soleil au lieu de 0,1 n'est pas
une erreur de 100 % pour une maison qui en consomme 13. L'écart est alors dit en kWh, sans
pourcentage. (Jusqu'au 29/12/2026, le niveau se rapportait à la plus grande des deux valeurs :
+23,5 % était dit « moyenne » malgré la limite de 20 %.)

**Batterie qui recale son niveau** : presque pleine, une batterie peut passer d'un coup de 74 % à
100 % sans avoir reçu cette énergie (cinq fois en six mois). Ce saut n'est pas une erreur de
prévision : quand le niveau varie de plus de 10 points au-delà de l'énergie échangée (moins d'une
heure sur quatre cents), il est retiré du niveau comparé, et signalé. Un recalage d'avant la
première prévision n'est pas retiré : elle partait du niveau déjà recalé.

**Mesures partielles** : une heure sans mesure n'est pas une heure à zéro. La production et la
batterie ne se comparent que sur leurs heures mesurées ; s'il en manque trop, la grandeur n'est
pas jugée et c'est dit (``missing``).
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

from wattslot.planning import forecast_gaps
from wattslot.planning.forecast_gaps import DEVICES_KEY, Facts, GapRange

HOURLY_KEY = "horaire"  # dans ``prevision_initiale``
GOOD_PERCENT, FAIR_PERCENT = 10.0, 20.0
GOOD_POINTS, FAIR_POINTS = 5.0, 12.0
SCALE_OF_CONSUMPTION = 0.25
NOTHING_KWH = 0.1  # ni prévu ni mesuré au-dessus : rien à juger (la nuit pour le soleil)
RECALIBRATION_POINTS = 10.0
MEASURED_SHARE = 0.8  # part de la production prévue, ou des heures de batterie, mesurée
MIN_HOURS_TODAY = 6
MIN_HOURS_DAY = 20

Level = Literal["good", "fair", "poor"]
Key = Literal["production", "consumption", "battery"]
ComparedKey = Literal[
    "production", "consumption", "grid_import", "grid_export", "charge", "discharge"
]
RANK: dict[str, int] = {"good": 0, "fair": 1, "poor": 2}


@dataclass(frozen=True)
class MeasuredHour:
    """Une heure mesurée du jour ; ``None`` : pas de mesure de cette grandeur."""

    production: float | None = None
    consumption: float | None = None
    soc: float | None = None  # %, à la fin de l'heure
    stored: float | None = None  # charge moins décharge, en kWh
    charged: float | None = None  # les deux séparées : une heure peut faire l'une et l'autre
    discharged: float | None = None
    bought: float | None = None  # achat au réseau, charge de la batterie comprise
    sold: float | None = None


class Purchase(BaseModel):
    """Achat au réseau, sur les mêmes heures : la conséquence des écarts, qui n'est pas jugée."""

    forecast: float
    measured: float


class AccuracyItem(BaseModel):
    """Une grandeur : énergies en kWh ; batterie : niveaux de fin en %, écart en points."""

    key: Key
    forecast: float
    measured: float
    gap: float  # mesuré moins prévu ; batterie : écart moyen, sans signe
    # Écart en % du prévu ; aucun : rien n'était prévu, ou énergie trop petite pour en parler ainsi.
    percent: float | None = None
    level: Level | None = None  # aucun : rien à juger
    # Batterie : écart signé du niveau à la dernière heure comparée, en points.
    final_gap: float | None = None
    final_hour: int | None = None  # heure de ce niveau
    # Quand l'écart s'est creusé, en kWh (batterie : ses échanges). Vide pour une grandeur bien
    # prévue ; ``offset`` dit alors si des écarts contraires s'y compensent.
    ranges: list[GapRange] = []
    others: float | None = None  # écart des autres heures ; aucun pour la batterie
    offset: bool = False


class Compared(BaseModel):
    """Une énergie du jour en cours jusqu'à la dernière heure mesurée, et la prévision des mêmes
    heures. Rien n'est jugé de plus : production et consommation sont celles d'``items``."""

    key: ComparedKey
    forecast: float
    measured: float
    percent: float | None = None  # comme ``AccuracyItem`` : aucun pour une petite énergie


class ForecastAccuracy(BaseModel):
    # too_early, incomplete : pas assez d'heures mesurées ; no_forecast : première prévision pas
    # gardée ; no_detail : gardée sans ses heures (plan d'avant ce suivi).
    status: Literal["ok", "too_early", "incomplete", "no_forecast", "no_detail"]
    level: Level | None = None
    worst: Key | None = None  # grandeur qui donne le résultat
    hours: int = 0  # heures comparées
    until: int | None = None  # fin de la dernière
    items: list[AccuracyItem] = []
    missing: list[Key] = []  # grandeurs trop peu mesurées pour être jugées
    recalibrated_points: float | None = None  # niveau recalé par la batterie elle-même
    recalibrated_hour: int | None = None
    made_at: datetime | None = None  # calcul de la première prévision
    purchase: Purchase | None = None
    compared: list[Compared] = []  # aujourd'hui seulement ; une énergie trop peu mesurée manque
    by_device: bool = False  # elle garde les heures prévues de chaque appareil


class FirstForecast(BaseModel):
    """Première prévision du jour, heure par heure ; une série absente n'avait pas été gardée."""

    first_hour: int  # avant, le premier calcul du jour n'avait plus rien à prévoir
    production: list[float]
    consumption: list[float]
    soc_percent: list[float]
    grid_import: list[float] | None = None
    grid_export: list[float] | None = None
    co2_g_kwh: list[float] | None = None  # intensité attendue alors ; aucune : pas d'entité


def first_forecast(initial: Mapping[str, Any] | None) -> FirstForecast | None:
    """Heures de la première prévision telles qu'elles ont été gardées ; rien n'est recalculé."""
    series = (initial or {}).get(HOURLY_KEY)
    if initial is None or not isinstance(series, Mapping):
        return None

    def kept(key: str) -> list[float] | None:
        values = series.get(key)
        return [float(v) for v in values] if values and len(values) == 24 else None

    production, consumption, soc = kept("production"), kept("consommation"), kept("soc_pct")
    if production is None or consumption is None or soc is None:
        return None
    return FirstForecast(
        first_hour=_first_hour(initial),
        production=production,
        consumption=consumption,
        soc_percent=soc,
        grid_import=kept("soutire"),
        grid_export=kept("injecte"),
        co2_g_kwh=kept("co2_g_kwh"),
    )


def hourly(
    production: Mapping[Any, Any],
    consumption: Mapping[int, float],
    soc_percent: Sequence[float],
    imported: Mapping[int, float] | None = None,
    exported: Mapping[int, float] | None = None,
    co2_g_kwh: Mapping[int, float] | None = None,
) -> dict[str, list[float]]:
    """Première prévision heure par heure, au format du plan (``prevision_initiale``)."""

    def values(found: Mapping[Any, Any]) -> list[float]:
        return [round(float(found.get(h, found.get(str(h), 0.0)) or 0.0), 3) for h in range(24)]

    found = {
        "production": values(production),
        "consommation": values(consumption),
        "soc_pct": [round(value, 1) for value in soc_percent],
    }
    for key, series in (("soutire", imported), ("injecte", exported), ("co2_g_kwh", co2_g_kwh)):
        if series:
            found[key] = values(series)
    return found


def _level(size: float, good: float, fair: float) -> Level:
    """Niveau d'un écart tel qu'il est écrit, à l'unité : « 10 % » est bonne, même pour 10,3."""
    shown = math.floor(round(size, 3) + 0.5)
    return "good" if shown <= good else "fair" if shown <= fair else "poor"


def _energy(key: Key, forecast: float, measured: float, consumption: float) -> AccuracyItem:
    gap = measured - forecast
    level: Level | None = None
    least = SCALE_OF_CONSUMPTION * consumption
    if max(forecast, measured) >= NOTHING_KWH:
        error = 100 * abs(gap) / max(forecast, least)
        level = _level(error, GOOD_PERCENT, FAIR_PERCENT)
    return AccuracyItem(
        key=key,
        forecast=round(forecast, 3),
        measured=round(measured, 3),
        gap=round(gap, 3),
        # Assez de décimales pour l'arrondi de l'écran : 50,49 devenait 50,5 ici, puis 51.
        percent=round(100 * gap / forecast, 3) if forecast >= max(NOTHING_KWH, least) else None,
        level=level,
    )


def _battery(forecast: float, measured: float, gaps: Sequence[float], last: int) -> AccuracyItem:
    """``gap`` : moyenne des écarts du niveau, heure par heure et sans signe, en points."""
    gap = sum(abs(value) for value in gaps) / len(gaps)
    return AccuracyItem(
        key="battery",
        forecast=round(forecast, 1),
        measured=round(measured, 1),
        gap=round(gap, 3),  # comme ``percent`` : 5,46 devenait 5,5, lu 6 et dit moyen
        level=_level(gap, GOOD_POINTS, FAIR_POINTS),
        final_gap=round(gaps[-1], 1),
        final_hour=last + 1,
    )


def _severity(item: AccuracyItem, consumption: float) -> tuple[int, float]:
    """Rang de l'écart : son niveau, puis combien de fois il dépasse le seuil « faible »."""
    if item.key == "battery":
        size = item.gap / FAIR_POINTS
    else:
        base = max(item.forecast, SCALE_OF_CONSUMPTION * consumption)
        size = 100 * abs(item.gap) / base / FAIR_PERCENT
    return RANK[item.level or "good"], size


def planned_flows(series: Mapping[str, Any]) -> tuple[dict[int, float], dict[int, float]] | None:
    """(charge moins décharge, part achetée) de la batterie dans la première prévision, par heure :
    ce que la maison achète sans le consommer. Aucun si ses échanges n'étaient pas gardés."""
    if any(len(series.get(key) or ()) != 24 for key in ("soutire", "injecte")):
        return None
    net, bought = {}, {}
    for h in range(24):
        imported = float(series["soutire"][h])
        house = float(series["consommation"][h]) - float(series["production"][h])
        net[h] = imported - float(series["injecte"][h]) - house
        bought[h] = max(0.0, min(net[h], imported))
    return net, bought


def recalibrations(
    measured: Mapping[int, MeasuredHour], start_percent: float | None, capacity_kwh: float
) -> dict[int, float]:
    """Sauts du niveau que l'énergie échangée n'explique pas, par heure (points). Des heures sans
    niveau n'en cachent pas un, tant que l'énergie échangée y est connue."""
    if capacity_kwh <= 0:
        return {}
    found = {}
    previous = start_percent
    stored: float | None = 0.0  # depuis ``previous``
    for hour in range(24):
        now = measured.get(hour)
        stored = (
            None if stored is None or now is None or now.stored is None else stored + now.stored
        )
        if now is None or now.soc is None:
            continue
        if previous is not None and stored is not None:
            jump = now.soc - previous - 100 * stored / capacity_kwh
            if abs(jump) > RECALIBRATION_POINTS:
                found[hour] = jump
        previous, stored = now.soc, 0.0
    return found


def made_at(initial: Mapping[str, Any]) -> datetime | None:
    try:
        return datetime.fromisoformat(str(initial.get("heure_iso")))
    except ValueError:
        return None


def _first_hour(initial: Mapping[str, Any]) -> int:
    """Première heure que la première prévision a pu annoncer : un calcul lancé en cours de
    journée ne prévoit pas ce qui est déjà passé."""
    moment = made_at(initial)
    if moment is None:
        return 0
    return moment.hour if moment.minute < 30 else moment.hour + 1


def assess(
    initial: Mapping[str, Any] | None,
    measured: Mapping[int, MeasuredHour],
    today: bool,
    solar: bool,
    battery: bool,
    capacity_kwh: float = 0.0,
    start_percent: float | None = None,
    facts: Facts | None = None,
) -> ForecastAccuracy:
    """Précision du jour ; ``measured`` : les seules heures closes et mesurées. ``facts`` : ce qui
    explique les écarts (``explain``) ; aucun, ils sont seulement mesurés."""
    if not initial:
        return ForecastAccuracy(status="no_forecast")
    first = _first_hour(initial)
    hours = [h for h in range(first, 24) if (m := measured.get(h)) and m.consumption is not None]
    if len(hours) < (MIN_HOURS_TODAY if today else MIN_HOURS_DAY):
        return ForecastAccuracy(status="too_early" if today else "incomplete", hours=len(hours))
    series = initial.get(HOURLY_KEY)
    detailed = isinstance(series, Mapping) and all(
        len(series.get(key) or ()) == 24 for key in ("production", "consommation", "soc_pct")
    )
    if not detailed and (today or len(hours) < 23):
        # Des totaux de journée ne se comparent qu'à une journée entière.
        return ForecastAccuracy(status="no_detail", hours=len(hours))

    def expected(key: str, total: str, over: Sequence[int]) -> float | None:
        if detailed:
            values: Sequence[float] = series[key]  # type: ignore[index]
            return sum(float(values[h]) for h in over)
        return None if initial.get(total) is None else float(initial[total])

    consumed = sum(measured[h].consumption or 0.0 for h in hours)
    consumption = expected("consommation", "consommation_totale", hours)
    scale = max(consumed, consumption or 0.0)
    items = []
    missing: list[Key] = []
    if solar and (whole := expected("production", "production_totale", hours)) is not None:
        lit = [h for h in hours if measured[h].production is not None]
        production = expected("production", "production_totale", lit) or 0.0
        # Sans les heures de la prévision, rien ne dit ce que valaient celles qui manquent.
        known = production >= MEASURED_SHARE * whole if detailed else len(lit) == len(hours)
        if lit and known:
            produced = sum(measured[h].production or 0.0 for h in lit)
            items.append(_energy("production", production, produced, scale))
        else:
            missing.append("production")
    if consumption is not None:
        items.append(_energy("consumption", consumption, consumed, scale))
    jumps: dict[int, float] = {}
    if battery:
        found = recalibrations(measured, start_percent, capacity_kwh)
        jumps = {h: jump for h, jump in found.items() if first <= h <= hours[-1]}
        levels = {
            h: soc - sum(jump for at, jump in jumps.items() if at <= h)
            for h in hours
            if (soc := measured[h].soc) is not None
        }
        if len(levels) < MEASURED_SHARE * len(hours):
            missing.append("battery")
        else:
            last = max(levels)
            final = float(series["soc_pct"][last] if detailed else initial["soc_final_pct"])  # type: ignore[index]
            gaps = (
                [levels[h] - float(series["soc_pct"][h]) for h in levels]  # type: ignore[index]
                if detailed
                else [levels[last] - final]
            )
            items.append(_battery(final, measured[last].soc or 0.0, gaps, last))
    judged = [item for item in items if item.level is not None]
    if not judged:
        return ForecastAccuracy(
            status="too_early" if today else "incomplete", hours=len(hours), missing=missing
        )
    # De la plus mal prévue à la mieux prévue ; celles qu'on ne juge pas, à la fin.
    items.sort(key=lambda item: (item.level is not None, _severity(item, scale)), reverse=True)
    worst = items[0]
    if facts is not None and detailed:
        items = explain(items, series, hours, measured, facts)  # type: ignore[arg-type]
    biggest = max(jumps, key=lambda h: abs(jumps[h]), default=None)
    return ForecastAccuracy(
        status="ok",
        level=worst.level,
        worst=worst.key,
        hours=len(hours),
        until=hours[-1] + 1,
        items=items,
        missing=missing,
        recalibrated_points=round(jumps[biggest]) if biggest is not None else None,
        recalibrated_hour=biggest,
        made_at=made_at(initial),
        purchase=_purchase(series, hours, measured) if detailed else None,  # type: ignore[arg-type]
        compared=_compared(items, series, hours, measured, scale, solar, battery)  # type: ignore[arg-type]
        if today and detailed
        else [],
        by_device=isinstance(initial.get(DEVICES_KEY), Mapping),
    )


def _compared(
    items: Sequence[AccuracyItem],
    series: Mapping[str, Any],
    hours: Sequence[int],
    measured: Mapping[int, MeasuredHour],
    consumption: float,
    solar: bool,
    battery: bool,
) -> list[Compared]:
    """Chaque énergie face à la prévision des mêmes heures. Sans elles, l'écart de la fin de journée
    se lisait à côté d'une précision qui ne porte que sur ce qui est mesuré (31/12/2026)."""
    found = [
        Compared(key=item.key, forecast=item.forecast, measured=item.measured, percent=item.percent)
        for item in items
        if item.key != "battery"
    ]
    flows = planned_flows(series)
    if flows is None:
        return found

    def add(
        key: ComparedKey,
        planned: Callable[[int], float],
        value: Callable[[MeasuredHour], float | None],
    ) -> None:
        known = {h: kwh for h in hours if (kwh := value(measured[h])) is not None}
        if len(known) < MEASURED_SHARE * len(hours):
            return
        forecast, total = sum(planned(h) for h in known), sum(known.values())
        percent = _energy("consumption", forecast, total, consumption).percent
        found.append(
            Compared(
                key=key, forecast=round(forecast, 3), measured=round(total, 3), percent=percent
            )
        )

    def part(charge: bool) -> Callable[[MeasuredHour], float | None]:
        def value(hour: MeasuredHour) -> float | None:
            known = hour.charged if charge else hour.discharged
            return None if known is None and hour.stored is None else _part(hour, charge)

        return value

    add("grid_import", lambda h: float(series["soutire"][h]), lambda hour: hour.bought)
    if solar:
        add("grid_export", lambda h: float(series["injecte"][h]), lambda hour: hour.sold)
    if battery:
        net = flows[0]
        add("charge", lambda h: max(0.0, net[h]), part(charge=True))
        add("discharge", lambda h: max(0.0, -net[h]), part(charge=False))
    return found


def _purchase(
    series: Mapping[str, Any], hours: Sequence[int], measured: Mapping[int, MeasuredHour]
) -> Purchase | None:
    bought = {h: kwh for h in hours if (kwh := measured[h].bought) is not None}
    if len(series.get("soutire") or ()) != 24 or len(bought) < MEASURED_SHARE * len(hours):
        return None
    return Purchase(
        forecast=round(sum(float(series["soutire"][h]) for h in bought), 3),
        measured=round(sum(bought.values()), 3),
    )


def _part(hour: MeasuredHour, charge: bool) -> float:
    """Charge, ou décharge, mesurée ; sans les deux compteurs, d'après leur différence."""
    known = hour.charged if charge else hour.discharged
    if known is not None:
        return known
    return max(0.0, (hour.stored or 0.0) * (1 if charge else -1))


def explain(
    items: Sequence[AccuracyItem],
    series: Mapping[str, Any],
    hours: Sequence[int],
    measured: Mapping[int, MeasuredHour],
    facts: Facts,
) -> list[AccuracyItem]:
    """Ajoute à chaque grandeur mal prévue les plages où elle s'écarte, sur ses heures mesurées."""

    def gaps(key: str, value: Callable[[MeasuredHour], float | None]) -> dict[int, float]:
        return {
            h: known - float(series[key][h])
            for h in hours
            if (known := value(measured[h])) is not None
        }

    production = gaps("production", lambda hour: hour.production)
    consumption = gaps("consommation", lambda hour: hour.consumption)
    flows = planned_flows(series)
    facts = replace(
        facts,
        consumption={h: measured[h].consumption or 0.0 for h in hours},
        consumption_gap=consumption,
        production_gap=production,
        planned_grid_charge=flows[1] if flows else {},
        levels={
            h: (soc, float(series["soc_pct"][h]))
            for h in hours
            if (soc := measured[h].soc) is not None
        },
    )
    found = []
    for item in items:
        more: dict[str, Any] = {}
        if item.key == "battery":
            stored = {
                h: known - flows[0][h]
                for h in hours
                if flows and (known := measured[h].stored) is not None
            }
            if item.level != "good":
                found_ranges, _ = forecast_gaps.explained(
                    stored, forecast_gaps.battery_reasons(facts)
                )
                more["ranges"] = [
                    one.model_copy(
                        update={
                            "sense": forecast_gaps.sense(
                                range(one.start_hour, one.end_hour),
                                {h: _part(measured[h], charge=True) for h in stored},
                                {h: _part(measured[h], charge=False) for h in stored},
                                flows[0] if flows else {},
                            )
                        }
                    )
                    for one in found_ranges
                ]
        else:
            own = production if item.key == "production" else consumption
            if item.level == "good":
                more["offset"] = forecast_gaps.offset(own, max(item.forecast, item.measured))
            elif item.level is not None:
                more["ranges"], more["others"] = forecast_gaps.explained(
                    own,
                    forecast_gaps.consumption_reasons(facts)
                    if item.key == "consumption"
                    else lambda _hours, _gap: [],
                )
        found.append(item.model_copy(update=more))
    return found
