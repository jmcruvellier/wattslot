// Ce qui reste à venir aujourd'hui et la nuit suivante : appareils à lancer, durées déjà placées et
// charge complète proposée ou programmée. Tiré des vues d'aujourd'hui et de demain, sans calcul de
// plus. Ce qui tourne déjà n'y est pas : « En cours et ensuite » le montre.

import { actions } from "../plan/fullCharge";
import type { DayView, FullChargeAdvice, FullChargeOption, NextAction } from "../plan/types";
import { shiftDay } from "./data";
import type { DayRow } from "./model";
import { focusOf } from "./unmetered";

export type When = "today" | "night" | "tomorrow";

interface Common {
  id: string; // le même d'une lecture à l'autre : la sélection le suit
  at: number; // minutes depuis minuit aujourd'hui, au-delà de 1440 pour demain
  end: number;
  when: When;
}

export type Upcoming = Common &
  (
    | { kind: "launch"; device: string; day: string; request: string | null; action: NextAction | null; late: boolean } // sans action : dans le plan de demain
    | { kind: "runtime"; device: string }
    // Équipement sans capteur dont l'utilisateur a dit qu'il tournera : rien à confirmer.
    | { kind: "announced"; device: string; icon: string; day: string; focus: string }
    // Une proposition et ses variantes : une seule des options sera suivie.
    | { kind: "charge"; options: FullChargeOption[]; state: "proposed" | "programmed" | "by_hand"; advice: FullChargeAdvice | null }
  );

const DAY_MIN = 1440;
const NOON_MIN = 720;

