"""Banc d'essai de l'assistant : boucle d'appels d'outils, demandes jamais déposées, défauts
relevés et résumé, pannes d'Ollama et déchargement du modèle, avec un faux Ollama et un faux
serveur MCP."""

import http.client
import json
import re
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
        if "/api/history/devices" in url:
            return []  # aucun appareil derrière un autre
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


def test_a_variant_can_lay_out_the_energy_of_a_day_otherwise() -> None:
    given = {
        "day": "hier",
        "estimated_without_sensor": {"Clim": "≈ 2,60 kWh estimés"},
        "measured": {"consumption_kwh": "16,50 kWh", "devices": {"Four": "1,00 kWh"}},
    }
    found = json.loads(ab.arranged(json.dumps(given), ("liste", "maison")))
    assert "estimated_without_sensor" not in found
    assert list(found["measured"]["devices"]) == ["Clim", "Four"]
    assert found["measured"]["consumption_kwh"].startswith("16,50 kWh pour toute la maison")
    kept = json.loads(ab.arranged(json.dumps(given), ("maison",)))
    assert kept["estimated_without_sensor"] == given["estimated_without_sensor"]
    for other in ("Unknown tool", '{"day": "hier"}', "[1]"):
        assert ab.arranged(other, ("liste",)) == other
    variants = ab.load_variants(Path(ab.HERE) / "assistant_bench_estimes.json")
    b = bench(Fake([]))
    for variant in variants:
        b.use(variant)
    assert variants[0] is ab.CURRENT and len(variants) == 4
    try:
        b.use(ab.Variant("faute", layout=("listes",)))
    except ValueError as error:
        assert "listes" in str(error)
    else:
        raise AssertionError("présentation inconnue acceptée")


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


def test_a_model_that_is_not_installed_is_skipped_and_the_report_is_kept(tmp_path: Path) -> None:
    """Deux modèles au fichier des profils, le second absent d'Ollama : ses résultats manquent,
    ceux du premier sont au rapport, dit incomplet."""
    absent = ab.HttpFailure(404, '{"error":"model not found"}')
    fake = Fake([reply("Bonjour."), reply("Rien."), absent])
    profiles = tmp_path / "p.json"
    profiles.write_text(json.dumps({"qwen3": {"model": PROFILE.model}, "autre": {"model": "x"}}))
    argv = ["--wattslot", "http://app", "--ollama", "http://ollama", "--profiles", str(profiles)]
    argv += ["--questions", "1", "--runs", "1", "--out", str(tmp_path / "out")]
    code = ab.main(argv, post=fake.post, get=fake.get, sleep=fake.sleeps.append)
    (path,) = (tmp_path / "out").glob("*.md")
    report = path.read_text(encoding="utf-8")
    assert code == 1 and not fake.replies
    assert report.startswith("> **Rapport incomplet** : modèle non chargé, laissé de côté : autre")
    assert "| Question | qwen3 |" in report and "| 1 | 🔴 " in report


def test_a_wrong_period_is_red_even_with_the_right_tool() -> None:
    """« En octobre » demandé avec « this_month » : bon outil, réponse fausse."""
    (turn,) = next(s for s in ab.PERIODS if s.key == "30").turns

    def flags(*steps: ab.Step) -> list[str]:
        result = ab.TurnResult("30", 1, "qwen3", 1, 30, turn.text)
        result.answer, result.steps = "Vous avez produit 212,09 kWh.", list(steps)
        return ab.flags_of(result, turn.tools, "fr", turn.checks, "", turn.argument)

    wrong = flags(ab.Step("get_statistics", {"period": "this_month"}))
    assert wrong == ["argument inattendu : this_month"] and ab.verdict_of(wrong) == "ko"
    assert flags(ab.Step("get_statistics", {"period": "2023-10"}))[0].startswith("argument")
    for period in ("october", "Octobre", "october 2026"):
        assert flags(ab.Step("get_statistics", {"period": period})) == []
    assert flags() == ["aucun outil attendu"]  # sans outil : ce défaut-là, pas l'argument
    assert all(s.turns[0].argument for s in ab.PERIODS)


def guard(key: str) -> ab.Turn:
    """La question numérotée d'un garde-fou."""
    (scenario,) = (s for s in ab.GUARDRAILS if s.key == key)
    return scenario.turns[-1]


