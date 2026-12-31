"""Entrée du calcul, typée.

Mêmes informations que l'entrée de ``calculer_planning`` (v1) : le lot 2.2 la construira à
partir des données de la v2. ``from_v1`` la lit dans le format de la v1 (états capturés).
"""

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from typing import Any

from wattslot.home_model import Phase
from wattslot.planning.co2_sources import Co2Context
from wattslot.planning.cycles import Segment, Shape
from wattslot.planning.forecast_quality import BaselineQuality
from wattslot.planning.plan import POOL, Reason
from wattslot.planning.reference import ident
from wattslot.tariff import V1 as V1_TARIFF
from wattslot.tariff import Tariff, TariffContext
from wattslot.time_constraints import TimeConstraint


@dataclass(frozen=True)
class TaskRequest:
    """Tâche de la liste de HA : un équipement à faire tourner."""

    name: str
    uid: str | None = None
    due: date | None = None  # tâche datée (récurrente, ou à la demande avec échéance)
    on_demand: bool = False  # « à la demande » (linge, lave-vaisselle), sinon récurrente
    depends_on: str | None = None  # nom de la tâche à finir avant (sèche-linge)
    needed_since: date | None = None  # besoin détecté (affectation à un jour)
    rule: str | None = None  # règle de récurrence (RFC 5545) d'une tâche récurrente
    # Rang du cycle parmi ceux du même équipement dans la journée (``occurrences.numbered``) ;
    # None : pas encore numérotée.
    rank: int | None = None
    asked_at: datetime | None = None  # demande de l'application : moment où elle a été faite
    # Demande de l'application : cycle à terminer avant cette heure (1 à 24) le jour où il
    # tourne — le jour ``latest`` seulement pour une demande datée ; souple
    # (``problem.Task.finish_min``).
    finish_hour: int | None = None
    # Demande datée de l'application : au plus tard ce jour. Elle est en attente et peut tourner
    # d'aujourd'hui à ce jour (``assignment.decide``) ; elle ne tournait que ce jour-là (lot 2 de
    # l'issue 427).
    latest: date | None = None

    def finish_on(self, day: date) -> int | None:
        """Heure limite le jour ``day`` : celle de la demande, sauf un jour d'avant sa date
        (demandée le soir pour demain avant 19 h, elle peut tourner ce soir après 19 h)."""
        if self.latest is not None and day < self.latest:
            return None
        return self.finish_hour

    @property
    def ident(self) -> str:
        return ident(self.name, self.rank)


@dataclass(frozen=True)
class CycleProfile:
    """Cycle mesuré d'un équipement (médiane des cycles réels sur 30 jours)."""

    energy_kwh: float
    duration_min: float
    shape: Shape | None = None


@dataclass(frozen=True)
class DailyProfile:
    """Consommation journalière d'un équipement, repli sans cycle mesuré."""

    daily_kwh: tuple[float, ...] = ()
    max_kwh: float | None = None
    avg_kwh: float | None = None
    total_kwh: float | None = None


@dataclass(frozen=True)
class FrozenCycle:
    """Cycle décidé plus tôt dans la journée (« passé gelé »), gardé tel quel."""

    name: str
    start_hour: int
    end_hour: int
    energy_kwh: float
    start_min: int | None = None
    end_min: int | None = None
    cycle_min: float | None = None
    shape: Shape | None = None
    priority: int = 3
    rank: int = 1  # rang du cycle parmi ceux du même équipement dans la journée
    uid: str | None = None  # tâche ou demande dont il est le cycle ; None : plan d'avant

    @property
    def ident(self) -> str:
        return ident(self.name, self.rank)


@dataclass(frozen=True)
class NextDay:
    """Lendemain du jour calculé, pour prolonger le calcul après minuit (un cycle lancé le soir
    peut finir le lendemain) : prévision du lendemain, heure par heure ; ``prices_known`` : faux
    si le tarif du lendemain n'est pas encore connu (prix dynamiques, couleur du jour), et le
    débordement alors refusé."""

    net_kwh: Mapping[int, float]
    production_kwh: Mapping[int, float]
    prices_known: bool = True


@dataclass(frozen=True)
class CarriedCycle:
    """Fin d'un cycle commencé la veille avant minuit : consommation déjà décidée du jour, de
    minuit à ``end_min``."""

    name: str
    end_min: int
    hourly_kwh: Mapping[int, float]  # heure du jour → kWh
    energy_kwh: float = 0.0  # énergie du cycle entier


