"""Open WebUI en appel direct (page Assistant) : discuter avec un de ses modèles sans passer par
Home Assistant, par son API compatible OpenAI (``/api/models``, ``/api/chat/completions``).

Adresse et clé d'API sont gardées dans ``app_settings`` ; la clé ne revient jamais à la page
(``has_key`` seulement), n'est écrite dans aucun journal ni message d'erreur, et n'entre pas
dans l'export de la maison. Open WebUI ne garde pas le fil par cette API : la page renvoie
l'historique avec chaque message, après le prompt conseillé en instructions système.

Les outils de WattSlot partent avec la question et WattSlot les exécute lui-même : par cette
API, Open WebUI n'ajoute pas les outils attachés au modèle dans son interface, et le modèle
répondait sans rien lire (« le plan n'est pas encore calculé »). Avec ``tools`` dans la
requête, Open WebUI transmet les définitions au modèle et rend ses appels sans les exécuter.
"""

import asyncio
import http.client
import json
import socket
import sqlite3
import ssl
import threading
import urllib.error
import urllib.request
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Awaitable, Callable, Iterator
from contextlib import contextmanager
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field

from wattslot import __version__

SETTINGS_KEY = "open_webui"
AGENT_PREFIX = "open_webui:"  # agent du chat : « open_webui:<modèle> »
MODELS_TIMEOUT_S = 15
CHAT_TIMEOUT_S = 120
VOICE_TIMEOUT_S = 120  # le premier son peut attendre le chargement du modèle vocal
# Tours d'appels d'outils au plus ; au dernier, plus d'outils proposés : le modèle doit répondre.
MAX_TOOL_ROUNDS = 6

# Exécute un outil de WattSlot (nom, arguments) et rend son résultat en texte.
ToolCaller = Callable[[str, dict[str, Any]], Awaitable[str]]


class OpenWebUISetting(BaseModel):
    url: str | None = None
    api_key: str | None = None

    @property
    def ready(self) -> bool:
        return bool(self.url and self.api_key)


class OpenWebUIState(BaseModel):
    """Ce que la page voit du réglage : l'adresse, et seulement s'il y a une clé."""

    url: str | None = None
    has_key: bool = False


class OpenWebUIChange(BaseModel):
    url: str | None = Field(default=None, max_length=500, pattern=r"^https?://\S+$")
    api_key: str | None = Field(default=None, max_length=500)  # aucune : garder l'actuelle
    clear_key: bool = False


class Model(BaseModel):
    id: str
    name: str


class HistoryLine(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=8000)


class OpenWebUIError(Exception):
    """Open WebUI injoignable ou réponse refusée. ``detail`` est le texte rendu à l'écran : écrit
    ici ou donné par Open WebUI, jamais la clé ni le texte d'une erreur interne. ``status`` : code
    HTTP d'un refus."""

    def __init__(self, detail: str, status: int | None = None) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status = status


def load(database: sqlite3.Connection) -> OpenWebUISetting:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    return OpenWebUISetting.model_validate(json.loads(row[0])) if row else OpenWebUISetting()


def state(setting: OpenWebUISetting) -> OpenWebUIState:
    return OpenWebUIState(url=setting.url, has_key=bool(setting.api_key))


def origin(url: str | None) -> tuple[str, str, int] | None:
    """Schéma, hôte et port de ``url`` (port par défaut du schéma) ; ``None`` si illisible."""
    if not url:
        return None
    parts = urlsplit(url)
    try:
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    return parts.scheme, parts.hostname, port or (443 if parts.scheme == "https" else 80)


def merged(saved: OpenWebUISetting, change: OpenWebUIChange) -> OpenWebUISetting:
    """Réglage après la modification : la clé saisie, sinon l'actuelle, sauf si effacée.

    La clé actuelle ne suit pas l'adresse vers un autre serveur : elle n'est gardée que si le
    schéma, l'hôte et le port ne changent pas. Sinon, changer seulement l'adresse (formulaire,
    bouton « Tester ») envoyait la clé enregistrée au nouveau serveur, quel qu'il soit.
    """
    url = change.url.rstrip("/") if change.url else None
    if change.clear_key:
        key = None
    elif change.api_key:
        key = change.api_key
    elif origin(url) is not None and origin(url) == origin(saved.url):
        key = saved.api_key
    else:
        key = None
    return OpenWebUISetting(url=url, api_key=key)


