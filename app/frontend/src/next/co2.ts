// CO₂ des achats au réseau : sa valeur, et ce qu'elle vaut. Une intensité inconnue se dit ; elle ne
// donne jamais zéro.

import { kwh } from "../plan/format";
import type { Balance } from "./data";

type T = (key: string, params?: Record<string, string | number>) => string;

/** « 340 g », « 1,2 kg ». */
export function co2Text(kg: number): string {
  return kg < 0.9995 ? `${kwh(kg * 1000, 0)} g` : `${kwh(kg, kg < 100 ? 1 : 0)} kg`;
}

/** Ligne du bilan ; aucune pour une maison dont rien ne donne l'intensité du réseau. */
export function co2Fact(balance: Balance, followed: boolean | undefined, t: T): { label: string; value: string; help: string } | null {
  const label = t("next.co2.label");
  if (balance.co2_kg == null) return followed && balance.hours > 0 ? { label, value: "—", help: t("next.co2.unavailable") } : null;
  const [known, estimated] = [balance.co2_hours ?? 0, balance.co2_hours_estimated ?? 0];
  const help = [
    known < balance.hours && t("next.co2.partial", { count: known, total: balance.hours }),
    estimated > 0 ? t("next.co2.estimated", { count: estimated }) : t("next.co2.measured"),
  ].filter(Boolean);
  return { label, value: co2Text(balance.co2_kg), help: help.join(", ") };
}
