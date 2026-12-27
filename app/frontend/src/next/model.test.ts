import { describe, expect, it } from "vitest";

import { setNumberLanguage } from "../plan/format";
import { TODAY } from "../plan/testViews";
import type { Bar, TimelineRow } from "../plan/types";
import { coverageOf, dayLines, dayRows, floors, floorShares, hourReading, labelSides, offPeak, power, sum } from "./model";
import { balance, dayReport, house, reportHour } from "./testData";

const t = (key: string, params?: Record<string, string | number>) => (params ? `${key} ${Object.values(params).join(" ")}` : key);

function bar(start: number, end: number, kwh: number, values: Partial<Bar> = {}): Bar {
  return { start_hour: start, end_hour: end, energy_kwh: kwh, action: null, mode: null, carried: false, ...values } as Bar;
}

function row(values: Partial<TimelineRow>): TimelineRow {
  return { device: "Voiture", kind: "cycle", planned: [], actual: [], phase: null, batteries: [], type: null, follows: null, ...values } as TimelineRow;
}

function view(rows: TimelineRow[]) {
  return { ...TODAY, timeline: { ...TODAY.timeline, rows, statuses: [] } };
}

const BATTERY = row({
  device: "Batterie",
  kind: "battery",
  actual: [bar(8, 14, 5, { action: "charge" }), bar(10, 11, 0.7, { action: "discharge" })],
  planned: [bar(13, 15, 2, { action: "charge" }), bar(19, 23, 4, { action: "discharge" })],
});

describe("lignes d'un jour", () => {
  it("un départ qui passe minuit garde son heure de fin réelle", () => {
    const [found] = dayRows(dayReport(), view([row({ planned: [bar(22, 25, 7)] })]), house(), 14.5, "fr", t);
    expect(found.segs).toHaveLength(1);
    expect(found.segs[0]).toMatchObject({ start: 22, end: 25, state: "planned" });
    expect(found.when).not.toContain("25");
  });

  it("un départ prévu et passé sans mesure est dit manqué, jamais fait", () => {
    const [found] = dayRows(dayReport(), view([row({ planned: [bar(9, 11, 1)] })]), house(), 14.5, "fr", t);
    expect(found.segs[0].state).toBe("missed");
  });

  it("la décharge au milieu d'une charge reste visible, et l'énergie ne s'écrit qu'une fois", () => {
    const [found] = dayRows(dayReport(), view([BATTERY]), house(), 14.5, "fr", t);
    const charge = found.segs.filter((item) => item.sign === 1 && item.state === "done");
    expect(charge.map((item) => [item.start, item.end])).toEqual([
      [8, 10],
      [11, 14],
    ]);
    expect(charge.filter((item) => !item.quiet)).toHaveLength(1);
    // Ce qui reste à venir seulement : la demi-heure d'après maintenant.
    expect(found.segs.find((item) => item.state === "planned")).toMatchObject({ start: 14.5, end: 15, kwh: 0.5 });
  });

  it("sans batterie dans la maison, aucune ligne de batterie", () => {
    expect(dayRows(dayReport(), view([BATTERY]), house({ battery: false }), 14.5, "fr", t)).toEqual([]);
  });

  it("chaque groupe de batteries dit son propre niveau", () => {
    const phases = [2, 3].map((phase) => ({ ...BATTERY, device: `Batterie ${phase}`, phase }));
    const curve = (phase: number, level: number) => ({
      phase,
      key: null,
      name: null,
      planned: Array.from({ length: 24 }, (_, hour) => (hour === 16 ? level : 40)),
      actual: Array.from({ length: 24 }, (_, hour) => (hour < 14 ? 40 : null)),
      midnight_percent: 40,
    });
    const shown = { ...view(phases), battery_curves: [curve(2, 100), curve(3, 80)] };
    const found = dayRows(dayReport(), shown, house(), 14.5, "fr", t);
    expect(found.map((item) => item.when)).toEqual(["next.full_at 17h", "next.highest_at 80 17h"]);
  });

  it("un jour passé sans vue gardée montre ses mesures, la batterie en dernier", () => {
    const rows = [
      { key: "b", device: "Batterie", kind: "battery", type: null, actual: [bar(8, 12, 3, { action: "charge" })] },
      { key: "w", device: "Lave-linge", kind: "cycle", type: null, actual: [bar(10, 11, 0.8)] },
    ];
    const report = dayReport({ when: "past", view: null, rows: rows as never });
    expect(dayRows(report, undefined, house(), null, "fr", t).map((item) => item.name)).toEqual(["Lave-linge", "Batterie"]);
  });
});

