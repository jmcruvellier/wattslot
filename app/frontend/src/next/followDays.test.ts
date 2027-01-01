import { describe, expect, it } from "vitest";

import { shiftDay } from "./data";
import { byConfidence, carry, dayIn, groupsOf, netPrice, paybackOf, slide, usualGap, gapAxis, gapLevel, weigh, type FollowDay } from "./followDays";
import { parseNext } from "./routes";

const day = (date: string, more: Partial<FollowDay> = {}): FollowDay => ({
  day: date,
  hours: 24,
  hours_missing: 0,
  hours_priced: 24,
  consumption_kwh: 10,
  own_kwh: 5,
  production_kwh: 8,
  sold_kwh: 2,
  cost_eur: 2,
  saved_eur: 1,
  level: null,
  worst: null,
  confidence: null,
  production_gap: null,
  consumption_gap: null,
  battery_gap: null,
  ...more,
});
const days = (first: string, count: number, more: (index: number) => Partial<FollowDay> = () => ({})) => Array.from({ length: count }, (_, index) => day(shiftDay(first, index), more(index)));

describe("suivi", () => {
  it("compte le critère principal des jours moyens ou faibles, et n'en nomme un que s'il est seul en tête", () => {
    const keys = ["production", "consumption", "battery"] as const;
    const from = (worst: FollowDay["worst"][]) => weigh([...days("2026-06-01", worst.length, (index) => ({ level: "fair", worst: worst[index] })), day("2026-07-01", { level: "good", worst: "battery" }), day("2026-07-02")], [...keys]);
    expect(from(["production", "production", "production", "battery"])).toEqual({ bad: 4, unknown: 0, first: "production", counts: { production: 3, consumption: 0, battery: 1 } });
    expect(from(["production", "production", "production"]).first).toBeNull(); // trop peu de jours
    expect(from(["production", "production", "battery", "battery"]).first).toBeNull(); // à égalité
    expect(from(["production", "production", "battery", null]).first).toBeNull(); // l'inconnu peut égaler
  });

  it("gradue l'axe aux seuils, et jusqu'à un écart qui les dépasse de beaucoup", () => {
    expect(gapAxis("production", [8, -12])).toEqual({ rules: [-20, -10, 10, 20], range: [-30, 30] });
    expect(gapAxis("consumption", [50.5, -6])).toEqual({ rules: [-20, 20, 60], range: [-30, 60] });
    expect(gapAxis("production", [-64])).toEqual({ rules: [-70, -20, 20], range: [-70, 30] });
    expect(gapAxis("battery", [34.5])).toEqual({ rules: [12, 40], range: [0, 40] });
  });

  it("donne à un écart le niveau de celui qu'on lit", () => {
    expect([10.4, -10.5, 20.49, 20.5].map((gap) => gapLevel("production", gap))).toEqual(["good", "fair", "fair", "poor"]);
    expect([5.4, 5.5, 12.5].map((gap) => gapLevel("battery", gap))).toEqual(["good", "fair", "poor"]);
  });

  it("regroupe sans trou, une semaine du lundi au dimanche même entre deux années", () => {
    const rows = days("2026-12-24", 14);
    expect(groupsOf(rows, "week", "2027-01-06").map((one) => [one.start, one.end, one.days.length, one.open])).toEqual([
      ["2026-12-21", "2026-12-27", 4, false],
      ["2026-12-28", "2027-01-03", 7, false],
      ["2027-01-04", "2027-01-10", 3, true],
    ]);
    expect(groupsOf(rows, "month", "2027-01-06").map((one) => one.saved)).toEqual([8, 6]);
    expect(groupsOf(rows, "year", "2027-01-06").map((one) => one.start)).toEqual(["2026-01-01", "2027-01-01"]);
  });

  it("pondère l'autonomie par la consommation", () => {
    const [one] = groupsOf([day("2026-06-01", { consumption_kwh: 30, own_kwh: 0 }), day("2026-06-02", { consumption_kwh: 10, own_kwh: 10 })], "month", "2026-07-01");
    expect(one.autonomy).toBe(25);
    expect(one.self_consumption).toBe(75);
  });

  it("garde inconnu ce qui n'est pas mesuré", () => {
    const none = { hours: 0, hours_missing: 24, hours_priced: 0, consumption_kwh: null, own_kwh: null, production_kwh: null, sold_kwh: null, cost_eur: null, saved_eur: null };
    const [one] = groupsOf([day("2026-06-01", none)], "day", "2026-07-01");
    expect(one).toMatchObject({ state: "missing", saved: null, autonomy: null, self_consumption: null });
    expect(groupsOf([day("2026-06-01"), day("2026-06-02", none)], "month", "2026-07-01")[0]).toMatchObject({ state: "partial", saved: 1 });
    const mute = { hours_priced: 0, cost_eur: null, saved_eur: null };
    expect(groupsOf([day("2026-06-01"), day("2026-06-02", mute)], "month", "2026-07-01")[0]).toMatchObject({ state: "full", unpriced: 24, saved: 1 });
  });

  it("s'ouvre sur hier, le dernier jour fini, et reste dans ce qui est mesuré", () => {
    const rows = days("2026-12-01", 31);
    expect(dayIn(rows, null, "2026-12-31")).toBe("2026-12-30");
    expect(dayIn(rows.slice(-1), null, "2026-12-31")).toBe("2026-12-31");
    expect(dayIn(rows, "2026-11-29", "2026-12-31")).toBe("2026-12-01");
    expect(dayIn(rows, "2027-01-29", "2026-12-31")).toBe("2026-12-31");
  });

  it("garde le jour suivi en changeant de période", () => {
    expect(carry("day", "2026-12-30", "2026-12-29")).toBe("2026-12-30");
    expect(carry("week", "2026-12-21", "2026-12-29")).toBe("2026-12-22"); // mardi
    expect(carry("week", "2026-12-28", "2027-01-02")).toBe("2027-01-02"); // semaine à cheval sur deux années
    expect(carry("month", "2026-11-01", "2026-12-29")).toBe("2026-11-29");
    expect(carry("month", "2026-02-01", "2026-01-31")).toBe("2026-02-28");
    expect(carry("year", "2027-01-01", "2028-02-29")).toBe("2027-02-28");
  });

  it("ne fait glisser la fenêtre que si le choix en sort", () => {
    expect(slide(null, 39, 12, 40)).toBe(28);
    expect(slide(28, 30, 12, 40)).toBe(28); // visible : rien ne bouge
    expect(slide(28, 27, 12, 40)).toBe(27); // en arrière : le choix d'abord
    expect(slide(10, 22, 12, 40)).toBe(11); // en avant : le choix à la fin
    expect(slide(28, 3, 12, 40)).toBe(0); // saut : elle finit sur le choix
    expect(slide(null, 2, 12, 3)).toBe(0);
    expect(slide(null, 1, Infinity, 2)).toBe(0);
  });

  it("compte les achats et les aides à leur date", () => {
    const list = [
      { day: "2025-06-01", amount_eur: 5000, label: "", aid: false },
      { day: "2025-09-01", amount_eur: 800, label: "", aid: true },
      { day: "2026-11-01", amount_eur: 2000, label: "", aid: false },
    ];
    expect(netPrice(list, "2025-05-31")).toBe(0);
    expect(netPrice(list, "2025-12-31")).toBe(4200);
    expect(netPrice(list, null)).toBe(6200);
  });

  it("n'annonce une année qu'après un an de mesures", () => {
    const today = "2026-12-31";
    expect(paybackOf(days("2026-06-01", 214), 4000, today)).toEqual({ kind: "wait", from: "2027-06-01" });
    const year = days("2025-12-01", 396);
    // 396 € économisés, 365 € par an : il reste 3 650 €, soit dix ans.
    expect(paybackOf(year, 4046, today)).toEqual({ kind: "year", year: 2036 });
    expect(paybackOf(year, 300, today)).toEqual({ kind: "done" });
    expect(paybackOf(year, 0, today)).toBeNull();
    expect(paybackOf(year.map((one) => ({ ...one, saved_eur: -1 })), 4000, today)).toEqual({ kind: "never" });
  });

  it("ne tire pas une année d'une saison sans mesure", () => {
    // Dix jours d'affilée sans prix : l'année en garde 97 %, mais pas ce mois-là.
    const holed = days("2025-12-01", 396, (index) => (index >= 65 && index < 75 ? { hours_priced: 0 } : {}));
    expect(paybackOf(holed, 4000, "2026-12-31")).toEqual({ kind: "gaps" });
    const thin = days("2025-12-01", 396, (index) => (index % 15 === 0 ? { hours_priced: 0 } : {}));
    expect(paybackOf(thin, 4000, "2026-12-31")).toEqual({ kind: "gaps" });
  });

  it("donne l'écart habituel sans que les signes se compensent", () => {
    const rows = [-30, 10, 20].map((gap, index) => day(`2026-12-0${index + 1}`, { production_gap: gap }));
    expect(usualGap(rows, "production")).toBe(20);
    expect(usualGap(rows.slice(0, 2), "production")).toBe(20);
    expect(usualGap(rows, "battery")).toBeNull();
  });

  it("ne range que les jours dont la confiance a été gardée", () => {
    const rows = [day("2026-12-01", { level: "good" }), day("2026-12-02", { level: "poor", confidence: "good" }), day("2026-12-03", { confidence: "fair" })];
    expect(byConfidence(rows)[0]).toEqual({ confidence: "good", levels: { good: 0, fair: 0, poor: 1 }, judged: 1 });
    expect(byConfidence(rows).map((one) => one.judged)).toEqual([1, 0, 0]); // toujours trois lignes
  });
});

it("Suivi s'ouvre sur le jour, comme les autres écrans", () => {
  expect(parseNext("#/follow")).toEqual({ view: "follow", period: "day", start: null });
  expect(parseNext("#/follow/month/2026-03-01")).toEqual({ view: "follow", period: "month", start: "2026-03-01" });
});

it("juste après minuit, la période qui commence n'est pas « sans mesure »", () => {
  const none = { hours: 0, hours_missing: 0, hours_priced: 0, consumption_kwh: null, own_kwh: null, production_kwh: null, sold_kwh: null, cost_eur: null, saved_eur: null };
  const rows = [day("2026-12-31"), day("2027-01-01", none)];
  for (const period of ["day", "month", "year"] as const) expect(groupsOf(rows, period, "2027-01-01").at(-1)).toMatchObject({ state: "full", open: true, saved: null });
  // Des heures finies sans mesure, ou un jour passé vide, restent hachurés.
  expect(groupsOf([rows[0], day("2027-01-01", { ...none, hours_missing: 3 })], "day", "2027-01-01")[1].state).toBe("missing");
  expect(groupsOf(rows, "day", "2027-01-02")[1].state).toBe("missing");
});
