// Option de la carte « Charge complète » d'Aujourd'hui (issue 462) : passé minuit, celle de la
// nuit en cours tant qu'elle n'est pas finie, puis celle de demain (constaté le 16/12/2026).

import { describe, expect, it } from "vitest";

import { tonight } from "./fullCharge";
import type { FullChargeAdvice, FullChargeOption } from "./types";

const option = (day: string, from_hour: number, to_hour: number): FullChargeOption => ({
  kind: "grid",
  day,
  from_hour,
  to_hour,
  cost_eur: 0,
  max_percent: 100,
});

const advice = (...options: FullChargeOption[]): FullChargeAdvice => ({
  due: "2026-12-16",
  status: "variant",
  day: null,
  late: true,
  options,
});

describe("option à régler sur la carte d'Aujourd'hui", () => {
  it("passé minuit, garde la charge de la nuit en cours jusqu'à sa fin", () => {
    const found = advice(option("2026-12-16", 1, 6), option("2026-12-17", 1, 6));
    expect(tonight(found, "2026-12-16", 5)?.day).toBe("2026-12-16"); // 0h05
    expect(tonight(found, "2026-12-16", 5 * 60 + 59)?.day).toBe("2026-12-16"); // 5h59
    expect(tonight(found, "2026-12-16", 6 * 60)?.day).toBe("2026-12-17"); // finie : demain
  });

  it("le soir, l'option de demain", () => {
    expect(tonight(advice(option("2026-12-17", 1, 6)), "2026-12-16", 20 * 60)?.day).toBe("2026-12-17");
    expect(tonight(advice(), "2026-12-16", 20 * 60)).toBeNull();
  });
});
