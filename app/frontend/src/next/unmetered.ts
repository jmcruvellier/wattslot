// Équipements déclarés sans capteur : lecture, et leurs lignes parmi celles des appareils suivis.
// Leur énergie est toujours une estimation (unmetered.py).

import { reread } from "../plan/planView";
import type { Language } from "../i18n/translate";
import { useApi, type DayReport, type DeviceEnergy, type Estimate, type EstimateIcon } from "./data";
import { costOf, span, sum, type DayRow } from "./model";

export const PREFIX = "unmetered:";

/** Ce que ``focus`` d'un panneau désigne : un équipement sans capteur, pas une demande. */
export const focusOf = (device: string) => `${PREFIX}${device}`;

export const ICONS: EstimateIcon[] = ["AirConditioner", "Heater", "Oven", "Vehicle", "OtherLoad"];

export interface Slot {
  start: number;
  end: number;
  first_month?: number | null; // seulement cette partie de l'année
  last_month?: number | null;
}

export interface Habit {
  slots: Slot[];
  power_w?: number | null;
  parent?: string | null; // appareil suivi qui le mesure déjà
}

/** Consommation qui revient, sans nom. */
export interface Pattern {
  start: number;
  end: number;
  days: number;
  measured_days: number;
  energy_kwh: number;
  mean_w: number;
}

export interface DayValue {
  day: string;
  kwh: number | null; // estimé ; ``null`` : jour sans mesure
  shared_kwh: number;
  measured_kwh: number | null; // donné par son capteur
}

export interface Declared {
  id: string;
  name: string;
  icon: EstimateIcon;
  habit: Habit;
  versions: { since: string; recorded_at: string; habit: Habit }[];
  linked: string | null;
  measured_from: string | null;
  seen_days: number;
  measured_days: number;
  energy_kwh: number;
  shared_kwh: number;
  cost_eur: number | null;
  days: DayValue[];
}

export interface Overview {
  devices: Declared[];
  suggestion: Pattern | null;
  similar: string | null; // équipement déclaré aux heures voisines
  dismissed: Pattern[];
  faded?: Pattern[]; // ignorées qui ne reviennent plus assez
}

/** ``every`` nul : lu une fois à l'ouverture, puis après chaque changement. */
export const useUnmetered = (wanted = true) => useApi<Overview>(wanted ? "api/unmetered" : null, 5 * 60_000);

/** Une suggestion attend une réponse : signalée depuis tous les écrans tant qu'elle n'est ni
 * identifiée, ni rattachée, ni ignorée. L'avoir vue ne suffit pas. */
export const useSuggested = () => Boolean(useUnmetered().data?.suggestion);

/** Après un changement : bilans, listes et suggestion se relisent. */
export const changed = () => reread();

/** Noms d'une ligne : ceux de plusieurs équipements dont le partage n'est pas connu. */
export const namesOf = (names: string[]) => names.join(" + ");

/** Fiche qu'ouvre cette ligne : celle du premier équipement. */
export const fileOf = (key: string) => key.split("+")[0];

/** Lignes de la frise avec les équipements sans capteur, à leur place parmi les appareils : à leur
 * heure, avant la batterie, sans séparer un appareil de celui qu'il suit. */
export function withUnmetered(rows: DayRow[], report: DayReport | undefined, language: Language, t: (key: string, params?: Record<string, string | number>) => string): DayRow[] {
  const all = [...rows];
  for (const one of report?.unmetered_rows ?? []) {
    const shared = one.devices.length > 1;
    const block = (bar: (typeof one.bars)[number], state: "estimated" | "usual" | "told" | "skipped") => ({
      start: bar.start_hour,
      end: bar.end_hour,
      kwh: bar.energy_kwh,
      total: null,
      state,
      sign: 0 as const,
      cycle: null,
      carried: false,
      shared,
    });
    const segs = [...one.bars.map((bar) => block(bar, !bar.planned ? "estimated" : one.runs ? "told" : "usual")), ...(one.skipped ?? []).map((bar) => block(bar, "skipped"))].sort((a, b) => a.start - b.start);
    const planned = segs.some((item) => item.state !== "estimated");
    const said = one.runs === false && one.skipped?.length ? "day.row_off" : !planned ? "estimated_at" : one.runs ? "day.row_on" : "usual_at";
    const spans = segs.reduce<{ start: number; end: number }[]>((found, item) => {
      const last = found[found.length - 1];
      if (last && last.end === item.start) last.end = item.end;
      else found.push({ start: item.start, end: item.end });
      return found;
    }, []);
    const hours = spans.map((item) => span(item.start, item.end, language, t)).join(", ");
    const row: DayRow = {
      id: one.key,
      name: namesOf(one.names),
      device: one.key,
      key: fileOf(one.key),
      kind: one.icon,
      type: "unmetered",
      sub: false,
      segs,
      state: said === "day.row_off" ? "none" : planned ? "planned" : "done",
      when: t(`next.unmetered.${said}`, { hours }),
      start: segs[0].start,
      end: segs[segs.length - 1].end,
      follows: null,
      cost: one.cost_eur,
    };
    const at = all.findIndex((other) => other.type === "battery" || (!other.follows && (other.start ?? 24) > segs[0].start));
    all.splice(at < 0 ? all.length : at, 0, row);
  }
  return all;
}

