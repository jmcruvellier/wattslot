import { describe, expect, it } from "vitest";

import { withLevels } from "./Compare";
import type { DayReport, OpenHour } from "./data";
import { dayReport, reportHour } from "./testData";
import { dayLines, hourReading } from "./model";
import { compareOpen, openNet } from "./openHours";
import { curve, type LinePoint } from "./plotMath";

const t = (key: string, values?: Record<string, string | number>) => (values ? `${key}(${Object.values(values).join()})` : key);
const HOUSE = { solar: true, battery: true };

/** Jour mesuré jusqu'à 14 h, prévu ensuite ; ``open`` : ce qui est mesuré depuis. */
const day = (open: OpenHour[], values: Partial<DayReport> = {}) =>
  dayReport({
    hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: hour < 14, production_kwh: 1, consumption_kwh: 0.6, soc_percent: 40 + hour, import_kwh: 0.1, export_kwh: 0.5 })),
    soc_start_percent: 39,
    open_hours: open,
    ...values,
  });
const mean = (kw: number, until: number, hour = 14) => ({ kw, kwh: kw * (until - hour), at: (hour + until) / 2, last_kw: Number((kw * 1.1).toFixed(3)), until });
const open = (until: number, hour = 14): OpenHour => ({ hour, production: mean(1.2, until, hour), consumption: mean(0.4, until, hour), bought: mean(0, until, hour), sold: mean(0.8, until, hour), soc: { percent: 53.5, until } });
const points = (report: DayReport, key: string) => dayLines(report, HOUSE, t).find((line) => line.key === key)!.points;
const drawn = (list: LinePoint[]) => curve(list, (x) => x * 100, (y) => 1000 - y * 10, 1000);
/** Fin du trait plein et début du pointillé, en heures. */
const change = (list: LinePoint[]) => {
  const numbers = (path: string) => (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  const { solid, dashed } = drawn(list);
  return [numbers(solid).at(-2)! / 100, numbers(dashed)[0] / 100];
};

describe("courbes mesurées dans l'heure entamée", () => {
  it.each([14.05, 14.25, 14.5, 14.75, 14.95])("le trait plein va jusqu'au dernier relevé (%s h)", (until) => {
    for (const key of ["sun", "home", "battery"]) {
      const list = points(day([open(until)]), key);
      expect(change(list)[0]).toBeCloseTo(until, 1);
      expect(change(list)[1]).toBeCloseTo(until, 1);
      expect(list.filter((point) => point.measured).every((point) => point.x <= until)).toBe(true);
      expect(list.every((point, i) => i === 0 || point.x > list[i - 1].x)).toBe(true);
    }
  });

  it("le bout du trait plein est mesuré, et la suite de l'heure prévue", () => {
    const list = points(day([open(14.8)]), "home").filter((point) => point.x > 14 && point.x < 16);
    expect(list.map((point) => [Number(point.x.toFixed(2)), point.y, point.measured])).toEqual([
      [14.4, 0.4, true],
      [14.8, 0.44, true],
      [15.5, 0.6, false],
    ]);
    // Tôt dans l'heure, ce qui en reste est prévu.
    const early = points(day([open(14.2)]), "home").filter((point) => point.x > 14 && point.x < 15);
    expect(early.map((point) => [Number(point.x.toFixed(2)), point.measured])).toEqual([
      [14.1, true],
      [14.2, true],
      [14.6, false],
    ]);
  });

  it("chaque série s'arrête à sa propre mesure", () => {
    const report = day([{ hour: 14, production: mean(1.2, 14.8), consumption: mean(0.4, 14.3) }]);
    expect(change(points(report, "sun"))[0]).toBeCloseTo(14.8, 1);
    expect(change(points(report, "home"))[0]).toBeCloseTo(14.3, 1);
    expect(change(points(report, "battery"))[0]).toBeCloseTo(14, 1); // capteur muet : comme avant
  });

  it("sans rien de mesuré depuis l'heure close, rien ne change", () => {
    expect(points(day([]), "home")).toEqual(points(day([], { open_hours: undefined }), "home"));
    expect(change(points(day([]), "home"))).toEqual([14, 14]);
  });

  it("une heure finie, pas encore agrégée, est entièrement mesurée", () => {
    const report = day([open(15), open(15.1, 15)]);
    expect(change(points(report, "sun"))[0]).toBeCloseTo(15.1, 1);
    expect(points(report, "sun").filter((point) => point.x > 14 && point.x < 15).map((point) => point.x)).toEqual([14.5]);
  });

  it("sans prévision, le trait finit avec la mesure et n'est pas relié à la suite", () => {
    const report = day([open(14.6)]);
    report.hours = report.hours.map((item) => (item.hour >= 14 ? { ...item, production_kwh: null, consumption_kwh: null, soc_percent: null } : item));
    const { solid, dashed } = drawn(points(report, "home"));
    expect(dashed).toBe("");
    expect(solid).toMatch(/1460\.0 995\.6$/);
  });

  it("juste après minuit, la courbe part de zéro heure", () => {
    const report = day([{ hour: 0, consumption: { kw: 0.4, kwh: 0.02, at: 0, last_kw: 0.4, until: 0.07 } }]);
    report.hours = report.hours.map((item) => ({ ...item, measured: false }));
    const list = points(report, "home");
    expect(list[0]).toMatchObject({ x: 0, y: 0.4, measured: true });
    expect(change(list)[0]).toBeCloseTo(0.07, 2);
  });

  it("hier après minuit : sa dernière heure, pas encore agrégée, n'est pas un trou", () => {
    const report = day([open(24, 23)], { when: "past" });
    report.hours = report.hours.map((item) => ({ ...item, measured: true, ...(item.hour === 23 ? { production_kwh: null, consumption_kwh: null, soc_percent: null } : {}) }));
    expect(points(report, "sun").at(-1)).toMatchObject({ x: 24, y: 1.2, measured: true });
    expect(drawn(points(report, "sun")).dashed).toBe("");
  });

  it("l'heure doublée du passage à l'heure d'hiver reste au plan", () => {
    const report = day([open(14.5)]);
    report.hours = report.hours.map((item) => (item.hour === 14 ? { ...item, span: 2 } : item));
    expect(change(points(report, "sun"))).toEqual([14, 14]);
  });

  it("la lecture donne les puissances que trace la courbe", () => {
    const report = day([open(14.8)]);
    const reading = hourReading(report, 14.5, dayLines(report, HOUSE, t), "fr", t)!;
    expect(reading.title).toBe("14h – 14h48");
    expect(reading.columns).toEqual(["next.measured", "next.last_minutes", "next.planned"]);
    expect(reading.rows.map((row) => [row.value, row.last, row.planned])).toEqual([
      ["1.20 kW", "1.32 kW", "1.00 kW"],
      ["0.40 kW", "0.44 kW", "0.60 kW"],
      ["54%", "", "next.level_at(54,15h)"], // un niveau : celui de la fin de l'heure
      ["−0.80 kW", "−0.88 kW", "−0.40 kW"],
    ]);
    // Chaque valeur lue est celle d'un point de la courbe.
    const seen = points(report, "home").filter((point) => point.measured && point.x > 14).map((point) => `${point.y?.toFixed(2)} kW`);
    expect(seen).toEqual([reading.rows[1].value, reading.rows[1].last]);
    expect(hourReading(report, 15.5, dayLines(report, HOUSE, t), "fr", t)!.title).toContain("next.planned");
  });

  it("chaque prévision suit la mesure d'à côté ; sans mesure ou sans prévision, un tiret", () => {
    const report = day([{ hour: 14, production: mean(1.2, 14.8), consumption: mean(0.4, 14.25) }]);
    const rows = () => hourReading(report, 14.5, dayLines(report, HOUSE, t), "fr", t)!.rows.map((row) => [row.value, row.planned]);
    expect(rows().slice(0, 2)).toEqual([["1.20 kW", "1.00 kW"], ["0.40 kW", "0.60 kW"]]);
    expect(rows()[2][0]).toBe("—"); // capteur muet
    // La maison s'arrête avant l'heure du titre : sa ligne le dit.
    expect(hourReading(report, 14.5, dayLines(report, HOUSE, t), "fr", t)!.rows.map((row) => row.until)).toEqual([undefined, "next.until(14h15)", undefined, undefined]);
    report.hours = report.hours.map((item) => (item.hour === 14 ? { ...item, production_kwh: null, soc_percent: null } : item));
    expect(rows()[0]).toEqual(["1.20 kW", "—"]);
    expect(rows()[2]).toEqual(["—", "—"]);
  });

  it("au premier quart d'heure, moyenne et dernier quart d'heure sont les mêmes : deux colonnes", () => {
    const flat = { ...mean(0.4, 14.2), last_kw: 0.4 };
    const report = day([{ hour: 14, production: flat, consumption: flat }]);
    const reading = hourReading(report, 14.1, dayLines(report, HOUSE, t), "fr", t)!;
    expect(reading.columns).toEqual(["next.measured", "next.planned"]);
    expect(reading.rows.every((row) => row.last === undefined)).toBe(true);
  });

  it("une heure mesurée jusqu'au bout se compare à sa prévision entière, sans « ≈ »", () => {
    const report = day([open(15)]);
    const reading = hourReading(report, 14.5, dayLines(report, HOUSE, t), "fr", t)!;
    expect(reading.title).toBe("14h – 15h");
    expect(reading.rows[0]).toMatchObject({ value: "1.20 kWh", planned: "1.00 kWh" });
  });

  it("achat moins vente : seulement jusqu'au même moment", () => {
    expect(openNet(open(14.5))?.kw).toBeCloseTo(-0.8);
    expect(openNet({ hour: 14, bought: mean(1, 14.5), sold: mean(1, 14.2) })).toBeUndefined();
  });

  it("rien de vendu : l'achat est montré, même si son compteur attend son pas suivant", () => {
    expect(openNet({ hour: 14, bought: mean(1, 14.2), sold: mean(0, 14.5) })).toMatchObject({ kw: 1, until: 14.2 });
    expect(openNet({ hour: 14, bought: mean(0, 14.5), sold: mean(1, 14.2) })).toMatchObject({ kw: -1, until: 14.2 });
    // La vente n'est connue que jusqu'à 14h12 : la suite peut être vendue.
    expect(openNet({ hour: 14, bought: mean(1, 14.5), sold: mean(0, 14.2) })).toBeUndefined();
  });
});

describe("niveau de chaque batterie", () => {
  const plan = { key: "one", phase: null, name: "Une", planned: null, midnight_percent: 30, actual: Array.from({ length: 24 }, (_, hour) => (hour <= 14 ? 40 : null)) };

  it("suit les relevés sans attendre un calcul", () => {
    const report = day([], { battery_levels: [{ key: "one", phase: null, hours: { 14: 50, 15: 55 }, now: { percent: 57, until: 16.4 } }] });
    const found = withLevels(plan, report);
    expect(found.actual.slice(13, 18)).toEqual([40, 50, 55, null, null]);
    expect(found.now?.until).toBe(16.4);
  });

  it("ne place plus le niveau de l'heure entamée à la fin de l'heure", () => {
    const report = day([], { battery_levels: [{ key: "one", phase: null, hours: {}, now: { percent: 42, until: 14.3 } }] });
    expect(withLevels(plan, report).actual[14]).toBeNull();
    expect(withLevels(plan, undefined).actual[14]).toBe(40);
  });
});

describe("première prévision face à l'heure entamée", () => {
  const text = (value: number) => value.toFixed(2);
  const gap = (before: number | null, after: number | null) => (before === null || after === null ? "—" : (Number(after.toFixed(2)) - Number(before.toFixed(2))).toFixed(2));
  const read = (own: Parameters<typeof compareOpen>[1], planned: number | null) => {
    const found = compareOpen(open(1.85, 1), own, planned, text, gap, "compté", "fr", t);
    return found && [found.title, ...found.rows.map((row) => row.value)];
  };

  it("donne les points de la courbe, puis l'énergie déjà comptée", () => {
    // 01/01/2027 à 4h24 : « 0,42 kWh » à côté de points à 1,05 et 1,3.
    const own = { kw: 1.05, kwh: 0.42, at: 1.2, last_kw: 1.3, until: 1.4 };
    expect(read(own, 1.71)).toEqual(["1h – 1h24", "1.71 kW", "1.05 kW", "1.30 kW", "0.42"]);
    expect(compareOpen(open(1.4, 1), own, 1.71, text, gap, "compté", "fr", t)?.rows.map((row) => row.label)).toEqual(["next.first_forecast", "next.measured", "next.last_quarter", "compté"]);
    // Un envoi : sa puissance est négative comme la courbe, son énergie porte son nom.
    expect(read({ ...own, kw: -1.05, kwh: -0.42, last_kw: -1.05 }, -0.4)).toEqual(["1h – 1h24", "−0.40 kW", "−1.05 kW", "0.42"]);
  });

  it("n'arrondit rien pour une heure mesurée jusqu'au bout", () => {
    expect(read({ ...mean(1.3, 1.99, 1), kwh: 1.3 }, 1.12)).toEqual(["1h – 2h", "1.12", "1.30", "0.18"]);
  });

  it("ne chiffre pas l'écart d'un niveau ni sans prévision", () => {
    expect(read({ percent: 53, until: 1.85 }, 60)?.at(-1)).toBe("—");
    expect(read(mean(1, 1.85, 1), null)?.slice(1)).toEqual(["—", "1.00 kW", "1.10 kW", "0.85"]);
    expect(read(undefined, 1)).toBeNull();
  });
});
