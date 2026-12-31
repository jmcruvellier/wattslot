"""Petits échanges avec le réseau que la simulation ne voit pas.

Elle suppose que la batterie absorbe exactement le surplus solaire : tant qu'elle n'est pas pleine,
ni achat ni injection. En vrai elle suit la maison avec un peu de retard, un nuage passe, un
appareil s'arrête : à toute heure de soleil, quelques Wh partent au réseau, que la batterie charge
ou non, et la prévision annonçait toujours 0 (0,05 kWh par jour, constaté le 31/12/2026). Pendant
une heure de charge, quelques-uns en viennent aussi ; les achats des autres heures sont déjà
simulés.

Leurs moyennes par heure sont apprises des derniers jours (``learned``), puis ajoutées au plan
(``with_slips``), à côté de l'échange simulé. Le choix des départs n'en dépend pas : elles sont
ajoutées une fois le plan fait. La courbe de la batterie non plus : la différence entre les deux,
une dizaine de Wh par heure, est négligée.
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
MIN_HOURS = 10  # heures en dessous desquelles rien n'est appris
CHARGING_KWH = 0.02  # surplus et charge d'une heure à partir desquels la batterie charge
SUNNY_KWH = 0.02  # production d'une heure de soleil
# Au-delà, un vrai échange, que la simulation prévoit : batterie pleine, ou à pleine puissance.
BOUGHT_KWH = 0.1
SENT_KWH = 0.2


def learned(
    model: HomeModel, reader: past.AggregateReader, today: date, zone: ZoneInfo
) -> GridSlips | None:
    """Injection moyenne d'une heure de soleil et achat moyen d'une heure où la batterie charge
    sur le surplus, sur les ``LEARNED_DAYS`` derniers jours ; ``None`` sans batterie mesurée ou
    avec trop peu d'heures."""
    # Fenêtre de la consommation habituelle : ses lectures sont reprises (``past.RunReader``).
    weeks = past.SAME_WEEKDAY_OCCURRENCES + past.SAFETY_WEEKS
    start, end = past.window(today, weeks * 7, zone)

    def read(role: Role) -> past.DaySeries:
        found = past.series(reader, past.sensors(model, [role]), start, end, zone)
        return {d: hours for d, hours in found.items() if d >= today - timedelta(LEARNED_DAYS)}

    charged, discharged = read(Role.ENERGY_CHARGED), read(Role.ENERGY_DISCHARGED)
    imported, exported = read(Role.ENERGY_IMPORTED), read(Role.ENERGY_EXPORTED)
    if not charged:
        return None
    sent_sunny = [
        max(0.0, exported[day][hour])
        for day, hours in read(Role.ENERGY_PRODUCED).items()
        for hour, produced in hours.items()
        if produced >= SUNNY_KWH and exported.get(day, {}).get(hour, SENT_KWH + 1) <= SENT_KWH
    ]
    bought_charging = []
    for day, hours in charged.items():
        for hour, charge in hours.items():
            if hour not in imported.get(day, {}):
                continue  # achat pas mesuré cette heure-là
            bought = max(0.0, imported[day][hour])
            sent = max(0.0, exported.get(day, {}).get(hour, 0.0))
            # Production moins consommation, par le bilan : une charge réseau n'est pas un surplus.
            surplus = charge + sent - bought - discharged.get(day, {}).get(hour, 0.0)
            if min(charge, surplus) >= CHARGING_KWH and bought <= BOUGHT_KWH and sent <= SENT_KWH:
                bought_charging.append(bought)
    if len(sent_sunny) < MIN_HOURS and len(bought_charging) < MIN_HOURS:
        return None
    return GridSlips(import_kwh=_mean(bought_charging), export_kwh=_mean(sent_sunny))


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if len(values) >= MIN_HOURS else 0.0


def with_slips(state: Mapping[str, Any], data: PlanningInput) -> dict[str, Any]:
    """Plan (format de la v1) avec les petites injections de ses heures de soleil et les petits
    achats de ses heures de charge, comptés dans ses indicateurs. Seulement les heures où la
    simulation n'en a pas déjà : ni injection pour les unes, ni échange pour les autres. Un calcul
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
    bought, sent = dict.fromkeys(residual, 0.0), dict.fromkeys(residual, 0.0)
    for hour, kwh in residual.items():
        if hour in charging and abs(kwh) < 0.001:
            bought[hour] = round(slips.import_kwh, 4)
        if kwh < 0.001 and data.production_kwh.get(hour, 0.0) >= SUNNY_KWH:
            sent[hour] = round(slips.export_kwh, 4)
    found = {**state, SLIPS: {"soutire": bought, "injecte": sent}}
    indicators = state.get("indicateurs")
    if indicators and (any(bought.values()) or any(sent.values())):
        found["indicateurs"] = _counted(indicators, bought, sent, data)
    return found


def _counted(
    indicators: Mapping[str, Any],
    bought: Mapping[int, float],
    sent: Mapping[int, float],
    data: PlanningInput,
) -> dict[str, Any]:
    prices = data.tariff.hourly(data.day, data.tariff_context)
    export_prices = data.tariff.export_hourly(data.day, data.tariff_context)
    cost = sum(bought[h] * prices.get(h, 0.0) - sent[h] * export_prices.get(h, 0.0) for h in bought)
    found = {
        **indicators,
        "cout_eur": round(indicators["cout_eur"] + cost, 3),
        "soutirage_kwh": round(indicators["soutirage_kwh"] + sum(bought.values()), 3),
        "injection_kwh": round(indicators["injection_kwh"] + sum(sent.values()), 3),
    }
    produced = sum(max(0.0, kwh) for h, kwh in data.production_kwh.items() if h >= data.first_hour)
    if indicators.get("autoconsommation_pct") is not None and produced > 0.01:
        share = 100 * (produced - found["injection_kwh"]) / produced
        found["autoconsommation_pct"] = round(max(0.0, share), 1)
    if indicators.get("co2_kg") is not None:
        co2 = data.co2.hourly(data.day)
        added = sum(kwh * co2.get(h, 0.0) for h, kwh in bought.items()) / 1000
        found["co2_kg"] = round(indicators["co2_kg"] + added, 3)
    return found
