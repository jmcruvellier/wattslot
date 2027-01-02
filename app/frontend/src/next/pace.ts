// Ce que l'appareil arrive à animer autour de la maison. Les animations partagent une horloge ; si
// la page reste lente, elles s'allègent d'une étape à la fois (écran connecté, vieille tablette).
//
//   0 : tout, comme prévu
//   1 : tout bouge encore, quinze fois par seconde ; ciel et eau moins fins, maison, plantes et
//       margelle nettes
//   2 : plantes et eau encore moins fines
//   3 : ciel immobile, plus de feuilles
//   4 : plantes, pluie, neige et brouillard immobiles
//   5 : piscine et lumière des batteries immobiles, en dernier : elles disent ce qui marche

import { useSyncExternalStore } from "react";

/** Quand redessiner après ``now`` : au rythme prévu, sans rattraper ce qui a été manqué. */
export const nextDue = (due: number, gap: number, now: number) => (due + gap > now ? due + gap : now + gap);

// Points à calculer par image, au plus, aux étapes 1 puis 2 et suivantes. Mesuré le 01/01/2027 sur un
// écran connecté de 2019 : en plein écran, l'eau à pleine finesse y tombait à 5 images par seconde ;
// avec les nombres de l'étape 2, tout tient.
const BUDGET = { sky: [256_000, 256_000], plants: [Infinity, 47_500], pool: [25_000, 12_500] };

/** La finesse d'une toile de ``width`` × ``height`` points : 1, entière. */
export const fineOf = (what: keyof typeof BUDGET, level: number, width: number, height: number) => (level === 0 ? 1 : Math.min(1, Math.sqrt(BUDGET[what][Math.min(level, 2) - 1] / (width * height))));

/** Un dessin sur deux à l'étape 0, un sur quatre ensuite, à intervalles égaux : quinze par seconde
 * environ, selon l'écran. */
export const frameMs = (level: number) => (level === 0 ? 30 : 64);

export const LAST = 5;
const SETTLE_MS = 2000; // à l'ouverture, la page a autre chose à faire
const CHANGED_MS = 1000;
const QUICK_MS = 2000;
const WINDOW_MS = 3000;
// Ce qui suffit, à l'étape 0, à la 1, puis aux autres : quinze images par seconde régulières valent mieux que
// plus rien qui bouge.
const ENOUGH = [
  { rate: 24, quick: 12, long: 50 },
  { rate: 24, quick: 12, long: 80 },
  { rate: 14, quick: 10, long: 100 },
];
const RETRY_MS = 600_000;
const WIDE_RETRY_MS = 86_400_000;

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
  private small = 0; // l'étape quittée en entrant en plein écran
  private wide = 0; // celle que le plein écran a demandée la dernière fois
  private wideAt = 0;
  private full = false;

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
    const enough = ENOUGH[Math.min(this.level, 2)];
    this.frames += 1;
    this.elapsed += gap;
    this.worst = Math.max(this.worst, gap);
    if (gap > enough.long) this.long += 1;
    if (this.frames < 3 || this.elapsed < QUICK_MS) return false;
    // Sans la plus longue attente : un calcul isolé n'est pas une lenteur.
    const rate = ((this.frames - 1) * 1000) / (this.elapsed - this.worst);
    if (rate < enough.quick) return this.move(this.level + 1, now, CHANGED_MS);
    if (this.elapsed < WINDOW_MS) return false;
    this.poor = rate < enough.rate || this.long > this.frames / 4 ? this.poor + 1 : 0;
    this.clear();
    return this.poor >= 2 && this.move(this.level + 1, now, CHANGED_MS);
  }

  /** L'écran s'ouvre de nouveau : une étape de mieux, dix minutes au moins après la dernière. Une
   * lenteur passagère ne condamne pas l'appareil, et un écran laissé ouvert ne saccade pas pour rien. */
  reopen(now: number): boolean {
    this.pause();
    const since = this.full ? Math.max(this.changed, this.wideAt) : this.changed;
    if (this.level === 0 || now - since <= this.patience(this.level)) return false;
    return this.move(this.level - 1, now, SETTLE_MS);
  }

  /** En plein écran, tout est plus grand à dessiner : l'étape y est à part, et se retrouve la fois
   * suivante sans repasser par la lenteur. Elle remonte avec le temps : dix minutes après si quelque
   * chose s'était arrêté, un jour après si tout bougeait, pour ne pas saccader à chaque ouverture. */
  widen(full: boolean, now: number): boolean {
    const before = this.level;
    this.full = full;
    if (full) {
      if (this.wide > 0 && now - this.wideAt > this.patience(this.wide)) {
        this.wide -= 1;
        this.wideAt = now;
      }
      this.small = this.level;
      this.level = Math.max(this.level, this.wide);
    } else {
      if (this.level !== this.wide) this.wideAt = now;
      this.wide = this.level;
      this.level = Math.min(this.level, this.small);
    }
    this.pause();
    return this.level !== before;
  }

  /** Le temps à attendre avant d'essayer une étape de mieux. */
  private patience(level: number): number {
    return this.full && level <= 2 ? WIDE_RETRY_MS : RETRY_MS;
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

export function widenPace(full: boolean) {
  if (pace.widen(full, performance.now())) tell();
}

function watch(change: () => void): () => void {
  listeners.add(change);
  return () => listeners.delete(change);
}

/** L'étape du moment : 0, tout bouge ; ``LAST``, tout est immobile. */
export const usePace = (): number => useSyncExternalStore(watch, paceNow);
