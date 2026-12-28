import { describe, expect, it } from "vitest";

import { TODAY } from "../plan/testViews";
import type { DayView } from "../plan/types";
import { alertsOf } from "./alerts";

const t = (key: string) => key;
const alerts = (view: Partial<DayView>, more: Partial<Parameters<typeof alertsOf>[0]> = {}) =>
  alertsOf({ view: { ...TODAY, notices: [], ...view } as DayView, stale: false, devices: [], status: "ok", language: "fr", t, ...more }).map((item) => item.id);

describe("« À vérifier » : les vrais problèmes seulement", () => {
  it("rien quand rien ne demande d'attention", () => {
    expect(alerts({})).toEqual([]);
  });

  it("ni charge complète, ni tâche annulée ou reportée : elles se lisent ailleurs", () => {
    const option = { kind: "grid", day: TODAY.day } as unknown as DayView["full_charge_programmed"];
    expect(
      alerts({
        full_charge_programmed: option,
        timeline: { ...TODAY.timeline, cancelled: ["Lave-linge"] },
        notices: [{ code: "reporte", info: true, text: "Reporté" }],
      }),
    ).toEqual([]);
  });

  it("avertissement du plan, vue périmée, état de l'application, cycle inhabituel", () => {
    const found = alerts(
      { notices: [{ code: "x", info: false, text: "Attention" }] },
      { stale: true, status: "degraded", devices: [{ key: "washer", name: "Lave-linge", alert: {} }] as never },
    );
    expect(found).toEqual(["stale", "status", "device-washer", "notice-x-0"]);
  });
});
