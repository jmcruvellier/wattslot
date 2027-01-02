"""Dictée d'une question à l'assistant : le navigateur enregistre quelques secondes de voix, et le
moteur vocal de l'assistant préféré de Home Assistant les transcrit (``POST /api/stt/<moteur>``).

Le son reste en mémoire le temps de l'envoi : il n'est ni écrit sur le disque, ni journalisé. Le
moteur est celui que l'utilisateur a choisi dans HA, lu à chaque fois et jamais reçu du navigateur.
Transcrire ne change rien dans HA : la dictée reste possible en lecture seule.

https://github.com/home-assistant/core/blob/dev/homeassistant/components/stt/__init__.py
"""

import asyncio
import http.client
import io
import json
import urllib.error
import urllib.request
import wave
from collections.abc import AsyncIterator
from typing import Any, Literal
from urllib.parse import quote

from pydantic import BaseModel

from wattslot.home_assistant import ConnectionState, HomeAssistantClient
from wattslot.published_sensors import rest_url
from wattslot.runtime import HomeAssistantTarget

SAMPLE_RATE = 16_000
LONGEST_S = 31  # 30 s dictées, et la fin du dernier morceau
LARGEST_BYTES = LONGEST_S * SAMPLE_RATE * 2 + 4_096
TIMEOUT_S = 60.0


class Dictation(BaseModel):
    """Ce que la page peut proposer : ``unavailable``, la liste des assistants n'a pas pu être
    lue (à réessayer), à la différence de ``no_engine``, qui se règle dans HA."""

    state: Literal["ready", "disconnected", "no_engine", "unavailable"]
    id: str | None = None  # entité du moteur, rendue avec le son
    engine: str | None = None  # nom affiché
    language: str | None = None


class Transcript(BaseModel):
    text: str  # vide : aucune parole reconnue


class DictationError(Exception):
    """Transcription impossible ; ``code`` est rendu à la page."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class AudioError(ValueError):
    """Son refusé : trop long, vide, ou pas au format attendu."""


class EngineChangedError(Exception):
    """Le moteur vocal n'est plus celui que l'utilisateur a vu : le son ne lui est pas envoyé."""


async def _engine(client: HomeAssistantClient) -> tuple[str, str] | None:
    """Moteur et langue de l'assistant préféré ; aucun s'il n'en a pas."""
    found = await client.command("assist_pipeline/pipeline/list") or {}
    preferred = found.get("preferred_pipeline")
    pipeline: dict[str, Any] = next(
        (p for p in found.get("pipelines") or [] if p.get("id") == preferred), {}
    )
    engine = pipeline.get("stt_engine")
    language = pipeline.get("stt_language") or pipeline.get("language")
    return (str(engine), str(language)) if engine and language else None


def _name(client: HomeAssistantClient, engine: str) -> str:
    state = client.snapshot.states.get(engine) or {}
    return str((state.get("attributes") or {}).get("friendly_name") or engine)


async def state_of(client: HomeAssistantClient | None) -> Dictation:
    if client is None or client.status.state is not ConnectionState.CONNECTED:
        return Dictation(state="disconnected")
    try:
        found = await _engine(client)
    except Exception:  # noqa: BLE001 — la page propose de réessayer
        return Dictation(state="unavailable")
    if found is None:
        return Dictation(state="no_engine")
    engine, language = found
    return Dictation(state="ready", id=engine, engine=_name(client, engine), language=language)


async def read_audio(chunks: AsyncIterator[bytes]) -> bytes:
    """Son reçu, borné pendant la lecture ; ``AudioError`` s'il n'est pas en WAV 16 kHz, mono,
    16 bits."""
    audio = bytearray()
    async for chunk in chunks:
        audio += chunk
        if len(audio) > LARGEST_BYTES:
            raise AudioError("too_long")
    try:
        with wave.open(io.BytesIO(bytes(audio))) as sound:
            shape = (sound.getframerate(), sound.getnchannels(), sound.getsampwidth())
            frames = sound.getnframes()
    except (wave.Error, EOFError) as error:
        raise AudioError("format") from error
    if shape != (SAMPLE_RATE, 1, 2):
        raise AudioError("format")
    if frames == 0:
        raise AudioError("empty")
    return bytes(audio)


def _post(url: str, token: str, language: str, audio: bytes) -> dict[str, Any]:
    request = urllib.request.Request(
        url,
        data=audio,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "audio/wav",
            "X-Speech-Content": (
                f"format=wav; codec=pcm; sample_rate={SAMPLE_RATE}; bit_rate=16; channel=1; "
                f"language={language}"
            ),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            found = json.loads(response.read())
    except urllib.error.HTTPError as error:
        codes = {401: "token_refused", 404: "no_engine", 415: "unsupported"}
        raise DictationError(codes.get(error.code, "engine_failed")) from error
    except TimeoutError as error:
        raise DictationError("timeout") from error
    except (OSError, http.client.HTTPException) as error:
        timed_out = isinstance(getattr(error, "reason", None), TimeoutError)
        raise DictationError("timeout" if timed_out else "unreachable") from error
    except ValueError as error:
        raise DictationError("engine_failed") from error
    return found if isinstance(found, dict) else {}


async def transcribe(
    client: HomeAssistantClient, target: HomeAssistantTarget, audio: bytes, expected: str
) -> Transcript:
    """``expected`` : moteur annoncé à l'utilisateur avant d'ouvrir le micro."""
    try:
        found = await _engine(client)
    except Exception as error:
        raise DictationError("unreachable") from error
    if found is None:
        raise DictationError("no_engine")
    engine, language = found
    if engine != expected:
        raise EngineChangedError(engine)
    provider = target.token_provider
    try:
        token = await provider() if provider is not None else target.token
    except Exception as error:
        raise DictationError("token_refused") from error
    url = f"{rest_url(target.websocket_url)}/stt/{quote(engine, safe='')}"
    result = await asyncio.to_thread(_post, url, token, language, audio)
    if result.get("result") != "success":
        raise DictationError("engine_failed")
    return Transcript(text=str(result.get("text") or "").strip())
