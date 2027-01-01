// Suivi : une ligne par jour depuis la première mesure (follow.py), regroupée ici par jour,
// semaine, mois ou année. Économies, autonomie et fiabilité suivent la période choisie ; seule la
// ligne « À ce jour » est globale.

import { shiftDay } from "./data";
import { periodStart, shiftPeriod } from "./periods";
import type { Period } from "./routes";

export type Level = "good" | "fair" | "poor";
export const LEVELS: Level[] = ["good", "fair", "poor"];
export type GapKey = "production" | "consumption" | "battery";

export interface FollowDay {
  day: string;
  hours: number;
  hours_missing: number;
  hours_priced: number;
  consumption_kwh: number | null;
  own_kwh: number | null;
  production_kwh: number | null;
  sold_kwh: number | null;
  cost_eur: number | null;
  saved_eur: number | null; // aucun : maison sans panneaux ni batterie, ou jour sans prix
  level: Level | null; // précision constatée
  worst: GapKey | null; // critère qui a donné ce niveau ; aucun : il n'a pas été gardé
  confidence: Level | null; // annoncée avant la journée
  production_gap: number | null; // en % du prévu
  consumption_gap: number | null;
  battery_gap: number | null; // en % de la capacité
}

export interface Purchase {
  day: string;
  amount_eur: number;
  label: string;
  aid: boolean;
}

export interface Installation {
  purchases: Purchase[];
}

export interface FollowData {
  solar: boolean;
  battery: boolean;
  today: string;
  rows: FollowDay[];
  installation: Installation;
}

/** Jours, semaines, mois ou années montrés ensemble ; toutes les années. */
export const WINDOW: Record<Period, number> = { day: 30, week: 13, month: 12, year: Infinity };
/** Assez de jours jugés pour donner une part en %. */
export const ENOUGH = 14;
const YEAR_DAYS = 365;
const COVERED = 0.95; // heures chiffrées, sur l'année entière
const COVERED_MONTH = 0.75; // et sur chacun de ses douzièmes : un été seul ne dit rien de l'hiver

export const startOf = (period: Period, day: string): string => (period === "day" ? day : periodStart(period, day));
export const shiftStart = (period: Period, start: string, count: number): string => (period === "day" ? shiftDay(start, count) : shiftPeriod(period, start, count));
export const endOf = (period: Period, start: string): string => shiftDay(shiftStart(period, start, 1), -1);

export interface Group {
  start: string;
  end: string;
  days: FollowDay[];
  open: boolean; // pas encore finie
  state: "full" | "partial" | "missing";
  hours: number;
  hours_all: number;
  unpriced: number; // heures mesurées sans prix connu : absentes des montants
  saved: number | null;
  cost: number | null;
  autonomy: number | null; // %
  self_consumption: number | null; // %
  levels: Record<Level, number>;
  judged: number;
}

const total = (values: (number | null)[]): number | null => {
  const known = values.filter((value): value is number => value !== null);
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) : null;
};

/** Part de ``part`` dans ``all``, sur les jours où les deux sont connus. */
function share(days: FollowDay[], part: (day: FollowDay) => number | null, all: (day: FollowDay) => number | null): number | null {
  const both = days.filter((day) => part(day) !== null && all(day) !== null);
  const whole = both.reduce((sum, day) => sum + all(day)!, 0);
  if (whole < 0.05) return null;
  return Math.max(0, Math.min(100, (100 * both.reduce((sum, day) => sum + part(day)!, 0)) / whole));
}

const sold = (day: FollowDay) => (day.production_kwh === null || day.sold_kwh === null ? null : day.production_kwh - day.sold_kwh);

/** Heures mesurées dont le prix n'est pas connu ; quelques-unes sur cent ne changent rien. */
export function unpricedOf(days: FollowDay[]): number {
  const hours = days.reduce((sum, day) => sum + day.hours, 0);
  const count = days.reduce((sum, day) => sum + Math.max(0, day.hours - day.hours_priced), 0);
  return count > hours / 100 ? count : 0;
}