describe("étiquettes des blocs", () => {
  const seg = (start: number, end: number, extra = {}) => ({
    start,
    end,
    kwh: 1,
    total: null,
    state: "done" as const,
    sign: 0 as const,
    cycle: null,
    carried: false,
    ...extra,
  });

  it("dedans si elle tient, sinon à côté, jamais sur le bloc voisin", () => {
    expect(labelSides([seg(2, 8)], 600, t)).toEqual(["in"]);
    expect(labelSides([seg(2, 3)], 600, t)).toEqual(["right"]);
    expect(labelSides([seg(22.5, 23.5)], 600, t)).toEqual(["left"]);
    expect(labelSides([seg(0, 1), seg(1.5, 2.5), seg(3, 4)], 600, t)[1]).toBeNull();
    // Un texte plus grand ne tient plus dans le même bloc.
    expect(labelSides([seg(2, 4.5)], 600, t, 6)).toEqual(["in"]);
    expect(labelSides([seg(2, 4.5)], 600, t, 9)).toEqual(["right"]);
  });
});

describe("valeurs", () => {
  it("une valeur inconnue n'est jamais remplacée par zéro", () => {
    expect(sum(null, null)).toBeNull();
    expect(sum(null, 2)).toBe(2);
    const report = dayReport({ soc_start_percent: null, hours: [reportHour(0, { consumption_kwh: null, production_kwh: null, soc_percent: null, import_kwh: null, export_kwh: null })] });
    const lines = dayLines(report, { solar: true, battery: true }, t);
    expect(lines.flatMap((line) => line.points.map((point) => point.y)).every((y) => y === null)).toBe(true);
    const reading = hourReading(report, 0.5, lines, "fr", t);
    expect(reading?.rows.every((item) => item.value.startsWith("—"))).toBe(true);
  });

  it("watts sous 1 kW, kilowatts au-delà", () => {
    setNumberLanguage("fr");
    expect(power(464)).toBe("464 W");
    expect(power(-2816)).toBe("2,8 kW");
  });

  it("sans solaire ni batterie, seule la consommation est tracée", () => {
    expect(dayLines(dayReport(), { solar: false, battery: false }, t).map((line) => line.key)).toEqual(["home"]);
  });

  it("étages de la maison : seulement les sources connues, prix inconnu à part", () => {
    const found = floors(balance({ solar_kwh: 0, grid_peak_kwh: 5, grid_off_peak_kwh: 2, grid_unpriced_kwh: 1 }), t);
    expect(found.map((item) => item.key)).toEqual(["low", "high", "unpriced"]);
  });

  it("heures creuses groupées ; un prix unique ne grise rien", () => {
    expect(offPeak(dayReport().hours)).toEqual([
      [0, 6],
      [22, 24],
    ]);
    expect(offPeak(dayReport().hours.map((item) => ({ ...item, off_peak: true })))).toEqual([]);
  });
});

describe("bilan d'une période", () => {
  it("un petit étage reste visible, et l'axe suit", () => {
    const { shares, level } = floorShares([90, 1, 9]);
    expect(shares[1]).toBeCloseTo(0.04);
    expect(shares.reduce((all, share) => all + share, 0)).toBeCloseTo(1);
    expect(level(0)).toBe(0);
    expect(level(9)).toBeCloseTo(shares[2] * 100);
    expect(level(10)).toBeCloseTo((shares[2] + shares[1]) * 100);
    expect(level(100)).toBeCloseTo(100);
    // Sans petit étage, l'échelle est exacte.
    expect(floorShares([50, 50]).level(25)).toBeCloseTo(25);
  });

  it("sans mesure n'est pas zéro", () => {
    const of = (start: string, values: Parameters<typeof balance>[0] | null, from: string | null = null) => coverageOf(start, values ? balance(values) : undefined, "2026-06-10", from);
    expect(of("2026-07-01", null)).toBe("future");
    expect(of("2026-02-01", null)).toBe("missing");
    expect(of("2026-02-01", { hours: 0, hours_missing: 672 })).toBe("missing");
    expect(of("2026-02-01", { hours: 672, consumption_kwh: 0 })).toBe("full");
    expect(of("2026-02-01", { hours: 600, hours_missing: 72, consumption_kwh: 5 })).toBe("partial");
    expect(of("2026-02-01", { hours: 742, hours_missing: 2, consumption_kwh: 5 })).toBe("full");
    // Premier mois, commencé en route.
    expect(of("2026-02-01", { hours: 200, consumption_kwh: 5 }, "2026-02-10T08:00:00+01:00")).toBe("partial");
  });
});
