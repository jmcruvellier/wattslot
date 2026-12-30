import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import type { DayCycle } from "./data";
import { ranOf, totalOf } from "./doneCycles";
import type { UserRequest } from "./requests";

const DAY = "2026-10-17";
const cycle = (start: string, minutes: number, extra: Partial<DayCycle> = {}): DayCycle => {
  const from = new Date(`${DAY}T${start}:00+02:00`);
  return { device: "washer", start: from.toISOString(), end: new Date(from.getTime() + minutes * 60_000).toISOString(), minutes, energy_kwh: 0.5, mean_w: 300, cost_eur: 0.01, solar_percent: 80, ...extra };
};
const asked = (id: number, extra: Partial<UserRequest> = {}): UserRequest => ({
  id,
  device: "washer",
  created_at: `${DAY}T06:00:00Z`,
  latest: null,
  flexible: true,
  finish_hour: null,
  status: "done",
  launched_on: DAY,
  closed_at: `${DAY}T14:00:00Z`,
  cycle: null,
  planned_day: null,
  start_min: null,
  ...extra,
});
const row = (request: UserRequest, from: number | null = null) => ({ id: `app-${request.id}`, device: request.device, reading: { from, request } });

beforeEach(() => setHomeTimeZone("Europe/Paris"));
afterEach(() => setHomeTimeZone(undefined));

describe("le cycle d'une demande terminée", () => {
  const [first, second] = [cycle("09:00", 90), cycle("12:00", 90)];

  it("est celui dont le plan a reconnu le départ, même dans le désordre", () => {
    const found = ranOf([row(asked(1), 12 * 60 + 1), row(asked(2), 9 * 60)], [first, second]);
    expect([found.get("app-1"), found.get("app-2")]).toEqual([second, first]);
  });

  it("n'est jamais pris à une autre demande ni à un autre appareil", () => {
    const found = ranOf([row(asked(1), 9 * 60), row(asked(2), 9 * 60), row(asked(3, { device: "dryer" }))], [first, second]);
    expect([found.get("app-1"), found.get("app-2"), found.get("app-3")]).toEqual([first, "unknown", "unknown"]);
  });

  it("sans plan gardé : seulement quand demandes lancées et cycles sont en même nombre", () => {
    expect([...ranOf([row(asked(2)), row(asked(1))], [first, second])]).toEqual([
      ["app-1", first],
      ["app-2", second],
    ]);
    expect([...ranOf([row(asked(1))], [first, second])]).toEqual([["app-1", "unknown"]]);
  });

  it("close à la main : déclarée sans mesure, sauf si un seul cycle est parti entre-temps", () => {
    const manual = { launched_on: null };
    expect(ranOf([row(asked(1, manual))], []).get("app-1")).toBe("declared");
    expect(ranOf([row(asked(1, { ...manual, created_at: `${DAY}T11:00:00Z` }))], [first]).get("app-1")).toBe("declared"); // parti avant la demande
    expect(ranOf([row(asked(1, manual))], [first]).get("app-1")).toBe(first);
    expect(ranOf([row(asked(1, manual))], [first, second]).get("app-1")).toBe("unknown");
  });
});

describe("le total des cycles", () => {
  it("pondère la part solaire par l'énergie", () => {
    const total = totalOf([cycle("09:00", 60, { energy_kwh: 1, solar_percent: 100, battery_percent: 0, cost_eur: 0 }), cycle("12:00", 60, { energy_kwh: 3, solar_percent: 20, battery_percent: 12, cost_eur: 0.3 })]);
    expect(total).toEqual({ energy: 4, solar: 40, battery: 9, cost: 0.3 });
  });

  it("ne totalise pas une valeur qui manque à l'un d'eux", () => {
    expect(totalOf([cycle("09:00", 60), cycle("12:00", 60, { cost_eur: null, solar_percent: null })])).toEqual({ energy: 1, solar: null, battery: null, cost: null });
  });
});
