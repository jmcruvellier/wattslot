"""Calcul demandé par une action, garanti par le serveur, et avancement de tout calcul (note 46).

Jusqu'au 01/01/2027, l'écran lançait lui-même le calcul après chaque changement : page fermée trop
tôt, il ne partait pas, et seul l'écran qui l'avait lancé savait qu'il tournait. Ici, un changement
qui compte pour le planning (``plan_changes.py``) avance une **révision** gardée en base, et une
boucle calcule jusqu'à ce que la dernière soit prise en compte, même après un redémarrage.

Chaque calcul, quelle que soit son origine (heure, bouton, action), passe par ``run()`` : il note la
révision lue au départ. Un changement arrivé pendant un calcul reste donc à prendre en compte, et
le calcul de l'heure suffit s'il est parti après lui.

Les demandes se font souvent à plusieurs : celles-là sont **regroupées** (``grouped``). Le calcul
part quand l'utilisateur quitte l'écran ou le demande (``release``), après ``PAUSE_S`` sans geste,
et au plus tard ``LIMIT_S`` après la première. Tout autre calcul les prend en compte en passant.
Ce que les demandes sont devenues (placées ou sans créneau) est gardé jusqu'à ce qu'on l'ouvre.
"""

import asyncio
import contextlib
import json
import logging
import sqlite3
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Iterable
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel

from wattslot.planning.scheduler import CONNECTION, CONNECTION_RETRIES_S, lost_connection
from wattslot.planning.sources import ForecastUnavailable
from wattslot.user_requests import Outcome

logger = logging.getLogger(__name__)

KEY = "planning_revision"
# Changement resté en attente à l'arrêt : Home Assistant a le temps de se reconnecter.
READY_WITHIN_S = 120
READY_EVERY_S = 2
PAUSE_S = 120.0  # on planifie à son rythme : un lave-vaisselle, puis un sèche-linge
LIMIT_S = 600.0


State = Literal["idle", "planned", "waiting", "running", "failed"]


class Progress(BaseModel):
    """Ce que l'en-tête montre, relu toutes les quelques secondes."""

    # ``planned`` : des changements regroupés attendent la fin de la planification ; ``waiting`` :
    # un changement attend son calcul (un autre travail finit d'abord) ; ``failed`` : des
    # changements enregistrés que le dernier calcul n'a pas pu prendre en compte.
    state: State = "idle"
    # Change à chaque calcul fini, réussi ou non. Il part de l'heure du démarrage : un écran resté
    # ouvert pendant un redémarrage ne retombe pas sur le même nombre.
    runs: int = 0
    asked: list[int] = []  # demandes faites ou modifiées, pas encore calculées
    placed: list[int] = []  # calculées, et pas encore regardées
    unplaced: list[int] = []  # … sans créneau


Judge = Callable[[Collection[int]], Outcome]


def error_code(error: BaseException) -> str:
    if isinstance(error, ForecastUnavailable):
        return "no_forecast"
    if lost_connection(error) or (isinstance(error, HTTPException) and error.status_code == 503):
        return CONNECTION
    return "internal"


