"""Chiffres joints à une question du volet Assistant : ceux de WattSlot, calculés ici.

Constaté le 27/12/2026 : à « Combien de cycles du chauffe-eau ce mois-ci ? », puis « Et le mois
dernier ? », un modèle a répondu 12 et 14 alors que l'outil et l'écran donnaient 16 et un mois
incomplet. Le choix d'un outil, son argument et la lecture de sa réponse dépendent du modèle ; ce
module n'en dépend pas : il reconnaît l'appareil et la période de la question (à défaut, ceux de
la conversation, puis de l'écran regardé), lit les mêmes rapports que les écrans
(``house_history``) et écrit le résultat en toutes lettres devant la question, pour n'importe quel
fournisseur. Rien de reconnu : rien n'est joint, les outils restent là.

Constaté le 28/12/2026 : à « Et le mois dernier ? », un petit modèle imitait les dates de sa
réponse précédente, puis altérait les chiffres (16 cycles pour 14). Un mois entier est donc nommé
(« novembre 2026 »), redit après la question, et seuls les chiffres demandés sont joints. Et un
modèle d'Open WebUI ne reçoit alors plus la conversation (``Found.alone``), sauf pour comparer.

Le même jour, les bons chiffres joints, un modèle les contredisait encore dans sa phrase suivante.
Une question qui ne demande que des chiffres reçoit donc la réponse écrite ici (``Found.answer``,
``answer.py``), sans modèle. Les autres (« c'est normal ? ») vont au modèle, chiffres joints.
"""

import json
import re
from collections.abc import Container, Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal, NamedTuple, cast

import anyio
from pydantic import BaseModel

from wattslot import currency, house_history
from wattslot.assistant.answer import (
    capitalized,
    flows_asked,
    in_sentence,
    plain_question,
    sentences,
    written,
)
from wattslot.assistant.context import ScreenContext, balance_facts, flow_facts
from wattslot.assistant.open_webui import HistoryLine
from wattslot.assistant.outlook import WORDS as DAY_WORDS
from wattslot.assistant.outlook import Outlook, day_asked, outlook
from wattslot.assistant.tools import (
    _plain,
    clock,
    cycles_text,
    device_notes,
    estimate_texts,
    period_of,
    share_text,
    tariff_of_day,
    together,
)
from wattslot.assistant.words import NATURES, WORDS
from wattslot.detection import DeviceKind, Nature
from wattslot.home_model import HomeDevice
from wattslot.languages import Language, duration, energy_text
from wattslot.planning.explain import catalog
from wattslot.planning.warning_texts import catalog as date_catalog
from wattslot.planning.warning_texts import long_date

INSTALLATION = (DeviceKind.GRID, DeviceKind.SOLAR, DeviceKind.BATTERY)
MOST_COMPARED = 6  # « quel appareil a le plus consommé ? » : les plus gros
Span = tuple[date, date]


@dataclass(frozen=True)
class Said:
    """Ce qu'une phrase dit explicitement."""

    devices: tuple[str, ...] = ()  # clés
    natures: tuple[Nature, ...] = ()  # « mes télés »
    span: Span | None = None
    # « Le mois d'avant » : ``span`` part d'aujourd'hui, ``asked`` de ce dont on parle.
    back: str | None = None
    # cycles, energy, cost, duration ; share : la part du réseau, et elle seule.
    topics: frozenset[str] = frozenset()
    share: bool = False  # une part est demandée, de n'importe quoi
    now: bool = False
    house: bool = False  # « la maison », « au total » : aucun appareil
    other: bool = False  # à venir, pourquoi, à quelle heure : l'affaire des outils
    which: bool = False  # tous les appareils, à comparer
    follows: bool = False  # « Et … », « ces cycles » : suite de ce qui précède
    tariff: bool = False  # le prix du kWh : le contrat, pas un chiffre mesuré
    # Le contrat, ou l'état de la batterie : les mesures d'une période n'y répondent pas.
    aside: bool = False


@dataclass(frozen=True)
class Asked:
    devices: tuple[str, ...] = ()
    span: Span | None = None
    topics: frozenset[str] = field(default_factory=frozenset)
    now: bool = False
    which: bool = False


class About(BaseModel):
    """Ce sur quoi portait la question, pour les suites que la page propose : rien que des
    questions auxquelles WattSlot a de quoi répondre."""

    devices: list[str] = []
    topics: list[str] = []
    now: bool = False
    current: bool = False  # la période comprend aujourd'hui
    earlier: bool = False  # des mesures existent avant cette période
    cycles: bool = False  # au moins un cycle connu
    priced: bool = False  # un coût est connu
    # En dates : « le mois dernier » d'une conversation reprise plus tard reste le même.
    first: date | None = None
    last: date | None = None


