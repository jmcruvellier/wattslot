"""Énergie horaire des compteurs, pour les bilans de longue période.

``Aggregator.read`` lit cinq valeurs par heure ; un bilan n'a besoin que de l'énergie. Une année de
quarante compteurs prenait 40 s chez un utilisateur : la requête réduite à l'énergie est six fois
plus rapide, et un mois terminé n'est lu qu'une fois.

Un mois est gardé (un nombre de 8 octets par heure, environ 6 Ko par compteur et par mois) quand il
est fini depuis assez longtemps pour ne plus changer. Du mois en cours, les jours déjà établis sont
gardés de même et complétés chaque jour : relire tout le mois de chaque compteur pour le bilan d'un
seul jour prenait 2 s le 28 du mois (28/12/2026). Les corrections de la qualité des données sont
appliquées à chaque lecture, jamais gardées. ``Saved`` garde les mêmes mois dans la base de
l'application (environ 6 Ko chacun, écrits une fois par jour pour le mois en cours) : après un
redémarrage, ils ne sont pas relus dans le graphe. La reprise de l'historique de Home Assistant,
elle, change des mois anciens : ``mark`` (date de reprise du compteur) écarte alors ce qui était
gardé.
"""

import logging
import math
import sqlite3
import sys
import threading
from array import array
from collections import OrderedDict
from collections.abc import Callable, Mapping
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

SETTLED = timedelta(days=4)  # au-delà de la reprise du brut (``aggregation.CATCH_UP_MAX``)
MAX_BLOCKS = 1200  # environ 7 Mo
MAX_MONTHS = 40
HOUR_S = 3600

logger = logging.getLogger(__name__)

Read = Callable[[str, datetime, datetime], dict[datetime, float]]


class Saved:
    """Mois gardés dans la base. Une erreur n'empêche aucun bilan : le graphe fait foi."""

    def __init__(self, database: sqlite3.Connection) -> None:
        self._database = database

    def load(self, entity_id: str, month: date, mark: str) -> "array[float] | None":
        try:
            row = self._database.execute(
                "SELECT hours FROM energy_months WHERE entity_id = ? AND month = ? AND mark = ?",
                (entity_id, month.isoformat(), mark),
            ).fetchone()
        except sqlite3.Error:
            logger.exception("Énergie horaire gardée illisible")
            return None
        if row is None:
            return None
        values = array("d")
        values.frombytes(row[0])
        if sys.byteorder == "big":
            values.byteswap()
        return values

    def save(self, entity_id: str, month: date, mark: str, values: "array[float]") -> None:
        if sys.byteorder == "big":
            values = values[:]
            values.byteswap()
        try:
            with self._database:
                self._database.execute(
                    "INSERT OR REPLACE INTO energy_months VALUES (?, ?, ?, ?)",
                    (entity_id, month.isoformat(), mark, values.tobytes()),
                )
        except sqlite3.Error:
            logger.exception("Énergie horaire impossible à garder")

    def marks(self) -> dict[tuple[str, date], str]:
        try:
            rows = self._database.execute("SELECT entity_id, month, mark FROM energy_months")
            return {(entity, date.fromisoformat(month)): mark for entity, month, mark in rows}
        except sqlite3.Error:
            logger.exception("Énergie horaire gardée illisible")
            return {}

    def forget(self, entity_id: str, since: date) -> None:
        try:
            with self._database:
                self._database.execute(
                    "DELETE FROM energy_months WHERE entity_id = ? AND month >= ?",
                    (entity_id, since.isoformat()),
                )
        except sqlite3.Error:
            logger.exception("Énergie horaire gardée impossible à oublier")


