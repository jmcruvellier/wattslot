// Une énergie à lire : « 3,8 kWh », un tiret quand elle n'est pas connue.

import { kwh } from "../plan/format";

export function energyText(value: number | null | undefined, digits = 1): string {
  return value == null ? "—" : `${kwh(value, digits)} kWh`;
}

/** Écart entre deux énergies telles qu'on les lit : 12,4 et 5,5 donnent 6,9, même si l'écart exact
 * vaut 6,82. Comme pour les coûts (``shownSaving``). */
export function shownGap(measured: number, forecast: number, digits = 1): number {
  const scale = 10 ** digits;
  return (Math.round(measured * scale) - Math.round(forecast * scale)) / scale;
}

/** Un jour en peu de mots : « 17 nov. », avec l'année quand ce n'est pas celle-ci. */
export function shortDay(day: string, language: string): string {
  const year = day.slice(0, 4) !== String(new Date().getFullYear());
  return new Date(`${day}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "short", year: year ? "numeric" : undefined });
}
