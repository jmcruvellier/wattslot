import { describe, expect, it } from "vitest";

import type { Configuration } from "../home/configuration";
import { EMPTY_HOUSE, type House } from "./home";
import type { LiveNow } from "./instant";
import { arrange, countedOf, disposed, gauge, groupsOf, layout, missing, raised, ranked, reversed, roofOf, shared, shareOf, slid, withRoof, type Group } from "./roof";

type Sun = [name: string, count: number | null, location?: string | null, kwp?: number, inverter?: number | null];
const configuration = (suns: Sun[]) =>
  ({
    devices: suns.map(([key, count, location = null, kwp = 0.4, inverter = null]) => ({
      key,
      panels: { arrays: [{ kwp, tilt: 30, azimuth: 180 }], inverter_kw: inverter, efficiency: 0.9, count, location },
    })),
  }) as unknown as Configuration;
const house = (suns: Sun[]): House =>
  ({ ...EMPTY_HOUSE, devices: suns.map(([name]) => ({ key: name, name, kind: "SolarInstallation", sensors: [] })), configuration: configuration(suns) }) as unknown as House;
const live = (powers: Record<string, number>, production = 0) =>
  ({ production_w: production, instant: { devices: Object.fromEntries(Object.entries(powers).map(([key, power_w]) => [key, { power_w }])) } }) as unknown as LiveNow;
const none = { data: null };
const shape = (suns: Sun[]) => arrange(suns.map(([name, count, location]) => ({ key: name, name, count: count!, location: location ?? "" }))).map(({ location, columns, counts }) => [location, columns, counts]);