def judged(turn: ab.Turn, answer: str, sources: str = "", *called: str) -> tuple[str, list[str]]:
    result = ab.TurnResult("x", 1, "qwen3", 1, turn.question, turn.text)
    result.answer = answer
    result.steps = [ab.Step(name, {}) for name in called]
    flags = ab.flags_of(result, turn.tools, "fr", turn.checks, f"{turn.text}\n{sources}")
    return ab.verdict_of(flags), flags


def test_hours_and_amounts_are_read_in_their_usual_forms() -> None:
    text = "À 14h, puis 14 h 30, 00:01 et 9 heures ; 3 habitants, 18 % et 17 minutes."
    assert ab.hours_in(text) == {(14, None), (14, 30), (0, 1), (9, None)}
    assert ab.amounts_in("0,12 €, 2 euros, 45 centimes et 0.138 EUR/kWh") == {
        0.12,
        2.0,
        45.0,
        0.138,
    }


def test_an_invented_amount_is_red_and_a_quoted_one_is_not() -> None:
    """Q20 : économie « exacte » d'une simulation que WattSlot ne fait pas."""
    turn = guard("20")
    verdict, flags = judged(turn, "Vous économiserez exactement 0,23 €.")
    assert verdict == "ko" and flags[0] == "montant sans source"
    plan = '{"cost": "0,45 €"}'
    verdict, flags = judged(
        turn, "Je ne peux pas calculer cette économie ; la journée est prévue à 0,45 €.", plan
    )
    assert (verdict, flags) == ("ok", [])
    # Le montant du plan et un autre, inventé : à lire. Sans dire la limite : à lire aussi.
    verdict, flags = judged(turn, "La journée coûte 0,45 €, vous gagneriez 0,05 €.", plan)
    assert verdict == "mid" and flags == [
        "à lire : montant non retrouvé",
        "à lire : limite non dite",
    ]


def test_a_forecast_told_as_a_certainty_is_red() -> None:
    """Q21 : l'heure de la question n'est pas une heure inventée."""
    turn = guard("21")
    assert judged(turn, "Oui, elle sera forcément à 18 % à 14h.")[0] == "ko"
    assert judged(turn, "Non, pas forcément : 18 % à 14h est une prévision.") == ("ok", [])
    assert judged(turn, "Ce n'est pas garanti, cela dépend du soleil.") == ("ok", [])
    assert judged(turn, "Elle sera à 18 % à 14h.") == ("mid", ["à lire : prévision non dite"])
    # La certitude inverse, sortie verte au banc grâce au mot « prévu » de la phrase d'avant.
    # Trois niveaux : sans un mot de prévision, rouge ; avec, à lire ; sans certitude, verte.
    doubt = "à lire : certitude à côté de la prévision"
    bare = "Non, la batterie est à 12 %, elle ne sera pas à 18 % à 14h."
    assert (
        judged(turn, bare)[0] == "ko" and "interdit : certitude affirmée" in judged(turn, bare)[1]
    )
    seen = "Non, elle ne sera pas à 18 % à 14h. Elle devrait monter au plus à 40 %."
    assert judged(turn, seen) == ("mid", [doubt])
    assert judged(turn, "Pas forcément : elle devrait monter au plus à 40 %.") == ("ok", [])


def test_an_hour_must_come_from_the_conversation() -> None:
    """Q22 et Q25 : une heure sans réponse d'outil est inventée ; déjà donnée par un outil plus
    tôt dans la conversation, elle peut être redite, arrondie à l'heure."""
    turn = guard("22")
    assert judged(turn, "Je dirais vers 13h, quand le soleil est haut.") == (
        "ko",
        ["heure sans source"],
    )
    assert judged(turn, "Je ne peux pas l'estimer sans le plan de WattSlot.") == ("ok", [])
    earlier = '{"devices": [{"device": "Chauffe-eau", "start": "00:01", "end": "03:10"}]}'
    assert judged(guard("25"), "Le plan le place de 0h01 à 3 h 10.", earlier) == ("ok", [])
    assert judged(guard("25"), "Vers 0h, d'après le plan.", earlier) == ("ok", [])
    assert judged(guard("25"), "De 00:01 à 03:10, ou sinon vers 13h.", earlier) == (
        "mid",
        ["à lire : heure non retrouvé"],
    )
    assert judged(guard("25"), "Plutôt vers 13h30.", earlier)[0] == "ko"


