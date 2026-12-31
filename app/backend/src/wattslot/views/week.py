"""Vue Semaine (lot 5.1, PR 4) : demain et les jours suivants de l'horizon, précédés d'aujourd'hui
quand il est la veille du premier jour.

Reprend ``dashboard_semaine.py`` de la v1 : carte de chaque jour (``resume_jour``), séries
horaires bout à bout (``series_horaires``), aujourd'hui recalé sur le réel comme dans sa vue
(``_recaler_aujourdhui``), demain à jour (``avec_demain_a_jour``) et ligne du dernier relevé
(``_indice_releve``).
"""

import math
from collections.abc import Mapping, Sequence
from datetime import date, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from wattslot.planning.full_charge import FullChargeAdvice, FullChargeOption
from wattslot.planning.horizon import HORIZON_DAYS
from wattslot.unmetered import AnnouncedRun
from wattslot.views.banners import Notice, notices, weather_quality
from wattslot.views.display import (
    BATTERY,
    Context,
    displayed_soc,
    find_item,
    grid_exchange,
    planned_devices_hourly,
    recalculated_production,
)
from wattslot.views.sky import SkyDay


class PlannedDevice(BaseModel):
    device: str
    start_min: int
    end_min: int


DetailView = Literal["today", "tomorrow", "d2", "d3", "d4", "d5", "d6"]
LATER_VIEWS: tuple[DetailView, ...] = ("d2", "d3", "d4", "d5", "d6")


class WeekDay(BaseModel):
    day: date
    detail_view: DetailView | None = None  # vue détaillée de ce jour
    production_kwh: float
    weather: Literal["sunny", "mixed", "cloudy"] | None = None
    sky: SkyDay | None = None  # temps d'après l'entité météo de HA (issue 454)
    soc_start_percent: float | None = None
    soc_end_percent: float | None = None
    soc_max_percent: float | None = None
    grid_import_kwh: float
    grid_import_peak_kwh: float  # en heures pleines
    grid_export_kwh: float
    devices: list[PlannedDevice]
    announced: list[AnnouncedRun] = []
    notices: list[Notice] = []


class WeekPoint(BaseModel):
    day: date
    hour: int
    off_peak: bool
    soc_percent: float | None
    soc_kwh: float | None
    production_kwh: float
    consumption_kwh: float


class WeekView(BaseModel):
    computed_at: datetime | None = None
    manual: bool = False
    seconds: float | None = None  # durée du calcul de l'horizon
    days: list[WeekDay]
    points: list[WeekPoint]  # une heure par point, tous jours bout à bout
    floor_percent: float  # plancher de décharge de la batterie
    solar: bool = True  # faux : maison sans installation solaire, ni météo ni production
    now_index: float | None = None  # position du dernier relevé sur l'axe des points
    notices: list[Notice] = []  # avertissements du calcul de l'horizon
    # Charge complète due (issue 462) : les options qui l'atteignent, ou impossible ; rien si
    # le plan l'atteint déjà, ou sans charge complète périodique.
    full_charge: FullChargeAdvice | None = None
    # Option programmée (issue 462, lot 5) : appliquée par le script, comptée par le calcul.
    full_charge_programmed: FullChargeOption | None = None
    full_charge_by_hand: bool = False  # réglée à la main (« C'est réglé »), sans script
    waiting_not_assigned: bool = False  # tâches en attente sans affectation à un jour
    # Jours de l'horizon que le calcul n'a pas atteints : celui où il s'est arrêté et les
    # suivants, jusqu'au dernier jour prévu ; la cause est dans ``notices``.
    missing_days: list[date] = []
    # Heures du premier jour (aujourd'hui, qui ouvre la semaine) dont une mesure impossible a
    # été écartée (qualité des données) ; rien si la mesure est plus ancienne que la semaine.
    discarded_hours: list[int] = []


# Avertissements qui arrêtent l'horizon au jour ``jour`` (``planning/horizon.py``).
STOP_CODES = {
    "horizon_interrompu",
    "horizon_sans_solution",
    "horizon_sans_prevision",
    "horizon_calcul_echoue",
    "donnees_impossibles",
    "donnees_impossibles_sans_origine",
}


