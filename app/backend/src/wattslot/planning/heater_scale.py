"""Énergie d'un chauffe-eau thermodynamique selon l'heure de départ (issue 455, lot 3).

Le calcul plaçait un cycle de chauffe-eau d'énergie fixe (la médiane des 30 derniers jours),
qu'il parte la nuit ou à midi : il le mettait la nuit pour laisser le soleil à la batterie, sans
voir que la pompe consomme 20 à 30 % de plus dans l'air froid (mesuré chez un utilisateur, et
retrouvé par l'apprentissage du lot 2). Ici, chaque heure d'un jour reçoit un facteur
d'énergie : ``exp(pente * (T - T_réf))``, où la pente est celle apprise (``heater_learning``),
``T`` la température de l'air prévue à cette heure et ``T_réf`` celle des cycles des 30
derniers jours, qui font l'énergie médiane du profil. La tâche multiplie son énergie par la
moyenne des facteurs des heures de son créneau (``problem.Task.cycle``).

Température prévue : l'entité météo de HA (issue 454, interpolée), sinon Open-Meteo. Une heure
sans température garde le facteur 1. La durée du créneau suit de même (issue 464) : facteurs de
durée tirés de la pente apprise pour la durée (``Learned.minutes_slope``). Avec une sonde, la
prévision est recalée sur elle (``heater_air``). Un chauffe-eau à résistance, ou sans cycles
mesurés, n'a pas de facteurs : rien ne change pour lui.
"""

import logging
import math
from collections.abc import Callable, Mapping, Sequence
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind
from wattslot.home_assistant import HomeAssistantClient
from wattslot.home_model import HomeModel
from wattslot.planning import heater_air, heater_learning
from wattslot.planning.appliances import Cycle
from wattslot.planning.journal import PROFILE_DAYS, CycleJournal, appliances
from wattslot.planning.weather import WeatherForecast
from wattslot.water_heater import HeaterType

logger = logging.getLogger(__name__)

HOURS = 48  # le jour, puis le lendemain (cycle qui déborde après minuit)
SCALE_RANGE = (0.5, 2.0)
Scales = tuple[float, ...]  # facteur d'énergie de chaque heure, de 0 à 47


def reference_temperature(
    points: Sequence[heater_learning.CycleTemperature], since: datetime
) -> float | None:
    """Température moyenne des cycles depuis ``since`` (ceux du profil), sinon de tous."""
    recent = [p.temperature for p in points if p.start >= since]
    chosen = recent or [p.temperature for p in points]
    return sum(chosen) / len(chosen) if chosen else None


def day_scales(
    slope: float,
    reference: float,
    temperature_at: Callable[[datetime], float | None],
    day: date,
    zone: ZoneInfo,
) -> Scales:
    """Facteur d'énergie de chaque heure locale de ``day`` et du lendemain ; 1 sans
    température."""
    start = datetime.combine(day, time(), zone)
    found = []
    for hour in range(HOURS):
        temperature = temperature_at(start + timedelta(hours=hour))
        if temperature is None:
            found.append(1.0)
            continue
        factor = math.exp(slope * (temperature - reference))
        found.append(round(min(max(factor, SCALE_RANGE[0]), SCALE_RANGE[1]), 4))
    return tuple(found)


def temperature_source(
    weather: WeatherForecast | None, outdoor: Mapping[datetime, float] | None
) -> Callable[[datetime], float | None]:
    """Température prévue de l'air : l'entité météo de HA, sinon Open-Meteo (heure pile)."""

    def at(moment: datetime) -> float | None:
        if weather is not None:
            found = weather.temperature_at(moment)
            if found is not None:
                return found
        if outdoor:
            return outdoor.get(heater_learning.hour_of(moment))
        return None

    return at


async def heater_scales(
    client: HomeAssistantClient | None,
    model: HomeModel | None,
    configuration: Configuration | None,
    journal: CycleJournal,
    weather: WeatherForecast | None,
    days: Sequence[date],
    zone: ZoneInfo,
    now: datetime,
    get: heater_learning.Fetch,
) -> tuple[dict[date, dict[str, Scales]], dict[date, dict[str, Scales]]]:
    """Facteurs d'énergie, puis de durée (issue 464), par jour et par nom de chauffe-eau
    thermodynamique ; vides sans chauffe-eau thermodynamique, ou si la température ou les cycles
    manquent. Un échec n'empêche jamais le calcul : il se fait alors comme avant."""
    if model is None or configuration is None:
        return {}, {}
    found: dict[date, dict[str, Scales]] = {}
    durations: dict[date, dict[str, Scales]] = {}
    today = now.astimezone(zone).date()
    for appliance in appliances(model, frozenset({DeviceKind.WATER_HEATER})):
        settings = configuration.of(appliance.key)
        heater = settings.water_heater if settings is not None else None
        if heater is None or heater.type is not HeaterType.HEAT_PUMP:
            continue
        try:
            journal.measured(appliance, today)
            cycles: list[Cycle] = journal.cycles(
                appliance, date(2000, 1, 1), today - timedelta(days=1)
            )
            if not cycles:
                continue
            history = await heater_learning.air_history(client, heater, cycles, now, get)
            points = heater_learning.cycle_temperatures(cycles, history)
            learned = heater_learning.learn(points)
            since = datetime.combine(today - timedelta(days=PROFILE_DAYS), time(), zone)
            reference = reference_temperature(points, since)
            if learned is None or reference is None:
                continue
            # Sans sonde, la prévision d'Open-Meteo est déjà lue avec l'historique.
            outdoor = history if not heater.air_sensor else None
        except Exception:  # noqa: BLE001 — sans température ni cycles : énergie fixe, comme avant
            logger.info(
                "Chauffe-eau %s : énergie selon la température indisponible", appliance.name
            )
            continue
        air = None
        if heater.air_sensor:
            # Avec une sonde : l'extérieur d'Open-Meteo, pour la prévision sans entité météo et
            # pour recaler la prévision sur la sonde (issue 464, point 2).
            try:
                outdoor = await heater_learning.outdoor_hourly(client, get)
                air = heater_air.fit(history, outdoor, zone, now)
            except Exception:  # noqa: BLE001 — sans position ni Open-Meteo : pas de recalage
                logger.info("Chauffe-eau %s : prévision non recalée sur la sonde", appliance.name)
            if weather is None and outdoor is None:
                continue
        source = heater_air.corrected(temperature_source(weather, outdoor), air, zone)
        for day in days:
            found.setdefault(day, {})[appliance.name] = day_scales(
                learned.energy_slope, reference, source, day, zone
            )
            durations.setdefault(day, {})[appliance.name] = day_scales(
                learned.minutes_slope, reference, source, day, zone
            )
    return found, durations
