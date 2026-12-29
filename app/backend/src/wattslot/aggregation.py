"""Agrégats au quart d'heure et à l'heure (lot 1.3).

Pour chaque entité suivie et chaque période close :

- compteur d'énergie : énergie de la période (kWh), par différence des relevés ; une baisse de
  plus de 10 % est une remise à zéro (compteur quotidien, compteur remplacé), une baisse plus
  faible est ignorée ; un retour d'un coup à l'index d'avant la baisse dans les ``GLITCH_MAX`` qui
  suivent est une coupure du capteur (0 envoyé un instant), pas une remise à zéro : seule
  l'énergie au-delà de l'index d'avant est comptée ;
- autres mesures (puissance, état de charge) : moyenne pondérée par la durée et maximum.

Les agrégats sont calculés à partir des relevés bruts déjà écrits, pas du flux en mémoire : un
redémarrage ou une reprise après coupure (lot 1.2) ne laisse pas de période fausse. Le dernier
relevé connu avant une période y est reporté (une puissance constante n'envoie aucun changement).
L'état de l'agrégation (prochaine période, valeur reportée) est gardé en base.

Statistiques externes du tableau Énergie (« linky:… », issue #224) : pas d'entité, donc pas de
relevé brut. Leurs agrégats viennent des statistiques de HA, relues régulièrement depuis la
dernière période reçue (``follow_statistics``) ; une intégration qui publie la veille (Linky)
remplit ses heures en retard. Une heure pas encore reçue n'a pas d'agrégat : elle n'est pas
comptée nulle.

Périodes alignées sur l'heure locale de la maison. Stockage dans le magasin principal, un graphe
nommé par période et par mois (organisation retenue par le banc du lot 0.5) ::

    <agg> a wattslot:Aggregate ;
        sosa:madeBySensor <capteur du modèle de la maison> ;
        wattslot:period "PT15M" ;  # ou "PT1H"
        wattslot:start "…Z"^^xsd:dateTime ;
        wattslot:energyKwh "…"^^xsd:double .  # compteurs ; wattslot:mean, wattslot:max et
                                                # wattslot:last pour les autres mesures
                                                # (wattslot:last : valeur en fin de période)
"""

import asyncio
import json
import logging
import sqlite3
import time as time_module
from bisect import bisect_left
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from pydantic import BaseModel

from wattslot import history
from wattslot.corrections import CorrectionStore, apply
from wattslot.detection import ENERGY_ROLES, Role, slug
from wattslot.energy_hours import EnergyHours, Saved
from wattslot.home_assistant import ConnectionState, HomeAssistantClient, is_entity_id
from wattslot.ingestion import Ingestor, Target
from wattslot.ontology import BASE, HOME, VOCAB
from wattslot.retention import cutoff, load_retention
from wattslot.storage.graph import GraphStore
from wattslot.storage.raw import SOSA, XSD, RawStores

logger = logging.getLogger(__name__)

QUARTER = "PT15M"
HOUR = "PT1H"
PERIODS = {QUARTER: timedelta(minutes=15), HOUR: timedelta(hours=1)}
GRACE = timedelta(minutes=1)  # relevés encore en file (lots de 5 s), horodatages de HA en retard
INTERVAL_S = 60.0
CATCH_UP_MAX = timedelta(days=3)  # conservation du brut : rien à relire au-delà
RESET_RATIO = 0.9
# Coupure d'un compteur (un Linky qui envoie 0 un instant, puis son index) : retour à l'index
# d'avant la baisse dans ce délai. Au-delà, la baisse était une vraie remise à zéro. Symétriquement,
# un relevé fantôme haut (redémarrage de HA) suivi d'un retour à l'index d'avant la hausse dans ce
# délai est annulé.
GLITCH_MAX = timedelta(minutes=10)
# … et d'un seul relevé, d'au moins tant : en dix minutes, 30 kW, hors de portée d'une maison. Un
# petit compteur remis à zéro qui remonte vite reste une remise à zéro.
GLITCH_JUMP_KWH = 5.0
# Un relevé qui ajoute d'un coup plus que la limite physique d'une heure (36 kVA x marge, comme
# la limite de la qualité) à une puissance moyenne tout aussi impossible : c'est un saut d'index
# (redémarrage de HA : mauvais index un temps), pas de l'énergie. Le relevé est ignoré et la base
# ne bouge pas — le retour à l'index réel, plus tard, redevient alors un delta normal.
MAX_STEP_KWH = 36.0 * 1.2
RECOMPUTE_BEFORE = timedelta(hours=1)  # brut relu avant une période recalculée
DECIMALS = 6  # efface le bruit des calculs en virgule flottante (0.2900000000008731)
# Reprise de l'historique : agrégats par chargement en masse, plusieurs entités à la fois. Chaque
# écriture dans RocksDB est recompactée avec une part du magasin qui croît avec lui : par 5 000
# agrégats (une écriture par entité et par tranche), la reprise écrivait 23 fois le volume stocké
# (banc ``dev/tools/bench_import.py``, 1,27 million d'agrégats : 51 Go pour 2,2 Go). Par 100 000 :
# 8,9 Go. Le chargeur en masse prend environ 0,9 Mo de mémoire par millier de quadruplets (6 à 7
# par agrégat) : 360 Mo de plus au plus fort de la reprise.
IMPORT_BATCH = 100_000
# Statistiques externes : relues tous les quarts d'heure, sur les derniers jours (une heure
# complétée après coup par l'intégration est reprise) ; la première fois, tout l'historique.
FOLLOW_INTERVAL = timedelta(minutes=15)
FOLLOW_LOOKBACK = timedelta(days=3)
# Capteurs pour lesquels HA n'a renvoyé aucune statistique : reprise retentée au démarrage puis
# à cet intervalle (un ``state_class`` ajouté ensuite dans HA donne enfin leur historique).
RETRY_EMPTY_INTERVAL = timedelta(hours=24)
# Fin de la dernière période reçue, par statistique externe et par période (JSON dans
# ``app_settings``). À part de ``aggregation_state`` : le calcul sur le brut y faisait avancer
# le curseur de ces identifiants sans rien écrire, il aurait fait sauter des heures.
FOLLOW_KEY = "statistics_follow"
# Début des heures tenues pour reprises de HA (instant ISO dans ``app_settings``) : la
# conservation des heures au moment de la reprise, avancée quand elle raccourcit. Une
# conservation allongée le fait reculer : les heures entre les deux sont reprises de HA
# (``extend_history``). Absent : installation d'avant ce repère, tenue pour à jour.
HOURS_FROM_KEY = "history_hours_from"
FEW = 200  # périodes lues une à une plutôt que par une requête : deux jours de quarts d'heure
AGGREGATE_VALUES = {"energy_kwh": "energyKwh", "mean": "mean", "max": "max", "last": "last"}
RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"


