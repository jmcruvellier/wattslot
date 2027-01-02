// Ce que contient « À venir », dans quel ordre, et ce que devient la sélection d'une lecture à l'autre.

import { describe, expect, it } from "vitest";

import { TODAY } from "../plan/testViews";
import type { Bar, DayView, FullChargeOption, NextAction, TimelineRow } from "../plan/types";
import type { DayRow } from "./model";
import { followed, NO_CHOICE, optionWhen, priority, upcoming } from "./upcoming";

const action = (device: string, start_min: number, extra: Partial<NextAction> = {}): NextAction => ({
  device,
  request: `r-${device}`,
  start_min,
  end_min: start_min + 90,
  explanation: null,
  reminder: false,
  can_remind: false,
  ...extra,
});
const bar = (start_hour: number, end_hour: number, extra: Partial<Bar> = {}): Bar => ({ start_hour, end_hour, energy_kwh: 1, action: null, mode: null, ...extra });
const line = (device: string, kind: TimelineRow["kind"], ...planned: Bar[]): TimelineRow => ({ device, kind, planned, actual: [] });
const option = (kind: "grid" | "hold" | "wait", day: string, from: number | null, to: number | null): FullChargeOption => ({ kind, day, from_hour: from, to_hour: to, cost_eur: 0.2, max_percent: 100 });
const day = (extra: Partial<DayView> = {}): DayView => ({ ...TODAY, next_action: null, upcoming: [], full_charge: null, ...extra });
const night = (...rows: TimelineRow[]): DayView => ({ ...TODAY, kind: "tomorrow", day: "2026-10-18", night_end_hour: 7, next_action: null, timeline: { ...TODAY.timeline, rows, statuses: [] } });
const pool = (state: DayRow["state"], ...starts: number[]): DayRow =>
  ({ device: "Piscine", type: "runtime", state, segs: starts.map((start) => ({ start, end: start + 1, state: "planned", carried: false })) }) as unknown as DayRow;
const brief = (items: ReturnType<typeof upcoming>) => items.map((item) => [item.kind === "charge" ? "charge" : item.device, item.at, item.when]);

