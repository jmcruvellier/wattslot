// Équipements déclarés sans capteur : lecture, et leurs lignes parmi celles des appareils suivis.
// Leur énergie est toujours une estimation (unmetered.py).

import { useEffect, useSyncExternalStore } from "react";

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
}

/** ``every`` nul : lu une fois à l'ouverture, puis après chaque changement. */
export const useUnmetered = (wanted = true) => useApi<Overview>(wanted ? "api/unmetered" : null, 5 * 60_000);

type Hours = Pick<Pattern, "start" | "end">;
const SEEN_KEY = "wattslot.suggestions";
const SEEN_EVENT = "wattslot:suggestion-seen";
let seenHere = ""; // navigateur sans stockage : au moins le temps de la page
const seenText = () => {
  try {
    return window.localStorage.getItem(SEEN_KEY) ?? "";
  } catch {
    return seenHere;
  }
};
const seenHours = (text: string): Hours | null => {
  try {
    return JSON.parse(text) as Hours | null;
  } catch {
    return null;
  }
};
function remember(pattern: Hours | null) {
  const text = pattern ? JSON.stringify({ start: pattern.start, end: pattern.end }) : "";
  if (text === seenText()) return;
  seenHere = text;
  try {
    window.localStorage.setItem(SEEN_KEY, text);
  } catch {
    // gardé le temps de la page
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}
const clock = ({ start, end }: Hours) => Array.from({ length: (end - start + 24) % 24 || 24 }, (_, index) => (start + index) % 24);
/** Ses heures bougent d'un jour à l'autre : la même tant qu'une heure est commune. */
const same = (one: Hours | null, other: Hours) => one !== null && clock(one).some((hour) => clock(other).includes(hour));

/** La suggestion a été montrée dans son onglet, sur ce navigateur : la navigation ne la signale plus.
 * Une seule est retenue, celle qui attend : la suivante sera signalée à son tour. */
export const markSeen = (pattern: Hours) => remember(pattern);

const onSeen = (told: () => void) => {
  window.addEventListener(SEEN_EVENT, told);
  return () => window.removeEventListener(SEEN_EVENT, told);
};

/** Une suggestion attend et n'a pas encore été montrée : visible depuis tous les écrans. */
export function useNewSuggestion(): boolean {
  const { data } = useUnmetered();
  const found = data?.suggestion ?? null;
  const seen = useSyncExternalStore(onSeen, seenText);
  // Traitée ou disparue : une autre aux mêmes heures, plus tard, sera nouvelle.
  const settled = data !== undefined && found === null;
  useEffect(() => {
    if (settled) remember(null);
  }, [settled]);
  return found !== null && !same(seenHours(seen), found);
}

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
