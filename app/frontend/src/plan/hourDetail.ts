// Détail d'une heure d'horloge de la journée : ce qui y était prévu et ce qui y a tourné, pour
// chaque équipement. Les blocs gardent leurs horaires à la minute. Sert à la frise classique et au
// panneau « Heure » du nouveau design.

import { cycleNames } from "./cycleNames";
import { rowLabel } from "./batteryLabel";
import { shownPlanned } from "./launchedCycle";
import type { Bar, Timeline, TimelineRow } from "./types";

const ENERGY_GAP_PERCENT = 10; // backend : views.timeline.ENERGY_GAP_PERCENT

/** Une piste : ses blocs prévus et réels, sous une clé et un nom (ligne d'équipement, ou batterie
 * d'un groupe). */
export type Lane = { key: string; label: string; row: TimelineRow; planned: Bar[]; actual: Bar[] };

export type Detail = {
  key: string;
  name: string;
  device: string; // équipement de la ligne de la frise
  what: string | null;
  planned?: Bar;
  actual?: Bar;
  cycle: boolean;
  gapPercent?: number | null; // batterie : écart d'énergie du bloc prévu terminé
};

/** Une ligne par équipement qui a du prévu ou du réel dans l'heure ``at``, toutes lignes de la
 * frise confondues. Le prévu et le réel d'un même cycle, d'un même sens de la batterie ou d'une
 * même vitesse sont réunis. */
export function hourDetails(
  timeline: Pick<Timeline, "rows"> & Partial<Pick<Timeline, "statuses">>,
  at: number,
  readingHour: number | null,
  t: (key: string, params?: Record<string, string | number>) => string,
): Detail[] {
  const found = new Map<string, Detail>();
  const lanes: Lane[] = timeline.rows.flatMap((row) => [
    { key: row.device, label: rowLabel(row, t), row, planned: shownPlanned(row, timeline.statuses ?? []), actual: row.actual },
    ...(row.batteries ?? []).map((battery) => ({
      key: `${row.device}/${battery.key}`,
      label: battery.name,
      row,
      planned: [],
      actual: battery.actual,
    })),
  ]);
  for (const lane of lanes) {
    const names = cycleNames(lane.row, timeline.statuses ?? []);
    const add = (bar: Bar, actual: boolean) => {
      if (!(bar.start_hour < at + 1 && bar.end_hour > at)) return;
      // Plage sans décharge confirmée : pas de sens de la batterie, elle se dit comme sur son bloc.
      const what =
        bar.proposed === "hold"
          ? t("plan.timeline.proposed_hold")
          : bar.action
            ? t(`plan.timeline.${bar.action}`)
            : bar.mode
              ? t("plan.timeline.mode", { mode: bar.mode })
              : null;
      const name = names.get(bar) ?? lane.label;
      const key = `${lane.key}|${name}|${what ?? ""}`;
      const line = found.get(key) ?? { key, name, device: lane.row.device, what, cycle: lane.row.kind === "cycle" };
      if (actual) line.actual ??= bar;
      else line.planned ??= bar;
      found.set(key, line);
    };
    // Une option proposée n'est pas du prévu : elle reste dans son infobulle. Confirmée, le plan
    // la compte : elle est du prévu, et l'heure de la charge ne dit plus « rien de prévu »
    // (constaté le 17/12/2026).
    lane.planned.filter((bar) => !bar.proposed || bar.programmed).forEach((bar) => add(bar, false));
    lane.actual.forEach((bar) => add(bar, true));
    // Écart d'énergie d'un bloc prévu de la batterie terminé : le réel du même sens sur ses
    // heures, au-delà du seuil des cycles (16/12/2026 : charge réseau arrêtée plus tôt).
    // Sans aucun relevé (le lendemain), rien à comparer.
    if (lane.row.kind === "battery" && lane.actual.length > 0) {
      for (const line of found.values()) {
        const { planned } = line;
        if (!line.key.startsWith(`${lane.key}|`) || !planned?.action || planned.energy_kwh <= 0) continue;
        if (readingHour !== null && planned.end_hour > readingHour) continue;
        const measured = lane.actual
          .filter((bar) => bar.action === planned.action && bar.start_hour < planned.end_hour && bar.end_hour > planned.start_hour)
          .reduce((sum, bar) => sum + bar.energy_kwh, 0);
        const value = Math.round(((measured - planned.energy_kwh) / planned.energy_kwh) * 100);
        line.gapPercent = Math.abs(value) > ENERGY_GAP_PERCENT ? value : null;
      }
    }
  }
  return [...found.values()];
}
