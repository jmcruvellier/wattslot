// L'état de l'Assistant, au-dessus des écrans : changer de page, fermer le volet ou l'agrandir ne
// perd ni la conversation, ni le brouillon, ni une réponse en train de s'écrire.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "../../api";
import { useI18n } from "../../i18n/I18nProvider";
import { useApi } from "../data";
import { ask, type About, type Question } from "./ask";
import { append, EMPTY, load, newId, OPEN_WEBUI, remove, savedAgent, savedVoice, store, storeAgent, storeVoice, withoutLast, type Chat, type Line, type Saved, type Voice } from "./chats";
import type { Shown } from "./context";

interface Named {
  id: string;
  name: string;
}

interface AssistantHome {
  connected: boolean;
  pipelines: (Named & { conversation_engine: string | null })[];
  preferred_pipeline: string | null;
  agents: Named[];
  chat?: boolean; // discussion avec les agents de Home Assistant permise
}

/** Le moteur vocal de l'assistant préféré de Home Assistant, ou Open WebUI ; ou ce qui manque. */
export interface Dictation {
  state: "ready" | "disconnected" | "no_engine" | "unavailable" | "not_set";
  id: string | null;
  engine: string | null;
  language: string | null;
}

export interface Engine {
  id: string;
  name: string;
  from: "Home Assistant" | "Open WebUI";
}

/** Nom du service qui répond, tel que son éditeur l'écrit. */
export const FROM = { "Home Assistant": "Home Assistant Assist", "Open WebUI": "Open WebUI" } as const;

/** Pourquoi l'Assistant ne peut pas répondre ; ``null`` : il le peut. */
export type Trouble = "loading" | "unreachable" | "trial" | "disabled" | "disconnected" | "none";

export interface Writing {
  chat: string;
  text: string;
  reading: boolean;
}

export interface Assistant {
  open: boolean;
  setOpen: (open: boolean) => void;
  large: boolean;
  setLarge: (large: boolean) => void;
  draft: string;
  setDraft: (text: string) => void;
  chats: Chat[];
  chat: Chat | null;
  writing: Writing | null;
  send: (text: string) => void;
  stop: () => void;
  retry: () => void;
  fresh: () => void;
  select: (id: string) => void;
  forget: (id: string | null) => void; // une conversation, ou toutes
  engines: Engine[];
  engine: Engine | null;
  chosen: string; // choix de Réglages, vide pour l'automatique
  choose: (id: string) => void;
  trouble: Trouble | null;
  reload: () => void;
  dictation: Reading<Dictation> & { reload: () => void };
  voice: Voice; // qui transcrit, choisi dans Réglages
  chooseVoice: (voice: Voice) => void;
  voices: boolean; // Open WebUI est réglé : il y a un choix
  shown: Shown;
  joined: boolean; // l'écran regardé part avec la question
  join: (joined: boolean) => void;
}

const HISTORY = 60; // comme le serveur

const Context = createContext<Assistant | null>(null);
export const AssistantProvider = Context.Provider;

export function useAssistant(): Assistant {
  const found = useContext(Context);
  if (found === null) throw new Error("AssistantProvider absent");
  return found;
}

/** Absent des tests d'un écran seul : le bouton qui y mène ne se montre pas. */
export const useAssistantMaybe = (): Assistant | null => useContext(Context);

type Reading<T> = { data?: T; loading: boolean };

/** Moteur qui répondra, et ce qui l'en empêche. Un moteur choisi n'est jamais remplacé par un
 * autre : la question partirait chez un fournisseur que l'utilisateur n'a pas voulu. Sans choix,
 * l'assistant préféré de Home Assistant, puis le premier modèle d'Open WebUI. */
