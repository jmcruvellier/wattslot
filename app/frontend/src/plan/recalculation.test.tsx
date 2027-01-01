import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { RUN_EVENT } from "./planView";
import { forgetPlanning, planSettled, requested, restProgress, usePlanning, useProgress, type Progress } from "./recalculation";

let progress: Progress;
let calls: string[];
let settle: () => void;
let rereads: number;
const count = () => void (rereads += 1);
const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function Shown() {
  const { state } = useProgress();
  return <p>{state === "waiting" || state === "running" ? "calcul" : "rien"}</p>;
}

beforeEach(() => {
  vi.useFakeTimers();
  progress = { state: "idle", runs: 2 };
  calls = [];
  rereads = 0;
  vi.stubGlobal("fetch", (url: string) => {
    calls.push(url);
    if (url.endsWith("settled")) return new Promise<Response>((resolve) => (settle = () => resolve(Response.json(progress))));
    return Promise.resolve(Response.json(progress));
  });
  window.addEventListener(RUN_EVENT, count);
});

afterEach(() => {
  window.removeEventListener(RUN_EVENT, count);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("le calcul d'un autre appareil se voit en quelques secondes, et sa fin relit l'écran", async () => {
  render(<Shown />);
  await after(0);
  expect(screen.getByText("rien")).toBeInTheDocument();
  progress = { state: "waiting", runs: 2 };
  await after(3_000);
  expect(screen.getByText("calcul")).toBeInTheDocument();
  expect(rereads).toBe(0);
  progress = { state: "idle", runs: 3 };
  await after(1_000);
  expect(screen.getByText("rien")).toBeInTheDocument();
  expect(rereads).toBe(1);
});

it("calcul attendu par cet écran : vu aussitôt, et l'écran n'est pas relu deux fois", async () => {
  render(<Shown />);
  await after(0);
  progress = { state: "running", runs: 2 };
  const done = planSettled();
  await after(0);
  expect(screen.getByText("calcul")).toBeInTheDocument();
  progress = { state: "idle", runs: 3 };
  settle();
  await act(() => done);
  await after(0);
  expect(screen.getByText("rien")).toBeInTheDocument();
  expect(rereads).toBe(0); // qui attendait relit lui-même
});

it("un autre calcul fini pendant que la page était cachée n'est pas pris pour celui attendu ici", async () => {
  render(<Shown />);
  await after(0);
  const done = planSettled();
  restProgress(true); // l'écran s'éteint avant toute autre lecture
  progress = { state: "idle", runs: 3 };
  settle();
  await act(() => done);
  progress = { state: "idle", runs: 4 };
  restProgress(false);
  await after(1_000);
  expect(rereads).toBe(1);
});

it("écran éteint : plus aucune lecture, puis une dès qu'il se rallume", async () => {
  render(<Shown />);
  await after(0);
  restProgress(true);
  const before = calls.length;
  await after(30_000);
  expect(calls.length).toBe(before);
  restProgress(false);
  await after(0);
  expect(calls.length).toBe(before + 1);
});

it("serveur qui ne répond plus : l'en-tête ne garde pas un calcul sans fin", async () => {
  render(<Shown />);
  await after(0);
  progress = { state: "running", runs: 2 };
  await after(3_000);
  expect(screen.getByText("calcul")).toBeInTheDocument();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError()));
  await after(1_000);
  expect(screen.getByText("rien")).toBeInTheDocument();
});

it("un formulaire qui ne montre pas les résultats les laisse annoncés dans l'en-tête", async () => {
  forgetPlanning();
  const posted: string[] = [];
  let progress: Progress = { state: "planned", runs: 1, asked: [9] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") posted.push(url);
      return Response.json(progress);
    }),
  );
  function Form({ shows }: { shows: boolean }) {
    usePlanning(shows);
    const { placed, here } = useProgress();
    return <p>{`annoncées ${placed.length}, dites ici ${here.length}`}</p>;
  }
  const { rerender, unmount } = render(<Form shows={false} />);
  act(() => requested(9));
  progress = { state: "idle", runs: 2, placed: [9] };
  await after(3_100);
  expect(screen.getByText("annoncées 1, dites ici 0")).toBeInTheDocument();
  expect(posted).toEqual([]);
  // De retour sur un écran qui les montre, il est lu sur place.
  rerender(<Form shows />);
  await after(3_100);
  expect(screen.getByText("annoncées 0, dites ici 1")).toBeInTheDocument();
  expect(posted).toEqual(["api/planning/outcome/seen"]);
  unmount();
  vi.unstubAllGlobals();
});
