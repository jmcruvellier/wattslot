import { describe, expect, it } from "vitest";

import { power, setNumberLanguage } from "../plan/format";
import { TODAY } from "../plan/testViews";
import type { Bar, DeviceStatus, TimelineRow } from "../plan/types";
import { costOf, coverageOf, cycleState, dayLines, dayRows, drawnEnds, elapsed, eveTotal, floors, floorShares, hourReading, houseSoc, joints, labelSides, namePlaces, offPeak, periodCells, powerRuns, powerSpeeds, rests, segLabel, partText, sum, trend, keptLines } from "./model";
import { balance, dayReport, house, reportHour } from "./testData";
import { withUnmetered } from "./unmetered";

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

describe("jointures des blocs d'une ligne", () => {
  const joined = (...spans: [number, number][]) => joints(spans.map(([start, end]) => ({ start, end })));

  it("coins droits où deux blocs se touchent, arrondis aux extrémités", () => {
    expect(joined([8, 10], [10, 11], [11, 14])).toEqual(["end", "both", "start"]);
    expect(joined([8, 10], [10.02, 11])).toEqual(["end", "start"]); // une minute d'écart
    expect(joined([12.75, 12.76], [12.76, 13])).toEqual(["end", "start"]); // bloc d'une minute
  });

  it("des blocs séparés, ou seuls, gardent leurs coins", () => {
    expect(joined([8, 10])).toEqual([undefined]);
    expect(joined([8, 10], [10.25, 11])).toEqual([undefined, undefined]);
  });

  it("un bloc posé sur un autre : droit là où il le recouvre, l'autre garde ses extrémités", () => {
    expect(joined([8, 14], [10, 11])).toEqual([undefined, "both"]);
    expect(joined([8, 14], [13, 15])).toEqual(["end", "start"]);
  });

  it("dessinés sans fente d'une minute, mais un vrai repos reste visible", () => {
    const ends = (...spans: [number, number][]) => drawnEnds(spans.map(([start, end]) => ({ start, end })));
    expect(ends([8, 10], [10.03, 11], [11.25, 12])).toEqual([10.03, 11, 12]);
    expect(ends([8, 14], [13, 15])).toEqual([14, 15]); // qui se recouvrent : inchangés
  });
});

describe("repos d'une batterie", () => {
  const charge = bar(8, 11, 3, { action: "charge" });
  const planned = bar(19, 22, 3, { action: "discharge" });
  const resting = (report: Parameters<typeof dayReport>[0], now: number | null = 14.5, day = view([{ ...BATTERY, actual: [charge], planned: [planned] }])) =>
    rests(dayRows(dayReport(report), day, house(), now, "fr", t)[0]).map((item) => [item.start, item.end, item.planned]);
  const open = [{ hour: 14, soc: { percent: 50, until: 14.4 } }];

  it("mesuré jusqu'au dernier relevé, prévu à partir de maintenant", () => {
    expect(resting({ open_hours: open })).toEqual([[0, 8, false], [11, 14.4, false], [14.5, 19, true], [22, 24, true]]);
  });

  it("une heure sans relevé n'est jamais dite au repos", () => {
    const hours = Array.from({ length: 24 }, (_, hour) => reportHour(hour, hour === 3 ? { soc_percent: null } : hour === 12 ? { measured: false, soc_percent: null } : {}));
    expect(resting({ hours })).toEqual([[0, 3, false], [4, 8, false], [11, 12, false], [13, 14, false], [14.5, 19, true], [22, 24, true]]);
  });

  it("un jour passé ne montre que le mesuré, un jour à venir que le prévu", () => {
    const all = (measured: boolean) => Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured }));
    expect(resting({ when: "past", hours: all(true) }, null)).toEqual([[0, 8, false], [11, 24, false]]);
    expect(resting({ when: "future", hours: all(false) }, null, view([{ ...BATTERY, actual: [], planned: [planned] }]))).toEqual([[0, 19, true], [22, 24, true]]);
  });

  it("ni sous une charge complète, ni pour une fente entre deux blocs", () => {
    const span = (start: number, end: number) => ({ start, end }) as never;
    expect(rests({ known: [{ start: 0, end: 12, planned: true }], segs: [span(2, 4), span(4.03, 6)], behind: [span(5, 9)] })).toEqual([
      { start: 0, end: 2, planned: true },
      { start: 9, end: 12, planned: true },
    ]);
  });

  it("un groupe se juge sur ses propres relevés", () => {
    const group = { ...BATTERY, phase: 2, actual: [charge], planned: [planned] };
    const curve = { phase: 2, key: null, name: null, planned: Array.from({ length: 24 }, () => 40), actual: Array.from({ length: 24 }, (_, hour) => (hour < 12 ? 40 : null)), midnight_percent: 40 };
    expect(resting({}, 14.5, { ...view([group]), battery_curves: [curve] })).toEqual([[0, 8, false], [11, 12, false], [14.5, 19, true], [22, 24, true]]);
    expect(resting({}, 14.5, { ...view([group]), battery_curves: [] })).toEqual([]);
  });

  it("un appareil n'a pas de repos", () => {
    expect(rests(dayRows(dayReport(), view([row({ actual: [bar(8, 9, 1)] })]), house(), 14.5, "fr", t)[0])).toEqual([]);
  });
});