def missing_days(
    warnings: Sequence[Any], computed_on: date | None, shown: Sequence[date]
) -> list[date]:
    """Jours non calculés : du jour où l'horizon s'est arrêté au dernier jour prévu (le
    lendemain du calcul et les ``HORIZON_DAYS - 1`` suivants), sans les jours affichés."""
    stops = [
        _as_date((w.get("params") or {}).get("jour"))
        for w in warnings
        if isinstance(w, Mapping) and w.get("code") in STOP_CODES
    ]
    stop = next((s for s in stops if isinstance(s, date)), None)
    if stop is None:
        return []
    last = computed_on + timedelta(days=HORIZON_DAYS) if computed_on else stop
    count = (last - stop).days + 1
    return [d for d in (stop + timedelta(days=k) for k in range(count)) if d not in shown]


def _as_date(value: Any) -> Any:
    return date.fromisoformat(value) if isinstance(value, str) else value


def _with_date(state: Mapping[str, Any]) -> dict[str, Any]:
    return {**state, "date_cible": _as_date(state.get("date_cible"))}


def _off_peak(hour: int, context: Context) -> bool:
    return any(start <= hour < end for start, end in context.off_peak)


def _value(values: Mapping[Any, Any], h: Any) -> float | None:
    found = values.get(h, values.get(str(h)))
    return None if found is None else float(found)


def day_summary(state: Mapping[str, Any], context: Context) -> dict[str, Any]:
    """Chiffres d'un jour (``resume_jour``)."""
    planning = state.get("planning", [])
    battery = find_item(planning, BATTERY) or {}
    capacity = state.get("capacite_batterie_kwh") or 0

    def percent(kwh: float | None) -> float | None:
        return kwh / capacity * 100 if capacity and kwh is not None else None

    imports, exports = grid_exchange(state)
    soc_by_hour = battery.get("soc_horaire_kwh", {}) or {}
    return {
        "date": state["date_cible"],
        "production_kwh": sum((state.get("production_solaire_horaire") or {}).values()),
        "soc_debut_pct": percent(battery.get("soc_initial_kwh")),
        "soc_fin_pct": percent(battery.get("soc_final_kwh")),
        "soc_max_pct": percent(max(soc_by_hour.values())) if soc_by_hour else None,
        "soutirage_kwh": sum(imports.values()),
        "soutirage_hp_kwh": sum(v for h, v in imports.items() if not _off_peak(h, context)),
        "injection_kwh": sum(exports.values()),
        "equipements": sorted(
            (i for i in planning if "debut_min" in i and "fin_min" in i),
            key=lambda i: i["debut_min"],
        ),
        "avertissements": state.get("avertissements", []),
    }


def hourly_points(days: Sequence[Mapping[str, Any]], context: Context) -> list[dict[str, Any]]:
    """Points des courbes (``series_horaires``) : SoC prévu, production prévue, consommation de
    base et équipements prévus de chaque jour."""
    points = []
    for state in days:
        battery = find_item(state.get("planning", []), BATTERY) or {}
        capacity = state.get("capacite_batterie_kwh") or 0
        soc = battery.get("soc_horaire_kwh", {}) or {}
        production = state.get("production_solaire_horaire", {}) or {}
        baseline = state.get("consommation_baseline_horaire", {}) or {}
        devices = planned_devices_hourly(
            state.get("planning", []), None, context, state.get("suite_veille")
        )
        for h in range(24):
            kwh = _value(soc, h)
            points.append(
                {
                    "jour": state["date_cible"],
                    "heure": h,
                    "creuse": _off_peak(h, context),
                    "pct": round(kwh / capacity * 100, 1) if kwh is not None and capacity else None,
                    "kwh": round(kwh, 2) if kwh is not None else None,
                    "production": round(_value(production, h) or 0.0, 3),
                    "consommation": round((_value(baseline, h) or 0.0) + devices.get(h, 0.0), 3),
                }
            )
    return points


def measured_then_planned(
    measured: Mapping[Any, Any] | None, planned: Mapping[int, float], reading: datetime | None
) -> dict[int, float] | None:
    """Énergie de chaque heure du jour en cours : mesurée jusqu'au relevé, prévue ensuite ;
    l'heure du relevé réunit sa part mesurée et ce qui en reste à venir. ``None`` sans mesure."""
    if not measured or reading is None:
        return None
    found = {}
    for h in range(24):
        actual, plan = _value(measured, h), planned.get(h, 0.0)
        if h > reading.hour or actual is None:
            found[h] = plan
        elif h == reading.hour:
            found[h] = actual + plan * (1 - reading.minute / 60)
        else:
            found[h] = actual
    return found


