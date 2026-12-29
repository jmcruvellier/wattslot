import { describe, expect, it } from "vitest";

import { TODAY } from "../plan/testViews";
import type { DayView } from "../plan/types";
import { planAlerts } from "./alerts";

const t = (key: string) => key;
const codes = (view: Partial<DayView>) => planAlerts({ ...TODAY, notices: [], ...view } as DayView, "fr", t).map((item) => item.code);

describe("avertissements du plan d'un jour", () => {
  it("rien quand rien ne demande d'attention, ou sans plan", () => {
    expect(codes({})).toEqual([]);
    expect(planAlerts(undefined, "fr", t)).toEqual([]);
  });

  it("ni charge complète ni tâche annulée : elles sont dans « À venir »", () => {
    const option = { kind: "grid", day: TODAY.day } as unknown as DayView["full_charge_programmed"];
    expect(codes({ full_charge_programmed: option, timeline: { ...TODAY.timeline, cancelled: ["Lave-linge"] } })).toEqual([]);
  });

  it("avertissements du calcul, heure écartée avec son réglage, plan provisoire", () => {
    const view = { ...TODAY, notices: [{ code: "x", info: false, text: "Attention" }], discarded_hours: [11], history_pending: 3 } as unknown as DayView;
    expect(planAlerts(view, "fr", t)).toMatchObject([
      { code: "x", info: false, text: "Attention" },
      { code: "discarded", info: false, route: { view: "settings", page: "data" } },
      { code: "provisional", info: true },
    ]);
  });
});
