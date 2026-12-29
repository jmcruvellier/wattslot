import { describe, expect, it } from "vitest";

import { formatMoney, shownAmount, tinyAmount } from "../i18n/money";
import { chargeBehind, dayCostState, gapText, shownSaving } from "./cost";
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

describe("économie écrite à côté des deux coûts", () => {
  it("vaut la différence des montants affichés, pas l'écart exact arrondi", () => {
    // 2,2151 € au lieu de 2,2449 € : écart exact 0,0298 €, lu « 2,22 € au lieu de 2,24 € ».
    expect(shownSaving(2.2151, 2.2449)).toEqual({ amount: 0.02, percent: (0.02 / 2.24) * 100 });
    expect(shownSaving(2.2449, 2.2151).amount).toBe(-0.02);
    expect(shownSaving(1.004, 1.0)).toEqual({ amount: 0, percent: 0 });
  });

  it("ne divise pas par un coût de référence affiché nul", () => {
    expect(shownSaving(0.2, 0)).toEqual({ amount: -0.2, percent: null });
    expect(shownSaving(0.2, 0.004)).toEqual({ amount: -0.196, percent: null });
  });

  it("retombe toujours sur les montants lus, et sa part reste à moins de deux points de la part exacte", () => {
    const read = (value: number) => Math.round(Number(formatMoney("en", "EUR", value).replace("−", "-").replace(/[^0-9.-]/g, "")) * 100);
    for (let index = 0; index < 4000; index += 1) {
      const [cost, reference] = [((index * 7919) % 90000) / 10000 - 1, 1 + ((index * 104729) % 90000) / 10000];
      if (tinyAmount(cost)) continue; // « < 0,01 € » ne se soustrait pas
      const { amount, percent } = shownSaving(cost, reference);
      expect(read(amount)).toBe(read(reference) - read(cost));
      const exact = (Math.abs(reference - cost) / reference) * 100;
      if (exact <= 100) expect(Math.abs((percent ?? 0) - exact)).toBeLessThan(1.6);
      expect(shownAmount(cost) * 100).toBeCloseTo(read(cost), 6);
    }
  });
});

describe("écart avec hier", () => {
  const t = (key: string, values?: Record<string, string>) => [key, ...Object.values(values ?? {})].join(" ");
  const read = (cost: number, former: number) => gapText(cost, former, "yesterday", { money: (value) => formatMoney("en", "EUR", value) }, t);

  it("est la différence des deux coûts affichés", () => {
    expect(read(2.356, 2.261)).toBe("next.more_than_yesterday €0.10"); // 2,36 et 2,26 : pas 0,09
    expect(read(2.123, 2.5)).toBe("next.less_than_yesterday €0.38");
    expect(read(2.261, 2.259)).toBe("next.same_as_yesterday");
  });

  it("ne chiffre pas l'écart entre deux coûts qui se lisent « < 0,01 € »", () => {
    expect(read(0.004, 0.006)).toBe("next.same_as_yesterday"); // pas « 0,01 € de moins »
    expect(shownSaving(0.004, 0.008)).toEqual({ amount: 0, percent: null });
    expect(read(0.004, 0)).toBe("next.more_than_yesterday <\u00a0€0.01");
    expect(shownSaving(0.008, 0.3).amount).toBeCloseTo(0.292, 6); // 0,29 €, pas 0,30 - 0,01
    expect(shownSaving(0.4, 12.3, "HUF").percent).toBeCloseTo((11.9 / 12) * 100, 6);
  });
});
