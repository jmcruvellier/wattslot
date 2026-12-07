import { afterEach, describe, expect, it } from "vitest";

import { axisTick, clock, hour, setNumberLanguage, slotEnd, wholeHour } from "./format";

describe("graduations des axes", () => {
  afterEach(() => setNumberLanguage("en"));

  it("virgule décimale en français, unité accolée par une espace insécable", () => {
    setNumberLanguage("fr");
    expect(axisTick("kWh")(0.75)).toBe("0,75\u00a0kWh");
    expect(axisTick("kWh")(-0.3)).toBe("-0,3\u00a0kWh");
    expect(axisTick("%")(50)).toBe("50\u00a0%");
  });

  it("point décimal en anglais", () => {
    expect(axisTick("kWh")(1.5)).toBe("1.5\u00a0kWh");
  });
});

describe("heures", () => {
  it("écrit l'heure ronde d'une liste ou d'un axe comme le reste de l'écran, 24 compris", () => {
    // « 6 h » restait dans les listes d'heures de Ma maison hors du français, et la frise
    // finissait par « 0:00 » quand les graphiques finissaient par « 24:00 » (02/12/2026).
    expect(wholeHour(6, "fr")).toBe("6h");
    expect(wholeHour(6, "en")).toBe("6:00");
    expect(wholeHour(24, "fr")).toBe("24h");
    expect(wholeHour(24, "de")).toBe("24:00");
  });

  it("arrondit à la minute sans jamais écrire 60 minutes", () => {
    expect(clock(14.999 * 60, "fr")).toBe("15h");
    expect(hour(14.999, "fr")).toBe("15h");
    expect(hour(14.999, "en")).toBe("15:00");
    expect(clock(23.9999 * 60, "fr")).toBe("0h");
    expect(clock(10 * 60 + 5, "fr")).toBe("10h05");
  });

  it("finit la dernière tranche d'une infobulle par « 24h », comme les axes (07/12/2026)", () => {
    expect(slotEnd(14, "fr")).toBe("15h");
    expect(slotEnd(14, "en")).toBe("15:00");
    // « 23h–0h » se lisait sous un axe fini par « 24h ».
    expect(slotEnd(23, "fr")).toBe("24h");
    expect(slotEnd(23, "en")).toBe("24:00");
  });
});
