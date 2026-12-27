// Soleil, batterie et réseau : la valeur du moment de l'ensemble, et celle de chaque installation.
// L'une ne remplace jamais l'autre : une installation sans mesure propre reste sans valeur.

import type { HomeDevice } from "../home/types";
import { percent } from "../plan/format";
import type { DayView } from "../plan/types";
import type { DeviceSummary } from "./data";
import type { House } from "./home";
import { houseSoc, power } from "./model";
import type { Which } from "./panel";

type T = (key: string, params?: Record<string, string | number>) => string;

export type Source = Exclude<Which, "home">;
const KINDS: Record<Source, string> = { sun: "SolarInstallation", battery: "Battery", grid: "GridConnection" };
export const SOURCES = Object.keys(KINDS) as Source[];

/** Fiche de l'ensemble de plusieurs installations, dans l'adresse (« @sun »). */
export const groupKey = (which: Source) => `@${which}`;
export const groupOf = (key: string | null): Source | null => SOURCES.find((which) => groupKey(which) === key) ?? null;

export const sourceOf = (device: HomeDevice): Source | null => SOURCES.find((which) => KINDS[which] === device.kind) ?? null;
export const partsOf = (house: House, which: Source): HomeDevice[] => house.devices.filter((device) => device.kind === KINDS[which]);

export interface Moment {
  value: string | null; // aucune : rien de mesuré
  state: string;
}

const gridState = (watts: number) => (Math.abs(watts) < 20 ? "next.state.grid_idle" : watts > 0 ? "next.state.buying" : "next.state.selling");

function flowState(flow: number | null, level: number | null, t: T): string {
  if (flow !== null && Math.abs(flow) > 30) return t(flow > 0 ? "next.state.charging" : "next.state.discharging", { power: power(flow) });
  if (flow === null) return t("next.state.unknown_flow");
  return t(level !== null && level >= 99.5 ? "next.state.full" : "next.state.idle");
}

/** Toute la production, toutes les batteries, ou le réseau. */
export function wholeNow(which: Source, view: DayView | undefined, t: T): Moment {
  const now = view?.now ?? null;
  const none = { value: null, state: t("next.no_reading") };
  if (which === "sun") return now?.production_w == null ? none : { value: power(now.production_w), state: t("next.state.producing") };
  if (which === "grid") return now?.grid_w == null ? none : { value: power(now.grid_w), state: t(gridState(now.grid_w)) };
  const level = houseSoc(now);
  const flow = now?.battery_w ?? null;
  if (level !== null) return { value: `${percent(level)} %`, state: flowState(flow, level, t) };
  // Sans capacité connue, pas de moyenne : le niveau de chacune.
  const each = (now?.batteries ?? []).map((item) => item.soc_percent);
  if (each.some((item) => item != null)) return { value: each.map((item) => (item == null ? "—" : `${percent(item)} %`)).join(" · "), state: flowState(flow, null, t) };
  return none;
}

/** Une seule installation, d'après ses propres capteurs. */
export function ownNow(device: HomeDevice, house: House, view: DayView | undefined, summaries: { data?: DeviceSummary[] | null; loading: boolean }, t: T): Moment {
  const which = sourceOf(device);
  if (which && partsOf(house, which).length === 1) return wholeNow(which, view, t);
  if (which === "sun") {
    // Pas encore lu : ce n'est pas « aucun relevé ».
    if (!summaries.data) return { value: null, state: t(summaries.loading ? "next.loading" : "next.unavailable") };
    const watts = summaries.data.find((item) => item.key === device.key)?.power_w ?? null;
    if (watts !== null) return { value: power(watts), state: t("next.state.producing") };
  } else if (which === "battery") {
    const own = view?.now?.batteries?.find((item) => item.key === device.key);
    if (own?.soc_percent != null) return { value: `${percent(own.soc_percent)} %`, state: flowState(own.power_w ?? null, own.soc_percent, t) };
  }
  return { value: null, state: t("next.no_reading") };
}
