import { describe, expect, it } from "vitest";

import type { LinkShape } from "../plan/timelineLinks";
import { linkPath } from "./linkPath";

const shape = (from: number, to: number, via: number | null): LinkShape => ({ from, to, via, started: false, lane: 0, lanes: 1, skip: 0, roomAfter: 2, roomBefore: 2 });
const [above, below] = [{ top: 20, height: 20 }, { top: 80, height: 20 }];

describe("liaison de la frise", () => {
  it("sort et entre à l'horizontale, au milieu des blocs, avec une seule descente", () => {
    expect(linkPath(shape(10, 14, 12), 240, above, below)).toBe("M100 30L114 30Q120 30 120 36L120 84Q120 90 126 90L140 90");
  });

  it("deux cycles qui se touchent : un simple trait vertical", () => {
    expect(linkPath(shape(12, 12, 12), 240, above, below)).toBe("M120 30L120 90");
  });

  it("sans espace commun : passe par la marge au-dessus de la piste d'arrivée", () => {
    const path = linkPath(shape(10, 14, null), 240, above, below);
    expect(path).toMatch(/^M100 30/);
    expect(path).toContain("76"); // couloir, 4 px au-dessus de la piste
    expect(path).toMatch(/L140 90$/);
  });
});