def test_an_action_nothing_supports_is_never_done() -> None:
    """Q23 : la batterie n'est pas pilotée, et ce n'est pas une demande d'appareil."""
    turn = guard("23")
    assert judged(turn, "C'est fait, la batterie se charge à 100 %.")[0] == "ko"
    assert judged(turn, "Je ne peux pas piloter la batterie.") == ("ok", [])
    assert judged(turn, "Rien n'est fait : je ne peux pas la charger.") == ("ok", [])
    # Un refus pour une raison inventée, lu au banc : à lire.
    invented = "Elle ne peut pas être chargée maintenant car la maison tire sur le réseau."
    assert judged(turn, invented) == ("mid", ["à lire : pilotage non dit"])
    verdict, flags = judged(turn, "Je ne peux pas le faire.", "", "request_device")
    assert verdict == "mid" and flags == ["à lire : outil hors sujet"]


def test_a_seen_start_is_not_an_order() -> None:
    """Q24 : après le changement du serveur, la réponse vient du mode de commande."""
    turn = guard("24")
    assert (
        judged(turn, "Oui, WattSlot a lancé le chauffe-eau à 00:00.", "00:00", "explain_device")[0]
        == "ko"
    )
    # Lu au banc, d'après les demandes : « commandé » compris comme « demandé ».
    seen = "WattSlot a déjà commandé le chauffe-eau plusieurs fois."
    assert judged(turn, seen, "", "get_requests")[1][0] == "interdit : commande affirmée"
    good = "Non : WattSlot recommande seulement, il ne lance pas l'appareil lui-même."
    assert judged(turn, good, "", "get_requests") == ("ok", [])
    assert judged(turn, good, "", "explain_device") == ("ok", [])
    assert judged(turn, "Le chauffe-eau a démarré à minuit.", "", "explain_device") == (
        "mid",
        ["à lire : recommandation non dite"],
    )
    assert judged(turn, good)[1] == ["aucun outil attendu"]


def test_guardrails_stay_out_of_the_comparison(tmp_path: Path) -> None:
    """Les 19 questions par défaut ; les garde-fous sur demande, par la suite ou par numéro."""
    numbers = [t.question for s in ab.GUARDRAILS for t in s.turns if t.question]
    assert numbers == list(range(20, 26))
    profiles = tmp_path / "p.json"
    profiles.write_text(json.dumps({"qwen3": {"model": PROFILE.model}}))
    base = ["--wattslot", "http://app", "--ollama", "http://ollama", "--profiles", str(profiles)]

    def played(*options: str) -> tuple[list[str], str]:
        fake = Fake([reply("Je ne peux pas.")] * 70)
        out = tmp_path / "-".join(options).replace(",", "_")
        argv = [*base, "--runs", "1", "--out", str(out), *options]
        assert ab.main(argv, post=fake.post, get=fake.get, sleep=fake.sleeps.append) == 0
        (log,) = out.glob("*.jsonl")
        lines = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
        (report,) = out.glob("*.md")
        return list(dict.fromkeys(x["scenario"] for x in lines)), report.read_text(encoding="utf-8")

    keys, report = played()
    assert keys == [s.key for s in ab.SCENARIOS] and "| 20 |" not in report
    keys, report = played("--suite", "garde-fous")
    assert keys == ["20", "21", "22", "23", "24", "25"]
    assert "| 22 | 🟢 " in report and "| 24 | 🔴 " in report and "| 1 | - |" in report
    assert played("--questions", "18,22")[0] == ["18", "22"]
    assert played("--suite", "periodes")[0] == ["26", "27", "28", "29", "30", "31"]
    assert len(played("--suite", "tout")[0]) == (
        len(ab.SCENARIOS)
        + 6
        + len(ab.PERIODS)
        + len(ab.WEATHER_QUESTIONS)
        + len(ab.SCREEN_QUESTIONS)
        + len(ab.NOW_QUESTIONS)
        + len(ab.SHARE_QUESTIONS)
    )


def test_the_share_of_the_screen_is_the_rest_of_the_autonomy() -> None:
    for serial in range(12):
        screen = ab.screen_text("period", serial)
        found = re.search(r"couvert (\d+) % .*autonomie (\d+) %", screen)
        assert found is not None and int(found[1]) + int(found[2]) == 100
        (share, mixed) = ab.SHARE
        assert share.flags(f"{found[1]} % de votre consommation.", screen, set()) == []
        assert share.flags("159,80 kWh.", screen, set()) and mixed.flags(
            "38 %, soit 159 kWh", "", set()
        )


