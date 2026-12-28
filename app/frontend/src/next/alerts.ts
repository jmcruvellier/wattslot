// Ce qui touche directement le plan du jour, dit en toutes lettres sous Maintenant et dans Journée :
// avertissements du calcul, heure écartée des courbes, plan encore provisoire. Le reste a déjà sa
// place : problèmes techniques dans Réglages › État (et leur nombre sur Réglages), cycle inhabituel
// sur Appareils, lecture impossible dans l'en-tête, actions proposées dans « À venir ».

import type { Problem } from "../diagnostic/ProblemsSection";
import { problemMessage } from "../diagnostic/problemMessage";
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

// Un problème « Bloque le plan » arrête le calcul ; ces deux autres le faussent dès maintenant.
const PLAN_CODES = new Set(["plan_stale", "battery_not_counted"]);

/** Problèmes connus qui arrêtent ou faussent le plan : dits aussi sous Maintenant, avec leur texte
 * exact et l'accès à Réglages › État. Les autres se comptent sur Réglages, sans autre bandeau. */
export function planProblems(problems: Problem[], language: Language, t: T): PlanAlert[] {
  return problems
    .filter((problem) => problem.severity === "blocking" || PLAN_CODES.has(problem.code))
    .map((problem) => ({ code: problem.code, info: false, text: problemMessage(problem, language, t), route: { view: "settings", page: "status" } }));
}
