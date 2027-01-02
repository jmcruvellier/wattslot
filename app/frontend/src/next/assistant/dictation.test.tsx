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

function Page({ dictation, settings }: { dictation: Dictation; settings?: boolean }) {
  const [draft, setDraft] = useState("");
  const [chat, choose] = useState("c");
  const input = useRef<HTMLTextAreaElement>(null);
  const value = { draft, setDraft, chat: { id: chat, lines: [] }, dictation: { data: dictation, loading: false, reload }, writing: null, trouble: null, joined: false, shown: null, engines: [], engine: null, chosen: "", choose: vi.fn(), setOpen: vi.fn(), reload: vi.fn() } as unknown as Assistant;
  return (
    <I18nProvider>
      <AssistantProvider value={value}>{settings ? <EngineSettings /> : <Composer inputRef={input} onSend={(text) => sent.push(text)} />}</AssistantProvider>
      <button onClick={() => choose("autre")}>Autre conversation</button>
    </I18nProvider>
  );
}

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Votre message" });
const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));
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
    expect(screen.getByText(/transmis à Voix via Home Assistant/)).toBeInTheDocument();
    expect(record).not.toHaveBeenCalled();
    await press("Commencer");
    await press("Terminer");
    await waitFor(() => expect(box()).toHaveValue("Combien hier ?"));
    await press("Dicter");
    expect(screen.queryByText(/transmis à/)).toBeNull();
    expect(record).toHaveBeenCalledTimes(2);
    unmount();
    render(<Page dictation={{ ...READY, id: "stt.autre", engine: "Autre" }} />);
    await press("Dicter");
    expect(screen.getByText(/transmis à Autre/)).toBeInTheDocument();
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
    expect(fetch).toHaveBeenCalledWith("api/assistant/dictation?engine=stt.voix", expect.anything());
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
    expect(screen.getByText("Aucun moteur vocal")).toBeInTheDocument();
    rerender(<Page dictation={READY} settings />);
    expect(screen.getByText(/Voix\. Langue : français/)).toBeInTheDocument();
  });

  it("colle le texte à la suite, sans dépasser la saisie", () => {
    expect(added("", "a")).toBe("a");
    expect(added("a\n", "b")).toBe("a\nb");
    expect(added("x".repeat(3999), "bcd")).toBeNull();
  });
});
