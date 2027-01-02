// Volet Assistant : conversations gardées, réponse au fil de l'eau, contexte, moteur, mise en forme.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../../i18n/homeTime";
import { I18nProvider } from "../../i18n/I18nProvider";
import { translate } from "../../i18n/translate";
import { TODAY, WEEK } from "../../plan/testViews";
import { EMPTY_HOUSE, type House } from "../home";
import NextApp from "../NextApp";
import { ask, type About, type Event } from "./ask";
import type { Shown } from "./context";
import { completion, followUps, phrases } from "./suggest";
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

describe("questions proposées", () => {
  const t = (key: string, params?: Record<string, string | number>) => translate("fr", key, params);
  const device = (key: string, kind: string, name: string) => ({ key, kind, name, sensors: [] });
  const house = {
    ...EMPTY_HOUSE,
    devices: [device("heater", "WaterHeater", "Ballon cellier"), device("d1", "Dryer", "Sèche-linge haut"), device("d2", "Dryer", "Sèche-linge bas"), device("grid", "GridConnection", "Réseau")],
    configuration: { devices: ["heater", "d1", "d2"].map((key) => ({ key, behavior: "CycleBehavior" })) },
  } as unknown as House;
  const settings: Shown = { id: "s", context: { screen: "settings" }, label: "Réglages", questions: "settings" };
  const about: About = { devices: ["heater"], topics: ["cycles"], now: false, current: true, earlier: true, cycles: true, priced: true };
  const answered = (more: Partial<Line> = {}, question = "Combien de cycles du chauffe-eau ce mois-ci ?") => [line("me", question), line("assistant", "Seize.", more)];

  it("complète la saisie sans tenir compte des accents ni des majuscules", () => {
    const known = phrases(house, settings, null, t);
    expect(completion("Combien de cycles", known)).toBe(" du chauffe-eau ai-je effectués ce mois-ci ?");
    expect(completion("combien de cycles de seche-linge b", known)).toBe("as ai-je effectués ce mois-ci ?");
    expect(completion("Quelle est la duree moyenne d’un", known)).toMatch(/^ cycle du chauffe-eau/);
    expect(completion("Co", known)).toBe("");
    expect(completion("Combien de bananes", known)).toBe("");
    expect(completion("", known)).toBe("");
    // L'appareil dont on parle passe devant.
    expect(completion("Combien de cycles", phrases(house, settings, { ...about, devices: ["d2"] }, t))).toContain("de Sèche-linge bas");
  });

  it("propose au plus trois suites, seulement celles que WattSlot sait chiffrer", () => {
    expect(followUps(answered({ about }), settings, house, t)).toEqual(["Quelle est la durée moyenne d'un cycle ?", "Et le mois dernier ?", "Combien ces cycles m'ont-ils coûté ?"]);
    const poor = { ...about, earlier: false, priced: false };
    expect(followUps(answered({ about: poor }), settings, house, t)).toEqual(["Quelle est la durée moyenne d'un cycle ?", "Quelle est sa consommation ?"]);
    const past = followUps(answered({ about: { ...about, current: false } }, "Et le mois dernier ?"), settings, house, t);
    expect(past).toContain("Et ce mois-ci ?");
    expect(past).not.toContain("Et le mois dernier ?");
    // Une réponse des outils : les questions de l'écran, sauf celles déjà posées.
    expect(followUps(answered({}, "Que sait WattSlot de ma maison ?"), settings, house, t)).toEqual(["Quelque chose ne fonctionne-t-il pas ?", "Quels sont mes prix de l'électricité aujourd'hui ?"]);
    expect(followUps(answered({ error: true }), settings, house, t)).toEqual([]);
  });
});

