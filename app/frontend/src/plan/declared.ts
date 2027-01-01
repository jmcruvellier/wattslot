// « C'est lancé » (api/planning/launched) : l'utilisateur confirme le départ d'un cycle. Une
// confirmation porte la demande que l'écran montrait, une seule part à la fois, et ce qui vient de
// changer de place n'est pas confirmable tout de suite : un double clic du 28/12/2026 confirmait
// le lave-linge, puis le sèche-linge arrivé au même endroit.
//
// Pour un cycle qui n'est pas le premier de la journée (« Sèche-linge #2 »), la confirmation change
// aussi le plan : elle sépare une seconde charge lancée derrière la première. Un nouveau calcul
// part aussitôt sur le serveur (blocs prévus restés ceux d'avant, parfois une heure, constaté le 20/11/2026) ;
// la confirmation est dite sans l'attendre.

import { useEffect, useState, useSyncExternalStore } from "react";

import { ApiError, deleteRequest, postJson } from "../api";
import { REQUESTS_EVENT } from "../start/pendingLatest";
import { reread } from "./planView";
import { planSettled, requested } from "./recalculation";
import type { DeviceStatus } from "./types";

/** Le cycle confirmé : son identité, sa demande si l'écran la connaît, et son nom affiché. */
export interface StartTarget {
  cycle: string;
  request?: string | null;
  name?: string;
}

export interface StartNotice {
  id: number;
  kind: "confirmed" | "withdrawn" | "failed" | "changed" | "undo_failed" | "ended" | "ended_still" | "end_failed";
  target: StartTarget;
  watts?: number; // « Fait », mais l'appareil consomme encore
}

interface Starts {
  busy: string | null; // demande en cours d'envoi
  said: string | null; // confirmée à l'instant : son bouton ne revient pas avant la relecture
  notice: StartNotice | null;
}

const NOTICE_MS = 10_000;
const TIMEOUT_MS = 20_000;
/** Temps laissé à l'utilisateur pour voir que l'appareil proposé a changé. */
export const SETTLE_MS = 1_500;

let starts: Starts = { busy: null, said: null, notice: null };
let count = 0;
let hiding: number | undefined;
const listeners = new Set<() => void>();

function set(next: Partial<Starts>) {
  starts = { ...starts, ...next };
  listeners.forEach((listener) => listener());
}

function show(kind: StartNotice["kind"], target: StartTarget, watts?: number) {
  window.clearTimeout(hiding);
  count += 1;
  set({ notice: { id: count, kind, target, watts } });
  hiding = window.setTimeout(() => set({ notice: null, said: null }), NOTICE_MS);
}

export function dismissNotice(): void {
  window.clearTimeout(hiding);
  set({ notice: null });
}

/** Oublie tout (tests). */
export function forgetStarts(): void {
  window.clearTimeout(hiding);
  set({ busy: null, said: null, notice: null });
}

export function useStarts(): Starts {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => starts,
  );
}

export const keyOfStart = (target: StartTarget): string => target.request ?? target.cycle;

/** La confirmation de ce cycle change-t-elle le plan : un cycle après le premier de la journée. */
function changesPlan(cycle: string): boolean {
  const rank = / #(\d+)$/.exec(cycle);
  return rank !== null && Number(rank[1]) >= 2;
}

/** Vues, bilan et demandes relus tout de suite, sur tous les écrans ouverts. */
export function refresh(): Promise<void> {
  const reads = reread();
  window.dispatchEvent(new Event(REQUESTS_EVENT));
  return reads;
}

/** Relecture une fois le nouveau plan calculé ; un échec attend le calcul de l'heure. */
function whenPlanned() {
  void planSettled().then(refresh, () => undefined);
}

/** Une demande vient d'être déposée, modifiée (`request`) ou retirée, ou un équipement annoncé : les
 * écrans la relisent. Son calcul attend les suivantes, et sa fin les fera relire. */
