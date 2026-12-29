// La charge complète sur la ligne de la batterie. Le plan ne la met jamais dans les mouvements
// prévus de la batterie : proposée, il ne la compte pas ; confirmée, il compte son énergie à part.
// Les deux se dessinent donc sur la même ligne sans que rien soit compté deux fois.

import type { FullChargeOption } from "../plan/types";
import type { DayRow, Seg } from "./model";

const SHOWN_KWH = 0.05;
const EPS = 1 / 120;

/** Ce qui reste de la charge après ``now``, son énergie au prorata des heures, comme le plan et la
 * courbe. La partie passée est ce que la batterie a mesuré. */
export function chargeAhead(option: FullChargeOption, confirmed: boolean, now: number | null): Seg | null {
  const { from_hour: from, to_hour: to } = option;
  if (from === null || to === null) return null;
  const start = Math.max(from, now ?? 0);
  if (to - start <= EPS) return null;
  return {
    start,
    end: to,
    kwh: option.kind === "grid" ? ((option.energy_kwh ?? 0) * (to - start)) / (to - from) : 0,
    total: null,
    state: confirmed ? "programmed" : "proposed",
    sign: option.kind === "grid" ? 1 : 0,
    cycle: null,
    carried: false,
    full: true,
  };
}

/** Énergie déjà mesurée d'une charge confirmée en cours, toutes batteries réunies : les morceaux du
 * bloc sont souvent trop étroits pour l'écrire. ``null`` hors de ses heures. */
export function chargeDone(rows: DayRow[], option: FullChargeOption, now: number | null): number | null {
  const { kind, from_hour: from, to_hour: to } = option;
  if (kind !== "grid" || from === null || to === null || now === null || now <= from || now >= to) return null;
  return rows
    .filter((row) => row.type === "battery" && !row.sub)
    .flatMap((row) => row.segs)
    .filter((item) => item.state === "done" && item.sign > 0)
    .reduce((sum, item) => sum + (item.kwh * Math.max(0, Math.min(item.end, to) - Math.max(item.start, from))) / Math.max(item.end - item.start, EPS), 0);
}

/** Lignes de la frise, la charge complète sur celle de la batterie. Un bloc si la place est libre ;
 * derrière les blocs du plan sinon (plage sans décharge, charge solaire prévue aux mêmes heures) :
 * aucun n'est caché ni coupé. En triphasé, chaque ligne de batterie la montre, sans énergie : le
 * plan ne la répartit pas entre les phases. */
export function withFullCharge(rows: DayRow[], options: { option: FullChargeOption; confirmed: boolean; text: string }[], now: number | null, shared: string): DayRow[] {
  const lines = rows.filter((row) => row.type === "battery" && !row.sub);
  if (lines.length === 0) return rows;
  return rows.map((row) => {
    if (!lines.includes(row)) return row;
    const segs = [...row.segs];
    const behind: Seg[] = [];
    for (const { option, confirmed } of options) {
      const ahead = chargeAhead(option, confirmed, now);
      if (!ahead) continue;
      const block = lines.length > 1 && ahead.sign !== 0 ? { ...ahead, text: shared } : ahead;
      const taken = segs.some((item) => item.start < block.end - EPS && item.end > block.start + EPS);
      if (taken || block.sign === 0) behind.push(block);
      else if (block.kwh >= SHOWN_KWH) segs.push(block);
    }
    return { ...row, segs: segs.sort((a, b) => a.start - b.start), behind, full: row === lines[0] ? options.map((item) => item.text) : [] };
  });
}