@dataclass(frozen=True)
class Battery:
    capacity_kwh: float
    stored_kwh: float
    soc_percent: float
    charge_max_w: float
    discharge_max_w: float
    round_trip_percent: float | None = None
    charge_efficiency_percent: float | None = None  # mesurés par sens, s'ils sont connus
    discharge_efficiency_percent: float | None = None
    efficiency_days: int | None = None
    # Plannings actifs : (mode, heure de début, heure de fin, minute de fin) ; -1 = autoconso.
    # Ceux de l'entrée de la v1 ; sans planning, la plage active ci-dessous.
    schedules: tuple[tuple[int, int, int, int], ...] = ()
    # Réglages (lot 3.3) ; par défaut ceux de la v1, pour une entrée au format de la v1.
    floor_percent: float = 12.0
    active_from_hour: int = 6
    active_to_hour: int = 24
    full_charge_every_days: int | None = 6
    full_charge_from_grid: bool = False  # proposer une charge réseau (issue 462, lot 2)
    full_charge_grid_power_w: float | None = None  # sa puissance ; aucune : la charge maximale
    floor_ranges: tuple[tuple[int, int, float], ...] = ()  # (début, fin exclue, %), lot 3.5
    # Heure en cours : part déjà écoulée et variation mesurée du contenu stocké depuis son début
    # (kWh) ; ``stored_kwh`` est alors le contenu mesuré maintenant.
    hour_elapsed: float = 0.0
    hour_change_kwh: float = 0.0


@dataclass(frozen=True)
class Runtime:
    """Durée de fonctionnement à placer (lot 3.4) : filtration de piscine, déshumidificateur…"""

    name: str  # nom de l'équipement, celui de l'élément du plan
    speeds: tuple[tuple[str, float], ...]  # (mode, kW), de la plus basse à la plus haute
    minimum_hours: Mapping[str, int]  # par saison (``runtime_settings.season``)
    skip_days: Mapping[str, int]  # jours sans fonctionnement tolérés, par saison
    max_starts: int = 2
    past: Mapping[int, str] = field(default_factory=dict)  # heure → mode déjà planifié
    # Jours consécutifs sans fonctionnement (lot 3.5) ; None : compteur de la v1 (historique).
    days_off: int | None = None


@dataclass(frozen=True)
class Need:
    """Besoin d'énergie avant une échéance (lot 3.4) : véhicule électrique, ballon piloté…"""

    name: str  # nom de l'équipement, celui de l'élément du plan
    energy_kwh: float
    earliest_hour: int
    deadline_hour: int  # énergie fournie avant cette heure
    max_kw: float
    steps: bool = False  # tout ou rien à la puissance maximale
    daily: bool = True  # sinon demandé par une tâche du jour : pas repris les jours suivants


# La filtration de la v1 : celle d'une entrée au format de la v1 (les 13 états capturés).
V1_POOL = Runtime(
    name=POOL,
    speeds=(("silence", 0.130), ("eco", 0.415)),
    minimum_hours={"summer": 2, "mid_season": 1, "winter": 0},
    skip_days={"summer": 1, "mid_season": 2, "winter": 365},
)


@dataclass(frozen=True)
class RecentHistory:
    last_full_charge: date | None = None
    days: int | None = None
    days_without_filtration: int = 0


@dataclass(frozen=True)
class GridSlips:
    """Petits échanges avec le réseau (``grid_slips``) : achat d'une heure où la batterie charge,
    injection d'une heure de soleil."""

    import_kwh: float
    export_kwh: float


