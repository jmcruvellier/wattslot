import { afterEach, expect, it, vi } from "vitest";

import type { Light, Scene } from "./decor";
import { painter } from "./skyPaint";

afterEach(() => vi.restoreAllMocks());

/** Une toile sans dessin, qui retient où les images sont posées. */
function blank(drawn: number[][] = []) {
  const known: Record<string, unknown> = {
    canvas: { width: 700, height: 600 },
    drawImage: (_: unknown, ...place: number[]) => drawn.push(place),
    createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
  };
  return new Proxy(known, { get: (own, name) => own[name as string] ?? (() => undefined) }) as unknown as CanvasRenderingContext2D;
}

const night: Light = { from: "night", to: "night", part: 0, course: null };
const calm: Scene = { sky: "clear", fall: null, heavy: false, fog: false, storm: false, wind: 0 };

it.each<[string, Partial<Scene>, number]>([
  ["couvert", { sky: "covered" }, 3],
  ["avec des éclaircies", { sky: "broken" }, 2],
  ["clair et venteux", { wind: 2 }, 2],
])("ne commence aucun nuage sous le haut du ciel, par temps %s", (_, sky, layers) => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => blank()) as never);
  const bounds = { left: -40, top: -12, right: 680, bottom: 620 };
  const drawn: number[][] = [];
  painter({ light: night, scene: { ...calm, ...sky }, dark: true, panels: [] }, null).back(blank(drawn), bounds, 20, 1);

  // Les couches ont une place et une taille ; le fond et les bords gardés sont posés tels quels.
  const tops = drawn.filter((place) => place.length === 4).map(([, top]) => top);
  expect(tops).toHaveLength(layers);
  expect(Math.max(...tops)).toBeLessThanOrEqual(bounds.top);
});
