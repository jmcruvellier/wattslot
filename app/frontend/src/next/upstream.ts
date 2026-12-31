// Équipements branchés derrière un autre, dont la mesure les compte déjà : l'arbre des listes, et
// ce que chacun ajoute à un total.

import type { DeviceEnergy } from "./data";

type Linked = Pick<DeviceEnergy, "key" | "parent">;

/** Du plus proche au plus lointain. */
export function ancestors(key: string, parents: Map<string, string>): string[] {
  const found: string[] = [];
  for (let above = parents.get(key); above !== undefined && !found.includes(above); above = parents.get(above)) found.push(above);
  return found;
}

export const parentsOf = (devices: Linked[]) => new Map(devices.flatMap((item) => (item.parent ? [[item.key, item.parent] as [string, string]] : [])));

export interface Branch<T> {
  item: T;
  children: Branch<T>[];
  /** Son équipement en amont, quand la liste ne le montre pas (autre onglet, recherche). */
  apart: string | null;
}

/** Les équipements d'une liste, dans son ordre, chacun sous le plus proche de ceux d'en amont qui y
 * est aussi. ``every`` : tous les équipements, pour traverser ceux que la liste ne montre pas. */
export function branches<T extends Linked>(devices: T[], every: Linked[] = devices): Branch<T>[] {
  const parents = parentsOf(every);
  const all = new Map(devices.map((item) => [item.key, { item, children: [], apart: null } as Branch<T>]));
  const roots: Branch<T>[] = [];
  for (const one of all.values()) {
    const above = ancestors(one.item.key, parents);
    const near = above.find((key) => all.has(key) && key !== one.item.key);
    if (near) all.get(near)!.children.push(one);
    else {
      one.apart = above[0] ?? null;
      roots.push(one);
    }
  }
  return roots;
}

/** Ce que chaque équipement ajoute au total de la liste : sa mesure, ou les seules heures où celle
 * d'en amont manque quand elle est dans la liste aussi. */
export function countedOnce<T extends DeviceEnergy>(devices: T[], every: Linked[] = devices): T[] {
  const parents = parentsOf(every);
  const keys = new Set(devices.map((item) => item.key));
  return devices.map((item) => {
    if (!ancestors(item.key, parents).some((key) => keys.has(key))) return item;
    const { energy_kwh = null, cost_eur = null, covered_kwh = null, priced_kwh = null, priced_cost_eur = null, saved_solar_eur = null, saved_battery_eur = null } = item.outside ?? {};
    return { ...item, energy_kwh, cost_eur, covered_kwh, priced_kwh, priced_cost_eur, saved_solar_eur, saved_battery_eur };
  });
}

/** L'énergie d'un équipement pour le ranger : sans sa mesure, le minimum connu par les équipements
 * branchés derrière lui, ``null`` s'il n'y en a pas. */
export const leastOf = (item: DeviceEnergy) => item.energy_kwh ?? item.partial_kwh ?? null;
