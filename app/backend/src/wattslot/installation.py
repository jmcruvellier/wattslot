"""Première version de l'installation, notée une fois pour toutes dans ``app_settings``.

L'interface s'en sert pour « Quoi de neuf ? » : une installation neuve n'a rien à découvrir des
versions d'avant elle, alors qu'une installation mise à jour, oui. Une base d'avant la 1.1.0 n'a
pas cette note : rien n'est deviné, la première version reste inconnue.
"""

import sqlite3
from pathlib import Path

from wattslot import __version__
from wattslot.storage.database import DATABASE_FILENAME, LEGACY_DATABASE_FILENAME

FIRST_VERSION_KEY = "installation.first_version"


def is_new(data_dir: Path) -> bool:
    """Aucune base encore : à demander avant ``open_database``, qui la crée."""
    return not any(
        (data_dir / name).exists() for name in (DATABASE_FILENAME, LEGACY_DATABASE_FILENAME)
    )


def record_first_version(database: sqlite3.Connection) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
            (FIRST_VERSION_KEY, __version__),
        )


def first_version(database: sqlite3.Connection) -> str | None:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (FIRST_VERSION_KEY,)
    ).fetchone()
    return None if row is None else str(row[0])
