"""« En ce moment » et prochaine action de la vue Aujourd'hui (lot 6b.3).

Les flux du moment viennent du dernier quart d'heure clos des agrégats (lot 1.3) : production,
achat, surplus, charge et décharge de la batterie, en puissance moyenne ; la consommation de la
maison en est le bilan. Le niveau de la batterie est la dernière valeur relevée ; avec plusieurs
batteries, celui de chacune, et pour la maison leur moyenne pondérée par la capacité (comme
l'état de charge d'où part le calcul). Une phrase résume le moment, dans la langue demandée ;
sans quart d'heure récent, ni flux ni phrase.

La prochaine action est le prochain appareil à cycle encore à venir dans le plan du jour, avec
son explication (« Pourquoi ce plan »).
"""

from collections.abc import Mapping, Sequence, Set
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from wattslot import configuration, home_model
from wattslot.aggregation import PERIODS, QUARTER
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import Phase
from wattslot.languages import Language
from wattslot.planning.declared import Launch
from wattslot.planning.live import heard_until
from wattslot.planning.plan import Explanation
from wattslot.views.display import Context
from wattslot.views.timeline import DeviceStatus, Timeline

QUARTER_LENGTH = PERIODS[QUARTER]
# Au-delà, le dernier quart d'heure clos ne dit plus le moment (agrégation arrêtée, HA coupé).
STALE_AFTER = timedelta(minutes=30)
STILL_W = 30.0  # mouvement en dessous : l'écran dit « au repos »
NIGHT_W = 50.0  # production en dessous : la nuit, ou presque

FLOWS = {
    Role.ENERGY_PRODUCED: "production_w",
    Role.ENERGY_IMPORTED: "import_w",
    Role.ENERGY_EXPORTED: "export_w",
    Role.ENERGY_CHARGED: "charge_w",
    Role.ENERGY_DISCHARGED: "discharge_w",
}


class BatteryNow(BaseModel):
    """Une batterie de la maison : son dernier relevé, et sa puissance moyenne du dernier quart
    d'heure clos."""

    key: str
    name: str
    capacity_kwh: float | None = None
    phase: Phase | None = None  # maison en triphasé : la phase où elle est branchée
    soc_percent: float | None = None
    stored_kwh: float | None = None  # contenu, si la capacité est connue
    power_w: float | None = None  # positive en charge, négative en décharge


class PhaseGap(BaseModel):
    """Maison en triphasé qui demande un plan phase par phase, alors que le plan du jour est
    calculé sur le total : ce qui manque. ``meters`` : un capteur de soutirage par phase
    (``phases`` : celles qui n'en ont pas) ; ``devices`` : la phase d'une installation solaire
    ou d'une batterie (``devices`` : leurs noms) ; ``history`` : la consommation habituelle de
    chaque phase, pas encore connue à toute heure."""

    code: Literal["meters", "devices", "history"]
    params: dict[str, str] = {}


def phase_gap(
    home: home_model.HomeModel, saved: configuration.Configuration | None, by_phase: bool
) -> PhaseGap | None:
    """Ce qui empêche le plan d'être calculé phase par phase ; ``None`` s'il l'est
    (``by_phase``), ou si la maison ne le demande pas."""
    if by_phase or not configuration.by_phase_expected(home, saved):
        return None
    lines, unknown = home_model.phase_gaps(home)
    if lines:
        return PhaseGap(code="meters", params={"phases": home_model.line_numbers(lines)})
    if unknown:
        return PhaseGap(code="devices", params={"devices": ", ".join(d.name for d in unknown)})
    return PhaseGap(code="history")


class Now(BaseModel):
    """Le moment : puissances moyennes du dernier quart d'heure clos, en watts."""

    since: datetime | None = None  # début du quart d'heure
    until: datetime | None = None  # fin du quart d'heure
    # Puissances absentes parce que trop anciennes : dernier relevé reçu. Une puissance absente
    # n'est jamais zéro ; une puissance mesurée à zéro vaut 0.
    last_at: datetime | None = None
    production_w: float | None = None
    consumption_w: float | None = None  # bilan de la maison
    battery_w: float | None = None  # positive en charge, négative en décharge
    grid_w: float | None = None  # positive à l'achat, négative au surplus
    soc_percent: float | None = None  # dernier relevé ; plusieurs batteries : leur moyenne
    batteries: list[BatteryNow] = []  # chaque batterie de la maison
    # Plan demandé phase par phase mais calculé sur le total : ce qui manque.
    phase_gap: PhaseGap | None = None
    off_peak: bool = False
    sentence: str | None = None