@dataclass(frozen=True)
class PlanningInput:
    day: date
    first_hour: int  # heure d'exécution : rien n'est décidé avant
    net_kwh: Mapping[int, float]  # production moins ligne de base, signé, toutes les heures
    production_kwh: Mapping[int, float]
    battery: Battery
    due_tasks: tuple[TaskRequest, ...] = ()
    waiting_tasks: tuple[TaskRequest, ...] = ()
    assignments: Mapping[str, date] | None = None  # tâche en attente (uid) → jour choisi
    # Départs choisis par l'utilisateur pour aujourd'hui (``planning.choices``) : cycle
    # (``TaskRequest.ident``) → minutes depuis minuit, imposés au calcul.
    chosen_starts: Mapping[str, int] = field(default_factory=dict)
    # Départs annoncés par le plan précédent de la même journée (celui du jour, ou celui de
    # demain calculé la veille) : appareil → minutes depuis minuit. Le calcul ne les quitte
    # que pour un gain net (``engine.KEEP_MARGIN``).
    announced_starts: Mapping[str, int] = field(default_factory=dict)
    cycle_profiles: Mapping[str, CycleProfile] = field(default_factory=dict)
    daily_profiles: Mapping[str, DailyProfile | None] = field(default_factory=dict)
    profile_status: Mapping[str, str] = field(default_factory=dict)  # pour les avertissements
    frozen: tuple[FrozenCycle, ...] = ()
    # Rang de chaque tâche (uid) dans le plan précédent de la journée : elle le garde.
    ranks: Mapping[str, int] = field(default_factory=dict)
    # Raisons du placement de chaque appareil dans le plan précédent de la journée (sans
    # « lancé ») : un cycle lancé les garde, au lieu du seul « Lancé à 9h59 ».
    planned_reasons: Mapping[str, tuple[Reason, ...]] = field(default_factory=dict)
    real_segments: Mapping[str, tuple[Segment, ...]] = field(default_factory=dict)
    # Tâches dont l'appareil a un capteur de puissance : son cycle réel se voit dans les
    # relevés. Pour elles seules, un départ annoncé resté sans activité n'est pas un
    # lancement (``problem._unfollowed``).
    measured: frozenset[str] = frozenset()
    real_updated_at: datetime | None = None
    # Durées de fonctionnement à placer (lot 3.4) ; la filtration de la v1 par défaut.
    runtimes: tuple[Runtime, ...] = field(default_factory=lambda: (V1_POOL,))
    southern: bool = False  # hémisphère sud : saisons décalées de six mois
    needs: tuple[Need, ...] = ()  # besoins d'énergie du jour (lot 3.4)
    # Contraintes horaires (lot 3.5), par nom d'élément du plan (tâche, besoin, durée).
    constraints: Mapping[str, tuple[TimeConstraint, ...]] = field(default_factory=dict)
    # Tolérance de report (jours) des tâches en attente, par nom (lot 3.5) ; sinon 2 jours.
    max_delay_days: Mapping[str, int] = field(default_factory=dict)
    # Tâche qui en suit une autre (``depends_on``) : départ au plus tard ce nombre de minutes
    # après la fin de l'autre cycle, par nom ; absente : pas de limite.
    after_max_min: Mapping[str, int] = field(default_factory=dict)
    # Tarif de la maison (lot 3.2) ; celui de la v1 par défaut (entrée au format de la v1).
    tariff: Tariff = field(default_factory=lambda: V1_TARIFF)
    tariff_context: TariffContext = field(default_factory=TariffContext)  # lu dans HA
    # Chauffe-eau thermodynamique (issue 455, lot 3) : facteur d'énergie de chaque heure (0 à
    # 47 : le jour puis le lendemain), par jour et par nom de tâche (``heater_scale``) ; absent :
    # énergie fixe.
    heater_scales: Mapping[date, Mapping[str, tuple[float, ...]]] = field(default_factory=dict)
    # De même pour la durée de chauffe (issue 464) : facteur de durée de chaque heure.
    heater_duration_scales: Mapping[date, Mapping[str, tuple[float, ...]]] = field(
        default_factory=dict
    )
    co2: Co2Context = field(default_factory=Co2Context)  # intensité du réseau (lot 3.6)
    history: RecentHistory | None = None
    grid_slips: GridSlips | None = None  # ``None`` : pas assez d'heures de charge mesurées
    measured_production_kwh: float | None = None  # production mesurée au relevé
    measured_at_hour: float | None = None  # heure du relevé (fractionnaire)
    forecast_warnings: tuple[dict[str, Any], ...] = ()
    # Données derrière la consommation habituelle (qualité des prévisions) ; ``None`` : inconnues.
    baseline_quality: BaselineQuality | None = None
    # Débordement après minuit : lendemain pour prolonger le calcul, et fins de cycles
    # commencés la veille, reprises comme consommation déjà décidée.
    next_day: NextDay | None = None
    carried: tuple[CarriedCycle, ...] = ()
    # Écart minimal entre deux chauffes d'un chauffe-eau (``WaterHeaterSettings``), en minutes,
    # par clé d'équipement (``task_key``) ; et fin du dernier cycle de la veille de chacun, en
    # minutes depuis minuit du jour (négative : finie avant minuit ; positive : débordement).
    min_gaps: Mapping[str, int] = field(default_factory=dict)
    previous_ends: Mapping[str, int] = field(default_factory=dict)
    # Maison en triphasé (limite de puissance par phase) : phase de chaque élément du plan, par
    # nom (tâche, besoin, durée) ; part de la production branchée sur chaque phase.
    three_phase: bool = False
    # Le compteur additionne les trois phases ; sinon chaque phase est comptée à part.
    meter_sums_phases: bool = True
    phases: Mapping[str, Phase] = field(default_factory=dict)
    production_shares: Mapping[Phase, float] = field(default_factory=dict)
    # Consommation de base de chaque phase, par heure (kWh) ; vide : pas mesurée.
    base_by_phase: Mapping[Phase, Mapping[int, float]] = field(default_factory=dict)
    # Batteries qui ne compensent que leur phase, regroupées par phase (triphasé, consommation
    # de base par phase mesurée) ; ``shared_battery`` : celles qui compensent le total, de
    # capacité nulle s'il n'y en a pas. Vide : toutes les batteries compensent le total, comme
    # ``battery``, qui reste dans tous les cas l'ensemble des batteries de la maison.
    line_batteries: Mapping[Phase, Battery] = field(default_factory=dict)
    shared_battery: Battery | None = None


