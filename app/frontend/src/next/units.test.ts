import { beforeAll, describe, expect, it } from "vitest";

import { setNumberLanguage } from "../plan/format";
import { energyText } from "./units";

describe("énergie à lire", () => {
  beforeAll(() => setNumberLanguage("fr"));

  it("ne montre pas une petite consommation comme un zéro", () => {
    expect(energyText(3.84)).toBe("3,8 kWh");
    expect(energyText(0.05)).toBe("0,1 kWh");
    expect(energyText(0.04)).toBe("0,04 kWh");
    expect(energyText(-0.02)).toBe("-0,02 kWh");
    expect(energyText(0.003)).toBe("< 0,01 kWh");
  });

  it("garde le vrai zéro, et le tiret d'une valeur inconnue", () => {
    expect(energyText(0)).toBe("0,0 kWh");
    expect(energyText(null)).toBe("—");
    expect(energyText(undefined)).toBe("—");
  });
});