class OtherStart(BaseModel):
    """Autre départ permis du prochain appareil, à choisir (écarts par rapport au plan)."""

    start_min: int
    end_min: int
    cost_eur_delta: float
    import_kwh_delta: float


class NextAction(BaseModel):
    device: str
    # Uid de sa demande : « C'est lancé » la renvoie, et ne vaut que pour elle.
    request: str | None = None
    start_min: int  # minutes depuis minuit, heure locale
    end_min: int
    explanation: str | None = None
    # Heure de départ prévue dépassée alors que le cycle n'a pas été vu : à lancer dès que
    # possible, l'heure de fin prévue ne vaut plus.
    late: bool = False
    # Autres départs proposés par le plan, les meilleurs d'abord, et départ choisi par
    # l'utilisateur (« Revenir au choix du calcul »).
    alternatives: list[OtherStart] = []
    chosen: bool = False
    # Fin prévue du cycle qu'il doit suivre : aucune heure de départ proposée avant.
    after_min: int | None = None
    # « Me le rappeler » (lot 6b.3) : rappel posé, et service de notification réglé.
    reminder: bool = False
    can_remind: bool = False
    # Équipement dont ce cycle attend la fin (« démarre après ») quand elle n'est pas encore
    # arrivée : le cycle ne peut pas avoir été lancé, « C'est lancé » n'est pas proposé.
    waits_for: str | None = None


TEXTS: dict[str, dict[str, str]] = {
    "fr": {
        "sun_share": "Le soleil couvre {share} % de la maison",
        "sun_all_battery": "Le soleil couvre toute la maison, le surplus charge la batterie",
        "sun_all_grid": "Le soleil couvre toute la maison, le surplus part sur le réseau",
        "battery": "La batterie alimente la maison",
        "grid_off_peak": "La maison tire sur le réseau, en heures creuses",
        "grid_peak": "La maison tire sur le réseau, en heures pleines",
    },
    "en": {
        "sun_share": "The sun covers {share}% of the home",
        "sun_all_battery": "The sun covers the whole home, the surplus charges the battery",
        "sun_all_grid": "The sun covers the whole home, the surplus goes to the grid",
        "battery": "The battery is powering the home",
        "grid_off_peak": "The home is drawing from the grid, at off-peak rate",
        "grid_peak": "The home is drawing from the grid, at peak rate",
    },
    "de": {
        "sun_share": "Die Sonne deckt {share} % des Hauses",
        "sun_all_battery": "Die Sonne deckt das ganze Haus, der Überschuss lädt die Batterie",
        "sun_all_grid": "Die Sonne deckt das ganze Haus, der Überschuss geht ins Netz",
        "battery": "Die Batterie versorgt das Haus",
        "grid_off_peak": "Das Haus bezieht Strom aus dem Netz, im Niedertarif",
        "grid_peak": "Das Haus bezieht Strom aus dem Netz, im Hochtarif",
    },
    "nl": {
        "sun_share": "De zon dekt {share}% van het huis",
        "sun_all_battery": "De zon dekt het hele huis, het overschot laadt de batterij",
        "sun_all_grid": "De zon dekt het hele huis, het overschot gaat naar het net",
        "battery": "De batterij voedt het huis",
        "grid_off_peak": "Het huis neemt stroom van het net, in het daltarief",
        "grid_peak": "Het huis neemt stroom van het net, in het piektarief",
    },
    "es": {
        "sun_share": "El sol cubre el {share} % de la casa",
        "sun_all_battery": "El sol cubre toda la casa, el excedente carga la batería",
        "sun_all_grid": "El sol cubre toda la casa, el excedente va a la red",
        "battery": "La batería alimenta la casa",
        "grid_off_peak": "La casa toma energía de la red, en horas valle",
        "grid_peak": "La casa toma energía de la red, en horas punta",
    },
    "it": {
        "sun_share": "Il sole copre il {share}% della casa",
        "sun_all_battery": "Il sole copre tutta la casa, il surplus carica la batteria",
        "sun_all_grid": "Il sole copre tutta la casa, il surplus va in rete",
        "battery": "La batteria alimenta la casa",
        "grid_off_peak": "La casa preleva dalla rete, in fascia economica",
        "grid_peak": "La casa preleva dalla rete, in fascia di punta",
    },
}