@dataclass(frozen=True)
class Found:
    text: str
    about: About | None  # ``None`` : la page garde ses questions habituelles
    # La conversation n'y ajoute rien : sans elle, le modèle ne recopie pas ses réponses d'avant.
    alone: bool = True
    answer: str | None = None  # réponse complète : aucun modèle n'est appelé
    period: str | None = None  # redite après la question : « le mois dernier » reste ambigu


class Named(NamedTuple):
    devices: tuple[str, ...]  # clés
    natures: tuple[Nature, ...]  # types précis dits dans la phrase, et présents dans la maison


def _has(pattern: str, text: str) -> bool:
    return re.search(rf"\b(?:{pattern})\b", text) is not None


def _types(text: str, lang: Language) -> Iterator[tuple[DeviceKind | Nature, re.Match[str]]]:
    """Types dits dans la phrase. Un mot ne sert qu'une fois, même sans appareil de ce type :
    « water heater » n'est pas aussi un radiateur, ni « four à micro-ondes » un four."""
    patterns: list[tuple[DeviceKind | Nature, str]] = []
    patterns += WORDS[lang].kinds.items()
    patterns += NATURES[lang].items()
    for kind, pattern in patterns:
        for match in re.finditer(rf"\b(?:{pattern})\b", text):
            yield kind, match
        text = re.sub(rf"\b(?:{pattern})\b", lambda found: " " * len(found[0]), text)


def _named(text: str, devices: Sequence[HomeDevice], lang: Language) -> Named:
    """Appareils nommés : par leur nom d'abord, le plus long gagne (« Sèche-linge salle de bain »
    avant « Sèche-linge ») ; sinon par leur type, et alors tous ceux de ce type."""
    rest = text
    found: list[tuple[int, str]] = []
    plural: dict[DeviceKind | Nature, int] = {}  # « mes télés », et l'un s'appelle « Télé » : tous
    spoken = list(_types(text, lang))
    for device in sorted(devices, key=lambda d: -len(d.name)):
        name = _plain(device.name)
        own = next((kind for kind, _ in _types(name, lang)), None)
        for match in re.finditer(rf"\b{re.escape(name)}s?\b", rest) if name else ():
            # L'appareil « Four » n'est pas nommé par « le four à micro-ondes ».
            if own is not None and any(
                kind != own and said.start() <= match.start() and match.end() <= said.end()
                for kind, said in spoken
            ):
                continue
            found.append((match.start(), device.key))
            if match[0] != name:
                plural |= {
                    kind: match.start() for kind, said in spoken if said.span() == match.span()
                }
            blank = " " * (match.end() - match.start())
            rest = f"{rest[: match.start()]}{blank}{rest[match.end() :]}"
            break
    natures = []
    first: dict[DeviceKind | Nature, int] = {}
    for kind, said in _types(rest, lang):
        first.setdefault(kind, said.start())
    for kind in dict.fromkeys((*first, *plural)):
        precise = isinstance(kind, Nature)
        same = [d.key for d in devices if (d.nature if precise else d.kind) == kind]
        listed = {key for _, key in found}
        # « Le sèche-linge », et il y en a deux : les deux, chacun à son nom, plutôt qu'aucun.
        if same and (kind in plural or not listed & set(same)):
            found += [(first.get(kind, plural.get(kind, 0)), k) for k in same if k not in listed]
            if isinstance(kind, Nature):
                natures.append(kind)
    return Named(tuple(key for _, key in sorted(found)), tuple(natures))


