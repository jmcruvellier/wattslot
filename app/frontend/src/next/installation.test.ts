// Une mesure nulle, absente ou trop ancienne ne se disent pas de la même façon (28/12/2026).

import { describe, expect, it } from "vitest";

import { TODAY } from "../plan/testViews";
import type { Now } from "../plan/types";
import type { House } from "./home";
import { ownNow, wholeNow } from "./installation";

const t = (key: string, params?: Record<string, string | number>) => (params ? `${key} ${Object.values(params).join(" ")}` : key);
const seen = (values: Partial<Now>) => ({ ...TODAY.now, batteries: [], last_at: null, ...values }) as Now;
const said = (which: "sun" | "battery" | "grid", values: Partial<Now>) => wholeNow(which, seen(values), "fr", t);

describe("valeur du moment", () => {
  it("zéro mesuré : au repos", () => {
    expect(said("battery", { battery_w: 0, soc_percent: 60 }).state).toBe("next.state.idle");
    expect(said("grid", { grid_w: 0 }).state).toBe("next.state.grid_idle");
    expect(said("sun", { production_w: 0 }).state).toBe("next.state.sun_off");
  });

  it("quelques watts : production négligeable, sans se contredire", () => {
    expect(said("sun", { production_w: 2 }).state).toBe("next.state.sun_low");
    expect(said("sun", { production_w: 20 }).state).toBe("next.state.sun_low");
    expect(said("sun", { production_w: 21 }).state).toBe("next.state.producing");
    expect(said("sun", { production_w: 0.3 }).state).toBe("next.state.sun_off"); // écrit « 0 W »
  });

  it("pas de mesure : jamais au repos", () => {
    expect(said("battery", { battery_w: null, soc_percent: 60 })).toEqual({ value: "60%", state: "next.state.unknown_flow" });
    for (const [which, key] of [["battery", "battery_w"], ["grid", "grid_w"], ["sun", "production_w"]] as const)
      expect(said(which, { [key]: null, soc_percent: null })).toEqual({ value: null, state: "next.no_reading" });
  });

  it("mesures trop anciennes : l'heure du dernier relevé", () => {
    const last_at = "2026-06-10T10:42:00+02:00";
    expect(said("grid", { grid_w: null, last_at }).state).toMatch(/^next.no_reading_since .*42/);
    expect(said("battery", { battery_w: null, soc_percent: 60, last_at }).state).toMatch(/^next.no_reading_since/);
  });

  it("parmi plusieurs batteries, la puissance d'une seule se dit aussi sans son niveau", () => {
    const device = (key: string) => ({ key, name: key, kind: "Battery" }) as never;
    const house = { devices: [device("b1"), device("b2")] } as unknown as House;
    const now = seen({ batteries: [{ key: "b1", name: "b1", capacity_kwh: null, soc_percent: null, stored_kwh: null, power_w: 1200 }] });
    const own = (key: string) => ownNow(device(key), house, now, { loading: false }, "fr", t);
    expect(own("b1").value).toMatch(/^1[.,]2 kW$/);
    expect(own("b1").state).toMatch(/^next.state.charging/);
    expect(own("b2")).toEqual({ value: null, state: "next.no_reading" });
  });

  it("une puissance sans niveau se dit quand même", () => {
    expect(said("battery", { battery_w: 900, soc_percent: null }).state).toContain("next.state.charging");
  });
});
