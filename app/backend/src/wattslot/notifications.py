"""Notifications personnalisables (lot 5.6, point n° 6).

Un catalogue de notifications activables, chacune avec son appareil ``notify.*`` (celui commun
par défaut) et ses heures de silence, envoyées par HA après chaque calcul planifié. Rien n'est
activé par défaut, pour ne pas doubler la v1 tant qu'elle notifie, sauf les alertes de
ressources.

La recommandation du jour (PR 1), avec son rythme : à chaque calcul (comme la v1), seulement
quand le plan change, ou une fois par jour à une heure donnée. Pendant les heures de silence,
une notification est sautée, pas différée ; celle « quand le plan change » ou « une fois par
jour » part au premier calcul après le silence, puisqu'elle n'a pas encore été envoyée.

Les quatre autres (PR 2, conditions et textes dans ``notification_events``) partent une seule
fois par clé (équipement, cause…) et par jour : « lancez X maintenant », écart au plan, batterie
pleine avant midi, prévision de demain qui chute.

Le planning de la semaine part les jours choisis, une fois, au premier calcul à partir de
l'heure choisie : les appareils prévus jour par jour, d'après la vue Semaine. Celle-ci a besoin
de l'état de l'application ; ``dispatch`` et ``send_test`` la reçoivent donc par ``week_of``.

La charge complète de la batterie (issue 462) part la veille du jour d'une option à régler, une
fois, au premier calcul à partir de l'heure choisie ; qu'elle n'est pas possible, une seule fois
par échéance. Elle lit l'avis gardé avec le plan de l'horizon.

Le cycle inhabituel (31/12/2026) part une seule fois par cycle, au premier calcul après sa fin.
Pendant les heures de silence, il attend leur fin au lieu d'être sauté : c'est peut-être une
panne. Rien pour un cycle fini depuis plus d'un jour, ou avant l'activation.

Les alertes de ressources (disque, mémoire, calcul lent : problèmes du diagnostic), seules
activées par défaut, partent une fois par alerte et par jour tant qu'elles durent.

Les heures de sommeil (note 44, 01/01/2027) sont communes à toute la maison : une notification les
suit (``follows_sleep``), garde ses propres heures de silence, ou n'en a pas. ``quiet_hours`` est
toujours le silence qui s'applique : rien d'autre n'est à lire avant un envoi, et une version
d'avant, qui ignore les deux champs ajoutés, garde les mêmes heures.

Les réglages sont gardés dans ``app_settings`` ; sans réglage enregistré, ceux d'avant le lot
5.6 (``notify_service`` et ``notify_language`` des réglages du calcul) s'appliquent.
"""

import hashlib
import json
import sqlite3
from collections.abc import Awaitable, Callable, Mapping, Set
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Any, Literal, get_args
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field, model_validator

from wattslot import notification_events as events
from wattslot.home_assistant import HomeAssistantClient
from wattslot.languages import Language, clock
from wattslot.notify_target import notify
from wattslot.planning import declared, ended
from wattslot.planning.full_charge import ADVICE_KEY, FullChargeAdvice, FullChargeOption
from wattslot.planning.recommendation import has_appliances, recommendation, signature, title
from wattslot.planning.sources import load_settings
from wattslot.planning.store import PlanStore
from wattslot.unmetered import AnnouncedRun, announced_runs
from wattslot.views.week import WeekView

SETTINGS_KEY = "notifications"
SLEEP_KEY = "sleep_hours"
# Service ou entité ``notify.*``, ou script de HA (``script.*``, issue #444).
SERVICE_PATTERN = r"^(notify|script)\.[a-z0-9_]+$"

