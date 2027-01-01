import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { storeHouseSleeps } from "../settings/houseSleeps";
import { forgetReads } from "./data";
import { glowOf } from "./decor";
import { unlit } from "./roomPaint";
import { inHours, useLightsOut } from "./sleep";

const NIGHT = { start: "22:00:00", end: "07:00:00", enabled: true, configured: true };
let answer: object | null;
let reads: number;

const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

describe("lumière de la maison pendant les heures de sommeil", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-01T21:58:30Z") });
    setHomeTimeZone("UTC");
    forgetReads();
    window.localStorage.clear();
    answer = NIGHT;
    reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      reads += 1;
      return answer ? Response.json(answer) : new Response(null, { status: 500 });
    });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    setHomeTimeZone(undefined);
  });

  it("compte le début, pas la fin, et passe minuit", () => {
    expect([1319, 1320, 0, 419, 420].map((minute) => inHours(NIGHT, minute))).toEqual([false, true, true, true, false]);
    expect([779, 780, 839, 840].map((minute) => inHours({ start: "13:00", end: "14:00" }, minute))).toEqual([false, true, true, false]);
  });

  it("s'éteint à l'heure, sans rien régler sur l'appareil, et se rallume à la fin", async () => {
    const { result } = renderHook(() => useLightsOut());
    expect(result.current).toBeNull(); // pas encore lues : ni allumée, ni éteinte
    await wait(1);
    expect(result.current).toBe(false);
    await wait(120);
    expect(result.current).toBe(true);
    vi.setSystemTime(new Date("2027-01-02T07:00:00Z"));
    await wait(31);
    expect(result.current).toBe(false);
  });

  it("reste allumée sans heures de sommeil, ou si cet appareil ne le veut pas", async () => {
    vi.setSystemTime(new Date("2027-01-01T23:00:00Z"));
    answer = { ...NIGHT, enabled: false };
    const off = renderHook(() => useLightsOut());
    await wait(1);
    expect(off.result.current).toBe(false);
    off.unmount();

    forgetReads();
    storeHouseSleeps(false);
    answer = NIGHT;
    reads = 0;
    const refused = renderHook(() => useLightsOut());
    await wait(1);
    expect(refused.result.current).toBe(false);
    expect(reads).toBe(0);
  });

  it("serveur muet : allumée, ou comme aux dernières heures lues", async () => {
    vi.setSystemTime(new Date("2027-01-01T23:00:00Z"));
    answer = null;
    const mute = renderHook(() => useLightsOut());
    await wait(1);
    expect(mute.result.current).toBe(false);
    mute.unmount();

    forgetReads();
    answer = NIGHT;
    const { result } = renderHook(() => useLightsOut());
    await wait(1);
    answer = null;
    await wait(6 * 60);
    expect(result.current).toBe(true);
    cleanup();

    // Page rouverte : éteinte d'emblée, sans attendre la réponse.
    forgetReads();
    expect(renderHook(() => useLightsOut()).result.current).toBe(true);
  });

  it("la pièce n'est chaude que le soir et la nuit", () => {
    const at = (from: "day" | "dusk" | "night", to = from, part = 0) => glowOf({ from, to, part, course: null });
    expect([at("day"), at("day", "dusk", 0.5), at("dusk"), at("night")]).toEqual([0, 0.125, 0.25, 0.5]);
  });

  it("éteinte, un rideau clair devient sombre et bleuté, encore plus clair que le fond", () => {
    const [curtain, back] = [unlit(235, 205, 165), unlit(90, 70, 50)];
    expect(Math.max(...curtain)).toBeLessThan(150);
    expect(curtain[2]).toBeGreaterThan(curtain[0]);
    expect(curtain[1]).toBeGreaterThan(back[1]);
  });
});
