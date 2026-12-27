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
  right?: boolean; // axe de droite, en % (0 à 100)
  area?: boolean;
}

/** Ce que montre la lecture au doigt. */
export interface Reading {
  title: string;
  rows: { label: string; value: string; color?: string }[];
}

/** Taille d'un cadre, et l'agrandissement du texte qui s'y écrit (1 jusqu'à 18 px). */
export function useSize(): [{ width: number; height: number; zoom: number }, (node: HTMLElement | null) => void] {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0, zoom: 1 });
  useEffect(() => {
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSize({ width: node.clientWidth, height: node.clientHeight, zoom: Math.max(1, (parseFloat(getComputedStyle(node).fontSize) || 18) / 18) }));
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

/** Tracés d'une courbe, coupés aux valeurs absentes : un trou reste un trou. */
export function curve(points: LinePoint[], sx: (x: number) => number, sy: (y: number) => number, base: number): Paths {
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
    let previous: "solid" | "dashed" | null = null;
    for (let i = 0; i < at.length - 1; i += 1) {
      const kind = run[i + 1].measured ? "solid" : "dashed";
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
      const last = i === at.length - 2 || (run[i + 2].measured ? "solid" : "dashed") !== kind;
      if (last) area.d += `L${x1.toFixed(1)} ${base}Z`;
      previous = kind;
    }
  }
  return paths;
}