Kind = Literal[
    "recommendation",
    "device_now",
    "plan_gap",
    "battery_full",
    "forecast_drop",
    "week",
    "full_charge",
    "unusual_cycle",
    "resources",
]
# Après chaque calcul ; « appareil à lancer » part à la minute, avec son avance (``reminders``).
EVENT_KINDS: tuple[Kind, ...] = ("plan_gap", "battery_full", "forecast_drop")
FORECAST_KEY = "notifications_forecast_reference"  # plus haute prévision vue pour demain
UNUSUAL_KEY = "notifications_unusual_since"  # quand le cycle inhabituel a été activé
LONG_KEY = "notifications_long_since"  # quand son option des cycles trop longs l'a été
UNUSUAL_AGE = timedelta(days=1)  # fini depuis plus longtemps : plus rien à regarder sur place
MOVED = timedelta(minutes=30)  # départ d'un cycle déplacé depuis l'envoi, comme pour les notes
Cadence = Literal["every_run", "when_changed", "daily"]
Weekday = Annotated[int, Field(ge=0, le=6)]  # lundi = 0, comme ``date.weekday()``
# Vue Semaine dans une langue (``views.routes.week_view_of`` sur l'état de l'application).
WeekOf = Callable[[str], Awaitable[WeekView | None]]
# Alertes de ressources du diagnostic (disque, mémoire, calcul lent) en phrases, dans une langue ;
# avec ``True``, un exemple s'il n'y en a aucune (envoi d'essai).
AlertsOf = Callable[[str, bool], Awaitable[list[events.Candidate]]]
# Cycles à vérifier finis depuis ce moment (``house_history.alerts_to_send``).
UnusualOf = Callable[[datetime], Awaitable[list[events.UnusualCycle]]]


class QuietHours(BaseModel):
    """Heures de silence [début, fin[ ; elles passent minuit si la fin précède le début."""

    start: time = time(22, 0)
    end: time = time(7, 0)

    def contains(self, moment: time) -> bool:
        if self.start <= self.end:
            return self.start <= moment < self.end
        return moment >= self.start or moment < self.end


class SleepHours(QuietHours):
    """Heures de sommeil de la maison, à son heure. ``configured`` : déjà activées une fois ;
    l'écran ne propose ses choix qu'à la première activation. ``lights_out`` : pendant ces heures,
    la lumière s'éteint dans la maison dessinée, sur tous les écrans."""

    enabled: bool = False
    configured: bool = False
    lights_out: bool = True

    @model_validator(mode="after")
    def _not_empty(self) -> "SleepHours":
        if self.start == self.end:
            raise ValueError("start and end must differ")
        return self

    def silence(self) -> QuietHours | None:
        return QuietHours(start=self.start, end=self.end) if self.enabled else None


class Rule(BaseModel):
    enabled: bool = False
    service: str | None = Field(default=None, pattern=SERVICE_PATTERN)  # aucun : le commun
    # Silence qui s'applique ; celui des heures de sommeil quand la notification les suit.
    quiet_hours: QuietHours | None = None
    follows_sleep: bool = False
    own_hours: QuietHours | None = None  # ses propres heures, gardées tant qu'elle les suit


class RecommendationRule(Rule):
    # « Quand le plan change » par défaut : « à chaque calcul » (la v1, n8n chaque heure) envoyait
    # une vingtaine de messages par jour, surtout « aucun appareil à lancer » (issue #224).
    cadence: Cadence = "when_changed"
    daily_at: time = time(7, 0)  # rythme « une fois par jour »
    # Aussi la veille au soir, le plan de demain, à partir de cette heure ; aucune : pas d'envoi.
    # Un départ de nuit était annoncé par la recommandation du matin, trop tard (15/12/2026).
    evening_at: time | None = None


class DeviceNowRule(Rule):
    """« Lancez X » (18/12/2026) : annoncé ``lead_min`` minutes avant le départ prévu, par pas
    de 5, puis tous les ``repeat_min`` jusqu'à l'heure ; à l'heure même avec une avance nulle.
    Le rappel est plus fréquent que l'avance : sinon, il n'y aurait rien à rappeler."""

    lead_min: int = Field(default=15, ge=0, le=120, multiple_of=5)
    repeat_min: int | None = Field(default=None, ge=5, le=115, multiple_of=5)
    # Aussi les équipements sans capteur que l'utilisateur a annoncés. Désactivé par défaut : il
    # connaît déjà l'heure, et rien ne dit s'ils tournent.
    announced: bool = False

    @model_validator(mode="after")
    def _repeat_shorter_than_lead(self) -> "DeviceNowRule":
        if self.repeat_min is not None and self.repeat_min >= self.lead_min:
            raise ValueError("repeat_min must be shorter than lead_min")
        return self


class WeekRule(Rule):
    weekdays: list[Weekday] = Field(default=[6], min_length=1)  # dimanche par défaut
    at: time = time(18, 0)