export function engineOf(engines: Engine[], chosen: string, home: Reading<AssistantHome>, models: Reading<Named[]>, readOnly: boolean): { engine: Engine | null; trouble: Trouble | null } {
  const ready = (item: Engine) => item.from === "Open WebUI" || (home.data?.connected === true && !readOnly);
  const preferred = home.data?.pipelines.find((item) => item.id === home.data?.preferred_pipeline)?.conversation_engine;
  const usable = engines.filter(ready);
  const engine = chosen ? (engines.find((item) => item.id === chosen) ?? null) : (usable.find((item) => item.id === preferred) ?? usable[0] ?? null);
  if (engine && ready(engine)) return { engine, trouble: null };
  if (home.loading || models.loading) return { engine, trouble: "loading" };
  if (chosen.startsWith(OPEN_WEBUI)) return { engine, trouble: "none" };
  if (!home.data) return { engine, trouble: "unreachable" };
  if (home.data.chat === false) return { engine, trouble: "disabled" };
  if (!home.data.connected) return { engine, trouble: "disconnected" };
  return { engine, trouble: readOnly && home.data.agents.length > 0 ? "trial" : "none" };
}

/** Sujet de la dernière réponse, si elle portait sur des chiffres datés : un échange sur autre chose
 * entre-temps, et le serveur relit les questions. */
function subjectOf(chat: Chat | null): Question["subject"] {
  const about = chat?.lines.filter((line) => line.from === "assistant" && !line.error).at(-1)?.about;
  return about?.first && about.last ? { devices: about.devices, topics: about.topics, first: about.first, last: about.last } : null;
}