/** Une ligne de la liste : une mesure, une estimation, ou les deux à la suite. */
export interface Row extends DeviceEnergy {
  estimate?: Estimate;
  measured_kwh?: number | null; // part mesurée d'une ligne mixte
}

/** Appareils suivis et équipements estimés, dans une seule liste. Un équipement relié depuis à un
 * capteur n'a qu'une ligne : sa part estimée et sa part mesurée y sont dites toutes les deux. */
export function withEstimates(devices: DeviceEnergy[], estimates: Estimate[] = []): Row[] {
  const rows: Row[] = [...devices];
  for (const one of estimates) {
    const at = one.linked ? rows.findIndex((row) => row.key === one.linked) : -1;
    const own = rows[at];
    if (own) {
      if (one.energy_kwh <= 0) {
        rows[at] = { ...own, estimate: one };
        continue;
      }
      const [a, b] = [costOf(own), costOf(one)];
      const energy = (own.energy_kwh ?? 0) + one.energy_kwh;
      const whole = (own.energy_kwh === null || own.cost_eur !== null) && one.cost_eur !== null;
      const priced = a.share * (own.energy_kwh ?? 0) + b.share * one.energy_kwh;
      const solar = own.solar_percent !== null && one.solar_percent !== null;
      rows[at] = {
        ...own,
        estimate: one,
        measured_kwh: own.energy_kwh,
        energy_kwh: energy,
        cost_eur: whole ? (own.cost_eur ?? 0) + one.cost_eur! : null,
        covered_kwh: sum(own.covered_kwh ?? null, one.covered_kwh ?? null),
        saved_solar_eur: sum(own.saved_solar_eur ?? null, one.saved_solar_eur ?? null),
        saved_battery_eur: sum(own.saved_battery_eur ?? null, one.saved_battery_eur ?? null),
        priced_kwh: priced,
        priced_cost_eur: a.cost === null && b.cost === null ? null : (a.cost ?? 0) + (b.cost ?? 0),
        solar_percent: solar ? ((own.energy_kwh ?? 0) * own.solar_percent! + one.energy_kwh * one.solar_percent!) / energy : null,
      };
      continue;
    }
    rows.push({
      key: one.key,
      name: namesOf(one.names),
      kind: one.icon,
      energy_kwh: one.parent ? null : one.energy_kwh,
      cost_eur: one.cost_eur,
      solar_percent: one.solar_percent,
      covered_kwh: one.covered_kwh,
      priced_kwh: one.priced_kwh,
      priced_cost_eur: one.priced_cost_eur,
      saved_solar_eur: one.saved_solar_eur,
      saved_battery_eur: one.saved_battery_eur,
      cycles: null,
      parent: one.parent,
      estimate: one,
    });
  }
  return rows;
}

/** L'habitude avec cette plage de plus : elle prolonge une plage voisine, ou s'y ajoute. Rien n'est
 * enregistré : le formulaire la montre, l'utilisateur confirme. */
export function withSlot(habit: Habit, { start, end }: { start: number; end: number }): Habit {
  const near = habit.slots.findIndex((slot) => slot.first_month == null && slot.start < slot.end && slot.start <= end && start <= slot.end);
  if (near < 0) return { ...habit, slots: [...habit.slots, { start, end }] };
  return { ...habit, slots: habit.slots.map((slot, index) => (index === near ? { ...slot, start: Math.min(slot.start, start), end: Math.max(slot.end, end) } : slot)) };
}