class FullChargeRule(Rule):
    at: time = time(18, 0)  # la veille, à partir de cette heure : avant la nuit


class UnusualRule(Rule):
    # Aussi les cycles trop longs. Désactivé : la durée suit l'usage, elle trahit peu les pannes.
    long: bool = False


class NotificationSettings(BaseModel):
    service: str | None = Field(default=None, pattern=SERVICE_PATTERN)  # appareil commun
    language: Language = "fr"  # une des six langues (lot 5.7)
    recommendation: RecommendationRule = RecommendationRule()
    device_now: DeviceNowRule = DeviceNowRule()
    plan_gap: Rule = Rule()
    battery_full: Rule = Rule()
    forecast_drop: Rule = Rule()
    week: WeekRule = WeekRule()
    full_charge: FullChargeRule = FullChargeRule()
    unusual_cycle: UnusualRule = UnusualRule()
    # Seule activée par défaut : une alerte de ressources ne double rien de la v1.
    resources: Rule = Rule(enabled=True)

    def service_of(self, kind: Kind) -> str | None:
        rule: Rule = getattr(self, kind)
        return rule.service or self.service

    def active(self) -> bool:
        """Au moins une notification activée qui a un appareil (le sien ou le commun). Les
        alertes de ressources, activées par défaut, ne comptent pas : la mise en route attend un
        choix de l'utilisateur."""
        return any(
            getattr(self, kind).enabled and self.service_of(kind) is not None
            for kind in get_args(Kind)
            if kind != "resources"
        )


def load_sleep(database: sqlite3.Connection) -> SleepHours:
    row = database.execute("SELECT value FROM app_settings WHERE key = ?", (SLEEP_KEY,)).fetchone()
    return SleepHours.model_validate_json(row[0]) if row else SleepHours()


def _with_sleep(settings: NotificationSettings, sleep: SleepHours) -> NotificationSettings:
    """Le silence qui s'applique à chaque notification, d'après les heures de sommeil."""
    changed: dict[str, Rule] = {}
    for kind in get_args(Kind):
        rule: Rule = getattr(settings, kind)
        if rule.follows_sleep:
            changed[kind] = rule.model_copy(update={"quiet_hours": sleep.silence()})
        elif rule.own_hours is not None:
            changed[kind] = rule.model_copy(update={"own_hours": None})
    return settings.model_copy(update=changed)


def _following(
    settings: NotificationSettings, follows: Mapping[Kind, bool]
) -> NotificationSettings:
    """Celles de ``follows`` suivent les heures de sommeil, ou retrouvent les leurs."""
    changed: dict[str, Rule] = {}
    for kind, wanted in follows.items():
        rule: Rule = getattr(settings, kind)
        if wanted and not rule.follows_sleep:
            patch = {"follows_sleep": True, "own_hours": rule.quiet_hours}
        elif not wanted and rule.follows_sleep:
            patch = {"follows_sleep": False, "quiet_hours": rule.own_hours, "own_hours": None}
        else:
            continue
        changed[kind] = rule.model_copy(update=patch)
    return settings.model_copy(update=changed)


def save_sleep(
    database: sqlite3.Connection, sleep: SleepHours, follows: Mapping[Kind, bool] | None = None
) -> None:
    """Enregistre les heures de sommeil, ramenées à la minute, et celles des
    notifications dont le choix change (``follows``), d'un seul coup. Les autres restent telles
    quelles : un choix fait ailleurs depuis l'ouverture de la page n'est pas défait."""
    before = load_sleep(database)
    kept = SleepHours(
        start=sleep.start.replace(second=0, microsecond=0, tzinfo=None),
        end=sleep.end.replace(second=0, microsecond=0, tzinfo=None),
        enabled=sleep.enabled,
        configured=sleep.enabled or before.configured,
        # Absent d'une page ouverte avant ce choix : celui enregistré reste.
        lights_out=sleep.lights_out
        if "lights_out" in sleep.model_fields_set
        else before.lights_out,
    )
    settings = _following(load(database), follows or {})
    with database:
        for key, value in (
            (SLEEP_KEY, kept.model_dump_json()),
            (SETTINGS_KEY, _with_sleep(settings, kept).model_dump_json()),
        ):
            database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )


