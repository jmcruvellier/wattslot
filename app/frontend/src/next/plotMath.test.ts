import { describe, expect, it } from "vitest";

import { clockHours, weatherAt, type CycleRecord, type DayWeather, type Usual } from "./data";
import { cycleShape } from "./model";
import { countAxis, curve, envelope, placeTip } from "./plotMath";
import { reportHour } from "./testData";

/** Ordonnées le long d'un contour « M… C… L… C… Z » : bord haut, puis bord bas remis à l'endroit. */
function edges(path: string): { top: [number, number][]; bottom: [number, number][] } {
  const walk = (part: string, from: [number, number]) => {
    const found: [number, number][] = [from];
    let at = from;
    for (const step of part.split("C").slice(1)) {
      const n = (step.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      for (let k = 1; k <= 20; k += 1) {
        const u = k / 20;
        const mix = (a: number, b: number, c: number, d: number) => (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b + 3 * (1 - u) * u ** 2 * c + u ** 3 * d;
        found.push([mix(at[0], n[0], n[2], n[4]), mix(at[1], n[1], n[3], n[5])]);
      }
      at = [n[4], n[5]];
    }
    return found;
  };
  const pair = (text: string) => (text.match(/-?\d+(?:\.\d+)?/g) ?? []).slice(0, 2).map(Number) as [number, number];
  const [there, back] = path.replace("Z", "").split("L");
  return { top: walk(there, pair(there)), bottom: walk(back, pair(back)).reverse() };
}

describe("plage habituelle lissée", () => {
  const sx = (x: number) => x * 100;
  const sy = (y: number) => 1000 - y;

  it.each([
    ["pic étroit", [0, 1900, 100, 90], [0, 1200, 80, 90]],
    ["bords confondus par endroits", [100, 100, 900, 100], [100, 100, 100, 100]],
    ["bords en sens contraires", [500, 900, 520, 1500], [500, 100, 510, 20]],
    ["à zéro", [0, 0, 40, 0], [0, 0, 0, 0]],
  ])("%s : ni croisement, ni valeur négative, ni dépassement", (_, highs, lows) => {
    const band = highs.map((high, x) => ({ x, low: lows[x], high }));
    const { top, bottom } = edges(envelope(band, sx, sy));
    expect(top).toHaveLength(bottom.length);
    top.forEach(([x, y], i) => {
      expect(bottom[i][0]).toBeCloseTo(x, 0);
      expect(y).toBeLessThanOrEqual(bottom[i][1] + 0.2); // le bord haut reste au-dessus
      expect(bottom[i][1]).toBeLessThanOrEqual(1000.1); // jamais sous zéro watt
      expect(y).toBeGreaterThanOrEqual(sy(Math.max(...highs)) - 0.1); // pas de bosse inventée
    });
    // Elle passe par chaque valeur : les pics gardent leur hauteur.
    band.forEach((item, i) => expect(top[i * 20][1]).toBeCloseTo(sy(item.high), 0));
  });
});

describe("courbe d'un cycle", () => {
  const cycle: CycleRecord = { start: "", end: "", minutes: 50, energy_kwh: 0.7, mean_w: 840, unusual: null, verdict: null, watts: [1800, 300, 900, 60] };
  const usual: Usual = { cycles: 5, minutes: 60, energy_kwh: 0.8, mean_w: 800, low_w: [1200, 200, 700, 40], high_w: [2000, 500, 1000, 80] };

  it("montre l'arrêt, le départ et la fin réelle, sans toucher aux mesures", () => {
    const before = JSON.stringify([cycle, usual]);
    const { points, band } = cycleShape({ ...cycle, before_w: 5, after_w: 4 }, usual);
    expect(points[0]).toEqual({ x: -0.25, y: 5, measured: true });
    expect(points.find((item) => item.x === 0)?.y).toBe(5);
    expect(points.filter((item) => item.x > 0 && item.x < 50 / 60).map((item) => item.y)).toEqual(cycle.watts);
    expect(points.at(-2)).toEqual({ x: 50 / 60, y: 4, measured: true });
    expect(points.every((item, i) => i === 0 || item.x > points[i - 1].x)).toBe(true);
    expect(band?.slice(1, -1).map((item) => [item.low, item.high])).toEqual(usual.high_w.map((high, i) => [usual.low_w[i], high]));
    expect(JSON.stringify([cycle, usual])).toBe(before);
  });

  it("sans mesure autour, le raccord est dit non mesuré", () => {
    const { points } = cycleShape(cycle, null);
    expect(points[0]).toMatchObject({ x: 0, measured: false });
    expect(points.at(-1)).toMatchObject({ x: 50 / 60, measured: false });
  });
});

describe("nombres entiers sur l'axe de droite", () => {
  it("plafond au-dessus du maximum, graduations entières sur les lignes de gauche", () => {
    expect(countAxis(27, 3)).toEqual({ top: 30, levels: [0, 10, 20, 30] });
    expect(countAxis(27, 5)).toEqual({ top: 30, levels: [0, 6, 12, 18, 24, 30] });
    expect(countAxis(2, 5)).toEqual({ top: 2, levels: [0, 1, 2] });
    expect(countAxis(0, 4)).toEqual({ top: 2, levels: [0, 1, 2] });
    for (let rows = 1; rows <= 7; rows++)
      for (let max = 0; max <= 700; max++) {
        const { top, levels } = countAxis(max, rows);
        expect(top).toBeGreaterThanOrEqual(max);
        expect(levels.every(Number.isInteger)).toBe(true);
        expect(levels.at(-1)).toBe(top);
      }
  });

  it("trait plein seulement entre deux nombres établis, trou laissé, aucun dépassement", () => {
    const values: [number | null, boolean][] = [[4, false], [0, false], [3, true], [3, true], [null, true], [0, true], [2, true], [0, true]];
    const points = values.map(([y, measured], x) => ({ x, y, measured }));
    const { solid, dashed } = curve(points, (x) => x * 10, (y) => 100 - y * 10, 100, true);
    expect(dashed.match(/M/g)).toHaveLength(1);
    expect(dashed.match(/C/g)).toHaveLength(2);
    expect(solid.match(/M/g)).toHaveLength(2);
    expect(solid.match(/C/g)).toHaveLength(3);
    // Les poignées d'une courbe de Bézier l'enferment : aucune ordonnée sous zéro ni au-dessus du plus grand.
    const heights = [...(solid + dashed).matchAll(/-?[\d.]+ (-?[\d.]+)/g)].map((item) => Number(item[1]));
    expect(Math.max(...heights)).toBeLessThanOrEqual(100);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(60);
  });
});

describe("place de l'infobulle", () => {
  const own = { width: 150, height: 90 };
  const at = (x: number, y: number, width = 600) => ({ x, y, lift: 12, width, height: 250, avoid: [] });

  it("suit le pointeur sur les deux axes et ne cache pas la ligne lue", () => {
    expect(placeTip(at(100, 200), own)).toEqual({ left: 114, top: 98 });
    expect(placeTip(at(100, 150), own).top).toBe(48);
    expect(placeTip(at(560, 200), own).left).toBe(560 - 14 - 150);
  });

  it("reste toujours dans le cadre", () => {
    for (const width of [170, 320, 600])
      for (let x = 0; x <= width; x += 10)
        for (let y = 0; y <= 250; y += 10) {
          const { left, top } = placeTip(at(x, y, width), own);
          expect(left).toBeGreaterThanOrEqual(0);
          expect(top).toBeGreaterThanOrEqual(0);
          expect(left + own.width).toBeLessThanOrEqual(width);
          expect(top + own.height).toBeLessThanOrEqual(250);
        }
  });
});

describe("heures d'un jour", () => {
  it("passage à l'heure d'hiver : l'heure répétée est additionnée, le niveau est celui de la fin", () => {
    const hours = [0, 1, 2, 2, 3].map((hour, i) => reportHour(hour, { consumption_kwh: 0.5, soc_percent: 50 - i, price_eur_kwh: 0.2 }));
    const found = clockHours(hours);
    expect(found.map((item) => item.hour)).toEqual([0, 1, 2, 3]);
    expect(found[2]).toMatchObject({ consumption_kwh: 1, soc_percent: 47, price_eur_kwh: 0.2, span: 2 });
  });

  it("passage à l'heure d'été : l'heure absente reste absente", () => {
    const hours = [0, 1, 3, 4].map((hour) => reportHour(hour));
    expect(clockHours(hours)).toEqual(hours);
  });

  it("une heure sans relevé n'a pas de temps inventé", () => {
    const weather = { hours: [{ hour: 6, condition: "sunny", temperature: 12, past: true, source: "observed" }] } as unknown as DayWeather;
    expect(weatherAt(weather, 6)?.temperature).toBe(12);
    expect(weatherAt(weather, 7)).toBeNull();
    expect(weatherAt(null, 6)).toBeNull();
  });
});
