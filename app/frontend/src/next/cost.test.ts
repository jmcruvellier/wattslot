import { describe, expect, it } from "vitest";

import { chargeBehind, dayCostState } from "./cost";
import { balance, dayReport } from "./testData";

const costs = (battery_eur: number | null) => ({ bands: [], battery_kwh: 4, battery_eur });

describe("ce que vaut un coût", () => {
  it("mesuré jusqu'ici, prévu, définitif, ou mesuré avec des trous", () => {
    expect(dayCostState(dayReport({ when: "today", basis: "measured" }))).toBe("so_far");
    expect(dayCostState(dayReport({ when: "today" }))).toBe("expected");
    expect(dayCostState(dayReport({ when: "future" }))).toBe("expected");
    expect(dayCostState(dayReport({ when: "past" }))).toBe("final");
    expect(dayCostState(dayReport({ when: "past", balance: balance({ hours: 22, hours_priced: 22, hours_missing: 2 }) }))).toBe("partial");
    expect(dayCostState(dayReport({ when: "past", balance: balance({ hours_priced: 20 }) }))).toBe("partial");
    expect(dayCostState(dayReport({ when: "today", basis: "measured", balance: balance({ hours: 11, hours_priced: 11, hours_missing: 1 }) }))).toBe("partial");
  });
});

describe("surcoût attribué à la charge de la batterie sur le réseau", () => {
  it("seulement si elle l'explique à elle seule", () => {
    expect(chargeBehind(0.07, balance(), costs(0.55))).toBe(0.55);
    expect(chargeBehind(0.8, balance(), costs(0.55))).toBeNull();
  });

  it("jamais sans charge payée, sans son coût, ni quand des heures manquent", () => {
    expect(chargeBehind(0.07, balance(), costs(0))).toBeNull();
    expect(chargeBehind(0.07, balance(), costs(null))).toBeNull();
    expect(chargeBehind(0.07, balance(), null)).toBeNull();
    expect(chargeBehind(0.07, balance({ hours_missing: 1 }), costs(0.55))).toBeNull();
    expect(chargeBehind(0.07, balance({ hours_priced: 23 }), costs(0.55))).toBeNull();
  });
});