def _date(text: str, today: date, lang: Language) -> Span | None:
    """Jour ou mois écrit dans la phrase (« 3 octobre », « octobre 2026 », 2026-10-03) ; sans
    année, le dernier passé ou en cours."""
    if match := re.search(r"\b(\d{4})-(\d{2})(?:-(\d{2}))?\b", text):
        try:
            day = date(int(match[1]), int(match[2]), int(match[3] or 1))
        except ValueError:
            return None
        return (day, day) if match[3] else (day, house_history.month_end(day))
    names: dict[str, str] = date_catalog(lang)["date"]
    for month in range(1, 13):
        name = re.escape(_plain(names[f"mois_{month}"]))
        # « may » et « march » sont aussi des mots anglais.
        before = r"(?:in|last|of|during|since) " if lang == "en" and month in (3, 5) else ""
        number = r"(\d{1,2})(?:er|st|nd|rd|th|º|°|\.)?(?: (?:de|of))? "
        year = r"(?:,?(?: de[l]?)? (\d{4}))?"
        match = re.search(rf"\b{number}{name}\b{year}", text)
        if match is None and lang == "en":
            match = re.search(rf"\b{name} (\d{{1,2}})(?:st|nd|rd|th)?\b(?!\d){year}", text)
        if match:
            years = [int(match[2])] if match[2] else [today.year, today.year - 1]
            for one in years:
                try:
                    day = date(one, month, int(match[1]))
                except ValueError:
                    continue
                if day <= today or match[2]:
                    return day, day
            return None
        match = re.search(rf"\b{before}{name}\b{year}", text)
        if match:
            one = int(match[1]) if match[1] else today.year - (month > today.month)
            first = date(one, month, 1)
            return first, house_history.month_end(first)
    return None


def _before(period: str, base: Span | None, today: date) -> Span:
    """« Le mois d'avant » : celui qui précède la période dont on parle, si elle tient dans un seul
    mois ; sinon, le dernier par rapport à aujourd'hui. De même pour la semaine et l'année."""
    unit = cast(house_history.Span, period.removesuffix("_before"))
    start = today
    if base is not None and base[1] <= house_history.span_of(unit, base[0])[1]:
        start = base[0]
    first, _ = house_history.span_of(unit, start)
    return house_history.span_of(unit, first - timedelta(days=1))


def _span(state: Any, text: str, today: date, lang: Language) -> Span | None:
    for period, pattern in WORDS[lang].periods.items():
        if not _has(pattern, text):
            continue
        if period.endswith("_before"):
            return _before(period, None, today)
        if period == "today":
            return today, today
        if period == "yesterday":
            return today - timedelta(days=1), today - timedelta(days=1)
        if period == "before_yesterday":
            return today - timedelta(days=2), today - timedelta(days=2)
        if period == "this_year":
            return today.replace(month=1, day=1), today
        if period == "last_year":
            return date(today.year - 1, 1, 1), date(today.year - 1, 12, 31)
        return period_of(state, period)
    return _date(text, today, lang)


def _back(text: str, lang: Language) -> str | None:
    found = next((n for n, pattern in WORDS[lang].periods.items() if _has(pattern, text)), "")
    return found if found.endswith("_before") else None


def said(state: Any, text: str, devices: Sequence[HomeDevice], today: date, lang: Language) -> Said:
    # « 2026-10-03 » perdrait ses tirets avec le reste : les dates se lisent à part.
    plain = _plain(text.replace("\u2019", "'"))
    words = WORDS[lang]
    iso = re.search(r"\b\d{4}-\d{2}(?:-\d{2})?\b", text)
    now = _has(words.now, plain)
    # Constaté le 28/12/2026 : à « Quel est le prix du kWh ? », le coût du mois était joint, et le
    # modèle répondait que le prix n'était pas indiqué.
    tariff = _has(words.tariff, plain)
    aside = tariff or (now and _has(words.battery, plain))
    named = _named(plain, devices, lang)
    topics = {n for n, pattern in words.topics.items() if not aside and _has(pattern, plain)}
    share = _has(words.share, plain)
    meters = {d.key for d in devices if d.kind == DeviceKind.GRID}  # l'appareil « Réseau »
    # « Quel est le pourcentage de la batterie ? » n'est pas la part du réseau : il faut le nommer,
    # et ne rien demander d'autre.
    if (
        share
        and not (aside or now or {*named.devices} - meters or topics - {"energy"})
        and not (_has(words.battery, plain) or _has(words.which, plain))
        and flows_asked(plain, lang) == ["bought"]
    ):
        topics.add("share")
    return Said(
        devices=named.devices,
        natures=named.natures,
        span=_date(iso[0], today, lang) if iso else _span(state, plain, today, lang),
        back=None if iso else _back(plain, lang),
        topics=frozenset(topics),
        share=share,
        now=now,
        house=_has(words.house, plain),
        other=aside or _has(words.other, plain),
        which=_has(words.which, plain),
        follows=re.match(rf"(?:{words.follows})\b", plain) is not None or _has(words.these, plain),
        tariff=tariff,
        aside=aside,
    )


