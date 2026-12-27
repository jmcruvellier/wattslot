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

**Mêmes heures des deux côtés** : aujourd'hui, seules les heures closes et mesurées se comparent aux
mêmes heures de la première prévision.

**Seuils**, relevés sur 196 jours d'une maison réelle (juin à décembre 2026) :

- énergies : la moyenne des six mêmes jours de la semaine, celle qu'emploie le calcul, se trompe de
  5,5 % un jour sur deux, de 12 % trois jours sur quatre, de 18 % neuf jours sur dix. Jusqu'à 10 %
  la prévision est bonne ; au-delà de 20 %, elle se trompe plus qu'une journée ordinaire ;
- batterie : supposer que la journée ressemble à la veille trompe de 7,7 points en moyenne un jour
  sur deux, et de 12 points trois jours sur quatre. Une bonne prévision fait nettement mieux
  (5 points) ; au-delà de 12, elle ne vaut pas mieux que « comme hier ».

**Très petites énergies** : un écart se rapporte à la plus grande des deux valeurs, et au moins au
quart de la consommation des mêmes heures. 0,2 kWh de soleil au lieu de 0,1 n'est pas une erreur
de 100 % pour une maison qui en consomme 13.

**Batterie qui recale son niveau** : presque pleine, une batterie peut passer d'un coup de 74 % à
100 % sans avoir reçu cette énergie (cinq fois en six mois). Ce saut n'est pas une erreur de
prévision : quand le niveau varie de plus de 10 points au-delà de l'énergie échangée (moins d'une
heure sur quatre cents), il est retiré du niveau comparé, et signalé. Un recalage d'avant la
première prévision n'est pas retiré : elle partait du niveau déjà recalé.

**Mesures partielles** : une heure sans mesure n'est pas une heure à zéro. La production et la
batterie ne se comparent que sur leurs heures mesurées ; s'il en manque trop, la grandeur n'est
pas jugée et c'est dit (``missing``).
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel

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
RANK: dict[str, int] = {"good": 0, "fair": 1, "poor": 2}


@dataclass(frozen=True)
class MeasuredHour:
    """Une heure mesurée du jour ; ``None`` : pas de mesure de cette grandeur."""

    production: float | None = None
    consumption: float | None = None
    soc: float | None = None  # %, à la fin de l'heure
    stored: float | None = None  # charge moins décharge, en kWh


class AccuracyItem(BaseModel):
    """Une grandeur : énergies en kWh ; batterie : niveaux de fin en %, écart en points."""

    key: Key
    forecast: float
    measured: float
    gap: float  # mesuré moins prévu ; batterie : écart moyen, sans signe
    # Écart en % du prévu ; aucun : rien n'était prévu, ou énergie trop petite pour en parler ainsi.
    percent: float | None = None
    level: Level | None = None  # aucun : rien à juger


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


def _energy(key: Key, forecast: float, measured: float, consumption: float) -> AccuracyItem:
    gap = measured - forecast
    level: Level | None = None
    small = max(forecast, measured) < SCALE_OF_CONSUMPTION * consumption
    if max(forecast, measured) >= NOTHING_KWH:
        error = 100 * abs(gap) / max(forecast, measured, SCALE_OF_CONSUMPTION * consumption)
        level = "good" if error <= GOOD_PERCENT else "fair" if error <= FAIR_PERCENT else "poor"
    return AccuracyItem(
        key=key,
        forecast=round(forecast, 3),
        measured=round(measured, 3),
        gap=round(gap, 3),
        percent=round(100 * gap / forecast, 1) if forecast >= NOTHING_KWH and not small else None,
        level=level,
    )


def _battery(forecast: float, measured: float, gaps: Sequence[float]) -> AccuracyItem:
    gap = sum(abs(value) for value in gaps) / len(gaps)
    return AccuracyItem(
        key="battery",
        forecast=round(forecast, 1),
        measured=round(measured, 1),
        gap=round(gap, 1),
        level="good" if gap <= GOOD_POINTS else "fair" if gap <= FAIR_POINTS else "poor",
    )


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


def _first_hour(initial: Mapping[str, Any]) -> int:
    """Première heure que la première prévision a pu annoncer : un calcul lancé en cours de
    journée ne prévoit pas ce qui est déjà passé."""
    try:
        moment = datetime.fromisoformat(str(initial.get("heure_iso")))
    except ValueError:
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
) -> ForecastAccuracy:
    """Précision du jour ; ``measured`` : les seules heures closes et mesurées."""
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
            items.append(_battery(final, measured[last].soc or 0.0, gaps))
    judged = [item for item in items if item.level is not None]
    if not judged:
        return ForecastAccuracy(
            status="too_early" if today else "incomplete", hours=len(hours), missing=missing
        )
    worst = max(judged, key=lambda item: RANK[item.level or "good"])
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
    )
