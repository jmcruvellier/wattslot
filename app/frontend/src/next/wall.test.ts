import { describe, expect, it } from "vitest";

import { boxesOf, chargeOf, fillOf, GAUGE, SCREEN, touchOf, WALL } from "./wall";

describe("batteries sur la façade", () => {
  it("toutes de la même taille, deux à gauche de la porte puis à droite, quatre au plus", () => {
    for (const count of [1, 2, 3, 4, 7]) {
      const boxes = boxesOf(count);
      expect(boxes).toHaveLength(Math.min(count, 4));
      expect(new Set(boxes.map(({ width, height }) => `${width} ${height}`))).toEqual(new Set(["50 84"]));
      expect(boxes.filter((box) => box.x < 700)).toHaveLength(Math.min(count, 2));
    }
    // Seule ou à deux, une colonne garde le même milieu.
    const middle = (count: number) => boxesOf(count).reduce((sum, box) => sum + box.y + box.height / 2, 0) / count;
    expect(middle(1)).toBe(middle(2));
  });

  it("la couleur suit la charge écrite, aux seuils de Home Assistant", () => {
    const colours = [0, 20, 20.4, 20.5, 69.4, 69.5, 100].map(chargeOf);
    expect(colours).toEqual(["low", "low", "low", "medium", "medium", "high", "high"]);
  });

  it("presque vide se distingue de vide, sans dépasser la jauge", () => {
    expect(fillOf(0, 68)).toBe(0);
    expect(fillOf(1, 68)).toBe(5);
    expect(fillOf(50, 68)).toBe(34);
    expect(fillOf(103, 68)).toBe(68);
  });

  it("la jauge tient dans l'écran, et garde 5 px de large sur un petit téléphone", () => {
    expect(GAUGE.x).toBeGreaterThan(SCREEN.x);
    expect(GAUGE.x + GAUGE.width).toBeLessThan(SCREEN.x + SCREEN.width);
    expect(GAUGE.y + GAUGE.height).toBeLessThan(SCREEN.y + SCREEN.height);
    expect(GAUGE.width * 0.191).toBeGreaterThan(5);
  });

  it("ne se chevauchent pas, et tiennent dans la zone à toucher et la façade", () => {
    const boxes = boxesOf(4);
    expect(boxes[1].y).toBeGreaterThan(boxes[0].y + boxes[0].height);
    for (const count of [1, 2, 3, 4]) {
      const touch = touchOf(count);
      for (const box of boxesOf(count)) {
        expect(box.x).toBeGreaterThan(touch.x);
        expect(box.x + box.width).toBeLessThan(touch.x + touch.width);
        expect(box.y).toBeGreaterThan(touch.y);
        expect(box.y + box.height).toBeLessThan(touch.y + touch.height);
      }
      expect(touch.x + touch.width).toBeLessThanOrEqual(WALL.x + WALL.width);
      // 44 px sur un téléphone de 390 px avec une piscine : 0,191 px par pixel de l'image.
      expect(Math.min(touch.width, touch.height) * 0.191).toBeGreaterThan(44);
    }
  });
});