def sentence(
    flows: Mapping[str, float], off_peak: bool, lang: Language, solar: bool = True
) -> str | None:
    """Phrase du moment d'après les puissances moyennes du quart d'heure ; ``None`` sans
    production ni achat mesurés. Sans panneaux (``solar`` faux), la production est nulle : la
    maison est sur le réseau ou sur la batterie."""
    texts = TEXTS[lang]
    production = flows.get("production_w", None if solar else 0.0)
    consumption = flows.get("consumption_w")
    if production is None or consumption is None or consumption <= 0:
        return None
    if production < NIGHT_W:
        if flows.get("discharge_w", 0.0) > flows.get("import_w", 0.0):
            return texts["battery"]
        return texts["grid_off_peak" if off_peak else "grid_peak"]
    if production >= consumption:
        surplus_to_battery = flows.get("charge_w", 0.0) >= flows.get("export_w", 0.0)
        return texts["sun_all_battery" if surplus_to_battery else "sun_all_grid"]
    return texts["sun_share"].format(share=round(100 * production / consumption))


def measure_now(
    state: Any, moment: datetime, context: Context, lang: Language, by_phase: bool = True
) -> Now:
    """Le moment d'après le dernier quart d'heure clos ; ``state`` : l'état de l'application ;
    ``by_phase`` : le plan du jour est calculé phase par phase."""
    local = moment.astimezone(context.zone)
    graph = getattr(state, "graph", None)
    home = home_model.load(graph) if graph is not None else None
    devices = home.devices if home is not None else []
    levels = _levels(state)
    three_phase = home is not None and home.supply is home_model.Supply.THREE
    batteries = _batteries(levels, devices, three_phase)
    found = Now(
        off_peak=context.off_peak_hours()[local.hour],
        soc_percent=_soc(batteries, levels),
        batteries=batteries,
        phase_gap=phase_gap(home, configuration.load(graph), by_phase)
        if home is not None and graph is not None
        else None,
    )
    aggregator = getattr(state, "aggregator", None)
    if aggregator is None:
        return found
    until = aggregator.status().complete_until.get(QUARTER)
    if until is None:
        return found
    since = until - QUARTER_LENGTH
    # Un compteur qui ne bouge pas vaut 0 ; toute la maison muette pendant le quart d'heure, c'est
    # une coupure : ses zéros n'ont pas été mesurés.
    heard = heard_until(state, moment)
    if moment - until > STALE_AFTER or (heard is not None and heard < since):
        return found.model_copy(update={"last_at": min(until, heard) if heard else until})
    flows: dict[str, float] = {}
    exchanged: dict[str, float] = {}  # batterie (clé) → puissance, positive en charge
    # Compteurs sans valeur pour ce quart d'heure, de la maison et de chaque batterie.
    missing: set[str] = set()
    unread: dict[str, bool] = {}
    solar = not devices or any(device.kind is DeviceKind.SOLAR for device in devices)
    for device in devices:
        for sensor in home_model.counted_sensors(device):
            key = FLOWS.get(sensor.role)
            if key is None:
                continue
            read = [
                aggregate
                for aggregate in aggregator.read(sensor.entity_id, QUARTER, since, until)
                if aggregate.energy_kwh is not None
            ]
            if not read:
                missing.add(key)
                unread[device.key] = True
            for aggregate in read:
                if aggregate.energy_kwh is not None:
                    # kWh sur 15 minutes → puissance moyenne en watts.
                    watts = aggregate.energy_kwh * 1000 * (timedelta(hours=1) / QUARTER_LENGTH)
                    flows[key] = flows.get(key, 0.0) + watts
                    if key in ("charge_w", "discharge_w"):
                        signed = watts if key == "charge_w" else -watts
                        exchanged[device.key] = exchanged.get(device.key, 0.0) + signed
    if not flows:
        return found
    battery = _net(flows, "charge_w", "discharge_w", missing, STILL_W)
    grid = _net(flows, "import_w", "export_w", missing, STILL_W)
    # Le bilan de la maison demande chacune de ses mesures : une absente, comptée pour zéro,
    # donnerait une consommation fausse.
    flows["consumption_w"] = max(
        0.0,
        flows.get("production_w", 0.0)
        + flows.get("import_w", 0.0)
        - flows.get("export_w", 0.0)
        + flows.get("discharge_w", 0.0)
        - flows.get("charge_w", 0.0),
    )
    has_battery = any(device.kind is DeviceKind.BATTERY for device in devices)
    complete = (
        "import_w" in flows
        and grid is not None
        and "production_w" not in missing
        and (battery is not None or not has_battery)
    )
    if not complete:
        del flows["consumption_w"]
    return found.model_copy(
        update={
            "since": since,
            "until": until,
            "production_w": round(flows["production_w"]) if "production_w" in flows else None,
            "consumption_w": round(flows["consumption_w"]) if complete else None,
            "battery_w": battery,
            "grid_w": grid,
            "sentence": sentence(flows, found.off_peak, lang, solar),
            "batteries": [
                battery.model_copy(update={"power_w": round(exchanged[battery.key])})
                if battery.key in exchanged
                and (battery.key not in unread or abs(exchanged[battery.key]) > STILL_W)
                else battery
                for battery in batteries
            ],
        }
    )


