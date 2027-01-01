"""Fraîcheur des données, pour l'indicateur de l'en-tête : quatre mécanismes, quatre heures.

- mesures instantanées : poussées par Home Assistant, en mémoire (``instant.py``) ;
- mesures historiques : relues sur le brut toutes les 15 min par défaut (réglage), et par chaque
  calcul ;
- prévisions météo : lues à chaque calcul (l'observation du moment, elle, a son heure sur l'écran) ;
- planning : calculé chaque heure, et après certains changements.

Chaque heure est celle de la donnée, jamais celle de la lecture de l'écran : « Mis à jour à 14h30 »
restait vrai avec Home Assistant déconnecté depuis une heure (28/12/2026), la relecture des mesures
ayant bien eu lieu, sur un historique qui n'avançait plus. Le retard se juge au rythme normal de
chacune. Rien n'est relu ni calculé ici.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

from wattslot.home_assistant import ConnectionState
from wattslot.instant import CUT_AFTER, KEPT
from wattslot.planning import weather
from wattslot.planning.sources import PlanningSettings, load_settings
from wattslot.planning.store import PlanStore, StoredPlan
from wattslot.problems import STALE_PLAN

GUARD = timedelta(minutes=5)  # une relecture attend le calcul horaire, qui la fait


class LastRun(BaseModel):
    """Dernière exécution du calcul et dernier relevé réel (boutons de la barre de titre)."""

    computed_at: datetime | None = None  # dernier calcul du plan du jour
    manual: bool = False  # calcul lancé à la main plutôt que par le planificateur
    actual_updated_at: datetime | None = None  # dernier relevé des données réelles


class Source(BaseModel):
    at: datetime | None = None
    late: bool = False  # en retard sur son rythme normal


class Plan(Source):
    manual: bool = False
    failed: bool = False  # le dernier calcul n'a pas abouti : ``at`` est celui d'avant


class Weather(Source):
    configured: bool = True


class Freshness(BaseModel):
    moment: datetime  # heure du serveur : les âges s'y rapportent
    connected: bool  # Home Assistant répond
    instant: Source
    history: Source
    weather: Weather
    plan: Plan


def _moment(value: Any) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def last_run(plan: StoredPlan | None) -> LastRun:
    """D'après la trace gardée dans le plan (``derniere_execution``), comme les vues : relire les
    mesures réenregistre le plan sans calcul, et ne rajeunit pas l'heure du dernier calcul."""
    if plan is None:
        return LastRun()
    content = plan.content or {}
    execution = content.get("derniere_execution") or {}
    return LastRun(
        computed_at=_moment(execution.get("heure_iso")) or plan.computed_at,
        manual=bool(execution["manuel"]) if "manuel" in execution else plan.manual,
        actual_updated_at=_moment(
            (content.get("donnees_reelles_cache") or {}).get("heure_maj_iso")
        ),
    )


def freshness(
    now: datetime,
    plan: StoredPlan | None,
    settings: PlanningSettings,
    heard: datetime | None,
    connected: bool,
    failed: bool,
) -> Freshness:
    run = last_run(plan)

    def late(at: datetime | None, after: timedelta) -> bool:
        return at is not None and now - at > after

    # Relecture coupée (0) ou calculs automatiques arrêtés : seul le calcul horaire, ou personne.
    period = timedelta(minutes=settings.actual_refresh_minutes)
    reread = period * 2 + GUARD if period else STALE_PLAN
    forecast = weather.stored(plan.content if plan else None)
    read_at = forecast.read_at if forecast else None
    configured = settings.weather_entity is not None
    return Freshness(
        moment=now,
        connected=connected,
        instant=Source(
            at=heard,
            late=heard is None or late(heard, KEPT if connected else CUT_AFTER),
        ),
        history=Source(at=run.actual_updated_at, late=late(run.actual_updated_at, reread)),
        weather=Weather(
            at=read_at if configured else None,
            late=configured and plan is not None and (not read_at or late(read_at, STALE_PLAN)),
            configured=configured,
        ),
        plan=Plan(
            at=run.computed_at,
            manual=run.manual,
            failed=failed,
            late=failed or late(run.computed_at, STALE_PLAN),
        ),
    )


router = APIRouter()


@router.get("/api/freshness")
def get_freshness(request: Request) -> Freshness:
    """Heure de chaque sorte de données, et son retard éventuel."""
    state = request.app.state
    client = getattr(state, "home_assistant", None)
    ingestor = getattr(state, "ingestor", None)
    scheduler = getattr(state, "scheduler", None)
    status = scheduler.status() if scheduler is not None else None
    # Abouti avec des avertissements, il reste un calcul : seul un échec garde le plan d'avant.
    failed = (
        status is not None
        and status.last_error_code is not None
        and (status.last_success_at is None or status.last_success_at != status.last_run_at)
    )
    # Un calcul demandé par une action ou par le bouton n'est pas dans l'état du planificateur.
    recalculation = getattr(state, "recalculation", None)
    failed = failed or (recalculation is not None and recalculation.error is not None)
    return freshness(
        datetime.now(UTC),
        PlanStore(state.database).load("today"),
        load_settings(state.database),
        ingestor.recent.heard() if ingestor is not None else None,
        client is not None and client.status.state is ConnectionState.CONNECTED,
        failed,
    )
