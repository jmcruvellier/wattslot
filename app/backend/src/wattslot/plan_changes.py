"""Quelles actions changent le planning (note 46) : une seule liste, lue par le serveur.

Chaque route qui écrit y figure avec son effet ; un test refuse celle qui n'y est pas. Après une
action qui change le planning, le calcul est noté **avant** que la réponse ne parte
(``Recalculation.changed``) : l'écran n'a plus à le lancer, et le trouve déjà en attente.
"""

from enum import StrEnum

from starlette.types import ASGIApp, Message, Receive, Scope, Send


class Effect(StrEnum):
    NOW = "now"  # change le planning : calcul aussitôt
    HOURLY = "hourly"  # le change aussi, mais attend encore le calcul de l'heure
    NONE = "none"  # ne le change pas, ou calcule lui-même


NOW, HOURLY, NONE = Effect.NOW, Effect.HOURLY, Effect.NONE

EFFECTS: dict[tuple[str, str], Effect] = {
    # Demandes, départs et annonces.
    ("POST", "/api/requests"): NOW,
    ("PUT", "/api/requests/{request_id}"): NOW,
    ("DELETE", "/api/requests/{request_id}"): NOW,
    ("POST", "/api/requests/{request_id}/done"): NOW,
    ("POST", "/api/planning/cancelled"): NOW,
    ("DELETE", "/api/planning/cancelled/{device}"): NOW,
    ("POST", "/api/planning/choices"): NOW,
    ("DELETE", "/api/planning/choices/{device}"): NOW,
    # Seulement à partir du deuxième cycle du jour (``unchanged``).
    ("POST", "/api/planning/launched"): NOW,
    ("DELETE", "/api/planning/launched/{device}"): NOW,
    ("PUT", "/api/unmetered/days/{day}/{key}"): NOW,
    ("DELETE", "/api/unmetered/days/{day}/{key}"): NOW,
    ("POST", "/api/battery-control/program"): NOW,
    ("DELETE", "/api/battery-control/program"): NOW,
    # Maison, réglages et mesures.
    ("PUT", "/api/home"): HOURLY,
    ("PUT", "/api/configuration"): HOURLY,
    ("POST", "/api/configuration/import"): HOURLY,
    ("POST", "/api/templates/{key}/apply"): HOURLY,
    ("PUT", "/api/settings/planning"): HOURLY,
    ("POST", "/api/quality/corrections"): HOURLY,
    ("DELETE", "/api/quality/corrections/{correction_id}"): HOURLY,
    ("POST", "/api/quality/scan"): HOURLY,  # peut écarter des relevés
    ("POST", "/api/unmetered"): HOURLY,
    ("PUT", "/api/unmetered/{key}"): HOURLY,
    ("DELETE", "/api/unmetered/{key}"): HOURLY,
    ("POST", "/api/unmetered/{key}/link"): HOURLY,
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
    # Une demande faite à l'assistant attend encore le calcul de l'heure.
    ("POST", "/api/assistant/chat"): HOURLY,
    ("POST", "/api/assistant/chat/stream"): HOURLY,
}

_UNCHANGED = "plan_unchanged"


def unchanged(scope: Scope) -> None:
    """Cette fois, l'action n'a rien changé au planning."""
    scope.setdefault("state", {})[_UNCHANGED] = True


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
                skipped = scope.get("state", {}).get(_UNCHANGED, False)
                if EFFECTS.get((scope["method"], path)) is NOW and not skipped:
                    await scope["app"].state.recalculation.changed()
            await send(message)

        await self._app(scope, receive, told)
