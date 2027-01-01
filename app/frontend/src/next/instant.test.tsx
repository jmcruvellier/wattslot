import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TODAY } from "../plan/testViews";
import type { Now } from "../plan/types";
import { wholeNow } from "./installation";
import { ageText, allOld, EVERY, forgetInstant, merged, ownPower, useNow, type Instant } from "./instant";
import { ShellContext, type Shell } from "./shell";

const t = (key: string, params?: Record<string, string | number>) => (params ? `${key} ${Object.values(params).join(" ")}` : key);
const AT = "2026-06-10T12:00:00Z";
const INSTANT: Instant = {
  moment: "2026-06-10T12:00:12Z",
  heard_at: AT,
  production_w: 2400,
  consumption_w: 640,
  battery_w: 0,
  grid_w: -300,
  soc_percent: 61,
  readings: { sun: { at: AT }, battery: { at: AT }, grid: { at: AT, minutes: 6 }, home: { at: AT, minutes: 6 } },
  devices: { oven: { power_w: 1800, reading: { at: AT } }, fridge: { power_w: 90, reading: { at: AT, old: true } } },
};
const shown = (instant: Instant, lost = false) => merged(TODAY.now as Now, instant, lost);

describe("ce qui se dit du moment", () => {
  it("toute la maison n'est ancienne que si tous ses relevés le sont", () => {
    const reading = { at: "2026-10-14T14:29:00+02:00" };
    const of = (battery: object, sun: object): Instant => ({ moment: "2026-10-14T14:30:00+02:00", readings: { sun: { ...reading, ...sun } }, batteries: [{ key: "b1", power_w: 500, reading: { ...reading, ...battery } }] });
    expect(allOld(shown(of({ old: true }, {})))).toBe(false); // la puissance d'une batterie, pas le reste
    expect(allOld(shown(of({ old: true }, { old: true })))).toBe(true);
    expect(allOld(shown(of({}, {}), true))).toBe(true); // liaison perdue
    expect(allOld(shown({ moment: "2026-10-14T14:30:00+02:00" }))).toBe(false);
  });

  it("la valeur d'un capteur telle quelle, une moyenne avec « ≈ »", () => {
    expect(wholeNow("sun", shown(INSTANT), "fr", t).value).toMatch(/^2[.,]4 kW$/);
    expect(wholeNow("grid", shown(INSTANT), "fr", t).value).toBe("≈ 300 W");
  });

  it("zéro mesuré au repos ; sans mesure, jamais au repos ni la valeur du quart d'heure d'avant", () => {
    expect(wholeNow("battery", shown(INSTANT), "fr", t).state).toBe("next.state.idle");
    const missing = shown({ ...INSTANT, battery_w: undefined, grid_w: undefined });
    expect(wholeNow("battery", missing, "fr", t).state).toBe("next.state.unknown_flow");
    expect(wholeNow("grid", missing, "fr", t)).toEqual({ value: null, state: "next.no_reading" });
  });

  it("un relevé ancien se dit ancien", () => {
    const old = shown({ ...INSTANT, readings: { ...INSTANT.readings, sun: { at: AT, old: true } } });
    expect(wholeNow("sun", old, "fr", t).state).toMatch(/^next.instant.old/);
    expect(wholeNow("battery", shown(INSTANT, true), "fr", t).state).toMatch(/^next.instant.old/); // serveur muet
  });

  it("l'âge suit le relevé, pas la lecture", () => {
    expect(ageText(shown(INSTANT), "fr", t)).toBe("next.instant.read next.instant.seconds 12 · next.instant.legend 6");
    expect(ageText(shown({ ...INSTANT, readings: { sun: { at: AT } }, moment: "2026-06-10T12:07:30Z" }), "fr", t)).toBe("next.instant.read next.instant.minutes 7");
  });

  it("la puissance d'un appareil, sauf restée figée", () => {
    expect(ownPower(shown(INSTANT), "oven")).toBe(1800);
    expect(ownPower(shown(INSTANT), "fridge")).toBeNull();
    expect(ownPower(shown(INSTANT), "washer")).toBeNull();
  });
});

describe("lecture toutes les dix secondes", () => {
  let hidden = false;
  let answer: () => Promise<Response>;
  const calls = () => vi.mocked(fetch).mock.calls.map(([url]) => String(url));
  const shell = { view: { ...TODAY, now: { ...TODAY.now, production_w: 904 } }, viewLoading: false } as unknown as Shell;
  const Value = () => <b>{useNow().now?.production_w ?? "—"}</b>;
  const page = (count: number) => (
    <ShellContext.Provider value={shell}>
      {Array.from({ length: count }, (_, index) => (
        <Value key={index} />
      ))}
    </ShellContext.Provider>
  );
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    forgetInstant();
    answer = async () => new Response(JSON.stringify(INSTANT), { headers: { "Content-Type": "application/json" } });
    vi.stubGlobal("fetch", vi.fn(() => answer()));
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("une seule lecture pour toute la page, et rien d'autre", async () => {
    render(page(4));
    await pass(0);
    expect(screen.getAllByText("2400")).toHaveLength(4);
    await pass(EVERY * 3);
    expect(calls()).toHaveLength(4);
    expect(calls().every((url) => url.includes("api/instant"))).toBe(true);
  });

  it("rien page cachée, relu aussitôt au retour", async () => {
    render(page(1));
    await pass(0);
    hidden = true;
    await pass(EVERY * 5);
    expect(calls()).toHaveLength(1);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(0);
    expect(calls()).toHaveLength(2);
  });

  it("plus rien quand aucun écran ne montre le moment", async () => {
    const { unmount } = render(page(2));
    await pass(0);
    unmount();
    await pass(EVERY * 5);
    expect(calls()).toHaveLength(1);
  });

  it("une réponse lente n'en empile pas d'autres", async () => {
    answer = () => new Promise(() => {});
    render(page(1));
    await pass(EVERY - 1);
    expect(calls()).toHaveLength(1);
  });

  it("lecture impossible : la vue du jour, comme avant", async () => {
    answer = async () => new Response("", { status: 503 });
    render(page(1));
    await pass(0);
    expect(screen.getByText("904")).toBeInTheDocument();
  });
});
