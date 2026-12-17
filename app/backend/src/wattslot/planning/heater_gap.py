"""Écart minimal entre deux chauffes d'un chauffe-eau (``WaterHeaterSettings.min_gap_hours``).

Le calcul d'un jour place le cycle du jour sans savoir quand le ballon a chauffé la veille : un
cycle lancé à 22h et fini à 1h laissait placer celui du lendemain à 2h (17/12/2026). Ce module
donne au calcul l'écart réglé et la fin du dernier cycle de la veille ; ``problem.py`` repousse le
départ du jour d'autant. Les fins qui débordent après minuit viennent de ``overnight.py``.
"""

import logging
from collections.abc import Mapping
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind
from wattslot.home_model import HomeModel
from wattslot.planning.cycles import DAY_MIN
from wattslot.planning.journal import CycleJournal, appliances
from wattslot.planning.plan import Plan
from wattslot.planning.reference import task_key

logger = logging.getLogger(__name__)


def min_gaps(model: HomeModel | None, configuration: Configuration | None) -> dict[str, int]:
    """Écart réglé de chaque chauffe-eau, en minutes, par clé d'équipement ; aucun réglé : vide."""
    if model is None or configuration is None:
        return {}
    gaps: dict[str, int] = {}
    for appliance in appliances(model, frozenset({DeviceKind.WATER_HEATER})):
        settings = configuration.of(appliance.key)
        heater = settings.water_heater if settings is not None else None
        if heater is not None and heater.min_gap_hours:
            gaps[task_key(appliance.name)] = heater.min_gap_hours * 60
    return gaps


def minutes_from(moment: datetime, day: date, zone: ZoneInfo) -> int:
    """Instant en minutes depuis minuit de ``day`` (négatif : avant ce jour)."""
    midnight = datetime.combine(day, datetime.min.time(), zone)
    return round((moment - midnight).total_seconds() / 60)


def ends_of_journal(
    journal: CycleJournal,
    model: HomeModel | None,
    gaps: Mapping[str, int],
    day: date,
    zone: ZoneInfo,
) -> dict[str, int]:
    """Fin du dernier cycle mesuré la veille de ``day``, pour les chauffe-eau qui ont un écart.
    Le journal écarte les cycles coupés par minuit : ceux-là viennent du plan de la veille
    (``PlanningInput.carried``). Un échec n'empêche pas le calcul : il se fait sans écart."""
    if model is None or not gaps:
        return {}
    ends: dict[str, int] = {}
    for appliance in appliances(model, frozenset({DeviceKind.WATER_HEATER})):
        key = task_key(appliance.name)
        if key not in gaps:
            continue
        try:
            journal.measured(appliance, day)
            cycles = journal.cycles(appliance, day - timedelta(days=1), day - timedelta(days=1))
        except Exception:  # noqa: BLE001 — sans journal : pas d'écart après la veille
            logger.info("Chauffe-eau %s : cycles de la veille illisibles", appliance.name)
            continue
        if cycles:
            ends[key] = max(minutes_from(c.end, day, zone) for c in cycles)
    return ends


def ends_of_plan(plan: Plan | None) -> dict[str, int]:
    """Fin du dernier cycle de chaque équipement dans le plan d'un jour, en minutes depuis minuit
    du lendemain (négative : fini avant minuit) : la veille vue par le calcul du jour suivant."""
    ends: dict[str, int] = {}
    for slot in plan.slots if plan else []:
        if slot.hourly_kwh is not None or slot.start_min is None or slot.end_min is None:
            continue
        key = task_key(slot.device)
        end = slot.end_min - DAY_MIN
        ends[key] = max(ends.get(key, end), end)
    return ends
