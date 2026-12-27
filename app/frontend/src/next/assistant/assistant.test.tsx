// Volet Assistant : conversations gardées, réponse au fil de l'eau, contexte, moteur, mise en forme.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../../i18n/homeTime";
import { I18nProvider } from "../../i18n/I18nProvider";
import { TODAY, WEEK } from "../../plan/testViews";
import NextApp from "../NextApp";
import { ask, type Event } from "./ask";
import { append, EMPTY, forgotten, load, MOST_CHATS, MOST_LINES, remove, store, withoutLast, type Line } from "./chats";
import Markdown from "./Markdown";
import { engineOf, type Engine } from "./useAssistant";

const line = (from: Line["from"], text: string, more: Partial<Line> = {}): Line => ({ from, text, at: "2026-06-10T12:00:00.000Z", ...more });
const encoder = new TextEncoder();

/** Réponse écrite au fur et à mesure par le test. */
function flow(signal?: AbortSignal | null) {
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (it) => void (control = it) });
  signal?.addEventListener("abort", () => control.error(new DOMException("arrêt", "AbortError")));
  return {
    response: new Response(body),
    say: (event: object) => control.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)),
    end: () => control.close(),
  };
}

describe("conversations gardées dans le navigateur", () => {
  afterEach(() => window.localStorage.clear());

  it("remet en tête la conversation qui avance, et borne le nombre", () => {
    let saved = EMPTY;
    for (let i = 0; i < MOST_CHATS + 5; i++) saved = append(saved, `c${i}`, "a", [line("me", `question ${i}`)]);
    expect(saved.chats).toHaveLength(MOST_CHATS);
    saved = append(saved, "c20", "a", [line("assistant", "réponse")]);
    expect(saved.chats[0].id).toBe("c20");
    expect(saved.chats[0].lines).toHaveLength(2);
    saved = append(saved, "c20", "a", Array.from({ length: MOST_LINES + 3 }, () => line("me", "x")));
    expect(saved.chats[0].lines).toHaveLength(MOST_LINES);
  });

  it("relit ce qu'il a écrit, et ne laisse rien après la suppression", () => {
    const saved = { ...append(EMPTY, "c", "a", [line("me", "bonjour")]), current: "c" };
    store(saved);
    expect(load()).toEqual(saved);
    store(remove(saved, "c"));
    expect(window.localStorage.getItem("wattslot.assistant.chats")).toBeNull();
    window.localStorage.setItem("wattslot.assistant.chats", "{illisible");
    expect(load()).toEqual(EMPTY);
  });

  it("retire la dernière question et sa réponse pour la reposer", () => {
    const saved = append(EMPTY, "c", "a", [line("me", "un"), line("assistant", "1"), line("me", "deux"), line("assistant", "échec", { error: true })]);
    const { saved: kept, question } = withoutLast(saved, "c");
    expect(question?.text).toBe("deux");
    expect(kept.chats[0].lines.map((item) => item.text)).toEqual(["un", "1"]);
  });

  it("dit qu'un agent de Home Assistant a oublié le fil, pas un modèle d'Open WebUI", () => {
    const later = Date.parse("2026-06-10T12:06:00Z");
    expect(forgotten(append(EMPTY, "c", "conversation.x", [line("me", "a")]).chats[0], later)).toBe(true);
    expect(forgotten(append(EMPTY, "c", "open_webui:m", [line("me", "a")]).chats[0], later)).toBe(false);
  });
});

