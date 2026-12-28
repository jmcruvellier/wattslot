"""Relevés bruts : un magasin Oxigraph par jour (heure locale de la maison).

Exigence issue du banc du lot 0.5 (``bench/``) : supprimer une journée de
relevés par requêtes prenait 28 minutes sur un Intel N150 ; avec un magasin par jour, c'est la
suppression d'un dossier (lot 1.4).

Écritures par lots (une transaction, consignée dans le journal de RocksDB), mais ``flush``
espacés : chaque ``flush`` crée de petits fichiers sur disque que RocksDB recompacte ensuite, et
un ``flush`` toutes les 5 s faisait écrire au processus 37 fois le volume stocké (5 à 7 Go par
jour dans le LXC, ``dev/tools/bench_writes.py``). Le ``flush`` borne la mémoire de RocksDB (règle
du banc) : il a lieu après ``FLUSH_TRIPLES`` triplets écrits dans un magasin ou au
bout de ``FLUSH_INTERVAL``, et toujours à la fermeture. Banc d'une journée simulée : 2 Go écrits
par jour et 116 Mo de mémoire au plus avec un flush par heure (1,4 Go et 218 Mo toutes les 4 h).

Modèle RDF (SOSA, comme la v1, allégé : propriété et objet observés se déduisent du capteur dans
le modèle de la maison) ::

    <obs> a sosa:Observation ;
        sosa:madeBySensor <capteur du modèle de la maison> ;
        sosa:resultTime "…Z"^^xsd:dateTime ;
        sosa:hasSimpleResult "…"^^xsd:double .
"""

import copy
import shutil
import threading
import time
from array import array
from bisect import bisect_left
from collections import OrderedDict
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pyoxigraph

from wattslot.detection import slug
from wattslot.ontology import HOME

RAW_DIRNAME = "raw"
# Journées conservées (3) et aujourd'hui : l'agrégation relit les jours précédents pendant que
# l'ingestion écrit aujourd'hui. Au-delà (conservation jusqu'à 30 jours, journal des cycles),
# les plus anciens sont fermés, sauf ceux qu'un autre fil utilise encore : rouvert pendant
# qu'il s'en sert, un magasin serait refusé par le verrou de RocksDB.
OPEN_STORES = 5
FLUSH_TRIPLES = 200_000  # triplets écrits dans un magasin avant son flush
FLUSH_INTERVAL = timedelta(minutes=60)

SOSA = "http://www.w3.org/ns/sosa/"
XSD = "http://www.w3.org/2001/XMLSchema#"
RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type"
TRIPLES_PER_READING = 4
HELD_DAYS = 2  # aujourd'hui et hier : ce que les écrans relisent chaque minute
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
MILLISECOND = timedelta(milliseconds=1)


@dataclass(frozen=True)
class Reading:
    entity_id: str
    sensor_iri: str
    value: float  # unité normalisée : kWh pour l'énergie, W pour la puissance, % sinon
    time: datetime  # en UTC


