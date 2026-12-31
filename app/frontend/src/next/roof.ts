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

// Le toit est un plan : ses points se donnent par leur place dans le rectangle des dix panneaux, de
// 0 à 1 vers la droite et vers le bas, puis passent dans l'image. Les côtés des panneaux visent ainsi
// le même point de fuite que les bords du toit, où que soit le groupe.
const PLANE: Quad = [[308, 168.5], [891.8, 137.2], [822.5, 273.8], [197.5, 283.3]];

/** Du carré unité aux quatre coins d'un quadrilatère, en perspective. */
function projection([a, b, c, d]: Quad): (u: number, v: number) => Point {
  const [x1, y1, x2, y2] = [b[0] - c[0], b[1] - c[1], d[0] - c[0], d[1] - c[1]];
  const [x3, y3] = [a[0] - b[0] + c[0] - d[0], a[1] - b[1] + c[1] - d[1]];
  const all = x1 * y2 - x2 * y1;
  const [g, h] = [(x3 * y2 - x2 * y3) / all, (x1 * y3 - x3 * y1) / all];
  return (u, v) => {
    const depth = g * u + h * v + 1;
    return [0, 1].map((axis) => ((b[axis] - a[axis] + g * b[axis]) * u + (d[axis] - a[axis] + h * d[axis]) * v + a[axis]) / depth) as Point;
  };
}

const onRoof = projection(PLANE);

type Box = [left: number, top: number, right: number, bottom: number]; // dans le plan du toit
const drawnBox = ([left, top, right, bottom]: Box): Quad => [onRoof(left, top), onRoof(right, top), onRoof(right, bottom), onRoof(left, bottom)];

const COLUMNS = 5;
const BETWEEN = { columns: 0.0072, rows: 0.034 }; // entre deux panneaux voisins
const PANEL = { width: (1 - (COLUMNS - 1) * BETWEEN.columns) / COLUMNS, height: (1 - BETWEEN.rows) / 2 };
const GAP = 0.04; // écart entre deux emplacements
const HALF = 0.05; // une colonne libre en trop : le groupe se rapproche du milieu
const EDGE = { right: 0.0031, bottom: 0.021 }; // tranche noire des panneaux

const boxOf = (row: 0 | 1, column: number, shift = 0): Box => {
  const left = column * (PANEL.width + BETWEEN.columns) + shift;
  const top = row * (PANEL.height + BETWEEN.rows);
  return [left, top, left + PANEL.width, top + PANEL.height];
};

/** Les dix panneaux de house-solar.webp, posés sur cette même grille. */
export const PICTURED: Point[][] = [0, 1].flatMap((row) => Array.from({ length: COLUMNS }, (_, column) => drawnBox(boxOf(row as 0 | 1, column))));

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
  place: string | undefined; // de sa place dans house-solar.webp à la sienne ; aucune : la même
}

/** Les panneaux d'un même emplacement, sur leur tranche et leur ombre. */
export interface RoofGroup {
  location: string;
  outlines: Point[][]; // chaque rangée d'un tenant, tranche comprise, et l'entre-deux
  shadows: Point[][];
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
    const shift = (group.gaps - middle) * GAP + (spare % 2) * HALF;
    const owners = group.suns.flatMap((sun, at) => Array.from({ length: group.counts[at] }, () => house.devices.find((device) => device.key === sun.key)!));
    const from = start + group.column;
    const above = group.rows === 2 ? Math.min(group.columns, owners.length) : group.row === "top" ? owners.length : 0;
    const cells = owners.map((_, at): [0 | 1, number] => (at < above ? [0, from + at] : [1, from + at - above]));
    const blocks = blocksOf(cells.map(([row, column]) => boxOf(row, column, shift)));
    return {
      location: group.location,
      outlines: blocks.map(([left, up, right, down]) => drawnBox([left, up, right + EDGE.right, down + EDGE.bottom])),
      // Deux passes, l'une plus large : l'ombre s'éclaircit vers son bord.
      shadows: blocks.flatMap(([left, up, right, down]) => [0.006, 0.01].map((far) => drawnBox([left + 0.002, up + 0.02, right + far, down + far * 4.8]))),
      panels: cells.map(([row, column], at) => {
        const corners = drawnBox(boxOf(row, column, shift));
        return { device: owners[at], corners, place: shift === 0 ? undefined : carried(drawnBox(boxOf(row, column)), corners) };
      }),
    };
  });
}

/** Chaque rangée d'un tenant, puis la fente entre les deux là où elles se font face. */
function blocksOf(boxes: Box[]): Box[] {
  const rows = [...new Set(boxes.map(([, top]) => top))].map((top): Box => {
    const row = boxes.filter((box) => box[1] === top);
    return [Math.min(...row.map((box) => box[0])), top, Math.max(...row.map((box) => box[2])), row[0][3]];
  });
  const [upper, lower] = rows;
  return lower ? [...rows, [Math.max(upper[0], lower[0]), upper[3], Math.min(upper[2], lower[2]), lower[1]]] : rows;
}

/** Transformation de l'image qui pose un panneau à une autre place. Un si petit quadrilatère se
 * passe de perspective : son centre et ses deux directions suffisent. */
function carried(from: Quad, to: Quad): string {
  const axes = ([a, b, c, d]: Quad) => ({
    across: [(b[0] - a[0] + c[0] - d[0]) / 2, (b[1] - a[1] + c[1] - d[1]) / 2],
    down: [(d[0] - a[0] + c[0] - b[0]) / 2, (d[1] - a[1] + c[1] - b[1]) / 2],
    center: [(a[0] + b[0] + c[0] + d[0]) / 4, (a[1] + b[1] + c[1] + d[1]) / 4],
  });
  const [old, now] = [axes(from), axes(to)];
  const all = old.across[0] * old.down[1] - old.down[0] * old.across[1];
  const [a, b] = [0, 1].map((axis) => (now.across[axis] * old.down[1] - now.down[axis] * old.across[1]) / all);
  const [c, d] = [0, 1].map((axis) => (now.down[axis] * old.across[0] - now.across[axis] * old.down[0]) / all);
  const e = now.center[0] - a * old.center[0] - c * old.center[1];
  const f = now.center[1] - b * old.center[0] - d * old.center[1];
  return `matrix(${[a, b, c, d, e, f].map((value) => Number(value.toFixed(5))).join(" ")})`;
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

export const path = (points: Point[]) => points.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(" ");
