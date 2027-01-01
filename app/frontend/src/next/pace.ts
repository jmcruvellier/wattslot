// Ce que l'appareil arrive à animer autour de la maison. Les animations partagent une horloge ; si
// la page reste lente, elles s'allègent d'une étape à la fois (écran connecté, vieille tablette).
//
//   0 : tout, comme prévu
//   1 : ciel moins fin et moins souvent redessiné, feuilles et pluie aussi
//   2 : ciel immobile, plus de feuilles, plantes et piscine deux fois moins souvent
//   3 : plantes, pluie, neige et brouillard immobiles
//   4 : piscine immobile, en dernier : son courant dit que la pompe tourne

import { useSyncExternalStore } from "react";

/** Quand redessiner après ``now`` : au rythme prévu, sans rattraper ce qui a été manqué. */
export const nextDue = (due: number, gap: number, now: number) => (due + gap > now ? due + gap : now + gap);

export const LAST = 4;
const SETTLE_MS = 2000; // à l'ouverture, la page a autre chose à faire
const CHANGED_MS = 1000;
const QUICK_MS = 2000;
const WINDOW_MS = 3000;
const LONG_MS = 50;
const RETRY_MS = 600_000;

/** Juge la cadence d'après l'heure de chaque image, en millisecondes. */
export class Pace {
  level = 0;
  private before: number | null = null;
  private quiet = 0;
  private changed = 0;
  private poor = 0;
  private frames = 0;
  private elapsed = 0;
  private worst = 0;
  private long = 0;

  /** Plus rien ne bouge, ou la page est cachée : l'attente ne compte pas. */
  pause() {
    this.before = null;
  }

  /** Vrai si l'étape change. */
  beat(now: number): boolean {
    if (this.before === null) {
      this.before = now;
      this.quiet = now + SETTLE_MS;
      this.poor = 0;
      this.clear();
      return false;
    }
    const gap = now - this.before;
    this.before = now;
    if (now < this.quiet) return false;
    this.frames += 1;
    this.elapsed += gap;
    this.worst = Math.max(this.worst, gap);
    if (gap > LONG_MS) this.long += 1;
    if (this.frames < 3 || this.elapsed < QUICK_MS) return false;
    // Sans la plus longue attente : un calcul isolé n'est pas une lenteur.
    const rate = ((this.frames - 1) * 1000) / (this.elapsed - this.worst);
    if (rate < 12) return this.move(Math.max(this.level + 1, rate < 5 ? 2 : 0), now, CHANGED_MS);
    if (this.elapsed < WINDOW_MS) return false;
    this.poor = rate < 24 || this.long > this.frames / 4 ? this.poor + 1 : 0;
    this.clear();
    return this.poor >= 2 && this.move(this.level + 1, now, CHANGED_MS);
  }

  /** L'écran s'ouvre de nouveau : une étape de mieux, dix minutes au moins après la dernière. Une
   * lenteur passagère ne condamne pas l'appareil, et un écran laissé ouvert ne saccade pas pour rien. */
  reopen(now: number): boolean {
    this.pause();
    return this.level > 0 && now - this.changed > RETRY_MS && this.move(this.level - 1, now, SETTLE_MS);
  }

  /** ``level`` : l'étape d'avant le plein écran, où tout était plus petit. */
  restore(level: number): boolean {
    if (level >= this.level) return false;
    this.level = level;
    this.pause();
    return true;
  }

  private move(level: number, now: number, quiet: number): boolean {
    const next = Math.min(LAST, level);
    this.poor = 0;
    this.clear();
    this.quiet = now + quiet;
    if (next === this.level) return false;
    this.level = next;
    this.changed = now;
    return true;
  }

  private clear() {
    this.frames = this.elapsed = this.worst = this.long = 0;
  }
}

const pace = new Pace();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

type Draw = (now: number) => void;
const waiting = new Map<number, Draw>();
let asked = 0;
let count = 0;

function tick(now: number) {
  asked = 0;
  const due = [...waiting.values()];
  waiting.clear();
  const changed = pace.beat(now);
  due.forEach((draw) => draw(now));
  if (waiting.size === 0) pace.pause();
  if (changed) tell();
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => (document.hidden ? pace.pause() : reopenPace()));

/** ``requestAnimationFrame`` pour ce qui bouge autour de la maison : c'est là que la cadence se lit. */
export function nextFrame(draw: Draw): number {
  waiting.set((count += 1), draw);
  asked ||= requestAnimationFrame(tick);
  return count;
}

export function cancelFrame(id: number) {
  waiting.delete(id);
  if (waiting.size > 0 || asked === 0) return;
  cancelAnimationFrame(asked);
  asked = 0;
  pace.pause();
}

export const paceNow = () => pace.level;

export function reopenPace() {
  if (pace.reopen(performance.now())) tell();
}

export function restorePace(level: number) {
  if (pace.restore(level)) tell();
}

function watch(change: () => void): () => void {
  listeners.add(change);
  return () => listeners.delete(change);
}

/** L'étape du moment : 0, tout bouge ; ``LAST``, tout est immobile. */
export const usePace = (): number => useSyncExternalStore(watch, paceNow);
