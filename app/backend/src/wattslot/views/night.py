"""La nuit qui vient : jusqu'à quelle heure, et ce qui y démarre.

Une seule définition, pour « À venir » (écran Maintenant) et pour le capteur « Prochaine action »
publié dans Home Assistant : sans elle, l'un annonçait un départ de 1 h que l'autre disait
indisponible (constaté le 01/01/2027).
"""

from typing import NamedTuple

from wattslot.views.day import DayView


class NightStart(NamedTuple):
    """Premier cycle à lancer de la nuit, tel que la frise de demain le montre."""

    cycle: str
    appliance: str
    start_min: int  # minutes depuis minuit
    end_min: int


def night_end(tomorrow: DayView) -> int | None:
    """Heure où finit la nuit qui mène à ce jour : fin des heures creuses du matin, sinon lever du
    soleil (temps de la maison, ou début de la production). ``None`` : rien ne la dit."""
    hours = tomorrow.hours
    sky = [
        h
        for h in (tomorrow.weather.sky.hours if tomorrow.weather.sky else [])
        if h.night is not None
    ]
    sunrise = next((h.hour for h in sky if not h.night), None) if sky and sky[0].night else None
    if sunrise is None and tomorrow.solar:
        sunrise = next((h.hour for h in hours if h.production_kwh > 0), None)
    # Un tarif sans heures creuses, ou un jour entier en heures creuses, ne dit rien de la nuit.
    if len({h.off_peak for h in hours}) == 2:
        last = 0 if sunrise is None else sunrise - 1
        first = next((h.hour for h in hours if h.off_peak and h.hour <= last), None)
        if first is not None:
            over = next((h.hour for h in hours if h.hour > first and not h.off_peak), None)
            if over is not None:
                return over
    return sunrise


def first_of_night(tomorrow: DayView) -> NightStart | None:
    """Premier cycle à lancer avant la fin de la nuit ; à la même heure, l'ordre de la frise. Ni
    la suite d'un cycle parti la veille, ni un cycle déjà lancé."""
    until = tomorrow.night_end_hour
    if until is None:
        return None
    bars = [
        (row, bar)
        for row in tomorrow.timeline.rows
        if row.kind == "cycle"
        for bar in row.planned
        if not bar.carried and not bar.launched and bar.start_hour < until
    ]
    if not bars:
        return None
    row, bar = min(bars, key=lambda found: found[1].start_hour)
    return NightStart(
        cycle=bar.cycle or row.device,
        appliance=row.device,
        start_min=round(bar.start_hour * 60),
        end_min=round(bar.end_hour * 60),
    )
