"""Petits échanges avec le réseau pendant que la batterie charge.

La simulation suppose que la batterie absorbe exactement le surplus solaire : tant qu'elle n'est
pas pleine, ni achat ni injection. En vrai elle suit la maison avec un peu de retard : pendant une
heure de charge, quelques Wh partent au réseau et quelques-uns en viennent. Chaque jour de charge
en a, et la prévision annonçait toujours 0 (0,05 kWh injectés par jour, constaté le 31/12/2026).

Leur moyenne par heure de charge est apprise des derniers jours (``learned``), puis ajoutée aux
heures où le plan charge la batterie (``with_slips``), à côté de l'échange simulé. Un jour sans
charge n'en a pas. Le choix des départs n'en dépend pas : ils sont ajoutés une fois le plan fait.
La courbe de la batterie non plus : la différence entre les deux, une dizaine de Wh par heure,
est négligée.
"""

from collections.abc import Mapping
from datetime import date, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from wattslot.detection import Role
from wattslot.home_model import HomeModel
from wattslot.planning import past
from wattslot.planning.inputs import GridSlips, PlanningInput
from wattslot.planning.merge import SLIPS
from wattslot.planning.plan import BATTERY

LEARNED_DAYS = 28
MIN_HOURS = 10  # heures de charge en dessous desquelles rien n'est appris
CHARGING_KWH = 0.02  # surplus et charge d'une heure à partir desquels la batterie charge
# Au-delà, un vrai échange, que la simulation prévoit : batterie pleine, ou à pleine puissance.
SLIP_KWH = 0.1


def learned(
    model: HomeModel, reader: past.AggregateReader, today: date, zone: ZoneInfo
) -> GridSlips | None:
    """Achat et injection moyens d'une heure où la batterie charge sur le surplus solaire, sur
    les ``LEARNED_DAYS`` derniers jours ; ``None`` tant qu'il y a trop peu d'heures."""
    # Fenêtre de la consommation habituelle : ses lectures sont reprises (``past.RunReader``).
    weeks = past.SAME_WEEKDAY_OCCURRENCES + past.SAFETY_WEEKS
    start, end = past.window(today, weeks * 7, zone)

    def read(role: Role) -> past.DaySeries:
        return past.series(reader, past.sensors(model, [role]), start, end, zone)

    charged, discharged = read(Role.ENERGY_CHARGED), read(Role.ENERGY_DISCHARGED)
    imported, exported = read(Role.ENERGY_IMPORTED), read(Role.ENERGY_EXPORTED)
    slips = []
    for day, hours in charged.items():
        if day < today - timedelta(days=LEARNED_DAYS):
            continue
        for hour, charge in hours.items():
            if hour not in imported.get(day, {}) and hour not in exported.get(day, {}):
                continue  # réseau pas mesuré cette heure-là
            bought = max(0.0, imported.get(day, {}).get(hour, 0.0))
            sent = max(0.0, exported.get(day, {}).get(hour, 0.0))
            # Production moins consommation, par le bilan : une charge réseau n'est pas un surplus.
            surplus = charge + sent - bought - discharged.get(day, {}).get(hour, 0.0)
            if min(charge, surplus) >= CHARGING_KWH and max(bought, sent) <= SLIP_KWH:
                slips.append((bought, sent))
    if len(slips) < MIN_HOURS:
        return None
    return GridSlips(
        import_kwh=sum(bought for bought, _ in slips) / len(slips),
        export_kwh=sum(sent for _, sent in slips) / len(slips),
    )


def with_slips(state: Mapping[str, Any], data: PlanningInput) -> dict[str, Any]:
    """Plan (format de la v1) avec les petits échanges de ses heures de charge, comptés dans ses
    indicateurs. Seulement les heures où la simulation n'échange rien avec le réseau. Un calcul
    par phase n'en a pas : l'échange y est celui de chaque phase."""
    slips = data.grid_slips
    by_phase = data.three_phase and (bool(data.line_batteries) or not data.meter_sums_phases)
    if slips is None or by_phase:
        return dict(state)
    battery: Mapping[str, Any] = next(
        (i for i in state.get("planning") or [] if i.get("equipement") == BATTERY), {}
    )
    residual = {int(h): float(v) for h, v in (state.get("residu_reseau_horaire") or {}).items()}
    charging = {
        int(m["heure"])
        for m in battery.get("mouvements") or []
        if m["action"] == "charge" and m["energie_kwh"] >= CHARGING_KWH
    }
    charging = {h for h in charging if h in residual and abs(residual[h]) < 0.001}
    found = {
        **state,
        SLIPS: {
            "soutire": {h: round(slips.import_kwh, 4) if h in charging else 0.0 for h in residual},
            "injecte": {h: round(slips.export_kwh, 4) if h in charging else 0.0 for h in residual},
        },
    }
    indicators = state.get("indicateurs")
    if indicators and charging:
        found["indicateurs"] = _counted(indicators, slips, charging, data)
    return found


def _counted(
    indicators: Mapping[str, Any], slips: GridSlips, charging: set[int], data: PlanningInput
) -> dict[str, Any]:
    prices = data.tariff.hourly(data.day, data.tariff_context)
    export_prices = data.tariff.export_hourly(data.day, data.tariff_context)
    bought, sent = slips.import_kwh * len(charging), slips.export_kwh * len(charging)
    cost = sum(
        slips.import_kwh * prices.get(h, 0.0) - slips.export_kwh * export_prices.get(h, 0.0)
        for h in charging
    )
    found = {
        **indicators,
        "cout_eur": round(indicators["cout_eur"] + cost, 3),
        "soutirage_kwh": round(indicators["soutirage_kwh"] + bought, 3),
        "injection_kwh": round(indicators["injection_kwh"] + sent, 3),
    }
    produced = sum(max(0.0, kwh) for h, kwh in data.production_kwh.items() if h >= data.first_hour)
    if indicators.get("autoconsommation_pct") is not None and produced > 0.01:
        share = 100 * (produced - found["injection_kwh"]) / produced
        found["autoconsommation_pct"] = round(max(0.0, share), 1)
    if indicators.get("co2_kg") is not None:
        co2 = data.co2.hourly(data.day)
        added = sum(slips.import_kwh * co2.get(h, 0.0) for h in charging) / 1000
        found["co2_kg"] = round(indicators["co2_kg"] + added, 3)
    return found
