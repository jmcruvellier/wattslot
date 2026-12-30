import { describe, expect, it } from "vitest";

import fr from "../i18n/catalogs/fr.json";
import { setNumberLanguage } from "../plan/format";
import { solarText, sourcesOf } from "./solarShare";

setNumberLanguage("fr");

const plain = (value: string | null) => value?.replace(/\s/g, " ") ?? null;
const parts = (solar: number | null, battery?: number | null) => {
  const { direct, stored } = sourcesOf(solar, battery);
  return [plain(direct), plain(stored)];
};
const t = ((key: string, values: Record<string, string>) =>
  (fr.next as unknown as Record<string, string>)[key.replace("next.", "")].replace(/\{(\w+)\}/g, (_, name: string) => values[name]).replace(/\s/g, " ")) as Parameters<typeof solarText>[2];

describe("d'où vient l'autonomie", () => {
  it("ses deux parts font le total affiché", () => {
    expect(parts(85.4, 30.8)).toEqual(["54 %", "31 %"]); // 54,6 en direct : 55 + 31 ne ferait pas 85
    expect(parts(83, 25)).toEqual(["58 %", "25 %"]);
  });

  it("une part nulle n'est pas citée, une part infime l'est", () => {
    expect(parts(100, 0)).toEqual(["100 %", null]);
    expect(parts(40, 40)).toEqual([null, "40 %"]);
    expect(parts(0, 0)).toEqual([null, null]);
    expect(parts(50.2, 0.2)).toEqual(["50 %", "< 1 %"]);
    expect(parts(1.2, 0.6)).toEqual(["< 1 %", "1 %"]);
  });

  it("rien sans batterie, ni tant que le partage n'est pas connu", () => {
    expect(parts(83)).toEqual([null, null]);
    expect(parts(null, null)).toEqual([null, null]);
  });

  it("dans la liste des équipements, le total seul", () => {
    expect(solarText(83, false, t)).toBe("83 % solaire");
    expect(solarText(83, true, t)).toBe("83 % d'autonomie");
  });
});