def load(database: sqlite3.Connection) -> NotificationSettings:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    if row:
        return _with_sleep(
            NotificationSettings.model_validate(json.loads(row[0])), load_sleep(database)
        )
    # Réglages d'avant le lot 5.6 : la recommandation part si un service est choisi.
    planning = load_settings(database)
    return NotificationSettings(
        service=planning.notify_service,
        language=planning.notify_language,
        recommendation=RecommendationRule(enabled=planning.notify_service is not None),
    )


def save(
    database: sqlite3.Connection, settings: NotificationSettings, now: datetime | None = None
) -> None:
    settings = _with_sleep(settings, load_sleep(database))
    before, rule = load(database).unusual_cycle, settings.unusual_cycle
    activated = [UNUSUAL_KEY] if rule.enabled and not before.enabled else []
    if rule.long and not before.long:
        activated.append(LONG_KEY)
    with database:
        for key in activated:
            database.execute(
                "INSERT INTO app_settings VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps((now or datetime.now(UTC)).isoformat())),
            )
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, settings.model_dump_json()),
        )


def _fingerprint(message: str) -> str:
    return hashlib.sha256(message.encode("utf-8")).hexdigest()


def last_sent(database: sqlite3.Connection, kind: str, key: str) -> tuple[str, str] | None:
    """Jour et empreinte du dernier envoi de cette notification."""
    row = database.execute(
        "SELECT day, fingerprint FROM notifications_sent WHERE kind = ? AND key = ? "
        "ORDER BY sent_at DESC LIMIT 1",
        (kind, key),
    ).fetchone()
    return (row[0], row[1]) if row else None


def record(
    database: sqlite3.Connection, kind: str, key: str, now: datetime, day: str, message: str
) -> None:
    """Note l'envoi ; ``message`` : le texte envoyé, ou ce qui en fait un envoi nouveau (la
    signature du plan, pour la recommandation)."""
    with database:
        database.execute(
            "INSERT INTO notifications_sent (kind, key, day, sent_at, fingerprint) "
            "VALUES (?, ?, ?, ?, ?) "
            "ON CONFLICT(kind, key, day) DO UPDATE SET "
            "sent_at = excluded.sent_at, fingerprint = excluded.fingerprint",
            (kind, key, day, now.isoformat(), _fingerprint(message)),
        )


def due(
    rule: RecommendationRule,
    previous: tuple[str, str] | None,
    local: datetime,
    message: str,
    appliances: bool = True,
) -> bool:
    """La recommandation part-elle à ce calcul, selon son rythme ? ``message`` : ce qui est
    comparé au dernier envoi (la signature du plan) ; ``appliances`` : le plan place au moins un
    équipement."""
    if rule.cadence == "every_run":
        # « Aucun équipement à placer » n'est pas répété à chaque calcul : renvoyé seulement si
        # le plan a changé depuis (jour, plages, avertissements) ; issue #224.
        return appliances or previous is None or previous[1] != _fingerprint(message)
    if rule.cadence == "when_changed":
        return previous is None or previous[1] != _fingerprint(message)
    return local.time() >= rule.daily_at and (
        previous is None or previous[0] != local.date().isoformat()
    )


def evening_due(
    rule: RecommendationRule, previous: tuple[str, str] | None, local: datetime
) -> bool:
    """La recommandation de demain part-elle à ce calcul : l'heure du soir passée, pas encore
    envoyée ce soir ?"""
    return (
        rule.evening_at is not None
        and local.time() >= rule.evening_at
        and (previous is None or previous[0] != local.date().isoformat())
    )


def week_due(rule: WeekRule, previous: tuple[str, str] | None, local: datetime) -> bool:
    """Le planning de la semaine part-il à ce calcul : un jour choisi, à partir de l'heure
    choisie, pas encore envoyé ce jour-là ?"""
    return (
        local.weekday() in rule.weekdays
        and local.time() >= rule.at
        and (previous is None or previous[0] != local.date().isoformat())
    )


class Sent(BaseModel):
    kind: Kind
    service: str
    message: str


def notification_title(kind: Kind, lang: str) -> str:
    return title(lang) if kind == "recommendation" else events.text(lang, f"{kind}.title")


TOMORROW = "recommendation_tomorrow"  # recommandation de demain, pour un script (``kind``)


