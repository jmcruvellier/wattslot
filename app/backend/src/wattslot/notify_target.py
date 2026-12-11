"""Envoi d'une notification vers un service ``notify.<nom>`` ou une entité ``notify.*`` de HA.

Les notifications partaient toutes par un service ``notify.<nom>`` (application compagnon,
groupe de notification…). Des intégrations récentes, dont Telegram Bot, créent à la place une
entité ``notify.<chat>``, qui s'utilise par l'action ``notify.send_message`` : il fallait un
groupe de notification en YAML pour la viser (message d'un utilisateur, 10/12/2026).

Les deux ont le même format d'identifiant. Un identifiant qui est une entité de HA, sans service
du même nom, est donc envoyé par ``notify.send_message`` ; sinon, comme avant, par son service.
``notify.send_message`` n'accepte que ``title`` et ``message``, tout ce qu'envoie WattSlot.
"""

from typing import Any

from wattslot.home_assistant import HomeAssistantClient


async def is_entity(client: HomeAssistantClient, target: str) -> bool:
    """``target`` (« notify.xxx ») est-il une entité notify sans service du même nom ?"""
    snapshot = getattr(client, "snapshot", None)
    if snapshot is None or target not in snapshot.states:
        return False
    services: Any = await client.command("get_services")
    name = target.split(".", 1)[1]
    return name not in ((services or {}).get("notify") or {})


async def notify(client: HomeAssistantClient, target: str, title: str, message: str) -> None:
    """Notification par le service ``target``, ou par ``notify.send_message`` vers l'entité."""
    if await is_entity(client, target):
        await client.command(
            "call_service",
            domain="notify",
            service="send_message",
            service_data={"title": title, "message": message},
            target={"entity_id": target},
        )
        return
    domain, name = target.split(".", 1)
    await client.command(
        "call_service",
        domain=domain,
        service=name,
        service_data={"title": title, "message": message},
    )
