import { shownAmount } from "../i18n/money";
import type { Balance, DayReport } from "./data";

/** Ce que vaut un coût : mesuré jusqu'ici, prévu en partie, définitif, ou mesuré avec des trous. */
export type CostState = "so_far" | "expected" | "final" | "final_period" | "partial";

export const complete = (balance: Balance) => balance.hours_missing === 0 && balance.hours_priced === balance.hours;

export function dayCostState(report: DayReport): CostState {
  if (report.when === "past") return complete(report.balance) ? "final" : "partial";
  if (report.basis !== "measured") return "expected";
  return complete(report.balance) ? "so_far" : "partial";
}

/** Économie écrite à côté des deux coûts : leur différence telle qu'on la lit, au centime, et sa
 * part du coût de référence affiché. « 2,22 € au lieu de 2,24 € » dit 0,02 €, même si l'écart
 * exact arrondi donne 0,03 €. Négative : un surcoût. */
export function shownSaving(cost: number, reference: number): { amount: number; percent: number | null } {
  const [paid, without] = [shownAmount(cost), shownAmount(reference)];
  const amount = shownAmount(without - paid);
  return { amount, percent: without >= 0.01 ? (Math.abs(amount) / without) * 100 : null };
}

/** Achat pour la batterie qui explique à lui seul un surcoût, sinon ``null`` : sans lui, le jour ne
 * coûterait pas plus que sans soleil ni batterie. Rien n'est conclu si des heures manquent. */
export function chargeBehind(extra: number, balance: Balance, costs: DayReport["costs"]): number | null {
  const paid = costs?.battery_eur ?? 0;
  return extra >= 0.005 && paid >= 0.005 && extra <= paid + 0.005 && complete(balance) ? paid : null;
}
