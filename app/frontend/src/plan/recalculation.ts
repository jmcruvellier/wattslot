// Calcul du planning, lancé par le serveur après chaque action qui le change (backend :
// recalculation.py, plan_changes.py) : l'écran n'a plus qu'à attendre le résultat, et l'en-tête dit
// qu'un calcul tourne, d'où qu'il vienne (action, heure, autre appareil).

import { useSyncExternalStore } from "react";

import { getJson } from "../api";
import { REQUESTS_EVENT } from "../start/pendingLatest";
import { RUN_EVENT } from "./planView";

export interface Progress {
  state: "idle" | "waiting" | "running";
  runs: number; // change à chaque calcul fini
}

const EVERY = 3_000; // un calcul dure une dizaine de secondes : il ne doit pas passer inaperçu
const EVERY_BUSY = 1_000;
const LIMIT = 10_000;

let computing = false;
let runs: number | null = null;
let own = 0;
let timer: number | undefined;
let controller: AbortController | null = null;
let resting = false;
const listeners = new Set<() => void>();

function take(progress: Progress) {
  const finished = runs !== null && progress.runs !== runs;
  runs = progress.runs;
  const next = progress.state !== "idle";
  if (next !== computing) {
    computing = next;
    listeners.forEach((listener) => listener());
  }
  // Fini sans que cet écran l'ait demandé : il se relit, sans attendre son prochain passage.
  if (finished && own === 0) {
    window.dispatchEvent(new Event(RUN_EVENT));
    window.dispatchEvent(new Event(REQUESTS_EVENT));
  }
}

function read() {
  window.clearTimeout(timer);
  if (listeners.size === 0 || document.hidden || resting) return;
  if (controller) return; // la précédente court encore, et prévoit la suivante
  const mine = new AbortController();
  controller = mine;
  const limit = window.setTimeout(() => mine.abort(), LIMIT);
  getJson<Progress>("api/planning/progress", mine.signal)
    .then((progress) => controller === mine && take(progress))
    // Sans réponse, l'en-tête ne garde pas un calcul qui ne finirait jamais.
    .catch(() => controller === mine && runs !== null && take({ state: "idle", runs }))
    .finally(() => {
      window.clearTimeout(limit);
      if (controller !== mine) return;
      controller = null;
      timer = window.setTimeout(read, computing ? EVERY_BUSY : EVERY);
    });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", read);
    read();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", read);
    controller?.abort();
    controller = null;
    computing = false;
    runs = null;
  };
}

/** Un calcul tourne, ou attend son tour. */
export function useComputing(): boolean {
  return useSyncExternalStore(subscribe, () => computing);
}

/** Écran noir (heures de sommeil) : personne ne lit l'en-tête. */
export function restProgress(on: boolean): void {
  resting = on;
  if (!on) read();
}

/** Attend un calcul dont cet écran se relira lui-même ; `seen` dit, s'il le sait, lequel. */
export async function awaited<T>(work: () => Promise<T>, seen?: (answer: T) => number): Promise<T> {
  own += 1;
  try {
    const answer = work();
    read();
    const found = await answer;
    if (seen && runs !== null) runs = seen(found);
    return found;
  } finally {
    own -= 1;
    read();
  }
}

/** Attend que le planning tienne compte de ce qui vient d'être enregistré ; l'appelant se relit
 * ensuite, et un calcul fini plus tard le fera relire. Une erreur n'annule rien : le changement est
 * gardé, et le calcul suivant le prendra. */
export function planSettled(): Promise<unknown> {
  return awaited(() => getJson<Progress>("api/planning/settled"), (progress) => progress.runs);
}
