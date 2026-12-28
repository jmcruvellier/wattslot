import { connectionErrorParams } from "../connection/service";
import type { Language } from "../i18n/translate";
import { longDate } from "../plan/format";
import { formatDate, formatNumber } from "./format";
import type { Problem } from "./ProblemsSection";

type T = (key: string, params?: Record<string, string | number>) => string;

const RESOURCE_CODES = new Set(["disk_low", "backup_space", "memory_high", "memory_heavy"]);

// Message d'un problème ; les anomalies de configuration et du tableau Énergie reprennent les
// textes de leur écran.
export function problemMessage(problem: Problem, language: Language, t: T): string {
  const { issue, ...params } = problem.params;
  if (problem.code === "configuration_issue") return t(`configuration.issue.${issue}`, params);
  if (problem.code === "energy_dashboard_issue") {
    return t("problems.code.energy_dashboard_issue", {
      device: params.device,
      issue: t(`issue.${issue}`, params),
    });
  }
  if (problem.code === "impossible_data" || problem.code === "impossible_data_unknown") {
    // Saut de compteur (lot 7.3) : dates, heures et énergies dans la langue de l'interface.
    const hour = (value: string) => t("problems.hour", { hour: value });
    return t(`problems.code.${problem.code}`, {
      ...params,
      day: longDate(params.day, language),
      hour: hour(params.hour),
      kwh: formatNumber(language, Number(params.kwh), 0),
      limit: formatNumber(language, Number(params.limit), 1),
      ...(problem.code === "impossible_data" && {
        when: longDate(params.when, language),
        when_hour: hour(params.when_hour),
        source_kwh: formatNumber(language, Number(params.source_kwh), 0),
        until: longDate(params.until, language),
      }),
    });
  }
  if (problem.code === "statistic_stale") {
    // Statistique externe qui ne publie plus : date de la dernière heure reçue.
    return t("problems.code.statistic_stale", {
      ...params,
      since: formatDate(language, params.since ?? null),
    });
  }
  if (RESOURCE_CODES.has(problem.code)) {
    // Ressources : nombres bruts du serveur (Go, Mo, %), écrits dans la langue de l'interface.
    const number = (value: string | undefined, digits: number) =>
      value ? formatNumber(language, Number(value), digits) : "";
    return t(`problems.code.${problem.code}`, {
      ...params,
      free: number(params.free, 1),
      needed: number(params.needed, 1),
      used: number(params.used, 0),
    });
  }
  return t(`problems.code.${problem.code}`, {
    ...connectionErrorParams(t, params),
    role: params.role ? t(`role.${params.role}`) : "",
    component: params.component ? t(`problems.component.${params.component}`) : "",
  });
}
