"""Calcul du plan hors de la boucle qui répond aux écrans.

``runner.run`` ne confiait que le moteur à un fil : ses lectures de l'historique (des semaines
d'agrégats, relues à chaque calcul) tenaient la boucle, et plus aucune route ne répondait. Mesuré
le 29/12/2026, au premier calcul après un redémarrage : 26 s sans réponse, pour 1,3 s de moteur ;
« Fait » cliqué, sa demande restait « en marche » jusqu'à la fin du calcul.

Le calcul entier tourne ici dans un fil, avec sa propre boucle. Ses échanges avec Home Assistant
restent sur celle de l'application, où vit la connexion (``LoopClient``). La base ouvre une
connexion par fil, et le brut et les agrégats sont déjà lus depuis d'autres fils par les routes.
"""

import asyncio
import threading
from contextlib import suppress
from dataclasses import replace
from datetime import date, datetime
from typing import Any, cast

from wattslot.home_assistant import HomeAssistantClient
from wattslot.planning.announced import ChangeOf, Hourly
from wattslot.planning.runner import Context, RunReport, run


class LoopClient:
    """Client de Home Assistant vu d'un autre fil : ses commandes partent de la boucle de
    l'application ; le reste (état, photographie de la maison…) se lit directement."""

    def __init__(self, client: HomeAssistantClient, loop: asyncio.AbstractEventLoop) -> None:
        self._client = client
        self._loop = loop

    async def command(self, command: str, **params: Any) -> Any:
        sent = asyncio.run_coroutine_threadsafe(self._client.command(command, **params), self._loop)
        return await asyncio.wrap_future(sent)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._client, name)


def _from(loop: asyncio.AbstractEventLoop, ask: ChangeOf | None) -> ChangeOf | None:
    """Les annonces du jour se lisent comme les écrans : depuis la boucle de l'application."""
    if ask is None:
        return None

    async def asked(day: date) -> Hourly:
        async def answer() -> Hourly:
            return await ask(day)

        return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(answer(), loop))

    return asked


async def run_apart(ctx: Context, now: datetime, manual: bool = False) -> RunReport:
    """``run`` dans un fil. Annulé (arrêt de l'application), il s'arrête à sa prochaine attente,
    et on attend qu'il l'ait fait : la base et les magasins ne sont pas fermés sous lui."""
    client = cast(HomeAssistantClient, LoopClient(ctx.client, asyncio.get_running_loop()))
    apart = replace(ctx, client=client, change_of=_from(asyncio.get_running_loop(), ctx.change_of))
    started: list[tuple[asyncio.AbstractEventLoop, asyncio.Task[Any]]] = []
    stopped = threading.Event()

    async def computed() -> RunReport:
        task = asyncio.current_task()
        assert task is not None
        started.append((asyncio.get_running_loop(), task))
        if stopped.is_set():  # annulé avant même d'avoir commencé
            raise asyncio.CancelledError
        return await run(apart, now, manual)

    work = asyncio.ensure_future(asyncio.to_thread(lambda: asyncio.run(computed())))
    try:
        return await asyncio.shield(work)
    except asyncio.CancelledError:
        stopped.set()
        for loop, task in started:
            with suppress(RuntimeError):  # calcul fini entre-temps : sa boucle est fermée
                loop.call_soon_threadsafe(task.cancel)
        await asyncio.wait([work])
        if not work.cancelled():
            work.exception()  # lue : son échec n'intéresse plus personne
        raise