async def send(
    client: HomeAssistantClient,
    service: str,
    kind: Kind,
    message: str,
    lang: str,
    tomorrow: bool = False,
    heading: str | None = None,
) -> None:
    """Notification par un service ``notify.*`` de HA, une entité ``notify.*`` ou un script.
    ``tomorrow`` : la recommandation du soir, sur le plan de demain ; ``heading`` : un titre
    propre à ce message."""
    if tomorrow:
        await notify(client, service, title(lang, tomorrow=True), message, TOMORROW)
        return
    await notify(client, service, heading or notification_title(kind, lang), message, kind)


def tomorrow_plan_of(tomorrow: dict[str, Any] | None, local: datetime) -> dict[str, Any] | None:
    """Plan de demain s'il est bien celui du lendemain de ``local`` (un plan gardé d'un autre jour
    n'est pas annoncé)."""
    if tomorrow is None:
        return None
    day = str(tomorrow.get("date_cible"))
    return tomorrow if day == (local.date() + timedelta(days=1)).isoformat() else None


def full_charge_advice(store: PlanStore) -> FullChargeAdvice | None:
    """Avis de charge complète gardé avec le plan de l'horizon, sans les options ignorées dans
    Planning (``full_charge_dismissed``) ; aucun s'il est illisible."""
    from wattslot import full_charge_dismissed

    horizon = store.load("horizon")
    found = horizon.content.get(ADVICE_KEY) if horizon is not None else None
    if not isinstance(found, dict):
        return None
    try:
        advice = FullChargeAdvice.model_validate(found)
    except ValueError:
        return None
    return full_charge_dismissed.filtered(advice, full_charge_dismissed.load(store.database))


def already_sent(database: sqlite3.Connection, kind: str, key: str, day: str) -> bool:
    row = database.execute(
        "SELECT 1 FROM notifications_sent WHERE kind = ? AND key = ? AND day = ?",
        (kind, key, day),
    ).fetchone()
    return row is not None


def unusual_since(database: sqlite3.Connection, now: datetime, key: str) -> datetime:
    """Les cycles finis avant ce moment ne sont pas annoncés."""
    row = database.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    recent = now - UNUSUAL_AGE
    return max(recent, datetime.fromisoformat(json.loads(row[0]))) if row else recent


def cycle_sent(database: sqlite3.Connection, found: events.UnusualCycle) -> bool:
    """Déjà annoncé, même si son départ a bougé depuis (cycle séparé ou réuni autrement)."""
    rows = database.execute(
        "SELECT day FROM notifications_sent WHERE kind = 'unusual_cycle' AND key = ?",
        (found.device,),
    ).fetchall()
    return any(found.start - MOVED <= datetime.fromisoformat(day) < found.end for (day,) in rows)


def forecast_reference(database: sqlite3.Connection, state: dict[str, Any] | None) -> float | None:
    """Plus haute prévision vue jusque-là pour demain (avant celle-ci), puis mise à jour."""
    if state is None:
        return None
    day = str(state.get("date_cible"))
    kwh = events.tomorrow_production(state)
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (FORECAST_KEY,)
    ).fetchone()
    stored = json.loads(row[0]) if row else {}
    reference = stored.get("kwh") if stored.get("day") == day else None
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (FORECAST_KEY, json.dumps({"day": day, "kwh": max(kwh, reference or 0.0)})),
        )
    return float(reference) if reference is not None else None


def candidates(
    kind: Kind,
    today: dict[str, Any] | None,
    tomorrow: dict[str, Any] | None,
    reference: float | None,
    local: datetime,
    lang: str,
    next_run_min: int | None = None,
    declared: Set[str] = frozenset(),
    ended: Set[str] = frozenset(),
) -> list[events.Candidate]:
    if kind == "forecast_drop":
        return events.forecast_drop(tomorrow, reference, lang) if tomorrow else []
    if today is None:
        return []
    if kind == "device_now":
        return events.device_now(today, local, lang, next_run_min, declared | ended)
    if kind == "plan_gap":
        return events.plan_gap(today, local, lang, ended)
    return events.battery_full(today, local, lang)


def _next_run(database: sqlite3.Connection, local: datetime) -> int | None:
    """Minutes d'ici le prochain calcul horaire ; ``None`` sans calcul automatique."""
    planning = load_settings(database)
    if not planning.scheduler_enabled:
        return None
    return (planning.run_minute - local.minute - 1) % 60 + 1


