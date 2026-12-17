"""Options de charge complète ignorées (17/12/2026).

Dans Planning, une option proposée (charge réseau la nuit, pas de décharge le matin) peut être
confirmée, ou ignorée : l'utilisateur n'en veut pas ce jour-là. Ignorée, elle disparaît des vues
(carte, « La journée », frise, avis de la Semaine), de la notification et du mode automatique ;
les autres options de l'avis restent. Si plus aucune option ne change rien à la batterie, l'avis
entier est tu : « attendre » seul ne demande rien.

Gardées dans ``app_settings`` par (sorte, jour) ; celles d'un jour passé sont oubliées à la
suivante. Le calcul ne les connaît pas : une option ignorée peut revenir un autre jour si la
charge complète est toujours due.
"""

import json
import sqlite3
from datetime import date

from wattslot.planning.full_charge import FullChargeAdvice

SETTINGS_KEY = "full_charge_dismissed"

Dismissed = set[tuple[str, date]]


def load(database: sqlite3.Connection) -> Dismissed:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    if row is None:
        return set()
    try:
        return {(str(kind), date.fromisoformat(str(day))) for kind, day in json.loads(row[0])}
    except (TypeError, ValueError):
        return set()


def dismiss(database: sqlite3.Connection, kind: str, day: date, today: date) -> None:
    """Ignore l'option ``kind`` du jour ``day`` ; oublie celles d'un jour passé."""
    kept = {(k, d) for k, d in load(database) if d >= today} | {(kind, day)}
    value = json.dumps(sorted([k, d.isoformat()] for k, d in kept))
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, value),
        )


def filtered(advice: FullChargeAdvice | None, dismissed: Dismissed) -> FullChargeAdvice | None:
    """L'avis sans les options ignorées ; aucun s'il ne reste plus que « attendre »."""
    if advice is None or not dismissed:
        return advice
    options = [o for o in advice.options if o.day is None or (o.kind, o.day) not in dismissed]
    if advice.status == "variant" and not any(o.kind != "wait" for o in options):
        return None
    return advice.model_copy(update={"options": options})
