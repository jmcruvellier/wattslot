"""Vue d'un jour : Hier, Aujourd'hui ou Demain (lot 5.1).

Séries horaires prévues et réelles, résumé de fin de journée (courbe recalée sur le réel et
prévision du premier calcul du jour), horodatages. La frise, les bandeaux, les avertissements et
les explications viennent compléter la vue dans les PR suivantes du lot.
"""

from collections.abc import Mapping, Sequence
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel

from wattslot.planning.forecast_quality import ForecastQuality, assess, first
from wattslot.planning.full_charge import FullChargeAdvice, FullChargeOption
from wattslot.planning.recommendation import recommendation
from wattslot.unmetered import AnnouncedRun
from wattslot.views.banners import (
    Departure,
    DeviceExplanation,
    Freshness,
    Indicators,
    Notice,
    WeatherBanner,
    as_stored,
    departure,
    explanations,
    freshness,
    notices,
    tomorrow_departure,
    weather,
)
from wattslot.views.cards import Cards, build_cards
from wattslot.views.display import (
    BATTERY,
    Context,
    battery_charge,
    day_summary,
    displayed_soc,
    find_item,
    grid_exchange,
    initial_forecast_summary,
    phase_hours,
    recalculated_production,
)
from wattslot.views.now import ConfirmedStart, IdleReason, NextAction, Now
from wattslot.views.timeline import Timeline, build_timeline

# Jours de l'horizon après demain (J+2 à J+6) : affichés comme Demain, prévision seulement.
LaterKind = Literal["d2", "d3", "d4", "d5", "d6"]
LATER_KINDS: tuple[LaterKind, ...] = ("d2", "d3", "d4", "d5", "d6")
Kind = Literal["yesterday", "today", "tomorrow", "d2", "d3", "d4", "d5", "d6"]
# Jours d'avance de la prévision de chaque vue (qualité des prévisions).
DAYS_AHEAD: dict[str, int] = {
    "yesterday": -1,
    "today": 0,
    "tomorrow": 1,
    **{kind: int(kind[1:]) for kind in LATER_KINDS},
}


class HourPoint(BaseModel):
    """Une heure : prévu (plan) et réel (relevés), en kWh sur l'heure ; SoC en fin d'heure."""

    hour: int
    off_peak: bool
    production_kwh: float
    consumption_kwh: float  # consommation de base et équipements prévus
    grid_import_kwh: float
    grid_export_kwh: float
    battery_charge_kwh: float
    battery_discharge_kwh: float
    soc_percent: float | None  # courbe affichée : recalée sur le réel quand il existe
    production_actual_kwh: float | None = None
    consumption_actual_kwh: float | None = None
    grid_import_actual_kwh: float | None = None
    grid_export_actual_kwh: float | None = None
    soc_actual_percent: float | None = None


class DaySummary(BaseModel):
    """Fin de journée : SoC final et maximal (et son heure), énergies de la journée."""

    soc_end_kwh: float
    soc_end_percent: float
    soc_max_kwh: float
    soc_max_percent: float
    soc_max_hour: int
    charge_kwh: float
    discharge_kwh: float
    grid_import_kwh: float
    grid_export_kwh: float
    production_kwh: float
    consumption_kwh: float | None = None  # maison, comme au Bilan ; absente sans lui


# Clés du résumé de la v1 (``prevision_initiale`` gardée dans le plan du jour).
_V1_SUMMARY = {
    "soc_final_kwh": "soc_end_kwh",
    "soc_final_pct": "soc_end_percent",
    "soc_max_kwh": "soc_max_kwh",
    "soc_max_pct": "soc_max_percent",
    "heure_soc_max": "soc_max_hour",
    "charge_total": "charge_kwh",
    "decharge_total": "discharge_kwh",
    "soutire_total": "grid_import_kwh",
    "injecte_total": "grid_export_kwh",
    "production_totale": "production_kwh",
}


def stored_initial_forecast(state: Mapping[str, Any]) -> dict[str, Any]:
    """Prévision du premier calcul du jour, gardée dans le plan au format de la v1
    (``prevision_initiale``, ``resume_prevision_initiale`` de la v1)."""
    summary = initial_forecast_summary(state)
    return {old: summary[new] for old, new in _V1_SUMMARY.items()}


def summary_from_v1(found: Mapping[str, Any] | None) -> DaySummary | None:
    if not found:
        return None
    return DaySummary.model_validate({new: found[old] for old, new in _V1_SUMMARY.items()})


