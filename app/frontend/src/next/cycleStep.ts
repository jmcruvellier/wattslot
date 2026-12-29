// Où en est un cycle ou une demande, un jour donné : la même réponse dans son détail et dans la
// liste « Demandes » du jour.

import type { Language } from "../i18n/translate";
import { homeDay } from "../i18n/homeTime";
import { clock, power, time as timeOf } from "../plan/format";
import type { DayView } from "../plan/types";
import { dayText, notComputed, offOf, uidOf, type Off, type UserRequest } from "./requests";

export type Step = "planned" | "late" | "confirmed" | "running" | "waiting" | "done" | "off" | "unplaced" | "later" | "dated" | "closed" | "gone";

type T = (key: string, params?: Record<string, string | number>) => string;

export interface Where {
  cycle: string; // identité du cycle, telle qu'à l'ouverture
  uid: string | null; // la demande, si elle est connue
  day: string;
  today: string;
  minute: number;
  plan: DayView | undefined; // vue de ``day``
  current: DayView | undefined; // vue d'aujourd'hui
  requests: UserRequest[] | undefined;
  off: Off | null; // annulée pour aujourd'hui
}

/** Blocs prévus d'une vue, avec l'identité de leur cycle. */
export const barsOf = (plan: DayView | undefined) =>
  plan?.timeline.rows.flatMap((row) => row.planned.filter((bar) => !bar.carried).map((bar) => ({ row, bar, id: bar.cycle ?? row.device }))) ?? [];

export function readStep({ cycle, uid, day, today, minute, plan, requests, off }: Where) {
  const asked = uid ? requests?.find((item) => uidOf(item) === uid) : undefined;
  const bars = barsOf(plan);
  // Le nom ne désigne le cycle que si aucune demande ne le dit : deux lessives portent le même.
  const placed = bars.find((item) => (uid ? item.bar.request === uid : item.id === cycle)) ?? (uid && !asked ? bars.find((item) => item.id === cycle && !item.bar.request) : undefined);
  const request = asked ?? (placed?.bar.request ? requests?.find((item) => uidOf(item) === placed.bar.request) : undefined);
  const known = placed?.id ?? off?.device ?? request?.cycle ?? (request ? null : cycle); // aucun : pas encore placée
  const status = day === today && known ? plan?.timeline.statuses.find((item) => item.device === known) : undefined;
  const said = plan?.confirmed_starts?.find((item) => (uid && item.request ? item.request === uid : item.device === known));
  const from = status?.actual_start_min ?? null;
  const measured = from === null ? undefined : placed?.row.actual.find((item) => Math.abs(item.start_hour * 60 - from) < 1);
  const step = ((): Step => {
    if (request && request.status !== "open") return "closed";
    if (off) return "off";
    if (status && from !== null) return status.waiting && status.still_w == null ? "waiting" : status.running ? "running" : "done";
    if (request?.launched_on || placed?.bar.launched) return "running";
    if (said) return "confirmed";
    if (placed) return day < today ? "gone" : day > today ? "later" : placed.bar.start_hour * 60 < minute ? "late" : "planned";
    if (request) return day > today ? "dated" : "unplaced";
    return "gone";
  })();
  return { step, bars, placed, request, known, status, said, from, measured };
}

export type Reading = ReturnType<typeof readStep>;

/** L'état en quelques mots. ``dated`` : le jour affiché est déjà dit au-dessus. */
export function stepText(reading: Reading, { day, today, minute, current }: Pick<Where, "day" | "today" | "minute" | "current">, language: Language, t: T, dated = false): string {
  const { step, placed, request, status, said, from, measured } = reading;
  const time = (at: number) => clock((at * 60) % 1440, language);
  const span = placed && { start: time(placed.bar.start_hour), end: time(placed.bar.end_hour) };
  const due = placed && from !== null ? from / 60 + placed.bar.end_hour - placed.bar.start_hour : null;
  const done = () => (measured ? t("next.asked.done_span", { start: time(measured.start_hour), end: time(measured.end_hour) }) : t("next.row.done"));
  switch (step) {
    case "planned":
      return t("next.asked.planned", span!);
    case "later":
      return dated ? t("next.asked.planned", span!) : t("next.asked.planned_day", { day: dayText(day, today, language, t), ...span! });
    case "late":
      return t("next.asked.late", { time: span!.start });
    case "confirmed":
      return t("starts.state_at", { time: clock(said!.at_min, language) });
    case "running":
      return status?.still_w != null
        ? `${t("next.row.running")}, ${t("starts.still", { power: power(status.still_w) })}`
        : due !== null && due * 60 > minute
          ? t("next.asked.running_until", { time: time(due) })
          : t("next.row.running");
    case "waiting":
      return t("next.asked.end_unsure");
    case "done":
      return done();
    case "off":
      return t("next.asked.off");
    case "dated":
      return dated ? t("next.asked.unplaced") : t("requests.planned_on", { day: dayText(day, today, language, t) });
    case "unplaced":
      return t(request && notComputed(request, current) ? "requests.not_computed" : "next.asked.unplaced");
    case "closed":
      if (request?.status === "done") return done();
      return request?.closed_at && homeDay(new Date(request.closed_at)) === day ? t("next.asked.cancelled_at", { time: timeOf(request.closed_at, language) }) : t("next.asked.cancelled");
    case "gone":
      return t("next.asked.gone");
  }
}

/** Une ligne de la liste d'un jour : la demande, ou le cycle qui n'en a pas de connue. */
export interface Asked {
  id: string;
  cycle: string;
  uid: string | null;
  off: Off | null;
}

/** Jour où une demande se lit : celui où elle a tourné ou été close, sinon celui où elle est prévue. */
export function dayOfRequest(request: UserRequest, today: string): string {
  if (request.launched_on) return request.launched_on;
  if (request.status !== "open") return homeDay(new Date(request.closed_at ?? request.created_at));
  return request.planned_day && request.planned_day > today ? request.planned_day : today;
}

/** Les demandes d'un jour, chacune une seule fois. Un cycle régulier placé ce jour-là en est une. */
export function askedOn(day: string, today: string, plan: DayView | undefined, requests: UserRequest[], nameOf: (key: string) => string): Asked[] {
  const found = new Map<string, Asked>();
  for (const item of day === today ? offOf(plan) : []) found.set(item.request ?? item.device, { id: item.request ?? item.device, cycle: item.device, uid: item.request, off: item });
  const bars = barsOf(plan).filter((item) => item.bar.request);
  const drawn = new Map(bars.map((item) => [item.bar.request!, item.id]));
  for (const item of requests) {
    const uid = uidOf(item);
    if (found.has(uid) && item.status === "open") continue;
    const here = dayOfRequest(item, today) === day || (item.status === "open" && !item.launched_on && drawn.has(uid));
    if (here) found.set(uid, { id: uid, cycle: drawn.get(uid) ?? item.cycle ?? nameOf(item.device), uid, off: null });
    else found.delete(uid);
  }
  const known = new Set(requests.map(uidOf));
  for (const [uid, cycle] of day >= today ? drawn : []) if (!known.has(uid) && !found.has(uid)) found.set(uid, { id: uid, cycle, uid, off: null });
  return [...found.values()];
}
