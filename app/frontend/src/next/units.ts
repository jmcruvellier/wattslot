// Une énergie à lire : « 3,8 kWh », un tiret quand elle n'est pas connue. Une petite valeur
// garde deux décimales, ou se dit « < 0,01 kWh » : « 0,0 kWh » ferait croire à zéro.

import { kwh } from "../plan/format";

export function energyText(value: number | null | undefined, digits = 1): string {
  if (value == null) return "—";
  const size = Math.abs(value);
  if (size >= 0.0001 && size < 0.005) return `< ${kwh(0.01)} kWh`;
  return `${kwh(value, size > 0 && size < 0.05 ? Math.max(2, digits) : digits)} kWh`;
}
