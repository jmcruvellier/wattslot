// La dictée, de l'appui sur le micro au texte ajouté au brouillon. Le texte ne part jamais seul :
// « demain » ou un nom d'appareil mal compris changerait la question, l'utilisateur le relit.

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../../api";
import { LONGEST_S, record, RecorderError, unavailable, type Recording } from "./recorder";
import { useAssistant } from "./useAssistant";

/** ``first`` : dire où part le son, avant d'ouvrir le micro. ``asking`` : autorisation attendue. */
export type Phase = "off" | "first" | "asking" | "listening" | "transcribing";
export type Trouble = "denied" | "no_microphone" | "busy" | "failed" | "silence" | "engine" | "timeout" | "home" | "changed" | "full";

const BARS = 12;
const EVERY_MS = 100;
const LONGEST_TEXT = 4000; // comme la saisie et le serveur
const TOLD = "wattslot.assistant.dictation"; // moteur vocal déjà annoncé sur cet appareil
const QUIET = Array.from({ length: BARS }, () => 0);

function told(): string | null {
  try {
    return window.localStorage.getItem(TOLD);
  } catch {
    return null;
  }
}

function tell(engine: string) {
  try {
    window.localStorage.setItem(TOLD, engine);
  } catch {
    // Stockage indisponible : redit à la prochaine dictée.
  }
}

/** Le texte dicté à la suite de ce qui est déjà écrit, gardé tel quel ; ``null`` s'il ne tient pas
 * dans la saisie : le couper changerait la question sans le dire. */
export function added(draft: string, text: string): string | null {
  const whole = `${draft}${draft && !/\s$/.test(draft) ? " " : ""}${text}`;
  return whole.length > LONGEST_TEXT ? null : whole;
}

function why(error: unknown): Trouble {
  if (error instanceof RecorderError) {
    const { reason } = error;
    return reason === "denied" || reason === "no_microphone" || reason === "busy" ? reason : "failed";
  }
  if (!(error instanceof ApiError)) return "home";
  if (error.status === 409) return "changed";
  if (error.status === 422) return error.detail === "empty" ? "silence" : "failed";
  if (error.detail === "timeout") return "timeout";
  return error.status === 502 && error.detail !== "unreachable" && error.detail !== "token_refused" ? "engine" : "home";
}

async function transcribe(sound: Blob, engine: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(`api/assistant/dictation?engine=${encodeURIComponent(engine)}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: sound, signal });
  const body = (await response.json().catch(() => null)) as { text?: string; detail?: unknown } | null;
  if (!response.ok) throw new ApiError(response.status, body?.detail ?? null);
  if (typeof body?.text !== "string") throw new ApiError(502, "unreadable");
  return body.text;
}

interface Running {
  control: AbortController;
  recording: Recording | null;
  engine: string; // annoncé à l'utilisateur : le son ne va à aucun autre
}

export function useDictation() {
  const { dictation, chat, draft, setDraft, writing } = useAssistant();
  const { reload } = dictation;
  const [phase, setPhase] = useState<Phase>("off");
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [done, setDone] = useState(false); // du texte vient d'être ajouté : à relire
  const [levels, setLevels] = useState(QUIET);
  const [seconds, setSeconds] = useState(0);
  const running = useRef<Running | null>(null);
  const loudest = useRef(0); // voix la plus forte depuis le dernier dessin des barres
  const written = useRef(draft);
  useEffect(() => {
    written.current = draft;
  }, [draft]);

  const engine = dictation.data?.state === "ready" ? dictation.data.id : null;
  const busy = writing !== null; // une réponse s'écrit : sa commande d'arrêt garde la place
  const ready = engine !== null && !busy && unavailable() === null;

  const cancel = useCallback(() => {
    running.current?.control.abort();
    running.current?.recording?.cancel();
    running.current = null;
    setPhase("off");
  }, []);

  const failed = useCallback((control: AbortController, error: unknown) => {
    if (control.signal.aborted) return;
    running.current = null;
    const reason = why(error);
    if (reason === "changed") reload(); // le prochain appui annonce le nouveau moteur
    setTrouble(reason);
    setPhase("off");
  }, [reload]);

  const finish = useCallback(() => {
    const current = running.current;
    if (!current?.recording) return;
    const { control, recording } = current;
    current.recording = null;
    setPhase("transcribing");
    recording
      .finish()
      .catch((error: unknown) => {
        throw new RecorderError("failed", error);
      })
      .then((sound) => transcribe(sound, current.engine, control.signal))
      .then(
        (text) => {
          if (control.signal.aborted) return;
          running.current = null;
          const whole = added(written.current, text);
          if (text && whole !== null) setDraft(whole);
          setTrouble(!text ? "silence" : whole === null ? "full" : null);
          setDone(text !== "" && whole !== null);
          setPhase("off");
        },
        (error: unknown) => failed(control, error),
      );
  }, [failed, setDraft]);

  const begin = () => {
    if (running.current || engine === null) return;
    tell(engine);
    setTrouble(null);
    setDone(false);
    setLevels(QUIET);
    setSeconds(0);
    setPhase("asking");
    const control = new AbortController();
    const current: Running = { control, recording: null, engine };
    running.current = current;
    record((level) => void (loudest.current = Math.max(loudest.current, level)), finish, control.signal).then(
      (recording) => {
        if (control.signal.aborted) return recording.cancel();
        // Page quittée pendant la demande : personne ne parle, rien ne s'écoute.
        if (document.hidden) {
          recording.cancel();
          return cancel();
        }
        current.recording = recording;
        loudest.current = 0;
        setPhase("listening");
      },
      (error: unknown) => failed(control, error),
    );
  };

  useEffect(() => {
    if (phase !== "listening") return;
    const start = performance.now();
    const timer = window.setInterval(() => {
      const spoken = (performance.now() - start) / 1000;
      const level = loudest.current;
      loudest.current = 0;
      setLevels((before) => [...before.slice(1), level]);
      setSeconds(Math.min(LONGEST_S, Math.floor(spoken)));
      if (spoken >= LONGEST_S) finish();
    }, EVERY_MS);
    // Écran éteint ou autre onglet : le micro ne reste pas ouvert, et ce qui est dit n'est pas perdu.
    const hidden = () => document.hidden && finish();
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [phase, finish]);

  // Échap annule la dictée où que soit le curseur dans la page, avant de fermer le volet.
  useEffect(() => {
    if (phase === "off") return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [phase, cancel]);

  // Une autre conversation, une réponse qui commence, l'historique ou le volet fermé : le texte
  // n'arrivera pas ailleurs.
  const id = chat?.id ?? null;
  useEffect(() => cancel, [id, busy, cancel]);

  return {
    ready,
    engine: dictation.data?.engine ?? "",
    phase,
    trouble,
    done,
    levels,
    seconds,
    press: () => (told() === engine ? begin() : (setTrouble(null), setDone(false), setPhase("first"))),
    begin,
    finish,
    cancel,
    quiet: () => {
      setTrouble(null);
      setDone(false);
    },
  };
}
