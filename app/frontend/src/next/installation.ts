// Soleil, batterie et réseau : la valeur du moment de l'ensemble, et celle de chaque installation.
// L'une ne remplace jamais l'autre : une installation sans mesure propre reste sans valeur.

import type { HomeDevice } from "../home/types";
import type { Language } from "../i18n/translate";
import { percentText, power, time } from "../plan/format";
import type { Now } from "../plan/types";
import type { House } from "./home";
import { readingNote, watts, type LiveNow, type Reading } from "./instant";
import { houseSoc } from "./model";
import type { Which } from "./panel";

type T = (key: string, params?: Record<string, string | number>) => string;

export type Source = Exclude<Which, "home">;
const KINDS: Record<Source, string> = { sun: "SolarInstallation", battery: "Battery", grid: "GridConnection" };
export const SOURCES = Object.keys(KINDS) as Source[];

/** Fiche de l'ensemble de plusieurs installations, dans l'adresse (« @sun »). */
export const groupKey = (which: Source) => `@${which}`;
export const groupOf = (key: string | null): Source | null => SOURCES.find((which) => groupKey(which) === key) ?? null;

/** Pourquoi il n'y a pas de valeur : mesures trop anciennes, ou aucune. Jamais « au repos ». */
export function unread(now: Now | null | undefined, language: Language, t: T): string {
  return now?.last_at ? t("next.no_reading_since", { time: time(now.last_at, language) }) : t("next.no_reading");
}

export const sourceOf = (device: HomeDevice): Source | null => SOURCES.find((which) => KINDS[which] === device.kind) ?? null;
export const partsOf = (house: House, which: Source): HomeDevice[] => house.devices.filter((device) => device.kind === KINDS[which]);

export interface Moment {
  value: string | null; // aucune : rien de mesuré
  state: string;
}

const gridState = (watts: number) => (Math.abs(watts) < 20 ? "next.state.grid_idle" : watts > 0 ? "next.state.buying" : "next.state.selling");

/** L'état d'une mesure ; ancienne, l'heure de son relevé le remplace. */
const said = (state: string, reading: Reading | undefined, language: Language, t: T) => (reading?.old ? (readingNote(reading, language, t) ?? state) : state);

/** Ce que fait une batterie, d'après sa puissance ; jusqu'à 30 W, elle est au repos. ``null`` : pas mesurée. */
export const activityOf = (flow: number | null): "charging" | "discharging" | "idle" | null =>
  flow === null ? null : Math.abs(flow) <= 30 ? "idle" : flow > 0 ? "charging" : "discharging";

export function flowState(flow: number | null, level: number | null, now: LiveNow | null, reading: Reading | undefined, language: Language, t: T): string {
  if (flow !== null && reading?.old) return said("", reading, language, t);
  const activity = activityOf(flow);
  if (flow !== null && activity !== "idle") return t(`next.state.${activity}`, { power: watts(flow, reading) });
  if (flow === null) return now?.last_at ? unread(now, language, t) : t("next.state.unknown_flow");
  return t(level !== null && level >= 99.5 ? "next.state.full" : "next.state.idle");
}

/** Jusqu'à 20 W, des panneaux ne produisent rien d'utile ; mais « 2 W, ne produit pas » se
 * contredisait. Le zéro est celui de la valeur écrite, au watt. */
const sunState = (watts: number) => (watts > 20 ? "next.state.producing" : Math.round(watts) > 0 ? "next.state.sun_low" : "next.state.sun_off");

/** Toute la production, toutes les batteries, ou le réseau. */
export function wholeNow(which: Source, now: LiveNow | null, language: Language, t: T): Moment {
  const reading = now?.instant?.readings?.[which];
  const none = { value: null, state: unread(now, language, t) };
  if (which === "sun") return now?.production_w == null ? none : { value: watts(now.production_w, reading), state: said(t(sunState(now.production_w)), reading, language, t) };
  if (which === "grid") return now?.grid_w == null ? none : { value: watts(now.grid_w, reading), state: said(t(gridState(now.grid_w)), reading, language, t) };
  const level = houseSoc(now);
  const flow = now?.battery_w ?? null;
  if (level !== null) return { value: percentText(level), state: flowState(flow, level, now, reading, language, t) };
  // Sans capacité connue, pas de moyenne : le niveau de chacune.
  const each = (now?.batteries ?? []).map((item) => item.soc_percent);
  if (each.some((item) => item != null)) return { value: each.map((item) => (item == null ? "—" : percentText(item))).join(" · "), state: flowState(flow, null, now, reading, language, t) };
  if (flow !== null) return { value: watts(flow, reading), state: flowState(flow, null, now, reading, language, t) };
  return none;
}

/** Ce que produit une installation solaire, en watts ; ``null`` : pas de mesure. */
export function sunWatts(device: HomeDevice, house: House, now: LiveNow | null, summaries: { data?: { key: string; power_w?: number | null }[] | null }): number | null {
  if (partsOf(house, "sun").length === 1) return now?.production_w ?? null;
  const own = now?.instant?.devices?.[device.key];
  if (own || now?.instant) return own?.power_w ?? null;
  return summaries.data?.find((item) => item.key === device.key)?.power_w ?? null;
}

/** Une seule installation, d'après ses propres capteurs. */
export function ownNow(device: HomeDevice, house: House, now: LiveNow | null, summaries: { data?: { key: string; power_w?: number | null }[] | null; loading: boolean }, language: Language, t: T): Moment {
  const which = sourceOf(device);
  if (which && partsOf(house, which).length === 1) return wholeNow(which, now, language, t);
  if (which === "sun") {
    const own = now?.instant?.devices?.[device.key];
    if (own) return { value: watts(own.power_w, own.reading), state: said(t(sunState(own.power_w)), own.reading, language, t) };
    if (now?.instant) return { value: null, state: unread(now, language, t) };
    // Pas encore lu : ce n'est pas « aucun relevé ».
    if (!summaries.data) return { value: null, state: t(summaries.loading ? "next.loading" : "next.unavailable") };
    const mean = summaries.data.find((item) => item.key === device.key)?.power_w ?? null;
    if (mean !== null) return { value: power(mean), state: t(sunState(mean)) };
  } else if (which === "battery") {
    const own = now?.batteries?.find((item) => item.key === device.key);
    const reading = now?.instant?.batteries?.find((item) => item.key === device.key)?.reading;
    if (own?.soc_percent != null) return { value: percentText(own.soc_percent), state: flowState(own.power_w ?? null, own.soc_percent, now, reading, language, t) };
    if (own?.power_w != null) return { value: watts(own.power_w, reading), state: flowState(own.power_w, null, now, reading, language, t) };
  }
  return { value: null, state: unread(now, language, t) };
}
