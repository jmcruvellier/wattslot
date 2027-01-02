// « C'est lancé » dans le nouveau design : le double clic du 28/12/2026, la lenteur du réseau, les
// refus du serveur et l'annulation, avec un serveur qui garde les confirmations comme le vrai.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { forgetStarts } from "../plan/declared";
import { RUN_EVENT } from "../plan/planView";
import { TODAY, WEEK } from "../plan/testViews";
import type { AnnouncedRun, NextAction } from "../plan/types";
import { forgetReads } from "./data";
import NextApp from "./NextApp";

const action = (device: string, request: string, extra: Partial<NextAction> = {}): NextAction => ({
  device,
  request,
  start_min: 780,
  end_min: 870,
  explanation: null,
  reminder: false,
  can_remind: false,
  ...extra,
});
const QUEUE = [action("Lave-linge", "app-1"), action("Sèche-linge", "app-2")];

function server({ queue = QUEUE, delay = 0, status = 201, timeline = TODAY.timeline, announced = [] as AnnouncedRun[] } = {}) {
  const said: { device: string; request: string }[] = [];
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.startsWith("api/planning/launched") && method !== "GET") {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        if (method === "DELETE") {
          sent.push(`DELETE ${url.split("uid=")[1]}`);
          said.splice(said.findIndex((item) => item.request === url.split("uid=")[1]), 1);
          return new Response(null, { status: 204 });
        }
        const body = JSON.parse(String(init?.body));
        sent.push(`POST ${body.request}`);
        if (status >= 400) return Response.json({ detail: "x" }, { status });
        said.push(body);
        return Response.json(body, { status });
      }
      if (url.startsWith("api/views/today")) {
        const next_action = queue.find((item) => !said.some((done) => done.request === item.request)) ?? null;
        const confirmed_starts = said.map((item) => ({ ...item, at_min: 602 }));
        return Response.json({ ...TODAY, next_action, confirmed_starts, timeline, announced });
      }
      if (url.startsWith("api/views/week")) return Response.json(WEEK);
      if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
      if (url.startsWith("api/home/entities")) return Response.json([]);
      if (url.startsWith("api/home")) return Response.json({ devices: [], types: [], supply: null });
      if (url.startsWith("api/requests")) return Response.json([]);
      return new Response("{}", { status: 404 });
    }),
  );
  return sent;
}

const card = async (device: string) => (await screen.findByRole("heading", { name: new RegExp(device) })).closest(".nx-launch") as HTMLElement;
const notice = () => document.querySelector(".start-notice");
const launch = (where: HTMLElement) => within(where).getByRole("button", { name: "C'est lancé" });

