// Conversations du volet Assistant, gardées dans ce navigateur : le serveur n'en enregistre aucune,
// elles ne partent ni dans une sauvegarde ni chez les autres personnes de la maison. En échange,
// un téléphone et un ordinateur ont chacun les leurs.

import type { About } from "./ask";

export type From = "me" | "assistant";

export interface Line {
  from: From;
  text: string;
  at: string; // instant ISO
  context?: string; // écran joint à la question, tel qu'il était montré
  error?: boolean;
  stopped?: boolean; // arrêtée par l'utilisateur, peut-être en cours de phrase
  tools?: string[]; // ce que le modèle a consulté
  by?: string; // moteur qui a répondu
  about?: About; // ce sur quoi portait la question : les suites proposées en viennent
}

export interface Chat {
  id: string;
  at: string; // dernier échange
  agent: string; // moteur de la conversation
  conversation: string | null; // identifiant rendu par Home Assistant
  sent?: string; // dernier contexte transmis : Home Assistant le garde, inutile de le répéter
  lines: Line[];
}

export interface Saved {
  chats: Chat[]; // de la plus récente à la plus ancienne
  current: string | null;
}

const KEY = "wattslot.assistant.chats";
const AGENT_KEY = "wattslot.assistant.agent";
const VOICE_KEY = "wattslot.assistant.voice";
export const MOST_CHATS = 30;
export const MOST_LINES = 120;
// Home Assistant oublie une conversation après cinq minutes sans message (CONVERSATION_TIMEOUT).
const HOME_ASSISTANT_KEEPS_MS = 5 * 60_000;

export const EMPTY: Saved = { chats: [], current: null };

export function load(): Saved {
  try {
    const found = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Saved | null;
    if (found && Array.isArray(found.chats)) return { chats: found.chats.filter((chat) => Array.isArray(chat.lines)), current: found.current ?? null };
  } catch {
    // stockage indisponible ou illisible : rien à reprendre
  }
  return EMPTY;
}

export function store(saved: Saved): void {
  try {
    if (saved.chats.length === 0) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // stockage indisponible ou plein : la conversation vit le temps de la page
  }
}

/** Moteur choisi dans Réglages › Assistant ; vide : l'assistant préféré de Home Assistant. */
export function savedAgent(): string {
  try {
    return window.localStorage.getItem(AGENT_KEY) ?? "";
  } catch {
    return "";
  }
}

export function storeAgent(agent: string): void {
  try {
    if (agent) window.localStorage.setItem(AGENT_KEY, agent);
    else window.localStorage.removeItem(AGENT_KEY);
  } catch {
    // le choix vaut alors pour cette page seulement
  }
}

/** Qui transcrit la voix, sur cet appareil : Home Assistant tant que rien d'autre n'est choisi. */
export type Voice = "home_assistant" | "open_webui";

export function savedVoice(): Voice {
  try {
    return window.localStorage.getItem(VOICE_KEY) === "open_webui" ? "open_webui" : "home_assistant";
  } catch {
    return "home_assistant";
  }
}

export function storeVoice(voice: Voice): void {
  try {
    window.localStorage.setItem(VOICE_KEY, voice);
  } catch {
    // le choix vaut alors pour cette page seulement
  }
}

/** Ajoute des lignes à une conversation, créée au besoin, et la remet en tête. */
export function append(saved: Saved, id: string, agent: string, lines: Line[], values: Partial<Chat> = {}): Saved {
  const known = saved.chats.find((chat) => chat.id === id) ?? { id, at: "", agent, conversation: null, lines: [] };
  const all = [...known.lines, ...lines].slice(-MOST_LINES);
  const chat: Chat = { ...known, agent, ...values, lines: all, at: all.at(-1)?.at ?? known.at };
  return { ...saved, chats: [chat, ...saved.chats.filter((item) => item.id !== id)].slice(0, MOST_CHATS) };
}

/** Retire la dernière réponse et sa question, pour la reposer. */
export function withoutLast(saved: Saved, id: string): { saved: Saved; question: Line | null } {
  const chat = saved.chats.find((item) => item.id === id);
  const index = chat ? chat.lines.map((line) => line.from).lastIndexOf("me") : -1;
  if (!chat || index < 0) return { saved, question: null };
  const kept = { ...chat, lines: chat.lines.slice(0, index) };
  return { saved: { ...saved, chats: saved.chats.map((item) => (item.id === id ? kept : item)) }, question: chat.lines[index] };
}

export function remove(saved: Saved, id: string): Saved {
  return { chats: saved.chats.filter((chat) => chat.id !== id), current: saved.current === id ? null : saved.current };
}

/** Home Assistant ne connaît plus le fil : la conversation se relit, mais il ne s'en souvient pas. */
export function forgotten(chat: Chat, now: number): boolean {
  return !chat.agent.startsWith(OPEN_WEBUI) && chat.lines.length > 0 && now - Date.parse(chat.at) > HOME_ASSISTANT_KEEPS_MS;
}

export const OPEN_WEBUI = "open_webui:";

export function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`; // randomUUID demande HTTPS
}
