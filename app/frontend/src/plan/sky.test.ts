import { describe, expect, it } from "vitest";

import { translate } from "../i18n/translate";
import { setNumberLanguage } from "./format";
import { SKY_CONDITIONS, precipitation, skyDayText, skyIcon, skyLabel, temperatureRange, temperatureSpan } from "./sky";
import type { SkyDay } from "./types";

const t = (key: string, params?: Record<string, string | number>) => translate("fr", key, params);

const DAY: SkyDay = {
  condition: "snowy",
  temperature_min: -2.4,
  temperature_max: 3,
  precipitation: null,
  temperature_unit: "°C",
  precipitation_unit: "mm",
  hours: [],
  now: null,
};

describe("temps de l'entité météo de HA (issue 454)", () => {
  setNumberLanguage("fr");

  it("chaque état de HA a son mot et son icône", () => {
    for (const condition of SKY_CONDITIONS) {
      expect(skyLabel(t, condition)).not.toBe(`sky.condition.${condition}`);
      expect(skyIcon(condition)).toBeTruthy();
    }
    expect(skyLabel(t, "clear-night")).toBe("nuit claire");
    expect(skyIcon("clear-night")).toBe("moon");
  });

  it("les éclaircies de nuit ont une lune, sans autre changement", () => {
    expect([skyIcon("partlycloudy", true), skyLabel(t, "partlycloudy", true)]).toEqual(["cloud-moon", "passages nuageux"]);
    for (const night of [false, null, undefined]) {
      expect([skyIcon("partlycloudy", night), skyLabel(t, "partlycloudy", night)]).toEqual(["cloud-sun", "éclaircies"]);
    }
    expect([skyIcon("rainy", true), skyLabel(t, "rainy", true)]).toEqual(["cloud-rain", "pluie"]);
  });

  it("un état inconnu s'affiche tel quel, sous un nuage", () => {
    expect(skyLabel(t, "brume-de-mer")).toBe("brume-de-mer");
    expect(skyIcon("brume-de-mer")).toBe("cloud");
    expect(skyLabel(t, null)).toBe("");
  });

  it("ce qui manque ne s'affiche pas, et les unités sont celles de l'entité", () => {
    expect(skyDayText(t, DAY)).toBe("Neige · −2 à 3 °C");
    expect(precipitation(DAY)).toBe("");
    expect(precipitation({ ...DAY, precipitation: 0.4, precipitation_unit: "in" })).toBe("0,4 in");
    expect(temperatureRange(t, { ...DAY, temperature_min: null, temperature_unit: "°F" })).toBe("3 °F");
    expect(skyDayText(t, { ...DAY, condition: null, temperature_min: null, temperature_max: null })).toBe("");
  });

  it("en court : un tiret entre deux températures, jamais à côté d'un signe moins", () => {
    const day = { ...DAY, temperature_min: 13, temperature_max: 23 };
    expect([temperatureSpan(t, day), temperatureSpan(t, day, true)]).toEqual(["13–23 °C", "13–23°"]);
    expect([temperatureSpan(t, DAY), temperatureSpan(t, DAY, true)]).toEqual(["−2 à 3 °C", "−2/3°"]);
    expect(temperatureSpan(t, { ...day, temperature_min: null }, true)).toBe("23°");
    expect(temperatureSpan(t, { ...day, temperature_min: null, temperature_max: null })).toBe("");
  });
});
