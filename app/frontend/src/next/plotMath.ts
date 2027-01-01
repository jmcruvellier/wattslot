// Géométrie des graphiques du nouveau design : taille du cadre, pas des axes, tracé des courbes.

import { useCallback, useEffect, useState } from "react";

export interface LinePoint {
  x: number;
  y: number | null;
  measured: boolean;
  span?: [number, number]; // période que couvre la valeur : une moyenne d'heure est posée au milieu, un niveau à la fin
}

/** Une moyenne d'heure est posée au milieu : la première et la dernière se prolongent jusqu'aux
 * bords, si leur heure va jusque-là. Une mesure en cours s'arrête où elle en est. */
export function toEdges(points: LinePoint[], from: number, to: number): LinePoint[] {
  const known = points.filter((point) => point.y !== null);
  const [first, last] = [known[0], known[known.length - 1]];
  const near = (a: number | undefined, b: number) => a !== undefined && Math.abs(a - b) < 0.03;
  return [
    ...(first && first.x > from && near(first.span?.[0], from) ? [{ ...first, x: from }] : []),
    ...points,
    ...(last && last.x < to && near(last.span?.[1], to) ? [{ ...last, x: to }] : []),
  ];
}

export interface Line {
  key: string;
  label: string;
  color: string;
  unit: string;
  points: LinePoint[];
  right?: boolean; // axe de droite : en % (0 à 100), ou des nombres entiers (``dots``)
  dots?: boolean; // nombres entiers sur leur propre axe de droite : un point par valeur, creux s'il n'est qu'un minimum
  area?: boolean;
  dashes?: boolean; // tirets longs : une prévision à côté de la courbe du jour, dont la suite est en points
  marked?: boolean; // un point sur chaque valeur : deux ou trois ne font pas une courbe
  weight?: "strong" | "light"; // courbe choisie parmi plusieurs, ou une des autres
}

/** Ce que montre la lecture au doigt. */
export interface Reading {
  title: string;
  columns?: string[]; // titres de ``value``, de ``last`` s'il y en a, et de ``planned``, dans l'heure entamée
  rows: { key?: string; label: string; value: string; last?: string; planned?: string; until?: string; color?: string }[];
}

/** Place du nom de chaque repère vertical : centré sur son trait. Deux repères trop proches gardent
 * chacun son nom contre son trait, l'un à gauche et l'autre à droite (29/12/2026 : écartés en bloc,
 * ils ne tombaient plus en face). ``left`` est le bord que ``side`` désigne, ou le milieu. */
export function nameMarks(marks: { x: number; wide: number }[], [low, high]: [number, number], gap: number): { left: number; side?: "before" | "after" }[] {
  const found: { left: number; side?: "before" | "after" }[] = marks.map(({ x, wide }) => ({ left: Math.min(high - wide / 2, Math.max(low + wide / 2, x)) }));
  const order = marks.map((_, i) => i).sort((a, b) => marks[a].x - marks[b].x);
  order.slice(1).forEach((after, i) => {
    const before = order[i];
    const [a, b] = [marks[before], marks[after]];
    if (found[before].side || found[after].left - found[before].left >= (a.wide + b.wide) / 2 + gap) return;
    // Traits presque confondus : juste de quoi ne pas se toucher. Au bord du cadre, il passe d'abord.
    const middle = (a.x + b.x) / 2;
    const start = Math.max(a.wide + gap, Math.min(high - b.wide, Math.max(b.x, middle + gap / 2)));
    const end = Math.max(a.wide, Math.min(start - gap, a.x, middle - gap / 2));
    found[before] = { left: end, side: "before" };
    found[after] = { left: start, side: "after" };
  });
  return found;
}

/** Taille d'un cadre, et l'agrandissement du texte qui s'y écrit (1 jusqu'à 15 px). */
export function useSize(): [{ width: number; height: number; zoom: number }, (node: HTMLElement | null) => void] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0, zoom: 1 });
  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSize({ width: node.clientWidth, height: node.clientHeight, zoom: Math.max(1, (parseFloat(getComputedStyle(node).fontSize) || 15) / 15) }));
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [size, useCallback((element: HTMLElement | null) => setNode(element), [])];
}

/** Pas d'axe rond (1, 2, 2,5 ou 5 × 10ⁿ) pour au plus ``count`` graduations. ``least`` : plus petit
 * pas, dont il reste un multiple ; le centime d'un montant, « 0,025 € » n'étant pas un prix à lire. */
export function niceStep(max: number, count: number, least = 0): number {
  const raw = Math.max(max / Math.max(1, count), least);
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw - 1e-9 && (least === 0 || Math.abs((factor * power) / least - Math.round((factor * power) / least)) < 1e-6)) ?? 10) * power;
}

/** Tangentes d'une courbe monotone (Fritsch-Carlson) : elle passe par les points sans les
 * dépasser, donc sans creux ni bosse que la mesure n'a pas. */
