import { describe, expect, it } from "vitest";

import type { FullChargeOption } from "../plan/types";
import { chargeAhead, chargeDone, withFullCharge } from "./chargeLine";
import type { DayRow, Seg } from "./model";

const block = (start: number, end: number, kwh: number, state: Seg["state"] = "planned", sign: Seg["sign"] = 1): Seg => ({ start, end, kwh, total: null, state, sign, cycle: null, carried: false });
const row = (id: string, segs: Seg[] = [], more: Partial<DayRow> = {}): DayRow =>
  ({ id, name: id, device: id, key: null, kind: "Battery", type: "battery", sub: false, segs, state: "planned", when: "", start: null, end: null, follows: null, ...more }) as DayRow;
const option = (kind: FullChargeOption["kind"], from: number, to: number): FullChargeOption => ({ kind, day: "2026-06-10", from_hour: from, to_hour: to, cost_eur: 0.4, max_percent: 100, energy_kwh: kind === "grid" ? 4 : null });
const put = (rows: DayRow[], one: FullChargeOption, confirmed: boolean, now: number | null) => withFullCharge(rows, [{ option: one, confirmed, text: "Charge complète" }], now, "Charge complète");
const energy = (segs: Seg[], sign: number) => segs.filter((item) => item.sign === sign).reduce((sum, item) => sum + item.kwh, 0);

describe("charge complète sur la ligne de la batterie", () => {
  it("confirmée, avant l'heure : un bloc entier parmi ceux du plan, sans ligne à part", () => {
    const rows = put([row("lave-linge", [], { type: "cycle" }), row("battery-all", [block(6, 9, 1.2, "planned", -1), block(9, 15, 2.8)])], option("grid", 2, 6), true, 1);
    expect(rows.map((item) => item.id)).toEqual(["lave-linge", "battery-all"]);
    expect(rows[1].segs.map((item) => [item.start, item.end, item.kwh, item.state])).toEqual([
      [2, 6, 4, "programmed"],
      [6, 9, 1.2, "planned"],
      [9, 15, 2.8, "planned"],
    ]);
    expect(rows[1].full).toEqual(["Charge complète"]);
    expect(rows[0].full).toBeUndefined();
  });

  it("en cours : le mesuré jusqu'à maintenant, le reste ensuite, jamais la même énergie deux fois", () => {
    const [battery] = put([row("battery-all", [block(2, 3, 1, "done")])], option("grid", 2, 6), true, 3);
    expect(battery.segs.map((item) => [item.start, item.end, item.kwh, item.state])).toEqual([
      [2, 3, 1, "done"],
      [3, 6, 3, "programmed"],
    ]);
    expect(energy(battery.segs, 1)).toBe(4);
  });

  it("énergie déjà chargée : celle de ses heures seulement, toutes phases réunies", () => {
    const rows = [row("battery-1", [block(1, 3, 2, "done"), block(9, 15, 2.8)]), row("battery-2", [block(2, 3, 0.5, "done"), block(2, 3, 9, "done", -1)]), row("a", [block(2, 3, 5, "done")], { sub: true })];
    expect(chargeDone(rows, option("grid", 2, 6), 3)).toBeCloseTo(1.5);
    expect(chargeDone(rows, option("grid", 2, 6), 1)).toBeNull();
    expect(chargeDone(rows, option("grid", 2, 6), 6)).toBeNull();
  });

  it("terminée : seulement ce qui a été mesuré", () => {
    const [battery] = put([row("battery-all", [block(2, 6, 3.8, "done")])], option("grid", 2, 6), true, 6);
    expect(battery.segs).toHaveLength(1);
    expect(battery.behind).toEqual([]);
  });

  it("proposée : distincte de la confirmée, et le plan reste entier devant elle", () => {
    const planned = [block(3, 5, 0.5, "planned", -1)];
    const [battery] = put([row("battery-all", planned)], option("grid", 2, 6), false, 1);
    expect(battery.segs).toEqual(planned);
    expect(battery.behind).toMatchObject([{ start: 2, end: 6, state: "proposed", full: true }]);
  });

  it("plage sans décharge : derrière les blocs, sans énergie", () => {
    const planned = [block(10, 15, 2.8)];
    const [battery] = put([row("battery-all", planned)], option("hold", 6, 14), true, 7);
    expect(battery.segs).toEqual(planned);
    expect(battery.behind).toMatchObject([{ start: 7, end: 14, kwh: 0, sign: 0, state: "programmed" }]);
  });

  it("plusieurs batteries : sur la ligne de l'ensemble, pas sur le mesuré de chacune", () => {
    const rows = put([row("battery-all"), row("a", [], { sub: true }), row("b", [], { sub: true })], option("grid", 2, 6), true, null);
    expect(rows.map((item) => item.segs.length)).toEqual([1, 0, 0]);
  });

  it("triphasé : montrée sur chaque phase, sans répartir ni répéter son énergie", () => {
    const rows = put([row("battery-1"), row("battery-2")], option("grid", 2, 6), true, null);
    expect(rows.map((item) => item.segs[0].text)).toEqual(["Charge complète", "Charge complète"]);
    expect(rows.map((item) => item.full?.length)).toEqual([1, 0]);
  });

  it("sans batterie ni heures connues : rien ne change", () => {
    const rows = [row("lave-linge", [], { type: "cycle" })];
    expect(put(rows, option("grid", 2, 6), true, null)).toBe(rows);
    expect(chargeAhead({ ...option("grid", 2, 6), to_hour: null }, true, null)).toBeNull();
  });
});
