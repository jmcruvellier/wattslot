// Calcul du planning, lancé par le serveur après chaque action qui le change (backend :
// recalculation.py, plan_changes.py) : l'écran n'a plus qu'à attendre le résultat, et l'en-tête dit
// qu'un calcul tourne, d'où qu'il vienne (action, heure, autre appareil).
//
// Les demandes se font souvent à plusieurs : elles attendent la fin de la planification. Elle dure
// tant qu'un écran des demandes est ouvert (`usePlanning`) et s'arrête quand on le quitte, sur
// « Calculer maintenant », ou après deux minutes sans geste, comptées par le serveur.

import { useEffect, useSyncExternalStore } from "react";

import { getJson, postJson } from "../api";
import { REQUESTS_EVENT } from "../start/pendingLatest";
import { RUN_EVENT } from "./planView";

export interface Progress {
  // « planned » : des demandes attendent la fin de la planification ; « failed » : des changements
  // enregistrés que le dernier calcul n'a pas pu prendre en compte.
  state: "idle" | "planned" | "waiting" | "running" | "failed";
  runs: number; // change à chaque calcul fini
  asked?: number[]; // demandes faites ou modifiées, pas encore calculées
  placed?: number[]; // calculées, et pas encore regardées
  unplaced?: number[]; // … sans créneau
}

export interface Planning extends Required<Progress> {
  /** Ce que les demandes faites ici sont devenues, dit sur place : l'en-tête n'a pas à l'annoncer. */
  here: number[];
  missing: number[]; // … dont celles sans créneau
  /** Le planning vient d'être recalculé, sans demande à annoncer. */
  recomputed: boolean;
}

const EVERY = 3_000; // un calcul dure une dizaine de secondes : il ne doit pas passer inaperçu
const EVERY_BUSY = 1_000;
const LIMIT = 10_000;
const TOLD_MS = 4_000;
const GESTURE_MS = 20_000; // un geste prolonge l'attente : inutile de le dire à chaque toucher
const LEFT_MS = 300; // d'un écran des demandes à l'autre, la planification continue

const NOTHING: Planning = { state: "idle", runs: 0, asked: [], placed: [], unplaced: [], here: [], missing: [], recomputed: false };

let planning = NOTHING;
let runs: number | null = null;
let own = 0;
let driven = false; // le calcul attendu suit un changement : sa fin se dit
let timer: number | undefined;
let hiding: number | undefined;
let controller: AbortController | null = null;
let resting = false;
const listeners = new Set<() => void>();

let screens = 0; // écrans des demandes ouverts
let showing = 0; // … dont ceux qui disent ce que les demandes sont devenues
let leaving: number | undefined;
let made = new Set<number>(); // demandes faites ici depuis que l'écran est ouvert
let waiting = false; // un changement fait ici attend peut-être encore, derrière un calcul en cours
let told = -Infinity;
let framed: readonly number[] = [];
let known = { runs: 0, requests: [] as number[] }; // résultat déjà lu, que le serveur peut redire une fois

const isComputing = ({ state }: Pick<Progress, "state">) => state === "waiting" || state === "running";

function set(next: Partial<Planning>) {
  const found = { ...planning, ...next };
  if (JSON.stringify(found) === JSON.stringify(planning)) return;
  planning = found;
  listeners.forEach((listener) => listener());
}

function take({ state, runs: count, asked = [], ...found }: Progress) {
  const unread = (requests: number[] = []) => (count === known.runs ? requests.filter((one) => !known.requests.includes(one)) : requests);
  const [placed, unplaced] = [unread(found.placed), unread(found.unplaced)];
  const finished = runs !== null && count !== runs;
  runs = count;
  if (state === "planned" || state === "waiting") driven = true;
  const next: Partial<Planning> = { state, runs: count, asked, placed, unplaced };
  if (state === "idle" || state === "failed") waiting = false;
  const results = [...placed, ...unplaced];
  // Redemandée ou recalculée depuis, ce qui était dit ici d'une demande ne vaut plus.
  const same = (one: number) => !results.includes(one) && !asked.includes(one);
  next.here = planning.here.filter(same);
  next.missing = planning.missing.filter(same);
  const ours = results.filter((one) => made.has(one));
  if (showing > 0 && ours.length > 0 && state === "idle") {
    // Resté sur l'écran où il les a faites, l'utilisateur lit les heures sur place ; les autres
    // restent annoncées dans l'en-tête.
    next.here = framed = ours;
    next.missing = unplaced.filter((one) => made.has(one));
    next.placed = placed.filter((one) => !made.has(one));
    next.unplaced = unplaced.filter((one) => !made.has(one));
    made = new Set();
    seen(ours);
  }
  if (finished && !isComputing(next as Progress)) {
    if (driven && state === "idle" && results.length === 0) {
      next.recomputed = true;
      window.clearTimeout(hiding);
      hiding = window.setTimeout(() => set({ recomputed: false }), TOLD_MS);
    }
    driven = state === "planned";
  }
  set(next);
  // Fini sans que cet écran l'ait demandé : il se relit, sans attendre son prochain passage.
  if (finished && own === 0) {
    window.dispatchEvent(new Event(RUN_EVENT));
    window.dispatchEvent(new Event(REQUESTS_EVENT));
  }
}