describe("« C'est lancé »", () => {
  beforeEach(() => {
    // L'heure seule est fixée : « à venir » en dépend.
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

  const show = () =>
    render(
      <I18nProvider>
        <NextApp />
      </I18nProvider>,
    );

  it("un double clic ne confirme que l'appareil montré, avec sa demande", async () => {
    const sent = server();
    show();
    const button = launch(await card("Lave-linge"));
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(notice()).toHaveTextContent("Départ confirmé : Lave-linge"));
    // Le suivant a pris la place : un clic à cet instant ne compte pas.
    const next = launch(await card("Sèche-linge"));
    expect(next).toBeDisabled();
    fireEvent.click(next);
    expect(sent).toEqual(["POST app-1"]);
    // « À venir » ne garde que les prochaines actions.
    const up = document.querySelector(".nx-up") as HTMLElement;
    expect(within(up).queryByText(/pas encore détecté/)).toBeNull();
    expect(within(up).queryByRole("button", { name: "Annuler le départ" })).toBeNull();
    // Un vrai second départ reste possible, un peu après.
    await waitFor(() => expect(launch(next.closest(".nx-launch") as HTMLElement)).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(next);
    await waitFor(() => expect(sent).toEqual(["POST app-1", "POST app-2"]));
  });

  it("équipement sans capteur annoncé : son annonce s'ouvre, rien n'est à confirmer", async () => {
    server({ queue: [], announced: [{ id: "clim", device: "Climatisation", icon: "AirConditioner", start_hour: 16, end_hour: 18 }] });
    show();
    const box = await card("Climatisation");
    expect(box).toHaveTextContent("Marche annoncée de 16h à 18h");
    expect(box).toHaveTextContent("Sans capteur");
    expect(within(box).queryByRole("button", { name: "C'est lancé" })).toBeNull();
    fireEvent.click(within(box).getByRole("button", { name: "Modifier l'annonce" }));
    expect(await screen.findByRole("heading", { name: /Demandes/ })).toBeInTheDocument();
  });

  it("départ confirmé, pas encore détecté : se lit et s'annule depuis le panneau de l'appareil", async () => {
    // Rien de mesuré encore pour ce cycle.
    const timeline = {
      ...TODAY.timeline,
      rows: TODAY.timeline.rows.map((row) => (row.device === "Lave-linge" ? { ...row, actual: [] } : row)),
      statuses: TODAY.timeline.statuses.map((item) => (item.device === "Lave-linge" ? { ...item, status: "planned" as const, actual_start_min: null, actual_kwh: null } : item)),
    };
    const sent = server({ timeline });
    show();
    fireEvent.click(launch(await card("Lave-linge")));
    await waitFor(() => expect(document.querySelector('.nx-row-name [data-state="confirmed"]')).toHaveTextContent("départ confirmé à 10h02, pas encore détecté"));
    fireEvent.click(document.querySelector('.nx-rows .nx-seg[data-state="confirmed"]') as HTMLElement);
    const withdraw = await screen.findByRole("button", { name: "Annuler le départ" });
    expect(withdraw.closest(".nx-start")).toHaveTextContent("Départ confirmé à 10h02, pas encore détecté");
    fireEvent.click(withdraw);
    await waitFor(() => expect(sent).toEqual(["POST app-1", "DELETE app-1"]));
    // De nouveau à lancer.
    await waitFor(() => expect(within(document.querySelector(".nx-up") as HTMLElement).getByRole("heading", { name: "Lave-linge" })).toBeInTheDocument());
  });

  it("réseau lent : l'envoi se voit, et rien d'autre ne part", async () => {
    const sent = server({ delay: 300 });
    show();
    const where = await card("Lave-linge");
    fireEvent.click(launch(where));
    const busy = within(where).getByRole("button", { name: "Confirmation…" });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    await waitFor(() => expect(notice()).toHaveTextContent("Départ confirmé : Lave-linge"));
    expect(sent).toEqual(["POST app-1"]);
  });

  it.each([
    [500, /Le départ n'a pas pu être confirmé : Lave-linge/],
    [409, /Rien n'a été confirmé : la demande Lave-linge n'est plus dans le plan du jour/],
  ])("refus %i : dit clairement, l'appareil reste à lancer", async (status, text) => {
    server({ status });
    show();
    fireEvent.click(launch(await card("Lave-linge")));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(launch(await card("Lave-linge"))).toBeEnabled();
  });

  it("« Annuler » de la notification retire cette confirmation seule", async () => {
    const sent = server();
    show();
    fireEvent.click(launch(await card("Lave-linge")));
    const undo = await screen.findByRole("button", { name: "Annuler" });
    expect(undo).toBeDisabled(); // apparue sous le doigt, elle attend aussi
    await waitFor(() => expect(undo).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(undo);
    await waitFor(() => expect(notice()).toHaveTextContent("Confirmation annulée : Lave-linge"));
    expect(await card("Lave-linge")).toBeInTheDocument();
    expect(sent).toEqual(["POST app-1", "DELETE app-1"]);
    expect(screen.queryByText(/pas encore détecté/)).toBeNull();
  });

  it("un appareil qui attend la fin d'un autre demande une seconde confirmation", async () => {
    const sent = server({ queue: [action("Sèche-linge", "app-2", { waits_for: "Lave-linge" })] });
    show();
    const where = await card("Sèche-linge");
    fireEvent.click(launch(where));
    expect(within(where).getByText("Lave-linge n'est pas terminé. Sèche-linge est vraiment lancé ?")).toBeInTheDocument();
    const yes = within(where).getByRole("button", { name: "Oui, c'est lancé" });
    fireEvent.click(yes);
    expect(sent).toEqual([]);
    await waitFor(() => expect(yes).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(yes);
    await waitFor(() => expect(sent).toEqual(["POST app-2"]));
  });

  // ---- « À venir » : plusieurs événements

  /** Le serveur dit tous les départs restants ; `state` change comme après un calcul. */
  const several = (state: { upcoming: NextAction[]; charge?: object | null; fail?: number; delay?: number }) => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if ((init?.method ?? "GET") !== "GET") {
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          sent.push(`${url} ${body.request ?? body.kind ?? ""}`.trim());
          if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay));
          if (state.fail) return Response.json({ detail: "x" }, { status: state.fail });
          if (url.endsWith("launched")) state.upcoming = state.upcoming.filter((item) => item.request !== body.request);
          if (url.includes("battery-control")) state.charge = null;
          return Response.json({}, { status: 201 });
        }
        if (url.startsWith("api/views/today"))
          return Response.json({ ...TODAY, upcoming: state.upcoming, next_action: state.upcoming[0] ?? null, idle_reason: state.upcoming.length ? null : "all_started", full_charge: state.charge ?? null, timeline: { ...TODAY.timeline, rows: [], statuses: [] } });
        if (url.startsWith("api/battery-control")) return Response.json({ script: null, programmed: null });
        if (url === "api/planning/settled") return Response.json({ state: "idle", runs: 1 });
        if (url.startsWith("api/views/week")) return Response.json(WEEK);
        if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
        if (url.startsWith("api/home/entities")) return Response.json([]);
        if (url.startsWith("api/home")) return Response.json({ devices: [], types: [], supply: null });
        return new Response("{}", { status: 404 });
      }),
    );
    return sent;
  };
  const THREE = () => [action("Lave-linge", "app-1"), action("Sèche-linge", "app-2", { start_min: 900 }), action("Four", "app-3", { start_min: 1000 })];
  const pick = async (name: string) => fireEvent.click(await within(await screen.findByRole("list", { name: "À venir" })).findByRole("button", { name: new RegExp(name) }));
  const recompute = () => fireEvent(window, new Event(RUN_EVENT));

  it("choisir un événement montre son détail ; un double clic y confirme sa demande et elle seule", async () => {
    const sent = several({ upcoming: THREE(), delay: 50 });
    show();
    await card("Lave-linge");
    await pick("Sèche-linge");
    const button = launch(await card("Sèche-linge"));
    expect(button).toBeEnabled(); // choisi par l'utilisateur : rien à attendre
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText("Sèche-linge n'est plus à venir")).toBeInTheDocument();
    const next = launch(await card("Four")); // le suivant dans la liste, pas le premier
    expect(next).toBeDisabled();
    fireEvent.click(next);
    expect(sent).toEqual(["api/planning/launched app-2"]);
  });

  it("un nouveau calcul garde l'événement choisi ; sa demande annulée, le suivant est dit", async () => {
    const state = { upcoming: THREE() };
    several(state);
    show();
    await card("Lave-linge");
    await pick("Sèche-linge");
    state.upcoming = [action("Lave-linge", "app-1", { late: true }), action("Four", "app-3", { start_min: 850 }), action("Sèche-linge", "app-2", { start_min: 1100 })];
    recompute();
    await waitFor(() => expect(screen.getByText("À lancer à 18h20")).toBeInTheDocument());
    expect(await card("Sèche-linge")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Lave-linge.*En retard/ })).toBeInTheDocument();
    state.upcoming = state.upcoming.slice(0, 2);
    recompute();
    expect(await screen.findByText("Sèche-linge n'est plus à venir")).toBeInTheDocument();
    expect(await card("Four")).toBeInTheDocument();
  });

  it("erreur du serveur : l'événement reste, et se confirme de nouveau", async () => {
    const state = { upcoming: THREE(), fail: 500 as number | undefined };
    const sent = several(state);
    show();
    await card("Lave-linge");
    await pick("Four");
    fireEvent.click(launch(await card("Four")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Four");
    const again = launch(await card("Four"));
    expect(again).toBeEnabled();
    state.fail = undefined;
    fireEvent.click(again);
    await waitFor(() => expect(sent.filter((item) => item.includes("launched"))).toEqual(["api/planning/launched app-3", "api/planning/launched app-3"]));
  });

  it("charge complète : une proposition, ses variantes au choix, puis « rien » quand elle est traitée", async () => {
    const tomorrow = new Date(`${TODAY.day}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const day = tomorrow.toISOString().slice(0, 10);
    const one = (kind: string, from_hour: number, to_hour: number) => ({ kind, day, from_hour, to_hour, cost_eur: 0.2, max_percent: 100 });
    const sent = several({ upcoming: [], charge: { due: day, status: "variant", day: null, options: [one("hold", 5, 10), one("grid", 2, 6)] } });
    show();
    const where = await card("Charge complète");
    expect(where).toHaveTextContent("Facultative");
    expect(screen.queryByText("Rien de prévu pour les prochaines heures")).toBeNull();
    fireEvent.click(within(where).getByRole("button", { name: "Réseau, 2h à 6h" }));
    const confirm = await within(where).findByRole("button", { name: "Confirmer" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText("Rien de prévu pour les prochaines heures")).toBeInTheDocument();
    expect(sent).toEqual(["api/battery-control/program grid"]);
  });

  it("cadre étroit : une carte par événement, les boutons de la seule carte montrée, l'urgence toujours dite", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(350);
    several({ upcoming: [action("Lave-linge", "app-1", { late: true }), ...THREE().slice(1)] });
    show();
    const first = await card("Lave-linge");
    expect(first).toHaveAttribute("data-current");
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.queryByText("Lave-linge : à lancer dès maintenant")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Suivant" }).at(-1) as HTMLElement);
    expect(await screen.findByText("2 / 3")).toBeInTheDocument();
    expect(first.querySelector(".nx-up-main")).toHaveAttribute("inert");
    fireEvent.click(screen.getByRole("button", { name: "Lave-linge : à lancer dès maintenant" }));
    expect(await screen.findByText("1 / 3")).toBeInTheDocument();
  });

  it("liste plus longue que sa place : un chevron tant qu'il reste des lignes dessous", async () => {
    const room = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(115);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(92);
    several({ upcoming: THREE() });
    show();
    const list = await screen.findByRole("list", { name: "À venir" });
    expect(list.parentElement).toHaveAttribute("data-below");
    list.scrollTop = 23;
    fireEvent.scroll(list);
    expect(list.parentElement).not.toHaveAttribute("data-below");
    // Une fenêtre plus grande : tout tient.
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(list.parentElement).toHaveAttribute("data-below");
    room.mockReturnValue(92);
    fireEvent(window, new Event("resize"));
    expect(list.parentElement).not.toHaveAttribute("data-below");
  });

  it("annulé pour aujourd'hui : rien dans « À venir », se remet dans les demandes du jour", async () => {
    const sent: string[] = [];
    let cancelled = ["Lave-linge"];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "api/planning/settled") return Response.json({ state: "idle", runs: 1 });
        if (init?.method && init.method !== "GET") {
          sent.push(`${init.method} ${url.split("?")[0]}`);
          cancelled = [];
          return Response.json({ errors: [] });
        }
        if (url.startsWith("api/views/today")) return Response.json({ ...TODAY, notices: [], next_action: null, idle_reason: "cancelled", timeline: { ...TODAY.timeline, cancelled } });
        if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
        if (url.startsWith("api/home/entities")) return Response.json([]);
        if (url.startsWith("api/home")) return Response.json({ devices: [], types: [], supply: null });
        if (url.startsWith("api/requests")) return Response.json([]);
        return new Response("{}", { status: 404 });
      }),
    );
    render(
      <I18nProvider>
        <NextApp />
      </I18nProvider>,
    );
    await waitFor(() => expect(document.querySelector(".nx-now .nx-launch-idle")).not.toBeNull());
    expect(screen.queryByText("Lave-linge : annulé pour aujourd'hui.")).toBeNull();
    expect(document.querySelector(".nx-now > .nx-day-notice")).toBeNull();
    expect(document.querySelector(".nx-up")).not.toHaveTextContent("Lave-linge");
    window.location.hash = "#/planning";
    fireEvent.click(await screen.findByRole("tab", { name: /^Demandes .*: 1$/ }));
    const restore = await screen.findByRole("button", { name: "Remettre aujourd'hui, Lave-linge" });
    expect(screen.getByRole("region", { name: "Reportées" })).toBeInTheDocument();
    await waitFor(() => expect(restore).toBeEnabled());
    fireEvent.click(restore);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Reportées" })).toBeNull());
    expect(sent.length).toBeGreaterThan(0);
  });
});
