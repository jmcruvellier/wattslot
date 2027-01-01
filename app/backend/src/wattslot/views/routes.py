"""Routes des vues (lot 5.1) : ``/api/views/{yesterday|today|tomorrow|d2…d6|week}``.

Comme le dashboard de la v1, une vue ne déclenche jamais de calcul : elle lit le plan gardé en
base, avec le contexte de la maison au moment de la lecture.
"""

import asyncio
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ValidationError

from wattslot import (
    configuration,
    full_charge_dismissed,
    home_model,
    house_history,
    notifications,
    quality,
    reminders,
)
from wattslot.corrections import CorrectionStore
from wattslot.languages import language_of
from wattslot.objective_settings import Preset
from wattslot.planning import cancelled, choices, declared, ended, live, weather
from wattslot.planning.engine import Objective
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice
from wattslot.planning.journal import (
    CycleJournal,
    begun_the_day_before,
    cycle_appliances,
    separated_actual,
)
from wattslot.planning.open_meteo import position
from wattslot.planning.runner import programmed_by_hand, programmed_option
from wattslot.planning.sources import has_production, load_settings
from wattslot.planning.store import PlanStore
from wattslot.tariff import off_peak_ranges
from wattslot.unmetered import announced_runs
from wattslot.views.day import LATER_KINDS, DayView, Kind, LaterKind, build_day
from wattslot.views.display import Context, recalculated_production
from wattslot.views.night import night_end
from wattslot.views.now import (
    confirmed_starts,
    idle_reason,
    measure_now,
    upcoming_actions,
    with_waits,
)
from wattslot.views.sky import sky_of
from wattslot.views.timeline import running_at_midnight, split_carried
from wattslot.views.week import WeekView, build_week

router = APIRouter()

DayKind = Kind


def filtration_speeds(
    home: home_model.HomeModel, saved: configuration.Configuration
) -> dict[str, float] | None:
    """Vitesses réglées de la première durée à placer prise en compte ; ``None`` sans vitesse
    réglée (celles de la v1)."""
    for settings in configuration.effective(home, saved).devices:
        if settings.planned and settings.behavior is configuration.Behavior.RUNTIME:
            if settings.runtime is not None and settings.runtime.speeds:
                return {s.name: s.kw for s in settings.runtime.speeds}
            return None
    return None


def runtime_keys(home: home_model.HomeModel, saved: configuration.Configuration) -> set[str]:
    return configuration.keys_with(home, saved, frozenset({configuration.Behavior.RUNTIME}))


# Réglage du calcul d'avant le lot 3.6, quand la configuration n'a pas d'objectif.
FALLBACK_PRESETS = {
    Objective.COST: Preset.COST,
    Objective.IMPORT: Preset.AUTONOMY,
    Objective.SELF_CONSUMPTION: Preset.SELF_CONSUMPTION,
    Objective.CO2: Preset.CO2,
}


def objective_of(state: Any, saved: configuration.Configuration) -> Preset:
    """Objectif du calcul : celui de la configuration, sinon le réglage du calcul."""
    if saved.objective is not None:
        return saved.objective.preset
    return FALLBACK_PRESETS[load_settings(state.database).objective]


def _plausible(state: Any, content: Mapping[str, Any]) -> tuple[dict[str, Any], list[int]]:
    """Plan gardé avec les corrections en vigueur (Ma maison, onglet Données) appliquées à ses
    mesures horaires, puis sans ses mesures impossibles (qualité des données) : « Estimer » ou
    « Recalculer depuis le brut » comble le trou des courbes, « Écarter » le laisse."""
    home = home_model.load(state.graph)
    limit = quality.house_limit_kwh(home, configuration.load(state.graph))
    corrected = quality.corrected_actual(
        content, CorrectionStore(state.database).list(), home, state.raw.zone, limit
    )
    return quality.plausible_actual(corrected, limit)


def house_context(state: Any, day: date) -> Context:
    """Contexte de la maison pour le jour affiché (heures creuses de ce jour) ; ``state`` :
    l'état de l'application (``app.state``)."""
    saved = configuration.load(state.graph)
    home = home_model.load(state.graph)
    names = {device.key: device.name for device in home.devices}
    context = Context(
        zone=state.raw.zone,
        off_peak=tuple(off_peak_ranges(configuration.tariff_of(saved), day)),
        battery=configuration.battery_of(saved, home),
        appliances=tuple(
            a.name for a in cycle_appliances(home, saved) if a.key not in runtime_keys(home, saved)
        ),
        kinds={device.name: device.kind.value for device in home.devices},
        follows={
            names[settings.key]: names[settings.after]
            for settings in saved.devices
            if settings.after in names and settings.key in names
        },
        objective=objective_of(state, saved).value,
        solar=has_production(home),
        tariff=configuration.tariff_of(saved),
    )
    speeds = filtration_speeds(home, saved)
    return replace(context, pool_speeds=speeds) if speeds is not None else context