class PhaseDay(BaseModel):
    """Échanges d'une phase avec le réseau sur la journée (triphasé, calcul par phase), en kWh :
    prévus par le plan, et mesurés jusqu'ici par les capteurs de la phase, s'il y en a."""

    phase: int  # 1, 2 ou 3
    import_kwh: float
    export_kwh: float
    import_actual_kwh: float | None = None
    export_actual_kwh: float | None = None


class BatteryCurve(BaseModel):
    """Courbe d'état de charge d'un groupe de batteries (plan calculé par phase) ou d'une seule
    batterie, à côté de celle de toutes les batteries de la maison. Valeurs en %, à la fin de
    chaque heure du jour ; ``None`` : pas de valeur."""

    # Groupe : 1, 2 ou 3, ou 0 pour les batteries qui compensent le total. ``None`` : une
    # batterie, nommée par ``name``.
    phase: int | None = None
    key: str | None = None
    name: str | None = None
    # Prévu : pour un groupe seulement, le plan n'ayant pas de prévision par batterie.
    planned: list[float | None] | None = None
    actual: list[float | None] = []
    midnight_percent: float | None = None  # départ mesuré à minuit


def battery_curves(
    state: Mapping[str, Any], actual: Mapping[str, Any] | None
) -> list[BatteryCurve]:
    """Courbes par groupe et par batterie : chaque groupe d'un plan calculé par phase (prévu,
    et mesuré d'après ses batteries, pondérées par leur capacité), suivi de ses batteries s'il
    en réunit plusieurs ; sans groupe, chaque batterie d'une maison qui en a plusieurs. Aucune
    avec une seule batterie : la courbe de la maison est la sienne."""
    measured = list((actual or {}).get("batterie_reelle_segments_par_batterie") or [])

    def levels(one: Mapping[str, Any]) -> list[float | None]:
        return [_value(one.get("soc_pct_fin_heure"), h) for h in range(24)]

    def single(one: Mapping[str, Any]) -> BatteryCurve:
        return BatteryCurve(
            key=str(one.get("cle")),
            name=str(one.get("nom")),
            actual=levels(one),
            midnight_percent=one.get("soc_pct_minuit"),
        )

    def together(members: Sequence[Mapping[str, Any]]) -> tuple[list[float | None], float | None]:
        """(état de charge du groupe à chaque heure, départ à minuit) : celui de ses batteries,
        pondéré par leur capacité ; rien pour une heure où l'une d'elles n'a pas de relevé."""
        weights = [float(one.get("capacite_kwh") or 0.0) for one in members]
        if not members or any(weight <= 0 for weight in weights):
            return [None] * 24, None

        def mean(values: Sequence[float | None]) -> float | None:
            if any(value is None for value in values):
                return None
            total = sum(w * (v or 0.0) for w, v in zip(weights, values, strict=True))
            return round(total / sum(weights), 1)

        each = [levels(one) for one in members]
        return (
            [mean([found[h] for found in each]) for h in range(24)],
            mean([one.get("soc_pct_minuit") for one in members]),
        )

    battery = find_item(state.get("planning", []), BATTERY)
    groups = (battery or {}).get("groupes") or []
    if not groups:
        return [single(one) for one in measured] if len(measured) > 1 else []
    found = []
    for group in sorted(groups, key=lambda g: g["phase"] or 9):
        capacity = group.get("capacite_kwh")
        soc = group.get("soc_horaire_kwh")
        members = [one for one in measured if one.get("phase") == group["phase"]]
        hourly, midnight = together(members)
        found.append(
            BatteryCurve(
                phase=group["phase"],
                planned=[
                    round(value / capacity * 100, 1) if value is not None else None
                    for value in (_value(soc, h) for h in range(24))
                ]
                if soc and capacity
                else None,
                actual=hourly,
                midnight_percent=midnight,
            )
        )
        if len(members) > 1:
            found += [single(one) for one in members]
    return found


def phase_days(state: Mapping[str, Any], actual: Mapping[str, Any] | None) -> list[PhaseDay]:
    """Les trois phases d'un plan calculé par phase ; aucune sinon."""
    found = []

    def by_phase(values: Mapping[Any, Any] | None) -> dict[int, Any]:
        """Par numéro de phase, que les clés soient des nombres ou du texte (JSON)."""
        return {int(phase): found for phase, found in (values or {}).items()}

    measured_in = by_phase((actual or {}).get("reseau_reel_soutire_par_phase"))
    measured_out = by_phase((actual or {}).get("reseau_reel_injecte_par_phase"))
    for phase, hourly in sorted(by_phase(state.get("residu_reseau_par_phase")).items()):
        values = phase_hours(hourly).values()
        bought, sold = measured_in.get(phase), measured_out.get(phase)
        found.append(
            PhaseDay(
                phase=phase,
                import_kwh=round(sum(max(0.0, -v) for v in values), 3),
                export_kwh=round(sum(max(0.0, v) for v in values), 3),
                # Un compteur suivi qui n'a pas bougé a compté 0 kWh : seule une phase
                # sans compteur est « sans mesure ».
                import_actual_kwh=round(sum(bought.values()), 3) if bought is not None else None,
                export_actual_kwh=round(sum(sold.values()), 3) if sold is not None else None,
            )
        )
    return found


