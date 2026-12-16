"""Recalage de la température prévue sur la sonde d'un chauffe-eau thermodynamique (issue 464,
point 2).

Avec une sonde, l'apprentissage (``heater_learning``) lit l'air de la sonde, mais la prévision
de chaque départ vient de l'extérieur (entité météo de HA, sinon Open-Meteo) : le calcul
comparait deux échelles. Mesuré le 15/12/2026 sur une vraie installation : la sonde lisait 3 à
3,5 °C de plus que dehors, d'où une énergie et une durée surestimées de 8 à 9 %.

Un écart constant ne suffit pas : une cave reste vers 10 °C quand il fait -5 °C ou +15 °C dehors.
Sur les 30 derniers jours, la sonde est donc rapprochée de la température extérieure
d'Open-Meteo, heure par heure, par une droite ``sonde = a + b·extérieur`` (b vers 1 pour une
sonde qui suit l'extérieur, vers 0 pour une pièce qui amortit), plus la moyenne de ce que la
droite n'explique pas à chaque heure locale (un abri chauffé par le soleil l'après-midi). Sans
7 jours de relevés communs, rien n'est recalé.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from pydantic import BaseModel

FIT_DAYS = 30  # jours de relevés comparés
MIN_DAYS = 7  # jours de relevés communs pour recaler, et relevés d'une heure pour sa correction
SLOPE_RANGE = (0.0, 1.2)  # b : une pièce n'amplifie guère l'extérieur, ne l'inverse jamais
FOLLOWS = 0.8  # b au-delà : la sonde suit l'extérieur, son écart se dit en un nombre


@dataclass(frozen=True)
class AirFit:
    intercept: float
    slope: float
    days: int
    hourly: dict[int, float] = field(default_factory=dict)  # heure locale → correction (°C)
    gap: float = 0.0  # écart moyen sonde - extérieur sur les relevés comparés

    def at(self, outdoor: float, hour: int) -> float:
        """Température de la sonde attendue pour ``outdoor`` °C dehors, à l'heure locale
        ``hour``."""
        return self.intercept + self.slope * outdoor + self.hourly.get(hour, 0.0)


def fit(
    sensor: Mapping[datetime, float],
    outdoor: Mapping[datetime, float],
    zone: ZoneInfo,
    now: datetime,
) -> AirFit | None:
    """Droite de la sonde selon l'extérieur sur les ``FIT_DAYS`` derniers jours (heures UTC
    pleines des deux côtés) ; ``None`` sans ``MIN_DAYS`` jours de relevés communs."""
    since = now - timedelta(days=FIT_DAYS)
    pairs = [
        (moment, outdoor[moment], value)
        for moment, value in sensor.items()
        if since <= moment <= now and moment in outdoor
    ]
    # Jours de relevés : 24 heures communes chacun, où qu'elles tombent dans la fenêtre.
    days = len(pairs) // 24
    if days < MIN_DAYS:
        return None
    xs = [x for _, x, _ in pairs]
    ys = [y for _, _, y in pairs]
    mean_x, mean_y = sum(xs) / len(xs), sum(ys) / len(ys)
    spread = sum((x - mean_x) ** 2 for x in xs)
    covariance = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys, strict=True))
    raw = covariance / spread if spread else 1.0
    slope = min(max(raw, SLOPE_RANGE[0]), SLOPE_RANGE[1])
    intercept = mean_y - slope * mean_x
    residuals: dict[int, list[float]] = {}
    for moment, x, y in pairs:
        residuals.setdefault(moment.astimezone(zone).hour, []).append(y - intercept - slope * x)
    hourly = {h: sum(r) / len(r) for h, r in residuals.items() if len(r) >= MIN_DAYS}
    return AirFit(
        intercept=intercept,
        slope=slope,
        days=days,
        hourly=hourly,
        gap=mean_y - mean_x,
    )


def corrected(
    source: Callable[[datetime], float | None], air: AirFit | None, zone: ZoneInfo
) -> Callable[[datetime], float | None]:
    """Température prévue de l'air de la sonde : la prévision extérieure passée par la droite."""
    if air is None:
        return source

    def at(moment: datetime) -> float | None:
        found = source(moment)
        return None if found is None else air.at(found, moment.astimezone(zone).hour)

    return at


class AirFitSummary(BaseModel):
    """Le recalage tel que la fiche le dit (``HeaterLearning.air_fit``)."""

    follows: bool  # la sonde suit l'extérieur : son écart moyen ; sinon, deux exemples
    gap: float
    at_0: float
    at_15: float
    days: int


def summary(air: AirFit) -> AirFitSummary:
    return AirFitSummary(
        follows=air.slope >= FOLLOWS,
        gap=round(air.gap, 1),
        at_0=round(air.intercept, 1),
        at_15=round(air.intercept + 15 * air.slope, 1),
        days=air.days,
    )