def asked(
    state: Any,
    text: str,
    history: Sequence[HistoryLine],
    screen: ScreenContext | None,
    devices: Sequence[HomeDevice],
    today: date,
    lang: Language,
    subject: About | None = None,
) -> Asked | None:
    """Ce sur quoi porte la question ; ``None`` : rien que ce module sache chiffrer.
    ``subject`` : ce sur quoi portait la dernière réponse, tel que reconnu alors. Il l'emporte sur
    une relecture des questions d'avant, dont l'écran et la date ne sont plus connus."""
    # Le réseau, les panneaux et la batterie se lisent dans le bilan de la maison.
    devices = [device for device in devices if device.kind not in INSTALLATION]
    own = said(state, text, devices, today, lang)
    if own.other:
        return None
    if own.now and own.span is None and not own.topics - {"energy"}:
        return Asked(now=True)
    before = [
        said(state, line.content, devices, today, lang)
        for line in reversed(history)
        if line.role == "user"
    ][:6]
    topics = own.topics
    if not topics and (own.follows or own.span or own.devices):
        # « Et le mois dernier ? », « Et le sèche-linge ? » : même question qu'avant, pas celle
        # d'il y a trois sujets.
        topics = before[0].topics if before and not before[0].other else frozenset()
        if not topics and before and (before[0].follows or before[0].back):
            topics = next((b.topics for b in before if b.topics), frozenset())
    if subject is not None and subject.first is None:
        subject = None  # une puissance du moment : ni appareil ni période à reprendre
    if not own.topics and subject is not None and (own.follows or own.span or own.devices):
        topics = frozenset(subject.topics)
    if not topics:
        return None
    keys = {device.key for device in devices}
    seen = (screen.device,) if screen is not None and screen.device in keys else ()
    talked = next((b.devices for b in before if b.devices or b.house), ())
    if subject is not None:
        talked = tuple(key for key in subject.devices if key in keys)
    # WattSlot vient de demander « les cycles, l'énergie, le coût ? » : la réponse est une suite.
    follows = own.follows or (subject is not None and not subject.topics)
    found = own.devices
    spoken = False
    if not found and not own.house and not own.which:
        known = bool(talked) or subject is not None
        spoken = known and (follows or not own.topics or not seen)
        found = talked if spoken else tuple(k for k in seen if k is not None)
    shown = _shown(screen, today)
    earlier = None
    for line in reversed(before):  # du plus ancien au plus récent : deux « d'avant » s'enchaînent
        earlier = _before(line.back, earlier, today) if line.back else line.span or earlier
    if subject is not None and subject.first and subject.last:
        earlier = (subject.first, subject.last)
    span = own.span
    if own.back is not None:
        span = _before(own.back, earlier or shown, today)
    elif span is None:
        first, second = (earlier, shown) if spoken or follows else (shown, earlier)
        span = first or second or (today.replace(day=1), today)
    return Asked(devices=found, span=span, topics=topics, which=own.which)


def _shown(screen: ScreenContext | None, today: date) -> Span | None:
    if screen is None or screen.day is None:
        return None
    if screen.screen == "period":
        return house_history.span_of(screen.period or "month", screen.day)
    return (screen.day, screen.day) if screen.day <= today else None


def _today_cycles(view: Any, name: str, lang: Language) -> str | None:
    """Aujourd'hui à part : la journée n'est pas finie, le compte de la période s'arrête à
    hier."""
    if view is None:
        return None
    statuses = [s for s in view.timeline.statuses if (s.appliance or s.device) == name]
    bars = [
        bar
        for row in view.timeline.rows
        if row.device == name and row.kind == "cycle"
        for bar in row.actual
        if bar.running or bar.energy_kwh >= house_history.SHOWN_KWH
    ]
    # Lancé sans demande compris : il n'a pas de bilan, sa barre le dit en marche.
    waiting = sum(bar.waiting for bar in bars)
    running = sum(bar.running for bar in bars) - waiting
    said = {start.device for start in view.confirmed_starts}
    planned = sum(
        s.status == "planned" and s.device not in said and s.ended_min is None for s in statuses
    )
    text = str(catalog(lang)["assistant.facts.today_cycles"]).format(
        done=len(bars) - running - waiting, running=running, planned=planned
    )
    if waiting:
        text += str(catalog(lang)["assistant.facts.today_waiting"]).format(count=waiting)
    confirmed = sum(s.device in said for s in statuses)
    if confirmed:
        more = str(catalog(lang)["assistant.facts.today_confirmed"])
        text += more.format(count=confirmed)
    return text


