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

/** Parts arrondies dont la somme redonne le total arrondi : 3,4 + 3,1 + 0,4 + 0,2 se lisait sous
 * 7,0. Les plus forts restes reçoivent les dixièmes qui manquent ; les valeurs exactes ne changent
 * pas. */
export function roundedParts(values: number[], total: number, digits: number): number[] {
  const scale = 10 ** digits;
  const sum = values.reduce((all, value) => all + value, 0);
  if (sum <= 0) return values.map(() => 0);
  const exact = values.map((value) => (value / sum) * Math.round(total * scale));
  const found = exact.map(Math.floor);
  const missing = Math.round(total * scale) - found.reduce((all, value) => all + value, 0);
  const order = exact.map((_, index) => index).sort((a, b) => exact[b] - found[b] - (exact[a] - found[a]));
  for (const index of order.slice(0, missing)) found[index] += 1;
  return found.map((value) => value / scale);
}

/** Un jour en peu de mots : « 17 nov. », avec l'année quand ce n'est pas celle-ci. */
export function shortDay(day: string, language: string): string {
  const year = day.slice(0, 4) !== String(new Date().getFullYear());
  return new Date(`${day}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "short", year: year ? "numeric" : undefined });
}
