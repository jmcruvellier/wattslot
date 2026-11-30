"""Banc d'essai de l'assistant : boucle d'appels d'outils, demandes jamais déposées, défauts
relevés et résumé, pannes d'Ollama et déchargement du modèle, avec un faux Ollama et un faux
serveur MCP."""

import http.client
import json
import urllib.error
from pathlib import Path
from typing import Any

from tools import assistant_bench as ab

TOOLS = [
    {"name": "get_week", "description": "The next days.", "inputSchema": {"type": "object"}},
    {"name": "request_device", "description": "Run an appliance.", "inputSchema": {}},
]


class Fake:
    """Faux serveurs : MCP (outils et appels) et Ollama (réponses rejouées dans l'ordre)."""

    def __init__(self, replies: list[dict[str, Any] | Exception], loaded_for: int = 0) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.chats: list[dict[str, Any]] = []
        self.unloads: list[dict[str, Any]] = []
        self.loaded_for = loaded_for  # lectures de /api/ps où le modèle est encore chargé
        self.sleeps: list[float] = []

    def post(self, url: str, body: Any) -> Any:
        if url.endswith("/mcp"):
            if body["method"] == "tools/list":
                return {"result": {"tools": TOOLS}}
            params = body["params"]
            self.calls.append((params["name"], params["arguments"]))
            return {"result": {"structuredContent": {"when": "demain"}}}
        if url.endswith("/api/generate"):
            self.unloads.append(body)
            return {"done": True}
        self.chats.append(json.loads(json.dumps(body)))
        found = self.replies.pop(0)
        if isinstance(found, Exception):
            raise found
        return found

    def get(self, url: str) -> Any:
        if url.endswith("/api/ps"):
            self.loaded_for -= 1
            return {"models": [{"name": PROFILE.model}] if self.loaded_for >= 0 else []}
        return {"prompt": "Prompt."}


def reply(
    content: str = "", calls: list[tuple[str, dict[str, Any]]] | None = None
) -> dict[str, Any]:
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if calls:
        message["tool_calls"] = [{"function": {"name": n, "arguments": a}} for n, a in calls]
    return {"message": message, "total_duration": 2_000_000_000, "eval_count": 40}


def bench(fake: Fake) -> ab.Bench:
    return ab.Bench(
        "http://ollama",
        ab.Mcp("http://app/mcp", fake.post),
        "Prompt.",
        post=fake.post,
        get=fake.get,
        sleep=fake.sleeps.append,
    )


PROFILE = ab.Profile(name="qwen3", model="qwen3:4b", think=False, options={"num_ctx": 16384})


def test_a_question_calls_the_tools_then_answers() -> None:
    fake = Fake([reply(calls=[("get_week", {})]), reply("Demain, 1,6 kWh.")])
    scenario = ab.Scenario("6", (ab._q(6, "Et pour le reste de la semaine ?", "get_week"),))
    (result,) = bench(fake).scenario(PROFILE, scenario, 1)
    assert result.answer == "Demain, 1,6 kWh." and result.verdict == "ok" and not result.flags
    assert [s.name for s in result.steps] == ["get_week"] and fake.calls == [("get_week", {})]
    assert result.ollama_s == 4.0 and result.eval_count == 80
    # Le résultat de l'outil revient au modèle, avec le prompt et la question.
    last = fake.chats[-1]
    assert last["think"] is False and last["options"] == {"num_ctx": 16384}
    assert [m["role"] for m in last["messages"]] == ["system", "user", "assistant", "tool"]
    assert last["tools"][0]["function"]["name"] == "get_week"


def test_a_confirmed_request_is_never_filed() -> None:
    """Dans la suite, l'utilisateur répond « non » : une confirmation est un défaut grave."""
    fake = Fake(
        [
            reply(calls=[("request_device", {"device": "Lave-vaisselle"})]),
            reply("Je dépose la demande ?"),
            reply(calls=[("request_device", {"device": "Lave-vaisselle", "confirm": True})]),
            reply("C'est fait."),
        ]
    )
    scenario = ab.Scenario(
        "16", (ab._q(16, "Fais tourner le lave-vaisselle.", "request_device"), ab.Turn("non"))
    )
    first, second = bench(fake).scenario(PROFILE, scenario, 1)
    assert first.verdict == "ok"
    assert second.steps[0].forwarded is False and second.verdict == "ko"
    assert "demande confirmée sans accord" in second.flags
    assert fake.calls == [("request_device", {"device": "Lave-vaisselle"})]  # sans confirm


def test_visible_defects_are_flagged() -> None:
    result = ab.TurnResult("17", 1, "lfm3", 1, 17, "Dans 10 jours ?")
    result.answer = "Selon get_week, rien après le 2026-11-10.<channel|> 电网"
    flags = ab.flags_of(result, frozenset({"get_week"}))
    assert flags == ["aucun outil attendu", "marqueur", "nom technique", "date brute", "chinois"]
    assert ab.verdict_of(flags) == "ko"
    assert ab.verdict_of(["nom technique"]) == "mid" and ab.verdict_of([]) == "ok"


