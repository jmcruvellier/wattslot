import { describe, expect, it } from "vitest";

import { EMPTY_HOUSE, type House } from "./home";
import type { LiveNow } from "./instant";
import { drawn, gauge, outlines, places, roofOf, shareOf } from "./roof";

const house = (suns: [string, number | null, number | null][]): House =>
  ({
    ...EMPTY_HOUSE,
    devices: suns.map(([name]) => ({ key: name, name, kind: "SolarInstallation", sensors: [] })),
    configuration: { devices: suns.map(([key, panel_count, max_power_w]) => ({ key, panel_count, max_power_w })) },
  }) as unknown as House;
const live = (powers: Record<string, number>, production = 0) =>
  ({ production_w: production, instant: { devices: Object.fromEntries(Object.entries(powers).map(([key, power_w]) => [key, { power_w }])) } }) as unknown as LiveNow;
const none = { data: null };

describe("toit de Maintenant", () => {
  it("trois panneaux sur une rangée, six sur deux, dix : tout le toit", () => {
    const size = (count: number) => [places(count).top.length, places(count).bottom.length];
    expect([1, 2, 3, 4, 5, 6, 7, 10].map(size)).toEqual([[1, 0], [2, 0], [3, 0], [2, 2], [3, 2], [3, 3], [4, 3], [5, 5]]);
    expect(outlines(3)).toHaveLength(1);
    expect(outlines(6)).toHaveLength(3); // deux rangées, et la fente entre elles
  });

  it("au-delà de dix, chaque installation garde sa part, et un panneau au moins", () => {
    expect(drawn([1, 1, 1, 1, 2])).toEqual([1, 1, 1, 1, 2]);
    expect(drawn([1, 30])).toEqual([1, 9]);
    expect(drawn([10, 10])).toEqual([5, 5]);
    expect(drawn(Array.from({ length: 12 }, () => 1)).reduce((sum, count) => sum + count, 0)).toBe(10);
  });

  it("les installations d'un panneau d'abord, puis celle de deux, d'un seul tenant", () => {
    const roof = roofOf(house([["Garage", 2, 1000], ["Sud 2", 1, 400], ["Sud 1", 1, 400]]));
    expect(roof?.map((panel) => panel.device.name)).toEqual(["Sud 1", "Sud 2", "Garage", "Garage"]);
  });

  it("un nombre manque : le toit de l'image, rien de deviné", () => {
    expect(roofOf(house([["A", 2, 1000], ["B", null, 400]]))).toBeNull();
    expect(roofOf(house([]))).toBeNull();
  });

  it("la part de sa puissance maximale ; sans puissance ou sans mesure, aucune", () => {
    const home = house([["A", 1, 400], ["B", 1, null], ["C", 1, 400]]);
    const now = live({ A: 164, B: 200 });
    const share = (index: number) => shareOf(home.devices[index], home, now, none);
    expect([share(0), share(1), share(2)]).toEqual([0.41, null, null]);
    expect(shareOf(home.devices[0], home, live({ A: 520 }), none)).toBe(1);
    const alone = house([["A", 6, 3000]]);
    expect(shareOf(alone.devices[0], alone, live({}, 1500), none)).toBe(0.5);
  });

  it("la jauge monte du bas : pleine, plus rien de vide ; à zéro, pas de limite", () => {
    const [corners] = places(1).top;
    expect(gauge(corners, 1)).toEqual({ empty: null, line: null });
    expect(gauge(corners, 0).line).toBeNull();
    const half = gauge(corners, 0.5);
    expect(half.line![0][1]).toBeGreaterThan(corners[0][1]);
    expect(half.line![0][1]).toBeLessThan(corners[3][1]);
  });
});