class EnergyHours:
    """Jours établis gardés en mémoire ; ``read`` lit les autres heures."""

    def __init__(self, read: Read, saved: Saved | None = None) -> None:
        self._read = read
        self._saved = saved
        # Débuts d'heure de chaque mois, partagés par tous les compteurs : les recréer (et les
        # hacher) pour chacun prenait plus de temps que tout le reste d'un bilan annuel.
        self._moments: dict[datetime, list[datetime]] = {}
        self._blocks: OrderedDict[tuple[str, date], tuple[object, array[float]]] = OrderedDict()
        self._lock = threading.Lock()

    def of(
        self,
        entity_id: str,
        start: datetime,
        end: datetime,
        zone: ZoneInfo,
        mark: object,
        now: datetime | None = None,
    ) -> dict[datetime, float]:
        """Énergie (kWh) par début d'heure, en UTC, sur ``[start, end)``."""
        settled = (now or datetime.now(UTC)) - SETTLED
        found: dict[datetime, float] = {}
        low, stop = start.astimezone(UTC), end.astimezone(UTC)
        while low < stop:
            first = low.astimezone(zone).date().replace(day=1)
            following = (first + timedelta(days=32)).replace(day=1)
            begin = datetime.combine(first, time(), zone).astimezone(UTC)
            finish = datetime.combine(following, time(), zone).astimezone(UTC)
            high = min(stop, finish)
            # Fin des jours établis de ce mois : le mois entier, ou jusqu'à un minuit passé.
            kept = finish
            if finish > settled:
                day = settled.astimezone(zone).date()
                kept = min(finish, datetime.combine(day, time(), zone).astimezone(UTC))
            if low < kept:
                block = self._block(entity_id, first, begin, kept, (mark, zone.key))
                at = max(0, math.ceil((low - begin).total_seconds() / HOUR_S))
                until = math.ceil((min(high, kept) - begin).total_seconds() / HOUR_S)
                until = min(until, len(block))
                moments = self._starts(begin)
                for moment, kwh in zip(moments[at:until], block[at:until], strict=True):
                    if kwh == kwh:  # ``nan`` : pas de mesure
                        found[moment] = kwh
            if high > kept:
                found.update(self._read(entity_id, max(low, kept), high))
            low = high
        return found

    def forget(self, entity_id: str, since: datetime, zone: ZoneInfo, now: datetime) -> None:
        """Des heures d'un jour déjà établi viennent d'être écrites : ces mois seront relus."""
        if since >= now - SETTLED - timedelta(days=1):
            return
        first = since.astimezone(zone).date().replace(day=1)
        with self._lock:
            for key in [k for k in self._blocks if k[0] == entity_id and k[1] >= first]:
                del self._blocks[key]
        if self._saved is not None:
            self._saved.forget(entity_id, first)

    def progress(
        self,
        marks: Mapping[str, object],
        first: date,
        last: date,
        zone: ZoneInfo,
        now: datetime | None = None,
    ) -> tuple[int, int]:
        """(mois gardés, à garder) de ces compteurs, de ``first`` à ``last`` : mois établis en
        entier seulement, les autres étant toujours relus en partie."""
        settled = ((now or datetime.now(UTC)) - SETTLED).astimezone(zone).date()
        wanted, month = [], first.replace(day=1)
        while month <= last:
            following = (month + timedelta(days=32)).replace(day=1)
            if following <= settled:
                wanted.append(month)
            month = following
        saved = self._saved.marks() if self._saved is not None else {}
        with self._lock:
            held = {key: kept[0] for key, kept in self._blocks.items()}
        done = 0
        for entity_id, own in marks.items():
            mark = (own, zone.key)
            for month in wanted:
                key = (entity_id, month)
                done += held.get(key) == mark or saved.get(key) == repr(mark)
        return done, len(marks) * len(wanted)

    def _starts(self, begin: datetime) -> list[datetime]:
        found = self._moments.get(begin)
        if found is None:
            if len(self._moments) >= MAX_MONTHS:
                self._moments.clear()
            found = [begin + timedelta(hours=index) for index in range(31 * 24 + 1)]
            self._moments[begin] = found
        return found

    def _block(
        self, entity_id: str, month: date, begin: datetime, finish: datetime, mark: object
    ) -> "array[float]":
        """Heures de ``[begin, finish)`` ; seules celles qui manquent encore sont lues."""
        key = (entity_id, month)
        count = round((finish - begin).total_seconds() / HOUR_S)
        with self._lock:
            kept = self._blocks.get(key)
            known = kept[1] if kept is not None and kept[0] == mark else array("d")
            if known and len(known) >= count:
                self._blocks.move_to_end(key)
                return known
        if not known and self._saved is not None:
            known = self._saved.load(entity_id, month, repr(mark)) or known
        if len(known) >= count:
            self._keep(key, mark, known)
            return known
        since = begin + timedelta(hours=len(known))
        values = known + array("d", [math.nan]) * (count - len(known))
        for moment, kwh in self._read(entity_id, since, finish).items():
            index = round((moment - begin).total_seconds() / HOUR_S)
            if 0 <= index < count:
                values[index] = kwh
        self._keep(key, mark, values)
        if self._saved is not None:
            self._saved.save(entity_id, month, repr(mark), values)
        return values

    def _keep(self, key: tuple[str, date], mark: object, values: "array[float]") -> None:
        with self._lock:
            self._blocks[key] = (mark, values)
            self._blocks.move_to_end(key)
            while len(self._blocks) > MAX_BLOCKS:
                self._blocks.popitem(last=False)
