"""Écran « Suivi » : ce que les panneaux et la batterie ont rapporté, et la fiabilité des
prévisions, jour après jour depuis la première mesure.

``/api/history/follow`` rend une ligne par jour ; l'écran les regroupe par semaine, mois ou année.
Les montants sont ceux de Bilan : tant que les heures d'un jour existent, sa ligne en est
recalculée, avec les corrections et le tarif du moment.

Deux choses s'effacent avec le temps : les heures (quinze mois par défaut) et la première prévision
d'un jour (90 jours). ``record_loop`` garde donc chaque jour passé dans deux tables :

- ``day_balances`` : son bilan et les montants de chaque appareil ; refait tant que ses heures
  existent, laissé tel quel ensuite ;
- ``day_accuracies`` : la précision constatée et la confiance annoncée ; refaite les premiers
  jours, ou quand son bilan change, tant que la première prévision existe. Elle dit aussi
  laquelle des trois grandeurs a donné la note (``worst``).

Rien n'est inventé : un jour sans première prévision n'est pas jugé, et la confiance d'un jour
d'avant ce suivi reste inconnue.

**Prix de l'installation** : achats et aides datés, saisis par l'utilisateur.
"""

import asyncio
import json
import logging
import sqlite3
from collections import defaultdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal

import anyio.to_thread
from fastapi import APIRouter, Request
from pydantic import BaseModel, Field

from wattslot import house_history
from wattslot.aggregation import HOUR
from wattslot.house_history import Balance, Flow, House
from wattslot.planning import forecast_archive
from wattslot.planning.forecast_accuracy import AccuracyItem, ForecastAccuracy, Key, Level
from wattslot.planning.forecast_quality import FIRST_KEY

logger = logging.getLogger(__name__)
router = APIRouter()

START_DELAY_S = 180.0  # après les premières lectures de l'écran
RECORD_EVERY_S = 3600.0
AFTER_MIDNIGHT = timedelta(minutes=3)  # la dernière heure de la veille vient d'être close
RETRY_S = 300.0  # tant que la veille n'est pas jugée, ses derniers relevés arrivent
RETRY_FOR = timedelta(hours=2)  # après minuit ; ensuite, une fois par heure
PAUSE_S = 0.5  # entre deux mois ou deux jours : les écrans passent avant
SETTLING_DAYS = 5  # jours dont des mesures peuvent encore arriver
SETTINGS_KEY = "installation_cost"

Confidence = Literal["good", "fair", "poor"]


# --- Lignes -----------------------------------------------------------------------------------


class DayRow(BaseModel):
    day: date
    # Heures connues, sans mesure, et connues avec leur prix.
    hours: int = 0
    hours_missing: int = 0
    hours_priced: int = 0
    consumption_kwh: float | None = None
    own_kwh: float | None = None  # dont venue du soleil, direct ou par la batterie
    production_kwh: float | None = None
    sold_kwh: float | None = None  # production envoyée au réseau
    cost_eur: float | None = None
    saved_eur: float | None = None  # coût tout acheté au réseau, moins le coût
    # Précision constatée ; aucun niveau : jour pas jugé.
    level: Level | None = None
    worst: Key | None = None  # grandeur qui a donné ce niveau ; aucune : elle n'a pas été gardée
    confidence: Confidence | None = None  # annoncée avec la première prévision
    # Écarts avec cette prévision : en % du prévu, et pour la batterie en % de sa capacité.
    production_gap: float | None = None
    consumption_gap: float | None = None
    battery_gap: float | None = None


class Purchase(BaseModel):
    """Achat, ou aide reçue, pour l'installation."""

    day: date
    amount_eur: float = Field(gt=0, le=1_000_000)
    label: str = Field(default="", max_length=80)
    aid: bool = False


class Installation(BaseModel):
    purchases: list[Purchase] = Field(default=[], max_length=50)


class FollowReport(BaseModel):
    solar: bool
    battery: bool
    today: date
    rows: list[DayRow]  # du premier jour mesuré à aujourd'hui, dont les heures closes seulement
    installation: Installation