export function planAgain(request?: number): void {
  void refresh();
  requested(request);
}

function answered<T>(promise: Promise<T>): Promise<T> {
  let timer: number | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
  });
  return Promise.race([promise, late]).finally(() => window.clearTimeout(timer));
}

async function send(target: StartTarget, run: () => Promise<unknown>, done: StartNotice["kind"], failed: StartNotice["kind"]) {
  if (starts.busy !== null) return; // avant même que l'écran n'ait désactivé le bouton
  set({ busy: keyOfStart(target), said: null });
  try {
    await answered(run());
    set({ busy: null, said: done === "confirmed" ? keyOfStart(target) : null });
    show(done, target);
  } catch (error) {
    set({ busy: null });
    show(error instanceof ApiError && error.status === 409 ? "changed" : failed, target);
    void refresh(); // après un échec aussi : l'écran montre l'état du serveur
    return;
  }
  void refresh();
  if (changesPlan(target.cycle)) whenPlanned();
}

export function confirmStart(target: StartTarget): Promise<void> {
  return send(target, () => postJson("api/planning/launched", { device: target.cycle, request: target.request ?? null }), "confirmed", "failed");
}

/** Retire la confirmation, et rien d'autre : la demande, son départ prévu et ses mesures restent. */
export function withdrawStart(target: StartTarget): Promise<void> {
  const uid = target.request ? `?uid=${encodeURIComponent(target.request)}` : "";
  return send(target, () => deleteRequest(`api/planning/launched/${encodeURIComponent(target.cycle)}${uid}`), "withdrawn", "undo_failed");
}

/** Cycles dits « Fait » dont l'appareil consomme encore, et sa puissance. */
export function stillDrawing(view: { timeline: { statuses: DeviceStatus[] } } | undefined): Record<string, number> {
  return Object.fromEntries((view?.timeline.statuses ?? []).flatMap((status) => (status.still_w != null ? [[status.device, status.still_w]] : [])));
}

/** Cycles à lancer qui attendent la fin d'un autre équipement, et le nom de celui-ci. */
export function waitingFor(view: { timeline: { statuses: DeviceStatus[] } } | undefined): Record<string, string> {
  return Object.fromEntries((view?.timeline.statuses ?? []).flatMap((status) => (status.waits_for ? [[status.device, status.waits_for]] : [])));
}

export const endKey = (request: number): string => `end:${request}`;

/** « Fait » : la demande est close et l'appareil a fini, sans attendre que la détection en soit
 * sûre. Rien ne lui est envoyé, ses mesures ne changent pas. Le plan est recalculé ensuite : ce
 * qui attendait sa fin peut avancer. Vrai si le serveur l'a enregistré : l'écran le montre sans
 * attendre de relire la liste. */
export async function confirmEnd(request: number, target: StartTarget): Promise<boolean> {
  if (starts.busy !== null) return false;
  set({ busy: endKey(request), said: null });
  try {
    const found = await answered(postJson<{ status: string; still_w?: number | null } | null>(`api/requests/${request}/done`, {}));
    if (found?.status === "cancelled") throw new Error("cancelled"); // annulée entre-temps, ailleurs
    set({ busy: null });
    if (found?.still_w != null) show("ended_still", target, found.still_w);
    else show("ended", target);
  } catch {
    set({ busy: null });
    show("end_failed", target);
    void refresh();
    return false;
  }
  void refresh();
  whenPlanned();
  return true;
}

/** Faux pendant `SETTLE_MS` quand `what` vient de changer : le bouton qui a pris la place d'un
 * autre ne reçoit pas le second clic. `null` : rien à l'écran encore, la première valeur ne
 * remplace rien. `fresh` : faux aussi à l'apparition. */
export function useSettled(what: string | null, fresh = false): boolean {
  const [settled, setSettled] = useState<string | null | undefined>(fresh ? undefined : what);
  if (settled === null && what !== null) setSettled(what);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(what), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [what]);
  return settled === what;
}
