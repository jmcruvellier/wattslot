"""Consommation annoncée par l'utilisateur pour un jour : un équipement que WattSlot ne place pas ne
tournera pas ce jour-là, ou tournera à ces heures.

La consommation prévue est une moyenne de jours mesurés ; une annonce en retire la part habituelle
de l'équipement, ou y met ce qu'il consommera (``apply``). Le moteur ne change pas : il reçoit une
autre consommation, comme un autre jour.

Une ligne par jour et par équipement, avec chaque changement et son heure : annoncé après la
première prévision du jour, il explique un écart (``changes_since``) ; annoncé avant, elle le
comptait déjà. Un choix ne vaut que pour son jour.
"""

import json
import sqlite3
from collections.abc import Awaitable, Callable, Mapping
from datetime import date, datetime
from typing import TypeVar

from pydantic import BaseModel

Hourly = Mapping[int, float]  # heure d'horloge → kWh
P = TypeVar("P")
# Ce que les annonces d'un jour changent à sa consommation prévue, par heure.
ChangeOf = Callable[[date], Awaitable[Hourly]]


class Entry(BaseModel):
    at: datetime
    runs: bool | None  # ``None`` : annonce annulée
    hours: dict[int, float] = {}  # ce que la prévision compte de lui à partir de là
    told: list[int] = []  # heures annoncées, quand il tournera


class Announced(BaseModel):
    device: str  # identifiant
    name: str
    usual: dict[int, float]  # ce que la prévision comptait de lui avant toute annonce
    entries: list[Entry]

    @property
    def current(self) -> Entry | None:
        last = self.entries[-1] if self.entries else None
        return last if last is not None and last.runs is not None else None

    def counted(self, moment: datetime) -> dict[int, float]:
        """Ce que la prévision comptait de lui à ce moment."""
        known = [entry for entry in self.entries if entry.at <= moment]
        return known[-1].hours if known else self.usual


def load(database: sqlite3.Connection, first: date, last: date) -> dict[date, list[Announced]]:
    """Annonces de ces jours, annulées comprises."""
    found: dict[date, list[Announced]] = {}
    for day, content in database.execute(
        "SELECT day, content FROM announced_days WHERE day BETWEEN ? AND ? ORDER BY day, device",
        (first.isoformat(), last.isoformat()),
    ):
        found.setdefault(date.fromisoformat(day), []).append(Announced.model_validate_json(content))
    return found


def on_day(database: sqlite3.Connection, day: date) -> list[Announced]:
    return load(database, day, day).get(day, [])


def save(database: sqlite3.Connection, day: date, one: Announced) -> None:
    with database:
        database.execute(
            "INSERT INTO announced_days (day, device, content) VALUES (?, ?, ?) "
            "ON CONFLICT(day, device) DO UPDATE SET content = excluded.content",
            (day.isoformat(), one.device, one.model_dump_json()),
        )


def version(database: sqlite3.Connection) -> str:
    """Change avec toute annonce : clé des bilans gardés quelques minutes."""
    rows = database.execute("SELECT day, content FROM announced_days ORDER BY day, device")
    return json.dumps([list(row) for row in rows])


def apply(baseline: Hourly, change: Hourly) -> dict[int, float]:
    """Consommation de base avec les annonces du jour ; jamais négative."""
    if not change:
        return dict(baseline)
    return {
        hour: max(0.0, baseline.get(hour, 0.0) + change.get(hour, 0.0))
        for hour in sorted({*baseline, *change})
    }


def by_phase(
    phases: Mapping[P, Hourly], before: Hourly, after: Hourly
) -> dict[P, dict[int, float]]:
    """Consommation de base de chaque phase, au même rapport que celle de la maison : la phase d'un
    équipement sans capteur n'est pas connue."""
    found = {}
    for phase, hours in phases.items():
        found[phase] = {
            hour: kwh * after.get(hour, 0.0) / before[hour]
            if before.get(hour, 0.0) > 0
            else kwh + (after.get(hour, 0.0) - before.get(hour, 0.0)) / len(phases)
            for hour, kwh in hours.items()
        }
    return found


def changes_since(
    database: sqlite3.Connection, day: date, made: datetime
) -> dict[str, dict[int, float]]:
    """Équipement → ce que ses annonces d'après ``made`` ont changé, par heure."""
    found: dict[str, dict[int, float]] = {}
    for one in on_day(database, day):
        if not one.entries:
            continue
        before, after = one.counted(made), one.entries[-1].hours
        change = {
            hour: round(kwh, 6)
            for hour in sorted({*before, *after})
            if abs(kwh := after.get(hour, 0.0) - before.get(hour, 0.0)) > 1e-6
        }
        if change:
            found[one.name] = change
    return found
