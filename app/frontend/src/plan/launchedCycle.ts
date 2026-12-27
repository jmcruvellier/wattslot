// Cycle prévu déjà lancé, d'après le bilan du serveur : son activité mesurée. Son bloc prévu garde
// le créneau annoncé avant le lancement, qui peut être encore à venir : un sèche-linge annoncé à
// 19h, lancé à 14h et fini à 16h45, se lisait toujours « prévu à 19h » (constaté le 19/12/2026).

import { barMinute } from "./format";
import type { Bar, DeviceStatus, TimelineRow } from "./types";

/** Activité mesurée du cycle d'un bloc prévu ; aucune tant qu'il n'est pas lancé. */
export function measuredCycle(row: TimelineRow, bar: Bar, statuses: DeviceStatus[]): Bar | undefined {
  const start = statuses.find((one) => one.device === (bar.cycle ?? row.device))?.actual_start_min;
  if (row.kind !== "cycle" || bar.carried || start == null) return undefined;
  return row.actual.find((done) => barMinute(done.start_hour) === start);
}

/** Blocs prévus à montrer : sans ceux d'un cycle lancé en avance et dont le créneau annoncé
 * commence après sa fin mesurée. Plus rien n'y est prévu ; le réel et l'écart le disent. */
export function shownPlanned(row: TimelineRow, statuses: DeviceStatus[]): Bar[] {
  return row.planned.filter((bar) => {
    const done = measuredCycle(row, bar, statuses);
    return done === undefined || bar.start_hour < done.end_hour;
  });
}