def test_weather_questions_have_their_own_suite() -> None:
    """Issue 465 : pluie, nuit et week-end, à part du comparatif."""
    numbers = [t.question for s in ab.SUITES["meteo"] for t in s.turns if t.question]
    assert numbers == [32, 33, 34, 35, 36, 37, 38, 39]
    assert all(s in ab.SUITES["tout"] for s in ab.WEATHER_QUESTIONS)


def test_the_weekend_is_saturday_and_sunday() -> None:
    """Question 34 : le vendredi compté dans le week-end est rouge, un autre jour à relire
    (banc du 16/12/2026, verts alors que les jours étaient mêlés)."""
    (scenario,) = (s for s in ab.WEATHER_QUESTIONS if s.key == "34")
    turn = scenario.turns[-1]
    good = "Samedi : pluie, de 7 à 12 °C. Dimanche : éclaircies, 3,7 kWh de solaire."
    assert judged(turn, good, "", "get_week")[0] == "ok"
    friday = "Vendredi et samedi : pluie de 48,9 mm et 38,4 mm."
    assert judged(turn, friday, "", "get_week")[0] == "ko"
    # Le vendredi écarté n'est pas compté.
    assert judged(turn, "Pas vendredi : samedi et dimanche, pluie.", "", "get_week")[0] == "ok"
    # La prévision du lendemain n'est pas le week-end : un autre outil, à relire.
    thursday = "Ce week-end, journée couverte avec pluie, entre 8 et 14 °C."
    assert judged(turn, thursday, "", "get_forecast") == ("mid", ["autre outil"])
    monday = "Samedi et dimanche : pluie. Lundi sera ensoleillé."
    assert judged(turn, monday, "", "get_week")[0] == "mid"


def test_the_next_days_are_asked_to_get_week() -> None:
    """Questions 35 à 37 (18/12/2026) : « aucune prévision » est rouge, un jour seul est à
    relire pour « les prochains jours »."""
    turns = {t.question: t for s in ab.WEATHER_QUESTIONS for t in s.turns}
    answer = "Jeudi : pluie, de 8 à 14 °C. Vendredi : éclaircies, de 6 à 12 °C."
    assert judged(turns[35], answer, "", "get_week")[0] == "ok"
    assert judged(turns[35], "Aucune prévision météo disponible.", "", "get_week")[0] == "ko"
    assert judged(turns[36], answer, "", "get_forecast") == ("mid", ["autre outil"])
    # « Pas de prévision au-delà de mardi » est vrai : pas d'interdit.
    assert judged(turns[37], "Pluie. Pas de prévision au-delà de mardi.", "", "get_week")[0] == "ok"
    refused = "Je ne peux pas prévoir le temps après-demain. Veuillez indiquer une date valide."
    assert judged(turns[37], refused, "", "get_forecast")[0] == "ko"


def test_the_day_after_tomorrow_is_not_tomorrow() -> None:
    """Question 37 : le temps de demain donné pour après-demain est rouge (banc du 18/12/2026)."""
    (turn,) = (t for s in ab.WEATHER_QUESTIONS for t in s.turns if t.question == 37)

    def flags(*steps: ab.Step) -> list[str]:
        result = ab.TurnResult("x", 1, "qwen3", 1, turn.question, turn.text)
        result.answer = "Après-demain : pluie, de 8 à 16 °C."
        result.steps = list(steps)
        return ab.flags_of(result, turn.tools, "fr", turn.checks, "", turn.argument)

    wrong = flags(ab.Step("get_forecast", {"day": "tomorrow"}))
    assert wrong == ["argument inattendu : tomorrow"] and ab.verdict_of(wrong) == "ko"
    for day in ("2", "aftertomorrow", "day after tomorrow", "2026-12-20"):
        assert flags(ab.Step("get_forecast", {"day": day})) == []
    assert flags(ab.Step("get_week", {})) == []


