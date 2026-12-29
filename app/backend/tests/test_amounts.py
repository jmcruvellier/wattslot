"""Montants écrits par le serveur : la règle de l'interface (``i18n/money.test.ts``)."""

import pytest

from wattslot import currency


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
    assert said(0.4, "fr", "HUF") == "< 1 Ft"
    assert said(0.2, "fr", "EUR", signed=True) == "+0,20 €"
    assert said(0, "fr", "EUR", signed=True) == "0,00 €"
    assert said(0.004, "fr", "EUR", signed=True) == "< 0,01 €"


def test_a_price_is_not_an_amount() -> None:
    assert currency.per_kwh(0.0042, "fr", "EUR").replace("\u00a0", " ") == "0,004 €/kWh"