def announced_on(
    database: sqlite3.Connection, day: date, lang: str, after_min: int = -1
) -> list[str]:
    """Équipements sans capteur annoncés pour ``day`` et partant après ``after_min``, en toutes
    lettres."""
    runs = announced_runs(database, day, day).get(day, [])
    return [events.announced_text(run, lang) for run in runs if run.start_hour * 60 > after_min]


def still_announced(database: sqlite3.Connection, local: datetime, lang: str) -> list[str]:
    """… pour aujourd'hui, dont l'heure de départ est à venir."""
    return announced_on(database, local.date(), lang, local.hour * 60 + local.minute)


def quiet(rule: Rule, local: datetime) -> bool:
    return rule.quiet_hours is not None and rule.quiet_hours.contains(local.time())


_quiet = quiet


async def dispatch(
    client: HomeAssistantClient,
    database: sqlite3.Connection,
    now: datetime,
    zone: ZoneInfo,
    errors: list[str] | None = None,
    week_of: WeekOf | None = None,
    alerts_of: AlertsOf | None = None,
    unusual_of: UnusualOf | None = None,
) -> list[Sent]:
    """Notifications à envoyer après un calcul planifié ; renvoie celles envoyées. Avec
    ``errors`` (bilan du calcul), l'échec d'une notification y est noté sans empêcher les autres ;
    sans, il remonte. Sans ``week_of``, pas de planning de la semaine ; sans ``alerts_of``, pas
    d'alerte de ressources. Une alerte part une fois par jour tant qu'elle dure."""
    settings = load(database)
    local = now.astimezone(zone)
    lang = settings.language
    store = PlanStore(database)
    today_plan, tomorrow_plan = store.load("today"), store.load("tomorrow")
    # Calcul de minuit échoué : le plan gardé est encore celui de la veille, rien n'en est annoncé.
    today = today_plan.content if today_plan and today_plan.day == local.date() else None
    tomorrow = tomorrow_plan.content if tomorrow_plan else None
    # Toujours tenue à jour, même désactivée : la baisse se mesure dès qu'on l'active.
    reference = forecast_reference(database, tomorrow)
    sent: list[Sent] = []

    def failed(kind: Kind, exc: Exception) -> None:
        if errors is None:
            raise exc
        errors.append(f"notification {kind} : {type(exc).__name__}: {exc}")

    async def deliver(
        kind: Kind,
        key: str,
        day: str,
        message: str,
        service: str,
        mark: str | None = None,
        tomorrow: bool = False,
        heading: str | None = None,
    ) -> None:
        await send(client, service, kind, message, lang, tomorrow, heading)
        record(database, kind, key, now, day, message if mark is None else mark)
        sent.append(Sent(kind=kind, service=service, message=message))

    rule = settings.recommendation
    service = settings.service_of("recommendation")
    if rule.enabled and service is not None and today is not None and not _quiet(rule, local):
        message = recommendation(today, lang, still_announced(database, local, lang))
        # « Quand le plan change » : jugé sur ce qu'il y a à faire, pas sur le texte entier.
        mark = signature(today)
        previous = last_sent(database, "recommendation", "plan")
        if due(rule, previous, local, mark, has_appliances(today)):
            try:
                await deliver(
                    "recommendation", "plan", local.date().isoformat(), message, service, mark
                )
            except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
                failed("recommendation", exc)
    # La veille au soir, le plan de demain : une fois par soir, à partir de l'heure choisie.
    evening = tomorrow_plan_of(tomorrow, local)
    if (
        rule.enabled
        and service is not None
        and evening is not None
        and not _quiet(rule, local)
        and evening_due(rule, last_sent(database, "recommendation", "tomorrow"), local)
    ):
        day = local.date() + timedelta(days=1)
        try:
            await deliver(
                "recommendation",
                "tomorrow",
                local.date().isoformat(),
                recommendation(evening, lang, announced_on(database, day, lang), tomorrow=True),
                service,
                tomorrow=True,
            )
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed("recommendation", exc)

    done = ended.cycles((today or {}).get("planning", []), ended.load(database, local.date()))
    for kind in EVENT_KINDS:
        event_rule: Rule = getattr(settings, kind)
        service = settings.service_of(kind)
        if not event_rule.enabled or service is None or _quiet(event_rule, local):
            continue
        try:
            for found in candidates(
                kind,
                today,
                tomorrow,
                reference,
                local,
                lang,
                _next_run(database, local),
                declared.load(database, local.date()),
                done,
            ):
                if not already_sent(database, kind, found.key, found.day):
                    await deliver(kind, found.key, found.day, found.message, service)
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed(kind, exc)

    week_rule = settings.week
    service = settings.service_of("week")
    if (
        week_rule.enabled
        and service is not None
        and week_of is not None
        and not _quiet(week_rule, local)
        and week_due(week_rule, last_sent(database, "week", "plan"), local)
    ):
        try:
            view = await week_of(lang)
            text = events.week(view, local, lang) if view is not None else None
            if text is not None:  # sans plan, il partira au calcul suivant
                await deliver("week", "plan", local.date().isoformat(), text, service)
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed("week", exc)

    charge_rule = settings.full_charge
    service = settings.service_of("full_charge")
    if (
        charge_rule.enabled
        and service is not None
        and not _quiet(charge_rule, local)
        and local.time() >= charge_rule.at
    ):
        try:
            # Une option programmée (lot 5) est appliquée par le script : rien à régler.
            from wattslot.planning.runner import programmed_option

            advice = None if programmed_option(database) else full_charge_advice(store)
            for found in events.full_charge(advice, local, lang):
                if not already_sent(database, "full_charge", found.key, found.day):
                    await deliver(
                        "full_charge",
                        found.key,
                        found.day,
                        found.message,
                        service,
                        heading=found.title,
                    )
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed("full_charge", exc)

    cycle_rule = settings.unusual_cycle
    service = settings.service_of("unusual_cycle")
    if (
        cycle_rule.enabled
        and service is not None
        and unusual_of is not None
        and not _quiet(cycle_rule, local)
    ):
        try:
            long_since = unusual_since(database, now, LONG_KEY)
            for cycle in await unusual_of(unusual_since(database, now, UNUSUAL_KEY)):
                if cycle.long and not (cycle_rule.long and cycle.end >= long_since):
                    continue
                if not cycle_sent(database, cycle):
                    said = events.unusual_cycle(cycle, local, lang)
                    await deliver(
                        "unusual_cycle",
                        said.key,
                        said.day,
                        said.message,
                        service,
                        heading=said.title,
                    )
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed("unusual_cycle", exc)

    alert_rule = settings.resources
    service = settings.service_of("resources")
    if (
        alert_rule.enabled
        and service is not None
        and alerts_of is not None
        and not _quiet(alert_rule, local)
    ):
        try:
            for found in await alerts_of(lang, False):
                if not already_sent(database, "resources", found.key, found.day):
                    await deliver("resources", found.key, found.day, found.message, service)
        except Exception as exc:  # noqa: BLE001 — noté, les autres continuent
            failed("resources", exc)
    return sent