def _device(
    span: house_history.SpanReport,
    energy: house_history.DeviceEnergy,
    topics: frozenset[str],
    lang: Language,
    view: Any,
) -> list[str]:
    texts = catalog(lang)
    found: list[str] = []
    cyclic = energy.key in span.cycles
    if cyclic and topics & {"cycles", "duration"}:
        tally = span.cycles[energy.key]
        if tally.days:
            found.append(cycles_text(tally, lang, sentence=True))
        if span.with_today and (now := _today_cycles(view, energy.name, lang)):
            found.append(now)
        mean = span.means.get(energy.key)
        # Seulement si elle est demandée : « sur 10 cycles mesurés » passait pour le total.
        if mean is not None and "duration" in topics:
            found.append(
                texts["assistant.facts.mean"].format(
                    duration=duration(mean.minutes, lang),
                    energy=energy_text(mean.kwh, lang),
                    count=mean.count,
                )
                + (texts["assistant.facts.mean_without"] if tally.rebuilt else "")
            )
        elif "duration" in topics:
            why = "mean_rebuilt" if tally.rebuilt else "mean_unknown"
            found.append(texts[f"assistant.facts.{why}"])
    if not topics & {"energy", "cost"}:
        return found
    if energy.energy_kwh is None or energy.key in span.unchanged:
        found.append(texts["assistant.facts.energy_unknown"])
        return found + device_notes(span, energy, lang)
    if "energy" in topics:
        value = energy_text(energy.energy_kwh, lang)
        found.append(texts["assistant.facts.energy"].format(value=value))
        found += device_notes(span, energy, lang)
    if "cost" not in topics:
        return found
    if energy.cost_eur is not None:
        cost = currency.amount(energy.cost_eur, lang)
        found.append(texts["assistant.facts.cost"].format(value=cost))
    elif energy.priced_cost_eur is not None and energy.priced_kwh is not None:
        found.append(
            texts["assistant.facts.cost_partial"].format(
                value=currency.amount(energy.priced_cost_eur, lang),
                energy=energy_text(energy.priced_kwh, lang),
            )
        )
    else:
        found.append(texts["assistant.facts.cost_unknown"])
    return found


def _whole(
    wanted: Asked,
    devices: Sequence[HomeDevice],
    known: Mapping[str, house_history.DeviceEnergy],
    unchanged: Container[str],
    lang: Language,
) -> tuple[str, list[str]] | None:
    """Total de plusieurs appareils d'un même type précis (« mes télés »), tout fait : un modèle
    additionne mal. Seulement s'il est exact : chacun mesuré, et aucun derrière un autre."""
    natures = {d.nature for d in devices if d.key in wanted.devices}
    if len(wanted.devices) < 2 or len(natures) != 1 or None in natures:
        return None
    found = [known[key] for key in wanted.devices if key in known and key not in unchanged]
    if len(found) < len(wanted.devices) or any(
        e.energy_kwh is None or e.partial_kwh or e.exceeded or e.parent in wanted.devices
        for e in found
    ):
        return None
    texts = catalog(lang)
    values = []
    if "energy" in wanted.topics:
        energy = energy_text(sum(e.energy_kwh or 0.0 for e in found), lang)
        values.append(texts["assistant.facts.energy"].format(value=energy))
    if "cost" in wanted.topics and all(e.cost_eur is not None for e in found):
        cost = currency.amount(sum(e.cost_eur or 0.0 for e in found), lang)
        values.append(texts["assistant.facts.whole_cost"].format(value=cost))
    return (texts["assistant.facts.whole"], values) if values else None


def _share(balance: house_history.Balance, alone_on_grid: bool, lang: Language) -> list[str]:
    """« Quelle part ai-je achetée au réseau ? » : le pourcentage d'abord, puis l'achat, dont la
    recharge de la batterie est dite à part : elle n'est pas dans le pourcentage."""
    texts = catalog(lang)
    if balance.consumption_kwh is None:
        return [texts["assistant.facts.none"]]
    if balance.autonomy_percent is None and alone_on_grid and balance.consumption_kwh > 0:
        balance = balance.model_copy(update={"autonomy_percent": 0.0})
    found = [share_text(balance, lang, with_own=True) or texts["assistant.facts.share_unknown"]]
    bought = balance_facts(balance, lang, ["bought"])
    if bought and (balance.grid_charge_kwh or 0.0) >= 0.005:
        value = energy_text(balance.grid_charge_kwh or 0.0, lang)
        bought[0] += texts["assistant.facts.recharge"].format(value=value)
    return found + bought


def _unknown(topics: frozenset[str], lang: Language) -> list[str]:
    texts = catalog(lang)
    found = []
    if "cycles" in topics:
        found.append(texts["assistant.cycles.done"].format(count=texts["assistant.cycles.unknown"]))
    if "duration" in topics:
        found.append(texts["assistant.facts.mean_unknown"])
    if topics & {"energy", "cost"}:
        found.append(texts["assistant.facts.energy_unknown"])
    return found


