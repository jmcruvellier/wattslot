// La dictée, de l'appui sur le micro au texte ajouté au brouillon. Le texte ne part jamais seul :
// « demain » ou un nom d'appareil mal compris changerait la question, l'utilisateur le relit.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";

import { ApiError } from "../../api";
import { useI18n } from "../../i18n/I18nProvider";
import { OPEN_WEBUI } from "./chats";
import { LONGEST_S, record, RecorderError, unavailable, type Recording } from "./recorder";
import { useAssistant } from "./useAssistant";

/** ``first`` : dire où part le son, avant d'ouvrir le micro. ``asking`` : autorisation attendue. */
export type Phase = "off" | "first" | "asking" | "listening" | "transcribing";
export type Trouble = "denied" | "no_microphone" | "busy" | "failed" | "silence" | "engine" | "timeout" | "home" | "changed" | "full" | "cut" | "web_refused" | "web_forbidden" | "web_engine" | "web_home";

const BARS = 12;
const EVERY_MS = 100;
const SLOW_MS = 6_000; // au-delà, dire que l'attente est normale : selon le moteur, elle peut durer
const TOO_SOON_MS = 700; // un bouton qui vient d'apparaître n'a pas pu être visé
const OPENING_MS = 600; // le micro déjà autorisé s'ouvre en moins : rien ne change à l'écran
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

function why(error: unknown, webUi: boolean): Trouble {
  if (error instanceof RecorderError) {
    const { reason } = error;
    return reason === "denied" || reason === "no_microphone" || reason === "busy" ? reason : "failed";
  }
  if (!(error instanceof ApiError)) return "cut";
  if (error.status === 409) return "changed";
  if (error.status === 422) return error.detail === "empty" ? "silence" : "failed";
  if (error.detail === "timeout") return "timeout";
  if (error.status !== 502) return webUi ? "cut" : "home";
  if (webUi) return error.detail === "token_refused" ? "web_refused" : error.detail === "forbidden" ? "web_forbidden" : error.detail === "unreachable" ? "web_home" : "web_engine";
  return error.detail !== "unreachable" && error.detail !== "token_refused" ? "engine" : "home";
}

async function transcribe(sound: Blob, engine: string, language: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(`api/assistant/dictation?engine=${encodeURIComponent(engine)}&language=${language}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: sound, signal });
  const body = (await response.json().catch(() => null)) as { text?: string; detail?: unknown } | null;
  if (!response.ok) throw new ApiError(response.status, body?.detail ?? null);
  if (typeof body?.text !== "string") throw new ApiError(502, "unreadable");
  return body.text;
}

/** Un bouton qui vient de prendre la place d'un autre ignore les clics : ils visaient l'ancien, et
 * un double clic lent sur le micro annulerait la dictée. ``target`` nomme ce que le bouton est : le
 * même bouton gardé à l'étape suivante répond tout de suite. ``atOnce`` : vaut aussi à l'arrivée du
 * composant. */
export function useFresh(target: string, atOnce = false) {
  const shown = useRef<{ target: string | null; at: number }>({ target: atOnce ? null : target, at: -Infinity });
  useLayoutEffect(() => {
    if (shown.current.target !== target) shown.current = { target, at: performance.now() };
  }, [target]);
  return (event: MouseEvent, act?: () => void) => {
    if (performance.now() - shown.current.at >= TOO_SOON_MS) return act?.();
    event.preventDefault(); // un envoi de formulaire, aussi
  };
}

interface Running {
  control: AbortController;
  recording: Recording | null;
  engine: string; // annoncé à l'utilisateur : le son ne va à aucun autre
}

export function useDictation() {
  const { dictation, chat, draft, setDraft, writing } = useAssistant();
  const { language } = useI18n();
  const { reload } = dictation;
  const [phase, setPhase] = useState<Phase>("off");
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [done, setDone] = useState(false); // du texte vient d'être ajouté : à relire
  const [levels, setLevels] = useState(QUIET);
  const [seconds, setSeconds] = useState(0);
  const [slow, setSlow] = useState(false);
  const [late, setLate] = useState(false); // l'ouverture du micro dure : une autorisation est sans doute demandée
  const [warned, setWarned] = useState(false); // dictée lancée depuis l'avertissement
  const [announced, setAnnounced] = useState<string | null>(null); // moteur nommé par l'avertissement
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

  const failed = useCallback(({ control, engine }: Running, error: unknown) => {
    if (control.signal.aborted) return;
    running.current = null;
    const reason = why(error, engine.startsWith(OPEN_WEBUI));
    if (reason === "changed") reload(); // le prochain appui annonce le nouveau moteur
    setTrouble(reason);
    setPhase("off");
  }, [reload]);

  const finish = useCallback(() => {
    const current = running.current;
    if (!current?.recording) return;
    const { control, recording } = current;
    current.recording = null;
    setSlow(false);
    setPhase("transcribing");
    recording
      .finish()
      .catch((error: unknown) => {
        throw new RecorderError("failed", error);
      })
      .then((sound) => transcribe(sound, current.engine, language, control.signal))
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
        (error: unknown) => failed(current, error),
      );
  }, [failed, setDraft, language]);

  const begin = () => {
    if (running.current || engine === null) return;
    tell(engine);
    setTrouble(null);
    setDone(false);
    setLevels(QUIET);
    setSeconds(0);
    setLate(false);
    setWarned(phase === "first");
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
      (error: unknown) => failed(current, error),
    );
  };

  useEffect(() => {
    if (phase !== "asking") return;
    const timer = window.setTimeout(() => setLate(true), OPENING_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "transcribing") return;
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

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

  // Le moteur a changé pendant l'avertissement : il ne revient pas de lui-même avec l'ancien.
  const outdated = phase === "first" && announced !== engine;
  if (outdated) setPhase("off");

  // Une autre conversation, une réponse qui commence, l'historique ou le volet fermé : le texte
  // n'arrivera pas ailleurs.
  const id = chat?.id ?? null;
  useEffect(() => cancel, [id, busy, cancel]);

  return {
    ready,
    engine: dictation.data?.engine ?? "",
    webUi: engine?.startsWith(OPEN_WEBUI) ?? false,
    phase: outdated ? ("off" as const) : phase,
    slow,
    /** Le micro s'ouvre : l'écran d'avant reste, saisie ou avertissement, sans rien accepter. */
    opening: phase === "asking" && !late && warned,
    pressed: phase === "asking" && !late && !warned,
    trouble,
    done,
    levels,
    seconds,
    press: () => (told() === engine ? begin() : (setTrouble(null), setDone(false), setAnnounced(engine), setPhase("first"))),
    begin,
    finish,
    cancel,
    quiet: () => {
      setTrouble(null);
      setDone(false);
    },
  };
}