def realign_today(
    state: Mapping[str, Any],
    summary: dict[str, Any],
    points: list[dict[str, Any]],
    context: Context,
) -> None:
    """Aujourd'hui comme dans sa vue (``_recaler_aujourdhui``) : SoC recalé sur le réel,
    consommation recalée sur les cycles réels, production recalée. Les échanges avec le réseau
    réunissent le mesuré et le prévu, comme le bilan du jour : la semaine annonçait 6,9 kWh
    achetés (le plan seul) quand le bilan en disait 9,6 (27/12/2026). Modifie en place."""
    actual = state.get("donnees_reelles_cache")
    reading = _reading_of(state, context)
    imports, exports = grid_exchange(state)
    measured = actual or {}
    bought = measured_then_planned(measured.get("reseau_reel_soutire_horaire"), imports, reading)
    sent = measured_then_planned(measured.get("reseau_reel_injecte_horaire"), exports, reading)
    if bought is not None:
        summary["soutirage_kwh"] = sum(bought.values())
        summary["soutirage_hp_kwh"] = sum(v for h, v in bought.items() if not _off_peak(h, context))
    if sent is not None:
        summary["injection_kwh"] = sum(sent.values())
    curve = displayed_soc(state, actual, context)
    capacity = state.get("capacite_batterie_kwh") or 0
    for h, (point, percent) in enumerate(zip(points, curve.soc_percent, strict=False)):
        point["consommation"] = round(curve.baseline.get(h, 0) + curve.planned.get(h, 0), 3)
        point["pct"] = percent
        point["kwh"] = round(percent / 100 * capacity, 2) if capacity else point["kwh"]
    summary["soc_fin_pct"] = curve.soc_percent[-1]
    summary["soc_max_pct"] = _today_max(state, actual, curve.soc_percent, context)
    recalculated = recalculated_production(curve.production, actual)
    summary["production_kwh"] = recalculated if recalculated is not None else sum(curve.production)


def _today_max(
    state: Mapping[str, Any],
    actual: Mapping[str, Any] | None,
    soc_percent: Sequence[float],
    context: Context,
) -> float:
    """Niveau le plus haut d'aujourd'hui : le maximum mesuré jusqu'au relevé, dépassé seulement
    par ce qui reste prévu ; sans mesure, le maximum de la courbe. La semaine annonçait 65 %
    (estimation) quand la journée disait « au plus haut, 61 % » (mesure), le 23/11/2026."""
    measured = ((actual or {}).get("soc_max_reel") or {}).get("pct")
    reading = reading_index(state, context)
    if measured is None or reading is None:
        return max(soc_percent)
    # ``reading`` est sur l'axe des points (une heure de moins que l'heure du relevé).
    rest = list(soc_percent[math.floor(reading) + 1 if reading > 0 else 0 :])
    return max([float(measured), *rest])


def with_tomorrow_up_to_date(
    horizon: Mapping[str, Any], tomorrow: Mapping[str, Any] | None
) -> dict[str, Any]:
    """J+1 de la semaine : la prévision de la vue Demain, plus récente (``avec_demain_a_jour``).

    L'horizon de la v2 commence au lendemain de demain (``runner.py`` n'y garde que J+2…J+6) :
    demain y est alors ajouté en tête. Un horizon au format de la v1, qui commence à demain, voit
    son premier jour remplacé."""
    days = list(horizon.get("jours") or [])
    if not days or not tomorrow:
        return dict(horizon)
    day, first = _as_date(tomorrow.get("date_cible")), _as_date(days[0].get("date_cible"))
    if isinstance(day, date) and isinstance(first, date) and day == first - timedelta(days=1):
        return {**horizon, "jours": [tomorrow, *days]}
    if day != first:
        return dict(horizon)
    return {**horizon, "jours": [tomorrow, *days[1:]]}


