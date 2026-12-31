// Semaines, mois et années : un seul choix de période pour le Bilan et les fiches de Soleil, Batterie et
// Réseau. La liste va de la période en cours à la première dont des heures sont gardées.

import type { Language } from "../i18n/translate";
import { longDate } from "../plan/format";
import { capitalized } from "../plan/sky";
import { shiftDay, useApi } from "./data";

export type Period = "week" | "month" | "year";

/** Semaine (du lundi au dimanche), mois ou année du calendrier autour de ``day``. */
export function periodStart(period: Period, day: string): string {
  if (period === "week") return shiftDay(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
  return period === "month" ? `${day.slice(0, 7)}-01` : `${day.slice(0, 4)}-01-01`;
}

export function shiftPeriod(period: Period, start: string, count: number): string {
  if (period === "week") return shiftDay(start, 7 * count);
  const [year, month] = start.split("-").map(Number);
  return new Date(period === "month" ? Date.UTC(year, month - 1 + count, 1) : Date.UTC(year + count, 0, 1)).toISOString().slice(0, 10);
}

export function periodName(period: Period, start: string, language: Language): string {
  if (period === "year") return start.slice(0, 4);
  if (period === "week") {
    const [from, to] = [start, shiftDay(start, 6)].map((day) => new Date(`${day}T12:00:00`));
    return new Intl.DateTimeFormat(language, { day: "numeric", month: "short", year: "numeric" }).formatRange(from, to);
  }
  return capitalized(new Date(`${start}T12:00:00`).toLocaleDateString(language, { month: "long", year: "numeric" }));
}

/** De la plus récente à la plus ancienne ; celle affichée y est toujours. */
export function periodsOf(period: Period, first: string, shown: string, current: string): string[] {
  const oldest = first < shown ? first : shown;
  const found: string[] = [];
  for (let value = shown > current ? shown : current; value >= oldest && found.length < 1200; value = shiftPeriod(period, value, -1)) found.push(value);
  return found;
}

/** Premier mois gardé, lu à part du bilan : la liste est entière sans attendre les mesures. */
export function useFirstDay(): string | null {
  return useApi<{ since: string | null }>("api/history/first", 60 * 60_000).data?.since ?? null;
}

/** Première période consultable ; celle affichée tant qu'elle n'est pas connue. */
export function useFirstPeriod(period: Period, shown: string): string {
  const since = useFirstDay();
  return since ? periodStart(period, since) : shown;
}

/** « Mercredi 10 juin », avec l'année dès qu'elle n'est pas celle en cours. */
export function dayName(day: string, today: string, language: Language): string {
  const name = capitalized(longDate(day, language));
  if (day.slice(0, 4) === today.slice(0, 4)) return name;
  return capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
}