class DayView(BaseModel):
    kind: Kind
    day: date
    computed_at: datetime | None = None  # dernier calcul de ce plan
    manual: bool = False  # calcul lancé à la main
    actual_updated_at: datetime | None = None  # dernier relevé des données réelles
    battery_capacity_kwh: float | None = None  # aucune : maison sans batterie
    battery_floor_percent: float | None = None  # plancher de décharge (graphique du SoC)
    hours: list[HourPoint]
    summary: DaySummary  # courbe affichée
    initial_forecast: DaySummary | None = None  # premier calcul du jour (Aujourd'hui, Hier)
    production_recalculated_kwh: float | None = None  # mesurée puis prévue (avec relevé)
    timeline: Timeline
    departure: Departure | None = None  # maison avec batterie
    weather: WeatherBanner
    # Charge complète (issue 462) : quand une de ses options porte sur ce jour-là ou le
    # lendemain (une charge réseau se fait la nuit qui précède) ; aucune sinon.
    full_charge: FullChargeAdvice | None = None
    # Option programmée (issue 462, lot 5) portant sur ce jour-là ou le lendemain : appliquée
    # par le script.
    full_charge_programmed: FullChargeOption | None = None
    full_charge_by_hand: bool = False  # réglée à la main (« C'est réglé »), sans script
    solar: bool = True  # faux : maison sans installation solaire, ni carte Soleil ni bandeau
    # Plan calculé pendant la reprise de l'historique de HA : compteurs qui restaient ; aucun :
    # plan complet.
    history_pending: int | None = None
    # Heures dont une mesure impossible a été écartée (qualité des données) : un trou dans les
    # courbes, rien dans les totaux.
    discarded_hours: list[int] = []
    notices: list[Notice] = []
    freshness: Freshness | None = None
    indicators: Indicators | None = None
    # Qualité des prévisions, d'après les données du calcul ; aucune : plan d'avant ce critère.
    # Hier : celle de la première prévision, que la précision et les chiffres comparent ; aucune :
    # elle n'a pas été gardée.
    forecast_quality: ForecastQuality | None = None
    objective: str = "cost"  # objectif du calcul : indicateur mis en avant
    explanations: list[DeviceExplanation] = []
    recommendation: str | None = None  # texte du plan, dans la langue demandée
    cards: Cards | None = None  # Aujourd'hui et Hier : estimé et mesuré au relevé
    phases: list[PhaseDay] = []  # triphasé, plan calculé par phase : échanges de chacune
    # Plusieurs batteries : état de charge de chaque groupe (calcul par phase) et de chacune.
    battery_curves: list[BatteryCurve] = []
    # Aujourd'hui (lot 6b.3) : le moment et le prochain appareil à lancer, ajoutés par les routes.
    now: Now | None = None
    next_action: NextAction | None = None
    # Tous les appareils encore à lancer aujourd'hui, ``next_action`` en tête.
    upcoming: list[NextAction] = []
    # Sans prochaine action : pourquoi (tout est lancé, annulé, rien de prévu aujourd'hui).
    idle_reason: IdleReason | None = None
    # Départs confirmés (« C'est lancé ») que les mesures ne montrent pas encore : on peut
    # revenir dessus. ``declared_launches`` : leurs cycles seulement (ancienne interface).
    confirmed_starts: list[ConfirmedStart] = []
    declared_launches: list[str] = []
    # Demain : heure où finit la nuit qui y mène (``night.night_end``), ajoutée par les routes.
    night_end_hour: int | None = None
    # Équipements sans capteur annoncés pour aujourd'hui ou demain, ajoutés par les routes.
    announced: list[AnnouncedRun] = []


def _value(values: Mapping[Any, Any] | None, h: int) -> float | None:
    if not values:
        return None
    found = values.get(h, values.get(str(h)))
    return None if found is None else round(float(found), 3)


