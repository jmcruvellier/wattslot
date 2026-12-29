// Tracé, en pixels, d'une liaison de la frise : où passer vient de plan/timelineLinks.ts.

import { stubPx, type LinkShape } from "../plan/timelineLinks";

const TURN = 6; // arrondi des angles
const LANE = 4; // écart entre deux couloirs, et entre le couloir et la piste d'arrivée

/** Ligne brisée aux angles arrondis ; un angle entre deux morceaux courts s'arrondit moins. */
function rounded(points: [number, number][]): string {
  const kept = points.filter(([x, y], i) => i === 0 || Math.hypot(x - points[i - 1][0], y - points[i - 1][1]) > 0.5);
  const n = (value: number) => Number(value.toFixed(1));
  return kept
    .map(([x, y], i) => {
      if (i === 0) return `M${n(x)} ${n(y)}`;
      if (i === kept.length - 1) return `L${n(x)} ${n(y)}`;
      const toward = ([px, py]: [number, number]) => {
        const length = Math.hypot(px - x, py - y);
        const share = Math.min(TURN, length / 2) / length;
        return `${n(x + (px - x) * share)} ${n(y + (py - y) * share)}`;
      };
      return `L${toward(kept[i - 1])}Q${n(x)} ${n(y)} ${toward(kept[i + 1])}`;
    })
    .join("");
}

export interface Track {
  top: number;
  height: number;
}

export function linkPath(shape: LinkShape, width: number, source: Track, target: Track): string {
  const x = (hour: number) => (hour / 24) * width;
  const from = source.top + source.height / 2;
  const to = target.top + target.height / 2;
  const [x1, x2] = [x(shape.from), x(shape.to)];
  if (shape.via !== null) {
    const via = x(shape.via);
    return rounded([[x1, from], [via, from], [via, to], [x2, to]]);
  }
  const stub = stubPx(shape, width);
  const lane = target.top - LANE * (shape.lane + 1);
  return rounded([[x1, from], [x1 + stub, from], [x1 + stub, lane], [x2 - stub, lane], [x2 - stub, to], [x2, to]]);
}
