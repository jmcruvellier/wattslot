import { describe, expect, it } from "vitest";

import { lightAt, sceneOf, toneOf, type Daylight } from "./decor";

const at = (hour: number, minute = 0) => hour * 60 + minute;
const WINTER: Daylight = { sunrise: "2026-12-31T08:44:00+01:00", sunset: "2026-12-31T17:02:00+01:00", up: false };
const now = (condition: string | null, extra: object = {}) => ({ condition, temperature: 8, at: "2026-12-31T10:00:00+01:00", ...extra });

describe("La lumière du moment", () => {
  it("suit le lever et le coucher du soleil, peu à peu", () => {
    const moment = (minute: number) => {
      const { from, to, part } = lightAt(WINTER, minute);
      return part === 0 ? from : `${from} > ${to}`;
    };
    expect([at(2), at(8, 20), at(8, 50), at(9, 30), at(12), at(16, 10), at(16, 50), at(17, 20), at(20)].map(moment)).toEqual([
      "night", "night > dawn", "dawn", "dawn > day", "day", "day > dusk", "dusk", "dusk > night", "night",
    ]);
    expect(lightAt(WINTER, at(12, 53)).course).toBeCloseTo(0.5, 2);
    expect(lightAt(WINTER, at(8, 40)).course).toBeNull();
  });

  it("tient les jours très courts, le soleil de minuit et la nuit polaire", () => {
    const short = { sunrise: "2026-12-31T11:40:00+01:00", sunset: "2026-12-31T12:20:00+01:00", up: false };
    for (let minute = 0; minute < 1440; minute += 5) {
      const { part } = lightAt(short, minute);
      expect(part).toBeGreaterThanOrEqual(0);
      expect(part).toBeLessThanOrEqual(1);
    }
    expect(lightAt(short, at(12)).from).not.toBe("night");
    const late = { sunrise: "2026-06-21T03:00:00+02:00", sunset: "2026-06-21T00:20:00+02:00", up: true };
    expect([at(0, 10), at(1, 40), at(12), at(23, 58)].map((minute) => lightAt(late, minute).from)).toEqual(["dusk", "night", "day", "dusk"]);
    expect(lightAt({ sunrise: null, sunset: null, up: false }, at(12)).from).toBe("night");
    expect(lightAt({ sunrise: null, sunset: null, up: true }, at(0)).from).toBe("day");
  });
});

describe("Le temps du décor", () => {
  it("reprend le relevé, sans rien inventer", () => {
    expect(sceneOf(null)).toEqual({ sky: null, fall: null, heavy: false, fog: false, storm: false, wind: 0 });
    expect(sceneOf(now("exceptional")).sky).toBeNull();
    expect(sceneOf(now("snowy"))).toMatchObject({ sky: "covered", fall: "snow", heavy: false });
    expect(sceneOf(now("pouring"))).toMatchObject({ fall: "rain", heavy: true });
    // Orage sans pluie annoncée : pas de pluie.
    expect(sceneOf(now("lightning"))).toMatchObject({ fall: null, storm: true });
  });

  it("dit la force du vent et de la pluie", () => {
    const wind = (condition: string, wind_kmh: number | null) => sceneOf(now(condition, { wind_kmh })).wind;
    expect([wind("sunny", null), wind("sunny", 12), wind("sunny", 25), wind("sunny", 40), wind("windy", null), wind("windy", 55)]).toEqual([0, 0, 1, 2, 1, 2]);
    expect(sceneOf(now("rainy", { rate_mm_h: 3 })).heavy).toBe(false);
    expect(sceneOf(now("rainy", { rate_mm_h: 4 })).heavy).toBe(true);
    expect(sceneOf(now("snowy", { rate_mm_h: 2 })).heavy).toBe(true);
    expect(sceneOf(now("cloudy", { rate_mm_h: 9 })).heavy).toBe(false);
  });

  it("laisse la maison telle quelle en plein jour, et l'assombrit la nuit", () => {
    const day = lightAt(WINTER, at(12));
    expect(toneOf(day, sceneOf(now("sunny")))).toBeNull();
    expect(toneOf(day, sceneOf(now("rainy")))![0]).toBeCloseTo(0.9);
    expect(toneOf(lightAt(WINTER, at(2)), sceneOf(null))![0]).toBeCloseTo(0.31);
  });
});
