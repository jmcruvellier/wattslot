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

export const PICTURED: Point[][] = [...TOP, ...BOTTOM];
const COLUMNS = TOP.length;
const GAP = 24; // écart entre deux emplacements, en pixels de l'image
const HALF = 30; // une colonne libre en trop : le groupe se rapproche du milieu
const SLOPE = -0.047; // les rangées montent vers la droite

export type Row = "top" | "bottom";

export interface Counted {
  key: string;
  name: string;
  count: number;
  location: string;
  rows?: number | null;
  row?: Row | null;
  order?: number | null;
  rank?: number | null; // dans son groupe
}

/** Les installations d'un même emplacement, et leur disposition voulue. */
export interface Group {
  location: string;
  suns: Counted[]; // dans l'ordre du dessin : rangée du haut d'abord, de gauche à droite
  count: number;
  rows: 1 | 2; // en ligne, ou sur les deux rangées du toit
  row: Row; // en ligne : laquelle
}

/** Un groupe à sa place : première colonne, colonnes occupées, et écarts qui le précèdent. */
export interface Placed extends Group {
  column: number;
  columns: number;
  gaps: number;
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

const lower = (text: string) => text.trim().toLocaleLowerCase();
const first = <T>(values: (T | null | undefined)[]) => values.find((value) => value != null);

/** Installations rangées par emplacement : dans l'ordre choisi, sinon le plus grand d'abord. */
export function groupsOf(suns: Counted[]): Group[] {
  const byPlace = new Map<string, Counted[]>();
  for (const sun of suns) byPlace.set(lower(sun.location), [...(byPlace.get(lower(sun.location)) ?? []), sun]);
  const total = (items: Counted[]) => sum(items.map((item) => item.count));
  const rank = (items: Counted[]) => first(items.map((item) => item.order)) ?? 1000;
  const places = [...byPlace.values()].sort((a, b) => rank(a) - rank(b) || total(b) - total(a) || a[0].location.localeCompare(b[0].location));
  return places.map((items) => {
    const count = total(items);
    const asked = first(items.map((item) => item.rows));
    // Un seul emplacement de trois panneaux au plus tient sur une rangée ; sinon, deux rangées.
    const line = count === 1 || (count <= COLUMNS && (asked ? asked === 1 : places.length === 1 && count <= 3));
    return {
      location: items[0].location.trim(),
      // Dans l'ordre choisi, sinon les plus petites d'abord : les panneaux d'une même installation
      // restent côte à côte.
      suns: [...items].sort((a, b) => (a.rank ?? 1000) - (b.rank ?? 1000) || a.count - b.count || a.name.localeCompare(b.name, undefined, { numeric: true })),
      count,
      rows: line ? 1 : 2,
      row: first(items.map((item) => item.row)) ?? "top",
    };
  });
}

const rowsOf = (group: Group): Row[] => (group.rows === 2 ? ["top", "bottom"] : [group.row]);

/** Chaque groupe à sa place, serrés de gauche à droite, ou ``null`` : ils ne tiennent pas ensemble.
 * Deux groupes en ligne sur des rangées différentes se superposent, le second calé à droite. */
export function layout(groups: Group[]): Placed[] | null {
  const end = { top: 0, bottom: 0 };
  const gaps = { top: 0, bottom: 0 };
  const placed = groups.map((group): Placed => {
    const rows = rowsOf(group);
    const columns = group.rows === 2 ? Math.ceil(group.count / 2) : group.count;
    const column = Math.max(...rows.map((row) => end[row]));
    const before = Math.max(...rows.filter((row) => end[row] === column).map((row) => gaps[row]));
    for (const row of rows) {
      end[row] = column + columns;
      gaps[row] = before + 1;
    }
    return { ...group, column, columns, gaps: before };
  });
  const width = Math.max(end.top, end.bottom);
  if (width > COLUMNS) return null;
  for (let at = placed.length - 1; at > 0; at -= 1) {
    const group = placed[at];
    if (group.rows === 2) continue;
    const over = placed.slice(0, at).some((other) => other.rows === 1 && other.row !== group.row && other.column < group.column + group.columns && group.column < other.column + other.columns);
    if (!over) continue;
    const next = placed.slice(at + 1).filter((other) => rowsOf(other).includes(group.row));
    group.column = Math.min(width, ...next.map((other) => other.column)) - group.columns;
  }
  return placed;
}

const replaced = (groups: Group[], at: number, change: Partial<Group>) => groups.map((group, index) => (index === at ? { ...group, ...change } : group));
const fit = (candidates: Group[][]) => candidates.find((groups) => layout(groups)) ?? null;
const other = (row: Row): Row => (row === "top" ? "bottom" : "top");

/** Le toit si le groupe ``at`` passait en ligne, ou sur deux rangées ; ``null`` : il ne tient pas. */
export const disposed = (groups: Group[], at: number, rows: 1 | 2): Group[] | null =>
  // En ligne sur sa rangée ou, si elle est prise, sur l'autre.
  fit(rows === 2 ? [replaced(groups, at, { rows })] : [groups[at].row, other(groups[at].row)].map((row) => replaced(groups, at, { rows, row })));

export const raised = (groups: Group[], at: number, row: Row): Group[] | null => fit([replaced(groups, at, { row })]);

/** Le toit si l'installation ``key`` prenait la place voisine dans son groupe ; ``null`` : elle est au bout. */
export function ranked(groups: Group[], at: number, key: string, step: -1 | 1): Group[] | null {
  const suns = [...groups[at].suns];
  const from = suns.findIndex((sun) => sun.key === key);
  const to = from + step;
  if (from < 0 || to < 0 || to >= suns.length) return null;
  [suns[from], suns[to]] = [suns[to], suns[from]];
  return replaced(groups, at, { suns });
}

export const reversed = (groups: Group[], at: number): Group[] => replaced(groups, at, { suns: [...groups[at].suns].reverse() });

/** Le toit si le groupe ``at`` allait à gauche (-1) ou à droite (1) : au premier rang qui change
 * vraiment le dessin ; ``null`` : il ne peut pas. */
export function slid(groups: Group[], at: number, step: -1 | 1): Group[] | null {
  const drawing = (items: Group[]) => {
    const placed = layout(items);
    return placed && JSON.stringify(placed.map(({ location, column, gaps }) => [location, column, gaps]).sort());
  };
  const before = drawing(groups);
  for (let to = at + step; to >= 0 && to < groups.length; to += step) {
    const next = groups.filter((_, index) => index !== at);
    next.splice(to, 0, groups[at]);
    const after = drawing(next);
    if (after && after !== before) return next;
  }
  return null;
}

const free = (suns: Counted[]) => groupsOf(suns.map((sun) => ({ ...sun, rows: null, row: null, order: null })));

/** Groupes dessinés en entier : comme demandé, sinon à leur place d'office ; ``null`` : trop de panneaux. */
export function fitting(suns: Counted[]): Group[] | null {
  return [groupsOf(suns), free(suns)].find((groups) => layout(groups)) ?? null;
}

/** Les groupes à leur place, et les panneaux dessinés de chaque installation. */
export function arrange(suns: Counted[]): (Placed & { counts: number[] })[] {
  const whole = fitting(suns);
  if (whole) return layout(whole)!.map((group) => ({ ...group, counts: group.suns.map((sun) => sun.count) }));
  // Trop de panneaux pour le toit : chaque emplacement garde sa part de colonnes.
  const groups = free(suns);
  const columns = shared(groups.map((group) => (group.rows === 2 ? Math.ceil(group.count / 2) : group.count)), COLUMNS);
  return groups
    .map((group, index) => ({
      ...group,
      column: sum(columns.slice(0, index)),
      columns: columns[index],
      gaps: index,
      counts: shared(group.suns.map((sun) => sun.count), columns[index] * group.rows),
    }))
    .filter((group) => group.columns > 0);
}

const moved = <T extends Point[]>(points: T, [x, y]: Point): T => points.map(([a, b]) => [a + x, b + y]) as T;

/** Installations solaires et leurs panneaux, ou ``null`` : l'une n'a pas dit combien elle en a. */
export function countedOf(house: House): Counted[] | null {
  const suns = partsOf(house, "sun").map(({ key, name }): Counted => {
    const panels = settingsOf(house, key)?.panels;
    return { key, name, count: panels?.count ?? 0, location: panels?.location ?? "", rows: panels?.roof_rows, row: panels?.roof_row, order: panels?.roof_order, rank: panels?.roof_rank };
  });
  return suns.length === 0 || suns.some((sun) => sun.count < 1) ? null : suns;
}

/** Les groupes d'un toit, écrits dans la configuration de leurs installations. */
export function withRoof(configuration: Configuration, groups: Group[]): Configuration {
  return {
    ...configuration,
    devices: configuration.devices.map((settings) => {
      const order = groups.findIndex((group) => group.suns.some((sun) => sun.key === settings.key));
      if (order < 0 || !settings.panels) return settings;
      const { count, rows, row, suns } = groups[order];
      const place = { roof_rows: count > 1 ? rows : null, roof_row: rows === 1 ? row : null, roof_order: order, roof_rank: suns.findIndex((sun) => sun.key === settings.key) };
      return { ...settings, panels: { ...settings.panels, ...place } };
    }),
  };
}

/** Le toit à dessiner, ou ``null`` : une installation n'a pas dit combien elle a de panneaux. */
export function roofOf(house: House): RoofGroup[] | null {
  const suns = countedOf(house);
  return suns && drawn(arrange(suns), house);
}

export function drawn(groups: (Placed & { counts: number[] })[], house: House): RoofGroup[] {
  const spare = COLUMNS - Math.max(...groups.map((group) => group.column + group.columns));
  const start = Math.floor(spare / 2);
  const middle = Math.max(...groups.map((group) => group.gaps)) / 2;
  return groups.map((group) => {
    const x = (group.gaps - middle) * GAP + (spare % 2) * HALF;
    const shift: Point = [x, x * SLOPE];
    const owners = group.suns.flatMap((sun, at) => Array.from({ length: group.counts[at] }, () => house.devices.find((device) => device.key === sun.key)!));
    const from = start + group.column;
    const above = group.rows === 2 ? Math.min(group.columns, owners.length) : group.row === "top" ? owners.length : 0;
    const top = TOP.slice(from, from + above);
    const bottom = BOTTOM.slice(from, from + owners.length - above);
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
  return sum(suns.map((sun) => sun.count)) - sum(arrange(suns).flatMap((group) => group.counts));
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
  if (top.length === 0) return [row(bottom, 5)];
  const end = bottom.length - 1;
  return [row(top, 3), row(bottom, 5), [top[0][3], top[end][2], bottom[end][1], bottom[0][0]]];
}

export const path = (points: Point[]) => points.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(" ");
