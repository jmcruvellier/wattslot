// Ce qui demande un regard, réuni en une ligne sous Maintenant et détaillé à droite : tout ce que
// l'ancien écran Aujourd'hui montrait en encadrés séparés, plus les cycles inhabituels.

import { restoreTask } from "../plan/cancelled";
import { withdrawLaunched } from "../plan/declared";
import { wholeHour } from "../plan/format";
import { tonight } from "../plan/fullCharge";
import type { DayView, FullChargeOption } from "../plan/types";
import type { StatusLevel } from "../nav/status";
import type { UpdateState } from "../nav/updates";
import type { Language } from "../i18n/translate";
import type { DeviceSummary } from "./data";
import type { NextRoute } from "./routes";

type T = (key: string, params?: Record<string, string | number>) => string;

export interface AlertItem {
  id: string;
  tone: "warning" | "info";
  text: string;
  route?: NextRoute; // où le régler
  action?: { label: string; run: () => Promise<unknown> };
  charge?: FullChargeOption; // carte de la charge complète
}

export function alertsOf({
  view,
  stale,
  devices,
  status,
  update,
  steps,
  language,
  t,
}: {
  view: DayView | undefined;
  stale: boolean;
  devices: DeviceSummary[] | undefined;
  status: StatusLevel | null;
  update: UpdateState;
  steps: number; // étapes de la mise en route encore à faire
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
    const charge = view.full_charge_programmed ?? tonight(view.full_charge, view.day);
    if (charge) items.push({ id: "charge", tone: "info", text: t("today.full_charge.eyebrow"), charge });
    for (const [index, notice] of view.notices.entries()) {
      items.push({ id: `notice-${notice.code}-${index}`, tone: notice.info ? "info" : "warning", text: notice.text });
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
    for (const device of view.declared_launches ?? []) {
      items.push({
        id: `launched-${device}`,
        tone: "info",
        text: t("today.next.declared", { device }),
        action: { label: t("today.next.undo"), run: () => withdrawLaunched(device) },
      });
    }
    for (const device of view.timeline.cancelled ?? []) {
      items.push({
        id: `cancelled-${device}`,
        tone: "info",
        text: t("next.alert.cancelled", { device }),
        action: { label: t("next.alert.restore"), run: () => restoreTask(device) },
      });
    }
  }
  if (steps > 0) {
    items.push({ id: "setup", tone: "info", text: t("next.alert.setup", { count: steps }), route: { view: "settings", page: "status" } });
  }
  if (update.status === "available") {
    items.push({
      id: "update",
      tone: "info",
      text: t("updates.available", { version: update.latest.version }),
      route: { view: "settings", page: "status" },
    });
  }
  return items;
}
