"""Calcul demandé par une action, garanti par le serveur, et avancement de tout calcul (note 46).

Jusqu'au 01/01/2027, l'écran lançait lui-même le calcul après chaque changement : page fermée trop
tôt, il ne partait pas, et seul l'écran qui l'avait lancé savait qu'il tournait. Ici, un changement
qui compte pour le planning (``plan_changes.py``) avance une **révision** gardée en base, et une
boucle calcule jusqu'à ce que la dernière soit prise en compte, même après un redémarrage.

Chaque calcul, quelle que soit son origine (heure, bouton, action), passe par ``run()`` : il note la
révision lue au départ. Un changement arrivé pendant un calcul reste donc à prendre en compte, et
le calcul de l'heure suffit s'il est parti après lui.
"""

import asyncio
import contextlib
import json
import logging
import sqlite3
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel

from wattslot.planning.scheduler import CONNECTION, CONNECTION_RETRIES_S, lost_connection
from wattslot.planning.sources import ForecastUnavailable

logger = logging.getLogger(__name__)

KEY = "planning_revision"
# Changement resté en attente à l'arrêt : Home Assistant a le temps de se reconnecter.
READY_WITHIN_S = 120
READY_EVERY_S = 2


class Progress(BaseModel):
    """Ce que l'en-tête montre, relu toutes les quelques secondes."""

    # ``waiting`` : un changement attend son calcul (un autre travail finit d'abord).
    state: Literal["idle", "waiting", "running"] = "idle"
    # Change à chaque calcul fini, réussi ou non. Il part de l'heure du démarrage : un écran resté
    # ouvert pendant un redémarrage ne retombe pas sur le même nombre.
    runs: int = 0


def error_code(error: BaseException) -> str:
    if isinstance(error, ForecastUnavailable):
        return "no_forecast"
    if lost_connection(error) or (isinstance(error, HTTPException) and error.status_code == 503):
        return CONNECTION
    return "internal"


class Recalculation:
    def __init__(self, database: sqlite3.Connection) -> None:
        self._database = database
        row = database.execute("SELECT value FROM app_settings WHERE key = ?", (KEY,)).fetchone()
        kept = json.loads(row[0]) if row else {}
        self.wanted = int(kept.get("wanted", 0))  # dernier changement enregistré
        self.done = int(kept.get("done", 0))  # dernier changement pris en compte
        self.failed = 0  # dernier changement dont le calcul a échoué
        self.error: str | None = None  # dernier calcul échoué ; aucun après une réussite
        self._running = False
        self._runs = int(time.time())
        self._saving = asyncio.Lock()
        self._wake = asyncio.Event()
        self._finished = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    def progress(self) -> Progress:
        waiting = self.done < self.wanted and self.failed < self.wanted
        state: Literal["idle", "waiting", "running"] = (
            "running" if self._running else "waiting" if waiting else "idle"
        )
        return Progress(state=state, runs=self._runs)

    async def changed(self) -> None:
        """Un changement vient d'être enregistré : le planning doit en tenir compte. Rendu une fois
        la révision gardée, pour que la réponse de l'action vaille promesse de calcul."""
        self.wanted += 1
        if self._task is None:  # Home Assistant pas encore configuré : rien ne peut calculer
            self._fail(self.wanted, CONNECTION)
        self._wake.set()  # avant d'écrire : une requête coupée ici ne perd pas le calcul
        await self._save()

    @contextlib.asynccontextmanager
    async def run(self) -> AsyncIterator[None]:
        """Entoure un calcul, verrou déjà pris ; les réglages se lisent à l'intérieur."""
        seen = self.wanted
        self._running = True
        try:
            yield
        except Exception as error:
            self._end()
            self._fail(seen, error_code(error))
            raise
        except BaseException:  # arrêt de l'application : ni réussi, ni échoué
            self._end()
            raise
        # Rien entre la fin du calcul et sa prise en compte : l'en-tête ne repasse pas par
        # « en attente », et qui attendait relit déjà le nouveau plan.
        self.done = max(self.done, seen)
        self.error = None
        self._end()
        self._tell()
        await self._save()

    async def settled(self) -> str | None:
        """Attend que tout ce qui est enregistré soit pris en compte ; le code de l'erreur sinon."""
        target = self.wanted
        while self.done < target:
            if self.failed >= target:
                return self.error or "internal"
            await self._finished.wait()
        return None

    def start(self, calculate: Callable[[], Awaitable[object]], ready: Callable[[], bool]) -> None:
        self._task = asyncio.create_task(self._loop(calculate, ready))

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def _loop(
        self, calculate: Callable[[], Awaitable[object]], ready: Callable[[], bool]
    ) -> None:
        if self.done < self.wanted:
            for _ in range(READY_WITHIN_S // READY_EVERY_S):
                if ready():
                    break
                await asyncio.sleep(READY_EVERY_S)
            self._wake.set()
        while True:
            await self._wake.wait()
            self._wake.clear()
            await self._catch_up(calculate)

    async def _catch_up(self, calculate: Callable[[], Awaitable[object]]) -> None:
        """Calcule jusqu'au dernier changement. Un échec attend le calcul de l'heure, sauf une
        coupure de Home Assistant, réessayée comme le fait le planificateur."""
        delays = iter(CONNECTION_RETRIES_S)
        while self.done < self.wanted:
            before = self.done
            self._wake.clear()  # pris en charge ici ; un changement pendant ce calcul le rallume
            try:
                await calculate()
            except Exception as error:
                code = error_code(error)
                logger.warning("Calcul demandé par une action impossible", exc_info=True)
                delay = next(delays, None) if code == CONNECTION else None
                if delay is None:
                    return
                # Un nouveau changement n'attend pas la fin du délai.
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), delay)
            else:
                if self.done == before:
                    return

    def _end(self) -> None:
        self._running = False
        self._runs += 1

    def _fail(self, seen: int, code: str) -> None:
        self.failed = max(self.failed, seen)
        self.error = code
        self._tell()

    def _tell(self) -> None:
        self._finished.set()
        self._finished = asyncio.Event()

    async def _save(self) -> None:
        async with self._saving:  # l'une après l'autre : la dernière écrite est la plus récente
            value = json.dumps({"wanted": self.wanted, "done": self.done})
            try:
                await asyncio.to_thread(self._write, value)
            except sqlite3.Error:
                logger.exception("Révision du planning non gardée")

    def _write(self, value: str) -> None:
        with self._database:
            self._database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (KEY, value),
            )
