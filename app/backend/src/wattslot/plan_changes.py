"""Quelles actions changent le planning (note 46) : une seule liste, lue par le serveur.

Chaque route qui écrit y figure avec son effet ; un test refuse celle qui n'y est pas. Après une
action qui change le planning, le calcul est noté **avant** que la réponse ne parte
(``Recalculation.changed``) : l'écran n'a plus à le lancer, et le trouve déjà en attente.
"""

from enum import StrEnum

from starlette.types import ASGIApp, Message, Receive, Scope, Send


class Effect(StrEnum):
    NOW = "now"  # change le planning : calcul aussitôt
    GROUPED = "grouped"  # le change, mais on en fait souvent plusieurs : un calcul pour toutes
    NONE = "none"  # ne le change pas, ou calcule lui-même


NOW, GROUPED, NONE = Effect.NOW, Effect.GROUPED, Effect.NONE

EFFECTS: dict[tuple[str, str], Effect] = {
    # Demandes, départs et annonces.
    ("POST", "/api/requests"): GROUPED,
    ("PUT", "/api/requests/{request_id}"): GROUPED,
    ("DELETE", "/api/requests/{request_id}"): GROUPED,
    ("POST", "/api/requests/{request_id}/done"): NOW,
    ("POST", "/api/planning/cancelled"): NOW,
    ("DELETE", "/api/planning/cancelled/{device}"): NOW,
    ("POST", "/api/planning/choices"): NOW,
    ("DELETE", "/api/planning/choices/{device}"): NOW,
    # Seulement à partir du deuxième cycle du jour (``unchanged``).
    ("POST", "/api/planning/launched"): NOW,
    ("DELETE", "/api/planning/launched/{device}"): NOW,
    ("PUT", "/api/unmetered/days/{day}/{key}"): GROUPED,
    ("DELETE", "/api/unmetered/days/{day}/{key}"): GROUPED,
    ("POST", "/api/battery-control/program"): NOW,
    ("DELETE", "/api/battery-control/program"): NOW,
    # Maison, réglages et mesures.
    ("PUT", "/api/home"): NOW,
    ("PUT", "/api/configuration"): NOW,
    ("POST", "/api/configuration/import"): NOW,
    ("POST", "/api/templates/{key}/apply"): NOW,
    ("PUT", "/api/settings/planning"): NOW,
    ("POST", "/api/quality/corrections"): NOW,
    ("DELETE", "/api/quality/corrections/{correction_id}"): NOW,
    ("POST", "/api/quality/scan"): NOW,  # s'il écarte des relevés (``unchanged``)
    ("POST", "/api/unmetered"): NOW,
    ("PUT", "/api/unmetered/{key}"): NOW,
    ("DELETE", "/api/unmetered/{key}"): NOW,
    ("POST", "/api/unmetered/{key}/link"): NOW,
    # Calculent ou relisent eux-mêmes.
    ("POST", "/api/planning/run"): NONE,
    ("POST", "/api/planning/actual"): NONE,
    # Aperçus et essais.
    ("POST", "/api/configuration/tariff-preview"): NONE,
    ("POST", "/api/configuration/validate"): NONE,
    ("POST", "/api/templates/{key}/preview"): NONE,
    ("POST", "/api/unmetered/preview"): NONE,
    ("POST", "/api/unmetered/{key}/link/preview"): NONE,
    ("POST", "/api/battery-control/test"): NONE,
    ("POST", "/api/planning/notify"): NONE,
    ("POST", "/api/notifications/{kind}/test"): NONE,
    ("POST", "/api/assistant/open-webui/test"): NONE,
    # Ne comptent pas dans le calcul.
    ("POST", "/api/battery-control/dismiss"): NONE,
    ("POST", "/api/unmetered/dismissed"): NONE,
    ("POST", "/api/unmetered/dismissed/restore"): NONE,
    ("PUT", "/api/settings/installation"): NONE,
    ("POST", "/api/history/devices/{key}/notes"): NONE,
    ("PUT", "/api/history/devices/{key}/notes/{note_id}"): NONE,
    ("DELETE", "/api/history/devices/{key}/notes/{note_id}"): NONE,
    ("POST", "/api/home/types"): NONE,
    ("POST", "/api/home/natures"): NONE,
    ("POST", "/api/home/natures/off"): NONE,
    ("PATCH", "/api/home/types/{key}"): NONE,
    ("DELETE", "/api/home/types/{key}"): NONE,
    ("PUT", "/api/settings/currency"): NONE,
    ("PUT", "/api/settings/notifications"): NONE,
    ("PUT", "/api/settings/sleep"): NONE,
    ("PUT", "/api/settings/retention"): NONE,
    ("PUT", "/api/settings/maintenance"): NONE,
    ("PUT", "/api/settings/sensors"): NONE,
    ("PUT", "/api/settings/dashboard"): NONE,
    ("DELETE", "/api/settings/dashboard"): NONE,
    ("POST", "/api/reminders"): NONE,
    ("DELETE", "/api/reminders/{device}"): NONE,
    ("POST", "/api/maintenance/run"): NONE,
    ("POST", "/api/backup/prepare"): NONE,
    ("POST", "/api/backup/finish"): NONE,
    ("POST", "/api/connection/retry"): NONE,
    ("POST", "/api/connection/token"): NONE,
    ("POST", "/api/connection/oauth"): NONE,
    ("DELETE", "/api/connection"): NONE,
    ("PUT", "/api/assistant/connection"): NONE,
    ("PUT", "/api/assistant/home"): NONE,
    ("PUT", "/api/assistant/open-webui"): NONE,
    # Une demande faite à l'assistant le dit elle-même (``Recalculation.changed_from``).
    ("POST", "/api/assistant/chat"): NONE,
    ("POST", "/api/assistant/chat/stream"): NONE,
    ("POST", "/api/assistant/dictation"): NONE,  # rend un texte, que l'utilisateur envoie
    # Fin de la planification, geste de plus, résultat ouvert.
    ("POST", "/api/planning/pending/compute"): NONE,
    ("POST", "/api/planning/pending/keep"): NONE,
    ("POST", "/api/planning/outcome/seen"): NONE,
}

_UNCHANGED = "plan_unchanged"
_ASKED = "plan_asked"
_DROPPED = "plan_dropped"


def unchanged(scope: Scope) -> None:
    """Cette fois, l'action n'a rien changé au planning."""
    scope.setdefault("state", {})[_UNCHANGED] = True


def asks(scope: Scope, request: int) -> None:
    """Cette demande vient d'être faite ou modifiée : on dira si elle a trouvé une place."""
    scope.setdefault("state", {})[_ASKED] = request


def drops(scope: Scope, request: int) -> None:
    """Cette demande est close : il n'y a plus de place à annoncer."""
    scope.setdefault("state", {})[_DROPPED] = request


class PlanChangesMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self._app(scope, receive, send)
            return

        async def told(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] < 300:
                path = getattr(scope.get("route"), "path", "")
                state = scope.get("state", {})
                effect = EFFECTS.get((scope["method"], path), NONE)
                if effect is not NONE and not state.get(_UNCHANGED, False):
                    await scope["app"].state.recalculation.changed(
                        grouped=effect is GROUPED,
                        asked=[state[_ASKED]] if _ASKED in state else [],
                        dropped=[state[_DROPPED]] if _DROPPED in state else [],
                    )
            await send(message)

        await self._app(scope, receive, told)