function tangents(points: [number, number][]): number[] {
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0] || 1));
  const found = points.map((_, i) => {
    if (i === 0) return slopes[0] ?? 0;
    if (i === points.length - 1) return slopes[i - 1];
    return slopes[i - 1] * slopes[i] <= 0 ? 0 : (slopes[i - 1] + slopes[i]) / 2;
  });
  slopes.forEach((slope, i) => {
    if (slope === 0) {
      found[i] = 0;
      found[i + 1] = 0;
      return;
    }
    const [a, b] = [found[i] / slope, found[i + 1] / slope];
    const size = a * a + b * b;
    if (size > 9) {
      const scale = 3 / Math.sqrt(size);
      found[i] = scale * a * slope;
      found[i + 1] = scale * b * slope;
    }
  });
  return found;
}

export interface Paths {
  solid: string;
  dashed: string;
  areas: { d: string; measured: boolean }[];
}

const COUNT_STEPS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50];

/** Axe de nombres entiers posé sur les ``rows`` intervalles de l'axe de gauche : une graduation par
 * ligne, ou une ligne sur deux, sur trois… ; le plafond le plus proche au-dessus de ``max``. */
export function countAxis(max: number, rows: number): { top: number; levels: number[] } {
  const most = Math.max(2, max); // un cycle par jour : une courbe au milieu, pas collée en haut
  const found = Array.from({ length: Math.max(1, rows) }, (_, i) => i + 1)
    .filter((count) => rows % count === 0 || count === 1)
    .map((count) => ({ count, step: COUNT_STEPS.find((step) => step * count >= most) ?? Math.ceil(most / count / 10) * 10 }));
  const best = found.reduce((a, b) => (b.step * b.count <= a.step * a.count ? b : a));
  const top = best.step * best.count;
  // Une seule graduation au-dessus de zéro : la moitié aussi, si elle est entière.
  const step = best.count === 1 && top % 2 === 0 ? top / 2 : best.step;
  return { top, levels: Array.from({ length: top / step + 1 }, (_, i) => i * step) };
}

/** Limite entre mesuré et prévu, de ``a`` à ``b`` : la fin (ou le début) de la période mesurée, où
 * que soient posés les points. Sans période connue, le trait est celui du point d'arrivée. */
function frontier(a: LinePoint, b: LinePoint): number {
  const edge = a.measured ? a.span?.[1] : b.span?.[0];
  return edge === undefined ? a.x : Math.max(a.x, Math.min(b.x, edge));
}

type Spot = [number, number];
const between = (a: Spot, b: Spot, u: number): Spot => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];

/** Une courbe de Bézier coupée en deux à ``u`` : les deux morceaux ont exactement son dessin. */
function split([p0, p1, p2, p3]: Spot[], u: number): [Spot[], Spot[]] {
  const [a, b, c] = [between(p0, p1, u), between(p1, p2, u), between(p2, p3, u)];
  const [d, e] = [between(a, b, u), between(b, c, u)];
  const middle = between(d, e, u);
  return [[p0, a, d, middle], [middle, e, c, p3]];
}

/** Tracés d'une courbe, coupés aux valeurs absentes : un trou reste un trou. Le trait plein couvre
 * la période mesurée, le pointillé la prévision ; ``strict`` : plein seulement entre deux valeurs
 * établies. */
export function curve(points: LinePoint[], sx: (x: number) => number, sy: (y: number) => number, base: number, strict = false): Paths {
  const paths: Paths = { solid: "", dashed: "", areas: [] };
  const runs: LinePoint[][] = [[]];
  for (const point of points) {
    if (point.y === null) {
      if (runs[runs.length - 1].length > 0) runs.push([]);
    } else runs[runs.length - 1].push(point);
  }
  const text = ([x, y]: Spot) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  for (const run of runs) {
    if (run.length < 2) continue;
    const at = run.map((point): Spot => [sx(point.x), sy(point.y ?? 0)]);
    const slope = tangents(at);
    const pieces: { solid: boolean; spots: Spot[] }[] = [];
    for (let i = 0; i < at.length - 1; i += 1) {
      const [a, b] = [run[i], run[i + 1]];
      const third = (at[i + 1][0] - at[i][0]) / 3;
      const spots: Spot[] = [at[i], [at[i][0] + third, at[i][1] + slope[i] * third], [at[i + 1][0] - third, at[i + 1][1] - slope[i + 1] * third], at[i + 1]];
      const u = strict || a.measured === b.measured ? 0 : (frontier(a, b) - a.x) / (b.x - a.x || 1);
      if (u > 0 && u < 1) {
        const [before, after] = split(spots, u);
        pieces.push({ solid: a.measured, spots: before }, { solid: b.measured, spots: after });
      } else pieces.push({ solid: u >= 1 ? a.measured : b.measured && (!strict || a.measured), spots });
    }
    pieces.forEach(({ solid, spots: [p0, p1, p2, p3] }, i) => {
      const kind = solid ? "solid" : "dashed";
      const step = `C${text(p1)} ${text(p2)} ${text(p3)}`;
      if (pieces[i - 1]?.solid !== solid) {
        paths[kind] += `M${text(p0)}`;
        paths.areas.push({ d: `M${p0[0].toFixed(1)} ${base}L${text(p0)}`, measured: solid });
      }
      paths[kind] += step;
      const area = paths.areas[paths.areas.length - 1];
      area.d += step;
      if (pieces[i + 1]?.solid !== solid) area.d += `L${p3[0].toFixed(1)} ${base}Z`;
    });
  }
  return paths;
}