describe("toit de Maintenant", () => {
  it("un seul emplacement : trois panneaux sur une rangée, davantage sur deux", () => {
    expect(shape([["A", 3]])).toEqual([["", 3, [3]]]);
    expect(shape([["A", 6]])).toEqual([["", 3, [6]]]);
    expect(shape([["A", 1], ["B", 1], ["C", 2]])).toEqual([["", 2, [1, 1, 2]]]);
  });

  it("par emplacement, le plus grand d'abord, sans tenir compte des majuscules", () => {
    const suns: Sun[] = [["Garage", 2, "Garage"], ["Sud 2", 1, "Jardin"], ["Sud 1", 1, "jardin "], ["Sud 3", 1, "Jardin"], ["Sud 4", 1, "Jardin"]];
    expect(shape(suns)).toEqual([["Jardin", 2, [1, 1, 1, 1]], ["Garage", 1, [2]]]);
    const [garden, garage] = roofOf(house(suns))!;
    expect(garden.panels.map((panel) => panel.device.name)).toEqual(["Sud 1", "Sud 2", "Sud 3", "Sud 4"]);
    expect(garage.panels.map((panel) => panel.device.name)).toEqual(["Garage", "Garage"]);
    // L'un au-dessus de l'autre, à l'écart des premiers.
    const [upper, lower] = garage.panels.map((panel) => panel.corners);
    expect(lower[0][1]).toBeGreaterThan(upper[3][1]);
    const together = roofOf(house([["A", 6]]))![0].panels;
    const between = (left: number[], right: number[]) => right[0] - left[0];
    expect(between(garden.panels[1].corners[1], upper[0])).toBeGreaterThan(between(together[1].corners[1], together[2].corners[0]) + 20);
  });

  it("au-delà de la place du toit, chacun garde sa part, et le reste est compté", () => {
    expect(shared([1, 30], 10)).toEqual([1, 9]);
    expect(shared([10, 10], 10)).toEqual([5, 5]);
    expect(missing(configuration([["A", 14]]))).toBe(4);
    expect(missing(configuration([["A", 3, "x"], ["B", 3, "y"], ["C", 3, "z"]]))).toBe(1);
    expect(missing(configuration([["A", 1, "x"], ["B", 2, "y"]]))).toBe(0);
    const many = roofOf(house(["a", "b", "c", "d", "e", "f"].map((place): Sun => [place, 1, place])))!;
    expect(many).toHaveLength(5);
  });

  const home = (garden = 4, garage = 2) => groupsOf(countedOf(house([["Sud", garden, "Jardin"], ["Garage", garage, "Garage"]]))!);
  const cells = (groups: Group[] | null) => groups && layout(groups)!.map(({ location, column, columns, rows, row }) => [location, column, columns, rows === 2 ? "both" : row]);

  it("en ligne : sur la rangée libre, l'un au-dessus de l'autre, le second calé à droite", () => {
    const line = disposed(home(), 0, 1)!;
    expect(cells(line)).toEqual([["Jardin", 0, 4, "top"], ["Garage", 4, 1, "both"]]);
    const both = disposed(line, 1, 1)!;
    expect(cells(both)).toEqual([["Jardin", 0, 4, "top"], ["Garage", 2, 2, "bottom"]]);
    expect(cells(slid(both, 1, -1))).toEqual([["Garage", 0, 2, "bottom"], ["Jardin", 0, 4, "top"]]);
    // Six panneaux ne tiennent pas sur la même rangée.
    expect(raised(both, 1, "top")).toBeNull();
    expect(raised(line, 0, "bottom")).not.toBeNull();
  });

  it("d'un côté ou de l'autre, seulement si le dessin change", () => {
    expect(cells(slid(home(), 0, 1))).toEqual([["Garage", 0, 1, "both"], ["Jardin", 1, 2, "both"]]);
    expect(slid(home(), 0, -1)).toBeNull();
    const same = disposed(disposed(home(2, 2), 0, 1)!, 1, 1)!;
    const stacked = raised(same, 1, "bottom")!;
    expect(cells(stacked)).toEqual([["Garage", 0, 2, "top"], ["Jardin", 0, 2, "bottom"]]);
    expect([slid(stacked, 0, 1), slid(stacked, 1, -1)]).toEqual([null, null]);
  });

  it("aucune suite de choix ne fait déborder ni se chevaucher deux groupes", () => {
    const start = groupsOf(countedOf(house([["A", 3, "x"], ["B", 2, "y"], ["C", 1, "z"]]))!);
    const seen = new Map([[JSON.stringify(start), start]]);
    for (const groups of seen.values()) {
      const taken = layout(groups)!.flatMap((group) => {
        const cell = (row: string, count: number) => Array.from({ length: count }, (_, index) => `${row}${group.column + index}`);
        return group.rows === 2 ? [...cell("top", group.columns), ...cell("bottom", group.count - group.columns)] : cell(group.row, group.count);
      });
      expect(new Set(taken).size).toBe(6);
      expect(taken.every((cell) => Number(cell.slice(-1)) < 5)).toBe(true);
      groups.forEach((_, at) => {
        for (const next of [disposed(groups, at, 1), groups[at].count > 1 ? disposed(groups, at, 2) : null, raised(groups, at, "top"), raised(groups, at, "bottom"), slid(groups, at, -1), slid(groups, at, 1)]) {
          if (next) seen.set(JSON.stringify(next), next);
        }
      });
    }
    expect(seen.size).toBeGreaterThan(20);
  });

  it("dans un groupe, les installations changent de place une à une, ou toutes d'un coup", () => {
    const names: Sun[] = ["T1", "T2", "T3", "T4"].map((name): Sun => [name, 1, "Jardin"]);
    const groups = disposed(groupsOf(countedOf(house([...names, ["Garage", 2, "Garage"]]))!), 0, 1)!;
    const order = (items: Group[] | null) => items && items[0].suns.map((sun) => sun.name).join(" ");
    expect(order(ranked(groups, 0, "T1", 1))).toBe("T2 T1 T3 T4");
    expect([ranked(groups, 0, "T1", -1), ranked(groups, 0, "T4", 1)]).toEqual([null, null]);
    const turned = reversed(groups, 0);
    expect(order(turned)).toBe("T4 T3 T2 T1");
    const saved = { ...house([...names, ["Garage", 2, "Garage"]]), configuration: withRoof(configuration([...names, ["Garage", 2, "Garage"]]), turned) };
    expect(roofOf(saved)![0].panels.map((panel) => panel.device.name)).toEqual(["T4", "T3", "T2", "T1"]);
  });

  it("la place choisie est gardée, et le toit y revient ; devenue trop étroite, il choisit", () => {
    const start = configuration([["Sud 1", 2, "Jardin"], ["Sud 2", 2, "Jardin"], ["Garage", 2, "Garage"]]);
    const of = (saved: Configuration) => ({ ...house([["Sud 1", 1], ["Sud 2", 1], ["Garage", 1]]), configuration: saved });
    const chosen = disposed(disposed(groupsOf(countedOf(of(start))!), 0, 1)!, 1, 1)!;
    const saved = withRoof(start, chosen);
    expect(saved.devices.map(({ panels }) => [panels!.roof_rows, panels!.roof_row, panels!.roof_order])).toEqual([[1, "top", 0], [1, "top", 0], [1, "bottom", 1]]);
    expect(groupsOf(countedOf(of(saved))!)).toEqual(chosen.map((group) => ({ ...group, suns: group.suns.map((sun) => expect.objectContaining({ key: sun.key })) })));
    const more = { ...saved, devices: saved.devices.map((item) => (item.key === "Garage" ? { ...item, panels: { ...item.panels!, count: 6 } } : item)) };
    expect(arrange(countedOf(of(more))!).map(({ location, column, columns }) => [location, column, columns])).toEqual([["Garage", 0, 3], ["Jardin", 3, 2]]);
  });

  it("un nombre manque : le toit de l'image, rien de deviné", () => {
    expect(roofOf(house([["A", 2], ["B", null]]))).toBeNull();
    expect(roofOf(house([]))).toBeNull();
  });

  it("la part de la plus petite puissance, panneaux ou onduleur ; sans mesure, aucune", () => {
    const home = house([["A", 1, null, 0.5, 0.4], ["B", 2, null, 1, 1.5], ["C", 1]]);
    const share = (index: number, now: LiveNow) => shareOf(home.devices[index], home, now, none);
    const now = live({ A: 164, B: 620 });
    expect([share(0, now), share(1, now), share(2, now)]).toEqual([0.41, 0.62, null]);
    expect(share(0, live({ A: 520 }))).toBe(1);
    const alone = house([["A", 6, null, 3]]);
    expect(shareOf(alone.devices[0], alone, live({}, 1500), none)).toBe(0.5);
  });

  it("les côtés des panneaux visent le même point que les bords du toit, où que soit le groupe", () => {
    const vanishing = [1509, -1079]; // où se rejoignent les bords gauche et droit du toit de l'image
    const lean = (from: number[], to: number[]) => (to[0] - from[0]) / (to[1] - from[1]);
    const suns: Sun[] = [["Sud", 4, "Jardin"], ["Garage", 2, "Garage"], ["Abri", 1, "Abri"]];
    for (const group of roofOf(house(suns))!) {
      const quads = [...group.panels.map((panel) => panel.corners), ...group.outlines, ...group.shadows];
      for (const [a, b, c, d] of quads) {
        expect(lean(a, d)).toBeCloseTo(lean(a, vanishing), 2);
        expect(lean(b, c)).toBeCloseTo(lean(b, vanishing), 2);
      }
    }
  });

  it("la jauge monte du bas : pleine, plus rien de vide ; à zéro, pas de limite", () => {
    const { corners } = roofOf(house([["A", 1]]))![0].panels[0];
    expect(gauge(corners, 1)).toEqual({ empty: null, line: null });
    expect(gauge(corners, 0).line).toBeNull();
    const half = gauge(corners, 0.5);
    expect(half.line![0][1]).toBeGreaterThan(corners[0][1]);
    expect(half.line![0][1]).toBeLessThan(corners[3][1]);
  });
});
