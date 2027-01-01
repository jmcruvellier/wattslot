// Les trois critères de fiabilité, dans l'ordre de tous les écrans, et les couleurs de leurs niveaux.

import type { FollowData, GapKey, Level } from "./followDays";

export const LEVEL_COLOR: Record<Level, string> = { good: "var(--ok)", fair: "var(--warning)", poor: "var(--danger)" };

export interface Criterion {
  key: GapKey;
  label: string;
}

export function criteriaOf(data: Pick<FollowData, "solar" | "battery">, t: (key: string) => string): Criterion[] {
  return [
    ...(data.solar ? [{ key: "production" as const, label: t("next.follow.gap.sun") }] : []),
    { key: "consumption" as const, label: t("next.follow.gap.house") },
    ...(data.battery ? [{ key: "battery" as const, label: t("next.battery") }] : []),
  ];
}
