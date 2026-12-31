import { describe, expect, it } from "vitest";

import { motionOf, paceOf, POOL, POOL_BOX, waterOf } from "./basin";
import { sceneOf, type Light } from "./decor";
import { EMPTY_HOUSE, type House } from "./home";
import type { LiveNow } from "./instant";

const pump = { key: "pump", name: "Filtration", kind: "PoolPump", sensors: [] };
const house = (speeds: { name: string; kw: number }[]) =>
  ({ ...EMPTY_HOUSE, devices: [pump], configuration: { devices: [{ key: "pump", runtime: { speeds } }] } }) as unknown as House;
const live = (power_w?: number) => ({ instant: { devices: power_w === undefined ? {} : { pump: { power_w } } } }) as unknown as LiveNow;
const THREE = [{ name: "Boost", kw: 0.7 }, { name: "Silence", kw: 0.13 }, { name: "Éco", kw: 0.415 }];

describe("piscine de Maintenant", () => {
  it("la vitesse se lit sur la puissance, comme dans le plan : à mi-chemin de la précédente", () => {
    const read = (watts?: number) => {
      const { speed, level } = paceOf(pump as never, house(THREE), live(watts));
      return [speed, level];
    };
    expect(read(0)).toEqual([null, 0]);
    expect(read(19)).toEqual([null, 0]);
    expect(read(125)).toEqual(["Silence", 1]);
    expect(read(272)).toEqual(["Silence", 1]);
    expect(read(273)).toEqual(["Éco", 2]);
    expect(read(690)).toEqual(["Boost", 3]);
  });

  it("sans vitesses réglées, une allure moyenne ; sans mesure, une eau immobile", () => {
    expect(paceOf(pump as never, house([]), live(400))).toEqual({ watts: 400, speed: null, level: 2 });
    expect(paceOf(pump as never, house(THREE), live())).toEqual({ watts: null, speed: null, level: 0 });
    expect(paceOf(pump as never, house(THREE), null).level).toBe(0);
  });

  it("l'eau va plus vite d'une vitesse à la suivante, et ne bouge pas à l'arrêt", () => {
    const paces = [0, 1, 1.5, 2, 3].map((level) => motionOf(level).pace);
    expect(paces[0]).toBe(0);
    expect([...paces].sort((a, b) => a - b)).toEqual(paces);
  });

  it("le bassin entier tient dans sa toile", () => {
    for (const [x, y] of POOL) {
      expect(x).toBeGreaterThan(POOL_BOX.x);
      expect(x).toBeLessThan(POOL_BOX.x + POOL_BOX.width);
      expect(y).toBeGreaterThan(POOL_BOX.y);
      expect(y + 20).toBeLessThan(POOL_BOX.y + POOL_BOX.height);
    }
  });

  it("la nuit et la pluie changent les reflets", () => {
    const at = (from: Light["from"]): Light => ({ from, to: from, part: 0, course: null });
    const rain = sceneOf({ condition: "rainy" } as never);
    expect(waterOf(at("night"), sceneOf(undefined), null).night).toBe(1);
    expect(waterOf(null, sceneOf(undefined), null)).toMatchObject({ night: 0, rain: false, glint: 1 });
    expect(waterOf(at("day"), rain, null)).toMatchObject({ rain: true, glint: 0.3 });
  });
});