def save(database: sqlite3.Connection, setting: OpenWebUISetting) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, setting.model_dump_json()),
        )


class _SameServer(urllib.request.HTTPRedirectHandler):
    """Redirections suivies sur le même serveur seulement, ou de http vers https sur le même hôte :
    ``urllib`` renvoie l'en-tête ``Authorization`` à l'adresse suivante, quelle qu'elle soit."""

    def redirect_request(
        self, req: urllib.request.Request, fp: Any, code: int, msg: str, headers: Any, newurl: str
    ) -> urllib.request.Request | None:
        before, after = origin(req.full_url), origin(newurl)
        if before is None or after is None:
            return None
        secured = (before[0], after[0]) == ("http", "https") and before[1] == after[1]
        if before != after and not secured:
            return None  # devient une erreur HTTP 30x
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_opener = urllib.request.build_opener(_SameServer)


@contextmanager
def _response(
    setting: OpenWebUISetting,
    path: str,
    body: object | None,
    timeout: float,
    content_type: str = "application/json",
) -> Iterator[Any]:
    """Réponse ouverte, après l'envoi de ``body`` (des octets partent tels quels) ; un refus,
    une coupure ou une lecture impossible donne ``OpenWebUIError``, que l'erreur arrive à
    l'ouverture ou pendant la lecture."""
    if not setting.ready:
        raise OpenWebUIError("Open WebUI non configuré")
    request = urllib.request.Request(
        f"{setting.url}{path}",
        data=body if body is None or isinstance(body, bytes) else json.dumps(body).encode(),
        method="POST" if body is not None else "GET",
        headers={
            "Authorization": f"Bearer {setting.api_key}",
            "Content-Type": content_type,
            "User-Agent": f"wattslot/{__version__}",
        },
    )
    try:
        with _opener.open(request, timeout=timeout) as response:
            yield response
    except urllib.error.HTTPError as error:
        said = _detail(error)
        raise OpenWebUIError(
            f"HTTP {error.code} : {said}" if said else f"HTTP {error.code}", error.code
        ) from None
    except (urllib.error.URLError, TimeoutError, OSError, http.client.HTTPException) as error:
        raise OpenWebUIError(_unreachable(getattr(error, "reason", error))) from None
    except ValueError:
        raise OpenWebUIError("réponse illisible") from None


def _unreachable(reason: object) -> str:
    """Raison d'un échec du réseau, en termes fixes : le texte de l'erreur elle-même peut nommer
    des fichiers internes (« _ssl.c:1010 »)."""
    if isinstance(reason, TimeoutError):
        return "timed out"
    if isinstance(reason, ssl.SSLCertVerificationError):
        return "certificate verify failed"
    if isinstance(reason, ssl.SSLError):
        return "TLS error"
    if isinstance(reason, ConnectionRefusedError):
        return "connection refused"
    if isinstance(reason, socket.gaierror):
        return "unknown host"
    return "unreachable"


def _request(setting: OpenWebUISetting, path: str, body: object | None, timeout: float) -> Any:
    with _response(setting, path, body, timeout) as response:
        return json.loads(response.read())


DETAIL_MAX = 160  # raison donnée par Open WebUI, coupée au-delà


def _detail(error: urllib.error.HTTPError) -> str | None:
    """Raison d'un refus donnée par Open WebUI (``{"detail": "..."}``) : « HTTP 401 » seul ne
    disait pas si la clé était refusée, expirée ou absente (constaté le 02/12/2026, après une
    mise à jour d'Open WebUI). Le corps ne contient jamais la clé envoyée."""
    try:
        found = json.loads(error.read() or b"null")
    except (ValueError, OSError):
        return None
    detail = found.get("detail") if isinstance(found, dict) else None
    if not isinstance(detail, str) or not detail.strip():
        return None
    detail = " ".join(detail.split())
    return detail if len(detail) <= DETAIL_MAX else f"{detail[: DETAIL_MAX - 1]}…"