def row_of(day: date, found: Balance) -> DayRow:
    own = None
    if found.solar_kwh is not None and found.battery_kwh is not None:
        own = found.solar_kwh + found.battery_kwh - (found.battery_grid_kwh or 0.0)
    return DayRow(
        day=day,
        hours=found.hours,
        hours_missing=found.hours_missing,
        hours_priced=found.hours_priced,
        consumption_kwh=found.consumption_kwh,
        own_kwh=round(own, 3) if own is not None else None,
        production_kwh=found.production_kwh,
        sold_kwh=found.solar_export_kwh,
        cost_eur=found.cost_eur,
        saved_eur=round(found.reference_cost_eur - found.cost_eur, 6)
        if found.reference_cost_eur is not None and found.cost_eur is not None
        else None,
    )


# --- Bilans de chaque jour --------------------------------------------------------------------


def _months(first: date, last: date) -> list[date]:
    found, month = [], first.replace(day=1)
    while month <= last:
        found.append(month)
        month = house_history.month_end(month) + timedelta(days=1)
    return found


def month_balances(
    state: Any, house: House, month: date, today: date, now: datetime
) -> dict[date, Balance]:
    """Bilan de chaque jour du mois dont des heures sont connues ; aujourd'hui s'arrête à sa
    dernière heure close, comme dans Bilan."""
    last = min(house_history.month_end(month), today)
    flows = house.flows(*house_history.day_bounds(month, last, house.zone))
    if last == today:
        end = house_history.measured_end(state, flows, now)
        flows = [f for f in flows if end is None or f.start < end]
    groups: dict[date, list[Flow]] = defaultdict(list)
    for flow in flows:
        groups[flow.start.date()].append(flow)
    return {day: house_history.balance(groups[day], house) for day in sorted(groups)}


def _signature(state: Any, house: House, month: date) -> tuple[Any, ...]:
    """Ce qui change le bilan d'un mois terminé : corrections, reprises, réglages, prix notés."""
    end = house_history.month_end(month)
    return (
        house_history._data_version(state),
        house.saved.model_dump_json(),
        len(house.home.devices),
        sum(1 for day in house.recorded if month <= day <= end),
    )


def live_balances(state: Any, house: House, now: datetime) -> dict[date, Balance]:
    """Bilan de chaque jour dont les heures existent. Un mois terminé n'est calculé qu'une fois,
    tant que rien de ce qu'il lit ne change."""
    today = now.astimezone(house.zone).date()
    since = house_history.first_month(state)
    if since is None:
        return {}
    cache: dict[date, tuple[Any, dict[date, Balance]]] | None
    cache = getattr(state, "follow_months", None)
    if cache is None:
        cache = state.follow_months = {}
    until = state.aggregator.status().complete_until.get(HOUR)
    found: dict[date, Balance] = {}
    for month in _months(since, today):
        # Le mois en cours, et celui d'avant tant que ses derniers relevés arrivent.
        open_ = today - house_history.month_end(month) < timedelta(days=SETTLING_DAYS)
        mark = (*_signature(state, house, month), (until, today) if open_ else None)
        kept = cache.get(month)
        if kept is None or kept[0] != mark:
            kept = (mark, month_balances(state, house, month, today, now))
            cache[month] = kept
        found |= kept[1]
    # Avant la première heure mesurée, l'application n'était pas là : rien ne manque.
    measured = [day for day, one in found.items() if one.hours]
    if not measured:
        return {}
    first = min(measured)
    found = {day: one for day, one in found.items() if day >= first}
    flows = house.flows(*house_history.day_bounds(first, first, house.zone))
    before = next((i for i, flow in enumerate(flows) if flow.consumption is not None), 0)
    missing = max(0, found[first].hours_missing - before)
    found[first] = found[first].model_copy(update={"hours_missing": missing})
    return found


# --- Tables -----------------------------------------------------------------------------------