def _net(
    flows: Mapping[str, float], plus: str, minus: str, missing: Set[str], still_w: float
) -> int | None:
    """Puissance d'une mesure à deux sens. L'un des deux non lu, elle n'est dite que si l'autre
    montre un mouvement : « rien d'un côté » ne prouve pas l'arrêt."""
    if plus not in flows and minus not in flows:
        return None
    value = round(flows.get(plus, 0.0) - flows.get(minus, 0.0))
    return None if {plus, minus} & missing and abs(value) <= still_w else value


def _levels(state: Any) -> list[tuple[str | None, float]]:
    """(entité, dernier relevé) de chaque capteur d'état de charge suivi."""
    ingestor = getattr(state, "ingestor", None)
    return [
        (getattr(entity, "entity_id", None), entity.last_value)
        for entity in (ingestor.status().entities if ingestor is not None else [])
        if entity.role is Role.STATE_OF_CHARGE and entity.last_value is not None
    ]


def _batteries(
    levels: list[tuple[str | None, float]],
    devices: list[home_model.HomeDevice],
    three_phase: bool = False,
) -> list[BatteryNow]:
    """Chaque batterie de la maison à son dernier relevé d'état de charge. Sa phase n'est dite
    que pour une maison en triphasé : une maison repassée en monophasé garde les phases
    saisies, sans les afficher."""
    by_entity = dict(levels)
    found = []
    for device in devices:
        if device.kind is not DeviceKind.BATTERY:
            continue
        entity_id = next(
            (s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None
        )
        soc = by_entity.get(entity_id) if entity_id is not None else None
        capacity = device.capacity_kwh
        found.append(
            BatteryNow(
                key=device.key,
                name=device.name,
                capacity_kwh=capacity,
                phase=device.phase if three_phase else None,
                soc_percent=round(soc, 1) if soc is not None else None,
                stored_kwh=round(soc * capacity / 100, 2) if soc is not None and capacity else None,
            )
        )
    return found


def _soc(batteries: list[BatteryNow], levels: list[tuple[str | None, float]]) -> float | None:
    """État de charge de la maison : celui de ses batteries, pondéré par leur capacité (sans
    capacité connue, leur moyenne simple) ; sans batterie reliée à un capteur suivi, le premier
    état de charge relevé."""
    measured = [battery for battery in batteries if battery.soc_percent is not None]
    if not measured:
        return round(levels[0][1]) if levels else None
    weights = [battery.capacity_kwh or 0.0 for battery in measured]
    if any(weight <= 0 for weight in weights):
        weights = [1.0] * len(measured)
    total = sum(w * (b.soc_percent or 0.0) for w, b in zip(weights, measured, strict=True))
    return round(total / sum(weights))


# Âge au plus du dernier relevé d'un cycle en cours (le mesuré est relu tous les quarts d'heure).
RUNNING_READING_MIN = 20


def _to_start(timeline: Timeline, now_min: int) -> list[DeviceStatus]:
    """Appareils à cycle pas encore lancés d'après les mesures, dont la plage n'est pas finie."""
    cycles = {row.device for row in timeline.rows if row.kind == "cycle"}
    return [
        status
        for status in timeline.statuses
        if (status.appliance or status.device) in cycles
        and status.status == "planned"
        and status.planned_end_min > now_min
        and status.ended_min is None  # « Fait » : plus rien à lancer
    ]


class ConfirmedStart(BaseModel):
    """Départ confirmé par l'utilisateur, pas encore détecté par les mesures."""

    device: str  # identité du cycle
    request: str | None = None  # uid de sa demande
    at_min: int  # heure de la confirmation, minutes depuis minuit


def confirmed_starts(
    timeline: Timeline, launches: Sequence[Launch], context: Context
) -> list[ConfirmedStart]:
    """Départs confirmés (« C'est lancé ») dont le cycle n'est pas reconnu dans les mesures : on
    peut encore revenir dessus, même leur plage finie (elle passée, un départ confirmé par
    erreur ne se reprenait plus, 28/12/2026)."""
    cycles = {row.device for row in timeline.rows if row.kind == "cycle"}
    unseen = {
        status.device
        for status in timeline.statuses
        if (status.appliance or status.device) in cycles
        and status.status in ("planned", "no_cycle")
        and not status.running
    }
    found = []
    for launch in launches:
        if launch.device in unseen:
            local = launch.at.astimezone(context.zone)
            found.append(
                ConfirmedStart(
                    device=launch.device,
                    request=launch.request,
                    at_min=local.hour * 60 + local.minute,
                )
            )
    return found


IdleReason = Literal["all_started", "cancelled", "nothing_planned"]


def _over(timeline: Timeline, appliance: str) -> bool:
    """Tous les cycles prévus de ``appliance`` sont finis, dont un au moins confirmé par
    l'utilisateur sans mesure contraire : rien à attendre de lui."""
    own = [s for s in timeline.statuses if (s.appliance or s.device) == appliance]
    return any(s.ended_min is not None for s in own) and all(
        not s.running and (s.ended_min is not None or s.status in ("on_time", "shifted"))
        for s in own
    )


def idle_reason(timeline: Timeline, declared: Set[str], cancelled: Set[str]) -> IdleReason | None:
    """Pourquoi aucun appareil n'est à lancer (``next_action`` vide) : tout ce qui était
    prévu est lancé, vu dans les mesures ou déclaré ; la planification du jour est annulée ;
    aucun appareil à cycle n'est prévu aujourd'hui. None : l'heure prévue est passée sans
    que le cycle ait été vu."""
    cycles = {row.device for row in timeline.rows if row.kind == "cycle"}
    planned = [s for s in timeline.statuses if (s.appliance or s.device) in cycles]
    started = [
        s
        for s in planned
        if s.status in ("on_time", "shifted")
        or s.ended_min is not None
        or (s.status == "planned" and s.device in declared)
    ]
    if started:
        return "all_started"
    if cancelled:
        return "cancelled"
    return None if planned else "nothing_planned"


def waits_for(timeline: Timeline, status: DeviceStatus, now_min: int) -> str | None:
    """L'équipement dont ce cycle attend la fin (liaison de la frise), tant qu'elle n'est pas
    arrivée. Lave-linge déclaré lancé, la carte passait au sèche-linge prévu deux heures plus tard
    avec le même bouton « C'est lancé » au même endroit : un second appui le déclarait lancé lui
    aussi, et la carte disait « Tout est lancé » (constaté le 21/11/2026)."""
    appliance = status.appliance or status.device
    running = {s.appliance or s.device for s in timeline.statuses if s.running}
    running |= {row.device for row in timeline.rows if any(bar.running for bar in row.actual)}
    # Arrêté, fin à confirmer : l'attente dure jusqu'à ce qu'elle le soit, comme à l'écran.
    unsure = {row.device for row in timeline.rows if any(bar.waiting for bar in row.actual)}
    for link in timeline.links:
        if (
            link.target == appliance
            and abs(link.to_hour * 60 - status.planned_start_min) < 1
            and not _over(timeline, link.source)
            # Fin du cycle suivi : prévue et à venir s'il n'est pas lancé ; s'il tourne, c'est
            # son dernier relevé, au plus ``RUNNING_READING_MIN`` avant maintenant.
            and (
                link.from_hour * 60 > now_min
                or link.source in unsure
                or (link.source in running and link.from_hour * 60 >= now_min - RUNNING_READING_MIN)
            )
        ):
            return link.source
    return None


def with_waits(timeline: Timeline, moment: datetime, context: Context) -> Timeline:
    """Frise du jour, chaque cycle à lancer complété de l'équipement qu'il attend."""
    local = moment.astimezone(context.zone)
    now_min = local.hour * 60 + local.minute
    waits = {s.device: waits_for(timeline, s, now_min) for s in _to_start(timeline, now_min)}
    statuses = [
        s.model_copy(update={"waits_for": waits[s.device]}) if waits.get(s.device) else s
        for s in timeline.statuses
    ]
    return timeline.model_copy(update={"statuses": statuses})


def upcoming_actions(
    timeline: Timeline,
    explanations: Mapping[str, str],
    moment: datetime,
    context: Context,
    details: Mapping[str, Explanation] | None = None,
    declared: Set[str] = frozenset(),
) -> list[NextAction]:
    """Appareils à cycle encore à lancer d'après le plan du jour, dans l'ordre de leurs départs :
    pas encore lancés, et dont la plage n'est pas finie. ``declared`` : appareils que
    l'utilisateur a déclarés lancés (« C'est lancé »), avant que les mesures ne le montrent."""
    local = moment.astimezone(context.zone)
    now_min = local.hour * 60 + local.minute
    upcoming = [s for s in _to_start(timeline, now_min) if s.device not in declared]
    return [
        _action(timeline, status, now_min, explanations, details or {})
        for status in sorted(upcoming, key=lambda status: status.planned_start_min)
    ]


def next_action(
    timeline: Timeline,
    explanations: Mapping[str, str],
    moment: datetime,
    context: Context,
    details: Mapping[str, Explanation] | None = None,
    declared: Set[str] = frozenset(),
) -> NextAction | None:
    """Prochain appareil à lancer : le premier de ``upcoming_actions``."""
    found = upcoming_actions(timeline, explanations, moment, context, details, declared)
    return found[0] if found else None


def _action(
    timeline: Timeline,
    first: DeviceStatus,
    now_min: int,
    explanations: Mapping[str, str],
    details: Mapping[str, Explanation],
) -> NextAction:
    detail = details.get(first.device)
    length = first.planned_end_min - first.planned_start_min
    return NextAction(
        device=first.device,
        start_min=first.planned_start_min,
        end_min=first.planned_end_min,
        explanation=explanations.get(first.device),
        late=first.planned_start_min < now_min,
        # Départs à venir seulement : un départ déjà passé ne se choisit plus.
        alternatives=[
            OtherStart(
                start_min=a.start_min,
                end_min=a.start_min + length,
                cost_eur_delta=a.cost_eur_delta,
                import_kwh_delta=a.import_kwh_delta,
            )
            for a in (detail.alternatives if detail else [])
            if a.start_min > now_min
        ],
        chosen=bool(detail and detail.chosen),
        after_min=detail.after_min if detail else None,
        waits_for=waits_for(timeline, first, now_min),
    )
