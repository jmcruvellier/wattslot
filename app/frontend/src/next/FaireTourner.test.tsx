// « Faire tourner » et le détail d'un cycle, avec deux demandes du même appareil : chaque geste vise
// la demande montrée, et elle seule.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { forgetStarts } from "../plan/declared";
import { TODAY, WEEK } from "../plan/testViews";
import type { DayView } from "../plan/types";
import { forgetReads } from "./data";
import NextApp from "./NextApp";
import { closedAlone, unplaced, type UserRequest } from "./requests";

const DAY = "2026-10-17";
const request = (id: number, extra: Partial<UserRequest> = {}): UserRequest => ({
  id,
  device: "washer",
  created_at: "2026-10-17T06:00:00Z",
  latest: null,
  flexible: true,
  finish_hour: null,
  status: "open",
  launched_on: null,
  closed_at: null,
  cycle: null,
  planned_day: null,
  start_min: null,
  ...extra,
});
const bar = (cycle: string, uid: string, start: number) => ({ start_hour: start, end_hour: start + 1.5, energy_kwh: 0.9, action: null, mode: null, cycle, request: uid });
const status = (device: string, start: number, extra = {}) => ({
  device,
  appliance: "Lave-linge",
  status: "planned" as const,
  planned_start_min: start * 60,
  planned_end_min: start * 60 + 90,
  planned_kwh: 0.9,
  actual_start_min: null,
  actual_kwh: null,
  running: false,
  energy_gap_percent: null,
  shift_min: null,
  ...extra,
});

const PLACED = [
  request(1, { cycle: "Lave-linge", planned_day: DAY, start_min: 840 }),
  request(2, { cycle: "Lave-linge #2", planned_day: DAY, start_min: 1080, latest: `${DAY}T23:59:00` }),
];

/** Deux lessives aujourd'hui, à 14h et 18h, chacune de sa demande. */
function twice(statuses = [status("Lave-linge", 14), status("Lave-linge #2", 18)], actual: DayView["timeline"]["rows"][number]["actual"] = []): DayView {
  const rows = TODAY.timeline.rows
    .filter((row) => row.device !== "Lave-linge")
    .concat({ ...TODAY.timeline.rows.find((row) => row.device === "Lave-linge")!, actual, planned: [bar("Lave-linge", "app-1", 14), bar("Lave-linge #2", "app-2", 18)] });
  return {
    ...TODAY,
    computed_at: "2026-10-17T09:00:00Z",
    notices: [],
    next_action: null,
    timeline: { ...TODAY.timeline, rows, statuses, cancelled: [] },
  };
}

function server(view: DayView, requests: UserRequest[]) {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (!url.startsWith("api/planning/run")) sent.push(`${method} ${decodeURIComponent(url)}${body ? ` ${JSON.stringify(body)}` : ""}`);
        if (method === "DELETE") return new Response(null, { status: 204 });
        if (url === "api/requests") return Response.json(request(9, body), { status: 201 });
        return Response.json({ errors: [], ...body });
      }
      if (url.startsWith("api/views/today")) return Response.json(view);
      if (url.startsWith("api/views/week")) return Response.json(WEEK);
      if (url.startsWith("api/requests/devices"))
        return Response.json([{ key: "washer", name: "Lave-linge" }, { key: "dryer", name: "Sèche-linge" }, { key: "oven", name: "Four", placeable: false }]);
      if (url.startsWith("api/requests")) return Response.json(requests);
      if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
      if (url.startsWith("api/home/entities")) return Response.json([]);
      if (url.startsWith("api/home")) return Response.json({ devices: [{ key: "washer", name: "Lave-linge", type: "washing_machine" }], types: [], supply: null });
      return new Response("{}", { status: 404 });
    }),
  );
  return sent;
}