def _load(database: sqlite3.Connection, table: str) -> dict[date, dict[str, Any]]:
    return {
        date.fromisoformat(day): json.loads(content)
        for day, content in database.execute(f"SELECT day, content FROM {table}")
    }


def _save(
    database: sqlite3.Connection, table: str, rows: dict[date, dict[str, Any]], now: datetime
) -> None:
    with database:
        database.executemany(
            f"INSERT INTO {table} (day, content, recorded_at) VALUES (?, ?, ?) "
            "ON CONFLICT(day) DO UPDATE SET "
            "content = excluded.content, recorded_at = excluded.recorded_at",
            [
                (day.isoformat(), json.dumps(content, sort_keys=True), now.isoformat())
                for day, content in rows.items()
            ],
        )


def _amounts(
    house: House, month: date, last: date, state: Any
) -> dict[date, dict[str, dict[str, float | None]]]:
    """Énergie, coût et économies de chaque appareil mesuré, jour par jour."""
    start, end = house_history.day_bounds(month, last, house.zone)
    shares = house_history.shares_of(house.flows(start, end), house)
    found: dict[date, dict[str, dict[str, float | None]]] = defaultdict(dict)
    for key, hours in house_history.device_hours(house, start, end).items():
        by_day: dict[date, dict[datetime, float]] = defaultdict(dict)
        for moment, kwh in hours.items():
            by_day[moment.astimezone(house.zone).date()][moment] = kwh
        for day, own in by_day.items():
            energy = sum(own.values())
            if energy < house_history.ZERO_KWH:
                continue
            _, priced, cost = house_history.device_coverage(own, shares)
            solar, battery = house_history.device_savings(own, shares)
            found[day][key] = {
                "kwh": round(energy, 3),
                "cost": round(cost, 4) if priced else None,
                "solar": round(solar, 4) if solar is not None else None,
                "battery": round(battery, 4) if battery is not None else None,
            }
    return found


def _poorer(found: Balance, before: dict[str, Any]) -> bool:
    """Moins d'heures (purge entamée), ou moins de prix sans une heure de plus (tarif pas encore
    relu) : ce qui a été gardé vaut mieux."""
    if found.hours != before["hours"]:
        return bool(found.hours < before["hours"])
    return bool(found.hours_priced < before["hours_priced"])


def record_month(state: Any, house: House, month: date, now: datetime) -> list[date]:
    """Garde les jours passés du mois ; rend ceux qui ont changé."""
    today = now.astimezone(house.zone).date()
    last = min(house_history.month_end(month), today - timedelta(days=1))
    if last < month:
        return []
    former = _load(state.database, "day_balances")
    amounts = _amounts(house, month, last, state)
    seen = {key for one in amounts.values() for key in one}
    changed = {}
    for day, found in month_balances(state, house, month, today, now).items():
        if day > last or not found.hours:
            continue
        before = former.get(day)
        if before is not None and _poorer(found, before["balance"]):
            continue
        # Un appareil sans aucune énergie du mois : retiré, ou ses relevés ne sont pas revenus.
        lost = {
            key: one
            for key, one in (before["devices"] if before is not None else {}).items()
            if key not in seen
        }
        content = json.loads(
            json.dumps(
                {
                    "balance": found.model_dump(exclude_none=True),
                    "devices": lost | amounts.get(day, {}),
                }
            )
        )
        if content != before:
            changed[day] = content
    if changed:
        _save(state.database, "day_balances", changed, now)
    return sorted(changed)


def _gap(found: ForecastAccuracy, key: Key) -> float | None:
    item: AccuracyItem | None = next((one for one in found.items if one.key == key), None)
    if item is None:
        return None
    return item.gap if key == "battery" else item.percent


def _unchanged(now: dict[str, Any], told: dict[str, Any]) -> bool:
    """Même niveau et mêmes écarts ; celui de la batterie était gardé au dixième."""
    level = now["battery"]
    return all(now[key] == told[key] for key in ("level", "production", "consumption")) and (
        told["battery"] in (level, None if level is None else round(level, 1))
    )