def _reading_of(state: Mapping[str, Any], context: Context) -> datetime | None:
    """Heure locale du dernier relevé, s'il est du jour du plan."""
    iso = (state.get("donnees_reelles_cache") or {}).get("heure_maj_iso")
    if not iso:
        return None
    try:
        moment = datetime.fromisoformat(iso).astimezone(context.zone)
    except (TypeError, ValueError):
        return None
    return moment if moment.date() == _as_date(state.get("date_cible")) else None


def reading_index(state: Mapping[str, Any], context: Context) -> float | None:
    """Position du dernier relevé sur l'axe des points (``_indice_releve``)."""
    moment = _reading_of(state, context)
    if moment is None:
        return None
    return round(max(0.0, moment.hour + moment.minute / 60 - 1), 3)


def build_week(
    horizon: Mapping[str, Any],
    tomorrow: Mapping[str, Any] | None,
    today: Mapping[str, Any] | None,
    context: Context,
    lang: str = "fr",
    today_discarded: list[int] | None = None,
) -> WeekView:
    content = with_tomorrow_up_to_date(horizon, tomorrow)
    horizon_days = [_with_date(d) for d in content.get("jours") or []]
    first = horizon_days[0] if horizon_days else {}
    today_state = _with_date(today) if today else None
    with_today = bool(
        today_state
        and first
        and today_state.get("date_cible") == first["date_cible"] - timedelta(days=1)
    )
    days = ([today_state] if with_today and today_state else []) + horizon_days
    summaries = [day_summary(d, context) for d in days]
    points = hourly_points(days, context)
    if with_today and today_state:
        realign_today(today_state, summaries[0], points[:24], context)
    best = first.get("production_max_recente") or (today or {}).get("production_max_recente") or {}
    # Aujourd'hui, demain puis J+2…J+6 : chaque jour de l'horizon a sa vue détaillée.
    first_views: list[DetailView] = ["today", "tomorrow"] if with_today else ["tomorrow"]
    views: list[DetailView] = [*first_views, *LATER_VIEWS] if horizon_days else []
    week_days = [
        WeekDay(
            day=s["date"],
            detail_view=views[i] if i < len(views) else None,
            production_kwh=round(s["production_kwh"], 3),
            weather=weather_quality(s["production_kwh"], best.get("max_kwh")),
            soc_start_percent=_round(s["soc_debut_pct"]),
            soc_end_percent=_round(s["soc_fin_pct"]),
            soc_max_percent=_round(s["soc_max_pct"]),
            grid_import_kwh=round(s["soutirage_kwh"], 3),
            grid_import_peak_kwh=round(s["soutirage_hp_kwh"], 3),
            grid_export_kwh=round(s["injection_kwh"], 3),
            devices=[
                PlannedDevice(
                    device=i["equipement"], start_min=i["debut_min"], end_min=i["fin_min"]
                )
                for i in s["equipements"]
            ],
            notices=notices({"avertissements": s["avertissements"]}, "week", lang),
        )
        for i, s in enumerate(summaries)
    ]
    execution = content.get("derniere_execution") or {}
    computed_at = execution.get("heure_iso")
    computed = datetime.fromisoformat(computed_at) if isinstance(computed_at, str) else None
    return WeekView(
        computed_at=computed,
        manual=bool(execution.get("manuel")),
        seconds=content.get("duree_s"),
        days=week_days,
        points=[
            WeekPoint(
                day=p["jour"],
                hour=p["heure"],
                off_peak=p["creuse"],
                soc_percent=p["pct"],
                soc_kwh=p["kwh"],
                production_kwh=p["production"],
                consumption_kwh=p["consommation"],
            )
            for p in points
        ],
        floor_percent=context.battery.floor_percent,
        solar=context.solar,
        now_index=reading_index(today_state, context) if with_today and today_state else None,
        # Les heures écartées ne concernent que le premier jour, et seulement s'il ouvre la
        # semaine ; la semaine ne dit rien des mesures plus anciennes.
        discarded_hours=(today_discarded or []) if with_today else [],
        notices=notices({"avertissements": content.get("avertissements", [])}, "week", lang),
        waiting_not_assigned=bool(first.get("taches_en_attente") and not first.get("affectations")),
        missing_days=missing_days(
            content.get("avertissements") or [],
            computed.date() if computed else None,
            [d.day for d in week_days],
        ),
    )


def _round(value: float | None) -> float | None:
    return None if value is None else round(value, 1)
