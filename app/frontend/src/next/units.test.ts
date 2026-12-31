import { beforeAll, describe, expect, it } from "vitest";

import { setNumberLanguage } from "../plan/format";
import { energyGap, energyText } from "./units";

describe("énergie à lire", () => {
  beforeAll(() => setNumberLanguage("fr"));

  it("ne montre pas une petite consommation comme un zéro", () => {
    expect(energyText(3.84)).toBe("3,8 kWh");
    expect(energyText(0.05)).toBe("0,05 kWh"); // « 0,1 » : le double (31/12/2026)
    expect(energyText(0.14)).toBe("0,14 kWh");
    expect(energyText(0.994)).toBe("0,99 kWh");
    expect(energyText(0.996)).toBe("1,0 kWh");
    expect(energyText(0.04)).toBe("0,04 kWh");
    expect(energyText(-0.02)).toBe("−0,02 kWh");
    expect(energyText(0.003)).toBe("< 0,01 kWh");
  });

  it("écrit un écart comme les deux énergies qu'il compare", () => {
    expect(energyGap(0.05, 0)).toEqual({ value: 0.05, text: "0,05 kWh" });
    expect(energyGap(0.05, 0.03)).toEqual({ value: 0.02, text: "0,02 kWh" });
    expect(energyGap(0.05, 0.05).value).toBe(0);
    expect(energyGap(11.96, 12.42)).toEqual({ value: -0.4, text: "0,4 kWh" });
    expect(energyGap(0.05, 5.42)).toEqual({ value: -5.37, text: "5,4 kWh" });
  });

  it("garde le vrai zéro, et le tiret d'une valeur inconnue", () => {
    expect(energyText(0)).toBe("0,0 kWh");
    expect(energyText(null)).toBe("—");
    expect(energyText(undefined)).toBe("—");
  });
});