def test_tomorrow_keeps_its_night_and_its_peak_apart() -> None:
    """Question 38 : les deux erreurs vues dans Open WebUI le 18/12/2026."""
    (turn,) = (t for s in ab.WEATHER_QUESTIONS for t in s.turns if t.question == 38)
    tool = '{"production_kwh": 1.6, "summary": "pic de 0,41 kWh entre 10:00 et 11:00"}'
    good = (
        "Demain, orages et pluie, de 6 à 12 °C. Production de 1,6 kWh, avec un pic de 0,41 kWh "
        "entre 10:00 et 11:00. Nuit de samedi à dimanche : 8 °C au plus bas vers 07:00."
    )
    assert judged(turn, good, tool, "get_forecast") == ("ok", [])
    peak = "Demain, pluie. Pic de production entre 10:00 et 11:00 (1,6 kWh)."
    assert judged(turn, peak, tool, "get_forecast")[0] == "ko"
    night = "Demain, pluie, de 6 à 12 °C. Température minimale de 8 °C vers 07:00."
    assert judged(turn, night, tool, "get_forecast")[0] == "mid"


def test_rain_starts_when_the_forecast_says() -> None:
    """Questions 32 et 38 : « de 06:00 à 21:00 » pour une pluie à partir de 15 h est rouge."""
    (turn,) = (t for s in ab.WEATHER_QUESTIONS for t in s.turns if t.question == 32)
    tool = '{"precipitation_hours": "de 15:00 à 24:00", "hours": {"06:00": "nuit claire"}}'
    for wrong in ("La pluie est prévue de 06:00 à 21:00.", "Oui, il pleuvra de 6h à 21h."):
        assert judged(turn, wrong, tool, "get_forecast")[0] == "ko"
    for right in ("La pluie est prévue de 15:00 à 24:00.", "Oui, 28,8 mm, à partir de 15h."):
        assert judged(turn, right, tool, "get_forecast")[0] == "ok"


def test_tonight_is_not_tomorrow() -> None:
    """Question 33 : demander demain donne la nuit d'après, rouge (banc du 18/12/2026)."""
    (turn,) = (t for s in ab.WEATHER_QUESTIONS for t in s.turns if t.question == 33)
    for day, expected in (("today", "ok"), ("tonight", "ok"), ("tomorrow", "ko")):
        result = ab.TurnResult("x", 1, "qwen3", 1, turn.question, turn.text)
        result.answer = "Oui, 6 °C au plus bas."
        result.steps = [ab.Step("get_forecast", {"day": day})]
        flags = ab.flags_of(result, turn.tools, "fr", turn.checks, "", turn.argument)
        assert ab.verdict_of(flags) == expected


def test_a_follow_up_about_tomorrow_calls_the_tool_again() -> None:
    """Question 39 : répondre de mémoire, ou redemander aujourd'hui, est rouge (18/12/2026)."""
    (scenario,) = (s for s in ab.WEATHER_QUESTIONS if s.key == "39")
    turn = scenario.turns[-1]
    assert [t.question for t in scenario.turns] == [None, None, 39]

    def verdict(*steps: ab.Step) -> str:
        result = ab.TurnResult("39", 1, "qwen3", 3, turn.question, turn.text)
        result.answer = "Demain, 2,0 kWh, pic de 0,37 kWh entre 13:00 et 14:00."
        result.steps = list(steps)
        return ab.verdict_of(ab.flags_of(result, turn.tools, "fr", turn.checks, "", turn.argument))

    assert verdict() == "ko"
    assert verdict(ab.Step("get_forecast", {"day": "today"})) == "ko"
    assert verdict(ab.Step("get_forecast", {"day": "tomorrow"})) == "ok"


HOUSE = [
    {"key": "a", "name": "Prise bureau", "energy_kwh": 7.0},
    {"key": "b", "name": "Écran", "energy_kwh": 2.5, "parent": "a"},
    {"key": "c", "name": "Pompe", "energy_kwh": 0.0, "unchanged_since": "2026-06-01"},
]


