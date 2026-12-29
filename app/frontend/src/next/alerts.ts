// Avertissements du plan d'un jour, dits dans Journée : ceux du calcul, heure écartée des courbes,
// plan encore provisoire. Maintenant n'en montre aucun. Le reste a déjà sa place : problèmes
// techniques dans Réglages › État (et leur nombre sur Réglages), cycle inhabituel sur Appareils,
// lecture impossible dans l'en-tête, actions proposées dans « À venir ».

import { wholeHour } from "../plan/format";
import type { DayView, Notice } from "../plan/types";
import type { Language } from "../i18n/translate";
import type { NextRoute } from "./routes";

type T = (key: string, params?: Record<string, string | number>) => string;

export interface PlanAlert extends Notice {
  route?: NextRoute; // où le régler
}

export function planAlerts(view: DayView | undefined, language: Language, t: T): PlanAlert[] {
  if (!view) return [];
  const items: PlanAlert[] = [...view.notices];
  if (view.discarded_hours?.length) {
    items.push({
      code: "discarded",
      info: false,
      text: t("plan.discarded", { hours: view.discarded_hours.map((hour) => wholeHour(hour, language)).join(", ") }),
      route: { view: "settings", page: "data" },
    });
  }
  if (view.history_pending) items.push({ code: "provisional", info: true, text: t("plan.provisional", { count: view.history_pending }) });
  return items;
}
