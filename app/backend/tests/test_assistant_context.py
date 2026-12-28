"""Contexte d'écran joint à une question du volet Assistant."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot.assistant import context
from wattslot.assistant.chat import ChatMessage, ChatReply, send
from wattslot.assistant.context import ScreenContext
from wattslot.house_history import Balance, CycleRecord, Usual
from wattslot.languages import LANGUAGES
from wattslot.main import create_app


def test_a_balance_gives_only_what_is_known() -> None:
    balance = Balance(hours=20, hours_missing=4, consumption_kwh=12.3, import_kwh=0.0)

    found = context.balance_facts(balance, "fr")

    # Zéro mesuré est dit ; une énergie inconnue ne l'est pas, ni remplacée par zéro.
    assert found == [
        "consommation 12,30\u00a0kWh",
        "acheté au réseau 0,00\u00a0kWh",
        "4 h sans mesure, absentes de ces totaux",
    ]
    assert context.balance_facts(Balance(hours=0), "fr") == []


def test_a_rebuilt_cycle_has_no_duration_and_no_power() -> None:
    moment = datetime(2026, 10, 3, 12, tzinfo=UTC)
    cycle = CycleRecord(
        start=moment,
        end=moment + timedelta(hours=7),
        minutes=420,
        energy_kwh=2.06,
        mean_w=294,
        hourly=True,
    )
    text = " ; ".join(context._cycle(cycle, SimpleNamespace(usual=None), "fr"))
    assert "2,06" in text and "reconstitué" in text and "pas mesuré" in text
    assert "294 W" not in text and "7 h" not in text


def test_a_cycle_comes_with_what_is_usual() -> None:
    start = datetime(2026, 6, 9, 13, tzinfo=UTC)
    cycle = CycleRecord(
        start=start, end=start, minutes=250, energy_kwh=2.3, mean_w=552, unusual="duration"
    )
    usual = Usual(cycles=21, minutes=120, energy_kwh=1.09, mean_w=547, low_w=[], high_w=[])

    text = " ; ".join(context._cycle(cycle, SimpleNamespace(usual=usual), "fr"))

    assert "durée 4 h 10" in text and "552 W" in text
    assert "d'habitude, sur 21 cycles : 2 h" in text
    assert "durée inhabituelle" in text


@pytest.mark.parametrize("lang", LANGUAGES)
def test_a_screen_without_figures_leaves_them_to_the_tools(tmp_path: Path, lang: str) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app):
        text = asyncio.run(context.describe(app.state, ScreenContext(screen="week"), lang))
        # Un repère incomplet n'invente pas d'écran.
        nothing = asyncio.run(context.describe(app.state, ScreenContext(screen="day"), lang))
    assert text and "{" not in text
    assert nothing is None


def test_an_agent_of_home_assistant_reads_the_screen_before_the_question() -> None:
    sent: list[dict[str, object]] = []

    class Client:
        async def command(self, kind: str, **params: object) -> dict[str, object]:
            sent.append(params)
            return {"conversation_id": "c1", "response": {"speech": {"plain": {"speech": "Oui"}}}}

    reply = asyncio.run(send(Client(), ChatMessage(text="Normal ?"), "À l'écran : X."))  # type: ignore[arg-type]

    assert reply == ChatReply(text="Oui", conversation_id="c1")
    assert sent[0]["text"] == "À l'écran : X.\n\nNormal ?"


def test_the_page_sends_references_only() -> None:
    message = ChatMessage.model_validate(
        {"text": "?", "context": {"screen": "period", "day": "2026-06-01", "period": "month"}}
    )
    assert message.context is not None and message.context.day == date(2026, 6, 1)