/** Place d'une infobulle dans son cadre : à côté du point lu (du côté où elle tient), un peu
 * au-dessus du pointeur. Trop large pour les deux côtés (téléphone) : en haut ou en bas, là où
 * elle cache le moins de valeurs, ou sous un graphique bas, qu'elle cacherait en entier.
 * ``above``, la place libre au-dessus du cadre : de petites barres, qu'elle ne couvre jamais ; centrée
 * sur la barre lue, au-dessus si elle y tient, sinon dessous. */
export function placeTip(
  at: { x: number; y: number; lift: number; width: number; height: number; avoid: number[]; above?: number },
  own: { width: number; height: number },
): { left: number; top: number } {
  const GAP = 14;
  const CLEAR = 6;
  const LOW = 130; // plus bas que tous les graphiques à hauteur ordinaire (.nx-plot)
  const within = (value: number, most: number) => Math.max(0, Math.min(value, Math.max(0, most)));
  if (at.above !== undefined)
    return { left: within(at.x - own.width / 2, at.width - own.width), top: at.above >= own.height + CLEAR ? -own.height - CLEAR : at.height + CLEAR };
  const [right, left] = [at.x + GAP, at.x - GAP - own.width];
  const above = at.y - at.lift - own.height;
  const top = within(above >= 0 ? above : at.y + at.lift, at.height - own.height);
  if (right + own.width <= at.width) return { left: right, top };
  if (left >= 0) return { left, top };
  if (at.height < LOW) return { left: within(at.x - own.width / 2, at.width - own.width), top: at.height };
  const bottom = Math.max(0, at.height - own.height);
  const hidden = (from: number) => at.avoid.filter((y) => y > from - 6 && y < from + own.height + 6).length;
  const low = hidden(bottom) < hidden(0) || (hidden(bottom) === hidden(0) && at.y < at.height / 2);
  return { left: within(at.x - own.width / 2, at.width - own.width), top: low ? bottom : 0 };
}

/** Contour de la plage habituelle, lissé comme la courbe mesurée et passant par chaque valeur. Là
 * où les deux bords lissés se croiseraient, ils vont droit d'une valeur à l'autre. */
export function envelope(band: { x: number; low: number; high: number }[], sx: (x: number) => number, sy: (y: number) => number): string {
  const lows = band.map((item): [number, number] => [sx(item.x), sy(item.low)]);
  const highs = band.map((item): [number, number] => [sx(item.x), sy(item.high)]);
  const [low, high] = [tangents(lows), tangents(highs)];
  const steps = band.slice(1).map((_, i) => {
    const third = (lows[i + 1][0] - lows[i][0]) / 3;
    const controls = (points: [number, number][], slope: number[]) => [points[i][1] + slope[i] * third, points[i + 1][1] - slope[i + 1] * third];
    let [bottom, top] = [controls(lows, low), controls(highs, high)];
    // À l'écran, le bord haut a la plus petite ordonnée.
    if (top[0] > bottom[0] || top[1] > bottom[1]) {
      const straight = ([[, y0], [, y1]]: [number, number][]) => [y0 + (y1 - y0) / 3, y1 - (y1 - y0) / 3];
      [bottom, top] = [straight([lows[i], lows[i + 1]]), straight([highs[i], highs[i + 1]])];
    }
    return { x: [lows[i][0] + third, lows[i + 1][0] - third], bottom, top };
  });
  const n = (value: number) => value.toFixed(1);
  const there = steps.map(({ x, top }, i) => `C${n(x[0])} ${n(top[0])} ${n(x[1])} ${n(top[1])} ${n(highs[i + 1][0])} ${n(highs[i + 1][1])}`);
  const back = steps.map(({ x, bottom }, i) => `C${n(x[1])} ${n(bottom[1])} ${n(x[0])} ${n(bottom[0])} ${n(lows[i][0])} ${n(lows[i][1])}`).reverse();
  const last = lows[lows.length - 1];
  return `M${n(highs[0][0])} ${n(highs[0][1])}${there.join("")}L${n(last[0])} ${n(last[1])}${back.join("")}Z`;
}
