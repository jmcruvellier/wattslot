"""Envoi d'une notification vers un service ``notify.<nom>``, une entité ``notify.*`` ou un
script de HA.

Les notifications partaient toutes par un service ``notify.<nom>`` (application compagnon,
groupe de notification…). Des intégrations récentes, dont Telegram Bot, créent à la place une
entité ``notify.<chat>``, qui s'utilise par l'action ``notify.send_message`` : il fallait un
groupe de notification en YAML pour la viser (message d'un utilisateur, 10/12/2026).

Les deux ont le même format d'identifiant. Un identifiant qui est une entité de HA, sans service
du même nom, est donc envoyé par ``notify.send_message`` ; sinon, comme avant, par son service.
``notify.send_message`` n'accepte que ``title`` et ``message``, tout ce qu'envoie WattSlot.

Un script (``script.<nom>``, issue #444 : notifications centralisées dans un script) est lancé
par ``script.turn_on``, avec les variables ``title``, ``message`` et ``kind`` (le type de
notification, pour que le script choisisse le destinataire). ``turn_on`` n'attend pas la fin du
script : un délai ou une attente dans le script ne retient pas WattSlot.
"""

import logging
from typing import Any

from wattslot.home_assistant import HomeAssistantClient

logger = logging.getLogger(__name__)


async def is_entity(client: HomeAssistantClient, target: str) -> bool:
    """``target`` (« notify.xxx ») est-il une entité notify sans service du même nom ?"""
    snapshot = getattr(client, "snapshot", None)
    if snapshot is None or target not in snapshot.states:
        return False
    services: Any = await client.command("get_services")
    name = target.split(".", 1)[1]
    return name not in ((services or {}).get("notify") or {})


async def notify(
    client: HomeAssistantClient, target: str, title: str, message: str, kind: str | None = None
) -> None:
    """Notification par le service ``target``, par ``notify.send_message`` vers l'entité, ou
    par le script ``target`` (``kind`` : type de notification, passé au script)."""
    if client.read_only:
        # Version d'essai : la vraie envoie déjà les siennes.
        logger.info("Lecture seule : notification « %s » non envoyée", title)
        return
    domain, name = target.split(".", 1)
    if domain == "script":
        variables = {"title": title, "message": message}
        if kind is not None:
            variables["kind"] = kind
        await client.command(
            "call_service",
            domain="script",
            service="turn_on",
            service_data={"variables": variables},
            target={"entity_id": target},
        )
        return
    if await is_entity(client, target):
        await client.command(
            "call_service",
            domain="notify",
            service="send_message",
            service_data={"title": title, "message": message},
            target={"entity_id": target},
        )
        return
    await client.command(
        "call_service",
        domain=domain,
        service=name,
        service_data={"title": title, "message": message},
    )
