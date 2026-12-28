import { describe, expect, it } from "vitest";

import { longText, type LiveNow } from "./instant";

const now = (more: object) => ({ production_w: 3200, consumption_w: 488, grid_w: -2800, instant: { readings: {} }, ...more }) as unknown as LiveNow;

describe("place laissée aux textes longs autour de la maison", () => {
  it("ne change rien aux états courants", () => {
    expect(longText(undefined)).toBeUndefined();
    expect(longText(now({}))).toBeUndefined();
    expect(longText(now({ production_w: 0 }))).toBeUndefined();
    expect(longText(now({ production_w: null, grid_w: null }))).toBeUndefined();
  });

  it("toute fenêtre : relevé ancien, dernier relevé connu, mesures non concordantes", () => {
    expect(longText(now({ instant: { readings: { grid: { at: "2026-06-10T15:59:00Z", old: true } } } }))).toBe("always");
    expect(longText(now({ last_at: "2026-06-10T15:59:00Z" }))).toBe("always");
    expect(longText(now({ instant: { readings: {}, unsettled: true } }))).toBe("always");
  });

  it("petite fenêtre : production négligeable, 10 kW et plus", () => {
    expect(longText(now({ production_w: 9 }))).toBe("small");
    expect(longText(now({ grid_w: -11800 }))).toBe("small");
  });
});