def period_text(span: house_history.SpanReport, zone: Any, lang: Language) -> str:
    texts = catalog(lang)
    whole = span.with_today or span.last == house_history.month_end(span.first)
    if (
        span.first.day == 1
        and span.first < span.last
        and whole
        and (span.last <= house_history.month_end(span.first))
    ):
        name = date_catalog(lang)["date"][f"mois_{span.first.month}"]
        name = name.lower() if lang == "fr" else name  # le catalogue sert aussi en tête de date
        month = texts["assistant.facts.month"].format(month=name, year=span.first.year)
        return str(month + (texts["assistant.facts.month_now"] if span.with_today else ""))
    if span.first == span.last:
        text = long_date(span.first, lang)
    else:
        text = texts["assistant.period"].format(
            first=long_date(span.first, lang), last=long_date(span.last, lang)
        )
    if span.with_today and span.until is not None:
        local = span.until.astimezone(zone)
        text += texts["assistant.facts.until"].format(time=clock(local.hour + local.minute / 60))
    return str(text)


async def facts(
    state: Any,
    text: str,
    history: Sequence[HistoryLine],
    screen: ScreenContext | None,
    lang: Language,
    subject: About | None = None,
) -> Found | None:
    """Réponse, ou texte joint à la question ; ``None`` si elle n'appelle aucun de ces chiffres."""
    from wattslot.views.routes import day_view_of

    if state.aggregator is None:
        return None
    house = await house_history.house_of(state)
    now = datetime.now(UTC)
    today = now.astimezone(house.zone).date()
    wanted = asked(state, text, history, screen, house.home.devices, today, lang, subject)
    plain = _plain(text.replace("\u2019", "'"))
    own = said(state, text, house.home.devices, today, lang)
    if (priced := _tariff_day(own, plain, text, history, house, today, lang)) is not None:
        return await _tariff(state, *priced, lang)
    if own.aside:
        return None
    day = day_asked(
        plain,
        screen,
        today,
        lang,
        says_today=own.span == (today, today),
        planned_figure=own.other
        and ("cycles" in own.topics or (bool(own.topics & {"cost", "energy"}) and not own.devices)),
    )
    alone = not _has(WORDS[lang].compares, plain)
    names = [device.name for device in house.home.devices]
    simple = alone and plain_question(
        text,
        names,
        lang,
        dated=own.span is not None,
        planned=day is not None,
        # Ni la puissance du moment ni le plan du jour ne sont donnés par type : au modèle.
        natures=() if own.now or day is not None else own.natures,
    )
    if own.share and "share" not in own.topics:
        simple = False  # part d'un appareil, de la production, niveau de la batterie…
    texts = catalog(lang)
    if day is not None:
        cyclic = _cyclic(house.home.devices, own, wanted, history, subject, state, today, lang)
        if ahead := await outlook(state, day, lang, cyclic):
            answer = _outlook_answer(ahead, plain, own, history, lang) if simple else None
            return Found(ahead.text, None, alone, answer)
    if wanted is None:
        if own.back is not None:
            own = replace(own, span=_before(own.back, _shown(screen, today), today))
        return _which_figure(own, house, today, lang, now) if simple else None
    if not simple and not (own.topics or own.span or own.devices or own.which):
        return None  # « Et le frigo ? » n'est pas l'appareil d'avant : les outils, et le fil
    if wanted.now:
        flows = await flow_facts(state, lang)
        if not flows:
            return None
        return Found(
            f"{flows} {texts['assistant.facts.rule']}",
            About(now=True, current=True),
            alone,
            flows.removesuffix(texts["assistant.flow.instant"]).strip() if simple else None,
        )
    assert wanted.span is not None
    if wanted.topics == {"share"} and (wanted.devices or wanted.which):
        return None
    first, last = wanted.span
    if first > today:
        return None
    span = await anyio.to_thread.run_sync(
        house_history.span_report, state, house, first, min(last, today), now
    )
    period = period_text(span, house.zone, lang)
    view = await day_view_of(state, "today", lang) if span.with_today else None
    if view is not None and view.day != today:  # plan pas encore refait depuis minuit
        view = None
    parts: list[tuple[str, list[str]]] = []
    known = {energy.key: energy for energy in span.devices}
    if wanted.devices:
        for key in wanted.devices:
            if key in known:
                energy = known[key]
                values = _device(span, energy, wanted.topics, lang, view)
                if "energy" in wanted.topics and energy.parent in wanted.devices:
                    values += [both] if (both := together(span, energy, lang)) else []
                # Rien à dire des cycles d'une télé : au modèle, plutôt qu'une ligne vide.
                if values or not own.natures:
                    parts.append((energy.name, values))
            else:  # aucune mesure sur la période : le dire, plutôt que laisser deviner
                name = next(d.name for d in house.home.devices if d.key == key)
                parts.append((name, _unknown(wanted.topics, lang)))
        whole = _whole(wanted, house.home.devices, known, span.unchanged, lang)
        parts += [whole] if whole is not None else []
    elif wanted.which and wanted.topics & {"energy", "cost"}:
        parts = [
            (energy.name, _device(span, energy, wanted.topics - {"duration"}, lang, view))
            for energy in span.devices[:MOST_COMPARED]
        ]
    elif wanted.topics & {"cycles", "duration"}:
        parts = [
            (energy.name, _device(span, energy, wanted.topics, lang, view))
            for energy in span.devices
            if energy.key in span.cycles
        ] or [(texts["assistant.facts.house"], [texts["assistant.facts.none"]])]
    if simple and not wanted.devices and not wanted.which and "share" in wanted.topics:
        alone_on_grid = not (house.solar or house.batteries)
        parts.insert(0, (texts["assistant.facts.house"], _share(span.balance, alone_on_grid, lang)))
    elif not wanted.devices and wanted.topics & {"energy", "cost", "share"}:
        energies = flows_asked(plain, lang) if "energy" in wanted.topics else []
        found = balance_facts(
            span.balance, lang, energies if simple else None, cost="cost" in wanted.topics
        )
        # Sans lui, « quelle consommation n'est mesurée par aucun appareil ? » ne recevait que le
        # total de la maison (30/12/2026).
        if found and not simple and "energy" in wanted.topics and span.unmeasured is not None:
            value = energy_text(span.unmeasured.energy_kwh, lang)
            found = [*found, texts["assistant.facts.unmeasured"].format(value=value)]
        if found and not simple:
            of = texts["assistant.facts.estimated_of"]
            guessed = estimate_texts(span, lang).items()
            found = [*found, *(of.format(device=name, text=text) for name, text in guessed)]
        parts.insert(0, (texts["assistant.facts.house"], found or [texts["assistant.facts.none"]]))
    if not parts:
        return None
    lines = [texts["assistant.facts.head"].format(period=period)]
    lines += [f"{name} : {' ; '.join(values)}." for name, values in parts]
    since = house_history.first_month(state)
    shown = [known[key] for key in wanted.devices if key in known]
    about = About(
        # Même sans mesure ici : « Et le mois dernier ? » porte sur les mêmes appareils.
        devices=list(wanted.devices),
        topics=sorted(wanted.topics),
        current=span.with_today,
        earlier=since is not None and since < first.replace(day=1),
        cycles=any(span.cycles[e.key].count for e in shown if e.key in span.cycles),
        priced=(
            any(e.priced_cost_eur is not None for e in shown)
            if shown
            else span.balance.cost_eur is not None
        ),
        first=first,
        last=last,
    )
    answer = written(period, parts, lang) if simple else None
    return Found(" ".join([*lines, texts["assistant.facts.rule"]]), about, alone, answer, period)


