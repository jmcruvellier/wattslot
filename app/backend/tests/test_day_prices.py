"""Prix d'un jour notés quand ils viennent de Home Assistant (day_prices)."""

from datetime import date
from pathlib import Path

from wattslot.day_prices import record_prices, recorded_prices
from wattslot.storage.database import open_database
from wattslot.tariff import NO_CONTEXT, Tariff, TariffContext, TariffKind

DAY = date(2026, 6, 10)
DYNAMIC = Tariff(kind=TariffKind.DYNAMIC, base_eur_kwh=0.25, price_entity="sensor.price")


def context(price: float) -> TariffContext:
    return TariffContext(prices={DAY: dict.fromkeys(range(24), price)})


def test_prices_of_home_assistant_are_kept_and_updated(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    record_prices(database, DAY, DYNAMIC, context(0.12))
    record_prices(database, DAY, DYNAMIC, context(0.15))

    bought, sold = recorded_prices(database)[DAY]
    assert bought == dict.fromkeys(range(24), 0.15)
    assert sold == dict.fromkeys(range(24), 0.0)


def test_nothing_is_noted_without_a_known_price(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    record_prices(database, DAY, DYNAMIC, NO_CONTEXT)
    record_prices(database, date(2026, 6, 11), DYNAMIC, context(0.12))
    # Tarif saisi : il se recalcule, rien à garder.
    record_prices(database, DAY, Tariff(base_eur_kwh=0.25), context(0.12))

    assert recorded_prices(database) == {}
