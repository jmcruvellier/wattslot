"""Montants écrits par le serveur : la règle de l'interface (``i18n/money.test.ts``)."""

import json
from pathlib import Path

import pytest

from wattslot import currency, notification_events
from wattslot.planning.warning_texts import warning_text


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (0, "0,00 €"),
        (-0.0, "0,00 €"),
        (1e-15, "0,00 €"),
        (0.0004, "< 0,01 €"),
        (0.006, "< 0,01 €"),
        (0.01, "0,01 €"),
        (0.015, "0,02 €"),
        (1.005, "1,01 €"),
        (-0.004, "> \u22120,01 €"),
        (-0.2, "\u22120,20 €"),
    ],
)
def test_amount_reads_like_the_screen(value: float, text: str) -> None:
    assert currency.amount(value, "fr", "EUR").replace("\u00a0", " ") == text


def test_amount_follows_the_language_and_the_smallest_unit() -> None:
    def said(value: float, lang: str, code: str, signed: bool = False) -> str:
        return currency.amount(value, lang, code, signed=signed).replace("\u00a0", " ")

    assert said(0.004, "en", "USD") == "< $0.01"
    assert said(-1.5, "en", "USD") == "\u2212$1.50"
    assert said(0.4, "fr", "HUF") == "< 1 HUF"
    assert said(0.2, "fr", "EUR", signed=True) == "+0,20 €"
    assert said(0, "fr", "EUR", signed=True) == "0,00 €"
    assert said(0.004, "fr", "EUR", signed=True) == "< 0,01 €"


def test_a_price_is_not_an_amount() -> None:
    assert currency.per_kwh(0.0042, "fr", "EUR").replace("\u00a0", " ") == "0,004 €/kWh"


def test_the_symbol_and_the_thousands_are_those_of_the_screen() -> None:
    def said(lang: str, value: float = 1234.5) -> str:
        text = currency.amount(value, lang, "EUR", signed=True)
        return text.replace("\u00a0", " ").replace("\u202f", " ")

    assert [said(lang) for lang in ("fr", "en", "de", "nl", "es", "it")] == [
        "+1 234,50 €",
        "+€1,234.50",
        "+1.234,50 €",
        "€ +1.234,50",
        "+1234,50 €",
        "+1234,50 €",
    ]
    assert said("es", 12345.675) == "+12.345,68 €"
    assert said("nl", 0.004) == "< € 0,01"


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (None, "coût inconnu"),
        (0.0, "sans surcoût"),
        (0.004, "moins de 0,01 € de plus"),
        (-0.004, "moins de 0,01 € d'économie"),
        (0.13, "environ 0,13 € de plus"),
        (-0.13, "environ 0,13 € d'économie"),
    ],
)
def test_the_cost_of_a_full_charge(value: float | None, text: str) -> None:
    assert notification_events._cost(value, "fr").replace("\u00a0", " ") == text


def test_a_postponement_under_a_cent_is_not_free() -> None:
    params = {"equipement": "Lave-linge", "jour": "2026-10-13", "cout_jour": 0.004, "cout_auj": 0}
    text = warning_text({"code": "tache_reportee_cout", "params": params}, "fr")
    assert ": < 0,01 € ce jour-là, contre 0,00 €" in text.replace("\u00a0", " ")


def test_the_server_writes_the_amounts_of_the_shared_table() -> None:
    """La même table est relue par l'interface : les deux écrivent les mêmes montants."""
    table = Path(__file__).parents[2] / "frontend" / "src" / "i18n" / "amounts.json"
    for lang, code, value, signed, text in json.loads(table.read_text(encoding="utf-8")):
        assert currency.amount(value, lang, code, signed=signed) == text