export function useAssistantState(shown: Shown, readOnly: boolean): Assistant {
  const { language, t } = useI18n();
  const [saved, setSaved] = useState<Saved>(load);
  const [open, setOpenState] = useState(false);
  const [wanted, setWanted] = useState(false); // ouvert une première fois : les moteurs sont lus
  const [large, setLarge] = useState(false);
  const [draft, setDraft] = useState("");
  const [writing, setWriting] = useState<Writing | null>(null);
  const [chosen, setChosen] = useState(savedAgent);
  const [voice, setVoice] = useState(savedVoice);
  const [left, setLeft] = useState<string | null>(null); // écran que l'utilisateur a retiré
  const running = useRef<AbortController | null>(null);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (next) setWanted(true);
  }, []);

  const needed = wanted || shown.context.screen === "settings";
  const home = useApi<AssistantHome>(needed ? "api/assistant/home" : null, 60_000);
  const byHome = useApi<Dictation>(needed ? "api/assistant/dictation" : null, 5 * 60_000);
  const byWebUi = useApi<Dictation>(needed ? "api/assistant/dictation?via=open_webui" : null, 5 * 60_000);
  const models = useApi<Named[]>(needed ? "api/assistant/open-webui/models" : null, 5 * 60_000);

  useEffect(() => store(saved), [saved]);
  useEffect(() => () => running.current?.abort(), []);

  const engines = useMemo<Engine[]>(() => {
    const allowed = home.data && home.data.chat !== false;
    return [
      ...(allowed ? home.data?.agents.map((item) => ({ ...item, from: "Home Assistant" as const })) ?? [] : []),
      ...(models.data ?? []).map((item) => ({ id: `${OPEN_WEBUI}${item.id}`, name: item.name, from: "Open WebUI" as const })),
    ];
  }, [home.data, models.data]);
  const { engine, trouble } = engineOf(engines, chosen, home, models, readOnly);

  const chat = saved.chats.find((item) => item.id === saved.current) ?? null;
  const joined = left !== shown.id;

  const run = (from: Saved, text: string, context: Shown | null, target: string | null) => {
    if (running.current || engine === null) return;
    const id = target ?? newId();
    const before = from.chats.find((item) => item.id === id) ?? null;
    // Un autre moteur ne connaît pas l'identifiant du premier.
    const same = before !== null && before.agent === engine.id;
    const webui = engine.from === "Open WebUI";
    // Home Assistant garde le fil et ce qui y a été dit : le même écran n'y est pas répété.
    const repeated = !webui && same && before.conversation !== null && before.sent === context?.id;
    const now = () => new Date().toISOString();
    const question: Line = { from: "me", text, at: now(), context: context?.label };
    const base = append(from, id, engine.id, [question], { sent: context?.id, conversation: same ? before.conversation : null });
    setSaved({ ...base, current: id });
    setWriting({ chat: id, text: "", reading: false });
    const controller = new AbortController();
    running.current = controller;
    let answer = "";
    let about: About | undefined;
    const tools = new Set<string>();
    const finish = (line: Omit<Line, "from" | "at">, conversation?: string | null, computed = false) => {
      running.current = null;
      setWriting(null);
      const said: Line = { from: "assistant", at: now(), by: computed ? t("next.ask.computed") : `${FROM[engine.from]} · ${engine.name}`, ...(tools.size > 0 && { tools: [...tools] }), ...(about && { about }), ...line };
      // Supprimée pendant la réponse : elle ne revient pas.
      setSaved((current) => (current.chats.some((item) => item.id === id) ? append(current, id, engine.id, [said], conversation === undefined ? {} : { conversation, ...(computed && { sent: before?.sent }) }) : current)); // sans modèle : l'agent n'a pas reçu l'écran
    };
    const body: Question = {
      text,
      agent_id: engine.id,
      conversation_id: same ? before.conversation : null,
      language,
      // Home Assistant garde le fil lui-même ; le serveur, lui, y lit de quoi parle « Et le mois
      // dernier ? » (``facts.py``), quel que soit l'agent.
      history: (before?.lines ?? [])
        .filter((line) => !line.error && line.text)
        .map((line) => ({ role: line.from === "me" ? ("user" as const) : ("assistant" as const), content: line.text.slice(0, 8000) }))
        .slice(-HISTORY),
      subject: subjectOf(before),
      context: context?.context ?? null,
      context_known: repeated,
    };
    let refused: string | null = null;
    let end: { conversation_id: string | null; error: boolean; computed?: boolean } | null = null;
    ask(
      body,
      (event) => {
        if (controller.signal.aborted) return;
        if (event.type === "about") {
          about = { devices: event.devices, topics: event.topics, now: event.now, current: event.current, earlier: event.earlier, cycles: event.cycles, priced: event.priced, first: event.first, last: event.last };
          return;
        }
        if (event.type === "delta") answer += event.text;
        else if (event.type === "reading") {
          answer = "";
          event.tools?.forEach((name) => tools.add(name));
        } else if (event.type === "error") refused = event.detail;
        else end = event;
        setWriting({ chat: id, text: answer, reading: event.type === "reading" });
      },
      controller.signal,
    ).then(
      () => {
        if (controller.signal.aborted) return;
        if (refused !== null) finish({ text: `${t("assistant.chat.failed")} (${refused})`, error: true });
        else finish({ text: answer.trim() || t("assistant.chat.empty"), error: end?.error || !answer.trim() || undefined }, end?.conversation_id ?? null, end?.computed);
      },
      (error: unknown) => {
        if (controller.signal.aborted) finish({ text: answer.trim(), stopped: true });
        else finish({ text: t(error instanceof ApiError && error.status === 503 && !webui ? "assistant.chat.not_connected" : error instanceof ApiError && error.status === 0 ? "next.ask.cut" : "assistant.chat.failed"), error: true });
      },
    );
  };

  return {
    open,
    setOpen,
    large,
    setLarge,
    draft,
    setDraft,
    chats: saved.chats,
    chat,
    writing,
    send: (text) => {
      const asked = text.trim();
      if (!asked || writing || trouble) return;
      setDraft("");
      run(saved, asked, joined ? shown : null, saved.current);
    },
    stop: () => running.current?.abort(),
    retry: () => {
      if (!chat || writing || trouble) return;
      const { saved: kept, question } = withoutLast(saved, chat.id);
      if (question) run(kept, question.text, question.context && joined ? shown : null, chat.id);
    },
    fresh: () => setSaved((current) => ({ ...current, current: null })),
    select: (id) => setSaved((current) => ({ ...current, current: id })),
    forget: (id) => {
      if (writing && (id === null || id === writing.chat)) running.current?.abort();
      setSaved((current) => (id === null ? EMPTY : remove(current, id)));
    },
    engines,
    engine,
    chosen,
    choose: (id) => {
      setChosen(id);
      storeAgent(id);
    },
    trouble,
    reload: () => {
      home.reload();
      models.reload();
      byHome.reload();
      byWebUi.reload();
    },
    dictation: voice === "open_webui" ? byWebUi : byHome,
    voice,
    chooseVoice: (next) => {
      setVoice(next);
      storeVoice(next);
    },
    voices: byWebUi.data?.state === "ready",
    shown,
    joined,
    join: (next) => setLeft(next ? null : shown.id),
  };
}