# Exemples des envois d'essai quand la condition n'est pas réunie au moment de l'essai ; une
# heure vide prend celle de l'essai.
SAMPLES: dict[Kind, tuple[str, dict[str, str]]] = {
    "device_now": ("device_now", {"device": "Lave-linge", "time": "", "kwh": "1.0"}),
    "plan_gap": ("plan_gap.cycle", {"device": "Lave-linge", "time": ""}),
    "battery_full": ("battery_full", {"time": ""}),
    "forecast_drop": ("forecast_drop", {"kwh": "6.0", "reference": "12.0", "gap": "-50"}),
}


def _sample_advice(local: datetime) -> FullChargeAdvice:
    """Exemple d'essai : une charge réseau cette nuit, de 4h à 6h, sans surcoût."""
    tomorrow = local.date() + timedelta(days=1)
    option = FullChargeOption(
        kind="grid", day=tomorrow, from_hour=4, to_hour=6, cost_eur=0.0, full_hour=6
    )
    return FullChargeAdvice(due=tomorrow, status="variant", options=[option], from_grid=True)


def _sample_cycle(local: datetime) -> events.UnusualCycle:
    """Exemple d'essai : un chauffe-eau qui vient de finir."""
    return events.UnusualCycle(
        "sample", "Chauffe-eau", local - timedelta(minutes=145), local, 2050, 720
    )


