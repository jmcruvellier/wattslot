import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useFullScreen } from "./fullScreen";

function House({ closeSheet = null }: { closeSheet?: (() => void) | null }) {
  const { full, onClick } = useFullScreen(closeSheet);
  return (
    <div data-testid="house" data-full={full} onClick={onClick}>
      <i data-testid="sky" />
      <button type="button">Soleil</button>
    </div>
  );
}

const root = document.documentElement;
const isFull = () => screen.getByTestId("house").dataset.full === "true";
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve)));

/** Deux clics au même endroit, ou ``far`` pixels plus loin. */
async function twice(target: HTMLElement, { far = 0, detail = 2 } = {}) {
  fireEvent.click(target, { clientX: 50, clientY: 50, detail: 1 });
  fireEvent.click(target, { clientX: 50 + far, clientY: 50, detail });
  await settle();
}

/** Un navigateur qui cache ses barres ; rend de quoi en sortir comme lui. */
function withBars() {
  let shown: Element | null = null;
  const change = (next: Element | null) => {
    shown = next;
    document.dispatchEvent(new Event("fullscreenchange"));
  };
  Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => shown });
  const enter = vi.fn(async () => change(root));
  const exit = vi.fn(async () => change(null));
  Object.assign(root, { requestFullscreen: enter });
  Object.assign(document, { exitFullscreen: exit });
  return { enter, exit, leave: () => act(() => change(null)) };
}

describe("la maison en plein écran", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "");
    for (const [owner, name] of [[document, "fullscreenElement"], [document, "exitFullscreen"], [root, "requestFullscreen"], [root, "webkitRequestFullscreen"]] as const) Reflect.deleteProperty(owner, name);
    vi.restoreAllMocks();
  });

  it("un double clic y entre, un autre en sort", async () => {
    const bars = withBars();
    render(<House />);
    await twice(screen.getByTestId("sky"));
    expect(isFull()).toBe(true);
    expect(bars.enter).toHaveBeenCalledOnce();
    await twice(screen.getByTestId("sky"));
    expect(isFull()).toBe(false);
    expect(bars.exit).toHaveBeenCalledOnce();
  });

  it("au doigt, deux touches rapprochées suffisent", async () => {
    render(<House />);
    await twice(screen.getByTestId("sky"), { detail: 1 });
    expect(isFull()).toBe(true);
  });

  it("un clic seul, ou deux clics éloignés, ne changent rien", async () => {
    render(<House />);
    await twice(screen.getByTestId("sky"), { far: 200 });
    expect(isFull()).toBe(false);
    fireEvent.click(screen.getByTestId("sky"), { clientX: 50, clientY: 50, detail: 1 });
    expect(isFull()).toBe(false);
  });

  it("une mesure garde ses clics, même deux de suite", async () => {
    render(<House />);
    await twice(screen.getByRole("button"));
    expect(isFull()).toBe(false);
  });

  it("quitté par le navigateur, la maison reprend sa place", async () => {
    const bars = withBars();
    render(<House />);
    await twice(screen.getByTestId("sky"));
    bars.leave();
    expect(isFull()).toBe(false);
  });

  it("sans plein écran du navigateur, elle remplit la fenêtre, et « Retour » en sort", async () => {
    const push = vi.spyOn(window.history, "pushState");
    render(<House />);
    await twice(screen.getByTestId("sky"));
    expect(isFull()).toBe(true);
    expect(push).toHaveBeenCalledOnce();
    window.history.replaceState(null, "");
    act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
    expect(isFull()).toBe(false);
    window.history.replaceState(push.mock.calls[0][0], ""); // « Suivant »
    act(() => void window.dispatchEvent(new PopStateEvent("popstate")));
    expect(isFull()).toBe(true);
  });

  it("une réponse du navigateur après la sortie ne change plus rien", async () => {
    const push = vi.spyOn(window.history, "pushState");
    let refuse: (reason: Error) => void = () => undefined;
    Object.assign(root, { requestFullscreen: () => new Promise((_, reject) => (refuse = reject)) });
    render(<House />);
    await twice(screen.getByTestId("sky"));
    await twice(screen.getByTestId("sky"));
    expect(isFull()).toBe(false);
    refuse(new Error("refusé"));
    await settle();
    expect(push).not.toHaveBeenCalled();
  });

  it("Safari refuse par un événement : elle remplit la fenêtre, et « Retour » en sort", async () => {
    const push = vi.spyOn(window.history, "pushState");
    Object.assign(root, { webkitRequestFullscreen: vi.fn() });
    render(<House />);
    await twice(screen.getByTestId("sky"));
    expect(push).not.toHaveBeenCalled();
    act(() => void document.dispatchEvent(new Event("webkitfullscreenerror")));
    await settle();
    expect(push).toHaveBeenCalledOnce();
    expect(isFull()).toBe(true);
  });

  it("« Échap » ferme d'abord la fiche, puis le plein écran", async () => {
    const close = vi.fn();
    const view = render(<House closeSheet={close} />);
    await twice(screen.getByTestId("sky"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).toHaveBeenCalledOnce();
    expect(isFull()).toBe(true);
    view.rerender(<House />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isFull()).toBe(false);
  });

  it("un autre écran ouvert depuis une fiche rend les barres du navigateur", async () => {
    const bars = withBars();
    const view = render(<House />);
    await twice(screen.getByTestId("sky"));
    view.unmount();
    expect(bars.exit).toHaveBeenCalledOnce();
  });
});
