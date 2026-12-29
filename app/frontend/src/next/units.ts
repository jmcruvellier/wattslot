// Une énergie à lire : « 3,8 kWh », un tiret quand elle n'est pas connue. Une petite valeur
// garde deux décimales, ou se dit « < 0,01 kWh » : « 0,0 kWh » ferait croire à zéro.

import { kwh } from "../plan/format";

export function energyText(value: number | null | undefined, digits = 1): string {
  if (value == null) return "—";
  const size = Math.abs(value);
  if (size >= 0.0001 && size < 0.005) return `< ${kwh(0.01)} kWh`;
  return `${kwh(value, size > 0 && size < 0.05 ? Math.max(2, digits) : digits)} kWh`;
}

/** Coût d'un cycle ou d'un appareil. Sous le centime, dit comme tel : deux cycles à 0,006 € se
 * lisaient « 0,01 € » chacun, et 0,01 € ensemble. */
export function costText(money: (value: number, options?: { digits?: number }) => string, value: number): string {
  return value > 0 && value < 0.01 ? `< ${money(0.01, { digits: 2 })}` : money(value, { digits: 2 });
}

/** Un jour en peu de mots : « 17 nov. », avec l'année quand ce n'est pas celle-ci. */
export function shortDay(day: string, language: string): string {
  const year = day.slice(0, 4) !== String(new Date().getFullYear());
  return new Date(`${day}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "short", year: year ? "numeric" : undefined });
}