@dataclass(frozen=True)
class Drop:
    """Baisse d'un compteur pas encore confirmée comme remise à zéro : index d'avant et heure."""

    time: datetime
    value: float


@dataclass(frozen=True)
class Rise:
    """Hausse d'un compteur pas encore confirmée comme réelle : index d'avant, valeur haute et
    heure (un relevé fantôme, typiquement au redémarrage de Home Assistant)."""

    time: datetime
    base: float
    value: float


@dataclass(frozen=True)
class Carry:
    """Dernier relevé connu avant une période (et baisse en suspens d'un compteur)."""

    time: datetime
    value: float
    drop: Drop | None = None


@dataclass(frozen=True)
class Values:
    energy_kwh: float | None = None
    mean: float | None = None
    maximum: float | None = None
    last: float | None = None  # valeur en fin de période (le SoC à la fin de l'heure)


class Aggregate(BaseModel):
    entity_id: str
    period: str
    start: datetime
    energy_kwh: float | None = None
    mean: float | None = None
    max: float | None = None
    last: float | None = None


class HistoryStatus(BaseModel):
    """Reprise de l'historique de HA, par entité suivie."""

    imported: int = 0  # entités reprises
    pending: list[str] = []  # pas encore reprises (après le premier calcul sur le brut)
    without_statistics: list[str] = []  # HA n'a renvoyé aucune statistique (pas de state_class)
    since: dict[str, datetime] = {}  # par période : agrégat repris le plus ancien


class AggregationStatus(BaseModel):
    running: bool
    last_run_at: datetime | None = None
    written: int = 0  # agrégats écrits depuis le démarrage
    complete_until: dict[str, datetime] = {}  # par période : fin de la dernière période calculée
    last_error: str | None = None
    history: HistoryStatus = HistoryStatus()
    # Statistiques externes suivies : fin de la dernière heure reçue de HA (absente : aucune).
    statistics_until: dict[str, datetime] = {}