def whole_day(
    planned: Indicators,
    state: Mapping[str, Any],
    actual: Mapping[str, Any] | None,
    context: Context,
) -> Indicators:
    """Indicateurs de la journée entière (Aujourd'hui, Hier) : le plan ne chiffre que les heures
    qui restaient à son calcul (à 22 h, deux heures : 1,3 kWh d'achat pour une journée de
    11 kWh) ; les heures d'avant y sont ajoutées, mesurées, au tarif de la maison. Sans mesure ni
    tarif, ceux du plan seuls."""
    # Heure locale du calcul : ses indicateurs portent sur elle et les suivantes.
    first = state.get("heure_execution")
    if not isinstance(first, int) or not 0 < first <= 24:
        return planned
    planned_hours = range(first, 24)
    past = range(first)
    if not past or not actual or context.tariff is None:
        return planned
    imported = {h: _value(actual.get("reseau_reel_soutire_horaire"), h) or 0.0 for h in past}
    exported = {h: _value(actual.get("reseau_reel_injecte_horaire"), h) or 0.0 for h in past}
    produced_past = sum(_value(actual.get("production_reelle_horaire"), h) or 0.0 for h in past)
    day = state.get("date_cible")
    day = day if isinstance(day, date) else date.fromisoformat(str(day))
    price, export_price = context.tariff.hourly(day), context.tariff.export_hourly(day)
    production = state.get("production_solaire_horaire") or {}
    produced = produced_past + sum(_value(production, h) or 0.0 for h in planned_hours)
    exported_total = planned.export_kwh + sum(exported.values())
    battery = sum(
        float(s.get("energie_kwh") or 0)
        for s in actual.get("batterie_reelle_segments") or []
        if isinstance(s.get("debut_iso"), str)
        and datetime.fromisoformat(s["debut_iso"]).hour < first
    )
    return planned.model_copy(
        update={
            "cost_eur": round(
                planned.cost_eur
                + sum(price[h] * kwh for h, kwh in imported.items())
                - sum(export_price[h] * kwh for h, kwh in exported.items()),
                6,  # l'écran seul arrondit : 0,0004 € n'est pas zéro
            ),
            "import_kwh": round(planned.import_kwh + sum(imported.values()), 3),
            "export_kwh": round(exported_total, 3),
            "self_consumption_percent": round(100 * (produced - exported_total) / produced, 1)
            if produced > 0.01
            else None,
            "battery_throughput_kwh": round(planned.battery_throughput_kwh + battery, 3),
            # Intensité carbone des heures passées inconnue : pas de total à moitié.
            "co2_kg": None,
        }
    )