class Versions(BaseModel):
    """Heure (horodatage) du dernier calcul de chaque vue ; la page recharge la sienne quand
    elle change. Jours suivants (J+2 à J+6) : celle de l'horizon. Semaine : la plus récente de
    l'horizon, du jour et de demain."""

    yesterday: float | None = None
    today: float | None = None
    tomorrow: float | None = None
    d2: float | None = None
    d3: float | None = None
    d4: float | None = None
    d5: float | None = None
    d6: float | None = None
    week: float | None = None


@router.get("/api/views/versions")
def view_versions(request: Request) -> Versions:
    store = PlanStore(request.app.state.database)
    found = {kind: store.load(kind) for kind in ("yesterday", "today", "tomorrow", "horizon")}
    stamps = {k: p.computed_at.timestamp() if p is not None else None for k, p in found.items()}
    week = [v for k, v in stamps.items() if k in ("horizon", "today", "tomorrow") and v is not None]
    return Versions(
        yesterday=stamps["yesterday"],
        today=stamps["today"],
        tomorrow=stamps["tomorrow"],
        **{kind: stamps["horizon"] for kind in LATER_KINDS},
        week=max(week) if week else None,
    )


async def week_view_of(state: Any, lang: str = "fr") -> WeekView | None:
    """Vue Semaine, ``None`` sans horizon (aussi pour le serveur MCP, lot 6.1)."""
    store = PlanStore(state.database)
    horizon = store.load("horizon")
    if horizon is None:
        return None
    today, tomorrow = store.load("today"), store.load("tomorrow")
    context = house_context(state, today.day if today else datetime.now(UTC).date())
    # Les heures impossibles du jour sont écartées de la semaine comme de sa vue, et servent
    # au message « Mesure impossible écartée » de l'onglet Semaine (mesures plus anciennes : rien).
    today_content, today_discarded = (
        _plausible(state, today.content) if today is not None else (None, [])
    )
    view = await asyncio.to_thread(
        build_week,
        horizon.content,
        tomorrow.content if tomorrow else None,
        today_content,
        context,
        language_of(lang),
        today_discarded,
    )
    advice = full_charge_dismissed.filtered(
        full_charge_of(horizon.content), full_charge_dismissed.load(state.database)
    )
    if advice is not None and advice.status != "reached":
        view = view.model_copy(update={"full_charge": advice})
    programmed = programmed_option(state.database)
    if programmed is not None:
        view = view.model_copy(
            update={
                "full_charge_programmed": programmed,
                "full_charge_by_hand": programmed_by_hand(state.database),
            }
        )
    if view.days:
        runs = announced_runs(state.database, view.days[0].day, view.days[-1].day)
        dated = [d.model_copy(update={"announced": runs.get(d.day, [])}) for d in view.days]
        view = view.model_copy(update={"days": dated})
    # Temps de chaque jour d'après l'entité météo de HA (issue 454), lue au dernier calcul.
    forecast = weather.stored(today.content) if today is not None else None
    if forecast is None:
        return view
    where = position(getattr(state, "home_assistant", None))
    days = [
        d.model_copy(update={"sky": sky_of(forecast, d.day, context.zone, position=where)})
        for d in view.days
    ]
    return view.model_copy(update={"days": days})


def full_charge_of(content: Mapping[str, Any] | None) -> FullChargeAdvice | None:
    """Charge complète gardée avec l'horizon (issue 462) ; None sans elle ou illisible."""
    stored = (content or {}).get(ADVICE_KEY)
    if not isinstance(stored, dict):
        return None
    try:
        return FullChargeAdvice.model_validate(stored)
    except ValidationError:
        return None


def _with_sky(state: Any, view: DayView, now: datetime | None = None) -> DayView:
    """Vue d'un jour complétée du temps de ce jour (issue 454) et de la variante de charge
    complète proposées pour ce jour-là ou le lendemain (issue 462)."""
    store = PlanStore(state.database)
    horizon = store.load("horizon")
    advice = full_charge_dismissed.filtered(
        full_charge_of(horizon.content if horizon is not None else None),
        full_charge_dismissed.load(state.database),
    )
    # Le jour d'une option, et la veille : une charge réseau se fait la nuit qui précède.
    days = (view.day, view.day + timedelta(days=1))
    if advice is not None and any(o.kind != "wait" and o.day in days for o in advice.options):
        view = view.model_copy(update={"full_charge": advice})
    programmed = programmed_option(state.database)
    if programmed is not None and programmed.day in days:  # la veille : la carte d'Aujourd'hui
        view = view.model_copy(
            update={
                "full_charge_programmed": programmed,
                "full_charge_by_hand": programmed_by_hand(state.database),
            }
        )
    today = store.load("today")
    forecast = weather.stored(today.content) if today is not None else None
    zone = house_context(state, view.day).zone
    sky = sky_of(forecast, view.day, zone, now, position(getattr(state, "home_assistant", None)))
    if sky is None:
        return view
    return view.model_copy(update={"weather": view.weather.model_copy(update={"sky": sky})})


