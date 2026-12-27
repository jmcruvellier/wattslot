"""Prix de chaque jour, notés au calcul quand ils viennent de Home Assistant.

La couleur du jour (Tempo, EJP), un prix dynamique ou un prix fixe lu dans une entité ne se relisent
plus une fois le jour passé : sans cette trace, le bilan d'un mois ne pourrait pas être chiffré. Un
tarif qui se recalcule seul (prix unique, heures creuses saisies) n'est pas noté.
"""

import json
import sqlite3
from datetime import date

from wattslot.tariff import NO_CONTEXT, Tariff, TariffContext

HourPrices = dict[int, float]


def record_prices(
    database: sqlite3.Connection, day: date, tariff: Tariff, context: TariffContext
) -> None:
    """Note les prix de ``day`` s'ils viennent de Home Assistant et sont tous connus."""
    if not (tariff.color_entity or tariff.price_entity or tariff.price_entities()):
        return
    if context is NO_CONTEXT or not tariff.known(day, context):
        return
    with database:
        database.execute(
            "INSERT INTO day_prices (day, prices, export_prices) VALUES (?, ?, ?) "
            "ON CONFLICT(day) DO UPDATE SET prices = excluded.prices, "
            "export_prices = excluded.export_prices",
            (
                day.isoformat(),
                json.dumps(list(tariff.hourly(day, context).values())),
                json.dumps(list(tariff.export_hourly(day, context).values())),
            ),
        )


def recorded_prices(
    database: sqlite3.Connection,
) -> dict[date, tuple[HourPrices, HourPrices]]:
    """Prix notés : (achat, vente) par heure de chaque jour."""
    rows = database.execute("SELECT day, prices, export_prices FROM day_prices")
    return {
        date.fromisoformat(day): (
            dict(enumerate(json.loads(prices))),
            dict(enumerate(json.loads(exported))),
        )
        for day, prices, exported in rows
    }