def period_start(moment: datetime, length: timedelta, zone: ZoneInfo) -> datetime:
    """Début (UTC) de la période qui contient ``moment``, alignée sur l'heure locale."""
    local = moment.astimezone(zone)
    minutes = int(length.total_seconds() // 60)
    minute = (local.minute // minutes) * minutes if minutes < 60 else 0
    return local.replace(minute=minute, second=0, microsecond=0).astimezone(UTC)


def next_midnight(moment: datetime, zone: ZoneInfo) -> datetime:
    day = moment.astimezone(zone).date() + timedelta(days=1)
    return datetime.combine(day, time(), zone).astimezone(UTC)


def graph_iri(period: str, start: datetime, zone: ZoneInfo) -> str:
    return f"{BASE}/graph/aggregates/{period}/{start.astimezone(zone):%Y-%m}"


def months(start: datetime, end: datetime, zone: ZoneInfo) -> list[date]:
    first = start.astimezone(zone).date().replace(day=1)
    last = (end - timedelta(microseconds=1)).astimezone(zone).date()
    found, current = [], first
    while current <= last:
        found.append(current)
        current = (current + timedelta(days=32)).replace(day=1)
    return found


def compute(
    role: Role,
    start: datetime,
    end: datetime,
    carry: Carry | None,
    points: list[tuple[datetime, float]],
) -> tuple[Values | None, Carry | None]:
    """Agrégat d'une période (``points`` triés, tous dans la période) et valeur à reporter."""
    if role in ENERGY_ROLES:
        return _counter(carry, points)
    out = Carry(*points[-1]) if points else carry
    current = carry.value if carry else None
    since = start if carry else None
    integral = covered = 0.0
    maximum = current
    for moment, value in points:
        if current is not None and since is not None:
            seconds = (moment - since).total_seconds()
            integral += current * seconds
            covered += seconds
        current, since = value, moment
        maximum = value if maximum is None else max(maximum, value)
    if current is None or since is None:
        return None, out
    seconds = (end - since).total_seconds()
    integral += current * seconds
    covered += seconds
    mean = integral / covered if covered > 0 else current
    return Values(mean=mean, maximum=maximum, last=current), out


class CounterState:
    """Suivi d'un compteur d'énergie relevé après relevé : base (plus haute valeur retenue),
    baisse et hausse en suspens. Une baisse de plus de 10 % est comptée comme une remise à
    zéro, mais reste en suspens ``GLITCH_MAX`` : un retour d'un coup (``GLITCH_JUMP_KWH``) à
    l'index d'avant en fait une coupure du capteur, et seule l'énergie au-delà de cet index
    compte. Symétriquement, une hausse d'au moins ``GLITCH_JUMP_KWH`` suivie d'un retour à
    l'index d'avant dans le même délai est un relevé fantôme (redémarrage de Home Assistant :
    index erroné un instant), annulée — elle n'est ni comptée, ni recomptée comme remise à
    zéro au retour. Enfin, un pas qui ajouterait plus que ``MAX_STEP_KWH`` à une puissance
    moyenne tout aussi impossible est un saut d'index, quelle que soit sa durée : le relevé est
    ignoré et la base ne bouge pas. Partagé par les agrégats et par la journée en cours
    (``planning.actual.counter_hourly``)."""

    def __init__(
        self, base: float | None = None, drop: Drop | None = None, last: datetime | None = None
    ) -> None:
        self.base = base
        self.drop = drop
        self.rise: Rise | None = None
        self._last = last  # heure du relevé précédent, pour la puissance moyenne d'un pas
        self.last_counted = (
            last  # heure du dernier relevé retenu (un saut d'index ne la décale pas)
        )
        self._since_drop = 0.0  # énergie comptée depuis la baisse en suspens
        self._since_rise = 0.0  # énergie comptée depuis la hausse en suspens, au-delà d'elle

    def step(self, moment: datetime, value: float) -> float:
        """Énergie de ce relevé (négative quand une coupure ou un relevé fantôme reprend ce qui
        avait été compté)."""
        drop = self.drop
        if drop is not None and moment - drop.time > GLITCH_MAX:
            drop = self.drop = None  # vraie remise à zéro : ce qui a été compté depuis reste
        rise = self.rise
        if rise is not None and moment - rise.time > GLITCH_MAX:
            rise = self.rise = None  # hausse confirmée : elle reste comptée
        base = self.base
        if base is None:
            self.base, self._last, self.last_counted = value, moment, moment
            return 0.0
        elapsed = (moment - self._last).total_seconds() / 3600 if self._last is not None else None
        self._last = moment
        if rise is not None and abs(value - rise.base) <= GLITCH_JUMP_KWH:
            # Relevé fantôme : le compteur est revenu à l'index d'avant la hausse ; celle-ci
            # est annulée, ainsi que ce qui avait été compté dessus depuis.
            delta = value - rise.value - self._since_rise
            self.base, self.rise, self._since_rise = value, None, 0.0
            self.last_counted = moment
            return delta
        if (
            drop is not None
            and value >= drop.value * RESET_RATIO
            and value - base >= GLITCH_JUMP_KWH
        ):
            # Coupure : le compteur a retrouvé son index ; seul ce qui le dépasse compte.
            delta = max(0.0, value - drop.value) - self._since_drop
            self.base, self.drop, self._since_drop = max(value, drop.value), None, 0.0
            self.rise, self._since_rise = None, 0.0
            self.last_counted = moment
            return delta
        if value >= base:
            delta = value - base
            if (
                elapsed is not None
                and elapsed > 0
                and delta > MAX_STEP_KWH
                and delta / elapsed > MAX_STEP_KWH
            ):
                # Saut d'index physiquement impossible (redémarrage de HA) : le relevé est
                # ignoré, la base ne bouge pas — le retour à l'index réel comptera normalement.
                return 0.0
            if rise is not None:
                self._since_rise += delta
            elif delta >= GLITCH_JUMP_KWH:
                self.rise, self._since_rise = Rise(moment, base, value), 0.0
        elif value < base * RESET_RATIO:
            delta = value  # remise à zéro, en suspens
            if drop is None:
                self.drop, self._since_drop = Drop(moment, base), 0.0
        else:
            self.last_counted = moment  # bruit : retenu, mais sans énergie
            return 0.0
        self.base = value
        self.last_counted = moment
        if self.drop is not None:
            self._since_drop += delta
        return delta


def _counter(
    carry: Carry | None, points: list[tuple[datetime, float]]
) -> tuple[Values | None, Carry | None]:
    """Énergie d'un compteur sur une période (``CounterState``) et valeur à reporter. Ce qui a
    été compté avant la période depuis une baisse en suspens n'est pas repris."""
    state = CounterState(
        carry.value if carry else None, carry.drop if carry else None, carry.time if carry else None
    )
    energy = sum(state.step(moment, value) for moment, value in points)
    if state.base is None:
        return None, carry
    last = points[-1][0] if points else carry.time if carry else None
    out = Carry(last, state.base, state.drop) if last is not None else None
    return Values(energy_kwh=energy), out


def aggregate_iri(entity_id: str, period: str, start: datetime) -> str:
    return f"{HOME}agg/{period}/{slug(entity_id)}/{int(start.timestamp())}"


def aggregate_nquads(
    entity_id: str, target: Target, period: str, start: datetime, values: Values, graph: str
) -> str:
    node = f"<{aggregate_iri(entity_id, period, start)}>"
    when = start.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    g = f"<{graph}>"
    lines = [
        f"{node} <{RDF_TYPE}> <{VOCAB}Aggregate> {g} .",
        f"{node} <{SOSA}madeBySensor> <{target.sensor_iri}> {g} .",
        f'{node} <{VOCAB}period> "{period}" {g} .',
        f'{node} <{VOCAB}start> "{when}"^^<{XSD}dateTime> {g} .',
    ]
    for name, value in (
        ("energyKwh", values.energy_kwh),
        ("mean", values.mean),
        ("max", values.maximum),
        ("last", values.last),
    ):
        if value is not None:
            rounded = round(value, DECIMALS) + 0.0  # + 0.0 : pas de « -0.0 »
            lines.append(f'{node} <{VOCAB}{name}> "{rounded!r}"^^<{XSD}double> {g} .')
    return "\n".join(lines) + "\n"


def _moment_of(nquads: str) -> datetime:
    """Début de la période d'un agrégat, d'après son nom."""
    return datetime.fromtimestamp(int(nquads.split(">", 1)[0].rsplit("/", 1)[1]), UTC)


def live(targets: dict[str, Target]) -> dict[str, Target]:
    """Entités suivies qui ont des relevés bruts : toutes sauf les statistiques externes."""
    return {entity_id: target for entity_id, target in targets.items() if is_entity_id(entity_id)}


class Aggregator:
    def __init__(
        self,
        ingestor: Ingestor,
        raw: RawStores,
        graph: GraphStore,
        database: sqlite3.Connection,
        client: HomeAssistantClient | None = None,
    ) -> None:
        self._ingestor = ingestor
        self._client = client
        self._raw = raw
        self._graph = graph
        self._database = database
        self._corrections = CorrectionStore(database)
        self._energy_hours = EnergyHours(self._read_energy, Saved(database))
        self._task: asyncio.Task[None] | None = None
        self._status = AggregationStatus(running=False)
        # Reprise de l'historique : agrégats en attente du chargement en masse (N-Quads, un par
        # élément) et entités reprises, notées dans ``history_import`` une fois tous leurs
        # agrégats écrits (fin de leurs agrégats dans la file, résumé). Perdue à l'arrêt : ces
        # entités sont reprises au démarrage suivant, sans doublon (agrégats existants sautés).
        self._spool: list[str] = []
        self._spooled: list[tuple[str, int, dict[str, tuple[int, datetime | None]]]] = []
        self._followed_at: datetime | None = None  # dernière relecture des statistiques externes
        # Reprises sans aucune statistique de HA à retenter, et heure de la prochaine tournée.
        self._retrying: set[str] = set()
        self._retry_at: datetime | None = None
        # Reprise complémentaire (conservation des heures allongée) : début visé, entités faites,
        # agrégats en attente du chargement en masse et résumé par entité. Perdue à l'arrêt : la
        # reprise recommence au démarrage suivant, sans doublon (agrégats existants sautés).
        self._extending_to: datetime | None = None
        self._extended: set[str] = set()
        self._extension: list[str] = []
        self._extension_summary: dict[str, tuple[int, datetime]] = {}

    def start(self) -> None:
        self._task = asyncio.create_task(self._loop())
        self._status.running = True

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        self._status.running = False

    async def _loop(self) -> None:
        while True:
            try:
                await self.step()
                # Une entité par tour : le calcul sur le brut n'attend jamais la fin de toute
                # la reprise (1 h 25 pour la maison de référence sur le N150).
                imported = await self.import_history(limit=1)
                imported += await self.extend_history(limit=1)
                await self.follow_statistics()
            except Exception as exc:  # nouvel essai au tour suivant
                self._status.last_error = f"{type(exc).__name__}: {exc}"
                logger.exception("Agrégation impossible")
                imported = 0
            await asyncio.sleep(0 if imported else INTERVAL_S)

    async def step(self, now: datetime | None = None) -> int:
        """Calcule les périodes closes ; renvoie le nombre d'agrégats écrits."""
        if not self._ingestor.ready:
            return 0
        targets = live(self._ingestor.targets)
        if not targets:
            return 0
        moment = now or datetime.now(UTC)
        written = await asyncio.to_thread(self._aggregate, targets, moment)
        self._status.written += written
        self._status.last_run_at = datetime.now(UTC)
        self._status.last_error = None
        return written

    def status(self) -> AggregationStatus:
        status = self._status.model_copy(deep=True)
        status.history = self._history_status()
        return status

    # --- Calcul (dans un fil à part) ---------------------------------------------------------

    def _state(self) -> dict[tuple[str, str], tuple[datetime, Carry | None]]:
        rows = self._database.execute(
            "SELECT entity_id, period, next_start, carry_time, carry_value, drop_time, drop_value "
            "FROM aggregation_state"
        )
        return {
            (entity_id, period): (
                datetime.fromisoformat(next_start),
                Carry(
                    datetime.fromisoformat(carry_time),
                    carry_value,
                    Drop(datetime.fromisoformat(drop_time), drop_value)
                    if drop_time is not None and drop_value is not None
                    else None,
                )
                if carry_time is not None and carry_value is not None
                else None,
            )
            for (
                entity_id,
                period,
                next_start,
                carry_time,
                carry_value,
                drop_time,
                drop_value,
            ) in rows
        }

    def _earliest(self, zone: ZoneInfo) -> datetime | None:
        days = self._raw.days()
        if not days:
            return None
        return datetime.combine(days[0], time(), zone).astimezone(UTC)

    def _aggregate(self, targets: dict[str, Target], now: datetime) -> int:
        zone = self._raw.zone
        earliest = self._earliest(zone)
        if earliest is None:
            return 0
        state = self._state()
        written = 0
        for period, length in PERIODS.items():
            ready = period_start(now - GRACE, length, zone)  # périodes closes avant cette heure
            floor = period_start(max(earliest, ready - CATCH_UP_MAX), length, zone)
            cursors: dict[str, datetime] = {}
            carries: dict[str, Carry | None] = {}
            for entity_id in targets:
                next_start, carry = state.get((entity_id, period), (floor, None))
                if next_start < floor:  # coupure plus longue que la conservation du brut
                    next_start, carry = floor, None
                cursors[entity_id], carries[entity_id] = next_start, carry
            chunk_start = min(cursors.values())
            if chunk_start >= ready and any((e, period) not in state for e in targets):
                # Aucune période close depuis le début du brut (première heure après minuit) :
                # les curseurs sont enregistrés tout de suite, pour que la reprise de
                # l'historique de HA n'attende pas la fin de la première période.
                self._save(period, targets, cursors, carries)
            while chunk_start < ready:
                chunk_end = min(ready, next_midnight(chunk_start, zone))
                written += self._chunk(
                    targets, period, length, chunk_start, chunk_end, cursors, carries
                )
                chunk_start = chunk_end
            self._status.complete_until[period] = min(cursors.values())
        return written

    def _chunk(
        self,
        targets: dict[str, Target],
        period: str,
        length: timedelta,
        chunk_start: datetime,
        chunk_end: datetime,
        cursors: dict[str, datetime],
        carries: dict[str, Carry | None],
    ) -> int:
        """Une journée (au plus) de périodes : une lecture du brut, une écriture d'agrégats."""
        zone = self._raw.zone
        by_sensor: dict[str, list[tuple[datetime, float]]] = {}
        for sensor_iri, moment, value in self._raw.readings(chunk_start, chunk_end):
            by_sensor.setdefault(sensor_iri, []).append((moment, value))
        nquads: list[str] = []
        for entity_id, target in targets.items():
            start = max(cursors[entity_id], chunk_start)
            if start >= chunk_end:
                continue
            points = sorted(by_sensor.get(target.sensor_iri, []))
            times = [moment for moment, _ in points]
            carry = carries[entity_id]
            while start < chunk_end:
                end = start + length
                inside = points[bisect_left(times, start) : bisect_left(times, end)]
                values, carry = compute(target.role, start, end, carry, inside)
                if values is not None:
                    graph = graph_iri(period, start, zone)
                    nquads.append(aggregate_nquads(entity_id, target, period, start, values, graph))
                start = end
            cursors[entity_id], carries[entity_id] = start, carry
        if nquads:
            self._graph.add_nquads("".join(nquads), deferred=True)
        self._save(period, targets, cursors, carries)
        return len(nquads)

    def _save(
        self,
        period: str,
        targets: Iterable[str],
        cursors: dict[str, datetime],
        carries: dict[str, Carry | None],
    ) -> None:
        rows = [
            (
                entity_id,
                period,
                cursors[entity_id].isoformat(),
                carry.time.isoformat() if (carry := carries[entity_id]) else None,
                carry.value if carry else None,
                carry.drop.time.isoformat() if carry and carry.drop else None,
                carry.drop.value if carry and carry.drop else None,
            )
            for entity_id in targets
        ]
        with self._database:
            self._database.executemany(
                "INSERT INTO aggregation_state (entity_id, period, next_start, carry_time, "
                "carry_value, drop_time, drop_value) VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(entity_id, period) DO UPDATE SET next_start = excluded.next_start, "
                "carry_time = excluded.carry_time, carry_value = excluded.carry_value, "
                "drop_time = excluded.drop_time, drop_value = excluded.drop_value",
                rows,
            )

    # --- Reprise de l'historique de HA (``history.py``) ---------------------------------------

    async def import_history(self, limit: int | None = None, now: datetime | None = None) -> int:
        """Reprend les statistiques de HA des entités pas encore reprises ; renvoie leur nombre.

        ``limit`` : nombre d'entités au plus pour cet appel (toutes par défaut).

        Après au moins un calcul sur le brut : seules les périodes antérieures à la prochaine
        période à calculer, et pas déjà calculées, sont reprises.

        Une entité pour laquelle HA n'a renvoyé aucune statistique est reprise de nouveau au
        démarrage, puis tous les ``RETRY_EMPTY_INTERVAL``.

        Les agrégats sont écrits par ``IMPORT_BATCH``, plusieurs entités à la fois, et le reste
        quand plus aucune entité n'attend : une entité reprise n'est visible qu'une fois écrite.
        """
        client = self._client
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            return 0
        targets = live(self._ingestor.targets)  # statistiques externes : ``follow_statistics``
        moment = now or datetime.now(UTC)
        if self._retry_at is None or moment >= self._retry_at:
            self._retry_at = moment + RETRY_EMPTY_INTERVAL
            self._retrying = await asyncio.to_thread(self._empty)
        done = await asyncio.to_thread(self._imported)
        done -= self._retrying
        done |= {entity_id for entity_id, _, _ in self._spooled}
        state = await asyncio.to_thread(self._state)

        def ready(entity_id: str) -> bool:
            return entity_id not in done and all((entity_id, p) in state for p in PERIODS)

        count = 0
        for entity_id, target in targets.items():
            if limit is not None and count >= limit:
                break
            if not ready(entity_id):
                continue
            began = time_module.monotonic()
            summary: dict[str, tuple[int, datetime | None]] = {}
            for period, length in PERIODS.items():
                lines, summary[period] = await self._import_period(
                    client, entity_id, target, period, length, state[(entity_id, period)][0]
                )
                self._spool.extend(lines)
            self._spooled.append((entity_id, len(self._spool), summary))
            done.add(entity_id)
            self._retrying.discard(entity_id)
            count += 1
            logger.info(
                "Historique de HA repris pour %s : %s quarts d'heure, %s heures (%.1f s)",
                entity_id,
                summary[QUARTER][0],
                summary[HOUR][0],
                time_module.monotonic() - began,
            )
            while len(self._spool) >= IMPORT_BATCH:
                await asyncio.to_thread(self._write_spool, IMPORT_BATCH)
        if self._spooled and not any(ready(entity_id) for entity_id in targets):
            await asyncio.to_thread(self._write_spool, len(self._spool))  # dernières entités
        return count

    async def extend_history(self, limit: int | None = None) -> int:
        """Reprend de HA les heures qui manquent après un allongement de leur conservation ;
        renvoie le nombre d'entités traitées par cet appel (``limit`` au plus).

        Les heures sont tenues pour reprises depuis ``HOURS_FROM_KEY``. Conservation raccourcie
        (ou glissement d'un jour) : ce repère avance, la maintenance retire le reste. Allongée :
        chaque entité déjà reprise reçoit les heures entre le nouveau début et le repère, qui ne
        recule qu'une fois toutes écrites. Les entités pas encore reprises le seront depuis le
        nouveau début par ``import_history``. HA garde ses statistiques horaires sans limite :
        ce qu'une purge a retiré revient, sauf pour un capteur que HA ne connaît plus.
        """
        # Le fuseau de la maison n'est connu qu'une fois Home Assistant connecté (UTC d'ici
        # là) : le repère, calculé à minuit UTC au démarrage, reculait ensuite à minuit local
        # et faisait redemander une ou deux heures à HA pour chaque capteur, à chaque démarrage.
        if not self._ingestor.ready:
            return 0
        needed = await self._since(HOUR)
        covered = await asyncio.to_thread(self._hours_from)
        if covered is None or needed >= covered:
            if covered != needed:
                await asyncio.to_thread(self._save_hours_from, needed)
            self._reset_extension()
            return 0
        client = self._client
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            return 0
        if self._extending_to is None or needed < self._extending_to:
            self._reset_extension()  # allongée encore, en cours de route : tout reprendre
            logger.info(
                "Historique par heure allongé : reprise de HA du %s au %s",
                needed.isoformat(),
                covered.isoformat(),
            )
        self._extending_to = needed
        imported = await asyncio.to_thread(self._imported)
        waiting = [e for e in self._ingestor.targets if e in imported and e not in self._extended]
        count = 0
        for entity_id in waiting:
            if limit is not None and count >= limit:
                break
            lines, (hours, earliest), _ = await self._statistics_period(
                client,
                entity_id,
                self._ingestor.targets[entity_id],
                HOUR,
                PERIODS[HOUR],
                needed,
                covered,
            )
            self._extension.extend(lines)
            if earliest is not None:
                self._extension_summary[entity_id] = (hours, earliest)
            self._extended.add(entity_id)
            count += 1
            while len(self._extension) >= IMPORT_BATCH:
                await asyncio.to_thread(self._write_extension, IMPORT_BATCH)
        if count == len(waiting):  # plus aucune entité n'attend
            await asyncio.to_thread(self._write_extension, len(self._extension))
            await asyncio.to_thread(self._record_extension, needed)
            logger.info(
                "Historique par heure allongé : %s heures reprises de HA pour %s capteurs",
                sum(hours for hours, _ in self._extension_summary.values()),
                len(self._extension_summary),
            )
            self._reset_extension()
        return count

    def _reset_extension(self) -> None:
        self._extending_to = None
        self._extended.clear()
        self._extension.clear()
        self._extension_summary.clear()

    def _write_extension(self, count: int) -> None:
        batch = self._extension[:count]
        del self._extension[:count]
        if batch:
            self._graph.bulk_add_nquads(batch)
            self._status.written += len(batch)

    def _hours_from(self) -> datetime | None:
        row = self._database.execute(
            "SELECT value FROM app_settings WHERE key = ?", (HOURS_FROM_KEY,)
        ).fetchone()
        return datetime.fromisoformat(json.loads(row[0])) if row else None

    def _save_hours_from(self, moment: datetime) -> None:
        with self._database:
            self._database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (HOURS_FROM_KEY, json.dumps(moment.isoformat())),
            )

    def _record_extension(self, moment: datetime) -> None:
        """Note le nouveau début des heures et, par entité, les heures reprises en plus."""
        with self._database:
            for entity_id, (hours, earliest) in self._extension_summary.items():
                row = self._database.execute(
                    "SELECT hour_since FROM history_import WHERE entity_id = ?", (entity_id,)
                ).fetchone()
                known = datetime.fromisoformat(row[0]) if row and row[0] else earliest
                self._database.execute(
                    "UPDATE history_import SET hours = hours + ?, hour_since = ? "
                    "WHERE entity_id = ?",
                    (hours, min(known, earliest).isoformat(), entity_id),
                )
        self._save_hours_from(moment)

    async def follow_statistics(self, now: datetime | None = None, force: bool = False) -> int:
        """Relit les statistiques de HA des statistiques externes suivies, au plus tous les
        ``FOLLOW_INTERVAL`` (``force`` : tout de suite) ; renvoie le nombre d'agrégats écrits.

        Depuis la dernière période reçue moins ``FOLLOW_LOOKBACK`` (tout l'historique la
        première fois), périodes closes seulement, agrégats existants sautés. La première
        relecture d'une statistique est notée comme sa reprise de l'historique."""
        client = self._client
        if client is None or client.status.state is not ConnectionState.CONNECTED:
            return 0
        moment = now or datetime.now(UTC)
        if (
            not force
            and self._followed_at is not None
            and moment - self._followed_at < FOLLOW_INTERVAL
        ):
            return 0
        followed = {e: t for e, t in self._ingestor.targets.items() if not is_entity_id(e)}
        self._followed_at = moment
        if not followed:
            return 0
        cursors = await asyncio.to_thread(self._follow_cursors)
        imported = await asyncio.to_thread(self._imported)
        empty = await asyncio.to_thread(self._empty)  # notées sans statistiques : à revoir
        written = 0
        for entity_id, target in followed.items():
            summary: dict[str, tuple[int, datetime | None]] = {}
            for period, length in PERIODS.items():
                cursor = cursors.get(entity_id, {}).get(period)
                start = (
                    cursor - FOLLOW_LOOKBACK if cursor is not None else await self._since(period)
                )
                # Un quart d'heure est fait de trois statistiques à 5 minutes, publiées chacune un
                # peu après sa fin : il n'est repris qu'un quart d'heure plus tard, complet (il ne
                # serait plus corrigé). Une statistique horaire est d'un seul tenant.
                delay = length if period == QUARTER else timedelta()
                closed = period_start(moment - delay, length, self._raw.zone)
                lines, summary[period], end = await self._statistics_period(
                    client, entity_id, target, period, length, start, closed
                )
                if lines:
                    # Un fournisseur en retard de plusieurs jours complète des jours établis.
                    oldest = min(_moment_of(line) for line in lines)
                    await asyncio.to_thread(self._write_statistics, lines)
                    if period == HOUR:
                        self._energy_hours.forget(entity_id, oldest, self._raw.zone, moment)
                    written += len(lines)
                if end is not None and (cursor is None or end > cursor):
                    cursors.setdefault(entity_id, {})[period] = end
            await asyncio.to_thread(self._save_follow_cursors, cursors)
            received = any(since is not None for _, since in summary.values())
            if entity_id not in imported or (entity_id in empty and received):
                await asyncio.to_thread(self._record_import, entity_id, summary)
        self._status.written += written
        self._status.statistics_until = {
            entity_id: periods[HOUR]
            for entity_id, periods in cursors.items()
            if entity_id in followed and HOUR in periods
        }
        if written:
            logger.info("Statistiques externes : %s agrégats repris de HA", written)
        return written

    def _follow_cursors(self) -> dict[str, dict[str, datetime]]:
        row = self._database.execute(
            "SELECT value FROM app_settings WHERE key = ?", (FOLLOW_KEY,)
        ).fetchone()
        saved: dict[str, dict[str, str]] = json.loads(row[0]) if row else {}
        return {
            entity_id: {period: datetime.fromisoformat(end) for period, end in periods.items()}
            for entity_id, periods in saved.items()
        }

    def _save_follow_cursors(self, cursors: dict[str, dict[str, datetime]]) -> None:
        value = {
            entity_id: {period: end.isoformat() for period, end in periods.items()}
            for entity_id, periods in cursors.items()
        }
        with self._database:
            self._database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (FOLLOW_KEY, json.dumps(value)),
            )

    def _write_statistics(self, lines: list[str]) -> None:
        """Agrégats d'une statistique externe : chargement en masse pour tout un historique
        (première relecture), écriture ordinaire pour les dernières heures."""
        if len(lines) > IMPORT_BATCH // 10:
            self._graph.bulk_add_nquads(lines)
        else:
            self._graph.add_nquads("".join(lines), deferred=True)

    async def _statistics_period(
        self,
        client: HomeAssistantClient,
        entity_id: str,
        target: Target,
        period: str,
        length: timedelta,
        start: datetime,
        before: datetime,
    ) -> tuple[list[str], tuple[int, datetime | None], datetime | None]:
        """Agrégats d'une statistique externe sur ``[start, before)`` pas encore écrits (N-Quads),
        leur nombre et le plus ancien, et la fin de la dernière période reçue."""
        zone = self._raw.zone
        counter = target.role in ENERGY_ROLES
        rows = await history.statistics(client, entity_id, period, before, counter, start)
        grouped = history.group(rows, counter, lambda m: period_start(m, length, zone), before)
        if not grouped:
            return [], (0, None), None
        earliest, latest = min(grouped), max(grouped)
        existing = {
            aggregate.start
            for aggregate in await asyncio.to_thread(
                self.read, entity_id, period, earliest, latest + length, False
            )
        }
        nquads = [
            aggregate_nquads(
                entity_id,
                target,
                period,
                moment,
                Values(energy_kwh=energy, mean=mean, maximum=maximum),
                graph_iri(period, moment, zone),
            )
            for moment, (energy, mean, maximum) in sorted(grouped.items())
            if moment not in existing
        ]
        # Le plus ancien même si tout existait déjà : HA a bien des statistiques pour elle.
        return nquads, (len(nquads), earliest), latest + length

    async def _since(self, period: str) -> datetime:
        """Début de ce qui se reprend de Home Assistant : la conservation des heures (la
        maintenance retirerait le reste la nuit suivante), tout ce que HA a pour les quarts
        d'heure (ses statistiques à 5 minutes ne durent que quelques jours)."""
        if period != HOUR:
            return history.SINCE
        zone = self._raw.zone
        retention = await asyncio.to_thread(load_retention, self._database)
        today = datetime.now(UTC).astimezone(zone).date()
        return cutoff(retention.hour_days, today, zone) or history.SINCE

    async def _import_period(
        self,
        client: HomeAssistantClient,
        entity_id: str,
        target: Target,
        period: str,
        length: timedelta,
        before: datetime,
    ) -> tuple[list[str], tuple[int, datetime | None]]:
        """Agrégats d'une période à reprendre (N-Quads, un par élément), leur nombre et le plus
        ancien. Les heures ne sont pas reprises au-delà de leur conservation : la maintenance
        les retirerait la nuit suivante."""
        zone = self._raw.zone
        counter = target.role in ENERGY_ROLES
        since = await self._since(period)
        rows = await history.statistics(client, entity_id, period, before, counter, since)
        grouped = history.group(rows, counter, lambda m: period_start(m, length, zone), before)
        if not grouped:
            return [], (0, None)
        earliest = min(grouped)
        existing = {
            aggregate.start
            for aggregate in await asyncio.to_thread(
                self.read, entity_id, period, earliest, before, False
            )
        }
        nquads = [
            aggregate_nquads(
                entity_id,
                target,
                period,
                start,
                Values(energy_kwh=energy, mean=mean, maximum=maximum),
                graph_iri(period, start, zone),
            )
            for start, (energy, mean, maximum) in sorted(grouped.items())
            if start not in existing
        ]
        return nquads, (len(nquads), earliest)

    def _write_spool(self, count: int) -> None:
        """Écrit les ``count`` premiers agrégats en attente (un seul chargement en masse), puis
        note les entités dont tous les agrégats sont écrits."""
        began = time_module.monotonic()
        batch = self._spool[:count]
        del self._spool[:count]
        if batch:
            written = len(batch)
            self._graph.bulk_add_nquads(batch)  # vidée pendant le chargement
            self._status.written += written
            logger.info(
                "Historique de HA : %s agrégats écrits (%.1f s)",
                written,
                time_module.monotonic() - began,
            )
        spooled, self._spooled = self._spooled, []
        for entity_id, end, summary in spooled:
            if end <= count:
                self._record_import(entity_id, summary)
            else:
                self._spooled.append((entity_id, end - count, summary))

    def _imported(self) -> set[str]:
        return {row[0] for row in self._database.execute("SELECT entity_id FROM history_import")}

    def _empty(self) -> set[str]:
        """Entités reprises pour lesquelles HA n'a renvoyé aucune statistique (aucune période,
        pas même déjà calculée sur le brut)."""
        return {
            row[0]
            for row in self._database.execute(
                "SELECT entity_id FROM history_import "
                "WHERE quarter_since IS NULL AND hour_since IS NULL"
            )
        }

    def _record_import(
        self, entity_id: str, summary: dict[str, tuple[int, datetime | None]]
    ) -> None:
        quarters, quarter_since = summary[QUARTER]
        hours, hour_since = summary[HOUR]
        with self._database:
            self._database.execute(
                "INSERT OR REPLACE INTO history_import VALUES (?, ?, ?, ?, ?, ?)",
                (
                    entity_id,
                    datetime.now(UTC).isoformat(),
                    quarters,
                    quarter_since.isoformat() if quarter_since else None,
                    hours,
                    hour_since.isoformat() if hour_since else None,
                ),
            )
            # Journées du journal des cycles calculées sur des agrégats encore incomplets
            # (« quarters ») : à refaire avec l'historique repris, si leurs quarts d'heure sont
            # encore gardés. Elles étaient effacées, pour tous les appareils et à chaque reprise
            # d'un seul capteur, même vide (retentée chaque jour) : seuls les 30 derniers jours
            # étaient refaits, les cycles plus anciens étaient perdus (27/12/2026).
            target = self._ingestor.targets.get(entity_id)
            if (quarters or hours) and target is not None:
                for table in ("appliance_days", "appliance_nights"):
                    self._database.execute(
                        f"UPDATE {table} SET source = 'recheck' "
                        "WHERE source = 'quarters' AND device_key = ?",
                        (target.device,),
                    )

    def _history_status(self) -> HistoryStatus:
        rows = self._database.execute(
            "SELECT entity_id, quarters, quarter_since, hours, hour_since FROM history_import"
        ).fetchall()
        targets = self._ingestor.targets
        since: dict[str, datetime] = {}
        for _, _, quarter_since, _, hour_since in rows:
            for period, value in ((QUARTER, quarter_since), (HOUR, hour_since)):
                if value is not None:
                    moment = datetime.fromisoformat(value)
                    since[period] = min(since.get(period, moment), moment)
        # Après une purge, les heures ne remontent plus à leur reprise : pas avant le repère.
        hours_from = self._hours_from()
        if hours_from is not None and HOUR in since:
            since[HOUR] = max(since[HOUR], hours_from)
        # Les quarts d'heure non plus : l'écran annonçait le jour de la première reprise, bien après
        # leur effacement (« depuis le 18 septembre » pour 35 jours gardés, 27/12/2026).
        zone = self._raw.zone
        days = load_retention(self._database).quarter_days
        quarters_from = cutoff(days, datetime.now(zone).date(), zone)
        if quarters_from is not None and QUARTER in since:
            since[QUARTER] = max(since[QUARTER], quarters_from)
        imported = {row[0] for row in rows}
        return HistoryStatus(
            imported=len(imported & set(targets)),
            pending=sorted(set(targets) - imported),
            # Aucune statistique renvoyée par HA. Pas « aucun agrégat écrit » : les périodes déjà
            # calculées sur le brut ne sont pas reprises, un capteur ajouté récemment en avait.
            without_statistics=sorted(
                entity_id
                for entity_id, _, quarter_since, _, hour_since in rows
                if quarter_since is None and hour_since is None and entity_id in targets
            ),
            since=since,
        )

    # --- Recalcul ----------------------------------------------------------------------------

    def recompute(self, entity_id: str, period: str, start: datetime) -> float | None:
        """Énergie d'une période d'un compteur recalculée sur le brut, avec la règle actuelle des
        remises à zéro (qualité des données) ; None sans relevé brut (au-delà de sa
        conservation)."""
        target = self._ingestor.targets.get(entity_id)
        if target is None or target.role not in ENERGY_ROLES or period not in PERIODS:
            return None
        earliest = self._earliest(self._raw.zone)
        if earliest is None or start < earliest:
            return None
        end = start + PERIODS[period]
        # Une heure avant : le dernier relevé et une baisse encore en suspens (``GLITCH_MAX``).
        points = sorted(
            (moment, value)
            for sensor_iri, moment, value in self._raw.readings(start - RECOMPUTE_BEFORE, end)
            if sensor_iri == target.sensor_iri
        )
        before = [p for p in points if p[0] < start]
        carry = _counter(None, before)[1] if before else None
        values, _ = compute(target.role, start, end, carry, [p for p in points if p[0] >= start])
        return values.energy_kwh if values else None

    # --- Lecture -----------------------------------------------------------------------------

    def hour_energy(self, entity_id: str, start: datetime, end: datetime) -> dict[datetime, float]:
        """Énergie de chaque heure (kWh, début en UTC), corrections comprises : comme ``read``,
        sans les autres valeurs, et sans relire les mois terminés (``energy_hours.py``)."""
        target = self._ingestor.targets.get(entity_id)
        if target is None:
            return {}
        mark = self._mark(target)
        found = self._energy_hours.of(entity_id, start, end, self._raw.zone, mark)
        for moment, correction in self._corrections.active(entity_id, HOUR, start, end).items():
            instant = moment.astimezone(UTC)
            if instant not in found:
                continue
            if correction.corrected_kwh is None:
                del found[instant]
            else:
                found[instant] = correction.corrected_kwh
        return found

    def _mark(self, target: Target) -> tuple[object, ...]:
        """Ce dont dépendent les heures gardées d'un compteur : sa reprise de l'historique, le
        début des heures conservées et son capteur. Changé, ses mois sont relus. Les corrections,
        elles, s'appliquent à la lecture."""
        row = self._database.execute(
            "SELECT (SELECT imported_at FROM history_import WHERE entity_id = ?), "
            "(SELECT value FROM app_settings WHERE key = ?)",
            (target.entity_id, HOURS_FROM_KEY),
        ).fetchone()
        return (*row, target.sensor_iri)

    def energy_progress(
        self, entity_ids: Iterable[str], first: date, last: date, now: datetime | None = None
    ) -> tuple[int, int]:
        """(mois de compteur gardés, à garder) d'une période, mois terminés seulement."""
        targets = [t for e in entity_ids if (t := self._ingestor.targets.get(e)) is not None]
        marks = {t.entity_id: self._mark(t) for t in targets}
        return self._energy_hours.progress(marks, first, last, self._raw.zone, now)

    def _read_energy(self, entity_id: str, start: datetime, end: datetime) -> dict[datetime, float]:
        target = self._ingestor.targets[entity_id]
        if (few := self._few(target, HOUR, start, end)) is not None:
            return {
                moment: float(values[f"{VOCAB}energyKwh"])
                for moment, values in few
                if f"{VOCAB}energyKwh" in values
            }
        graphs = " UNION ".join(
            f"{{ GRAPH <{BASE}/graph/aggregates/{HOUR}/{month:%Y-%m}> {{ "
            f"?a <{SOSA}madeBySensor> <{target.sensor_iri}> ; <{VOCAB}start> ?t ; "
            f"<{VOCAB}energyKwh> ?e }} }}"
            for month in months(start, end, self._raw.zone)
        )
        low, high = start.astimezone(UTC), end.astimezone(UTC)
        found = {}
        for row in self._graph.select(f"SELECT ?t ?e WHERE {{ {graphs} }}"):
            moment = datetime.fromisoformat(row["t"]).astimezone(UTC)
            if low <= moment < high:
                found[moment] = float(row["e"])
        return found

    def _few(
        self, target: Target, period: str, start: datetime, end: datetime
    ) -> list[tuple[datetime, dict[str, str]]] | None:
        """Peu de périodes, lues par leur nom, triées : une requête parcourt tout le mois du
        capteur, même pour une seule journée. ``None`` : trop de périodes, une requête va mieux."""
        length = PERIODS[period]
        if (end - start) / length > FEW:
            return None
        zone = self._raw.zone
        moment = period_start(start, length, zone).astimezone(UTC)
        if moment < start:
            moment += length
        found = []
        while moment < end:
            iri = aggregate_iri(target.entity_id, period, moment)
            values = self._graph.values(iri, graph_iri(period, moment, zone))
            if values.get(f"{SOSA}madeBySensor") == target.sensor_iri:
                found.append((moment, values))
            moment += length
        return found

    def read(
        self,
        entity_id: str,
        period: str,
        start: datetime,
        end: datetime,
        corrected: bool = True,
    ) -> list[Aggregate]:
        """Agrégats d'une entité sur ``[start, end)``, triés (graphes nommés explicitement), avec
        les corrections de la qualité des données (``corrections.py``) sauf ``corrected=False``."""
        target = self._ingestor.targets.get(entity_id)
        if target is None or period not in PERIODS:
            return []
        if (few := self._few(target, period, start, end)) is not None:
            return self._corrected(
                [
                    Aggregate(
                        entity_id=entity_id,
                        period=period,
                        start=moment,
                        **{
                            field: float(values[f"{VOCAB}{name}"])
                            for field, name in AGGREGATE_VALUES.items()
                            if f"{VOCAB}{name}" in values
                        },
                    )
                    for moment, values in few
                ],
                entity_id,
                period,
                start,
                end,
                corrected,
            )
        zone = self._raw.zone
        pattern = (
            f"?a <{SOSA}madeBySensor> <{target.sensor_iri}> ; <{VOCAB}start> ?t . "
            f"OPTIONAL {{ ?a <{VOCAB}energyKwh> ?e }} OPTIONAL {{ ?a <{VOCAB}mean> ?m }} "
            f"OPTIONAL {{ ?a <{VOCAB}max> ?x }} OPTIONAL {{ ?a <{VOCAB}last> ?l }}"
        )
        graphs = " UNION ".join(
            f"{{ GRAPH <{BASE}/graph/aggregates/{period}/{month:%Y-%m}> {{ {pattern} }} }}"
            for month in months(start, end, zone)
        )
        low = start.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        high = end.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
        rows = self._graph.select(
            f"SELECT ?t ?e ?m ?x ?l WHERE {{ {graphs} "
            f'FILTER(?t >= "{low}"^^<{XSD}dateTime> && ?t < "{high}"^^<{XSD}dateTime>) }}'
        )
        found = [
            Aggregate(
                entity_id=entity_id,
                period=period,
                start=datetime.fromisoformat(row["t"]),
                energy_kwh=float(row["e"]) if "e" in row else None,
                mean=float(row["m"]) if "m" in row else None,
                max=float(row["x"]) if "x" in row else None,
                last=float(row["l"]) if "l" in row else None,
            )
            for row in rows
        ]
        found.sort(key=lambda aggregate: aggregate.start)
        return self._corrected(found, entity_id, period, start, end, corrected)

    def _corrected(
        self,
        found: list[Aggregate],
        entity_id: str,
        period: str,
        start: datetime,
        end: datetime,
        corrected: bool,
    ) -> list[Aggregate]:
        if not corrected:
            return found
        return apply(found, self._corrections.active(entity_id, period, start, end))
