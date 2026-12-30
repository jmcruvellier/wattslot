// Le toit de « Maintenant » (note 3) : les panneaux déclarés, à leur place sur l'image de la
// maison, chacun rempli selon ce que produit son installation. Rien n'est deviné : sans nombre de
// panneaux, le toit reste celui de l'image ; sans puissance maximale ou sans mesure, pas de jauge.

import type { HomeDevice } from "../home/types";
import { settingsOf, type House } from "./home";
import { partsOf, sunWatts } from "./installation";
import type { LiveNow } from "./instant";

export const WIDTH = 1104;
export const HEIGHT = 736;
export const PLACES = 10; // panneaux que porte l'image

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

export interface RoofPanel {
  device: HomeDevice;
  corners: Quad;
}

/** Places occupées par ``count`` panneaux : jusqu'à trois sur une rangée, puis deux rangées,
 * au milieu du toit. */
export function places(count: number): { top: Quad[]; bottom: Quad[] } {
  const wide = count <= 3 ? count : Math.ceil(count / 2);
  const from = Math.floor((TOP.length - wide) / 2);
  return { top: TOP.slice(from, from + wide), bottom: BOTTOM.slice(from, from + count - wide) };
}

/** Panneaux dessinés pour chaque installation : leur nombre, ramené aux places de l'image. */
export function drawn(counts: number[]): number[] {
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (total <= PLACES) return counts;
  // Un panneau au moins pour chacune, tant qu'il y a de la place ; le reste à la plus mal servie.
  const found = counts.map((_, index) => (index < PLACES ? 1 : 0));
  for (let left = PLACES - Math.min(PLACES, counts.length); left > 0; left -= 1) {
    let next = -1;
    counts.forEach((count, index) => {
      if (found[index] === 0 || found[index] >= count) return;
      if (next < 0 || count / found[index] > counts[next] / found[next]) next = index;
    });
    found[next] += 1;
  }
  return found;
}

/** Le toit à dessiner, ou ``null`` : une installation n'a pas dit combien elle a de panneaux. */
export function roofOf(house: House): RoofPanel[] | null {
  const suns = partsOf(house, "sun").map((device) => ({ device, count: settingsOf(house, device.key)?.panel_count ?? 0 }));
  if (suns.length === 0 || suns.some((item) => item.count < 1)) return null;
  // Les plus petites d'abord : les panneaux d'une même installation restent groupés à la fin.
  suns.sort((a, b) => a.count - b.count || a.device.name.localeCompare(b.device.name, undefined, { numeric: true }));
  const counts = drawn(suns.map((item) => item.count));
  const owners = suns.flatMap((item, index) => Array.from({ length: counts[index] }, () => item.device));
  const { top, bottom } = places(owners.length);
  return [...top, ...bottom].map((corners, index) => ({ device: owners[index], corners }));
}

/** Part de sa puissance maximale que produit une installation, de 0 à 1 ; ``null`` : inconnue. */
export function shareOf(device: HomeDevice, house: House, now: LiveNow | null, summaries: { data?: { key: string; power_w?: number | null }[] | null }): number | null {
  const most = settingsOf(house, device.key)?.max_power_w;
  const watts = sunWatts(device, house, now, summaries);
  return most && watts !== null ? Math.min(1, Math.max(0, watts / most)) : null;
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
export function outlines(count: number): Point[][] {
  const { top, bottom } = places(count);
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