def later_day(state: Any, kind: LaterKind) -> tuple[date, dict[str, Any]] | None:
    """Jour J+2 à J+6 de l'horizon gardé (date et plan, avec l'heure du calcul de l'horizon) ;
    ``None`` si l'horizon manque ou s'est arrêté avant ce jour."""
    horizon = PlanStore(state.database).load("horizon")
    if horizon is None:
        return None
    # L'horizon est gardé sous la date de demain et ne contient que J+2…J+6.
    wanted = horizon.day + timedelta(days=LATER_KINDS.index(kind) + 1)
    for found in horizon.content.get("jours") or []:
        day = found.get("date_cible")
        day = day if isinstance(day, date) else date.fromisoformat(str(day))
        if day == wanted:
            execution = horizon.content.get("derniere_execution")
            content = {**found, "derniere_execution": execution} if execution else dict(found)
            if not content.get("production_max_recente"):
                # Référence de la météo (« journée couverte ») : celle des plans de demain ou
                # d'aujourd'hui, comme dans la vue Semaine. Sans elle, la tuile du soleil
                # n'avait pas de météo de J+2 à J+6 (constaté le 23/11/2026).
                store = PlanStore(state.database)
                for kind_kept in ("tomorrow", "today"):
                    kept = store.load(kind_kept)
                    best = kept.content.get("production_max_recente") if kept else None
                    if best:
                        content["production_max_recente"] = best
                        break
            return day, content
    return None


def _live(
    state: Any,
    content: dict[str, Any],
    day: date,
    moment: datetime,
    ends: list[ended.End],
) -> dict[str, Any]:
    """Plan d'aujourd'hui, ses cycles relus jusqu'au dernier relevé de la maison, au plus une fois
    par minute : l'instant de la fiche de l'appareil (``house_history.cycle_logs``)."""
    until = live.heard_until(state, moment)
    if until is None or not live.is_today(until, day, state.raw.zone):
        return content
    found = house_history.live_cycles(state, day, until, ended.moments(ends))
    return live.with_cycles(content, found)


async def day_view_of(
    state: Any, kind: DayKind, lang: str = "fr", counted: bool = True
) -> DayView | None:
    """Vue d'un jour, ``None`` sans plan (aussi pour le serveur MCP, lot 6.1). ``counted`` : coût
    et échanges comptés comme le Bilan, qui s'en passe, lui."""
    view = await _day_view(state, kind, lang)
    if view is None or not counted or getattr(state, "aggregator", None) is None:
        return view
    from wattslot import house_history

    house = await house_history.house_of(state)
    moment = datetime.now(UTC)
    return await asyncio.to_thread(house_history.counted_indicators, state, house, view, moment)