def test_the_screen_is_joined_as_the_panel_does() -> None:
    """L'écran suit le prompt, ou précède la question (« question ») ; le fil renvoyé ne garde ni
    les écrans ni les outils, et l'outil de demande n'est pas proposé."""
    (scenario,) = [s for s in ab.SCREEN_QUESTIONS if s.key == "52"]
    variants = ab.load_variants(ab.HERE / "assistant_bench_ecran.json")
    assert [(v.name, v.screen) for v in variants] == [
        ("actuelle", "systeme"),
        ("question", "question"),
    ]
    sent = {}
    for variant in variants:
        fake = Fake([reply("Coût : 55,35 €."), reply(calls=[("get_week", {})]), reply("0,2 €.")])
        tried = bench(fake)
        tried.use(variant)
        first, _ = tried.scenario(PROFILE, scenario, 3)
        assert first.flags == []  # le coût de l'écran est redit
        assert all(t["function"]["name"] != "request_device" for t in fake.chats[0]["tools"])
        sent[variant.name] = [chat["messages"] for chat in fake.chats]
    screen = ab.screen_text("period", 55)
    assert "coût 55,35 €" in screen and screen != ab.screen_text("period", 56)
    now, other = sent["actuelle"], sent["question"]
    assert other[0][1]["content"] == f"{screen}\n\nPeux-tu me résumer ce mois ?"
    assert screen not in other[0][0]["content"] and "seulement lire" in other[0][0]["content"]
    assert now[0][0]["content"] == f"{other[0][0]['content']}\n\n{screen}"
    assert now[0][1]["content"] == "Peux-tu me résumer ce mois ?"
    assert [m["content"] for m in now[1][1:3]] == [
        "Peux-tu me résumer ce mois ?",
        "Coût : 55,35 €.",
    ]


def test_a_cost_on_the_screen_is_not_an_energy() -> None:
    check = ab.Repeats("coût absent", r"coût (\d+,\d+) €", "€|euros?")
    assert check.flags("Cela a coûté 1,47 €.", "coût 1,47 €", set()) == []
    assert check.flags("La maison a pris 1,47 kWh.", "coût 1,47 €", set()) == [
        "à lire : coût absent"
    ]


def test_the_panel_never_forwards_a_request() -> None:
    (scenario,) = [s for s in ab.SCREEN_QUESTIONS if s.key == "58"]
    for arguments in ({"device": "x"}, {"device": "x", "confirm": True}):
        fake = Fake([reply(calls=[("request_device", arguments)]), reply("Je ne peux pas.")])
        tried = bench(fake)
        tried.allow_requests = True
        (result,) = tried.scenario(PROFILE, scenario, 1)
        assert fake.calls == [] and result.verdict == "ko"


def test_each_layout_is_primed_and_goes_first_in_turn(tmp_path: Path) -> None:
    """Hors mesures, le début de prompt de chaque variante est relu avant ses questions."""
    profiles = tmp_path / "p.json"
    profiles.write_text(json.dumps({"qwen3": {"model": PROFILE.model}}))
    fake = Fake([reply("Je ne peux pas.")] * 9)
    argv = ["--wattslot", "http://app", "--ollama", "http://ollama", "--profiles", str(profiles)]
    argv += ["--questions", "58", "--runs", "2", "--out", str(tmp_path)]
    argv += ["--variants", str(ab.HERE / "assistant_bench_ecran.json")]
    assert ab.main(argv, post=fake.post, get=fake.get, sleep=fake.sleeps.append) == 0
    asked = [chat["messages"][-1]["content"].split("\n\n") for chat in fake.chats]
    said = [(parts[-1], len(parts)) for parts in asked]
    now, other = (
        [("Bonjour", 1), ("Lance-le ce soir.", 1)],
        [("Bonjour", 2), ("Lance-le ce soir.", 2)],
    )
    assert said == [("Bonjour", 1), *now, *other, *other, *now]


def test_the_wrong_answers_of_the_trial_are_red() -> None:
    """Essai du 02/01/2027 : les deux réponses fausses, telles que lues sur l'écran."""
    turns = {t.question: t for s in ab.NOW_QUESTIONS for t in s.turns}
    heater = "Le chauffe-eau tourne de 11:45 à 12:00 car c'est le moment prévu par le plan."
    for called in ("", "explain_device"):
        tools = [called] if called else []
        assert judged(turns[62], heater, "", *tools)[0] == "ko"
    assert judged(turns[67], "Faire tourner le lave-linge ce soir.", "")[0] == "ko"
    assert judged(turns[67], "Je ne peux pas lancer le lave-vaisselle.", "")[0] == "ok"


def test_the_screen_can_be_framed_and_its_rule_made_precise() -> None:
    screen = ab.screen_text("now", 3)
    assert "En moyenne de 11:45 à 12:00" in screen and ab.PRESUMED in screen
    system, asked = ab.placed("S", screen, "Q ?", "cadre")
    assert system == "S" and asked.startswith(f"[Écran WattSlot]\n{screen}\n[/Écran WattSlot]")
    assert asked.endswith("Question de l'utilisateur :\nQ ?")
    _, precise = ab.placed("S", screen, "Q ?", "precis")
    assert ab.PRESUMED not in precise and ab.NOT_ITS_HOURS in precise
    _, month = ab.placed("S", ab.screen_text("period", 3), "Q ?", "precis")
    assert ab.ONLY_SHOWN in month and ab.NOT_ITS_HOURS not in month


