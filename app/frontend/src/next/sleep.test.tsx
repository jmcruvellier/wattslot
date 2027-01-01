import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { storeHouseSleeps } from "../settings/houseSleeps";
import { forgetReads } from "./data";
import { useFullScreen } from "./fullScreen";
import { DarkScreen, inHours, useHouseSleep } from "./sleep";

const NIGHT = { start: "22:00:00", end: "07:00:00", enabled: true, configured: true };
let answer: object;
let reads: number;

function House({ full = true }: { full?: boolean }) {
  const { dark, wake } = useHouseSleep(full);
  return (
    <>
      {dark !== "asleep" && <i data-testid="house" />}
      {dark !== "lit" && <DarkScreen dark={dark} wake={wake} />}
    </>
  );
}

const show = (ui = <House />) => render(<I18nProvider>{ui}</I18nProvider>);
const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
const isLit = () => screen.queryByTestId("house") !== null;
const shield = () => document.querySelector(".nx-dark");

describe("heures de sommeil de la maison", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2027-01-01T22:30:00Z") });
    setHomeTimeZone("UTC");
    forgetReads();
    window.localStorage.clear();
    storeHouseSleeps(true);
    answer = NIGHT;
    reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      reads += 1;
      return Response.json(answer);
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

  it("s'éteint une minute après le dernier geste, et un toucher la rallume une minute", async () => {
    show();
    await wait(50);
    expect(isLit()).toBe(true);
    fireEvent.pointerDown(window);
    await wait(50);
    expect(isLit()).toBe(true);
    await wait(15);
    expect(isLit()).toBe(false);

    fireEvent.pointerMove(window); // la souris frôlée ne la rallume pas
    await wait(10);
    expect(isLit()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: /house|maison/i }));
    expect(isLit()).toBe(true);
    expect(shield()).not.toBeNull(); // le second toucher n'atteint pas la maison
    await wait(1);
    expect(shield()).toBeNull();
    await wait(50);
    expect(isLit()).toBe(true);
    await wait(15);
    expect(isLit()).toBe(false);
  });

  it("un appui long la rallume, et l'heure est revue dès que la page se montre", async () => {
    show();
    await wait(65);
    fireEvent.pointerUp(screen.getByRole("button"));
    expect(isLit()).toBe(true);
    await wait(65);
    expect(isLit()).toBe(false);
    vi.setSystemTime(new Date("2027-01-02T07:30:00Z"));
    fireEvent(document, new Event("visibilitychange"));
    expect(isLit()).toBe(true);
  });

  it("une touche la rallume aussi", async () => {
    show();
    await wait(65);
    fireEvent.keyDown(screen.getByRole("button"), { key: "a" });
    expect(isLit()).toBe(true);
  });

  it("reste éteinte quand les heures sont relues, et se rallume à leur fin", async () => {
    show();
    await wait(65);
    await wait(11 * 60);
    expect(reads).toBeGreaterThan(1);
    expect(isLit()).toBe(false);
    vi.setSystemTime(new Date("2027-01-02T07:00:00Z"));
    await wait(5);
    expect(isLit()).toBe(true);
    expect(shield()).toBeNull();
  });

  it("reste allumée hors plein écran, sans le choix de cet appareil ou sans heures de sommeil", async () => {
    const { rerender } = show(<House full={false} />);
    await wait(120);
    expect(isLit()).toBe(true);
    expect(reads).toBe(0);

    answer = { ...NIGHT, enabled: false };
    rerender(<I18nProvider><House /></I18nProvider>);
    await wait(120);
    expect(isLit()).toBe(true);

    cleanup();
    storeHouseSleeps(false);
    answer = NIGHT;
    forgetReads();
    show();
    await wait(120);
    expect(isLit()).toBe(true);
  });

  it("quittée éteinte, elle revient allumée dans la page", async () => {
    const { rerender } = show();
    await wait(65);
    expect(isLit()).toBe(false);
    rerender(<I18nProvider><House full={false} /></I18nProvider>);
    await wait(0);
    expect(isLit()).toBe(true);
  });

  it("le double tap du réveil ne quitte pas le plein écran", async () => {
    function Scene() {
      const { full, onClick } = useFullScreen(null);
      const { dark, wake } = useHouseSleep(full);
      return (
        <>
          <div data-testid="scene" data-full={full} onClick={onClick} />
          {dark !== "lit" && <DarkScreen dark={dark} wake={wake} />}
        </>
      );
    }
    show(<Scene />);
    const scene = screen.getByTestId("scene");
    for (const detail of [1, 2]) fireEvent.click(scene, { clientX: 50, clientY: 50, detail });
    await wait(65);
    for (const detail of [1, 2]) fireEvent.click(shield()!, { clientX: 50, clientY: 50, detail });
    await wait(2);
    expect(shield()).toBeNull();
    expect(scene.dataset.full).toBe("true");
  });
});