async def _day_view(state: Any, kind: DayKind, lang: str) -> DayView | None:
    if kind in LATER_KINDS:
        found = later_day(state, kind)
        if found is None:
            return None
        day, later = found
        context = house_context(state, day)
        view = await asyncio.to_thread(build_day, later, kind, context, language_of(lang))
        return _with_sky(state, view)
    plan = PlanStore(state.database).load(kind)
    if plan is None:
        return None
    context = house_context(state, plan.day)
    content, discarded = _plausible(state, plan.content)
    if plan.day < datetime.now(UTC).astimezone(state.raw.zone).date():
        # Journée finie : ses cycles tels que le journal les sépare, comme le bilan et la fiche.
        content = separated_actual(
            content,
            CycleJournal(state.database, state.raw, state.aggregator),
            home_model.load(state.graph),
            configuration.load(state.graph),
            plan.day,
        )
    moment = datetime.now(UTC)
    ends = ended.load(state.database, plan.day) if kind == "today" else []
    drawing = ended.drawing_of(state, moment)
    if kind == "today":
        content = await asyncio.to_thread(_live, state, content, plan.day, moment, ends)
    content = ended.settled(content, ends, drawing)
    today_estimate = None
    if kind == "tomorrow":
        today = PlanStore(state.database).load("today")
        if today is not None and today.day == plan.day - timedelta(days=1):
            production = [
                round(float(today.content.get("production_solaire_horaire", {}).get(h, 0)), 3)
                for h in range(24)
            ]
            recalculated = recalculated_production(
                production, _plausible(state, today.content)[0].get("donnees_reelles_cache")
            )
            today_estimate = recalculated if recalculated is not None else sum(production)
    next_day = None
    if kind == "yesterday":
        # Cycles en cours à minuit : leur suite, mesurée dans le plan d'aujourd'hui.
        today = PlanStore(state.database).load("today")
        if today is not None and today.day == plan.day + timedelta(days=1):
            following = _plausible(state, today.content)[0]
            _, next_day = split_carried(
                following.get("donnees_reelles_cache"),
                following.get("suite_veille") or [],
                house_context(state, today.day),
                running_at_midnight(content.get("donnees_reelles_cache")),
            )
    previous_day: Mapping[str, Mapping[str, Any]] | None = None
    if kind == "yesterday":
        previous_day = begun_the_day_before(
            CycleJournal(state.database, state.raw, state.aggregator),
            home_model.load(state.graph),
            configuration.load(state.graph),
            plan.day,
        )
    if kind == "today":
        # Cycles en cours à minuit hier : leur départ et leur énergie de la veille.
        yesterday = PlanStore(state.database).load("yesterday")
        if yesterday is not None and yesterday.day == plan.day - timedelta(days=1):
            previous_day = running_at_midnight(
                _plausible(state, yesterday.content)[0].get("donnees_reelles_cache")
            )
    language = language_of(lang)
    view = await asyncio.to_thread(
        build_day, content, kind, context, language, today_estimate, next_day, previous_day
    )
    view = view.model_copy(update={"discarded_hours": discarded})
    if kind != "yesterday":
        told = announced_runs(state.database, plan.day, plan.day).get(plan.day, [])
        view = view.model_copy(update={"announced": told})
    if kind != "today":
        view = _with_sky(state, view)
        if kind == "tomorrow":  # avec le lever du soleil
            view = view.model_copy(update={"night_end_hour": night_end(view)})
        return view
    # Aujourd'hui (lot 6b.3) : le moment, d'après les agrégats, et le prochain appareil à lancer.
    view = _with_sky(state, view, moment)  # avec le temps de l'heure en cours
    explanations = {e.device: e.text for e in view.explanations}
    details = {e.device: e.explanation for e in view.explanations}
    launches = declared.launches(state.database, plan.day)
    launched = {launch.device for launch in launches}
    planning = content.get("planning", [])
    timeline = ended.marked(view.timeline, planning, ends, launches, drawing, context)
    timeline = with_waits(timeline, moment, context)
    view = view.model_copy(update={"timeline": timeline})
    actions = upcoming_actions(view.timeline, explanations, moment, context, details, launched)
    cancellations = cancelled.on_day(state.database, plan.day)
    dropped = {row.device for row in cancellations}
    confirmed = confirmed_starts(view.timeline, launches, context)
    if actions:
        reminded = reminders.pending(state.database, plan.day)
        can_remind = notifications.load(state.database).service_of("device_now") is not None
        actions = [
            action.model_copy(
                update={
                    "request": choices.request_of(planning, action.device),
                    "reminder": action.device in reminded,
                    "can_remind": can_remind,
                }
            )
            for action in actions
        ]
    return view.model_copy(
        update={
            "now": await asyncio.to_thread(
                measure_now, state, moment, context, language, bool(view.phases)
            ),
            "next_action": actions[0] if actions else None,
            "upcoming": actions,
            "idle_reason": (None if actions else idle_reason(view.timeline, launched, dropped)),
            "confirmed_starts": confirmed,
            "declared_launches": [start.device for start in confirmed],
            # Planifications annulées pour aujourd'hui, rétablies depuis la frise.
            "timeline": view.timeline.model_copy(
                update={"cancelled": sorted(dropped), "cancellations": cancellations}
            ),
        }
    )


@router.get("/api/views/week")
async def week_view(request: Request, lang: str = "fr") -> WeekView:
    """Vue Semaine : les 7 jours de l'horizon, précédés d'aujourd'hui ; 404 sans horizon."""
    found = await week_view_of(request.app.state, lang)
    if found is None:
        raise HTTPException(status_code=404, detail="no_plan")
    return found


@router.get("/api/views/{kind}")
async def day_view(request: Request, kind: DayKind, lang: str = "fr") -> DayView:
    """Vue d'un jour : séries prévues et réelles, résumé de fin de journée ; 404 sans plan."""
    found = await day_view_of(request.app.state, kind, lang)
    if found is None:
        raise HTTPException(status_code=404, detail="no_plan")
    return found