def record_accuracy(
    state: Any, house: House, day: date, now: datetime, told: dict[str, Any] | None = None
) -> bool:
    """Garde la précision constatée de ``day``, si sa première prévision existe encore.

    ``told`` : jugement déjà montré, auquel il ne manque que la grandeur qui l'a donné. Son niveau
    et ses écarts restent ; s'ils seraient différents aujourd'hui, elle reste inconnue."""
    local = now.astimezone(house.zone)
    kind = house_history.view_kind(day, local.date())
    plan = house_history._kept_plan(state, kind, day)
    kept = forecast_archive.load(state.database, house.home, day, plan, local)
    if kept.initial is None:
        return False
    report = house_history.day_report(
        state, house, day, None, now, kept.initial, (), kept.decisions
    )
    found = report.accuracy
    if found is None:
        return False
    content: dict[str, Any] = {
        "status": found.status,
        "level": found.level if found.status == "ok" else None,
        "worst": found.worst if found.status == "ok" else None,
        "confidence": kept.initial.get(FIRST_KEY),
        "production": _gap(found, "production"),
        "consumption": _gap(found, "consumption"),
        "battery": _gap(found, "battery"),
    }
    if told is not None:
        content = told | {"worst": content["worst"] if _unchanged(content, told) else None}
    _save(state.database, "day_accuracies", {day: content}, now)
    return True


def _forecast_days(database: sqlite3.Connection) -> set[date]:
    return {
        date.fromisoformat(row[0]) for row in database.execute("SELECT day FROM first_forecasts")
    }


async def record(state: Any, now: datetime, full: bool) -> None:
    """``full`` : tous les mois dont les heures existent, une fois par jour ; sinon le mois
    d'hier et les précisions qui manquent."""
    house = await house_history.house_of(state)
    today = now.astimezone(house.zone).date()
    yesterday = today - timedelta(days=1)
    since = await anyio.to_thread.run_sync(house_history.first_month, state)
    if since is None:
        return
    recorded: dict[date, Any] | None = getattr(state, "follow_recorded", None)
    if recorded is None:
        recorded = state.follow_recorded = {}
    months = _months(since if full else max(since, yesterday.replace(day=1)), yesterday)
    for month in reversed(months):
        # Un mois terminé dont rien n'a changé depuis son dernier passage n'est pas relu.
        mark = await anyio.to_thread.run_sync(_signature, state, house, month)
        settled = today - house_history.month_end(month) > timedelta(days=SETTLING_DAYS)
        if settled and recorded.get(month) == mark:
            continue
        await anyio.to_thread.run_sync(record_month, state, house, month, now)
        recorded[month] = mark if settled else None  # après : un mois en échec sera repris
        await asyncio.sleep(PAUSE_S)
    judged = _load(state.database, "day_accuracies")
    # Bilan refait après sa précision, même par un passage interrompu : à juger de nouveau.
    stale = {
        date.fromisoformat(row[0])
        for row in state.database.execute(
            "SELECT day FROM day_balances JOIN day_accuracies USING (day) "
            "WHERE day_balances.recorded_at > day_accuracies.recorded_at"
        )
    }
    recent = {today - timedelta(days=n + 1) for n in range(SETTLING_DAYS)}
    # Juste après minuit, les dernières heures de la veille manquent encore : jugée de nouveau.
    waiting = {d for d in recent if d in judged and judged[d]["status"] != "ok"}
    again = stale | (recent if full else waiting)
    # Jugés avant que la grandeur en cause soit gardée.
    unnamed = {d for d, one in judged.items() if one["status"] == "ok" and "worst" not in one}
    for day in sorted(_forecast_days(state.database), reverse=True):
        if day < today and (day not in judged or day in again or day in unnamed):
            told = judged[day] if day in unnamed and day not in again else None
            await anyio.to_thread.run_sync(record_accuracy, state, house, day, now, told)
            await asyncio.sleep(PAUSE_S)


