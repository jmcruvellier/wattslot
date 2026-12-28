// « C'est lancé » dans le nouveau design : le double clic du 28/12/2026, la lenteur du réseau, les
// refus du serveur et l'annulation, avec un serveur qui garde les confirmations comme le vrai.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { forgetStarts } from "../plan/declared";
import { TODAY, WEEK } from "../plan/testViews";
import type { NextAction } from "../plan/types";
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

function server({ queue = QUEUE, delay = 0, status = 201 } = {}) {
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
        return Response.json({ ...TODAY, next_action, confirmed_starts });
      }
      if (url.startsWith("api/views/week")) return Response.json(WEEK);
      if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
      if (url.startsWith("api/home/entities")) return Response.json([]);
      if (url.startsWith("api/home")) return Response.json({ devices: [], types: [], supply: null });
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
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    setHomeTimeZone("Europe/Paris");
    window.location.hash = "";
  });

  afterEach(() => {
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
    // Le départ confirmé ne disparaît pas.
    expect(screen.getByText(/départ confirmé à 10h02, pas encore détecté/)).toBeInTheDocument();
    // Un vrai second départ reste possible, un peu après.
    await waitFor(() => expect(launch(next.closest(".nx-launch") as HTMLElement)).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(next);
    await waitFor(() => expect(sent).toEqual(["POST app-1", "POST app-2"]));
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
});
