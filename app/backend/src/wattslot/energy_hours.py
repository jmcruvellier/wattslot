"""Énergie horaire des compteurs, pour les bilans de longue période.

``Aggregator.read`` lit cinq valeurs par heure ; un bilan n'a besoin que de l'énergie. Une année de
quarante compteurs prenait 40 s chez un utilisateur : la requête réduite à l'énergie est six fois
plus rapide, et un mois terminé n'est lu qu'une fois.

Un mois est gardé (un nombre de 8 octets par heure, environ 6 Ko par compteur et par mois) quand il
est fini depuis assez longtemps pour ne plus changer. Les corrections de la qualité des données sont
appliquées à chaque lecture, jamais gardées. La reprise de l'historique de Home Assistant, elle,
change des mois anciens : ``mark`` (date de reprise du compteur) écarte alors ce qui était gardé.
"""

import math
import threading
from array import array
from collections import OrderedDict
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

SETTLED = timedelta(days=4)  # au-delà de la reprise du brut (``aggregation.CATCH_UP_MAX``)
MAX_BLOCKS = 1200  # environ 7 Mo
HOUR_S = 3600

Read = Callable[[str, datetime, datetime], dict[datetime, float]]


class EnergyHours:
    """Mois terminés gardés en mémoire ; ``read`` lit les autres heures."""

    def __init__(self, read: Read) -> None:
        self._read = read
        self._blocks: OrderedDict[tuple[str, date], tuple[object, datetime, array[float]]] = (
            OrderedDict()
        )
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
            if finish <= settled:
                base, values = self._block(entity_id, first, begin, finish, (mark, zone.key))
                at = max(0, math.ceil((low - base).total_seconds() / HOUR_S))
                until = min(len(values), math.ceil((high - base).total_seconds() / HOUR_S))
                for index in range(at, until):
                    if not math.isnan(values[index]):
                        found[base + timedelta(hours=index)] = values[index]
            else:
                found.update(self._read(entity_id, low, high))
            low = high
        return found

    def _block(
        self, entity_id: str, month: date, begin: datetime, finish: datetime, mark: object
    ) -> tuple[datetime, "array[float]"]:
        key = (entity_id, month)
        with self._lock:
            kept = self._blocks.get(key)
            if kept is not None and kept[0] == mark:
                self._blocks.move_to_end(key)
                return kept[1], kept[2]
        count = round((finish - begin).total_seconds() / HOUR_S)
        values = array("d", [math.nan]) * count
        for moment, kwh in self._read(entity_id, begin, finish).items():
            index = round((moment - begin).total_seconds() / HOUR_S)
            if 0 <= index < count:
                values[index] = kwh
        with self._lock:
            self._blocks[key] = (mark, begin, values)
            while len(self._blocks) > MAX_BLOCKS:
                self._blocks.popitem(last=False)
        return begin, values