describe("réponse lue au fil de l'eau", () => {
  afterEach(() => vi.unstubAllGlobals());
  const question = { text: "?", agent_id: null, conversation_id: null, language: "fr", history: [], context: null };

  it("recolle une ligne et un caractère coupés entre deux paquets", async () => {
    const bytes = encoder.encode('{"type":"delta","text":"été"}\n{"type":"done","conversation_id":null,"error":false}\n');
    const body = new ReadableStream<Uint8Array>({
      start(it) {
        for (let i = 0; i < bytes.length; i += 3) it.enqueue(bytes.slice(i, i + 3));
        it.close();
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    const events: Event[] = [];
    await ask(question, (event) => events.push(event), new AbortController().signal);
    expect(events).toEqual([{ type: "delta", text: "été" }, { type: "done", conversation_id: null, error: false }]);
  });

  it("refuse une réponse coupée avant sa fin", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"type":"delta","text":"La moitié"}\n')));
    await expect(ask(question, () => undefined, new AbortController().signal)).rejects.toThrow();
  });
});

describe("moteur qui répond", () => {
  const ha: Engine = { id: "conversation.x", name: "Agent", from: "Home Assistant" };
  const webui: Engine = { id: "open_webui:m", name: "m", from: "Open WebUI" };
  const home = (more: object = {}) => ({ data: { connected: true, pipelines: [], preferred_pipeline: null, agents: [{ id: ha.id, name: ha.name }], ...more }, loading: false });
  const none = { data: [], loading: false };

  it("ne remplace jamais un moteur choisi par un autre", () => {
    expect(engineOf([ha], "open_webui:m", home(), none, false)).toEqual({ engine: null, trouble: "none" });
    expect(engineOf([ha, webui], "conversation.x", home({ connected: false }), none, false)).toEqual({ engine: ha, trouble: "disconnected" });
  });

  it("sans choix, prend l'assistant préféré, puis ce qui peut répondre", () => {
    const other = { ...ha, id: "conversation.y" };
    const preferred = home({ pipelines: [{ id: "p", name: "p", conversation_engine: "conversation.y" }], preferred_pipeline: "p" });
    expect(engineOf([ha, other, webui], "", preferred, none, false).engine).toBe(other);
    expect(engineOf([ha, webui], "", home(), none, true)).toEqual({ engine: webui, trouble: null });
  });

  it("dit pourquoi personne ne répond", () => {
    expect(engineOf([ha], "", home(), none, true).trouble).toBe("trial");
    expect(engineOf([], "", home({ chat: false }), none, false).trouble).toBe("disabled");
    expect(engineOf([], "", { loading: false }, none, false).trouble).toBe("unreachable");
    expect(engineOf([], "", { loading: true }, none, false).trouble).toBe("loading");
  });
});

describe("mise en forme", () => {
  it("rend titres, listes, tableaux et liens, sans HTML ni lien dangereux", async () => {
    const onLink = vi.fn();
    const text = "## Titre\n- **un**\n- deux\n  suite\n\n| Heure | Coût |\n|---|---:|\n| 13h | 0,04 € |\n\n[Semaine](#/week) [piège](javascript:alert(1)) <img src=x>\n\n```\ncode | brut\n```";
    const { container } = render(<Markdown text={text} onLink={onLink} />);
    expect(screen.getByRole("heading", { name: "Titre" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["un", "deux suite"]);
    expect(within(screen.getByRole("table")).getAllByRole("cell").map((item) => item.textContent)).toEqual(["13h", "0,04 €"]);
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("pre")?.textContent).toBe("code | brut");
    await userEvent.click(screen.getByRole("link", { name: "Semaine" }));
    expect(onLink).toHaveBeenCalledWith("#/week");
  });
});

describe("volet dans l'application", () => {
  let sent: { text: string; context: { screen: string } | null; history: { content: string }[] }[];
  let flows: ReturnType<typeof flow>[];

  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    setHomeTimeZone("Europe/Paris");
    sent = [];
    flows = [];
    const answers: Record<string, unknown> = {
      "api/home": { devices: [], types: [], supply: null },
      "api/configuration": { version: 1, devices: [], tariff: null, battery: null, objective: null },
      "api/health": { version: "1.0.4", mode: "standalone", read_only: true, connections: { home_assistant: { state: "connected" } } },
      "api/setup": { ready: true, steps: [] },
      "api/views/today": TODAY,
      "api/views/week": WEEK,
      "api/history/devices": [],
      "api/assistant/home": { connected: false, mcp: [], pipelines: [], preferred_pipeline: null, agents: [], chat: true },
      "api/assistant/open-webui/models": [{ id: "m", name: "Modèle" }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "api/assistant/chat/stream") {
          sent.push(JSON.parse(String(init?.body)));
          flows.push(flow(init?.signal));
          return flows[flows.length - 1].response;
        }
        const key = Object.keys(answers)
          .filter((item) => url.startsWith(item))
          .sort((a, b) => b.length - a.length)[0];
        return key ? Response.json(answers[key]) : new Response("{}", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    setHomeTimeZone(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.location.hash = "";
  });

  async function start() {
    window.location.hash = "#/today";
    render(
      <I18nProvider>
        <NextApp />
      </I18nProvider>,
    );
    await screen.findByRole("link", { name: /Planning/ });
    await userEvent.click(screen.getAllByRole("button", { name: "Assistant" })[0]);
    return screen.findByRole("complementary", { name: "Assistant WattSlot" });
  }

  it("garde la conversation et la réponse en cours en changeant d'écran et en fermant", async () => {
    let panel = await start();
    await userEvent.click(await within(panel).findByRole("button", { name: /Combien va coûter la journée/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].context).toEqual({ screen: "now" });
    flows[0].say({ type: "delta", text: "Je regarde." });
    flows[0].say({ type: "reading", tools: ["get_week"] });
    await within(panel).findByText("Lecture de WattSlot…");
    await userEvent.click(within(panel).getByRole("button", { name: "Fermer" }));
    await userEvent.click(screen.getByRole("tab", { name: "Semaine" }));
    flows[0].say({ type: "delta", text: "Environ **0,97 €**." });
    flows[0].say({ type: "done", conversation_id: null, error: false });
    flows[0].end();
    await userEvent.click(screen.getAllByRole("button", { name: "Assistant" })[0]);
    panel = await screen.findByRole("complementary", { name: "Assistant WattSlot" });
    expect(await within(panel).findByText("0,97 €")).toBeInTheDocument();
    expect(within(panel).queryByText(/Je regarde/)).toBeNull(); // dit avant de lire : pas la réponse
    expect(within(panel).getByRole("link", { name: "Semaine" })).toHaveAttribute("href", "#/week");
    expect(within(panel).getByText("Contexte : Jours à venir")).toBeInTheDocument();

    // La question suivante emporte le fil, et plus l'écran une fois le contexte retiré.
    await userEvent.click(within(panel).getByRole("button", { name: "Retirer le contexte" }));
    await userEvent.type(within(panel).getByRole("textbox"), "Et demain ?{Enter}");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].context).toBeNull();
    expect(sent[1].history.map((item) => item.content)).toEqual(["Combien va coûter la journée ?", "Environ **0,97 €**."]);

    // Arrêtée : ce qui est écrit reste, et c'est dit.
    flows[1].say({ type: "delta", text: "Demain sera" });
    await within(panel).findByText("Demain sera");
    await userEvent.click(within(panel).getByRole("button", { name: "Arrêter la réponse" }));
    expect(await within(panel).findByText("Réponse arrêtée.")).toBeInTheDocument();
    expect(within(panel).getByText("Demain sera")).toBeInTheDocument();
  });

  it("en plein écran, changer d'écran ramène au volet sans perdre la conversation, qui dit son moteur", async () => {
    const panel = await start();
    expect(await within(panel).findByText("Réponses de Open WebUI · Modèle")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Plein écran" }));
    expect(panel).toHaveAttribute("data-empty");
    await userEvent.click(await within(panel).findByRole("button", { name: /Combien va coûter la journée/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    flows[0].say({ type: "delta", text: "Environ 1 €." });
    flows[0].say({ type: "done", conversation_id: null, error: false });
    flows[0].end();
    expect(await within(panel).findByText("Open WebUI · Modèle")).toBeInTheDocument(); // sous la réponse
    expect(panel).not.toHaveAttribute("data-empty");
    await userEvent.click(screen.getByRole("link", { name: /Bilan/ }));
    await waitFor(() => expect(panel).not.toHaveAttribute("data-large"));
    expect(within(panel).getByText("Environ 1 €.")).toBeInTheDocument();
  });

  it("reprend une conversation gardée, et ne la supprime qu'après confirmation", async () => {
    store(append(EMPTY, "c", "open_webui:m", [line("me", "Ancienne question"), line("assistant", "Ancienne réponse")]));
    const panel = await start();
    await userEvent.click(within(panel).getByRole("button", { name: "Conversations" }));
    await userEvent.click(within(panel).getByRole("button", { name: /^Ancienne question/ }));
    expect(within(panel).getByText("Ancienne réponse")).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Conversations" }));
    await userEvent.click(within(panel).getByRole("button", { name: /^Supprimer « Ancienne/ }));
    expect(load().chats).toHaveLength(1);
    await userEvent.click(within(panel).getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(load().chats).toHaveLength(0));
  });

  it("dit une erreur sans la faire passer pour une réponse", async () => {
    const panel = await start();
    await userEvent.type(within(panel).getByRole("textbox"), "Bonjour");
    await waitFor(() => expect(within(panel).getByRole("button", { name: "Envoyer" })).toBeEnabled());
    await userEvent.click(within(panel).getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    flows[0].say({ type: "error", detail: "HTTP 500" });
    flows[0].end();
    expect(await within(panel).findByText(/n'a pas répondu, réessayez\. \(HTTP 500\)/)).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole("button", { name: "Reposer la question" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].text).toBe("Bonjour");
    expect(sent[1].history).toEqual([]);
  });
});
