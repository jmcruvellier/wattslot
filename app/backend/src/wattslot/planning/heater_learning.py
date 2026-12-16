"""Durée et énergie de chauffe d'un chauffe-eau thermodynamique selon la température de l'air
(issue 455, lot 2).

Chaque cycle mesuré (journal des cycles) prend la température moyenne de l'air pendant qu'il
tournait : moyenne horaire de la sonde choisie dans les statistiques de HA (convertie en °C par
HA), sinon la température extérieure d'Open-Meteo (les 92 derniers jours). Puis la durée et
l'énergie suivent une loi exponentielle de la température : ``ln(durée) = a + b·T``. Un
thermodynamique chauffe plus longtemps quand l'air est froid : la pente part d'une courbe par
défaut (``PRIOR_SLOPE`` : environ deux fois plus long à 0 °C qu'à 15 °C, comme mesuré chez un
utilisateur) et se rapproche de celle des cycles mesurés à mesure qu'ils s'accumulent et que leurs
températures s'écartent ; elle ne s'inverse jamais (``SLOPE_RANGE``).

Les cycles ne remontent qu'à l'installation de WattSlot (un mois avant au plus : il faut les
agrégats au quart d'heure pour les détecter) : l'aperçu ne s'étend pas au-delà de 5 °C de part et
d'autre des températures vues. Rien ne change encore au calcul (lot 3).
"""

import math
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import BaseModel

from wattslot.history import statistic_time
from wattslot.home_assistant import ConnectionState, HomeAssistantClient
from wattslot.planning.appliances import Cycle
from wattslot.planning.heater_air import AirFitSummary
from wattslot.planning.open_meteo import position
from wattslot.water_heater import WaterHeaterSettings

PRIOR_SLOPE = -0.045  # ln(durée) par °C : 1,96 fois plus long à 0 °C qu'à 15 °C
PRIOR_WEIGHT = 8  # cycles fictifs de la courbe par défaut
SLOPE_RANGE = (-0.15, 0.0)  # pente permise : jamais plus court par temps froid
MIN_SPREAD = 4.0  # °C entre les cycles pour estimer une pente
MARGIN = 5.0  # °C d'aperçu au-delà des températures vues
MIN_MINUTES = 5  # cycle trop court pour compter
PREVIEW = (-10, -5, 0, 5, 10, 15, 20, 25, 30)
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
OPEN_METEO_PAST_DAYS = 92
OPEN_METEO_FORECAST_DAYS = 8  # aujourd'hui et l'horizon de 7 jours


@dataclass(frozen=True)
class CycleTemperature:
    start: datetime
    minutes: float
    energy_kwh: float
    temperature: float  # °C, moyenne de l'air pendant le cycle


def hour_of(moment: datetime) -> datetime:
    """Heure pile (UTC) qui contient ``moment`` : la clé des températures horaires."""
    return moment.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


_hour = hour_of


def cycle_temperatures(
    cycles: Sequence[Cycle], hourly: Mapping[datetime, float]
) -> list[CycleTemperature]:
    """Température de l'air pendant chaque cycle fini : moyenne des heures qu'il couvre,
    pondérée par la part de chacune ; un cycle sans aucune heure connue est écarté."""
    found = []
    for cycle in cycles:
        if cycle.running or cycle.minutes < MIN_MINUTES:
            continue
        total = weight = 0.0
        hour = _hour(cycle.start)
        while hour < cycle.end:
            part = (
                min(cycle.end, hour + timedelta(hours=1)) - max(cycle.start, hour)
            ).total_seconds()
            value = hourly.get(hour)
            if value is not None and part > 0:
                total += value * part
                weight += part
            hour += timedelta(hours=1)
        if weight > 0:
            found.append(
                CycleTemperature(cycle.start, cycle.minutes, cycle.energy_kwh, total / weight)
            )
    return found


def _slope(temperatures: Sequence[float], values: Sequence[float]) -> float:
    """Pente de ``ln(valeur)`` selon la température : courbe par défaut rapprochée de celle des
    cycles mesurés (moindres carrés) selon leur nombre, si leurs températures s'écartent assez."""
    count = len(temperatures)
    spread = max(temperatures) - min(temperatures) if temperatures else 0.0
    slope = PRIOR_SLOPE
    if count >= 2 and spread >= MIN_SPREAD:
        mean_t = sum(temperatures) / count
        logs = [math.log(v) for v in values]
        mean_y = sum(logs) / count
        variance = sum((t - mean_t) ** 2 for t in temperatures)
        fitted = sum((t - mean_t) * (y - mean_y) for t, y in zip(temperatures, logs, strict=True))
        fitted /= variance
        slope = (count * fitted + PRIOR_WEIGHT * PRIOR_SLOPE) / (count + PRIOR_WEIGHT)
    return min(max(slope, SLOPE_RANGE[0]), SLOPE_RANGE[1])


class LearnedPoint(BaseModel):
    temperature: float
    minutes: float
    energy_kwh: float


class Learned(BaseModel):
    """Loi apprise : ``ln(durée) = minutes_log + minutes_slope·T`` (de même pour l'énergie)."""

    cycles: int
    temperature_min: float
    temperature_max: float
    minutes_log: float
    minutes_slope: float
    energy_log: float
    energy_slope: float
    measured_slope: bool  # pente tirée des cycles mesurés, pas seulement de la courbe par défaut

    def minutes_at(self, temperature: float) -> float:
        return math.exp(self.minutes_log + self.minutes_slope * temperature)

    def energy_at(self, temperature: float) -> float:
        return math.exp(self.energy_log + self.energy_slope * temperature)

    def preview(self) -> list[LearnedPoint]:
        """Durée et énergie aux températures repères, à ``MARGIN`` près des températures vues."""
        low, high = self.temperature_min - MARGIN, self.temperature_max + MARGIN
        return [
            LearnedPoint(
                temperature=t,
                minutes=round(self.minutes_at(t)),
                energy_kwh=round(self.energy_at(t), 2),
            )
            for t in PREVIEW
            if low <= t <= high
        ]


