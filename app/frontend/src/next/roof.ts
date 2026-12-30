// Le toit de « Maintenant » (note 3) : les panneaux déclarés, à leur place sur l'image de la
// maison, groupés par emplacement, chacun rempli selon ce que produit son installation. Rien n'est
// deviné : sans nombre de panneaux, le toit reste celui de l'image ; sans mesure, pas de jauge.

import type { Configuration } from "../home/configuration";
import type { HomeDevice } from "../home/types";
import { settingsOf, type House } from "./home";
import { partsOf, sunWatts } from "./installation";
import type { LiveNow } from "./instant";

export const WIDTH = 1104;
export const HEIGHT = 736;

export type Point = [number, number];
type Quad = [Point, Point, Point, Point]; // haut gauche, haut droite, bas droite, bas gauche

// Coins des dix panneaux de house-solar.webp, en pixels de l'image, de gauche à droite.
const TOP: Quad[] = [
  [[303.3, 167], [407.7, 163], [364.3, 217.3], [256.7, 220.7]],
  [[411, 163], [520, 158], [482.3, 212.7], [368.3, 217.3]],
  [[526, 157.7], [639, 151.7], [604, 209], [486.7, 213]],
  [[644, 151.3], [758.3, 145.3], [730, 204], [608.7, 209]],
  [[764, 145.3], [885.3, 139.3], [859.3, 199.3], [735, 203.7]],
];
const BOTTOM: Quad[] = [
  [[254.3, 225], [360, 222], [316.7, 282.3], [201.7, 285.3]],
  [[365.7, 221.7], [480, 217.3], [440.7, 280], [320.7, 282.7]],
  [[485.3, 217.3], [602.3, 214], [566.7, 277], [445.3, 280.3]],
  [[607.3, 214], [728.7, 209.3], [696, 274.3], [571.7, 277.3]],
  [[733.3, 209], [857.3, 204.3], [829, 271.7], [701.3, 275]],
];

const COLUMNS = TOP.length;
const GAP = 24; // écart entre deux emplacements, en pixels de l'image
const SLOPE = -0.047; // les rangées montent vers la droite

interface Counted {
  key: string;
  name: string;
  count: number;
  location: string;
}

export interface RoofPanel {
  device: HomeDevice;
  corners: Quad;
}

/** Les panneaux d'un même emplacement, et le décalage qui les sépare des autres. */
export interface RoofGroup {
  location: string;
  shift: Point;
  outlines: Point[][]; // partie de l'image à montrer, décalage compris
  panels: RoofPanel[];
}

/** Partage ``room`` places entre des besoins : une au moins pour chacun tant qu'il y en a, le reste
 * au plus mal servi. */
export function shared(needs: number[], room: number): number[] {
  if (needs.reduce((sum, need) => sum + need, 0) <= room) return needs;
  const found = needs.map((_, index) => (index < room ? 1 : 0));
  for (let left = room - Math.min(room, needs.length); left > 0; left -= 1) {
    let next = -1;
    needs.forEach((need, index) => {
      if (found[index] === 0 || found[index] >= need) return;
      if (next < 0 || need / found[index] > needs[next] / found[next]) next = index;
    });
    found[next] += 1;
  }
  return found;
}

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);

/** Installations rangées par emplacement, le plus grand d'abord, avec les colonnes de chacun et les
 * panneaux dessinés de chaque installation. */