def next_pass(state: Any, now: datetime) -> float:
    """Secondes avant le prochain passage : une heure, moins à l'approche de minuit et tant que la
    veille attend son jugement. Suivi la montre dès les premières minutes du jour."""
    zone = state.raw.zone
    today = now.astimezone(zone).date()
    yesterday = (today - timedelta(days=1)).isoformat()
    if now - datetime.combine(today, time(), zone) < RETRY_FOR:
        waiting = state.database.execute(
            "SELECT 1 FROM first_forecasts WHERE day = ? AND NOT EXISTS (SELECT 1 FROM "
            "day_accuracies WHERE day = ? AND json_extract(content, '$.status') = 'ok')",
            (yesterday, yesterday),
        ).fetchone()
        if waiting:
            return RETRY_S
    midnight = datetime.combine(today + timedelta(days=1), time(), zone) + AFTER_MIDNIGHT
    return min(RECORD_EVERY_S, (midnight.astimezone(UTC) - now).total_seconds())


async def record_loop(state: Any) -> None:
    """Chaque heure, et peu après minuit (``next_pass``) ; tous les mois une fois par jour, et au
    démarrage. Un arrêt au milieu ne perd rien : le passage suivant reprend."""
    await asyncio.sleep(START_DELAY_S)
    complete: date | None = None
    while True:
        wait = RECORD_EVERY_S
        now = datetime.now(UTC)
        today = now.astimezone(state.raw.zone).date()
        try:
            await record(state, now, full=complete != today)
            complete = today
            wait = next_pass(state, datetime.now(UTC))
        except Exception:
            logger.exception("Suivi : bilans des jours passés pas gardés")
        await asyncio.sleep(wait)


# --- Prix de l'installation -------------------------------------------------------------------


def installation_of(database: sqlite3.Connection) -> Installation:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    return Installation.model_validate_json(row[0]) if row else Installation()


def save_installation(database: sqlite3.Connection, found: Installation) -> Installation:
    kept = Installation(purchases=sorted(found.purchases, key=lambda one: one.day))
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, kept.model_dump_json()),
        )
    return kept


@router.get("/api/settings/installation")
def installation_route(request: Request) -> Installation:
    return installation_of(request.app.state.database)


@router.put("/api/settings/installation")
def save_installation_route(request: Request, body: Installation) -> Installation:
    return save_installation(request.app.state.database, body)


# --- Écran ------------------------------------------------------------------------------------


def follow_report(state: Any, house: House, now: datetime) -> FollowReport:
    today = now.astimezone(house.zone).date()
    live = live_balances(state, house, now)
    kept = _load(state.database, "day_balances")
    balances = {day: Balance.model_validate(content["balance"]) for day, content in kept.items()}
    for day, found in live.items():
        former = balances.get(day)
        # Un jour dont la purge a commencé garde ce qui en avait été noté.
        if former is None or found.hours >= former.hours or day != min(live):
            balances[day] = found
    judged = _load(state.database, "day_accuracies")
    rows = []
    if balances:
        first = min(balances)
        for index in range((today - first).days + 1):
            day = first + timedelta(days=index)
            row = row_of(day, balances.get(day, Balance(hours_missing=24 if day < today else 0)))
            if (result := judged.get(day)) is not None:
                row.level = result["level"]
                row.worst = result.get("worst")
                row.confidence = result["confidence"]
                row.production_gap = result["production"]
                row.consumption_gap = result["consumption"]
                row.battery_gap = result["battery"]
            rows.append(row)
    return FollowReport(
        solar=house.solar,
        battery=bool(house.batteries),
        today=today,
        rows=rows,
        installation=installation_of(state.database),
    )


@router.get("/api/history/follow")
async def follow_route(request: Request) -> FollowReport:
    """Chaque jour depuis la première mesure : économies, autonomie et fiabilité."""
    state = request.app.state
    house = await house_history.house_of(state)
    return await anyio.to_thread.run_sync(follow_report, state, house, datetime.now(UTC))
