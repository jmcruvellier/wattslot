import { describe, expect, it } from "vitest";

import type { DeviceEnergy, Estimate } from "./data";
import { savedOf, savingsOf } from "./savings";
import { balance } from "./testData";

const device = (key: string, kwh: number, [paid, solar, battery]: [number, number, number] | [null, null, null], more: Partial<DeviceEnergy> = {}): DeviceEnergy => ({
  key,
  name: key,
  kind: "OtherLoad",
  energy_kwh: kwh,
  cost_eur: paid,
  solar_percent: null,
  cycles: null,
  covered_kwh: kwh,
  priced_kwh: kwh,
  priced_cost_eur: paid,
  saved_solar_eur: solar,
  saved_battery_eur: battery,
  ...more,
});
const HOUSE = {
  ...balance(),
  consumption_kwh: 40,
  subscription_eur: 0.5,
  export_income_eur: 0.05,
  saved_solar_eur: 2,
  saved_battery_eur: 1,
  recharge_eur: 0.2,
  cost_eur: 7.65,
  reference_cost_eur: 10.5,
};

describe("économies par appareil", () => {
  it("retrouve l'économie de la maison, vente et recharge comprises", () => {
    const found = savingsOf([device("a", 10, [1, 0.5, 0.2]), device("b", 5, [1, 0.1, 0.1])], [], HOUSE)!;
    expect(found.rows.map((one) => one.row.key)).toEqual(["a", "b"]);
    expect(found.rest.kwh).toBe(25);
    expect(found.rest.amounts.paid).toBeCloseTo(5);
    expect(savedOf(found.devices) + savedOf(found.rest.amounts) + found.sold - found.recharge).toBeCloseTo(found.reference - found.cost);
  });

  it("ne compte pas deux fois un appareil branché derrière un autre", () => {
    const box = device("box", 2, [0.2, 0.1, 0], { parent: "plug", outside: { energy_kwh: null, cost_eur: null, covered_kwh: null, priced_kwh: null, priced_cost_eur: null } });
    const found = savingsOf([device("plug", 6, [1, 0.3, 0.1]), box], [], HOUSE)!;
    expect(found.rows).toHaveLength(1);
    expect(found.rows[0].inside.map((one) => one.key)).toEqual(["box"]);
    expect(found.rest.kwh).toBe(34);
    expect(savedOf(found.devices)).toBeCloseTo(0.4);
  });

  it("réunit les petits appareils, pas ceux qui consomment beaucoup", () => {
    const small = Array.from({ length: 9 }, (_, index) => device(`s${index}`, 1, [0.1, 0.09 - index / 1000, 0]));
    const large = device("large", 8, [2, 0, 0]);
    const found = savingsOf([...small, large], [], HOUSE)!;
    expect(found.rows.map((one) => one.row.key)).toEqual(["s0", "s1", "s2", "s3", "s4", "s5", "s6", "large"]);
    expect(found.others.map((one) => one.row.key)).toEqual(["s7", "s8"]);
    // Un seul de trop garde son nom.
    expect(savingsOf(small.slice(0, 8), [], HOUSE)!.others).toEqual([]);
  });

  it("laisse une estimation dans le reste de la maison", () => {
    const guess = { key: "unmetered:1", devices: ["1"], names: ["Clim"], icon: "AirConditioner", linked: null, parent: null, energy_kwh: 8, cost_eur: 1, solar_percent: 10, days: 3, slots: [], saved_solar_eur: 0.2, saved_battery_eur: 0 } as Estimate;
    const found = savingsOf([device("a", 10, [1, 0.5, 0.2])], [guess], HOUSE)!;
    expect(found.rows).toHaveLength(1);
    expect(found.rest.kwh).toBe(30);
    expect(found.rest.inside).toEqual([guess]);
  });

  it("n'invente rien sans soleil ni batterie, ou sans prix", () => {
    expect(savingsOf([], [], { ...HOUSE, reference_cost_eur: null })).toBeNull();
    expect(savingsOf([], [], { ...HOUSE, saved_solar_eur: null })).toBeNull();
    const found = savingsOf([device("a", 10, [null, null, null])], [], HOUSE)!;
    expect(found.rows[0].amounts).toBeNull();
  });
});
