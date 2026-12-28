// Les vrais problèmes, réunis en une ligne sous Maintenant et détaillés à droite. Une action à faire
// ou proposée (départ, charge complète, annulation à défaire) est dans « À venir », et là
// seulement ; la mise en route et les nouvelles versions sont dans Réglages.

import { wholeHour } from "../plan/format";
import type { DayView } from "../plan/types";
import type { StatusLevel } from "../nav/status";
import type { Language } from "../i18n/translate";
import type { DeviceSummary } from "./data";
import type { NextRoute } from "./routes";

type T = (key: string, params?: Record<string, string | number>) => string;

export interface AlertItem {
  id: string;
  tone: "warning" | "info";
  text: string;
  route?: NextRoute; // où le régler
}

export function alertsOf({
  view,
  stale,
  devices,
  status,
  language,
  t,
}: {
  view: DayView | undefined;
  stale: boolean;
  devices: DeviceSummary[] | undefined;
  status: StatusLevel | null;
  language: Language;
  t: T;
}): AlertItem[] {
  const items: AlertItem[] = [];
  if (stale) items.push({ id: "stale", tone: "warning", text: t("today.stale") });
  if (status === "blocking" || status === "degraded") {
    items.push({ id: "status", tone: "warning", text: t(`nav.status_${status}`), route: { view: "settings", page: "status" } });
  }
  for (const device of devices ?? []) {
    if (device.alert) {
      items.push({
        id: `device-${device.key}`,
        tone: "warning",
        text: t("next.alert.unusual", { device: device.name }),
        route: { view: "devices", device: device.key, tab: "check" },
      });
    }
  }
  if (view) {
    for (const [index, notice] of view.notices.entries()) {
      if (notice.info) continue; // une tâche reportée n'est pas un problème : elle se lit dans Journée
      items.push({ id: `notice-${notice.code}-${index}`, tone: "warning", text: notice.text });
    }
    if (view.discarded_hours?.length) {
      items.push({
        id: "discarded",
        tone: "warning",
        text: t("plan.discarded", { hours: view.discarded_hours.map((hour) => wholeHour(hour, language)).join(", ") }),
        route: { view: "settings", page: "data" },
      });
    }
    if (view.history_pending) {
      items.push({ id: "provisional", tone: "info", text: t("plan.provisional", { count: view.history_pending }) });
    }
  }
  return items;
}