export function arrange(suns: Counted[]): { location: string; columns: number; suns: Counted[]; counts: number[] }[] {
  const byPlace = new Map<string, Counted[]>();
  for (const sun of suns) {
    const place = sun.location.trim().toLocaleLowerCase();
    byPlace.set(place, [...(byPlace.get(place) ?? []), sun]);
  }
  const total = (items: Counted[]) => sum(items.map((item) => item.count));
  const groups = [...byPlace.values()].sort((a, b) => total(b) - total(a) || a[0].location.localeCompare(b[0].location));
  // Un seul emplacement de trois panneaux au plus tient sur une rangée ; sinon, deux rangées.
  const needs = groups.map((items) => (groups.length === 1 && total(items) <= 3 ? total(items) : Math.ceil(total(items) / 2)));
  const columns = shared(needs, COLUMNS);
  return groups.map((items, index) => {
    // Les plus petites d'abord : les panneaux d'une même installation restent côte à côte.
    const sorted = [...items].sort((a, b) => a.count - b.count || a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { location: items[0].location.trim(), columns: columns[index], suns: sorted, counts: shared(sorted.map((item) => item.count), columns[index] * 2) };
  });
}

const moved = <T extends Point[]>(points: T, [x, y]: Point): T => points.map(([a, b]) => [a + x, b + y]) as T;

/** Le toit à dessiner, ou ``null`` : une installation n'a pas dit combien elle a de panneaux. */
export function roofOf(house: House): RoofGroup[] | null {
  const devices = partsOf(house, "sun");
  const suns = devices.map(({ key, name }) => {
    const panels = settingsOf(house, key)?.panels;
    return { key, name, count: panels?.count ?? 0, location: panels?.location ?? "" };
  });
  if (suns.length === 0 || suns.some((sun) => sun.count < 1)) return null;
  const groups = arrange(suns).filter((group) => group.columns > 0);
  let column = Math.floor((COLUMNS - sum(groups.map((group) => group.columns))) / 2);
  return groups.map((group, index) => {
    const x = (index - (groups.length - 1) / 2) * GAP;
    const shift: Point = [x, x * SLOPE];
    const owners = group.suns.flatMap((sun, at) => Array.from({ length: group.counts[at] }, () => devices.find((device) => device.key === sun.key)!));
    const wide = Math.min(group.columns, owners.length);
    const top = TOP.slice(column, column + wide);
    const bottom = BOTTOM.slice(column, column + owners.length - wide);
    column += group.columns;
    return {
      location: group.location,
      shift,
      outlines: outlines(top, bottom).map((points) => moved(points, shift)),
      panels: [...top, ...bottom].map((corners, at) => ({ device: owners[at], corners: moved(corners, shift) })),
    };
  });
}

/** Panneaux déclarés que le toit n'a pas la place de montrer. */
export function missing(configuration: Configuration): number {
  const suns = configuration.devices.flatMap(({ key, panels }) => (panels?.count ? [{ key, name: key, count: panels.count, location: panels.location ?? "" }] : []));
  return sum(suns.map((sun) => sun.count)) - sum(arrange(suns).flatMap((group) => (group.columns > 0 ? group.counts : [])));
}

/** Part de sa puissance maximale que produit une installation, de 0 à 1 ; ``null`` : inconnue.
 * Cette puissance est celle de ses panneaux, ou de leur onduleur s'il est plus petit. */
export function shareOf(device: HomeDevice, house: House, now: LiveNow | null, summaries: { data?: { key: string; power_w?: number | null }[] | null }): number | null {
  const panels = settingsOf(house, device.key)?.panels;
  const watts = sunWatts(device, house, now, summaries);
  if (!panels || watts === null) return null;
  const most = 1000 * Math.min(sum(panels.arrays.map((array) => array.kwp)), panels.inverter_kw ?? Infinity);
  return most > 0 ? Math.min(1, Math.max(0, watts / most)) : null;
}

const between = (a: Point, b: Point, share: number): Point => [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share];

/** Les cellules d'un panneau, sans son cadre. */
function inside(corners: Quad): Quad {
  const middle: Point = [corners.reduce((sum, [x]) => sum + x, 0) / 4, corners.reduce((sum, [, y]) => sum + y, 0) / 4];
  return corners.map((corner) => between(corner, middle, 0.045)) as Quad;
}

/** Ce qui reste vide au-dessus de la jauge, et sa limite. */
export function gauge(corners: Quad, share: number): { empty: Quad | null; line: [Point, Point] | null } {
  const [a, b, c, d] = inside(corners);
  const [left, right] = [between(d, a, share), between(c, b, share)];
  return { empty: share < 1 ? [a, b, right, left] : null, line: share > 0 && share < 1 ? [left, right] : null };
}

/** Partie de l'image à montrer : chaque rangée d'un tenant, et la fente entre les deux. */
function outlines(top: Quad[], bottom: Quad[]): Point[][] {
  const row = (quads: Quad[], below: number): Point[] => {
    const [first, last] = [quads[0], quads[quads.length - 1]];
    return [
      [first[0][0] - 1, first[0][1] - 1],
      [last[1][0] + 2, last[1][1] - 1],
      [last[2][0] + 3, last[2][1] + below],
      [first[3][0] - 1, first[3][1] + below],
    ];
  };
  if (bottom.length === 0) return [row(top, 3)];
  const end = bottom.length - 1;
  return [row(top, 3), row(bottom, 5), [top[0][3], top[end][2], bottom[end][1], bottom[0][0]]];
}

export const path = (points: Point[]) => points.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(" ");