def _announced_example(database: sqlite3.Connection, local: datetime, lang: str) -> str:
    """Essai de « Lancez X » pour un équipement sans capteur : la prochaine marche annoncée
    aujourd'hui, sinon un exemple."""
    day = local.date()
    now_min = local.hour * 60 + local.minute
    runs = announced_runs(database, day, day).get(day, [])
    run = next(
        (run for run in runs if run.start_hour * 60 > now_min),
        AnnouncedRun(device="Climatisation", icon="AirConditioner", start_hour=14, end_hour=16),
    )
    return events.announced_message(run, lang)


def sample(kind: Kind, local: datetime, lang: str) -> str:
    key, params = SAMPLES[kind]
    moment = clock(local.hour * 60 + local.minute, lang)
    return events.text(lang, key, **{name: value or moment for name, value in params.items()})


async def send_test(
    client: HomeAssistantClient,
    database: sqlite3.Connection,
    kind: Kind,
    now: datetime | None = None,
    zone: ZoneInfo | None = None,
    week_of: WeekOf | None = None,
    alerts_of: AlertsOf | None = None,
    unusual_of: UnusualOf | None = None,
) -> Sent:
    """Envoi d'essai, tout de suite, sans heures de silence ni rythme, et sans le noter. La
    recommandation est celle du plan du jour, le planning de la semaine celui de la vue Semaine ;
    les autres, marquées « [Essai] », une candidate du moment s'il y en a, sinon un exemple.
    Les alertes de ressources : celles du moment, sinon un exemple, marquées « [Essai] ».
    ``LookupError`` : « no_notify_service », « no_plan » ou « no_week » ; « read_only » sur une
    version d'essai, qui n'envoie rien : l'écran disait « envoyé » pour un message jamais parti."""
    settings = load(database)
    lang = settings.language
    service = settings.service_of(kind)
    if service is None:
        raise LookupError("no_notify_service")
    if client.read_only:
        raise LookupError("read_only")
    plan = PlanStore(database).load("today")
    if kind == "week":
        local = (now or datetime.now(zone)).astimezone(zone)
        view = await week_of(lang) if week_of is not None else None
        week_message = events.week(view, local, lang) if view is not None else None
        if week_message is None:
            raise LookupError("no_week")
        message = week_message
    elif kind == "resources":
        alerts = await alerts_of(lang, True) if alerts_of is not None else []
        if not alerts:
            raise LookupError("no_plan")
        message = events.text(lang, "test", message=alerts[0].message)
    elif kind == "recommendation":
        if plan is None:
            raise LookupError("no_plan")
        local = (now or datetime.now(zone)).astimezone(zone)
        message = recommendation(plan.content, lang, still_announced(database, local, lang))
    elif kind == "full_charge":
        # L'option du moment si l'avis en a une pour demain, sinon un exemple.
        local = (now or datetime.now(zone)).astimezone(zone)
        found = events.full_charge(full_charge_advice(PlanStore(database)), local, lang)
        example = events.full_charge(_sample_advice(local), local, lang)
        candidate = (found or example)[0]
        message = events.text(lang, "test", message=candidate.message)
        await send(client, service, kind, message, lang, heading=candidate.title)
        return Sent(kind=kind, service=service, message=message)
    elif kind == "unusual_cycle":
        local = (now or datetime.now(zone)).astimezone(zone)
        cycles = await unusual_of(local - UNUSUAL_AGE) if unusual_of is not None else []
        cycles = [c for c in cycles if settings.unusual_cycle.long or not c.long]
        said = events.unusual_cycle(cycles[-1] if cycles else _sample_cycle(local), local, lang)
        message = events.text(lang, "test", message=said.message)
        await send(client, service, kind, message, lang, heading=said.title)
        return Sent(kind=kind, service=service, message=message)
    else:
        local = (now or datetime.now(zone)).astimezone(zone)
        # Sans référence pour la prévision de demain : toujours l'exemple.
        found = (
            candidates(kind, plan.content, None, None, local, lang)
            if plan is not None and kind != "forecast_drop"
            else []
        )
        current = found[0].message if found else sample(kind, local, lang)
        if kind == "device_now" and settings.device_now.announced:
            current += "\n" + _announced_example(database, local, lang)
        message = events.text(lang, "test", message=current)
    await send(client, service, kind, message, lang)
    return Sent(kind=kind, service=service, message=message)