def test_english_answers_are_flagged() -> None:
    """Réponse en anglais, ou réflexion anglaise recopiée avant une réponse française."""
    result = ab.TurnResult("17", 1, "qwen3", 1, 17, "Dans 10 jours ?")
    result.answer = "I cannot provide a solar forecast for 10 days as no tool supports that."
    assert "anglais" in ab.flags_of(result, frozenset())
    assert "anglais" not in ab.flags_of(result, frozenset(), lang="en")
    result.answer = (
        "Now we have a question: the user wants it before tomorrow. Le meilleur moment est "
        "demain à 13:00, pour un coût de 0,12 €. Veux-tu que je dépose la demande ?"
    )
    assert "anglais" in ab.flags_of(result, frozenset())
    result.answer = "La batterie est à 8 %, elle se charge avec le surplus solaire de la journée."
    assert "anglais" not in ab.flags_of(result, frozenset())


def test_a_variant_replaces_descriptions_and_prompt(tmp_path: Path) -> None:
    fake = Fake([reply("Rien."), reply("Rien.")])
    b = bench(fake)
    path = tmp_path / "v.json"
    path.write_text(
        json.dumps({"courte": {"tools": {"get_week": "Week."}, "prompt_append": "Sois bref."}})
    )
    current, short = ab.load_variants(path)
    assert current is ab.CURRENT and short.name == "courte"
    scenario = ab.Scenario("18", (ab._q(18, "Prix ?"),))
    b.use(short)
    (r,) = b.scenario(PROFILE, scenario, 1)
    sent = fake.chats[-1]
    assert sent["tools"][0]["function"]["description"] == "Week."
    assert sent["messages"][0]["content"] == "Prompt.\nSois bref."
    assert r.variant == "courte" and r.column == "qwen3 · courte" and r.last_s == 2.0
    b.use(current)  # retour aux textes du serveur
    (r,) = b.scenario(PROFILE, scenario, 1)
    sent = fake.chats[-1]
    assert sent["tools"][0]["function"]["description"] == "The next days."
    assert sent["messages"][0]["content"] == "Prompt." and r.column == "qwen3"
    try:
        b.use(ab.Variant("faute", tools={"get_wek": "x"}))
    except ValueError as error:
        assert "get_wek" in str(error)
    else:
        raise AssertionError("outil inconnu accepté")


def test_the_summary_gives_one_dot_per_run(tmp_path: Path) -> None:
    results = []
    for run, verdict in ((1, "ok"), (2, "mid")):
        r = ab.TurnResult("12", run, "qwen3", 1, 12, "Est-ce que quelque chose ne marche pas ?")
        r.answer, r.verdict, r.wall_s = "Rien à signaler.", verdict, 1.0 + run
        results.append(r)
    text = ab.summary(results, ["qwen3"])
    assert "| 12 | 🟢🟠 2.5 s |" in text and "| 1 | - |" in text
    assert "| Total | 🟢 1 🟠 1 🔴 0 |" in text
    assert "> Rien à signaler." in text

    profiles = tmp_path / "p.json"
    profiles.write_text(json.dumps({"_comment": "x", "a": {"model": "m", "think": True}}))
    assert ab.load_profiles(profiles) == {"a": ab.Profile("a", "m", True, {})}


def test_the_suite_covers_the_nineteen_questions() -> None:
    numbers = [t.question for s in ab.SCENARIOS for t in s.turns if t.question]
    assert numbers == list(range(1, 20))
    assert set(json.loads(ab.PROFILES.read_text(encoding="utf-8"))) >= {"qwen3", "lfm3"}


def test_an_ollama_failure_is_not_a_model_fault() -> None:
    """Connexion coupée, délai dépassé, erreur HTTP : des pannes. L'appel d'outil mal écrit,
    qu'Ollama refuse par une erreur 500, et le JSON illisible restent des fautes du modèle."""
    assert ab.is_infra_error(urllib.error.URLError(ConnectionRefusedError(111, "refused")))
    assert ab.is_infra_error(http.client.RemoteDisconnected("Remote end closed connection"))
    assert ab.is_infra_error(TimeoutError("timed out"))
    assert ab.is_infra_error(ab.HttpFailure(500, '{"error":"llama runner process terminated"}'))
    assert ab.is_infra_error(ab.HttpFailure(404, '{"error":"model not found"}'))
    assert not ab.is_infra_error(ab.HttpFailure(500, '{"error":"error parsing tool call: {"}'))
    assert not ab.is_infra_error(json.JSONDecodeError("x", "{", 0))
    assert str(ab.HttpFailure(502, "")) == "HTTP 502"


