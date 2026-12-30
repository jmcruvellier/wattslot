// Équipements déclarés sans capteur : lecture, et leurs lignes parmi celles des appareils suivis.
// Leur énergie est toujours une estimation (unmetered.py).

import { reread } from "../plan/planView";
import { useApi, type DeviceEnergy, type Estimate, type EstimateIcon } from "./data";
import { costOf } from "./model";

export const PREFIX = "unmetered:";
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
        priced_kwh: priced,
        priced_cost_eur: a.cost === null && b.cost === null ? null : (a.cost ?? 0) + (b.cost ?? 0),
        solar_percent: solar ? ((own.energy_kwh ?? 0) * own.solar_percent! + one.energy_kwh * one.solar_percent!) / energy : null,
      };
      continue;
    }
    rows.push({
      key: one.key,
      name: one.names.join(" / "),
      kind: one.icon,
      energy_kwh: one.parent ? null : one.energy_kwh,
      cost_eur: one.cost_eur,
      solar_percent: one.solar_percent,
      covered_kwh: one.covered_kwh,
      priced_kwh: one.priced_kwh,
      priced_cost_eur: one.priced_cost_eur,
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
