"""Discussion avec l'assistant de Home Assistant depuis la page Assistant : chaque message est
transmis à un agent de conversation de HA (commande ``conversation/process``), dans la langue
de l'interface. L'identifiant de conversation rendu par HA revient avec le message suivant, pour
que l'agent garde le fil ; l'application n'enregistre pas la conversation. Un agent
« open_webui:<modèle> » part vers Open WebUI (``open_webui``), avec l'historique de la page.
"""

import json
from collections.abc import AsyncIterator
from datetime import date
from typing import Any

from pydantic import BaseModel, Field

from wattslot.assistant.context import ScreenContext
from wattslot.assistant.open_webui import HistoryLine, OpenWebUIError
from wattslot.home_assistant import HomeAssistantClient
from wattslot.languages import Language


class Subject(BaseModel):
    """Ce sur quoi portait la dernière réponse chiffrée, tel que le serveur l'avait dit à la page
    (``facts.About``) : « Et en octobre ? » garde l'appareil et le chiffre demandé."""

    devices: list[str] = Field(default=[], max_length=20)
    topics: list[str] = Field(default=[], max_length=10)
    first: date | None = None
    last: date | None = None


class ChatMessage(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    agent_id: str | None = None  # aucun : l'agent de l'assistant préféré de HA
    conversation_id: str | None = None
    language: Language = "fr"
    # Messages précédents : pour Open WebUI, qui ne garde pas le fil, et pour savoir de quoi parle
    # « Et le mois dernier ? » (``facts``), quel que soit l'agent.
    history: list[HistoryLine] = Field(default=[], max_length=60)
    subject: Subject | None = None
    context: ScreenContext | None = None  # écran regardé, si l'utilisateur ne l'a pas retiré
    context_known: bool = False  # l'agent a déjà reçu cet écran : ne pas le lui redire


class ChatReply(BaseModel):
    text: str
    conversation_id: str | None = None
    error: bool = False  # réponse d'erreur de l'agent (« response_type » à « error »)


def reply_of(result: Any) -> ChatReply:
    """Réponse de ``conversation/process`` : le texte à afficher et l'identifiant à renvoyer."""
    result = result or {}
    response = result.get("response") or {}
    speech = ((response.get("speech") or {}).get("plain") or {}).get("speech") or ""
    return ChatReply(
        text=str(speech),
        conversation_id=result.get("conversation_id"),
        error=response.get("response_type") == "error",
    )


async def send(
    client: HomeAssistantClient, message: ChatMessage, context: str | None = None
) -> ChatReply:
    # Un agent de HA ne reçoit qu'un texte : le contexte y précède la question.
    text = f"{context}\n\n{message.text}" if context else message.text
    params: dict[str, Any] = {"text": text, "language": message.language}
    if message.agent_id:
        params["agent_id"] = message.agent_id
    if message.conversation_id:
        params["conversation_id"] = message.conversation_id
    return reply_of(await client.command("conversation/process", **params))


async def whole(reply: ChatReply) -> AsyncIterator[dict[str, Any]]:
    """Réponse rendue d'un seul tenant, dans la forme de celles écrites au fil de l'eau."""
    yield {"type": "delta", "text": reply.text}
    yield {"type": "done", "conversation_id": reply.conversation_id, "error": reply.error}


async def computed(text: str, conversation_id: str | None) -> AsyncIterator[dict[str, Any]]:
    """Réponse chiffrée par WattSlot, sans modèle : la page le dit sous elle."""
    yield {"type": "delta", "text": text}
    yield {
        "type": "done",
        "conversation_id": conversation_id,
        "error": False,
        "computed": True,
    }


async def lines(
    events: AsyncIterator[dict[str, Any]], about: BaseModel | None = None
) -> AsyncIterator[str]:
    """Une ligne JSON par événement ; la dernière dit la fin, ou l'erreur d'Open WebUI.
    ``about`` : ce sur quoi porte la question, dit en premier quand il est connu."""
    ended = False
    if about is not None:
        yield json.dumps({"type": "about", **about.model_dump(mode="json")}) + "\n"
    try:
        async for event in events:
            ended = event["type"] == "done"
            yield json.dumps(event, ensure_ascii=False) + "\n"
    except OpenWebUIError as error:
        ended = True
        yield json.dumps({"type": "error", "detail": error.detail}, ensure_ascii=False) + "\n"
    if not ended:
        done = {"type": "done", "conversation_id": None, "error": False}
        yield json.dumps(done) + "\n"
