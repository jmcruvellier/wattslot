"""Puissance d'aujourd'hui d'une marche continue (filtration…), pour sa fiche.

Ces équipements n'ont pas de cycle : leur fiche n'avait que l'énergie de chaque heure, où deux
vitesses de la même heure se confondaient (29/12/2026)."""

import itertools
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from pydantic import BaseModel

from wattslot.planning.appliances import Observation

STEP = 300.0  # secondes
NOISE = 10  # W : à l'arrêt, un capteur peut donner quelques watts négatifs
LEAST = 60.0  # un pas à peine entamé n'a pas encore de moyenne sûre


class PowerPoint(BaseModel):
    hour: float  # milieu du pas, en heure d'horloge
    watts: int
    mode: str | None = None  # vitesse la plus longue du pas ; aucune à l'arrêt, ou sans réglage
    speed: int | None = None  # son rang, 0 pour la moins puissante


def power_points(
    power: Sequence[Observation],
    segments: Sequence[Mapping[str, Any]],
    speeds: Sequence[str],
    midnight: datetime,
    until: datetime,
) -> list[PowerPoint]:
    """Moyenne de chaque pas de cinq minutes, chaque relevé tenu jusqu'au suivant. Rien avant le
    premier relevé connu ni après ``until``. ``speeds`` : les vitesses réglées, de la moins à la
    plus puissante ; une seule n'a pas à être distinguée."""
    # En secondes : aux changements d'heure, minuit plus quinze heures n'est pas 15 h.
    low, last = midnight.timestamp(), until.timestamp()
    held = [*sorted((t.timestamp(), w) for t, w in power if t.timestamp() < last), (last, 0.0)]
    pieces = [(t0, t1, w) for (t0, w), (t1, _) in itertools.pairwise(held) if t1 > low]
    marked = [
        (
            datetime.fromisoformat(s["debut_iso"]).timestamp(),
            datetime.fromisoformat(s["fin_iso"]).timestamp(),
            s["mode"],
        )
        for s in segments
    ]
    found: list[PowerPoint] = []
    first = 0
    while last - low >= LEAST:
        begin, end = low, min(low + STEP, last)
        low += STEP
        while first < len(pieces) and pieces[first][1] <= begin:
            first += 1
        known = energy = 0.0
        for start, stop, watts in pieces[first:]:
            if start >= end:
                break
            seconds = min(end, stop) - max(begin, start)
            known += seconds
            energy += watts * seconds
        if known <= 0:
            continue
        lengths: dict[str, float] = {}
        for start, stop, name in marked:
            if (seconds := min(end, stop) - max(begin, start)) > 0:
                lengths[name] = lengths.get(name, 0.0) + seconds
        mode = max(lengths, key=lambda name: lengths[name]) if lengths else None
        rank = speeds.index(mode) if len(speeds) > 1 and mode in speeds else None
        middle = datetime.fromtimestamp((begin + end) / 2, midnight.tzinfo)
        hour = round(middle.hour + middle.minute / 60 + middle.second / 3600, 4)
        if found and hour <= found[-1].hour:
            continue  # heure d'horloge répétée, au passage à l'heure d'hiver
        watts = round(energy / known)
        if -NOISE < watts < 0:
            watts = 0  # sinon l'axe de la fiche descend sous zéro pour rien (29/12/2026)
        found.append(
            PowerPoint(
                hour=hour,
                watts=watts,
                mode=mode if rank is not None else None,
                speed=rank,
            )
        )
    return found