const show = () =>
  render(
    <I18nProvider>
      <NextApp />
    </I18nProvider>,
  );
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const press = async (name: string | RegExp) => {
  const found = await button(name);
  await waitFor(() => expect(found).toBeEnabled(), { timeout: 3000 });
  fireEvent.click(found);
};
/** Ouvre le second bloc de la ligne, celui de la demande n° 2. */
const openSecond = async () => {
  await waitFor(() => expect(document.querySelectorAll(".nx-rows .nx-seg").length).toBeGreaterThan(1));
  const row = [...document.querySelectorAll<HTMLElement>(".nx-rows .nx-seg")].filter((item) => item.closest("li")?.textContent?.includes("Lave-linge"));
  fireEvent.click(row[row.length - 1]);
  await waitFor(() => expect(document.querySelector(".nx-cycle-head")).not.toBeNull());
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-17T10:05:00Z") });
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  setHomeTimeZone("Europe/Paris");
  window.location.hash = "";
});

afterEach(() => {
  vi.useRealTimers();
  forgetStarts();
  forgetReads();
  setHomeTimeZone(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("« Faire tourner »", () => {
  it("rien n'est choisi d'avance ; un appareil, un jour, une heure limite, et c'est demandé", async () => {
    const sent = server(twice(), []);
    show();
    await press("Faire tourner");
    const tile = await button("Sèche-linge");
    expect(tile).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("button", { name: "Demander" })).toBeNull();
    fireEvent.click(tile);
    await press("Au plus tard");
    await press(/mardi 20 octobre/);
    await press("Ajouter une heure limite");
    await press("Demander");
    await waitFor(() => expect(sent).toEqual(['POST api/requests {"device":"dryer","latest":"2026-10-20","flexible":true,"finish_hour":12,"another":false}']));
    expect(await screen.findByText(/demandé au plus tard mardi 20 octobre/)).toBeInTheDocument();
  });

  it("un appareil au cycle inconnu le dit, et ne se demande pas", async () => {
    server(twice(), []);
    show();
    await press("Faire tourner");
    await press("Four");
    expect(screen.queryByRole("button", { name: "Demander" })).toBeNull();
  });

  it("déjà demandé : un cycle de plus n'en change aucun autre", async () => {
    const sent = server(twice(), PLACED);
    show();
    await press("Faire tourner");
    await press(/Lave-linge.*2 en attente/);
    await press("Ajouter un cycle");
    await waitFor(() => expect(sent).toEqual(['POST api/requests {"device":"washer","latest":null,"flexible":false,"finish_hour":null,"another":true}']));
  });

  it("modifier vise la demande choisie dans la liste", async () => {
    const sent = server(twice(), PLACED);
    show();
    await press("Faire tourner");
    await press(/Lave-linge.*2 en attente/);
    await press(/#2.*prévu à 18h/);
    await press("Ce jour-là");
    await press(/dimanche 18 octobre/);
    await press("Enregistrer");
    await waitFor(() => expect(sent).toEqual(['PUT api/requests/2 {"latest":"2026-10-18","flexible":false,"finish_hour":null}']));
  });
});

describe("un cycle, parmi deux demandes du même appareil", () => {
  it.each<[string, string[], string]>([
    ["C'est lancé", ["C'est lancé"], 'POST api/planning/launched {"device":"Lave-linge #2","request":"app-2"}'],
    ["Pas aujourd'hui", ["Autres actions", "Pas aujourd'hui"], 'POST api/planning/cancelled {"device":"Lave-linge #2","request":"app-2"}'],
    ["Annuler la demande", ["Autres actions", "Annuler la demande", "Annuler la demande"], "DELETE api/requests/2"],
    ["C'est terminé", ["Autres actions", "C'est terminé"], "/2/"],
  ])("%s", async (_, names, expected) => {
    const sent = server(twice(), PLACED);
    show();
    await openSecond();
    for (const name of names) await press(name);
    await waitFor(() => expect(sent).toHaveLength(1));
    if (expected.startsWith("/")) expect(sent[0]).toContain("api/requests/2");
    else expect(sent[0]).toBe(expected);
  });

  it("annuler demande confirmation, et « Garder » n'envoie rien", async () => {
    const sent = server(twice(), PLACED);
    show();
    await openSecond();
    await press("Autres actions");
    await press("Annuler la demande");
    expect(screen.getByText("Annuler définitivement cette demande ?")).toBeInTheDocument();
    await press("Garder");
    expect(sent).toEqual([]);
  });

  it("en marche : retirer la demande dit que l'appareil continue", async () => {
    const running = [status("Lave-linge", 14), status("Lave-linge #2", 18, { status: "on_time", actual_start_min: 660, actual_kwh: 0.4, running: true })];
    const measured = [{ start_hour: 11, end_hour: 12, energy_kwh: 0.4, action: null, mode: null, running: true }];
    const sent = server(twice(running, measured), PLACED);
    show();
    await waitFor(() => expect(document.querySelector('.nx-rows .nx-seg[data-state="running"]')).not.toBeNull());
    fireEvent.click([...document.querySelectorAll<HTMLElement>('.nx-rows .nx-seg[data-state="running"]')].pop()!);
    await press("Autres actions");
    await press("Retirer la demande");
    expect(screen.getByText(/continue de tourner : WattSlot ne l'arrête pas/)).toBeInTheDocument();
    await press("Retirer");
    await waitFor(() => expect(sent).toEqual(["DELETE api/requests/2"]));
  });

  it("annulées aujourd'hui : rétablir l'une ne touche pas l'autre", async () => {
    const view = twice();
    const names = [{ device: "Lave-linge", request: "app-1" }, { device: "Lave-linge #2", request: "app-2" }];
    view.timeline = { ...view.timeline, rows: view.timeline.rows.filter((row) => row.device !== "Lave-linge"), statuses: [], cancelled: names.map((item) => item.device), cancellations: names };
    const sent = server(view, PLACED.map((item) => ({ ...item, cycle: null, planned_day: null, start_min: null })));
    show();
    await press("2 annulés pour aujourd'hui");
    await press("Lave-linge #2");
    await press("Rétablir");
    await waitFor(() => expect(sent).toEqual(["DELETE api/planning/cancelled/Lave-linge #2?uid=app-2"]));
  });

  it("pas encore placée : ne prend pas l'état du cycle terminé du même appareil", async () => {
    const done = [status("Lave-linge", 10, { status: "on_time", actual_start_min: 600, actual_kwh: 0.9 })];
    const view = twice(done, [{ start_hour: 10, end_hour: 11.5, energy_kwh: 0.9, action: null, mode: null }]);
    view.timeline.rows[view.timeline.rows.length - 1].planned = [bar("Lave-linge", "app-1", 10)];
    server(view, [request(1, { cycle: "Lave-linge", planned_day: DAY, launched_on: DAY }), request(4)]);
    show();
    await waitFor(() => expect(document.querySelector(".nx-offplan button")).not.toBeNull());
    fireEvent.click(document.querySelector(".nx-offplan button")!);
    expect(await button("Modifier la demande")).toBeInTheDocument();
    expect(document.querySelector(".nx-cycle-head")).toHaveTextContent("Pas encore placé");
  });

  it("sans bloc : la demande se lit sous la frise, et se modifie", async () => {
    const view = twice([]);
    view.timeline = { ...view.timeline, rows: view.timeline.rows.filter((row) => row.device !== "Lave-linge") };
    server(view, [request(4)]);
    show();
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".nx-offplan button");
      expect(found).toHaveTextContent("pas encore placé");
      return found!;
    });
    fireEvent.click(line);
    await press("Modifier la demande");
    expect(await button("Enregistrer")).toBeInTheDocument();
  });
});

describe("demandes sans bloc, ou closes", () => {
  it("n'est sans bloc ni une demande placée, ni une annulée, ni une d'un autre jour", () => {
    const view = twice();
    view.timeline = { ...view.timeline, cancellations: [{ device: "Lave-linge #3", request: "app-3" }] };
    const all = [...PLACED, request(3), request(4), request(5, { planned_day: "2026-10-18" }), request(6, { status: "cancelled" })];
    expect(unplaced(all, view, DAY).map((item) => item.id)).toEqual([4]);
  });

  it("une demande qui a donné un cycle mesuré n'est pas répétée", () => {
    const closed = { status: "done" as const, closed_at: "2026-10-17T12:00:00Z" };
    const all = [request(1, closed), request(2, { status: "cancelled", closed_at: closed.closed_at }), request(3)];
    const day = (moment: Date) => moment.toISOString().slice(0, 10);
    expect(closedAlone(all, "washer", ["2026-10-17T08:00:00Z"], day).map((item) => item.id)).toEqual([2]);
    expect(closedAlone(all, "washer", [], day).map((item) => item.id)).toEqual([1, 2]);
  });
});
