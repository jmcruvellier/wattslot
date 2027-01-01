import { describe, expect, it } from "vitest";

import { clockHours, weatherAt, type CycleRecord, type DayWeather, type Usual } from "./data";
import { cycleShape, dayLines, hourReading } from "./model";
import { countAxis, curve, envelope, nameMarks, placeTip, type LinePoint, niceStep, toEdges } from "./plotMath";
import { dayReport, reportHour } from "./testData";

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

describe("courbe jusqu'aux bords du jour", () => {
  const hour = (at: number, y: number | null, until = at + 1): LinePoint => ({ x: (at + until) / 2, y, measured: true, span: [at, until] });
  const ends = (points: LinePoint[], from = 0) => {
    const known = toEdges(points, from, 24).filter((point) => point.y !== null);
    return [known[0]?.x, known[known.length - 1]?.x];
  };
  const day = Array.from({ length: 24 }, (_, at) => hour(at, 1));

  it("un jour entier va de 0h à 24h, aux valeurs de ses heures du bord", () => {
    const found = toEdges(day.map((point, at) => ({ ...point, y: at })), 0, 24);
    expect(found).toHaveLength(26);
    expect([found[0], found[25]]).toMatchObject([{ x: 0, y: 0 }, { x: 24, y: 23 }]);
  });

  it("une prévision faite à 6h commence à 6h, une mesure en cours s'arrête où elle en est", () => {
    expect(ends(day.slice(6), 6)).toEqual([6, 24]);
    expect(ends([hour(0, 1), hour(1, 1), hour(2, 1, 2.4), hour(3, null)])).toEqual([0, 2.2]);
    expect(ends(day.map((point, at) => (at < 3 ? { ...point, y: null } : point)))).toEqual([3.5, 24]);
    expect(toEdges([hour(0, null)], 0, 24)).toHaveLength(1);
  });
});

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

  describe("en marche", () => {
    const running: CycleRecord = { ...cycle, minutes: 27, watts: [320, 373], before_w: 2, current: "running" };
    const drawn = (item: CycleRecord, live: number | null) => curve(cycleShape(item, usual, live).points, (x) => x * 100, (y) => 1000 - y, 1000);
    const xs = (path: string) => (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter((_, i) => i % 2 === 0);

    it("finit sur la puissance du moment, sans toucher aux moyennes", () => {
      const { points } = cycleShape(running, usual, 393);
      expect(points.at(-1)).toEqual({ x: 27 / 60, y: 393, measured: false });
      expect(points.slice(2, -1).map((item) => [item.y, item.measured])).toEqual([[320, true], [373, false]]);
    });

    it("trait plein jusqu'au dernier quart d'heure clos, pointillé ensuite", () => {
      const { solid, dashed } = drawn(running, 393);
      expect(Math.max(...xs(solid))).toBeCloseTo(25, 0);
      expect([Math.min(...xs(dashed)), Math.max(...xs(dashed))]).toEqual([25, 45]);
    });

    it("premier quart d'heure : tout est provisoire depuis le départ", () => {
      const { solid, dashed } = drawn({ ...running, minutes: 8, watts: [250] }, 300);
      expect(Math.max(...xs(solid))).toBe(0);
      expect(Math.min(...xs(dashed))).toBe(0);
    });

    it("puissance du moment inconnue : la dernière moyenne ; arrêté : elle ne compte plus", () => {
      expect(cycleShape(running, usual).points.at(-1)).toMatchObject({ y: 373, measured: false });
      const stopped = cycleShape({ ...running, current: "pending" }, usual, 393).points;
      expect(stopped.some((item) => item.y === 393)).toBe(false);
      expect(stopped.find((item) => item.y === 373)?.measured).toBe(true);
    });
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

describe("du mesuré au prévu", () => {
  const t = (key: string) => key;
  const day = (measured: (hour: number) => boolean, values: Parameters<typeof dayReport>[0] = {}, own: (hour: number) => Partial<ReturnType<typeof reportHour>> = () => ({})) =>
    dayReport({ hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: measured(hour), production_kwh: Math.max(0, Math.sin(((hour - 6) / 14) * Math.PI)) * 3, consumption_kwh: 0.4 + (hour % 5) * 0.3, soc_percent: 20 + hour * 3, ...own(hour) })), soc_start_percent: 17, ...values });
  const drawn = (points: LinePoint[]) => curve(points, (x) => x * 100, (y) => 1000 - y * 10, 1000);
  /** Morceaux d'un tracé : début et fin de chacun, en heures. */
  const ranges = (path: string) =>
    path
      .split("M")
      .slice(1)
      .map((part) => {
        const n = (part.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
        return [n[0] / 100, n[n.length - 2] / 100];
      });
  const shape = (report: ReturnType<typeof day>) =>
    Object.fromEntries(dayLines(report, { solar: true, battery: true }, t).map((line) => [line.key, { solid: ranges(drawn(line.points).solid), dashed: ranges(drawn(line.points).dashed) }]));
  const all = (value: unknown) => ({ sun: value, home: value, battery: value });

  it("les pointillés commencent à la fin des mesures, pour les trois courbes", () => {
    // 10h03, mesuré jusqu'à 10h ; à 10h45 aussi, l'heure entamée n'étant pas close.
    expect(shape(day((hour) => hour < 10))).toEqual(all({ solid: [[0, 10]], dashed: [[10, 24]] }));
    // Relevés en retard : 7h, quelle que soit l'heure courante.
    expect(shape(day((hour) => hour < 7))).toEqual(all({ solid: [[0, 7]], dashed: [[7, 24]] }));
    // Première heure après minuit.
    expect(shape(day((hour) => hour < 1))).toEqual(all({ solid: [[0, 1]], dashed: [[1, 24]] }));
  });

  it("une mesure arrêtée à 10h30 : les pointillés commencent à 10h30", () => {
    const points: LinePoint[] = [
      { x: 9.5, y: 1, measured: true, span: [9, 10] },
      { x: 10.25, y: 2, measured: true, span: [10, 10.5] },
      { x: 11.5, y: 3, measured: false, span: [11, 12] },
    ];
    expect(ranges(drawn(points).solid)).toEqual([[9.5, 10.5]]);
    expect(ranges(drawn(points).dashed)).toEqual([[10.5, 11.5]]);
  });

  it("jour passé, jour à venir, et minuit à peine passé : un seul trait", () => {
    expect(shape(day(() => true, { when: "past" }))).toEqual(all({ solid: [[0, 24]], dashed: [] }));
    expect(shape(day(() => false, { when: "future" }))).toEqual(all({ solid: [], dashed: [[0, 24]] }));
    expect(shape(day(() => false))).toEqual(all({ solid: [], dashed: [[0, 24]] }));
  });

  it("heures sans mesure ni prévision : la courbe s'interrompt, rien ne la remplace", () => {
    const found = shape(day((hour) => hour < 10, {}, (hour) => (hour === 5 || hour === 6 ? { production_kwh: null, consumption_kwh: null, soc_percent: null } : {})));
    expect(found.home).toEqual({ solid: [[0, 4.5], [7.5, 10]], dashed: [[10, 24]] });
    expect(found.battery).toEqual({ solid: [[0, 5], [8, 10]], dashed: [[10, 24]] });
    // Dernière heure close sans mesure : rien ne relie les mesures d'avant à la prévision.
    const late = shape(day((hour) => hour < 10, {}, (hour) => (hour === 9 ? { consumption_kwh: null } : {})));
    expect(late.home).toEqual({ solid: [[0, 8.5]], dashed: [[10.5, 24]] });
  });

  it("la coupure ne change ni les valeurs ni le dessin, et les deux traits se touchent", () => {
    const report = day((hour) => hour < 10);
    const { points } = dayLines(report, { solar: true, battery: true }, t)[1];
    expect(points.find((point) => point.x === 9.5)?.y).toBe(report.hours[9].consumption_kwh);
    const cut = drawn(points);
    const whole = drawn(points.map((point) => ({ ...point, measured: true }))).solid;
    const heights = (path: string) => {
      const found = new Map<number, number>();
      for (const part of path.split("M").slice(1)) {
        let from = (part.split("C")[0].match(/-?[\d.]+/g) ?? []).map(Number);
        for (const step of part.split("C").slice(1)) {
          const n = (step.match(/-?[\d.]+/g) ?? []).map(Number);
          for (let k = 0; k <= 50; k += 1) {
            const u = k / 50;
            const mix = (i: number) => (1 - u) ** 3 * from[i] + 3 * (1 - u) ** 2 * u * n[i] + 3 * (1 - u) * u ** 2 * n[i + 2] + u ** 3 * n[i + 4];
            found.set(Math.round(mix(0)), mix(1));
          }
          from = n.slice(4);
        }
      }
      return found;
    };
    const [before, after] = [heights(whole), heights(cut.solid + cut.dashed)];
    for (const [x, y] of before) if (after.has(x)) expect(Math.abs(after.get(x)! - y)).toBeLessThan(0.3);
    expect(cut.solid.trim().split(" ").slice(-2).join(" ").replace(/.*C/, "")).toBe(cut.dashed.slice(1).split("C")[0]);
    // La surface sous la courbe change au même endroit.
    expect(cut.areas.map((area) => [area.measured, Number(area.d.slice(1).split(" ")[0])])).toEqual([[true, 0], [false, 1000]]);
  });

  it("le détail lu dit la même chose que le trait", () => {
    const report = day((hour) => hour < 10);
    const lines = dayLines(report, { solar: true, battery: true }, t);
    expect(hourReading(report, 9.9, lines, "fr", t)?.title).toContain("next.measured");
    expect(hourReading(report, 10.1, lines, "fr", t)?.title).toContain("next.planned");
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

  it("un graphique bas, trop étroit pour elle : dessous, la barre touchée reste visible", () => {
    const low = { ...at(85, 60, 320), height: 100 };
    expect(placeTip(low, { width: 270, height: 95 })).toEqual({ left: 0, top: 100 });
    expect(placeTip(low, { width: 150, height: 95 }).left).toBe(99);
  });

  it("de petites barres ne sont jamais couvertes : centrée au-dessus, sinon dessous", () => {
    const bars = (x: number, above: number) => ({ ...at(x, 0, 600), height: 64, above });
    expect(placeTip(bars(300, 200), { width: 150, height: 56 })).toEqual({ left: 225, top: -62 });
    expect(placeTip(bars(300, 61), { width: 150, height: 56 })).toEqual({ left: 225, top: 70 });
    expect(placeTip(bars(5, 200), { width: 150, height: 56 }).left).toBe(0);
    expect(placeTip(bars(595, 200), { width: 150, height: 56 }).left).toBe(450);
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

describe("noms des repères", () => {
  const now = (x: number) => ({ x, wide: 26 });
  const usual = (x: number) => ({ x, wide: 100 });
  const place = (...marks: { x: number; wide: number }[]) => nameMarks(marks, [50, 600], 10);

  it("éloignés : chacun centré sur son trait", () => {
    expect(place(now(200), usual(400))).toEqual([{ left: 200 }, { left: 400 }]);
  });

  it("proches : chacun contre son trait, avant comme après la durée habituelle", () => {
    expect(place(now(380), usual(400))).toEqual([
      { left: 380, side: "before" },
      { left: 400, side: "after" },
    ]);
    expect(place(now(420), usual(400))).toEqual([
      { left: 420, side: "after" },
      { left: 400, side: "before" },
    ]);
  });

  it("presque confondus : l'écart minimum, partagé", () => {
    expect(place(now(398), usual(402))).toEqual([
      { left: 395, side: "before" },
      { left: 405, side: "after" },
    ]);
  });

  it("au bord du cadre : aucun ne sort ni ne recouvre l'autre", () => {
    expect(place(now(560), usual(570))).toEqual([
      { left: 490, side: "before" },
      { left: 500, side: "after" },
    ]);
    expect(place(usual(60), now(80))).toEqual([
      { left: 100, side: "before" },
      { left: 110, side: "after" },
    ]);
  });
});

describe("pas d'un axe de montants", () => {
  it("reste au centime, sans quart de dizaine de centimes", () => {
    expect(niceStep(0.16, 7)).toBeCloseTo(0.025); // une énergie
    expect(niceStep(0.16, 7, 0.01)).toBeCloseTo(0.05);
    expect(niceStep(0.02, 5, 0.01)).toBeCloseTo(0.01);
    expect(niceStep(1.2, 5, 0.01)).toBeCloseTo(0.25);
    expect(niceStep(12, 5, 0.01)).toBeCloseTo(2.5);
  });
});