def models(setting: OpenWebUISetting) -> list[Model]:
    """Modèles proposés par Open WebUI (``{"data": [{"id", "name"}]}``), par nom."""
    found = _request(setting, "/api/models", None, MODELS_TIMEOUT_S) or {}
    listed = found.get("data") if isinstance(found, dict) else found
    return sorted(
        (
            Model(id=str(m["id"]), name=str(m.get("name") or m["id"]))
            for m in listed or []
            if isinstance(m, dict) and m.get("id")
        ),
        key=lambda m: m.name.lower(),
    )


def transcribe(setting: OpenWebUISetting, audio: bytes, language: str | None) -> str:
    """Texte du son ``audio`` (WAV), par le moteur vocal réglé dans Open WebUI ; vide si aucune
    parole n'est reconnue. Open WebUI écrit le son et le texte dans son cache."""
    boundary = uuid.uuid4().hex
    opening = f"--{boundary}\r\nContent-Disposition: form-data; name="
    parts = [f'{opening}"language"\r\n\r\n{language}\r\n'.encode()] if language else []
    parts += [
        f'{opening}"file"; filename="question.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode(),
        audio,
        f"\r\n--{boundary}--\r\n".encode(),
    ]
    sent = f"multipart/form-data; boundary={boundary}"
    path = "/api/v1/audio/transcriptions"
    with _response(setting, path, b"".join(parts), VOICE_TIMEOUT_S, sent) as response:
        found = json.loads(response.read())
    text = found.get("text") if isinstance(found, dict) else None
    if not isinstance(text, str):
        raise OpenWebUIError("réponse illisible")
    return text.strip()


async def complete(
    setting: OpenWebUISetting,
    model: str,
    system: str,
    history: list[HistoryLine],
    text: str,
    tools: list[dict[str, Any]] | None = None,
    call: ToolCaller | None = None,
) -> str:
    """Réponse du modèle au message ``text``, après les instructions et l'historique ; avec
    ``tools`` et ``call``, les appels d'outils du modèle sont exécutés et leurs résultats lui
    sont rendus, jusqu'à sa réponse."""

    async def ask(body: dict[str, Any]) -> dict[str, Any]:
        found = await asyncio.to_thread(
            _request, setting, "/api/chat/completions", {**body, "stream": False}, CHAT_TIMEOUT_S
        )
        return _message(found)

    messages = _messages(system, history, text)
    for round_ in range(MAX_TOOL_ROUNDS + 1):
        body = _body(model, messages, tools if call is not None else None, round_)
        message = await ask(body)
        calls = message.get("tool_calls") or []
        if not calls or call is None or "tools" not in body:
            return str(message.get("content") or "")
        await _run_calls(messages, message, call)
    raise OpenWebUIError("réponse sans message")  # pas atteint : le dernier tour est sans outils


