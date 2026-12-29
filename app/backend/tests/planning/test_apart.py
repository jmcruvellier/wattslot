"""Calcul hors de la boucle de l'application : elle répond pendant qu'il lit l'historique."""

import asyncio
import threading
import time
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from tests.planning.test_assemble import TODAY, Reader, local
from tests.planning.test_runner import context, reader_with_history
from wattslot.aggregation import Aggregate
from wattslot.planning.apart import run_apart
from wattslot.planning.runner import Context, run
from wattslot.planning.store import PlanStore

NOW = local(TODAY, 9, 20)


class SlowReader(Reader):
    """Lecteur dont la première lecture attend : comme des semaines d'agrégats à froid."""

    def __init__(self, reader: Reader, seconds: float) -> None:
        self.__dict__.update(reader.__dict__)
        self.seconds = seconds
        self.threads: set[int] = set()
        self.reading = threading.Event()

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        self.threads.add(threading.get_ident())
        self.reading.set()
        if self.seconds:
            time.sleep(self.seconds)
            self.seconds = 0.0
        return super().read(entity_id, period, start, end)


async def longest_wait(work: "asyncio.Future[Any]") -> float:
    """Plus long moment où la boucle n'a pas rendu la main pendant ``work``."""
    worst, last = 0.0, time.perf_counter()
    while not work.done():
        await asyncio.sleep(0.01)
        moment = time.perf_counter()
        worst, last = max(worst, moment - last), moment
    return worst


def test_the_application_answers_while_the_history_is_read(tmp_path: Path) -> None:
    reader = SlowReader(reader_with_history(), 1.5)
    ctx = replace(context(tmp_path, reader), reader=reader)

    async def scenario() -> float:
        work = asyncio.ensure_future(run_apart(ctx, NOW, manual=True))
        worst = await longest_wait(work)
        assert (await work).errors == []
        return worst

    assert asyncio.run(scenario()) < 1.0
    assert threading.get_ident() not in reader.threads


def test_the_plan_is_the_one_of_the_same_run_on_the_loop(tmp_path: Path) -> None:
    def planned(name: str, apart: bool) -> Any:
        (tmp_path / name).mkdir()
        ctx = context(tmp_path / name, reader_with_history())
        asyncio.run((run_apart if apart else run)(ctx, NOW, manual=True))
        store = PlanStore(ctx.database)
        plans = [store.load(kind) for kind in ("today", "tomorrow")]
        return [plan.content["planning"] for plan in plans if plan is not None]

    here, apart = planned("here", False), planned("apart", True)
    assert len(here) == 2
    assert apart == here


def test_home_assistant_is_asked_from_the_loop_of_the_application(tmp_path: Path) -> None:
    ctx = context(tmp_path, reader_with_history())
    asked: list[asyncio.AbstractEventLoop] = []
    original = ctx.client.command

    async def watched(command: str, **params: Any) -> Any:
        asked.append(asyncio.get_running_loop())
        return await original(command, **params)

    ctx.client.command = watched  # type: ignore[method-assign]

    async def scenario() -> asyncio.AbstractEventLoop:
        await run_apart(ctx, NOW)
        return asyncio.get_running_loop()

    loop = asyncio.run(scenario())
    assert asked and all(found is loop for found in asked)


def test_an_error_reaches_the_caller(tmp_path: Path) -> None:
    ctx = context(tmp_path, reader_with_history())

    async def refused(command: str, **params: Any) -> Any:
        raise RuntimeError("Home Assistant non connecté")

    ctx.client.command = refused  # type: ignore[method-assign]
    with pytest.raises(Exception) as expected:
        asyncio.run(run(ctx, NOW))
    with pytest.raises(type(expected.value)) as found:
        asyncio.run(run_apart(ctx, NOW))
    assert str(found.value) == str(expected.value)


def test_cancelled_it_stops_before_the_caller_goes_on(tmp_path: Path) -> None:
    """Arrêt de l'application pendant un calcul : la base n'est pas fermée sous lui."""
    reader = SlowReader(reader_with_history(), 0.5)
    ctx: Context = replace(context(tmp_path, reader), reader=reader)

    async def scenario() -> None:
        work = asyncio.ensure_future(run_apart(ctx, NOW))
        await asyncio.to_thread(reader.reading.wait, 10)
        work.cancel()
        with pytest.raises(asyncio.CancelledError):
            await work
        assert reader.seconds == 0.0  # la lecture en cours est allée au bout

    asyncio.run(scenario())
    assert PlanStore(ctx.database).load("tomorrow") is None
