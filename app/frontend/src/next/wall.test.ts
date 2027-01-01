import { describe, expect, it } from "vitest";

import { boxesOf, touchOf, WALL } from "./wall";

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