export const applianceOf = (cycle: string): string => cycle.replace(/ #\d+$/, "");

/** Fin de la nuit qui vient, en minutes depuis minuit : celle des heures creuses du matin, sinon le
 * lever du soleil (temps de la maison, ou début de la production). Rien ne la dit : null. */
export function nightEnd(tomorrow: DayView | undefined): number | null {
  if (!tomorrow) return null;
  const { hours } = tomorrow;
  const sky = (tomorrow.weather.sky?.hours ?? []).filter((item) => item.night != null);
  const lit = sky.length > 0 && sky[0].night ? sky.find((item) => item.night === false)?.hour : undefined;
  const produced = tomorrow.solar === false ? undefined : hours.find((item) => item.production_kwh > 0)?.hour;
  const sunrise = lit ?? produced ?? null;
  // Un tarif sans heures creuses, ou un jour entier en heures creuses, ne dit rien de la nuit.
  if (hours.some((item) => item.off_peak) && hours.some((item) => !item.off_peak)) {
    const first = hours.find((item) => item.off_peak && (sunrise === null ? item.hour === 0 : item.hour < sunrise));
    if (first) {
      const over = hours.find((item) => item.hour > first.hour && !item.off_peak);
      if (over) return over.hour * 60;
    }
  }
  return sunrise === null ? null : sunrise * 60;
}

export function upcoming(view: DayView, tomorrow: DayView | undefined, rows: DayRow[], now: number): Upcoming[] {
  const next = shiftDay(view.day, 1);
  const following = tomorrow?.day === next ? tomorrow : undefined;
  const until = nightEnd(following);
  // Le matin, « cette nuit » serait la nuit passée.
  const whenOf = (minute: number): When => (minute < DAY_MIN ? "today" : until !== null && minute - DAY_MIN < until && now >= NOON_MIN ? "night" : "tomorrow");
  const found: Upcoming[] = [];

  for (const action of view.upcoming ?? (view.next_action ? [view.next_action] : [])) {
    found.push({
      id: `launch:${action.request ?? action.device}`,
      kind: "launch",
      device: action.device,
      day: view.day,
      request: action.request ?? null,
      action,
      late: action.late ?? false,
      at: action.start_min,
      end: action.end_min,
      when: "today",
    });
  }
  for (const row of rows) {
    if (row.type !== "runtime" || row.state === "running" || row.state === "waiting") continue;
    // Le reste d'un créneau déjà entamé part de maintenant : son départ n'est plus à venir.
    const seg = row.segs.find((item) => item.state === "planned" && !item.carried && item.start * 60 > now + 0.5);
    if (seg) found.push({ id: `runtime:${row.device}`, kind: "runtime", device: row.device, at: seg.start * 60, end: seg.end * 60, when: "today" });
  }
  const seen = new Set(found.map((item) => item.id));
  for (const row of following?.timeline.rows ?? []) {
    if (row.kind === "battery" || until === null) continue;
    for (const bar of row.planned) {
      if (bar.carried || bar.launched || bar.start_hour * 60 >= until) continue;
      const at = DAY_MIN + bar.start_hour * 60;
      const common = { at, end: DAY_MIN + bar.end_hour * 60, when: whenOf(at) };
      const id = `runtime:${row.device}`;
      if (row.kind === "cycle") {
        const device = bar.cycle ?? row.device;
        found.push({ id: `launch:${next}:${bar.request ?? device}`, kind: "launch", device, day: next, request: bar.request ?? null, action: null, late: false, ...common });
      } else if (!seen.has(id)) {
        seen.add(id); // durée en plusieurs morceaux : le prochain seulement
        found.push({ id, kind: "runtime", device: row.device, ...common });
      }
    }
  }

  // À son heure, rien ne dit s'il tourne : l'annonce quitte la liste.
  for (const [day, base, runs] of [[view.day, 0, view.announced], [next, DAY_MIN, following?.announced]] as const) {
    for (const run of runs ?? []) {
      const at = base + run.start_hour * 60;
      if (at <= now || (base > 0 && (until === null || at - base >= until))) continue;
      found.push({ id: `announced:${day}:${run.id ?? run.device}:${run.start_hour}`, kind: "announced", device: run.device, icon: run.icon, day, focus: focusOf(run.id ?? ""), at, end: base + run.end_hour * 60, when: whenOf(at) });
    }
  }

  const programmed = view.full_charge_programmed ?? null;
  const base = (option: FullChargeOption) => (option.day === view.day ? 0 : option.day === next ? DAY_MIN : null);
  const options = (programmed ? [programmed] : actions(view.full_charge)).filter((option) => {
    const day = base(option);
    return day !== null && option.from_hour !== null && option.to_hour !== null && day + option.to_hour * 60 > now;
  });
  if (options.length > 0) {
    const starts = options.map((option) => (base(option) ?? 0) + (option.from_hour ?? 0) * 60);
    const at = Math.min(...starts);
    const first = options[starts.indexOf(at)];
    found.push({
      id: "charge",
      kind: "charge",
      options,
      state: programmed ? (view.full_charge_by_hand ? "by_hand" : "programmed") : "proposed",
      advice: view.full_charge ?? null,
      at,
      end: (base(first) ?? 0) + (first.to_hour ?? 0) * 60,
      when: whenOf(at),
    });
  }
  return found.sort((a, b) => Number(isLate(b)) - Number(isLate(a)) || a.at - b.at);
}

/** À faire tout de suite : l'heure de départ est passée. */
export const isLate = (item: Upcoming): boolean => item.kind === "launch" && item.late;

/** Celui à montrer d'abord : en retard, sinon le premier à lancer aujourd'hui, sinon le premier. */
export const priority = (items: Upcoming[]): Upcoming | undefined =>
  items.find(isLate) ?? items.find((item) => item.kind === "launch" && item.action !== null) ?? items[0];

/** Moment d'une option de charge : jour, ou nuit qui vient. */
export function optionWhen(option: FullChargeOption, item: Upcoming, today: string): When {
  if (option.day === today) return "today";
  return item.when === "night" && option.kind === "grid" ? "night" : "tomorrow";
}

export interface Choice {
  id: string | null;
  order: string[]; // les événements de la dernière lecture : le voisin d'un disparu
  names: Record<string, string>;
  gone: string | null; // disparu pendant qu'il était montré
  turn: number; // nombre de remplacements sans geste de l'utilisateur
}

export const NO_CHOICE: Choice = { id: null, order: [], names: {}, gone: null, turn: 0 };

/** La sélection après une lecture : gardée tant que l'événement est là ; sinon celui qui prend sa
 * place dans la liste, et le nom du disparu. */
export function followed(choice: Choice, items: { id: string; name: string }[], first: string | null): Choice {
  const order = items.map((item) => item.id);
  const names = Object.fromEntries(items.map((item) => [item.id, item.name]));
  if (choice.id === null) return { ...choice, id: first, order, names, gone: null };
  if (order.includes(choice.id)) return { ...choice, order, names };
  const place = choice.order.indexOf(choice.id);
  const after = choice.order.slice(place + 1).find((id) => order.includes(id));
  return { id: after ?? order.at(-1) ?? null, order, names, gone: choice.names[choice.id] ?? null, turn: choice.turn + 1 };
}