def learn(points: Sequence[CycleTemperature]) -> Learned | None:
    """Loi de la durée et de l'énergie selon la température ; None sans cycle exploitable."""
    usable = [p for p in points if p.minutes > 0 and p.energy_kwh > 0]
    if not usable:
        return None
    temperatures = [p.temperature for p in usable]
    mean_t = sum(temperatures) / len(temperatures)
    minutes_slope = _slope(temperatures, [p.minutes for p in usable])
    energy_slope = _slope(temperatures, [p.energy_kwh for p in usable])
    spread = max(temperatures) - min(temperatures)
    return Learned(
        cycles=len(usable),
        temperature_min=round(min(temperatures), 1),
        temperature_max=round(max(temperatures), 1),
        minutes_log=sum(math.log(p.minutes) for p in usable) / len(usable) - minutes_slope * mean_t,
        minutes_slope=minutes_slope,
        energy_log=sum(math.log(p.energy_kwh) for p in usable) / len(usable)
        - energy_slope * mean_t,
        energy_slope=energy_slope,
        measured_slope=len(usable) >= 2 and spread >= MIN_SPREAD,
    )


class HeaterLearning(BaseModel):
    """Aperçu de la fiche d'un chauffe-eau thermodynamique (``/api/home/water-heater/…``)."""

    available: bool
    # Sans aperçu : resistive (à résistance), no_history (agrégation inactive), no_cycles,
    # no_temperature (sonde illisible, HA déconnecté, ou ni sonde ni position pour Open-Meteo).
    reason: str | None = None
    source: str | None = None  # sensor (la sonde choisie) ou open_meteo
    cycles: int = 0
    temperature_min: float | None = None
    temperature_max: float | None = None
    measured_slope: bool = False  # sinon : la courbe par défaut seule
    points: list[LearnedPoint] = []
    air_fit: AirFitSummary | None = None  # avec une sonde : le recalage de la prévision (464)


def summary(learned: Learned | None, source: str) -> HeaterLearning:
    if learned is None:
        return HeaterLearning(available=False, reason="no_cycles", source=source)
    return HeaterLearning(
        available=True,
        source=source,
        cycles=learned.cycles,
        temperature_min=learned.temperature_min,
        temperature_max=learned.temperature_max,
        measured_slope=learned.measured_slope,
        points=learned.preview(),
    )


async def sensor_history(
    client: HomeAssistantClient, entity_id: str, start: datetime, end: datetime
) -> dict[datetime, float]:
    """Température moyenne de chaque heure (UTC) de la sonde, d'après les statistiques de HA,
    converties en °C par HA."""
    result = await client.command(
        "recorder/statistics_during_period",
        start_time=start.isoformat(),
        end_time=end.isoformat(),
        statistic_ids=[entity_id],
        period="hour",
        units={"temperature": "°C"},
        types=["mean"],
    )
    found: dict[datetime, float] = {}
    for row in (result or {}).get(entity_id) or []:
        if isinstance(row, dict) and row.get("start") is not None and row.get("mean") is not None:
            try:
                found[_hour(statistic_time(row["start"]))] = float(row["mean"])
            except (TypeError, ValueError):
                continue
    return found


def open_meteo_query(latitude: float, longitude: float) -> str:
    """Température extérieure par heure : les 92 derniers jours (apprentissage) et les 8
    suivants (prévision du calcul, lot 3), en une requête."""
    return (
        f"{OPEN_METEO_URL}?latitude={latitude:.2f}&longitude={longitude:.2f}"
        f"&hourly=temperature_2m&past_days={OPEN_METEO_PAST_DAYS}"
        f"&forecast_days={OPEN_METEO_FORECAST_DAYS}&timezone=GMT"
    )


Fetch = Callable[[str], Awaitable[dict[str, Any]]]


async def outdoor_hourly(client: HomeAssistantClient | None, get: Fetch) -> dict[datetime, float]:
    """Température extérieure d'Open-Meteo par heure (UTC), passée et prévue, à la position
    de la maison ; ``LookupError`` sans position."""
    where = position(client)
    if where is None:
        raise LookupError("no_position")
    return open_meteo_history(await get(open_meteo_query(*where)))


async def air_history(
    client: HomeAssistantClient | None,
    settings: WaterHeaterSettings,
    cycles: Sequence[Cycle],
    now: datetime,
    get: Fetch,
) -> dict[datetime, float]:
    """Température de l'air aspiré par heure (UTC) sur la période des cycles : la sonde
    choisie (statistiques de HA), sinon Open-Meteo. ``LookupError`` si aucune n'est lisible
    (HA déconnecté, pas de position) ; une erreur de HA ou d'Open-Meteo remonte telle quelle."""
    if settings.air_sensor:
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            raise LookupError("not_connected")
        start = min((c.start for c in cycles), default=now) - timedelta(hours=1)
        return await sensor_history(client, settings.air_sensor, start, now)
    return await outdoor_hourly(client, get)


def open_meteo_history(data: Mapping[str, Any]) -> dict[datetime, float]:
    """Température extérieure de chaque heure (UTC) d'une réponse d'Open-Meteo."""
    block = data.get("hourly") or {}
    found: dict[datetime, float] = {}
    for moment, value in zip(
        block.get("time") or [], block.get("temperature_2m") or [], strict=False
    ):
        if value is None:
            continue
        try:
            found[datetime.fromisoformat(str(moment)).replace(tzinfo=UTC)] = float(value)
        except ValueError:
            continue
    return found
