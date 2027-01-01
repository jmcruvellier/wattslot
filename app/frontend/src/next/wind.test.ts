import { describe, expect, it } from "vitest";

import { Leaves, leavesOf, swayOf, toward, windOf } from "./wind";

const now = (condition: string, wind_kmh?: number | null) => ({ condition, temperature: 8, at: "2026-12-31T10:00:00+01:00", wind_kmh });

describe("Le vent autour de la maison", () => {
  it("ne montre rien sans une vitesse connue, même par temps « venteux »", () => {
    expect([windOf(null), windOf(undefined), windOf(now("windy")), windOf(now("windy", null)), windOf(now("windy", 0)), windOf(now("sunny", 4.9))]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(windOf(now("sunny", 12))).toBe(12);
  });

  it("bouge de plus en plus, puis plafonne", () => {
    expect(swayOf(0)).toBe(0);
    const forces = [5, 12, 25, 45, 60].map(swayOf);
    expect(forces).toEqual([...forces].sort((a, b) => a - b));
    expect(swayOf(60)).toBeCloseTo(1.6);
    expect(swayOf(120)).toBe(swayOf(60));
  });

  it("n'emporte des feuilles que dès 20 km/h, douze au plus", () => {
    expect([0, 12, 19.9, 20, 23.9, 24, 25, 45, 59.9, 60, 130].map(leavesOf)).toEqual([0, 0, 0, 2, 2, 3, 3, 8, 11, 12, 12]);
  });

  it("passe d'une force à l'autre peu à peu, et l'atteint", () => {
    let force = toward(0, 1, 0.03);
    expect(force).toBeGreaterThan(0);
    expect(force).toBeLessThan(0.1);
    for (let step = 0; step < 200; step += 1) force = toward(force, 1, 0.03);
    expect(force).toBe(1);
  });

  it("garde chaque feuille à sa place quand le vent change, et les efface peu à peu", () => {
    const leaves = new Leaves();
    for (let step = 0; step < 60; step += 1) expect(leaves.step(0.033, 60)).toBe(true);
    expect(leaves.all.every((leaf) => leaf.seen === 1)).toBe(true);
    const before = leaves.all.map((leaf) => leaf.along);
    leaves.step(0.033, 25);
    leaves.all.forEach((leaf, index) => expect((leaf.along - before[index] + 1) % 1).toBeLessThan(0.02));
    expect(leaves.all[11].seen).toBeCloseTo(0.967);
    for (let step = 0; step < 40; step += 1) leaves.step(0.033, 25);
    expect(leaves.all.filter((leaf) => leaf.seen > 0)).toHaveLength(3);
    let flying = true;
    for (let step = 0; step < 40; step += 1) flying = leaves.step(0.033, 0);
    expect(flying).toBe(false);
  });
});