async def stream(
    setting: OpenWebUISetting,
    model: str,
    system: str,
    history: list[HistoryLine],
    text: str,
    tools: list[dict[str, Any]] | None = None,
    call: ToolCaller | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Comme ``complete``, au fil de l'écriture : ``{"type": "delta", "text": ...}`` pour chaque
    morceau, ``{"type": "reading", "tools": [...]}`` quand il consulte des outils (ce qu'il avait
    écrit avant n'est pas sa réponse : la page l'efface). Fermer le générateur ferme la connexion :
    Open WebUI cesse alors de calculer."""
    messages = _messages(system, history, text)
    for round_ in range(MAX_TOOL_ROUNDS + 1):
        body = _body(model, messages, tools if call is not None else None, round_)
        content = ""
        calls: dict[int, dict[str, Any]] = {}
        chunks = _chunks(setting, {**body, "stream": True})
        try:
            async for delta in chunks:
                for part in delta.get("tool_calls") or []:
                    _add_call(calls, part)
                if piece := delta.get("content"):
                    content += str(piece)
                    yield {"type": "delta", "text": str(piece)}
        finally:
            await chunks.aclose()
        if not calls or call is None or "tools" not in body:
            return
        asked = [calls[index] for index in sorted(calls)]
        yield {"type": "reading", "tools": [one["function"]["name"] for one in asked]}
        message = {"content": content, "tool_calls": asked}
        await _run_calls(messages, message, call)


def _messages(system: str, history: list[HistoryLine], text: str) -> list[dict[str, Any]]:
    return [
        {"role": "system", "content": system},
        *(line.model_dump() for line in history),
        {"role": "user", "content": text},
    ]


def _body(
    model: str, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, round_: int
) -> dict[str, Any]:
    body: dict[str, Any] = {"model": model, "messages": messages}
    if tools and round_ < MAX_TOOL_ROUNDS:
        body["tools"] = tools
    return body


def _message(found: Any) -> dict[str, Any]:
    try:
        message: dict[str, Any] = found["choices"][0]["message"]
    except (KeyError, IndexError, TypeError):
        raise OpenWebUIError("réponse sans message") from None
    return message


async def _run_calls(
    messages: list[dict[str, Any]], message: dict[str, Any], call: ToolCaller
) -> None:
    """Exécute les appels du modèle et ajoute leurs résultats au fil."""
    calls = message["tool_calls"]
    messages.append(
        {"role": "assistant", "content": message.get("content") or "", "tool_calls": calls}
    )
    for tool_call in calls:
        function = tool_call.get("function") or {}
        name = str(function.get("name") or "")
        messages.append(
            {
                "role": "tool",
                "tool_call_id": str(tool_call.get("id") or name),
                "content": await call(name, _arguments(function.get("arguments"))),
            }
        )


def _add_call(calls: dict[int, dict[str, Any]], part: dict[str, Any]) -> None:
    """Un appel d'outil arrive en morceaux : son nom d'abord, puis ses arguments bout à bout."""
    index = int(part.get("index") or 0)
    function = part.get("function") or {}
    known = calls.setdefault(
        index, {"id": "", "type": "function", "function": {"name": "", "arguments": ""}}
    )
    known["id"] = part.get("id") or known["id"]
    known["function"]["name"] = function.get("name") or known["function"]["name"]
    arguments = function.get("arguments")
    if isinstance(arguments, dict):  # certains modèles les donnent entiers, en objet
        arguments = json.dumps(arguments)
    known["function"]["arguments"] += arguments or ""


async def _chunks(
    setting: OpenWebUISetting, body: dict[str, Any]
) -> AsyncGenerator[dict[str, Any]]:
    """Morceaux de la réponse (« data: {...} »), lus dans un fil à part. Une réponse entière en
    JSON, d'un serveur qui ne sait pas écrire au fil de l'eau, est rendue d'un seul tenant."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict[str, Any] | OpenWebUIError | None] = asyncio.Queue()
    stopped = threading.Event()

    def put(item: dict[str, Any] | OpenWebUIError | None) -> None:
        if not stopped.is_set():
            loop.call_soon_threadsafe(queue.put_nowait, item)

    def read() -> None:
        try:
            with _response(setting, "/api/chat/completions", body, CHAT_TIMEOUT_S) as response:
                if "event-stream" not in (response.headers.get("Content-Type") or ""):
                    put(_message(json.loads(response.read())))
                    return
                for raw in response:
                    if stopped.is_set():
                        return  # quitter ferme la connexion
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        return
                    found = json.loads(data)
                    if isinstance(found, dict) and found.get("error"):
                        raise OpenWebUIError(_reason(found["error"]))
                    choices = found.get("choices") if isinstance(found, dict) else None
                    if choices:
                        put(choices[0].get("delta") or {})
        except OpenWebUIError as error:
            put(error)
        finally:
            put(None)

    threading.Thread(target=read, name="open-webui", daemon=True).start()
    try:
        while (item := await queue.get()) is not None:
            if isinstance(item, OpenWebUIError):
                raise item
            yield item
    finally:
        stopped.set()


def _reason(error: Any) -> str:
    said = error.get("message") if isinstance(error, dict) else error
    text = " ".join(str(said or "erreur").split())
    return text if len(text) <= DETAIL_MAX else f"{text[: DETAIL_MAX - 1]}…"


def _arguments(raw: Any) -> dict[str, Any]:
    """Arguments d'un appel : un objet, ou sa forme JSON (API compatible OpenAI)."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "{}")
        except ValueError:
            return {}
    return raw if isinstance(raw, dict) else {}
