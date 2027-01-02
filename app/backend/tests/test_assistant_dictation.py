"""Dictée : le son part au moteur vocal de l'assistant préféré de Home Assistant."""

import asyncio
import io
import json
import threading
import wave
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from email import message_from_bytes
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.fake_home_assistant import default_responses, fake_home_assistant, running_client
from tests.test_health import _settings
from wattslot.assistant import dictation
from wattslot.main import create_app
from wattslot.runtime import HomeAssistantTarget

ENGINE = "stt.voix"


def _pipelines(**fields: Any) -> dict[str, Any]:
    preferred = {"id": "p1", "language": "fr", "stt_engine": ENGINE, "stt_language": "fr-FR"}
    return {
        "pipelines": [{"id": "p0", "stt_engine": "stt.autre"}, preferred | fields],
        "preferred_pipeline": "p1",
    }


def _responses(**fields: Any) -> dict[str, Any]:
    state = {"entity_id": ENGINE, "state": "unknown", "attributes": {"friendly_name": "Voix"}}
    return default_responses() | {
        "assist_pipeline/pipeline/list": _pipelines(**fields),
        "get_states": [state],
    }


def _sound(seconds: float = 0.1, rate: int = 16_000, channels: int = 1) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as sound:
        sound.setnchannels(channels)
        sound.setsampwidth(2)
        sound.setframerate(rate)
        sound.writeframes(bytes(int(seconds * rate) * 2 * channels))
    return out.getvalue()


async def _chunks(audio: bytes) -> AsyncIterator[bytes]:
    for at in range(0, len(audio), 65_536):
        yield audio[at : at + 65_536]


@contextmanager
def _rest(status: int, reply: object) -> Iterator[tuple[str, list[dict[str, Any]]]]:
    """API REST de HA : adresse du WebSocket correspondante, et requêtes reçues."""
    received: list[dict[str, Any]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            received.append({"path": self.path, "headers": dict(self.headers), "body": body})
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(reply).encode())

        def log_message(self, format: str, *args: Any) -> None: ...

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"ws://127.0.0.1:{server.server_port}/api/websocket", received
    finally:
        server.shutdown()
        server.server_close()


async def _transcribe(url: str, responses: dict[str, Any], expected: str = ENGINE) -> str:
    async with running_client(fake_home_assistant(responses)) as client:
        target = HomeAssistantTarget(url, "jeton")
        return (await dictation.transcribe(client, target, _sound(), expected)).text


async def _state(responses: dict[str, Any]) -> dictation.Dictation:
    async with running_client(fake_home_assistant(responses)) as client:
        return await dictation.state_of(client)


def test_the_sound_goes_to_the_engine_of_the_preferred_assistant() -> None:
    with _rest(200, {"text": " Combien hier ? ", "result": "success"}) as (url, received):
        text = asyncio.run(_transcribe(url, _responses()))

    assert text == "Combien hier ?"
    (request,) = received
    assert request["path"] == "/api/stt/stt.voix"
    assert request["headers"]["Authorization"] == "Bearer jeton"
    assert "language=fr-FR" in request["headers"]["X-Speech-Content"]
    assert request["body"] == _sound()


def test_the_sound_never_goes_to_an_engine_the_user_was_not_told_about() -> None:
    with (
        _rest(200, {"text": "x", "result": "success"}) as (url, received),
        pytest.raises(dictation.EngineChangedError),
    ):
        asyncio.run(_transcribe(url, _responses(), expected="stt.autre"))

    assert received == []


def test_silence_gives_an_empty_text() -> None:
    with _rest(200, {"text": "", "result": "success"}) as (url, _):
        assert asyncio.run(_transcribe(url, _responses())) == ""


@pytest.mark.parametrize(
    ("status", "reply", "code"),
    [
        (200, {"text": None, "result": "error"}, "engine_failed"),
        (401, {}, "token_refused"),
        (404, {}, "no_engine"),
        (415, {}, "unsupported"),
        (500, {}, "engine_failed"),
    ],
)
def test_a_failure_is_named(status: int, reply: object, code: str) -> None:
    with (
        _rest(status, reply) as (url, _),
        pytest.raises(dictation.DictationError) as failure,
    ):
        asyncio.run(_transcribe(url, _responses()))

    assert failure.value.code == code


def test_the_page_knows_whether_dictation_is_possible() -> None:
    ready = asyncio.run(_state(_responses()))
    assert (ready.state, ready.id, ready.engine, ready.language) == (
        "ready",
        ENGINE,
        "Voix",
        "fr-FR",
    )
    # Sans langue propre à la voix, celle de l'assistant.
    assert asyncio.run(_state(_responses(stt_language=None))).language == "fr"
    assert asyncio.run(_state(_responses(stt_engine=None))).state == "no_engine"
    # Liste illisible : ce n'est pas la même chose qu'un moteur absent.
    assert asyncio.run(_state(default_responses())).state == "unavailable"