describe("à venir", () => {
  it("équipements annoncés à leur heure, jusqu'à leur départ, et ceux de la nuit qui vient seulement", () => {
    const run = (start_hour: number, end_hour: number) => ({ id: "clim", device: "Climatisation", icon: "AirConditioner", start_hour, end_hour });
    const view = day({ upcoming: [action("Lave-linge", 900), action("Lave-vaisselle", 1200)], announced: [run(9, 10), run(16, 18)] });
    const next = { ...night(), announced: [run(1, 3), run(14, 16)] };
    const items = upcoming(view, next, [], 840);
    expect(brief(items)).toEqual([
      ["Lave-linge", 900, "today"],
      ["Climatisation", 960, "today"],
      ["Lave-vaisselle", 1200, "today"],
      ["Climatisation", 1500, "night"],
    ]);
    expect(items[3]).toMatchObject({ kind: "announced", day: "2026-10-18", focus: "unmetered:clim" });
    // Le premier à lancer reste montré d'abord, même après une annonce.
    expect(priority(upcoming({ ...view, announced: [run(14, 15)] }, undefined, [], 830))?.id).toBe("launch:r-Lave-linge");
    // Son heure venue, il quitte la liste.
    expect(brief(upcoming(view, undefined, [], 960)).map(([name]) => name)).not.toContain("Climatisation");
  });

  it("retard d'abord, puis l'heure, la nuit suivante comprise et elle seule", () => {
    const view = day({ upcoming: [action("Lave-linge", 780, { late: true }), action("Lave-vaisselle", 1200)] });
    const rows = night(line("Sèche-linge", "cycle", bar(0, 1, { carried: true }), bar(2, 4)), line("Four", "cycle", bar(7, 8)), line("Batterie", "battery", bar(1, 3, { action: "discharge" })));
    expect(brief(upcoming(view, rows, [pool("planned", 15, 17)], 840))).toEqual([
      ["Lave-linge", 780, "today"],
      ["Piscine", 900, "today"],
      ["Lave-vaisselle", 1200, "today"],
      ["Sèche-linge", 1560, "night"],
    ]);
  });

  it("ce qui tourne reste ailleurs, un créneau déjà entamé n'est plus à venir", () => {
    expect(upcoming(day(), undefined, [pool("running", 16)], 840)).toEqual([]);
    expect(upcoming(day(), undefined, [pool("planned", 14)], 840)).toEqual([]);
  });

  it("une charge complète et ses variantes : un seul événement", () => {
    const full_charge = { due: "2026-10-19", status: "variant" as const, day: null, options: [option("hold", "2026-10-18", 5, 10), option("grid", "2026-10-18", 2, 6), option("wait", "2026-10-19", null, null)] };
    const found = upcoming(day({ full_charge }), night(), [], 840);
    expect(brief(found)).toEqual([["charge", 1560, "night"]]);
    expect(found[0].kind === "charge" && [found[0].state, found[0].options.length]).toEqual(["proposed", 2]);
    expect(optionWhen(full_charge.options[0], found[0], TODAY.day)).toBe("tomorrow");
    // Retenue : elle seule. Finie, ou pour plus tard : rien.
    const kept = upcoming(day({ full_charge, full_charge_programmed: full_charge.options[1], full_charge_by_hand: true }), night(), [], 840);
    expect(kept[0].kind === "charge" && [kept[0].state, kept[0].options.length]).toEqual(["by_hand", 1]);
    expect(upcoming(day({ full_charge: { ...full_charge, options: [option("hold", TODAY.day, 5, 10), option("grid", "2026-10-20", 2, 6)] } }), night(), [], 840)).toEqual([]);
  });

  it("passé minuit, le plan du jour a changé : les départs de la nuit sont ceux d'aujourd'hui", () => {
    const view = day({ upcoming: [action("Sèche-linge", 120)] });
    expect(brief(upcoming(view, undefined, [], 20))).toEqual([["Sèche-linge", 120, "today"]]);
    // Une vue d'hier ne sert pas.
    expect(upcoming(day(), { ...night(line("Four", "cycle", bar(2, 3))), day: TODAY.day }, [], 840)).toEqual([]);
    // Rien ne dit quand la nuit finit : rien n'est annoncé de demain.
    expect(upcoming(day(), { ...night(line("Four", "cycle", bar(2, 3))), night_end_hour: null }, [], 840)).toEqual([]);
  });

  it("demain attend midi : avant, seulement ce qui reste aujourd'hui", () => {
    const run = (start_hour: number, end_hour: number) => ({ id: "clim", device: "Climatisation", icon: "AirConditioner", start_hour, end_hour });
    const charge = (...options: FullChargeOption[]) => ({ due: "2026-10-19", status: "variant" as const, day: null, options });
    const view = day({ upcoming: [action("Chauffe-eau", 1320)], announced: [run(4, 6)], full_charge: charge(option("grid", "2026-10-18", 3, 6), option("hold", "2026-10-18", 10, 15)) });
    const next = { ...night(line("Sèche-linge", "cycle", bar(0.5, 2)), line("Piscine", "runtime", bar(1, 2))), announced: [run(4, 6)] };
    const at = (minute: number) => brief(upcoming(view, next, [], minute));
    expect(at(13)).toEqual([
      ["Climatisation", 240, "today"],
      ["Chauffe-eau", 1320, "today"],
    ]);
    expect(at(719)).toEqual([["Chauffe-eau", 1320, "today"]]);
    expect(at(720)).toEqual([
      ["Chauffe-eau", 1320, "today"],
      ["Sèche-linge", 1470, "night"],
      ["Piscine", 1500, "night"],
      ["charge", 1620, "night"],
      ["Climatisation", 1680, "night"],
    ]);
    // Plus rien aujourd'hui : demain attend quand même midi.
    expect(upcoming(day(), next, [], 540)).toEqual([]);
    // Programmée pour demain en journée : midi aussi, et elle se dit « demain ».
    const set = day({ full_charge_programmed: option("hold", "2026-10-18", 10, 15) });
    expect(upcoming(set, next, [], 719)).toEqual([]);
    expect(brief(upcoming(set, night(), [], 720))).toEqual([["charge", 2040, "tomorrow"]]);
    // Rien ne dit quand la nuit finit : la charge, elle, reste annoncée.
    expect(brief(upcoming(view, undefined, [], 720))).toEqual([["Chauffe-eau", 1320, "today"], ["charge", 1620, "tomorrow"]]);
  });

  it("charge à décider dont une option est pour aujourd'hui : toutes se lisent ensemble tant qu'elle reste possible", () => {
    const options = [option("grid", TODAY.day, 2, 6), option("hold", "2026-10-18", 10, 15)];
    const view = day({ full_charge: { due: "2026-10-19", status: "variant", day: null, options } });
    const shown = (minute: number) => upcoming(view, night(), [], minute).map((item) => item.kind === "charge" && [item.options.length, item.when]);
    expect(shown(60)).toEqual([[2, "today"]]);
    expect(shown(359)).toEqual([[2, "today"]]);
    expect(shown(360)).toEqual([]);
    expect(shown(720)).toEqual([[1, "tomorrow"]]);
  });

  it("montre d'abord ce qui presse, sinon le premier à lancer", () => {
    const items = upcoming(day({ upcoming: [action("Lave-vaisselle", 1200)] }), undefined, [pool("planned", 15)], 840);
    expect(priority(items)).toMatchObject({ device: "Lave-vaisselle" });
  });
});

describe("sélection", () => {
  const list = (...ids: string[]) => ids.map((id) => ({ id, name: id.toUpperCase() }));

  it("gardée tant que l'événement est là, même déplacé ou précédé d'un retard", () => {
    const first = followed(NO_CHOICE, list("a", "b", "c"), "a");
    const chosen = { ...first, id: "b" };
    expect(followed(chosen, list("c", "a", "b"), "c")).toMatchObject({ id: "b", gone: null, turn: 0 });
  });

  it("disparu : le suivant prend sa place, et son nom est dit", () => {
    const first = { ...followed(NO_CHOICE, list("a", "b", "c"), "a"), id: "b" };
    expect(followed(first, list("a", "c"), "a")).toMatchObject({ id: "c", gone: "B", turn: 1 });
    expect(followed({ ...first, id: "c" }, list("a", "b"), "a")).toMatchObject({ id: "b", gone: "C" });
    const none = followed(first, [], null);
    expect(none.id).toBeNull();
    expect(followed(none, list("d"), "d")).toMatchObject({ id: "d", gone: null });
  });
});