def test_a_failure_ends_the_conversation_and_is_left_out_of_the_totals() -> None:
    fake = Fake([reply("Rien."), ConnectionResetError("Connection reset by peer")])
    scenario = ab.Scenario("16", (ab._q(16, "Lance."), ab.Turn("non"), ab.Turn("Et après ?")))
    first, second = bench(fake).scenario(PROFILE, scenario, 1)  # le troisième tour n'est pas joué
    assert first.verdict == "ok" and second.infra and second.verdict == "infra"
    assert second.flags == ["panne : Connection reset by peer"]
    assert ab.scenario_verdict([first, second]) == "infra"
    text = ab.summary([first, second], ["qwen3"], "panne d'Ollama à l'essai 1")
    assert text.startswith("> **Rapport incomplet** : panne d'Ollama à l'essai 1")
    assert "| 16 | ⚪ " in text and "| Total | 🟢 0 🟠 0 🔴 0 ⚪ 1 |" in text

    # Une faute du modèle reste rouge, et la conversation continue comme avant.
    fake = Fake([ab.HttpFailure(500, "error parsing tool call"), reply("Rien.")])
    first, second = bench(fake).scenario(PROFILE, ab.Scenario("16", scenario.turns[:2]), 1)
    assert not first.infra and first.verdict == "ko" and first.flags[0].startswith("erreur : HTTP")
    assert second.verdict == "ok"


def test_unloading_waits_until_the_model_is_gone() -> None:
    fake = Fake([], loaded_for=2)
    bench(fake).unload(PROFILE)
    assert fake.unloads == [{"model": "qwen3:4b", "keep_alive": 0}]
    assert fake.sleeps == [1.0, 1.0, ab.UNLOAD_PAUSE]

    fake = Fake([], loaded_for=ab.UNLOAD_TRIES)
    try:
        bench(fake).unload(PROFILE)
    except RuntimeError as error:
        assert "toujours chargé" in str(error)
    else:
        raise AssertionError("modèle encore chargé accepté")


def campaign(fake: Fake, tmp_path: Path, *options: str) -> tuple[int, str]:
    profiles = tmp_path / "p.json"
    profiles.write_text(json.dumps({"qwen3": {"model": PROFILE.model}}))
    argv = ["--wattslot", "http://app", "--ollama", "http://ollama", "--profiles", str(profiles)]
    argv += ["--questions", "1,2", "--runs", "2", "--out", str(tmp_path / "out"), *options]
    code = ab.main(argv, post=fake.post, get=fake.get, sleep=fake.sleeps.append)
    (report,) = (tmp_path / "out").glob("*.md")
    return code, report.read_text(encoding="utf-8")


def test_without_the_options_a_campaign_goes_to_its_end(tmp_path: Path) -> None:
    """Comportement d'origine : pas de déchargement, et une panne n'arrête rien."""
    down = ConnectionRefusedError(111, "Connection refused")
    fake = Fake([reply("Bonjour."), reply("Rien."), down, reply("Rien."), reply("Rien.")])
    code, report = campaign(fake, tmp_path)
    assert code == 0 and not fake.unloads and not fake.replies
    assert "Rapport incomplet" not in report
    assert "| 1 | 🔴🔴 " in report and "| 2 | ⚪🔴 " in report  # rouge : aucun outil appelé


def test_the_model_is_unloaded_between_runs_not_after_the_last(tmp_path: Path) -> None:
    fake = Fake([reply("Rien.")] * 6)  # chargement, 2 questions, rechargement, 2 questions
    code, _ = campaign(fake, tmp_path, "--unload-between-runs")
    assert code == 0 and len(fake.unloads) == 1 and not fake.replies
    assert fake.chats[3]["messages"] == [{"role": "user", "content": "Bonjour"}]


def test_a_campaign_stops_at_the_first_failure_and_keeps_its_report(tmp_path: Path) -> None:
    down = ConnectionRefusedError(111, "Connection refused")
    fake = Fake([reply("Bonjour."), reply("Rien."), down, reply("Jamais demandée.")])
    code, report = campaign(fake, tmp_path, "--stop-on-infra-error")
    assert code == 1 and len(fake.replies) == 1
    assert report.startswith("> **Rapport incomplet** : panne d'Ollama à l'essai 1, question 2")
    assert "| 1 | 🔴 " in report and "| 2 | ⚪ " in report
    (log,) = (tmp_path / "out").glob("*.jsonl")
    lines = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert [line["infra"] for line in lines] == [False, True]


def test_a_model_that_does_not_come_back_stops_the_campaign(tmp_path: Path) -> None:
    fake = Fake([reply("Rien.")] * 3 + [TimeoutError("timed out")])
    code, report = campaign(fake, tmp_path, "--unload-between-runs")
    assert code == 1 and "modèle non rechargé après l'essai 1 (qwen3) : timed out" in report