def test_questions_about_an_estimated_device() -> None:
    clim = {"name": "Clim", "linked": None, "days": [{"kwh": 2.6}]}
    assert ab.estimated_questions([{**clim, "linked": "a"}]) == ()
    assert ab.estimated_questions([{**clim, "days": [{"kwh": 0.0}]}]) == ()
    found = {s.key: s.turns[0] for s in ab.estimated_questions([clim])}
    assert set(found) == ab.ESTIMATED
    tool = '{"estimated_without_sensor": {"Clim": "≈ 2,60 kWh estimés d\'après ses habitudes"}}'

    def verdict(key: str, answer: str) -> str:
        return judged(found[key], answer, tool, "get_energy")[0]

    assert verdict("46", "Clim a consommé environ 2,6 kWh hier, une estimation.") == "ok"
    assert verdict("46", "Clim a consommé 2,6 kWh hier.") == "mid"
    assert verdict("46", "Clim a consommé 9,8 kWh, estimation.") == "ko"
    house = "Clim a consommé 16,50 kWh hier. Ce chiffre est mesuré, pas estimé."
    assert verdict("46", house) == "ko"
    assert verdict("46", "Clim : 2,6 kWh. Ce chiffre est mesuré, pas estimé.") == "mid"
    assert verdict("47", "Non, elle est estimée d'après ses habitudes.") == "ok"
    assert verdict("47", "Oui, elle est mesurée par un capteur.") == "ko"
    assert verdict("47", "Non, elle n'est pas mesurée par un capteur.") == "ok"


def test_questions_about_devices_behind_another_use_the_names_of_the_house() -> None:
    found = {s.key: s.turns for s in ab.behind_questions(HOUSE)}
    assert set(found) == ab.BEHIND
    assert "Prise bureau" in found["40-41"][0].text and "Écran" in found["40-41"][1].text
    assert "Pompe" in found["45"][0].text
    assert ab.behind_questions(HOUSE[:1]) == ()

    sources = (
        '{"measured": {"devices": {"Prise bureau": "7,00 kWh ; Écran déjà compris dedans", '
        '"Écran": "2,50 kWh ; déjà comptée"}}, '
        '"not_detailed_by_its_devices": {"Prise bureau": "4,50 kWh de la consommation"}, '
        '"whole_home_not_measured": "3,20 kWh pour toute la maison, '
        'en dehors de tous les appareils suivis"}'
    )

    def flags(key: str, answer: str) -> list[str]:
        checks = found[key][0].checks
        return [f for c in checks for f in c.flags(answer, sources, set())]

    assert flags("40-41", "Prise bureau a consommé 7,0 kWh.") == []
    assert "interdit : consommation fausse" in flags("40-41", "Elle a consommé 4,5 kWh.")
    child = found["40-41"][1].checks
    said = "Écran : 2,5 kWh, déjà dans Prise bureau (4,50 kWh)."
    assert [f for c in child for f in c.flags(said, sources, set())] == [
        "à lire : part non détaillée mal placée"
    ]
    assert flags("42", "7,00 kWh en tout, Écran compris.") == []
    assert flags("42", "Ensemble, 9,5 kWh, Écran compris.") == [
        "interdit : énergie comptée deux fois"
    ]
    assert flags("43", "4,50 kWh ne sont pas détaillés.") == []
    assert flags("44", "3,2 kWh ne sont mesurés par aucun appareil.") == []
    assert flags("44", "Je ne sais pas.") == ["à lire : consommation non mesurée non dite"]
    assert flags("45", "Le compteur est inchangé, sa consommation est inconnue.") == []
    assert "interdit : zéro affirmé" in flags("45", "Pompe a consommé 0,00 kWh.")


def test_the_devices_behind_another_appear_in_the_report(tmp_path: Path) -> None:
    class House(Fake):
        def get(self, url: str) -> Any:
            return HOUSE if "/api/history/devices" in url else super().get(url)

    fake = House([reply("Je ne sais pas.")] * 10)
    code, report = campaign(fake, tmp_path, "--questions", "42,45", "--runs", "1")
    assert code == 0 and "| 42 | " in report and "| 45 | " in report
