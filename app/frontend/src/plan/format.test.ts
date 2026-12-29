import { afterEach, describe, expect, it } from "vitest";

import table from "../i18n/numbers.json";
import type { Language } from "../i18n/translate";
import { axisTick, clock, duration, endClock, hour, kwh, percentText, setNumberLanguage, shareText, slotEnd, wholeHour } from "./format";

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

  it("finit une plage à minuit par « 24h » ; un moment, et une fin après minuit, gardent leur heure", () => {
    expect([1320, 1439.8, 1440, 1455].map((at) => endClock(at, "fr"))).toEqual(["22h", "24h", "24h", "0h15"]);
    expect(endClock(1440, "en")).toBe("24:00");
    expect(clock(1440, "fr")).toBe("0h");
  });

  it("finit la dernière tranche d'une infobulle par « 24h », comme les axes (07/12/2026)", () => {
    expect(slotEnd(14, "fr")).toBe("15h");
    expect(slotEnd(14, "en")).toBe("15:00");
    // « 23h–0h » se lisait sous un axe fini par « 24h ».
    expect(slotEnd(23, "fr")).toBe("24h");
    expect(slotEnd(23, "en")).toBe("24:00");
  });
});

describe("énergies, pourcentages, heures et durées", () => {
  afterEach(() => setNumberLanguage("en"));

  it("écrit la table partagée avec le serveur", () => {
    // Relue aussi par ``tests/test_languages.py``.
    const write: Record<string, (value: number, digits: number, language: Language) => string> = {
      energy: (value, digits) => `${kwh(value, digits)} kWh`,
      percent: (value) => percentText(value),
      clock: (value, _, language) => clock(value, language),
      duration: (value, _, language) => duration(value, language),
    };
    for (const [language, kind, value, digits, text] of table as [Language, string, number, number, string][]) {
      setNumberLanguage(language);
      expect(write[kind](value, digits, language), `${language} ${kind} ${value}`).toBe(text.replaceAll("\u00a0", " "));
    }
  });

  it("ne dit ni rien ni tout d'une part qui ne l'est pas", () => {
    setNumberLanguage("fr");
    expect([0, 0.2, 0.5, 99.4, 99.7, 100, null].map(shareText)).toEqual(["0 %", "< 1 %", "1 %", "99 %", "> 99 %", "100 %", "—"]);
  });
});
