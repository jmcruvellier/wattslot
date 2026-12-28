import { describe, expect, it } from "vitest";

import { TODAY } from "../plan/testViews";
import type { DayView } from "../plan/types";
import type { Problem } from "../diagnostic/ProblemsSection";
import { planAlerts, planProblems } from "./alerts";

const t = (key: string) => key;
const codes = (view: Partial<DayView>) => planAlerts({ ...TODAY, notices: [], ...view } as DayView, "fr", t).map((item) => item.code);

describe("ce qui touche le plan du jour", () => {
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

describe("problèmes connus dits aussi sous Maintenant", () => {
  const problem = (code: string, severity: Problem["severity"]): Problem => ({ code, severity, params: {}, target: null, doc: null });

  it("ceux qui arrêtent ou faussent le plan, pas les autres", () => {
    const found = planProblems(
      [problem("no_forecast", "blocking"), problem("plan_stale", "degraded"), problem("battery_not_counted", "degraded"), problem("sensor_missing", "degraded"), problem("disk_low", "watch")],
      "fr",
      t,
    );
    expect(found.map((item) => item.code)).toEqual(["no_forecast", "plan_stale", "battery_not_counted"]);
    expect(found[0]).toMatchObject({ text: "problems.code.no_forecast", route: { view: "settings", page: "status" } });
  });
});
