// La dictée dans la saisie de l'assistant, avec un faux micro : ce qui part, et ce qui arrive.

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../i18n/I18nProvider";
import { Composer } from "./Composer";
import EngineSettings from "./EngineSettings";
import { record, RecorderError, unavailable } from "./recorder";
import { AssistantProvider, type Assistant, type Dictation } from "./useAssistant";
import { added } from "./useDictation";

vi.mock("./recorder", async (original) => ({ ...(await original<object>()), record: vi.fn(), unavailable: vi.fn() }));

const READY: Dictation = { state: "ready", id: "stt.voix", engine: "Voix", language: "fr-FR" };
const reload = vi.fn();
const recording = { rate: 48_000, finish: vi.fn(), cancel: vi.fn() };
let reply: () => Promise<Response>;
let sent: string[];
let later: number;

const WEB: Dictation = { state: "ready", id: "open_webui:1", engine: "Open WebUI", language: null };
const chooseVoice = vi.fn();

function Page({ dictation, settings, voice = "home_assistant", voices = false }: { dictation: Dictation; settings?: boolean; voice?: string; voices?: boolean }) {
  const [draft, setDraft] = useState("");
  const [chat, choose] = useState("c");
  const input = useRef<HTMLTextAreaElement>(null);
  const value = { draft, setDraft, chat: { id: chat, lines: [] }, dictation: { data: dictation, loading: false, reload }, voice, voices, chooseVoice, writing: null, trouble: null, joined: false, shown: null, engines: [], engine: null, chosen: "", choose: vi.fn(), setOpen: vi.fn(), reload: vi.fn() } as unknown as Assistant;
  return (
    <I18nProvider>
      <AssistantProvider value={value}>{settings ? (
          <EngineSettings />
        ) : (
          <form onSubmit={(event) => (event.preventDefault(), sent.push(draft))}>
            <Composer inputRef={input} onSend={(text) => sent.push(text)} />
          </form>
        )}</AssistantProvider>
      <button onClick={() => choose("autre")}>Autre conversation</button>
    </I18nProvider>
  );
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Votre message" });
/** Un clic posé, une seconde après le précédent : ce n'est pas un double clic. */
const click = (button: HTMLElement) => ((later += 1000), userEvent.click(button));
const press = (name: string) => click(screen.getByRole("button", { name }));
/** Première dictée, jusqu'à l'écoute. */
async function listen() {
  await press("Dicter");
  await press("Commencer");
  await screen.findByRole("button", { name: "Terminer" });
}

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  vi.mocked(unavailable).mockReturnValue(null);
  vi.mocked(record).mockReset().mockResolvedValue(recording);
  recording.finish.mockReset().mockResolvedValue(new Blob(["son"]));
  recording.cancel.mockReset();
  sent = [];
  later = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + later);
  reply = async () => Response.json({ text: "Combien hier ?" });
  vi.stubGlobal("fetch", vi.fn(() => reply()));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("dictée", () => {
  it("dit où part le son avant d'ouvrir le micro, une seule fois par moteur", async () => {
    const { unmount } = render(<Page dictation={READY} />);
    await press("Dicter");
    expect(screen.getByText(/Home Assistant transcrit votre voix avec Voix/)).toBeInTheDocument();
    expect(record).not.toHaveBeenCalled();
    await press("Commencer");
    await press("Terminer");
    await waitFor(() => expect(box()).toHaveValue("Combien hier ?"));
    await press("Dicter");
    expect(screen.queryByText(/transcrit votre voix/)).toBeNull();
    expect(record).toHaveBeenCalledTimes(2);
    unmount();
    render(<Page dictation={{ ...READY, id: "stt.autre", engine: "Autre" }} />);
    await press("Dicter");
    expect(screen.getByText(/votre voix avec Autre/)).toBeInTheDocument();
  });

  it("ajoute le texte au brouillon, à relire : rien ne part seul", async () => {
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Bonjour.");
    await listen();
    expect(screen.getByText("Bonjour.")).toBeInTheDocument();
    await press("Terminer");
    await waitFor(() => expect(box()).toHaveValue("Bonjour. Combien hier ?"));
    expect(box()).toHaveFocus();
    expect(sent).toEqual([]);
    expect(screen.getByRole("status")).toHaveTextContent("Relisez-le");
  });

  it("Annuler ou Échap ferme le micro et garde le brouillon", async () => {
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Déjà écrit");
    await listen();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(recording.cancel).toHaveBeenCalledTimes(1);
    expect(box()).toHaveValue("Déjà écrit");
    await press("Dicter");
    await press("Annuler");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("un double clic n'agit pas sur le bouton qui prend la place du premier", async () => {
    let answer!: (value: Response) => void;
    reply = () => new Promise((resolve) => (answer = resolve));
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Déjà écrit");
    await press("Dicter");
    await userEvent.click(screen.getByRole("button", { name: "Commencer" })); // trop tôt : l'avertissement reste
    expect(record).not.toHaveBeenCalled();
    await press("Commencer");
    await userEvent.click(await screen.findByRole("button", { name: "Terminer" }));
    expect(recording.finish).not.toHaveBeenCalled();
    // Ni texte surligné, ni clavier perdu.
    expect(fireEvent.mouseDown(screen.getByText(/0:30/), { detail: 2 })).toBe(false);
    expect(fireEvent.mouseDown(screen.getByText(/0:30/), { detail: 1 })).toBe(true);
    await press("Terminer");
    // Plus de bouton à cette place, et « Annuler » n'a pas le clavier : Entrée deux fois n'annule pas.
    expect(screen.queryByRole("button", { name: "Terminer" })).toBeNull();
    expect(screen.getByRole("button", { name: "Annuler" })).not.toHaveFocus();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => answer(Response.json({ text: "et demain ?" })));
    expect(box()).toHaveValue("Déjà écrit et demain ?");
    await press("Dicter");
    await press("Annuler");
    await userEvent.click(screen.getByRole("button", { name: "Envoyer" }));
    expect(sent).toEqual([]);
    await press("Envoyer");
    expect(sent).toEqual(["Déjà écrit et demain ?"]);
  });

  it("le micro déjà autorisé s'ouvre sans rien afficher ni rien accepter d'autre", async () => {
    window.localStorage.setItem("wattslot.assistant.dictation", "stt.voix");
    let allow!: (value: typeof recording) => void;
    vi.mocked(record).mockReturnValue(new Promise((resolve) => (allow = resolve)));
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Déjà écrit");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Dicter" }));
      expect(box()).toHaveAttribute("readonly");
      fireEvent.keyDown(box(), { key: "Enter" });
      fireEvent.click(screen.getByRole("button", { name: "Envoyer" }));
      expect(sent).toEqual([]);
      expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
      act(() => void vi.advanceTimersByTime(650));
      expect(screen.getAllByText("Autorisez le micro si nécessaire.")).toHaveLength(2);
      later += 1000;
      // « Annuler » est là depuis l'attente : il répond dès l'étape suivante.
      await act(async () => allow(recording));
      expect(screen.getByRole("button", { name: "Terminer" })).toHaveFocus();
      fireEvent.click(screen.getByRole("button", { name: "Terminer" }));
      expect(recording.finish).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
      expect(recording.cancel).toHaveBeenCalled();
      expect(box()).toHaveValue("Déjà écrit");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne reprend pas le clavier à qui est passé ailleurs pendant la transcription", async () => {
    let answer!: (value: Response) => void;
    reply = () => new Promise((resolve) => (answer = resolve));
    render(<Page dictation={READY} />);
    await listen();
    await press("Terminer");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const other = screen.getByRole("button", { name: "Autre conversation" });
    act(() => other.focus());
    await act(async () => answer(Response.json({ text: "et demain ?" })));
    expect(box()).toHaveValue("et demain ?");
    expect(other).toHaveFocus();
  });

  it("ne propose pas de fin de phrase pendant la dictée", async () => {
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Combien ");
    const ends = () => document.querySelector(".nx-ask-accept");
    expect(ends()).not.toBeNull();
    await listen();
    expect(ends()).toBeNull();
  });

  it("un micro autorisé après l'abandon est refermé aussitôt", async () => {
    let allow!: (value: typeof recording) => void;
    vi.mocked(record).mockReturnValue(new Promise((resolve) => (allow = resolve)));
    render(<Page dictation={READY} />);
    await press("Dicter");
    await press("Commencer");
    await press("Annuler");
    await act(async () => allow(recording));
    expect(recording.cancel).toHaveBeenCalled();
    expect(box()).toBeInTheDocument();
  });

  it("une transcription tardive n'arrive pas dans une autre conversation", async () => {
    let answer!: (value: Response) => void;
    reply = () => new Promise((resolve) => (answer = resolve));
    render(<Page dictation={READY} />);
    await listen();
    await press("Terminer");
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await press("Autre conversation");
    await act(async () => answer(Response.json({ text: "trop tard" })));
    expect(box()).toHaveValue("");
  });

  it("s'arrête quand la page passe en arrière-plan, sans perdre ce qui est dit", async () => {
    render(<Page dictation={READY} />);
    await listen();
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(box()).toHaveValue("Combien hier ?"));
  });

  it.each([
    ["silence", async () => Response.json({ text: "" }), /Aucune parole reconnue/],
    ["son vide", async () => Response.json({ detail: "empty" }, { status: 422 }), /Aucune parole reconnue/],
    ["son refusé", async () => Response.json({ detail: "format" }, { status: 422 }), /n'a pas fonctionné/],
    ["réponse illisible", async () => new Response("<html>"), /n'a pas pu transcrire/],
    ["moteur", async () => Response.json({ detail: "engine_failed" }, { status: 502 }), /n'a pas pu transcrire/],
    ["délai", async () => Response.json({ detail: "timeout" }, { status: 502 }), /à temps/],
    ["HA absent", async () => Response.json({ detail: "x" }, { status: 503 }), /Home Assistant ne répond pas/],
  ])("dit l'échec sous la saisie et garde le brouillon : %s", async (_, answer, message) => {
    reply = answer;
    render(<Page dictation={READY} />);
    await userEvent.type(box(), "Déjà écrit");
    await listen();
    await press("Terminer");
    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    expect(box()).toHaveValue("Déjà écrit");
    await userEvent.type(box(), " !"); // écrire efface le message
    expect(screen.queryByText(message)).toBeNull();
  });

  it("nomme le moteur annoncé, et redemande s'il a changé entre-temps", async () => {
    reply = async () => Response.json({ detail: "engine_changed" }, { status: 409 });
    render(<Page dictation={READY} />);
    await listen();
    await press("Terminer");
    expect((await screen.findAllByText(/Rien n'a été envoyé/)).length).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledWith("api/assistant/dictation?engine=stt.voix&language=fr", expect.anything());
    expect(reload).toHaveBeenCalled();
  });

  it("n'écoute pas si la page a été quittée pendant la demande", async () => {
    let allow!: (value: typeof recording) => void;
    vi.mocked(record).mockReturnValue(new Promise((resolve) => (allow = resolve)));
    render(<Page dictation={READY} />);
    await press("Dicter");
    await press("Commencer");
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => allow(recording));
    expect(recording.cancel).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Terminer" })).toBeNull();
  });

  it("dit que la saisie est pleine, sans couper ni annoncer un ajout", async () => {
    render(<Page dictation={READY} />);
    fireEvent.change(box(), { target: { value: "x".repeat(3995) } });
    await listen();
    await press("Terminer");
    expect((await screen.findAllByText(/La saisie est pleine/)).length).toBeGreaterThan(0);
    expect(box().value).toHaveLength(3995);
  });

  it("dit que le micro est refusé", async () => {
    vi.mocked(record).mockRejectedValue(new RecorderError("denied"));
    render(<Page dictation={READY} />);
    await press("Dicter");
    await press("Commencer");
    expect((await screen.findAllByText(/Accès au micro refusé/)).length).toBeGreaterThan(0);
  });

  it("n'offre pas de bouton inutilisable, et Réglages dit pourquoi", () => {
    vi.mocked(unavailable).mockReturnValue("insecure");
    const { rerender } = render(<Page dictation={READY} />);
    expect(screen.queryByRole("button", { name: "Dicter" })).toBeNull();
    rerender(<Page dictation={READY} settings />);
    expect(screen.getByText("Indisponible à cette adresse")).toBeInTheDocument();
    vi.mocked(unavailable).mockReturnValue(null);
    rerender(<Page dictation={{ state: "no_engine", id: null, engine: null, language: null }} settings />);
    expect(screen.getByText("Aucun moteur vocal dans Home Assistant")).toBeInTheDocument();
    rerender(<Page dictation={READY} settings />);
    expect(screen.getByText(/Voix\. Langue : français/)).toBeInTheDocument();
  });

  it("Open WebUI : dit ce qu'il garde, et nomme ses propres échecs", async () => {
    render(<Page dictation={WEB} voice="open_webui" voices />);
    await press("Dicter");
    expect(screen.getByText(/garde le son et le texte en cache/)).toBeInTheDocument();
    for (const [detail, message] of [
      ["token_refused", /refuse la clé/],
      ["forbidden", /n'autorise pas/],
      ["engine_failed", /Open WebUI n'a pas pu/],
      ["unreachable", /Open WebUI ne répond pas/],
    ] as const) {
      reply = async () => Response.json({ detail }, { status: 502 });
      const begin = screen.queryByRole("button", { name: "Commencer" });
      if (begin) await click(begin);
      else await press("Dicter");
      await click(await screen.findByRole("button", { name: "Terminer" }));
      expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    }
    reply = () => Promise.reject(new TypeError("coupé"));
    await press("Dicter");
    await click(await screen.findByRole("button", { name: "Terminer" }));
    expect((await screen.findAllByText(/WattSlot ne répond pas/)).length).toBeGreaterThan(0);
  });

  it("un avertissement ne vaut plus si le moteur change avant « Commencer »", async () => {
    const { rerender } = render(<Page dictation={READY} />);
    await press("Dicter");
    rerender(<Page dictation={WEB} voice="open_webui" voices />);
    expect(screen.queryByRole("button", { name: "Commencer" })).toBeNull();
    rerender(<Page dictation={READY} />);
    expect(screen.queryByRole("button", { name: "Commencer" })).toBeNull();
    rerender(<Page dictation={WEB} voice="open_webui" voices />);
    await press("Dicter");
    expect(screen.getByText(/Open WebUI transcrit/)).toBeInTheDocument();
    expect(record).not.toHaveBeenCalled();
  });

  it("dit qu'une transcription peut être longue, sans parler de la première", async () => {
    reply = () => new Promise(() => undefined);
    render(<Page dictation={READY} />);
    await listen();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    later += 1000;
    try {
      fireEvent.click(screen.getByRole("button", { name: "Terminer" }));
      expect(screen.getAllByText("Transcription…").length).toBeGreaterThan(0);
      act(() => void vi.advanceTimersByTime(6_500));
      expect(screen.getAllByText("La transcription peut prendre du temps.").length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Réglages : le choix n'apparaît que s'il y en a un, et Open WebUI n'est pas dit vérifié", async () => {
    const { rerender } = render(<Page dictation={READY} settings />);
    expect(screen.queryByLabelText("Transcrire avec")).toBeNull();
    rerender(<Page dictation={READY} settings voices />);
    await userEvent.selectOptions(screen.getByLabelText("Transcrire avec"), "Open WebUI");
    expect(chooseVoice).toHaveBeenCalledWith("open_webui");
    rerender(<Page dictation={WEB} settings voice="open_webui" voices />);
    expect(screen.getByText("Configuré, non vérifié")).toBeInTheDocument();
    rerender(<Page dictation={{ state: "not_set", id: null, engine: null, language: null }} settings voice="open_webui" />);
    expect(screen.getByLabelText("Transcrire avec")).toHaveValue("open_webui");
    expect(screen.getByText("Open WebUI n'est pas configuré")).toBeInTheDocument();
  });

  it("colle le texte à la suite, sans dépasser la saisie", () => {
    expect(added("", "a")).toBe("a");
    expect(added("a\n", "b")).toBe("a\nb");
    expect(added("x".repeat(3999), "bcd")).toBeNull();
  });
});