def _xsd_time(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _milliseconds(moment: datetime) -> int:
    """Heure d'un relevé telle qu'elle est écrite : à la milliseconde, sans arrondi."""
    return (moment.astimezone(UTC) - EPOCH) // MILLISECOND


class Held:
    """Relevés d'un capteur sur une journée, gardés en mémoire : 16 octets chacun."""

    def __init__(self, points: Iterable[tuple[datetime, float]] = ()) -> None:
        self.times, self.values = array("q"), array("d")
        for moment, value in points:
            self.times.append(_milliseconds(moment))
            self.values.append(value)

    @classmethod
    def copied(cls, other: "Held") -> "Held":
        """Copie lue sans verrou, pendant que l'ingestion ajoute à l'original."""
        found = cls()
        found.times, found.values = other.times[:], other.values[:]
        return found

    def between(self, low: int, high: int) -> list[tuple[datetime, float]]:
        first, last = bisect_left(self.times, low), bisect_left(self.times, high)
        return [
            (EPOCH + timedelta(milliseconds=self.times[i]), self.values[i])
            for i in range(first, last)
        ]


def reading_nquads(reading: Reading) -> str:
    epoch_ms = int(reading.time.timestamp() * 1000)
    obs = f"<{HOME}obs/{slug(reading.entity_id)}/{epoch_ms}>"
    when = _xsd_time(reading.time)
    return (
        f"{obs} <{RDF_TYPE}> <{SOSA}Observation> .\n"
        f"{obs} <{SOSA}madeBySensor> <{reading.sensor_iri}> .\n"
        f'{obs} <{SOSA}resultTime> "{when}"^^<{XSD}dateTime> .\n'
        f'{obs} <{SOSA}hasSimpleResult> "{reading.value!r}"^^<{XSD}double> .\n'
    )


class RawStores:
    def __init__(
        self,
        data_dir: Path,
        time_zone: str = "UTC",
        clock: Callable[[], float] = time.monotonic,  # secondes ; simulée par le banc
    ) -> None:
        self.root = data_dir / RAW_DIRNAME
        self.root.mkdir(parents=True, exist_ok=True)
        self.zone = ZoneInfo(time_zone)
        self._open: OrderedDict[date, pyoxigraph.Store] = OrderedDict()
        self._users: dict[date, int] = {}  # fils qui utilisent le magasin : jamais fermé
        self._lock = threading.Lock()  # écriture (ingestion) et lecture (agrégation)
        # Signalé quand un magasin est rendu ou une journée supprimée (``remove_day``).
        self._released = threading.Condition(self._lock)
        self._removing: set[date] = set()  # journées en cours de suppression : pas rouvertes
        self._unflushed: dict[date, int] = {}  # triplets écrits depuis le dernier flush
        self._clock = clock
        self._flushed_at = clock()
        # Relevés déjà lus des derniers jours, par capteur, tenus à jour par ``write`` : les écrans
        # les relisent chaque minute, et le magasin y mettait plusieurs secondes sur un petit
        # processeur (28/12/2026).
        self._held: dict[date, dict[str, Held]] = {}
        self._writes: dict[date, int] = {}  # lots écrits : une lecture en cours n'est pas gardée
        # Copie d'un calcul (``kept``) : relevés de chaque journée déjà lue ; None : tout relire.
        self._kept: dict[date, list[tuple[str, datetime, float]]] | None = None
        self.days_read = 0  # journées lues par la copie d'un calcul
        self.seconds_reading = 0.0  # temps passé à les lire

    def kept(self) -> "RawStores":
        """Copie pour un calcul : chaque journée n'y est lue qu'une fois, les lectures suivantes
        filtrent en mémoire ce qui a été lu (mêmes magasins, mêmes verrous).

        Un calcul relit sans cesse le brut d'hier et d'aujourd'hui, tous capteurs : pour chaque
        appareil, les cycles réels relisent tout depuis minuit, puis depuis la veille pour le
        compteur ; le plan du jour puis les données réelles le refont. Une quinzaine de lectures
        complètes, environ 10 s par calcul constatées le 08/12/2026 (82 capteurs). Copie à ne
        garder que le temps d'un calcul ; l'agrégation, qui relit le brut au fil des écritures,
        garde l'objet partagé."""
        found = copy.copy(self)
        found._kept = {}
        found.days_read = 0
        found.seconds_reading = 0.0
        return found

    def set_time_zone(self, time_zone: str) -> None:
        with self._lock:
            self.zone = ZoneInfo(time_zone)
            self._held.clear()  # les journées ne commencent plus à la même heure

    def day_of(self, moment: datetime) -> date:
        return moment.astimezone(self.zone).date()

    def days(self) -> list[date]:
        return sorted(date.fromisoformat(p.name) for p in self.root.iterdir() if p.is_dir())

    def store(self, day: date) -> pyoxigraph.Store:
        """Magasin d'une journée, sans le réserver : pour un seul fil (migration au démarrage).
        Les lectures et écritures de l'application passent par ``_using``."""
        with self._lock:
            store = self._opened(day)
            self._evict()
            return store

    def _opened(self, day: date) -> pyoxigraph.Store:
        """Magasin ouvert de ``day`` (le plus récemment servi) ; sous ``_lock``."""
        if day in self._open:
            self._open.move_to_end(day)
            return self._open[day]
        store = pyoxigraph.Store(str(self.root / day.isoformat()))
        self._open[day] = store
        return store

    def _evict(self) -> None:
        """Ferme les magasins les plus anciens au-delà de ``OPEN_STORES``, sauf ceux en cours
        d'utilisation : la limite peut être dépassée le temps qu'ils soient rendus ; sous
        ``_lock``."""
        for day_out in list(self._open):
            if len(self._open) <= OPEN_STORES:
                return
            if self._users.get(day_out):
                continue
            self._open.pop(day_out).flush()
            self._unflushed.pop(day_out, None)

    def _reserve(self, day: date, create: bool) -> pyoxigraph.Store | None:
        """Réserve le magasin de ``day`` (à rendre par ``_release``), après une suppression en
        cours de la même journée. Sans ``create``, ``None`` si la journée n'existe pas : une
        lecture ne recrée pas un dossier vide pour une journée tout juste supprimée."""
        with self._lock:
            while day in self._removing:
                self._released.wait()
            if not create and day not in self._open and not (self.root / day.isoformat()).is_dir():
                return None
            store = self._opened(day)
            self._users[day] = self._users.get(day, 0) + 1
            self._evict()
            return store

    def _release(self, day: date) -> None:
        with self._lock:
            self._users[day] -= 1
            if not self._users[day]:
                del self._users[day]
                self._released.notify_all()  # ``remove_day`` attend peut-être cette journée
            self._evict()

    @contextmanager
    def _using(self, day: date) -> Iterator[pyoxigraph.Store]:
        """Magasin réservé le temps du bloc (créé au besoin) : pas fermé par un autre fil qui en
        ouvre d'autres, ni supprimé par la conservation."""
        store = self._reserve(day, create=True)
        assert store is not None
        try:
            yield store
        finally:
            self._release(day)

    @contextmanager
    def _reading(self, day: date) -> Iterator[pyoxigraph.Store | None]:
        """Comme ``_using`` pour une lecture : ``None`` si la journée n'existe pas."""
        store = self._reserve(day, create=False)
        try:
            yield store
        finally:
            if store is not None:
                self._release(day)

    def write(self, readings: Iterable[Reading]) -> int:
        """Écrit un lot (une transaction par jour), ``flush`` selon le volume et le temps écoulé ;
        renvoie les relevés écrits."""
        by_day: dict[date, list[Reading]] = {}
        for reading in readings:
            by_day.setdefault(self.day_of(reading.time), []).append(reading)
        written = 0
        for day, batch in sorted(by_day.items()):
            lines = [reading_nquads(reading) for reading in batch]
            with self._using(day) as store:
                store.load("".join(lines).encode(), format=pyoxigraph.RdfFormat.N_QUADS)
                self._hold_written(day, batch)
                unflushed = self._unflushed.get(day, 0) + TRIPLES_PER_READING * len(lines)
                self._unflushed[day] = unflushed
                if unflushed >= FLUSH_TRIPLES:
                    store.flush()
                    self._unflushed[day] = 0
            written += len(lines)
        if self._clock() - self._flushed_at >= FLUSH_INTERVAL.total_seconds():
            self.flush()
        return written

    def _hold_written(self, day: date, batch: Iterable[Reading]) -> None:
        """Ajoute un lot écrit aux relevés gardés. Un relevé qui n'est pas après les autres (lot
        rejoué, historique repris) fait oublier son capteur : il sera relu."""
        with self._lock:
            self._writes[day] = self._writes.get(day, 0) + 1
            held = self._held.get(day)
            if not held:
                return
            for reading in batch:
                own = held.get(reading.sensor_iri)
                if own is None:
                    continue
                moment = _milliseconds(reading.time)
                if own.times and moment <= own.times[-1]:
                    del held[reading.sensor_iri]
                    continue
                own.times.append(moment)
                own.values.append(reading.value)

    def count(self, day: date) -> int:
        """Nombre d'observations d'une journée."""
        with self._reading(day) as store:
            if store is None:
                return 0
            solutions = store.query(
                f"SELECT (COUNT(?o) AS ?n) WHERE {{ ?o a <{SOSA}Observation> }}"
            )
            assert isinstance(solutions, pyoxigraph.QuerySolutions)
            for solution in solutions:
                return int(solution["n"].value)
        return 0

    def readings(self, start: datetime, end: datetime) -> list[tuple[str, datetime, float]]:
        """Relevés de ``[start, end)``, tous capteurs : (IRI du capteur, heure UTC, valeur)."""
        if self._kept is not None:
            return self._kept_readings(start, end)
        found: list[tuple[str, datetime, float]] = []
        first, last = self.day_of(start), self.day_of(end - timedelta(microseconds=1))
        bounds = (
            f'FILTER(?t >= "{_xsd_time(start)}"^^<{XSD}dateTime> && '
            f'?t < "{_xsd_time(end)}"^^<{XSD}dateTime>)'
        )
        for day in self.days():
            if not first <= day <= last:
                continue
            with self._reading(day) as store:
                if store is None:  # supprimée entre-temps (conservation)
                    continue
                solutions = store.query(
                    f"SELECT ?s ?t ?v WHERE {{ ?o <{SOSA}madeBySensor> ?s ; "
                    f"<{SOSA}resultTime> ?t ; <{SOSA}hasSimpleResult> ?v . {bounds} }}"
                )
                assert isinstance(solutions, pyoxigraph.QuerySolutions)
                for solution in solutions:
                    time = datetime.fromisoformat(solution["t"].value).astimezone(UTC)
                    found.append((solution["s"].value, time, float(solution["v"].value)))
        return found

    def readings_of(
        self, sensors: Iterable[str], start: datetime, end: datetime
    ) -> dict[str, list[tuple[datetime, float]]]:
        """Relevés de ``[start, end)`` de ces seuls capteurs (IRI), triés. Le magasin les trouve
        par leur capteur, sans parcourir la journée de toute la maison."""
        low, high = _milliseconds(start), _milliseconds(end)
        first, last = self.day_of(start), self.day_of(end - timedelta(microseconds=1))
        known = self.days()
        days = [day for day in known if first <= day <= last]
        recent = set(known[-HELD_DAYS:])
        found: dict[str, list[tuple[datetime, float]]] = {}
        for sensor in sensors:
            points: list[tuple[datetime, float]] = []
            for day in days:
                points += self._sensor_day(sensor, day, day in recent).between(low, high)
            found[sensor] = points
        with self._lock:
            for day in [day for day in self._held if day not in recent]:
                del self._held[day]
        return found

    def _sensor_day(self, sensor: str, day: date, hold: bool) -> Held:
        """Relevés d'un capteur sur une journée, triés ; ``hold`` : gardés pour la fois d'après."""
        with self._lock:
            own = self._held.get(day, {}).get(sensor)
            if own is not None:
                return Held.copied(own)
            writes = self._writes.get(day, 0)
        with self._reading(day) as store:
            if store is None:  # supprimée entre-temps (conservation)
                return Held()
            solutions = store.query(
                f"SELECT ?t ?v WHERE {{ ?o <{SOSA}madeBySensor> <{sensor}> ; "
                f"<{SOSA}resultTime> ?t ; <{SOSA}hasSimpleResult> ?v }}"
            )
            assert isinstance(solutions, pyoxigraph.QuerySolutions)
            read = Held(
                sorted(
                    (datetime.fromisoformat(solution["t"].value), float(solution["v"].value))
                    for solution in solutions
                )
            )
        with self._lock:
            # Un lot écrit pendant la lecture peut y manquer : elle sert, mais n'est pas gardée.
            if hold and day not in self._removing and self._writes.get(day, 0) == writes:
                self._held.setdefault(day, {})[sensor] = read
                return Held.copied(read)
        return read

    def _kept_readings(self, start: datetime, end: datetime) -> list[tuple[str, datetime, float]]:
        """``readings`` d'une copie de calcul : journées lues entières une fois, puis filtrées
        sur les bornes à la milliseconde, comme le filtre de la requête."""
        assert self._kept is not None
        low = datetime.fromisoformat(_xsd_time(start))
        high = datetime.fromisoformat(_xsd_time(end))
        first, last = self.day_of(start), self.day_of(end - timedelta(microseconds=1))
        found: list[tuple[str, datetime, float]] = []
        for day in self.days():
            if not first <= day <= last:
                continue
            if day not in self._kept:
                began = time.perf_counter()
                self._kept[day] = self._day_readings(day)
                self.seconds_reading += time.perf_counter() - began
                self.days_read += 1
            found.extend(r for r in self._kept[day] if low <= r[1] < high)
        return found

    def _day_readings(self, day: date) -> list[tuple[str, datetime, float]]:
        """Tous les relevés d'une journée."""
        with self._reading(day) as store:
            if store is None:  # supprimée entre-temps (conservation)
                return []
            solutions = store.query(
                f"SELECT ?s ?t ?v WHERE {{ ?o <{SOSA}madeBySensor> ?s ; "
                f"<{SOSA}resultTime> ?t ; <{SOSA}hasSimpleResult> ?v . }}"
            )
            assert isinstance(solutions, pyoxigraph.QuerySolutions)
            return [
                (
                    solution["s"].value,
                    datetime.fromisoformat(solution["t"].value).astimezone(UTC),
                    float(solution["v"].value),
                )
                for solution in solutions
            ]

    def counts_by_sensor(self, day: date) -> dict[str, int]:
        """Observations d'une journée par capteur (sans créer le magasin s'il n'existe pas)."""
        if day not in self.days():
            return {}
        with self._reading(day) as store:
            if store is None:
                return {}
            solutions = store.query(
                f"SELECT ?s (COUNT(?o) AS ?n) WHERE {{ ?o <{SOSA}madeBySensor> ?s }} GROUP BY ?s"
            )
            assert isinstance(solutions, pyoxigraph.QuerySolutions)
            return {solution["s"].value: int(solution["n"].value) for solution in solutions}

    def remove_day(self, day: date) -> None:
        """Supprime une journée : un dossier (utilisé par la conservation, lot 1.4). Attend que
        les fils qui s'en servent l'aient rendue ; ceux qui la demandent pendant la suppression
        attendent qu'elle soit finie."""
        with self._lock:
            self._removing.add(day)
        try:
            with self._lock:
                while self._users.get(day):
                    self._released.wait()
                store = self._open.pop(day, None)
                self._unflushed.pop(day, None)
                self._held.pop(day, None)
            if store is not None:
                store.flush()
                del store
            shutil.rmtree(self.root / day.isoformat(), ignore_errors=True)
        finally:
            with self._lock:
                self._removing.discard(day)
                self._released.notify_all()

    def flush(self) -> None:
        """Vide sur disque ce qui a été écrit depuis le dernier ``flush`` (arrêt, intervalle)."""
        for day, store in list(self._open.items()):
            if self._unflushed.get(day):
                store.flush()
            self._unflushed[day] = 0
        self._flushed_at = self._clock()
