// Le cycle réel de chaque demande terminée d'un jour : seulement s'il est reconnu sans doute.

import { homeDay, minuteOfDay } from "../i18n/homeTime";
import type { Reading } from "./cycleStep";
import type { Bar } from "../plan/types";
import type { DayCycle } from "./data";

const SAME_START_MIN = 5; // la frise et l'historique peuvent couper un départ à quelques minutes près

interface Ended {
  id: string;
  device: string | null; // clé de l'équipement
  reading: Pick<Reading, "from" | "request">;
}

/** ``declared`` : dite terminée, rien n'a été mesuré. ``unknown`` : elle a tourné, ou on ne peut
 * pas dire lequel des cycles du jour est le sien. */
export type Ran = DayCycle | "declared" | "unknown";

/** ``cycles`` : cycles mesurés partis ce jour-là. Un cycle ne sert qu'à une demande. */
export function ranOf(rows: Ended[], cycles: DayCycle[]): Map<string, Ran> {
  const found = new Map<string, Ran>();
  const taken = new Set<DayCycle>();
  const free = (device: string | null) => cycles.filter((item) => item.device === device && !taken.has(item));
  const give = (row: Ended, cycle: DayCycle) => {
    taken.add(cycle);
    found.set(row.id, cycle);
  };
  // Départ reconnu par le plan du jour.
  for (const row of rows) {
    const { from } = row.reading;
    if (from === null) continue;
    const at = (item: DayCycle) => minuteOfDay(new Date(item.start));
    const own = free(row.device);
    const near = own.filter((item) => Math.abs(at(item) - from) <= SAME_START_MIN).sort((a, b) => Math.abs(at(a) - from) - Math.abs(at(b) - from))[0];
    const cycle = near ?? own.find((item) => at(item) <= from && from < at(item) + item.minutes);
    if (cycle) give(row, cycle);
    else found.set(row.id, "unknown");
  }
  // Plan plus gardé : autant de demandes lancées que de cycles du même appareil, dans l'ordre.
  const left = rows.filter((row) => !found.has(row.id));
  for (const device of new Set(left.map((row) => row.device))) {
    const launched = left.filter((row) => row.device === device && row.reading.request?.launched_on);
    launched.sort((a, b) => a.reading.request!.id - b.reading.request!.id);
    const own = free(device);
    launched.forEach((row, index) => (own.length === launched.length ? give(row, own[index]) : found.set(row.id, "unknown")));
  }
  // Close à la main sans départ constaté : le seul cycle parti entre la demande et sa clôture.
  for (const row of left) {
    const request = row.reading.request;
    if (found.has(row.id)) continue;
    const own = free(row.device).filter((item) => request?.closed_at && item.start && new Date(item.start) >= new Date(request.created_at) && new Date(item.start) <= new Date(request.closed_at));
    if (own.length === 1) give(row, own[0]);
    else found.set(row.id, own.length || !request?.closed_at ? "unknown" : "declared");
  }
  return found;
}

/** Bilan de plusieurs cycles ; une valeur qui manque à l'un d'eux n'est pas totalisée. */
export function totalOf(cycles: DayCycle[]): { energy: number; solar: number | null; battery: number | null; cost: number | null } {
  const energy = cycles.reduce((sum, item) => sum + item.energy_kwh, 0);
  const known = (key: "solar_percent" | "battery_percent" | "cost_eur") => cycles.length > 0 && cycles.every((item) => item[key] != null);
  // Pondéré par l'énergie : 90 % d'un petit cycle ne vaut pas 90 % d'un gros.
  const share = (key: "solar_percent" | "battery_percent") => (known(key) && energy > 0 ? cycles.reduce((sum, item) => sum + item.energy_kwh * item[key]!, 0) / energy : null);
  return {
    energy,
    solar: share("solar_percent"),
    battery: share("battery_percent"),
    cost: known("cost_eur") ? cycles.reduce((sum, item) => sum + item.cost_eur!, 0) : null,
  };
}

/** Le cycle finit un autre jour que celui de son départ. */
export const pastMidnight = (cycle: DayCycle) => homeDay(new Date(cycle.end)) > homeDay(new Date(cycle.start)) && minuteOfDay(new Date(cycle.end)) > 0;

/** Barres d'un jour passé. Plus rien n'y est en cours, et celle qui touche minuit va jusqu'à la vraie
 * fin de son cycle, avec toute son énergie : un chauffe-eau fini à 2h04 se lisait encore « en cours
 * depuis 22h » le lendemain (28/12/2026). */
export function pastBars(bars: Bar[], device: string | null, cycles: DayCycle[] | undefined): Bar[] {
  return bars.map((bar) => {
    const over = { ...bar, running: false, waiting: false };
    if (bar.end_hour < 23.99 || bar.end_hour > 24.01) return over;
    const cycle = cycles?.find((item) => item.device === device && pastMidnight(item) && Math.abs(minuteOfDay(new Date(item.start)) - bar.start_hour * 60) <= SAME_START_MIN);
    if (!cycle) return over;
    const end = new Date(cycle.end);
    return { ...over, end_hour: 24 + minuteOfDay(end) / 60 + end.getSeconds() / 3600, energy_kwh: cycle.energy_kwh };
  });
}

export const startsOn = (cycle: DayCycle) => ({ day: homeDay(new Date(cycle.start)), minute: minuteOfDay(new Date(cycle.start)) });
