import type { Balance, DayReport } from "./data";

/** Ce que vaut un coût : mesuré jusqu'ici, prévu en partie, définitif, ou mesuré avec des trous. */
export type CostState = "so_far" | "expected" | "final" | "final_period" | "partial";

export const complete = (balance: Balance) => balance.hours_missing === 0 && balance.hours_priced === balance.hours;

export function dayCostState(report: DayReport): CostState {
  if (report.when === "past") return complete(report.balance) ? "final" : "partial";
  if (report.basis !== "measured") return "expected";
  return complete(report.balance) ? "so_far" : "partial";
}

/** Achat pour la batterie qui explique à lui seul un surcoût, sinon ``null`` : sans lui, le jour ne
 * coûterait pas plus que sans soleil ni batterie. Rien n'est conclu si des heures manquent. */
export function chargeBehind(extra: number, balance: Balance, costs: DayReport["costs"]): number | null {
  const paid = costs?.battery_eur ?? 0;
  return extra >= 0.005 && paid >= 0.005 && extra <= paid + 0.005 && complete(balance) ? paid : null;
}
