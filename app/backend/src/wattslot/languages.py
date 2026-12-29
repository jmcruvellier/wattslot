"""Langues des textes rédigés par le serveur (lot 5.7) : explications, recommandation,
avertissements du plan et notifications, dans les six langues de l'interface.

Le français et l'anglais sont relus ; l'allemand, le néerlandais, l'espagnol et l'italien sont
préparés puis « à relire » par des natifs (phase 7), comme les catalogues de l'interface.
"""

from decimal import ROUND_HALF_UP, Decimal
from typing import Literal

Language = Literal["fr", "en", "de", "nl", "es", "it"]
LANGUAGES: tuple[Language, ...] = ("fr", "en", "de", "nl", "es", "it")
TO_REVIEW: tuple[Language, ...] = ("de", "nl", "es", "it")
DEFAULT: Language = "fr"


def language_of(lang: str | None) -> Language:
    """Langue prise en charge (« en-US » → « en »), sinon le français, comme jusqu'ici."""
    code = (lang or "").strip().lower().replace("_", "-").split("-")[0]
    for language in LANGUAGES:
        if code == language:
            return language
    return DEFAULT


def rounded(value: float, decimals: int) -> Decimal:
    """Arrondi de l'écran (``Intl.NumberFormat``) : la valeur telle qu'elle s'écrit, la moitié vers
    le haut. ``f"{0.015:.2f}"`` donne 0.01, l'interface 0,02 (29/12/2026)."""
    return Decimal(repr(float(value))).quantize(Decimal(1).scaleb(-decimals), ROUND_HALF_UP)


def number(value: float, lang: str, decimals: int, signed: bool = False) -> str:
    """Nombre écrit comme à l'écran : arrondi, virgule, milliers et vrai signe moins. Zéro n'a pas
    de signe."""
    shown = rounded(value, decimals)
    text = grouped(f"{abs(shown):.{decimals}f}", lang)
    sign = "" if shown == 0 else "\u2212" if shown < 0 else "+" if signed else ""
    return sign + text


def grouped(text: str, lang: str) -> str:
    """« 1234.5 » → « 1 234,5 » ; l'espagnol et l'italien séparent à partir de 10 000."""
    whole, mark, rest = text.partition(".")
    if len(whole) >= (5 if lang in ("es", "it") else 4):
        whole = f"{int(whole):,}".replace(",", {"en": ",", "fr": "\u202f"}.get(lang, "."))
    return whole + (mark and ("." if lang == "en" else ",")) + rest


# En dessous, une énergie est nulle : le bruit d'un compteur au repos.
NO_ENERGY = 0.0001


def energy_text(kwh: float, lang: str, decimals: int = 2) -> str:
    """« 0,89 kWh » ; « < 0,01 kWh » sous le centième, « 0,00 kWh » se lisant comme rien. Une
    valeur sous 0,05 garde deux décimales (``kwh`` de l'interface)."""
    size = abs(kwh)
    if NO_ENERGY <= size < 0.005:
        return f"< {number(0.01, lang, 2)}\u00a0kWh"
    digits = max(2, decimals) if NO_ENERGY <= size < 0.05 else decimals
    return f"{number(kwh, lang, digits)}\u00a0kWh"


def percent(value: float, lang: str) -> str:
    """« 12 % » ou « 12% », selon la langue."""
    return number(value, lang, 0) + ("%" if lang in ("en", "nl", "it") else "\u00a0%")


def clock(minutes: float, lang: str) -> str:
    """Heure depuis minuit, comme à l'écran : « 10h », « 11h20 » en français, « 10:00 », « 11:20 »
    ailleurs. Après minuit, celle du lendemain : « 1h », pas « 25h »."""
    hours, rest = divmod(round(minutes), 60)
    if lang == "fr":
        return f"{hours % 24}h{rest:02d}" if rest else f"{hours % 24}h"
    return f"{hours % 24}:{rest:02d}"


def end_clock(minutes: float, lang: str) -> str:
    """Fin d'une plage : « 24h » ou « 24:00 » à minuit pile, comme les axes de l'écran."""
    if round(minutes) == 24 * 60:
        return "24h" if lang == "fr" else "24:00"
    return clock(minutes, lang)


def duration(minutes: int, lang: str) -> str:
    """Durée, comme à l'écran : « 1h20 » en français, « 1 h 20 min » ailleurs, « 50 min »."""
    hours, rest = divmod(int(minutes), 60)
    if not hours:
        return f"{rest} min"
    if lang == "fr":
        return f"{hours}h{rest:02d}" if rest else f"{hours}h"
    return f"{hours} h {rest} min" if rest else f"{hours} h"