describe("volet dans l'application", () => {
  let sent: { text: string; context: { screen: string } | null; context_known: boolean; history: { content: string }[]; subject?: unknown }[];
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
    // L'attente : trois points à l'écran, l'étape pour les lecteurs d'écran seulement.
    expect(await within(panel).findByText("L'assistant réfléchit…")).toHaveClass("nx-sr");
    expect(panel.querySelectorAll(".nx-ask-dots > i")).toHaveLength(3);
    flows[0].say({ type: "delta", text: "Je regarde." });
    expect(await within(panel).findByText("Réponse en cours…")).toHaveClass("nx-sr");
    expect(panel.querySelector(".nx-ask-dots")).toBeNull();
    flows[0].say({ type: "reading", tools: ["get_week"] });
    await within(panel).findByText("Lecture de WattSlot…");
    expect(panel.querySelector(".nx-ask-dots")).not.toBeNull();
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
    expect(await within(panel).findByText("Open WebUI · Modèle")).toBeInTheDocument();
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

  it("Entrée envoie une fois, Maj+Entrée passe à la ligne, et rien ne part vide", async () => {
    const panel = await start();
    const box = within(panel).getByRole("textbox");
    await within(panel).findByText("Open WebUI · Modèle");
    await userEvent.type(box, "   {Enter}");
    expect(sent).toHaveLength(0);
    await userEvent.clear(box);
    await userEvent.type(box, "Un{Shift>}{Enter}{/Shift}deux");
    expect(box).toHaveValue("Un\ndeux");
    // Pendant une composition (japonais, touche morte), Entrée la valide : elle n'envoie pas.
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(sent).toHaveLength(0);
    await userEvent.type(box, "{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].text).toBe("Un\ndeux");
    // Une réponse est en cours : le brouillon attend.
    await userEvent.type(box, "Et après ?{Enter}");
    expect(sent).toHaveLength(1);
    expect(box).toHaveValue("Et après ?");
  });

  it("Tab accepte la fin proposée sans envoyer, Échap la masque, Entrée envoie ce qui est écrit", async () => {
    const panel = await start();
    const box = within(panel).getByRole("textbox");
    await within(panel).findByText("Open WebUI · Modèle");
    await userEvent.type(box, "Quel temps");
    expect(within(panel).getByText(/^Suite proposée/)).toHaveTextContent("Suite proposée : Quel temps fera-t-il demain ?");
    await userEvent.keyboard("{Tab}");
    expect(box).toHaveValue("Quel temps fera-t-il demain ?");
    expect(box).toHaveFocus();
    expect(sent).toHaveLength(0);
    await userEvent.clear(box);
    await userEvent.type(box, "Quel temps{Escape}");
    expect(within(panel).queryByText(/^Suite proposée/)).toBeNull();
    expect(panel).toBeInTheDocument(); // Échap n'a pas fermé le volet
    await userEvent.tab(); // sans suggestion, Tab passe au bouton suivant
    expect(box).not.toHaveFocus();
    await userEvent.clear(box);
    await userEvent.type(box, "Quel temps{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].text).toBe("Quel temps");
  });

  /** Écran tactile de cette taille : chaque condition de la requête est évaluée. */
  function touchScreen(width: number, height: number) {
    const holds = (part: string) => {
      const [, name, value] = /\(([\w-]+): ([^)]+)\)/.exec(part) ?? [];
      if (name === "pointer") return value === "coarse";
      if (name === "max-width") return width <= parseInt(value);
      if (name === "max-height") return height <= parseInt(value);
      return false;
    };
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.split(",").some((one) => one.split(" and ").every(holds)),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  }

  it("sur un ordinateur à écran tactile, Entrée envoie et Maj+Entrée passe à la ligne", async () => {
    touchScreen(1590, 900);
    const panel = await start();
    await within(panel).findByText("Open WebUI · Modèle");
    const box = within(panel).getByRole("textbox");
    expect(box).toHaveAttribute("enterkeyhint", "send");
    await userEvent.type(box, "Quel temps{Tab}");
    expect(box).toHaveValue("Quel temps fera-t-il demain ?");
    await userEvent.type(box, "{Shift>}{Enter}{/Shift}Et après ?");
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(sent).toHaveLength(0);
    await userEvent.type(box, "{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].text).toBe("Quel temps fera-t-il demain ?\nEt après ?");
  });

  it("sur un téléphone couché, Entrée passe à la ligne", async () => {
    touchScreen(932, 430);
    const panel = await start();
    const box = within(panel).getByRole("textbox");
    await userEvent.type(box, "Bonjour{Enter}");
    expect(box).toHaveValue("Bonjour\n");
    expect(sent).toHaveLength(0);
  });

  it("sur un téléphone, un bouton complète et Entrée passe à la ligne", async () => {
    touchScreen(390, 844);
    const panel = await start();
    const box = within(panel).getByRole("textbox");
    await userEvent.type(box, "Quel temps");
    await userEvent.click(within(panel).getByRole("button", { name: /Compléter/ }));
    expect(box).toHaveValue("Quel temps fera-t-il demain ?");
    await userEvent.type(box, "{Enter}");
    expect(box).toHaveValue("Quel temps fera-t-il demain ?\n");
    expect(sent).toHaveLength(0);
  });

  it("une suite choisie remplit la saisie, et part quand on l'envoie, avec le fil", async () => {
    const panel = await start();
    await within(panel).findByText("Open WebUI · Modèle");
    const box = within(panel).getByRole("textbox");
    await userEvent.type(box, "Combien de cycles du chauffe-eau ce mois-ci ?{Enter}");
    await waitFor(() => expect(sent).toHaveLength(1));
    flows[0].say({ type: "about", devices: ["heater"], topics: ["cycles"], now: false, current: true, earlier: true, cycles: true, priced: true, first: "2026-12-01", last: "2026-12-28" });
    flows[0].say({ type: "delta", text: "Seize cycles." });
    flows[0].say({ type: "done", conversation_id: null, error: false, computed: true });
    flows[0].end();
    const next = await within(panel).findByRole("group", { name: "Questions suivantes" });
    expect(within(next).getAllByRole("button")).toHaveLength(3);
    await userEvent.click(within(next).getByRole("button", { name: "Et le mois dernier ?" }));
    expect(box).toHaveValue("Et le mois dernier ?");
    expect(box).toHaveFocus();
    expect(sent).toHaveLength(1);
    await userEvent.type(box, "{Enter}");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].history[0].content).toBe("Combien de cycles du chauffe-eau ce mois-ci ?");
    // Écrite par WattSlot, sans modèle : cela se lit sous elle, et son sujet part avec la suite.
    expect(within(panel).getByText("Chiffres de WattSlot")).toBeInTheDocument();
    expect(sent[0].subject).toBeNull();
    expect(sent[1].subject).toEqual({ devices: ["heater"], topics: ["cycles"], first: "2026-12-01", last: "2026-12-28" });
    expect(sent[1].context_known).toBe(false); // Open WebUI ne garde pas le fil
    expect(within(panel).queryByRole("group", { name: "Questions suivantes" })).toBeNull();
  });
});