def _tariff_day(
    own: Said,
    plain: str,
    text: str,
    history: Sequence[HistoryLine],
    house: house_history.House,
    today: date,
    lang: Language,
) -> tuple[Literal["today", "tomorrow"], bool] | None:
    """Jour dont la question demande le prix du kWh, et si elle ne demande que lui ; ``None`` :
    autre chose, ou un jour dont le prix n'est pas connu ici."""
    words = WORDS[lang]
    tomorrow = _has(DAY_WORDS[lang].tomorrow, plain)
    if own.devices or (own.span is not None and own.span != (today, today)):
        return None
    if not own.tariff:  # « Et demain ? », « Et en heures creuses ? » après une question de prix
        last = next((line.content for line in reversed(history) if line.role == "user"), "")
        if not own.follows or own.topics or own.house or own.now:
            return None
        if not _has(words.tariff, _plain(last.replace("\u2019", "'"))):
            return None
    rest = re.sub(rf"\b(?:{words.tariff}|{words.rates})\b", " ", plain)
    names = [device.name for device in house.home.devices]
    simple = plain_question(rest, names, lang, dated=own.span is not None, planned=True)
    if not simple and (not own.tariff or _has(words.other, plain)):
        return None
    # « Et ? » seul, ou une suite dont rien ne dit qu'elle parle encore du prix.
    if not own.tariff and not (tomorrow or own.span or _has(words.rates, plain)):
        return None
    return ("tomorrow" if tomorrow else "today"), simple