@pytest.mark.parametrize(
    "audio",
    [
        b"",
        b"pas du son",
        _sound(rate=48_000),
        _sound(channels=2),
        _sound(seconds=0),
        _sound(seconds=dictation.LONGEST_S + 1),
    ],
    ids=["vide", "texte", "48 kHz", "stéréo", "sans échantillon", "trop long"],
)
def test_another_sound_is_refused(audio: bytes) -> None:
    with pytest.raises(dictation.AudioError):
        asyncio.run(dictation.read_audio(_chunks(audio)))


def test_without_home_assistant(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        assert api.get("/api/assistant/dictation").json()["state"] == "disconnected"
        assert api.post("/api/assistant/dictation?engine=x", content=_sound()).status_code == 503


@contextmanager
def _web_ui(status: int, body: object) -> Iterator[tuple[str, list[dict[str, Any]]]]:
    """Faux Open WebUI : garde ce qui arrive, répond toujours la même chose."""
    received: list[dict[str, Any]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            sent = self.rfile.read(int(self.headers["Content-Length"]))
            head = f"Content-Type: {self.headers['Content-Type']}\r\n\r\n".encode()
            form = message_from_bytes(head + sent)
            parts = {
                str(part.get_param("name", header="content-disposition")): part
                for part in form.walk()
                if not part.is_multipart()
            }
            received.append(
                {"path": self.path, "key": self.headers["Authorization"], "parts": parts}
            )
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", received
    finally:
        server.shutdown()
        server.server_close()


def _with_web_ui(api: TestClient, url: str) -> str:
    """Règle Open WebUI, et rend l'identifiant annoncé à l'utilisateur."""
    api.put("/api/assistant/open-webui", json={"url": url, "api_key": "cle-de-test"})
    found = api.get("/api/assistant/dictation?via=open_webui").json()
    assert (found["state"], found["engine"], found["language"]) == ("ready", "Open WebUI", None)
    return str(found["id"])


def test_open_webui_transcribes_without_home_assistant(tmp_path: Path) -> None:
    with (
        _web_ui(200, {"text": " Combien hier ? ", "filename": "x.wav"}) as (url, received),
        TestClient(create_app(_settings(tmp_path))) as api,
    ):
        engine = _with_web_ui(api, url)
        assert url not in engine  # l'adresse ne passe pas dans celle de la requête
        answer = api.post(f"/api/assistant/dictation?engine={engine}&language=fr", content=_sound())

    assert answer.json() == {"text": "Combien hier ?"}
    [sent] = received
    assert sent["path"] == "/api/v1/audio/transcriptions"
    assert sent["key"] == "Bearer cle-de-test"
    assert sent["parts"]["language"].get_payload() == "fr"
    assert sent["parts"]["file"].get_content_type() == "audio/wav"
    assert sent["parts"]["file"].get_payload(decode=True) == _sound()


@pytest.mark.parametrize(
    ("said", "kept"), [(" … ", ""), ("... ♪", ""), ("22 h ?", "22 h ?"), ("Été", "Été")]
)
def test_a_text_without_words_is_silence(tmp_path: Path, said: str, kept: str) -> None:
    with (
        _web_ui(200, {"text": said}) as (url, _),
        TestClient(create_app(_settings(tmp_path))) as api,
    ):
        engine = _with_web_ui(api, url)
        answer = api.post(f"/api/assistant/dictation?engine={engine}", content=_sound())
    assert answer.json() == {"text": kept}

    with _rest(200, {"text": said, "result": "success"}) as (url, _):
        assert asyncio.run(_transcribe(url, _responses())) == kept


def test_open_webui_at_another_address_gets_nothing(tmp_path: Path) -> None:
    with (
        _web_ui(200, {"text": "x"}) as (url, received),
        TestClient(create_app(_settings(tmp_path))) as api,
    ):
        engine = _with_web_ui(api, "http://192.0.2.1:3000")
        _with_web_ui(api, url)
        answer = api.post(f"/api/assistant/dictation?engine={engine}", content=_sound())

    assert (answer.status_code, received) == (409, [])


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [
        (401, {"detail": "x"}, "token_refused"),
        (403, {"detail": "x"}, "forbidden"),
        (400, {"detail": "Transcription failed."}, "engine_failed"),
        (200, {"filename": "x.wav"}, "engine_failed"),
    ],
)
def test_a_refusal_of_open_webui_has_its_code(
    tmp_path: Path, status: int, body: dict[str, Any], code: str
) -> None:
    with (
        _web_ui(status, body) as (url, _),
        TestClient(create_app(_settings(tmp_path))) as api,
    ):
        engine = _with_web_ui(api, url)
        answer = api.post(f"/api/assistant/dictation?engine={engine}", content=_sound())

    assert (answer.status_code, answer.json()["detail"]) == (502, code)


def test_open_webui_absent_or_unreachable(tmp_path: Path) -> None:
    with TestClient(create_app(_settings(tmp_path))) as api:
        found = api.get("/api/assistant/dictation?via=open_webui").json()
        assert found["state"] == "not_set"
        engine = _with_web_ui(api, "http://127.0.0.1:9")
        answer = api.post(f"/api/assistant/dictation?engine={engine}", content=_sound())

    assert answer.json()["detail"] == "unreachable"