export function groupOf(period: Period, start: string, days: FollowDay[], today: string): Group {
  const end = endOf(period, start);
  const hours = days.reduce((sum, day) => sum + day.hours, 0);
  const all = hours + days.reduce((sum, day) => sum + day.hours_missing, 0);
  const levels = { good: 0, fair: 0, poor: 0 };
  for (const day of days) if (day.level) levels[day.level] += 1;
  return {
    start,
    end,
    days,
    open: end >= today,
    // Juste après minuit, aucune heure n'est finie : la période commence, rien ne manque.
    state: hours === 0 && all === 0 && end >= today ? "full" : hours === 0 ? "missing" : all - hours > all / 100 ? "partial" : "full",
    hours,
    hours_all: all,
    unpriced: unpricedOf(days),
    saved: total(days.map((day) => day.saved_eur)),
    cost: total(days.map((day) => day.cost_eur)),
    autonomy: share(days, (day) => day.own_kwh, (day) => day.consumption_kwh),
    self_consumption: share(days, sold, (day) => day.production_kwh),
    levels,
    judged: levels.good + levels.fair + levels.poor,
  };
}

/** Toutes les périodes, de la première mesure à aujourd'hui, sans trou. */
export function groupsOf(rows: FollowDay[], period: Period, today: string): Group[] {
  if (rows.length === 0) return [];
  const by = new Map<string, FollowDay[]>();
  for (const row of rows) {
    const start = startOf(period, row.day);
    const own = by.get(start);
    if (own) own.push(row);
    else by.set(start, [row]);
  }
  return [...by].map(([start, days]) => groupOf(period, start, days, today));
}

/** Le jour suivi d'une vue à l'autre : celui de l'adresse, sinon hier, le dernier jour fini. Chaque
 * vue montre la période qui le contient. */
export const dayIn = (rows: FollowDay[], day: string | null, today: string): string => {
  const [first, last] = [rows[0].day, rows[rows.length - 1].day];
  const wanted = day ?? shiftDay(today, -1);
  return wanted < first ? first : wanted > last ? last : wanted;
};

/** Ce jour dans une autre période : même jour de la semaine, même quantième, même mois. */
export function carry(period: Period, start: string, day: string): string {
  if (period === "day") return start;
  if (period === "week") return shiftDay(start, Math.round((Date.parse(day) - Date.parse(startOf("week", day))) / 86_400_000));
  const month = period === "month" ? start.slice(0, 7) : `${start.slice(0, 4)}${day.slice(4, 7)}`;
  const end = endOf("month", `${month}-01`);
  const same = `${month}${day.slice(7)}`;
  return same > end ? end : same;
}

/** Première période de la fenêtre. Elle reste en place tant que la période choisie s'y voit ; sinon
 * elle glisse du minimum, et après un saut elle finit sur la période choisie. */
export function slide(from: number | null, chosen: number, size: number, count: number): number {
  const last = Math.max(0, count - size);
  const at = from ?? last;
  if (chosen >= at && chosen < at + size) return Math.min(at, last);
  if (chosen < at && at - chosen < size) return Math.max(0, chosen);
  return Math.max(0, Math.min(last, chosen - size + 1));
}

/** Prix net payé jusqu'à ``day`` compris ; ``null`` : jusqu'à maintenant et après. */
export const netPrice = (purchases: Purchase[], day: string | null): number =>
  purchases.filter((one) => day === null || one.day <= day).reduce((sum, one) => sum + (one.aid ? -one.amount_eur : one.amount_eur), 0);

/** Économies cumulées depuis la première mesure, du début à ``day`` compris. */
export const savedUntil = (rows: FollowDay[], day: string): number => rows.reduce((sum, row) => (row.day <= day ? sum + (row.saved_eur ?? 0) : sum), 0);

export type Payback =
  | { kind: "year"; year: number }
  | { kind: "done" } // déjà couvert
  | { kind: "wait"; from: string } // moins d'un an de mesures
  | { kind: "gaps" } // trop d'heures manquent dans la dernière année
  | { kind: "never" }; // à ce rythme, rien n'est économisé

/** Année où le prix sera couvert, au rythme des 365 derniers jours finis. */
export function paybackOf(rows: FollowDay[], price: number, today: string): Payback | null {
  if (price <= 0 || rows.length === 0) return null;
  const left = price - savedUntil(rows, today);
  if (left <= 0) return { kind: "done" };
  const first = shiftDay(today, -YEAR_DAYS);
  if (rows[0].day > first) return { kind: "wait", from: shiftDay(rows[0].day, YEAR_DAYS) };
  const year = rows.filter((row) => row.day >= first && row.day < today);
  const covered = (days: FollowDay[]) => days.reduce((sum, day) => sum + day.hours_priced, 0) / (24 * days.length || 1);
  const parts = Array.from({ length: 12 }, (_, index) => year.slice(Math.floor((index * year.length) / 12), Math.floor(((index + 1) * year.length) / 12)));
  if (covered(year) < COVERED || parts.some((days) => covered(days) < COVERED_MONTH)) return { kind: "gaps" };
  const rate = total(year.map((day) => day.saved_eur)) ?? 0;
  if (rate <= 0) return { kind: "never" };
  const days = (left / rate) * YEAR_DAYS;
  // Au-delà d'un siècle, une année n'aurait pas de sens.
  return days > 100 * YEAR_DAYS ? { kind: "never" } : { kind: "year", year: Number(shiftDay(today, Math.ceil(days)).slice(0, 4)) };
}