async def _tariff(
    state: Any, day: Literal["today", "tomorrow"], simple: bool, lang: Language
) -> Found:
    """Prix du kWh d'aujourd'hui ou de demain, ceux de ``get_tariff``. Constaté le 28/12/2026 :
    laissé aux outils, qwen3 n'en appelait aucun une fois sur deux et inventait un prix."""
    texts = catalog(lang)
    found = await tariff_of_day(state, day, lang)
    head = texts["assistant.facts.tariff"].format(day=found["day"])
    text = f"{head} : {json.dumps(found, ensure_ascii=False)} {texts['assistant.facts.rule']}"
    ranges: dict[tuple[str, str], list[str]] = {}
    for price in found["prices"]:
        key = (price.get("period", found["tariff"]), price["price"])
        ranges.setdefault(key, []).append(f"{price['start']}-{price['end']}")
    # Prix du jour pas encore publiés, couleur du jour, prix dynamiques : au modèle de le dire.
    if not simple or found.keys() & {"note", "color"} or len(ranges) > MOST_COMPARED:
        return Found(text, None, alone=True)
    lines = []
    for (name, price), hours in ranges.items():
        when = f" ({', '.join(hours)})" if len(ranges) > 1 else ""
        lines.append(f"- {capitalized(name)}{when} : {price}")
    return Found(text, None, True, in_sentence(f"**{head}**\n\n" + "\n".join(lines), lang))


def _cyclic(
    devices: Sequence[HomeDevice],
    own: Said,
    wanted: Asked | None,
    history: Sequence[HistoryLine],
    subject: About | None,
    state: Any,
    today: date,
    lang: Language,
) -> list[str]:
    """Appareils dont la question demande les cycles à venir : les siens, sinon ceux dont on
    parlait, sinon tous ceux qui en font."""
    if "cycles" not in own.topics:
        return []
    keys = own.devices or (wanted.devices if wanted is not None else ())
    if not keys and not own.house:
        if subject is not None:
            keys = tuple(subject.devices)
        else:
            before = (
                said(state, line.content, devices, today, lang)
                for line in reversed(history)
                if line.role == "user"
            )
            keys = next((b.devices for b in before if b.devices or b.house), ())
    chosen = [d.name for d in devices if d.key in keys]
    return chosen or [d.name for d in devices if d.kind in WORDS[lang].kinds]


def _outlook_answer(
    ahead: Outlook, plain: str, own: Said, history: Sequence[HistoryLine], lang: Language
) -> str:
    """Les chiffres demandés de la journée ; « Et demain ? » reprend ce que demandait la question
    d'avant, à défaut toute la journée."""

    def wanted(text: str) -> list[str]:
        names = []
        if _has(WORDS[lang].topics["cycles"], text):
            names.append("cycles")
        if _has(DAY_WORDS[lang].weather, text):
            names += ["weather", "production"]
        if _has(WORDS[lang].topics["cost"], text):
            names.append("cost")
        elif _has(WORDS[lang].topics["energy"], text):
            names += flows_asked(text, lang)
        return names

    chosen = wanted(plain)
    if not chosen and own.follows:
        last = next((line.content for line in reversed(history) if line.role == "user"), "")
        chosen = wanted(_plain(last.replace("\u2019", "'")))
    values = [value for name, value in ahead.items if name in chosen]
    values = values or [value for _, value in ahead.items]
    return in_sentence(f"**{ahead.head.rstrip(' :')}**\n\n{sentences(values)}", lang)


def _which_figure(
    own: Said, house: house_history.House, today: date, lang: Language, now: datetime
) -> Found | None:
    """« Et en octobre ? » sans rien avant : demander de quoi il s'agit, plutôt que deviner."""
    if own.topics or own.other or own.now or not (own.span or own.devices):
        return None
    texts = catalog(lang)
    first, last = own.span or (today.replace(day=1), today)
    shown = [d for d in house.home.devices if d.key in own.devices]
    about = About(
        devices=[d.key for d in shown],
        current=first <= today <= last,
        cycles=any(d.kind in WORDS[lang].kinds for d in shown),
        priced=True,
        first=first,
        last=last,
    )
    return Found("", about, answer=texts["assistant.facts.which"])
