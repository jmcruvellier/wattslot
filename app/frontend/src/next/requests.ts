// Les demandes de l'utilisateur, telles que les écrans de Planning les montrent : chacune est
// reconnue à son identifiant, jamais au nom ni au numéro de son cycle, qui change quand une autre
// demande du même appareil est annulée.

import { useEffect } from "react";

import type { Language } from "../i18n/translate";
import { hour } from "../plan/format";
import type { DayView } from "../plan/types";
import type { RequestDevice } from "../start/RequestForm";
import type { UserRequest } from "../start/RequestsSection";
import { REQUESTS_EVENT } from "../start/pendingLatest";
import { shiftDay, useApi } from "./data";

export type { RequestDevice, UserRequest };

type T = (key: string, params?: Record<string, string | number>) => string;

const PREFIX = "app-"; // UID_PREFIX du serveur

export const uidOf = (request: { id: number }): string => `${PREFIX}${request.id}`;

/** Demandes et appareils qu'on peut demander, relus quand une demande change. */
export function useRequests() {
  const requests = useApi<UserRequest[]>("api/requests");
  const devices = useApi<RequestDevice[]>("api/requests/devices", 5 * 60_000);
  const { reload } = requests;
  useEffect(() => {
    window.addEventListener(REQUESTS_EVENT, reload);
    return () => window.removeEventListener(REQUESTS_EVENT, reload);
  }, [reload]);
  return {
    requests: Array.isArray(requests.data) ? requests.data : undefined,
    devices: Array.isArray(devices.data) ? devices.data : undefined,
    failed: requests.error !== null || (devices.error !== null && devices.data === undefined),
    reload,
  };
}

/** Planification annulée pour aujourd'hui, avec sa demande si elle est connue. */
export interface Off {
  device: string; // identité du cycle, au moment de l'annulation
  request: string | null;
}

export const offOf = (view: DayView | undefined): Off[] =>
  view?.timeline.cancellations?.map((item) => ({ device: item.device, request: item.request ?? null })) ??
  (view?.timeline.cancelled ?? []).map((device) => ({ device, request: null }));

/** Demandes qui attendent encore leur départ : ni lancées, ni vues dans les mesures du jour. */
export function pending(requests: UserRequest[], view: DayView | undefined): UserRequest[] {
  const started = new Set((view?.timeline.statuses ?? []).filter((item) => item.actual_start_min !== null).map((item) => item.device));
  return requests.filter((item) => item.status === "open" && !item.launched_on && !item.declared && !(item.cycle && started.has(item.cycle)));
}

/** Demandes d'un jour sans bloc sur sa frise. Aujourd'hui, aussi celles qui ne sont d'aucun jour. */
export function unplaced(requests: UserRequest[], view: DayView, today: string): UserRequest[] {
  const drawn = new Set(view.timeline.rows.flatMap((row) => row.planned.map((bar) => bar.request)));
  const off = new Set(offOf(view).map((item) => item.request));
  return pending(requests, view)
    .filter((item) => (item.planned_day ?? today) === view.day && !(view.day === today && item.cycle) && !drawn.has(uidOf(item)) && !off.has(uidOf(item)))
    .sort((a, b) => a.id - b.id);
}

export const notComputed = (request: UserRequest, view: DayView | undefined): boolean =>
  view?.computed_at != null && new Date(request.created_at) > new Date(view.computed_at);

/** Demandes closes qu'aucun cycle mesuré ne montre déjà : annulées, ou dites terminées sans mesure. */
export function closedAlone(requests: UserRequest[], device: string, starts: string[], dayOf: (moment: Date) => string): UserRequest[] {
  return requests.filter((item) => {
    if (item.device !== device || item.status === "open") return false;
    if (item.status === "cancelled") return true;
    return !starts.some((start) => {
      const at = new Date(start);
      if (item.launched_on) return dayOf(at) === item.launched_on;
      return at >= new Date(item.created_at) && item.closed_at !== null && at <= new Date(item.closed_at);
    });
  });
}

/** « aujourd'hui », « demain », « jeudi 31 décembre ». */
export function dayText(day: string, today: string, language: Language, t: T): string {
  if (day <= today) return t("next.asked.today");
  if (day === shiftDay(today, 1)) return t("next.tomorrow_lower");
  return new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long" });
}

/** Ce qui a été demandé : le jour, et l'heure limite. */
export function wish(request: Pick<UserRequest, "latest" | "flexible" | "finish_hour">, today: string, language: Language, t: T, form: "for" | "past" = "past"): string {
  const day = request.latest ? dayText(request.latest.slice(0, 10), today, language, t) : "";
  const when = !request.latest ? "asap" : request.flexible ? "by" : "on";
  const said = t(`next.asked.${form}_${when}`, { day });
  return request.finish_hour == null ? said : `${said}, ${t("requests.state_finish", { hour: hour(request.finish_hour, language) })}`;
}
