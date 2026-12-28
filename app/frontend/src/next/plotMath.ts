// Géométrie des graphiques du nouveau design : taille du cadre, pas des axes, tracé des courbes.

import { useCallback, useEffect, useState } from "react";

export interface LinePoint {
  x: number;
  y: number | null;
  measured: boolean;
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
  weight?: "strong" | "light"; // courbe choisie parmi plusieurs, ou une des autres
}

/** Ce que montre la lecture au doigt. */
export interface Reading {
  title: string;
  rows: { label: string; value: string; color?: string }[];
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

/** Pas d'axe rond (1, 2, 2,5 ou 5 × 10ⁿ) pour au plus ``count`` graduations. */
export function niceStep(max: number, count: number): number {
  const raw = max / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((factor) => factor * power >= raw - 1e-9) ?? 10) * power;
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

/** Tracés d'une courbe, coupés aux valeurs absentes : un trou reste un trou. ``strict`` : le trait
 * n'est plein qu'entre deux valeurs établies. */
export function curve(points: LinePoint[], sx: (x: number) => number, sy: (y: number) => number, base: number, strict = false): Paths {
  const paths: Paths = { solid: "", dashed: "", areas: [] };
  const runs: LinePoint[][] = [[]];
  for (const point of points) {
    if (point.y === null) {
      if (runs[runs.length - 1].length > 0) runs.push([]);
    } else runs[runs.length - 1].push(point);
  }
  for (const run of runs) {
    if (run.length < 2) continue;
    const at = run.map((point): [number, number] => [sx(point.x), sy(point.y ?? 0)]);
    const slope = tangents(at);
    const kindOf = (i: number) => (run[i + 1].measured && (!strict || run[i].measured) ? "solid" : "dashed");
    let previous: "solid" | "dashed" | null = null;
    for (let i = 0; i < at.length - 1; i += 1) {
      const kind = kindOf(i);
      const [x0, y0] = at[i];
      const [x1, y1] = at[i + 1];
      const third = (x1 - x0) / 3;
      const step = `C${(x0 + third).toFixed(1)} ${(y0 + slope[i] * third).toFixed(1)} ${(x1 - third).toFixed(1)} ${(y1 - slope[i + 1] * third).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
      const start = `${x0.toFixed(1)} ${y0.toFixed(1)}`;
      if (previous !== kind) {
        paths[kind] += `M${start}`;
        paths.areas.push({ d: `M${x0.toFixed(1)} ${base}L${start}`, measured: kind === "solid" });
      }
      paths[kind] += step;
      const area = paths.areas[paths.areas.length - 1];
      area.d += step;
      const last = i === at.length - 2 || kindOf(i + 1) !== kind;
      if (last) area.d += `L${x1.toFixed(1)} ${base}Z`;
      previous = kind;
    }
  }
  return paths;
}

/** Place d'une infobulle dans son cadre : à côté du point lu (du côté où elle tient), un peu
 * au-dessus du pointeur. Trop large pour les deux côtés (téléphone) : en haut ou en bas, là où
 * elle cache le moins de valeurs. */
export function placeTip(
  at: { x: number; y: number; lift: number; width: number; height: number; avoid: number[] },
  own: { width: number; height: number },
): { left: number; top: number } {
  const GAP = 14;
  const within = (value: number, most: number) => Math.max(0, Math.min(value, Math.max(0, most)));
  const [right, left] = [at.x + GAP, at.x - GAP - own.width];
  const above = at.y - at.lift - own.height;
  const top = within(above >= 0 ? above : at.y + at.lift, at.height - own.height);
  if (right + own.width <= at.width) return { left: right, top };
  if (left >= 0) return { left, top };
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