def _datetime(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def build_day(
    state: Mapping[str, Any],
    kind: Kind,
    context: Context,
    lang: str = "fr",
    today_estimate_kwh: float | None = None,
    next_day: Mapping[str, Sequence[Mapping[str, Any]]] | None = None,
    previous_day: Mapping[str, Mapping[str, Any]] | None = None,
) -> DayView:
    """Vue d'un plan gardé en base (format de la v1). Les données réelles du plan ne servent
    pas à la vue Demain ; ``today_estimate_kwh`` : production estimée d'aujourd'hui, comparée
    à celle de demain ; ``next_day`` (vue Hier) : suite mesurée aujourd'hui des cycles en cours
    à minuit, qui les finit (``timeline.completed``) ; ``previous_day`` : leur
    départ la veille (``timeline.running_at_midnight``)."""
    # Demain et les jours suivants : prévision seulement, affichés de la même façon.
    later = kind in LATER_KINDS
    shown: Kind = "tomorrow" if later else kind
    actual = None if shown == "tomorrow" else state.get("donnees_reelles_cache") or None
    planning = state.get("planning", [])
    battery = find_item(planning, BATTERY)
    curve = displayed_soc(state, actual, context)
    imports, exports = grid_exchange(state)
    charge = battery_charge(state)
    discharge = [0.0] * 24
    for movement in battery.get("mouvements", []) if battery else []:
        if movement["action"] != "charge":
            discharge[movement["heure"]] += movement["energie_kwh"]
    off_peak = context.off_peak_hours()
    soc_actual = (actual or {}).get("soc_pct_fin_heure") or (actual or {}).get("soc_pct_reel")
    hours = []
    for h in range(24):
        hours.append(
            HourPoint(
                hour=h,
                off_peak=off_peak[h],
                production_kwh=curve.production[h],
                consumption_kwh=round(curve.baseline.get(h, 0) + curve.planned.get(h, 0), 3),
                grid_import_kwh=round(imports.get(h, 0.0), 3),
                grid_export_kwh=round(exports.get(h, 0.0), 3),
                battery_charge_kwh=round(charge.get(h, 0.0), 3),
                battery_discharge_kwh=round(discharge[h], 3),
                soc_percent=curve.soc_percent[h] if battery else None,
                production_actual_kwh=_value((actual or {}).get("production_reelle_horaire"), h),
                consumption_actual_kwh=_value((actual or {}).get("consommation_reelle_horaire"), h),
                grid_import_actual_kwh=_value((actual or {}).get("reseau_reel_soutire_horaire"), h),
                grid_export_actual_kwh=_value((actual or {}).get("reseau_reel_injecte_horaire"), h),
                soc_actual_percent=_value(soc_actual, h),
            )
        )
    updated_at = _datetime((actual or {}).get("heure_maj_iso"))
    if kind == "yesterday":
        reference_hour = 24.0
    else:
        moment = (updated_at or datetime.now(context.zone)).astimezone(context.zone)
        reference_hour = moment.hour + moment.minute / 60
    timeline = build_timeline(
        state,
        actual,
        reference_hour,
        sum(curve.production),
        sum(point.consumption_kwh for point in hours),
        context,
        next_day,
        previous_day,
    )
    execution = state.get("derniere_execution") or {}
    computed_at = _datetime(execution.get("heure_iso"))
    capacity = state.get("capacite_batterie_kwh", 1.0) or 1.0
    initial = battery.get("soc_initial_kwh", 0.0) if battery else 0.0
    if battery is None:
        start = None
    elif shown == "tomorrow":
        start = tomorrow_departure(state, capacity, initial, context)
        if later:  # SoC prévu à la fin du jour précédent de l'horizon
            # Pas de « dernière charge complète » : les jours de l'horizon n'en ont pas
            # l'historique (« Aucune charge à 100 % depuis jours », priorité infondée).
            start = start.model_copy(update={"source": "eve", "badge": None, "full_charge": None})
    else:
        start = departure(state, actual, capacity, initial, context)
    indicators, explained = explanations(state, lang)
    if shown != "tomorrow" and indicators is not None:
        indicators = whole_day(indicators, state, actual, context)
    summary = day_summary(state, curve.soc_percent)
    cards = None
    if kind == "yesterday" or kind == "today":
        cards = build_cards(
            state,
            actual,
            kind,
            reference_hour,
            curve.soc_percent,
            {
                "charge": [p.battery_charge_kwh for p in hours],
                "discharge": [p.battery_discharge_kwh for p in hours],
                "grid_import": [p.grid_import_kwh for p in hours],
                "grid_export": [p.grid_export_kwh for p in hours],
                "production": [p.production_kwh for p in hours],
                "consumption": [p.consumption_kwh for p in hours],
            },
            {old: summary[new] for old, new in _V1_SUMMARY.items()},
            state.get("prevision_initiale"),
            battery,
        )
    day = state.get("date_cible")
    has_battery = battery is not None and (state.get("capacite_batterie_kwh") or 0) > 0
    return DayView(
        kind=kind,
        day=day if isinstance(day, date) else date.fromisoformat(str(day)),
        computed_at=computed_at,
        manual=bool(execution.get("manuel")),
        actual_updated_at=_datetime((actual or {}).get("heure_maj_iso")),
        # Le calcul garde une ligne « Batterie » de 0 kWh pour une maison sans batterie : rien
        # n'en est affiché (essai d'installation du 21/10/2026).
        battery_capacity_kwh=state.get("capacite_batterie_kwh") if has_battery else None,
        battery_floor_percent=context.battery.floor_percent if has_battery else None,
        hours=hours,
        summary=DaySummary.model_validate(summary),
        initial_forecast=summary_from_v1(state.get("prevision_initiale"))
        if shown != "tomorrow"
        else None,
        production_recalculated_kwh=recalculated_production(curve.production, actual),
        timeline=timeline,
        departure=start,
        weather=weather(state, actual, curve.production, shown, today_estimate_kwh),
        solar=context.solar,
        history_pending=state.get("historique_en_reprise") or None,
        notices=notices(state, shown, lang),
        freshness=freshness(computed_at, shown, datetime.now(context.zone)),
        indicators=indicators,
        forecast_quality=first(state.get("prevision_initiale"))
        if kind == "yesterday"
        else assess(state, DAYS_AHEAD[kind], context.solar),
        objective=context.objective,
        explanations=explained,
        recommendation=recommendation(as_stored(state), lang) if state.get("planning") else None,
        cards=cards,
        phases=phase_days(state, actual),
        battery_curves=battery_curves(state, actual),
    )