/** Écart habituel : la médiane des écarts, sans leur signe. ``null`` sans jour jugé. */
export function usualGap(days: FollowDay[], key: GapKey): number | null {
  const found = days.flatMap((day) => {
    const gap = day[`${key}_gap`];
    return gap === null ? [] : [Math.abs(gap)];
  }).sort((a, b) => a - b);
  if (found.length === 0) return null;
  const middle = found.length >> 1;
  return found.length % 2 ? found[middle] : (found[middle - 1] + found[middle]) / 2;
}

export interface ByConfidence {
  confidence: Level;
  levels: Record<Level, number>;
  judged: number;
}

/** Précision constatée des jours annoncés avec chaque confiance. Un jour d'avant ce suivi, dont la
 * confiance n'a pas été gardée, n'y est pas. Toujours trois lignes : rien ne bouge. */
export function byConfidence(days: FollowDay[]): ByConfidence[] {
  return LEVELS.map((confidence) => {
    const levels = { good: 0, fair: 0, poor: 0 };
    for (const day of days) if (day.confidence === confidence && day.level) levels[day.level] += 1;
    return { confidence, levels, judged: levels.good + levels.fair + levels.poor };
  });
}

/** Niveau d'un écart, avec les seuils du serveur (forecast_accuracy.py), comparés à l'écart tel
 * qu'on le lit : arrondi à l'unité. */
export const THRESHOLDS: Record<GapKey, [number, number]> = { production: [10, 20], consumption: [10, 20], battery: [5, 12] };
export function gapLevel(key: GapKey, gap: number): Level {
  const size = Math.floor(Math.round(Math.abs(gap) * 1000) / 1000 + 0.5);
  const [good, fair] = THRESHOLDS[key];
  return size <= good ? "good" : size <= fair ? "fair" : "poor";
}

/** Graduations et étendue de l'axe d'un critère : ses deux seuils. Un écart qui les dépasse de
 * beaucoup ajoute la sienne, à la place du premier seuil, trop près de zéro à cette échelle. */
export function gapAxis(key: GapKey, gaps: number[]): { rules: number[]; range: [number, number] } {
  const [good, fair] = THRESHOLDS[key];
  const [usual, signed] = [key === "battery" ? 15 : 30, key !== "battery"];
  const sized = signed ? gaps : gaps.map(Math.abs);
  const end = (size: number) => (size > usual ? Math.ceil(size / 10) * 10 : null);
  const [up, down] = [end(Math.max(0, ...sized)), end(Math.max(0, ...sized.map((gap) => -gap)))];
  const inner = up === null && down === null ? [good, fair] : [fair];
  return {
    rules: [...(down === null ? [] : [-down]), ...(signed ? inner.map((value) => -value).reverse() : []), ...inner, ...(up === null ? [] : [up])],
    range: [signed ? -(down ?? usual) : 0, up ?? usual],
  };
}

export interface Weighed {
  bad: number; // jours moyens ou faibles
  counts: Record<GapKey, number>; // leur critère principal
  unknown: number; // jours dont il n'a pas été gardé
  first: GapKey | null; // nettement en tête
}

/** En dessous, aucun critère n'est mis en avant : un ou deux jours ne font pas une tendance. */
export const TREND = 4;

/** Combien de fois chaque critère a donné la note d'un jour moyen ou faible. Le premier n'est nommé
 * que si les jours inconnus ne peuvent pas changer l'ordre. */
export function weigh(days: FollowDay[], keys: GapKey[]): Weighed {
  const bad = days.filter((day) => day.level !== null && day.level !== "good");
  const counts = { production: 0, consumption: 0, battery: 0 };
  for (const day of bad) if (day.worst && keys.includes(day.worst)) counts[day.worst] += 1;
  const unknown = bad.length - keys.reduce((sum, key) => sum + counts[key], 0);
  const [one, two] = [...keys].sort((a, b) => counts[b] - counts[a]);
  const leads = bad.length >= TREND && two !== undefined && counts[one] - counts[two] > unknown;
  return { bad: bad.length, counts, unknown, first: leads ? one : null };
}
