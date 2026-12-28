// Une question au serveur, et sa réponse lue au fil de l'eau : une ligne JSON par événement.

import { ApiError } from "../../api";
import type { ScreenContext } from "./context";

export interface Question {
  text: string;
  agent_id: string | null;
  conversation_id: string | null;
  language: string;
  history: { role: "user" | "assistant"; content: string }[];
  subject?: Subject | null; // ce sur quoi portait la dernière réponse chiffrée
  context: ScreenContext | null;
  context_known?: boolean; // l'agent a déjà reçu cet écran : le serveur ne le lui redit pas
}

/** L'appareil, le chiffre demandé et la période d'une réponse, rendus au serveur avec la suite. */
export type Subject = Pick<About, "devices" | "topics" | "first" | "last">;

/** Ce sur quoi portait la question, tel que le serveur l'a reconnu. */
export interface About {
  devices: string[];
  topics: string[];
  now: boolean;
  current: boolean; // la période comprend aujourd'hui
  earlier: boolean; // des mesures existent avant
  cycles: boolean;
  priced: boolean;
  first?: string | null; // jours de la période (absents d'une conversation plus ancienne)
  last?: string | null;
}

export type Event =
  | { type: "delta"; text: string }
  | { type: "reading"; tools?: string[] } // le modèle consulte WattSlot : ce qui précède n'est pas sa réponse
  | ({ type: "about" } & About)
  | { type: "done"; conversation_id: string | null; error: boolean; computed?: boolean } // computed : écrite par WattSlot, sans modèle
  | { type: "error"; detail: string };

export async function ask(question: Question, onEvent: (event: Event) => void, signal: AbortSignal): Promise<void> {
  const response = await fetch("api/assistant/chat/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(question),
    signal,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
    throw new ApiError(response.status, body?.detail ?? null);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ApiError(response.status);
  const decoder = new TextDecoder();
  let rest = "";
  let ended = false;
  const read = (text: string) => {
    const lines = (rest + text).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as Event;
      ended ||= event.type === "done" || event.type === "error";
      onEvent(event);
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    read(decoder.decode(value, { stream: true }));
  }
  read(`${decoder.decode()}\n`);
  // Coupée avant sa fin : une réponse tronquée ne se fait pas passer pour entière.
  if (!ended) throw new ApiError(0);
}