describe("lignes d'un jour", () => {
  it("un départ qui passe minuit garde son heure de fin réelle", () => {
    const [found] = dayRows(dayReport(), view([row({ planned: [bar(22, 25, 7)] })]), house(), 14.5, "fr", t);
    expect(found.segs).toHaveLength(1);
    expect(found.segs[0]).toMatchObject({ start: 22, end: 25, state: "planned" });
    expect(found.when).not.toContain("25");
  });

  it("lancé sans avoir été prévu : en marche depuis son départ, sans fin inventée, puis terminé", () => {
    const shown = (values: Partial<Bar>, now = 14.5) => dayRows(dayReport(), view([row({ actual: [bar(12, 13, 0.4, values)] })]), house(), now, "fr", t)[0];
    expect(shown({ running: true })).toMatchObject({ state: "running", start: 12, end: null, when: "next.running_since 12h" });
    expect(shown({ running: true, start_hour: 0, since_hour: 22 })).toMatchObject({ start: 22, when: "next.running_since_eve 22h" });
    expect(shown({})).toMatchObject({ state: "done", end: 13 });
  });

  it("filtration lancée à la main : en marche depuis son départ, chaque vitesse visible, même courte", () => {
    // 29/12/2026 : silence, éco, silence ; seul l'éco paraissait, et la carte disait « terminé ».
    const pump = (actual: Bar[], now: number, planned: Bar[] = []) => dayRows(dayReport(), view([row({ kind: "runtime", actual, planned })]), house(), now, "fr", t)[0];
    const boost = bar(12.75, 12.77, 0.014, { mode: "Boost", speed: 2 });
    const silence = bar(12.77, 13, 0.03, { mode: "Silence", speed: 0 });
    const eco = bar(13, 13.2, 0.084, { mode: "Éco", speed: 1 });
    const again = (running: boolean) => bar(13.2, 13.33, 0.018, { mode: "Silence", speed: 0, running });

    expect(pump([boost, { ...silence, running: true }], 13)).toMatchObject({ state: "running", start: 12.75, end: null, when: "next.running_since 12h45" });
    const found = pump([boost, silence, eco, again(true)], 13.33);
    expect(found).toMatchObject({ state: "running", start: 12.75, when: "next.running_since 12h45" });
    expect(found.segs.map((item) => [item.mode, item.speed, item.state])).toEqual([["Boost", 2, "done"], ["Silence", 0, "done"], ["Éco", 1, "done"], ["Silence", 0, "running"]]);
    // Finie, elle garde le départ de sa première vitesse ; une marche d'avant, séparée, n'en est pas.
    expect(pump([boost, silence, eco, again(false)], 14)).toMatchObject({ state: "done", start: 12.75, end: 13.33, segs: { length: 4 } });
    expect(pump([bar(9, 10, 0.1), eco, again(false)], 14)).toMatchObject({ state: "done", start: 13, end: 13.33 });
    // Pendant ses heures prévues : leur fin. Une marche d'avant, séparée, n'en est pas le départ.
    expect(pump([bar(9, 10, 0.1), again(true)], 13.33, [bar(13, 14, 0.1), bar(14, 15, 0.4)])).toMatchObject({ state: "running", start: 13.2, end: 15, when: "next.running_until 15h" });
    // Un sursaut seul n'est toujours pas une marche.
    expect(pump([boost], 14).segs).toEqual([]);
  });

  it("parti la veille : sa fin prévue, son départ d'hier, l'énergie du jour et celle du cycle entier", () => {
    // 29/12/2026, 0 h 07 : « 22h en marche, 0,09 kWh aujourd'hui », sans fin.
    const actual = [bar(0, 0.12, 0.09, { running: true, since_hour: 22, whole_kwh: 1.42 })];
    const shown = (now: number, bars = actual) => dayRows(dayReport(), view([row({ planned: [bar(0, 1.0833, 0.76, { carried: true })], actual: bars })]), house(), now, "fr", t)[0];
    const found = shown(0.12);
    expect(found).toMatchObject({ state: "running", start: 22, end: 1.0833, when: "next.running_until 1h05", eve: { start: 22, kwh: 1.42 } });
    expect(found.segs).toMatchObject([{ start: 0, end: 1.0833, state: "running" }]);
    // Le bloc dit l'énergie du jour ; la bulle, celle du cycle entier.
    expect(segLabel(found.segs[0], t)).toMatch(/^0[.,]09 kWh$/);
    expect(eveTotal(found.segs[0], t)).toMatch(/^next.measured_since_yesterday 1[.,]42$/);
    expect(elapsed(found, 0.12)).toBeCloseTo(2.12 / 3.0833, 3);
    // Dépassée de moins de 5 minutes : elle tient. Ensuite, le dépassement est dit.
    const late = (end: number) => [bar(0, end, 0.9, { running: true, since_hour: 22, whole_kwh: 2.2 })];
    expect(shown(1.15, late(1.15))).toMatchObject({ end: 1.0833, when: "next.running_until 1h05" });
    expect(shown(1.5333, late(1.53))).toMatchObject({ start: 22, end: null, over: { due: 1.0833, minutes: 27 }, when: "next.running_over next.running_since_eve 22h 27 min" });
    expect(shown(1.5333, late(1.53)).segs).toMatchObject([{ start: 0, end: 1.53 }]);
  });

  it("cycle du jour plus long que prévu : le dépassement, pas une fin qui recule avec l'heure", () => {
    const status = { device: "Voiture", running: true, waiting: false, actual_start_min: 600 } as DeviceStatus;
    const shown = (now: number) => {
      const day = view([row({ planned: [bar(9.5, 11, 0.8)], actual: [bar(10, now, 0.9, { running: true })] })]);
      return dayRows(dayReport(), { ...day, timeline: { ...day.timeline, statuses: [status] } }, house(), now, "fr", t)[0];
    };
    expect(shown(11)).toMatchObject({ end: 11.5, when: "next.running_until 11h30" });
    expect(shown(11)).not.toHaveProperty("over");
    expect(shown(12.75)).toMatchObject({ start: 10, end: null, over: { due: 11.5, minutes: 75 }, when: "next.running_over next.running_since 10h 1h15" });
  });

  it("part écoulée d'un cycle qui passera minuit", () => {
    const [found] = dayRows(dayReport(), view([row({ planned: [bar(22, 25, 7)] })]), house(), 14.5, "fr", t);
    expect(elapsed(found, 23)).toBeCloseTo(1 / 3, 3);
    expect(elapsed(found, 0.5)).toBeCloseTo(2.5 / 3, 3);
  });

  it("arrêté, fin à confirmer : ni en marche ni terminé, avec l'heure de son arrêt", () => {
    const [found] = dayRows(dayReport(), view([row({ actual: [bar(12, 13, 0.48, { running: true, waiting: true })] })]), house(), 13.2, "fr", t);
    expect(found).toMatchObject({ state: "waiting", start: 12, end: 13, when: "next.cycle_stopped 13h" });
    expect(found.segs).toHaveLength(1);
    expect(cycleState([found], "Voiture")).toBe("waiting");
    // Au centième sous 1 kWh, comme sur sa fiche.
    expect(segLabel(found.segs[0], t)).toMatch(/^0[.,]48 kWh$/);
  });

  it("un départ prévu et passé sans mesure est dit manqué, jamais fait", () => {
    const [found] = dayRows(dayReport(), view([row({ planned: [bar(9, 11, 1)] })]), house(), 14.5, "fr", t);
    expect(found.segs[0].state).toBe("missed");
  });

  it("la décharge au milieu d'une charge reste visible, et son énergie n'est pas comptée deux fois", () => {
    const [found] = dayRows(dayReport(), view([BATTERY]), house(), 14.5, "fr", t);
    const charge = found.segs.filter((item) => item.sign === 1 && item.state === "done");
    expect(charge.map((item) => [item.start, item.end])).toEqual([
      [8, 10],
      [11, 14],
    ]);
    const whole = BATTERY.actual.find((item) => item.action === "charge")?.energy_kwh ?? 0;
    expect(charge.reduce((all, item) => all + item.kwh, 0)).toBeCloseTo(whole, 6);
    expect(charge[0].kwh).toBeLessThan(charge[1].kwh);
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

  it("une batterie qui n'a presque pas bougé n'a pas d'heure de maximum", () => {
    const said = (levels: (number | null)[], start: number | null, max: number, hour: number) =>
      dayRows(dayReport({ hours: levels.map((level, at) => reportHour(at, { soc_percent: level })), soc_start_percent: start, soc_max_percent: max, soc_max_hour: hour }), view([BATTERY]), house(), 14.5, "fr", t)[0].when;
    const flat = (level: number) => Array.from({ length: 24 }, (): number | null => level);
    // De 12 à 10,2 % dans la journée (niveaux du 17/12/2026).
    expect(said([...flat(11.8).slice(8), ...flat(10.2).slice(16)], 11.8, 12, 6.25)).toBe("next.steady_at 11");
    expect(said(flat(100), 100, 100, 0)).toBe("next.steady_at 100");
    // Au-delà de deux points, au départ ou entre deux heures, ou s'il manque une heure : le maximum et son heure.
    expect(said(flat(12), 15, 15, 0)).toBe("next.highest_at 15 0h");
    expect(said(flat(12), 12, 40, 13.25)).toBe("next.highest_at 40 13h15");
    expect(said([null, ...flat(12).slice(1)], 12, 12, 0)).toBe("next.highest_at 12 0h");
  });

  it("une batterie parmi d'autres, stable, le dit aussi", () => {
    const curve = (phase: number, midnight: number) => ({ phase, key: null, name: null, planned: null, actual: Array.from({ length: 24 }, () => 40), midnight_percent: midnight });
    const phases = [2, 3].map((phase) => ({ ...BATTERY, device: `Batterie ${phase}`, phase }));
    const found = dayRows(dayReport(), { ...view(phases), battery_curves: [curve(2, 40), curve(3, 60)] } as never, house(), 14.5, "fr", t);
    expect(found.map((item) => item.when)).toEqual(["next.steady_at 40", "next.highest_at 60 0h"]);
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

describe("cycle passé minuit, relu le lendemain", () => {
  const HEATER = "Chauffe-eau";
  const heater = row({ device: HEATER, actual: [bar(22, 24, 1.3, { running: true })] });
  const home = () => house({ devices: [{ key: "heater", name: HEATER, type: "WaterHeater" }] } as never);
  // Heures de la machine de test, comme sans fuseau de la maison réglé.
  const cycle = (device: string) => ({ device, start: new Date(2026, 9, 17, 22, 0).toISOString(), end: new Date(2026, 9, 18, 2, 4).toISOString(), minutes: 244, energy_kwh: 2.9, mean_w: 700, cost_eur: 0.4, solar_percent: 0 });
  const read = (report: Parameters<typeof dayReport>[0], day: ReturnType<typeof view> | undefined, now: number | null = null) => dayRows(dayReport(report), day, home(), now, "fr", t)[0];

  it("dit sa vraie fin et son énergie entière, avec ou sans vue du plan gardée", () => {
    const rows = [{ key: "heater", device: HEATER, kind: "cycle", type: null, actual: [bar(22, 24, 1.3)] }];
    for (const found of [read({ when: "past", cycles: [cycle("heater")] } as never, view([heater])), read({ when: "past", view: null, rows, cycles: [cycle("heater")] } as never, undefined)]) {
      expect([found.state, found.when]).toEqual(["done", "next.span 22h next.asked.next_day 2h04"]);
      expect(found.segs.map((item) => [item.state, Math.round(item.end * 100), item.kwh])).toEqual([["done", 2607, 2.9]]);
    }
  });

  it("sa suite du lendemain, relue plus tard, part de « la veille », pas d'« hier »", () => {
    const suite = row({ device: HEATER, actual: [bar(0, 2.0695, 1.591, { since_hour: 22, whole_kwh: 2.921 })] });
    // La vue Hier, puis un jour plus ancien, sans vue gardée.
    const rows = [{ key: "heater", device: HEATER, kind: "cycle", type: null, actual: suite.actual }];
    for (const found of [read({ when: "past" } as never, view([suite])), read({ when: "past", view: null, rows } as never, undefined)]) {
      expect([found.state, found.when]).toEqual(["done", "next.span 22h (next.day_before) 2h04"]);
      expect(eveTotal(found.segs[0], t, true)).toMatch(/^next.measured_since_day_before 2[.,]92$/);
    }
    expect(read({}, view([suite]), 7).when).toBe("next.span 22h (next.eve) 2h04");
  });

  it("n'est plus « en cours » même si sa fin n'est pas retrouvée ; aujourd'hui, il le reste", () => {
    expect(read({ when: "past", cycles: [cycle("other")] } as never, view([heater])).state).toBe("done");
    expect(read({}, view([row({ device: HEATER, actual: [bar(22, 23, 1, { running: true })] })]), 23).state).toBe("running");
  });
});

describe("puissance du jour d'une filtration", () => {
  const at = (hour: number, watts: number, mode: string | null = null, speed: number | null = null) => ({ hour, watts, mode, speed });
  const points = [at(9, 0), at(9.08, 130, "Silence", 0), at(9.16, 131, "Silence", 0), at(9.24, 420, "Éco", 1), at(11, 130, "Silence", 0)];

  it("une couleur par vitesse, sans trou entre elles, coupée où la mesure manque", () => {
    expect(powerRuns(points).map((run) => [run.point.speed, run.points.map((point) => point.x)])).toEqual([
      [null, [9]],
      [0, [9, 9.08, 9.16]],
      [1, [9.16, 9.24]],
      [0, [11]],
    ]);
    // Une baisse : le trait est au mode qui s'arrête, pas à celui qui commence.
    expect(powerRuns([at(9, 420, "Éco", 1), at(9.08, 130, "Silence", 0)]).map((run) => run.points.map((point) => point.x))).toEqual([[9, 9.08], [9.08]]);
  });

  it("chaque vitesse une fois dans la légende, de la moins à la plus puissante", () => {
    expect(powerSpeeds([points[3], ...points]).map((point) => point.mode)).toEqual(["Silence", "Éco"]);
    expect(powerSpeeds([at(1, 0)])).toEqual([]);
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
    // Le trait de l'heure courante couperait l'étiquette : de l'autre côté, s'il est libre.
    expect(labelSides([seg(8, 9)], 600, t, 6.8, 9.5)).toEqual(["left"]);
    expect(labelSides([seg(0, 1)], 600, t, 6.8, 1.5)).toEqual(["right"]);
    // Une liaison part de sa fin : l'énergie passe à gauche, si elle y tient.
    expect(labelSides([seg(8, 9)], 600, t, 6.8, null, [9])).toEqual(["left"]);
    expect(labelSides([seg(0, 1)], 600, t, 6.8, null, [1])).toEqual(["right"]);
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

describe("équipement mesuré en partie", () => {
  const day = (start: string, values = {}) => ({ start, energy_kwh: 1, returned_kwh: null, cost_eur: null, cycles: null, hours: 24, ...values });

  it("un jour absent est sans mesure, zéro reste zéro, le jour en cours ne se juge pas", () => {
    const sums = [day("2026-06-07", { hours: 10 }), day("2026-06-08", { energy_kwh: 0 }), day("2026-06-10", { hours: 14 })];
    const cells = periodCells(sums, "days", "2026-06-10", false);
    expect(cells).toHaveLength(31);
    expect(cells.slice(-4).map((cell) => cell.state)).toEqual(["partial", "full", "missing", "full"]);
    // Des panneaux ne mesurent rien la nuit.
    expect(periodCells(sums, "days", "2026-06-10", true).at(-4)?.state).toBe("full");
  });

  it("les mois se suivent sans trou, d'une année à l'autre", () => {
    const cells = periodCells([day("2025-11-01", { hours: 720 }), day("2026-01-01", { hours: 300 })], "months", "2026-02-03", false);
    expect(cells.map((cell) => [cell.start, cell.state])).toEqual([
      ["2025-11-01", "full"],
      ["2025-12-01", "missing"],
      ["2026-01-01", "partial"],
      ["2026-02-01", "missing"],
    ]);
  });

  it("un coût partiel dit la part qu'il couvre", () => {
    expect(costOf({ energy_kwh: 4, cost_eur: 0.8 })).toEqual({ cost: 0.8, share: 1 });
    expect(costOf({ energy_kwh: 4, cost_eur: null, priced_kwh: 1, priced_cost_eur: 0.2 })).toEqual({ cost: 0.2, share: 0.25 });
    expect(costOf({ energy_kwh: 4, cost_eur: null, priced_kwh: 0 }).cost).toBeNull();
  });

  it("plusieurs batteries : un seul niveau s'il est pondéré", () => {
    const battery = (key: string, capacity: number | null) => ({ key, name: key, capacity_kwh: capacity, phase: null, soc_percent: 50, stored_kwh: null, power_w: null });
    const now = { ...TODAY.now!, soc_percent: 50 };
    expect(houseSoc({ ...now, batteries: [battery("a", 5), battery("b", 2)] })).toBe(50);
    expect(houseSoc({ ...now, batteries: [battery("a", 5), battery("b", null)] })).toBeNull();
    expect(houseSoc({ ...now, batteries: [battery("a", null)] })).toBe(50);
  });
});

describe("tendances face à la première prévision", () => {
  it("sens de la valeur, et ton favorable ou non", () => {
    setNumberLanguage("fr");
    expect(trend("production", 10, 10.8, t)).toEqual({ text: "↑ +8 %", tone: "good" });
    expect(trend("consumption", 10, 12, t)).toMatchObject({ tone: "bad" });
    expect(trend("grid_import", 10, 8, t)).toEqual({ text: "↓ −20 %", tone: "good" });
    expect(trend("soc", 6, 53, t)).toEqual({ text: "↑ next.level_higher", tone: "good" });
    expect(trend("soc_max", 53, 6, t)?.text).toBe("↓ next.level_lower");
    expect(trend("soc", 12.1, 12.4, t)?.text).toBe("next.level_same"); // 12 % et 12 % à l'écran
    expect(trend("charge", 2, 4, t)).toMatchObject({ tone: "same" });
    expect(trend("discharge", 4, 2, t)).toMatchObject({ tone: "same" });
  });

  it("rien de prévu : écart en kWh ; petit écart : minime ; pas d'écart : égal, jamais un tiret ; inconnu : rien", () => {
    expect(trend("grid_import", 0, 1.2, t)?.text).toBe("↑ +1,2 kWh");
    expect(trend("production", 10, 10.02, t)).toEqual({ text: "next.level_same", tone: "same" });
    expect(trend("consumption", 22.3, 22.41, t)?.text).toBe("next.gap_minor"); // 0,5 % au plus : « +0 % » ne dirait rien
    expect(trend("grid_import", 4, 4.1, t)?.text).toBe("↑ +2 %");
    expect(trend("discharge", 2, 2.09, t, false)).toEqual({ text: "next.gap_minor", tone: "same" });
    expect(trend("grid_import", 0.03, 0.05, t)).toEqual({ text: "next.gap_minor", tone: "same" });
    expect(trend("grid_export", 0, 0.05, t)?.text).toBe("next.gap_minor");
    expect(trend("charge", 1.8, 2.3, t, false)?.text).toBe("↑ +0,5 kWh"); // petite énergie, dit par le serveur
    expect(trend("production", null, 3, t)).toBeNull();
    expect(trend("production", 3, null, t)).toBeNull();
  });
});

describe("parts de la maison", () => {
  it("calculées sur les valeurs non arrondies, sans forcer le total à 100", () => {
    setNumberLanguage("fr");
    expect([1.8, 1.3, 5.8, 4.3].map((value) => partText(value, 13.2))).toEqual(["14 %", "10 %", "44 %", "33 %"]);
    expect(partText(0.01, 13)).toBe("< 1 %");
    expect(partText(0, 0)).toBe("0 %");
  });
});

describe("niveau de la batterie", () => {
  it("part de minuit, et chaque jour commence où le précédent finit", () => {
    const today = dayReport({ soc_start_percent: 31, hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour, { soc_percent: 31 + hour })) });
    const next = dayReport({ when: "future", soc_start_percent: 54, hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: false, soc_percent: 54 - hour })) });
    const soc = (report: typeof today) => dayLines(report, { solar: true, battery: true }, t).find((line) => line.key === "battery")!.points;
    expect(soc(today)[0]).toMatchObject({ x: 0, y: 31 });
    expect(soc(next)[0]).toMatchObject({ x: 0, y: 54, measured: false });
    expect(soc(today).at(-1)).toMatchObject({ x: 24, y: soc(next)[0].y });
  });
});

describe("noms des étages", () => {
  it("restent en face de leur étage quand la place suffit", () => {
    expect(namePlaces([25, 75], 10)).toEqual([25, 75]);
  });

  it("s'écartent sans sortir ni se croiser quand les étages sont minces", () => {
    const places = namePlaces([50, 96, 98, 99.5], 12);
    places.slice(1).forEach((place, i) => expect(place - places[i]).toBeGreaterThanOrEqual(12 - 1e-9));
    expect(places.at(-1)).toBeLessThanOrEqual(94);
    expect(places[0]).toBe(50);
  });

  it("se partagent la hauteur quand elle ne suffit pas à tous", () => {
    expect(namePlaces([99, 99, 99, 99], 40)).toEqual([12.5, 37.5, 62.5, 87.5]);
  });
});

describe("« Fait »", () => {
  const cycle = (extra: Partial<DeviceStatus>, actual: Bar[] = []) => {
    const planned = [{ start_hour: 10, end_hour: 11.6, energy_kwh: 1, carried: false } as Bar];
    const row = { device: "Lave-linge", kind: "cycle", planned, actual } as unknown as TimelineRow;
    const status = { device: "Lave-linge", appliance: null, status: "planned", planned_start_min: 600, planned_end_min: 696, planned_kwh: 1, actual_start_min: null, actual_kwh: null, running: false, energy_gap_percent: null, shift_min: null, ...extra } as DeviceStatus;
    const view = { ...TODAY, confirmed_starts: [], timeline: { ...TODAY.timeline, rows: [row], statuses: [status], links: [], unplanned: [] } };
    return dayRows(undefined, view, house(), 12, "fr", t)[0];
  };
  const seen = (running: boolean) => [{ start_hour: 10, end_hour: 11.5, energy_kwh: 0.9, running, carried: false } as unknown as Bar];

  it("jamais mesuré : terminé, sans inventer son cycle", () => {
    const row = cycle({ ended_min: 700 });
    expect(row.state).toBe("done");
    expect(row.segs.map((item) => item.state)).toEqual(["ended"]);
    expect(row.when).toContain("starts.ended_unseen");
  });

  it("mesuré et arrêté : terminé, comme un cycle vu", () => {
    expect(cycle({ status: "on_time", actual_start_min: 600, ended_min: 700 }, seen(false)).state).toBe("done");
  });

  it("arrêté après son départ demandé : la fin prévue n'est plus annoncée", () => {
    const row = cycle({ status: "on_time", actual_start_min: 600, running: true, waiting: true, actual_end_min: 690 }, seen(true));
    expect([row.state, row.start, row.end, row.when]).toEqual(["waiting", 10, 11.5, "next.cycle_stopped 11h30"]);
  });

  it("consomme encore : reste en marche, et le dit", () => {
    const row = cycle({ status: "on_time", actual_start_min: 600, ended_min: 700, still_w: 412, running: true }, seen(true));
    expect([row.state, row.still]).toEqual(["running", 412]);
    expect(row.when).toContain("412 W");
  });
});

describe("keptLines", () => {
  it("compare la première prévision gardée aux mesures d'un jour dont le plan n'existe plus", () => {
    const hours = (values: Record<number, number>) => Array.from({ length: 24 }, (_, hour) => values[hour] ?? 0);
    const report = {
      solar: false,
      battery: true,
      balance: { production_kwh: null, consumption_kwh: 3, import_kwh: 4, export_kwh: 0, charge_kwh: 2, discharge_kwh: 1 },
      hours: [{ hour: 23, soc_percent: 38 }],
      soc_max_percent: 80,
      first_forecast: { first_hour: 0, production: hours({}), consumption: hours({ 2: 1, 9: 1 }), soc_percent: hours({ 2: 50, 23: 12 }), grid_import: hours({ 2: 3 }), grid_export: hours({}), co2_g_kwh: null },
    } as unknown as Parameters<typeof keptLines>[0];
    const lines = keptLines(report);
    expect(lines.map((line) => [line.key, line.estimated_kwh, line.measured_kwh])).toEqual([
      ["consumption", 2, 3],
      ["grid_import", 3, 4],
      ["charge", 2, 2], // 3 achetés, 1 consommé
      ["discharge", 1, 1],
      ["soc_max", 50, 80],
      ["soc", 12, 38],
    ]);
    expect(keptLines({ ...report, first_forecast: null } as typeof report)).toEqual([]);
  });
});

describe("journée finie dont le plan n'est pas encore refait", () => {
  it("ne garde aucun bloc prévu sur ceux déjà mesurés", () => {
    const today = dayReport({ when: "today" });
    const [live] = dayRows(today, view([BATTERY]), house(), 14.5, "fr", t);
    expect(live.segs.some((item) => item.state === "planned")).toBe(true);
    const [over] = dayRows(today, view([BATTERY]), house(), null, "fr", t);
    expect(over.segs.every((item) => item.state === "done")).toBe(true);
    // À venir, sans heure courante non plus : le plan reste entier.
    const [next] = dayRows(dayReport({ when: "future" }), view([{ ...BATTERY, actual: [] }]), house(), null, "fr", t);
    expect(next.segs.map((item) => [item.start, item.state])).toEqual([[13, "planned"], [19, "planned"]]);
  });
});

describe("équipements sans capteur dans la frise", () => {
  const spot = (start_hour: number, end_hour: number, energy_kwh: number, planned: boolean, more: { start_min?: number; end_min?: number } = {}) => ({ start_hour, end_hour, energy_kwh, planned, ...more });
  const heater = (bars: ReturnType<typeof spot>[], more = {}) => ({ key: "unmetered:a", devices: ["a"], names: ["Climatisation"], icon: "AirConditioner" as const, bars, planned_hours: {}, cost_eur: 0.4, ...more });
  const lines = (rows: TimelineRow[], ...found: ReturnType<typeof heater>[]) => {
    const report = dayReport({ when: "today", unmetered_rows: found });
    return withUnmetered(dayRows(report, view(rows), house(), 2, "fr", t), report, "fr", t);
  };

  it("à leur heure parmi les appareils, avant la batterie, sans séparer deux appareils liés", () => {
    const washer = row({ device: "Lave-linge", planned: [bar(12, 13, 1)] });
    const dryer = row({ device: "Sèche-linge", planned: [bar(15, 16, 2)], follows: "Lave-linge" });
    const names = (start: number) => lines([washer, dryer, BATTERY], heater([spot(start, start + 1, 1, true)])).map((item) => item.name);
    expect(names(4)[0]).toBe("Climatisation");
    expect(names(14).slice(0, 3)).toEqual(["Lave-linge", "Sèche-linge", "Climatisation"]);
    expect(names(20)[2]).toBe("Climatisation");
  });

  it("prévu puis estimé, toujours à peu près", () => {
    const [soon] = lines([], heater([spot(4, 6, 2.9, true)]));
    expect(soon.segs.map((item) => item.state)).toEqual(["usual"]);
    expect(soon.when).toContain("next.unmetered.usual_at");
    expect(segLabel(soon.segs[0], t)).toBe("≈\u00a02,9 kWh");
    expect(labelSides(soon.segs, 2400, t)).toEqual(["right"]); // jamais sur les hachures
    const [half] = lines([], heater([spot(4, 5, 1.4, false), spot(5, 6, 1.5, true)]));
    expect(half.segs.map((item) => item.state)).toEqual(["estimated", "usual"]);
    expect(half.when.match(/next\.span/g)).toHaveLength(1); // une seule plage, de 4h à 6h
    const [done] = lines([], heater([spot(4, 6, 3.1, false)]));
    expect(done.when).toContain("next.unmetered.estimated_at");
    // Ses vraies bornes quand la maison les montre : les mêmes que sur la ligne de la Semaine.
    const [real] = lines([], heater([spot(4, 6, 3.1, false, { start_min: 255, end_min: 345 })]));
    expect([real.start, real.end, real.segs[0].start]).toEqual([4.25, 5.75, 4.25]);
  });

  it("annoncé pour ce jour : tournera, ou non", () => {
    const [on] = lines([], heater([spot(12, 15, 3.2, true)], { runs: true }));
    expect(on.segs.map((item) => item.state)).toEqual(["told"]);
    expect(on.when).toContain("next.unmetered.day.row_on");
    const [off] = lines([], heater([], { runs: false, skipped: [spot(4, 6, 3.1, true)], cost_eur: null }));
    expect([off.segs[0].state, off.state]).toEqual(["skipped", "none"]);
    expect(off.when).toContain("next.unmetered.day.row_off");
    expect(segLabel(off.segs[0], t)).toBe("≈\u00a03,1 kWh");
    // Une heure déjà estimée, l'autre annulée : la suite est ce qui est annoncé.
    const [half] = lines([], heater([spot(4, 5, 1.4, false)], { runs: false, skipped: [spot(5, 6, 1.5, true)] }));
    expect(half.segs.map((item) => item.state)).toEqual(["estimated", "skipped"]);
  });

  it("plusieurs aux mêmes heures : une ligne, une énergie en tout", () => {
    const [both] = lines([], heater([spot(18, 20, 1.8, true)], { key: "unmetered:a+b", devices: ["a", "b"], names: ["Climatisation", "Four"] }));
    expect([both.name, both.key]).toEqual(["Climatisation + Four", "unmetered:a"]);
    expect(segLabel(both.segs[0], t)).toContain("next.unmetered.in_all");
  });
});