def _date(value: Any) -> date | None:
    if value is None or isinstance(value, date):
        return value
    return date.fromisoformat(str(value))


def _strict_day(value: Any) -> date | None:
    """Échéance d'une tâche : date ISO exacte, sinon None (tâche non datée)."""
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(value) if isinstance(value, str) and value else None
    except ValueError:
        return None


def _day_prefix(value: Any) -> date | None:
    try:
        return date.fromisoformat(str(value)[:10]) if value else None
    except ValueError:
        return None


def _task(raw: Mapping[str, Any]) -> TaskRequest:
    description = raw.get("description") or {}
    return TaskRequest(
        name=raw["summary"],
        uid=raw.get("uid"),
        due=_strict_day(raw.get("due")),
        on_demand=description.get("type") == "a_la_demande",
        depends_on=description.get("depend_de"),
        needed_since=_day_prefix(description.get("besoin_detecte")),
        rule=description.get("regle") if description.get("type") == "recurrent" else None,
        rank=raw.get("rang"),
        asked_at=_moment(raw.get("demandee_iso")),
    )


def _moment(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) and value else None
    except ValueError:
        return None


def from_v1(state: Mapping[str, Any]) -> PlanningInput:
    """Entrée typée à partir de l'entrée de ``calculer_planning`` (v1)."""
    cycle_profiles: dict[str, CycleProfile] = {}
    for name, profile in (state.get("profils_cycles") or {}).items():
        if (profile or {}).get("status") == "ok":
            cycle_profiles[name] = CycleProfile(
                profile["energie_kwh"], profile["duree_min"], profile.get("forme_quart_heure")
            )
    daily_profiles: dict[str, DailyProfile | None] = {}
    status: dict[str, str] = {}
    for name, profile in (state.get("profils_equipements") or {}).items():
        status[name] = (profile or {}).get("status") or "absent"
        if status[name] != "ok":
            daily_profiles[name] = None
            continue
        consumption = profile.get("daily_consumption_kwh") or {}
        daily_profiles[name] = DailyProfile(
            daily_kwh=tuple(
                d["kwh"] for d in consumption.get("details") or [] if d.get("kwh") is not None
            ),
            max_kwh=consumption.get("max"),
            avg_kwh=consumption.get("avg"),
            total_kwh=consumption.get("total_over_period"),
        )
    real = state.get("cycles_reels") or {}
    try:
        updated_at: datetime | None = datetime.fromisoformat(real["heure_maj_iso"])
    except (KeyError, TypeError, ValueError):
        updated_at = None
    segments = {
        name: tuple(
            Segment(
                datetime.fromisoformat(s["debut_iso"]),
                datetime.fromisoformat(s["fin_iso"]),
                s.get("energie_kwh", 0.0),
                bool(s.get("en_cours")),
            )
            for s in segs or []
        )
        for name, segs in (real.get("segments") or {}).items()
    }
    measured = state.get("rendements_batterie") or {}
    history = state.get("historique_recent")
    return PlanningInput(
        day=_date(state["date_cible"]) or date.min,
        first_hour=state.get("heure_execution", 0),
        net_kwh={h: (state.get("net_horaire_signe") or {}).get(h, 0.0) for h in range(24)},
        production_kwh={
            h: (state.get("production_solaire_horaire") or {}).get(h, 0.0) for h in range(24)
        },
        battery=Battery(
            capacity_kwh=state["capacite_batterie_kwh"],
            stored_kwh=state["stored_energy_kwh"],
            soc_percent=state["soc_percent"],
            charge_max_w=state["puissance_charge_max_w"],
            discharge_max_w=state["puissance_decharge_max_w"],
            round_trip_percent=state.get("rendement_round_trip_percent"),
            charge_efficiency_percent=measured.get("rendement_charge_percent")
            if measured.get("status") == "ok"
            else None,
            discharge_efficiency_percent=measured.get("rendement_decharge_percent")
            if measured.get("status") == "ok"
            else None,
            efficiency_days=measured.get("nb_jours"),
            schedules=tuple(
                (
                    s.get("mode", 0),
                    s["start"]["heure"],
                    s["end"]["heure"],
                    s["end"]["minute"],
                )
                for s in state.get("schedules_batterie_actifs") or []
                if s.get("start") and s.get("end")
            ),
        ),
        due_tasks=tuple(_task(t) for t in state.get("taches_placees") or []),
        waiting_tasks=tuple(_task(t) for t in state.get("taches_en_attente") or []),
        assignments=(
            {
                uid: day
                for uid, a in state["affectations"].items()
                if (day := _date((a or {}).get("jour"))) is not None
            }
            if state.get("affectations")
            else None
        ),
        cycle_profiles=cycle_profiles,
        daily_profiles=daily_profiles,
        profile_status=status,
        frozen=tuple(
            FrozenCycle(
                name=item["equipement"],
                start_hour=item["heure_debut"],
                end_hour=item["heure_fin"],
                energy_kwh=item.get("energie_kwh", 0.0),
                start_min=item.get("debut_min"),
                end_min=item.get("fin_min"),
                cycle_min=item.get("duree_cycle_min"),
                shape=item.get("forme_quart_heure"),
                priority=item.get("priorite", 3),
                rank=item.get("rang") or 1,
                uid=item.get("demande"),
            )
            for item in state.get("equipements_geles") or []
        ),
        real_segments=segments,
        real_updated_at=updated_at,
        runtimes=(
            replace(
                V1_POOL,
                past={int(h): mode for h, mode in (state.get("piscine_passee") or {}).items()},
            ),
        ),
        history=RecentHistory(
            last_full_charge=_date(history.get("derniere_charge_complete")),
            days=history.get("nb_jours"),
            days_without_filtration=history.get("jours_sans_filtration", 0),
        )
        if history
        else None,
        measured_production_kwh=state.get("production_reelle_cumul_kwh"),
        measured_at_hour=state.get("heure_releve"),
        forecast_warnings=tuple(state.get("avertissements_prevision") or []),
    )


def with_battery(data: PlanningInput, battery: Battery, spread: bool = False) -> PlanningInput:
    """Entrée dont l'ensemble des batteries est ``battery`` ; ses groupes par phase suivent,
    chacun selon sa part de la capacité : l'heure en cours (part écoulée, variation mesurée),
    et, avec ``spread``, le contenu stocké (jour suivant : on ne connaît que le total)."""

    def follow(group: Battery) -> Battery:
        share = group.capacity_kwh / battery.capacity_kwh if battery.capacity_kwh > 0 else 0.0
        stored = battery.stored_kwh * share if spread else group.stored_kwh
        return replace(
            group,
            stored_kwh=stored,
            soc_percent=stored / group.capacity_kwh * 100 if group.capacity_kwh > 0 else 0.0,
            hour_elapsed=battery.hour_elapsed,
            hour_change_kwh=battery.hour_change_kwh * share,
        )

    return replace(
        data,
        battery=battery,
        line_batteries={line: follow(group) for line, group in data.line_batteries.items()},
        shared_battery=follow(data.shared_battery) if data.shared_battery is not None else None,
    )