class Recalculation:
    def __init__(self, database: sqlite3.Connection, judge: Judge | None = None) -> None:
        self._database = database
        self._judge = judge
        row = database.execute("SELECT value FROM app_settings WHERE key = ?", (KEY,)).fetchone()
        kept = json.loads(row[0]) if row else {}
        self.wanted = int(kept.get("wanted", 0))  # dernier changement enregistré
        self.done = int(kept.get("done", 0))  # dernier changement pris en compte
        # Dernier changement à calculer sans attendre ; ceux d'après sont regroupés. Resté en
        # attente à l'arrêt, tout se calcule au démarrage.
        self.urgent = self.wanted
        self.failed = 0  # dernier changement dont le calcul a échoué
        # Demandes à calculer, et la révision de leur dernier changement.
        self._asked = {int(key): int(seen) for key, seen in kept.get("asked", {}).items()}
        self._outcome = Outcome(**kept.get("outcome", {}))
        self._due: float | None = None  # échéance du calcul regroupé (``time.monotonic``)
        self._limit = 0.0
        self.error: str | None = None  # dernier calcul échoué ; aucun après une réussite
        self._running = False
        self._runs = int(time.time())
        # Calcul (``runs``) qui a donné à chacune ce résultat ; au démarrage, aucun écran ne l'a lu.
        known = (*self._outcome.placed, *self._outcome.unplaced)
        self._since = dict.fromkeys(known, self._runs)
        self._saving = asyncio.Lock()
        self._wake = asyncio.Event()
        self._finished = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        self._loop_of: asyncio.AbstractEventLoop | None = None

    def progress(self) -> Progress:
        return Progress(
            state=self._state(),
            runs=self._runs,
            asked=sorted(self._asked),
            placed=self._outcome.placed,
            unplaced=self._outcome.unplaced,
        )

    def _state(self) -> State:
        if self._running:
            return "running"
        if self.done < self.urgent and self.failed < self.urgent:
            return "waiting"
        if self._due is not None:
            return "planned"
        return "failed" if self.done < self.wanted else "idle"

    async def changed(
        self,
        grouped: bool = False,
        asked: Iterable[int] = (),
        dropped: Iterable[int] = (),
    ) -> None:
        """Un changement vient d'être enregistré : le planning doit en tenir compte. Rendu une fois
        la révision gardée, pour que la réponse de l'action vaille promesse de calcul.
        ``asked`` : les demandes dont on dira ce qu'elles sont devenues ; ``dropped`` : celles
        dont il n'y a plus rien à dire."""
        self.wanted += 1
        for request in (*asked, *dropped):
            self._asked.pop(request, None)
            self._forget(request)
        self._asked.update(dict.fromkeys(asked, self.wanted))
        if grouped:
            now = time.monotonic()
            if self._due is None:
                self._limit = now + LIMIT_S
            self._due = min(now + PAUSE_S, self._limit)
        else:
            self._urge()
        if self._task is None:  # Home Assistant pas encore configuré : rien ne peut calculer
            self._urge()
            self._fail(self.wanted, CONNECTION)
        self._wake.set()  # avant d'écrire : une requête coupée ici ne perd pas le calcul
        await self._save()

    def changed_from(self, request: int) -> None:
        """Demande faite hors d'une route (assistant) : calculée aussitôt, d'où qu'on l'appelle."""
        if self._loop_of is not None:
            asyncio.run_coroutine_threadsafe(self.changed(asked=[request]), self._loop_of)

    def _urge(self) -> None:
        self.urgent = self.wanted
        self._due = None

    def _forget(self, request: int) -> None:
        self._outcome = Outcome(
            placed=[one for one in self._outcome.placed if one != request],
            unplaced=[one for one in self._outcome.unplaced if one != request],
        )

    def keep(self) -> None:
        """Encore un geste dans l'écran : la pause recommence, sans dépasser la limite."""
        if self._due is not None:
            self._due = min(time.monotonic() + PAUSE_S, self._limit)
            self._wake.set()

    def release(self) -> None:
        """Fin de la planification, « Calculer maintenant » ou « Réessayer » : le calcul part, même
        après un échec. Sans changement à prendre en compte, rien."""
        if self.done < self.wanted:
            self._urge()
            if self._task is not None:
                self.failed = min(self.failed, self.done)
            self._wake.set()

    async def seen(self, requests: Iterable[int], runs: int | None = None) -> None:
        """Ce résultat a été ouvert : plus aucun écran ne l'annonce. ``runs`` : le calcul que
        montrait l'écran ; un résultat changé depuis reste à annoncer."""
        for request in requests:
            if runs is None or runs >= self._since.get(request, 0):
                self._forget(request)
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
            self._covered(seen)
            self._fail(seen, error_code(error))
            raise
        except BaseException:  # arrêt de l'application : ni réussi, ni échoué
            self._end()
            raise
        # Rien entre la fin du calcul et sa prise en compte : l'en-tête ne repasse pas par
        # « en attente », et qui attendait relit déjà le nouveau plan.
        await self._judged(seen)
        self.done = max(self.done, seen)
        self.error = None
        self._covered(seen)
        self._end()
        self._tell()
        await self._save()

    def _covered(self, seen: int) -> None:
        """Ce calcul, réussi ou non, a pris tout ce qui attendait : plus rien à regrouper."""
        if seen >= self.wanted:
            self._due = None

    async def _judged(self, seen: int) -> None:
        """Ce que les demandes calculées sont devenues ; celles d'un calcul d'avant, pas encore
        regardées, sont relues aussi : leur place a pu changer."""
        ready = {request for request, revision in self._asked.items() if revision <= seen}
        ready |= {*self._outcome.placed, *self._outcome.unplaced}
        if not ready:
            return
        try:
            found = await asyncio.to_thread(self._judge, ready) if self._judge else Outcome()
        except Exception:  # le calcul suivant les relira
            logger.exception("Résultat des demandes illisible")
            return
        # Changée, annulée ou regardée pendant cette lecture : ce résultat-là ne vaut plus.
        before = self._outcome
        known = {*before.placed, *before.unplaced}
        known |= {request for request, revision in self._asked.items() if revision <= seen}
        self._asked = {one: revision for one, revision in self._asked.items() if revision > seen}
        self._outcome = Outcome(
            placed=[one for one in found.placed if one in known],
            unplaced=[one for one in found.unplaced if one in known],
        )
        for now, then in (
            (self._outcome.placed, before.placed),
            (self._outcome.unplaced, before.unplaced),
        ):
            self._since.update(dict.fromkeys(set(now) - set(then), self._runs + 1))

    async def settled(self) -> str | None:
        """Attend que tout ce qui se calcule sans attendre soit pris en compte ; le code de
        l'erreur sinon. Des demandes regroupées ne retiennent personne."""
        target = self.urgent
        while self.done < target:
            if self.failed >= target:
                return self.error or "internal"
            await self._finished.wait()
        return None

    def start(self, calculate: Callable[[], Awaitable[object]], ready: Callable[[], bool]) -> None:
        self._loop_of = asyncio.get_running_loop()
        self._task = asyncio.create_task(self._loop(calculate, ready))

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = self._loop_of = None

    async def _loop(
        self, calculate: Callable[[], Awaitable[object]], ready: Callable[[], bool]
    ) -> None:
        if self.done < self.wanted:
            for _ in range(READY_WITHIN_S // READY_EVERY_S):
                if ready():
                    break
                await asyncio.sleep(READY_EVERY_S)
        while True:
            # Un échec attend un nouveau changement, « Réessayer » ou le calcul de l'heure.
            if self.done < self.urgent and self.failed < self.urgent:
                await self._catch_up(calculate)
            left = None if self._due is None else max(0.0, self._due - time.monotonic())
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._wake.wait(), left)
            self._wake.clear()
            if self._due is not None and time.monotonic() >= self._due:
                self._urge()

    async def _catch_up(self, calculate: Callable[[], Awaitable[object]]) -> None:
        """Calcule jusqu'au dernier changement. Un échec attend le calcul de l'heure, sauf une
        coupure de Home Assistant, réessayée comme le fait le planificateur."""
        delays = iter(CONNECTION_RETRIES_S)
        while self.done < self.urgent:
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
            value = json.dumps(
                {
                    "wanted": self.wanted,
                    "done": self.done,
                    "asked": self._asked,
                    "outcome": self._outcome.model_dump(),
                }
            )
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
