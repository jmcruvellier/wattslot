// Mois et années : un seul choix de période pour le Bilan et les fiches de Soleil, Batterie et
// Réseau. La liste va de la période en cours à la première dont des heures sont gardées.

import { useState } from "react";

import type { Language } from "../i18n/translate";
import { longDate } from "../plan/format";
import { capitalized } from "../plan/sky";
import type { PeriodReport } from "./data";

export type Period = "month" | "year";

/** Mois ou année du calendrier autour de ``day``. */
export function periodStart(period: Period, day: string): string {
  return period === "month" ? `${day.slice(0, 7)}-01` : `${day.slice(0, 4)}-01-01`;
}

export function shiftPeriod(period: Period, start: string, count: number): string {
  const [year, month] = start.split("-").map(Number);
  return new Date(period === "month" ? Date.UTC(year, month - 1 + count, 1) : Date.UTC(year + count, 0, 1)).toISOString().slice(0, 10);
}

export function periodName(period: Period, start: string, language: Language): string {
  if (period === "year") return start.slice(0, 4);
  return capitalized(new Date(`${start}T12:00:00`).toLocaleDateString(language, { month: "long", year: "numeric" }));
}

/** De la plus récente à la plus ancienne ; celle affichée y est toujours. */
export function periodsOf(period: Period, first: string, shown: string, current: string): string[] {
  const oldest = first < shown ? first : shown;
  const found: string[] = [];
  for (let value = shown > current ? shown : current; value >= oldest && found.length < 1200; value = shiftPeriod(period, value, -1)) found.push(value);
  return found;
}

/** Première période consultable. Gardée pendant la lecture d'une autre période : la liste se
 * vidait, et la flèche s'éteignait, le temps de la réponse. */
export function useFirstPeriod(period: Period, report: PeriodReport | undefined, shown: string): string {
  const [known, setKnown] = useState<string | null>(null);
  const since = report?.since ?? null;
  if (since !== null && since !== known) setKnown(since);
  const from = since ?? known;
  return from ? periodStart(period, from) : shown;
}

/** « Mercredi 10 juin », avec l'année dès qu'elle n'est pas celle en cours. */
export function dayName(day: string, today: string, language: Language): string {
  const name = capitalized(longDate(day, language));
  if (day.slice(0, 4) === today.slice(0, 4)) return name;
  return capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
}