const post = (url: string, body: unknown = {}) => postJson<Progress>(`api/planning/${url}`, body);

/** Dit au serveur que ce résultat a été lu ; un échec le laisse annoncé, sans rien perdre. */
function seen(requests: number[]) {
  const count = runs ?? 0;
  known = { runs: count, requests: known.runs === count ? [...known.requests, ...requests] : requests };
  void post("outcome/seen", { requests, runs: count }).catch(() => undefined);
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
    .catch(() => controller === mine && runs !== null && set({ state: "idle" }))
    .finally(() => {
      window.clearTimeout(limit);
      if (controller !== mine) return;
      controller = null;
      timer = window.setTimeout(read, isComputing(planning) ? EVERY_BUSY : EVERY);
    });
}

/** Une action vient de changer la réponse : celle en route date d'avant. */
function readAgain() {
  controller?.abort();
  controller = null;
  read();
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
    window.clearTimeout(hiding);
    document.removeEventListener("visibilitychange", read);
    controller?.abort();
    controller = null;
    planning = NOTHING;
    runs = null;
    driven = false;
  };
}

/** Où en est le planning : ce qui attend, ce qui se calcule, ce que les demandes sont devenues. */
export function useProgress(): Planning {
  return useSyncExternalStore(subscribe, () => planning);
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
    readAgain();
    const found = await answer;
    if (seen && runs !== null) runs = seen(found);
    return found;
  } finally {
    own -= 1;
    readAgain();
  }
}

/** Attend que le planning tienne compte de ce qui vient d'être enregistré ; l'appelant se relit
 * ensuite, et un calcul fini plus tard le fera relire. Une erreur n'annule rien : le changement est
 * gardé, et le calcul suivant le prendra. */
export function planSettled(): Promise<unknown> {
  driven = true;
  return awaited(
    () => getJson<Progress>("api/planning/settled"),
    (progress) => {
      take(progress);
      return progress.runs;
    },
  );
}

/** Calcule sans attendre les demandes regroupées : bouton, nouvel essai, ou écran quitté. */
export function computeNow(): void {
  if (planning.state === "planned" || planning.state === "failed") set({ state: "waiting" });
  driven = true;
  void post("pending/compute")
    .catch(() => undefined) // le serveur calculera à la fin de la pause
    .finally(readAgain);
}

/** Une demande ou une annonce vient d'être enregistrée. Dans l'écran des demandes, son calcul attend
 * les suivantes ; ailleurs, il part aussitôt. */
export function requested(request?: number): void {
  driven = true;
  if (screens === 0) {
    computeNow();
    return;
  }
  waiting = true;
  if (request !== undefined) made.add(request);
  const asked = request === undefined || planning.asked.includes(request) ? planning.asked : [...planning.asked, request];
  set({ state: isComputing(planning) ? planning.state : "planned", asked, here: [], missing: [], recomputed: false });
  readAgain();
}

function gesture() {
  if (planning.state !== "planned" || Date.now() - told < GESTURE_MS) return;
  told = Date.now();
  void post("pending/keep").catch(() => undefined);
}

function left() {
  if (screens > 0) return;
  if (planning.state === "planned" || waiting) computeNow();
  waiting = false;
  made = new Set();
  framed = [];
  set({ here: [], missing: [] });
}

/** À poser dans chaque écran où l'on fait des demandes : le quitter lance le calcul. ``shows`` :
 * il en montre aussi le résultat, qui n'est alors plus à annoncer. */
export function usePlanning(shows = true): void {
  useEffect(() => {
    window.clearTimeout(leaving);
    screens += 1;
    if (shows) showing += 1;
    if (screens === 1) {
      document.addEventListener("pointerdown", gesture);
      document.addEventListener("keydown", gesture);
    }
    return () => {
      screens -= 1;
      if (shows) showing -= 1;
      if (screens > 0) return;
      document.removeEventListener("pointerdown", gesture);
      document.removeEventListener("keydown", gesture);
      leaving = window.setTimeout(left, LEFT_MS);
    };
  }, [shows]);
}

/** L'utilisateur ouvre le résultat : ses demandes sont encadrées dans la liste, et l'en-tête
 * redevient lui-même. */
export function openOutcome(): number[] {
  const results = [...planning.unplaced, ...planning.placed];
  framed = results;
  set({ placed: [], unplaced: [], here: results, missing: planning.unplaced });
  seen(results);
  return results;
}

/** Le dernier calcul lui a trouvé une place, même si l'écran ne l'a pas encore relue. */
export const isPlaced = ({ placed, here, missing }: Planning, request: number): boolean => placed.includes(request) || (here.includes(request) && !missing.includes(request));

/** Demandes à encadrer dans la liste. */
export const isFramed = (request: number): boolean => framed.includes(request);

/** Oublie tout (tests). */
export function forgetPlanning(): void {
  for (const one of [timer, hiding, leaving]) window.clearTimeout(one);
  planning = NOTHING;
  runs = null;
  driven = waiting = false;
  made = new Set();
  told = -Infinity;
  framed = [];
  known = { runs: 0, requests: [] };
}
