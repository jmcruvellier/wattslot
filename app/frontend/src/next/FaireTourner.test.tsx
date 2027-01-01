// « Faire tourner » et le détail d'un cycle, avec deux demandes du même appareil : chaque geste vise
// la demande montrée, et elle seule.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { forgetStarts } from "../plan/declared";
import { forgetPlanning, requested, type Progress } from "../plan/recalculation";
import { TODAY, WEEK } from "../plan/testViews";
import type { DayView } from "../plan/types";
import { forgetReads, type DayCycle } from "./data";
import NextApp from "./NextApp";
import { askedOn } from "./cycleStep";
import { closedAlone, type UserRequest } from "./requests";
import { RequestEdit } from "./RunPanel";
import { ShellContext, type Shell } from "./shell";
import { dayReport } from "./testData";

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

// Calcul du planning, tel que le serveur le dit, et ce qu'on lui a demandé.
let progress: Progress;
let told: string[];

/** ``report`` : le bilan du jour est lu, et la frise de Journée se dessine. */
function server(view: DayView, requests: UserRequest[], report: boolean | DayCycle[] = false) {
  const sent: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (/planning\/(pending|outcome)/.test(url)) {
          told.push(`${url.slice("api/planning/".length)}${body?.requests ? ` ${body.requests}` : ""}`);
          return Response.json(progress);
        }
        sent.push(`${method} ${decodeURIComponent(url)}${body ? ` ${JSON.stringify(body)}` : ""}`);
        if (method === "DELETE") return new Response(null, { status: 204 });
        if (url === "api/requests") return Response.json(request(9, body), { status: 201 });
        return Response.json({ errors: [], ...body });
      }
      if (url === "api/freshness") {
        const source = { at: "2026-10-17T09:00:00Z", late: false };
        return Response.json({ moment: "2026-10-17T09:05:00Z", connected: true, instant: source, history: source, weather: { ...source, configured: true }, plan: { ...source, manual: false, failed: false } });
      }
      if (url === "api/planning/progress") return Response.json(progress);
      if (url.startsWith("api/history/day/")) return report ? Response.json(dayReport({ day: DAY, cycles: Array.isArray(report) ? report : [] })) : new Response("{}", { status: 404 });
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
  await waitFor(() => expect(document.querySelector(".nx-asks > li[data-focus]")).toHaveTextContent("Lave-linge #2"));
};

/** Onglet « Demandes » du bilan de la journée. */
const openTab = async () => {
  window.location.hash = "#/planning";
  fireEvent.click(await screen.findByRole("tab", { name: /^Demandes/ }));
};
const card = (name: string) => [...document.querySelectorAll<HTMLElement>(".nx-asks > li")].find((item) => item.querySelector("b")?.textContent === name)!;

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
  forgetPlanning();
  progress = { state: "idle", runs: 1 };
  told = [];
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
    expect(await screen.findByText("1 demande enregistrée")).toBeInTheDocument();
  });

  const askDryer = async (place: string, mode = "Ce jour-là") => {
    window.location.hash = place;
    const sent = server(twice(), []);
    show();
    await press("Faire tourner");
    await press("Sèche-linge");
    await press(mode);
    return sent;
  };

  it.each([
    ["Planning, demain", "#/planning/2026-10-18", "dimanche 18 octobre"],
    ["Planning, un jour passé", "#/planning/2026-10-15", "samedi 17 octobre"],
    ["Bilan, un jour passé", "#/report/day/2026-10-15", "samedi 17 octobre"],
    ["la semaine", "#/week", "samedi 17 octobre"],
    ["Maintenant", "", "samedi 17 octobre"],
  ])("jour proposé depuis %s", async (_, place, day) => {
    const sent = await askDryer(place);
    expect(await button(day)).toHaveAttribute("aria-pressed", "true");
    await press("Au plus tard");
    expect(await button(day)).toHaveAttribute("aria-pressed", "true");
    await press("Demander");
    await waitFor(() => expect(sent[0]).toContain(`"latest":"2026-10-${day.match(/\d+/)![0]}","flexible":true`));
  });

  it("jour affiché au-delà de la rangée : « Autre » le montre et le dit", async () => {
    const sent = await askDryer("#/planning/2026-10-26");
    expect(await button("Choisir une autre date, lundi 26 octobre 2026")).toHaveAttribute("aria-pressed", "true");
    await press("Demander");
    await waitFor(() => expect(sent[0]).toContain('"latest":"2026-10-26"'));
  });

  it("depuis demain : « Dès que possible » reste proposé, et un jour choisi se garde d'un mode à l'autre", async () => {
    const sent = await askDryer("#/planning/2026-10-18", "Dès que possible");
    await press("Ce jour-là");
    await press("mardi 20 octobre");
    await press("Dès que possible");
    await press("Au plus tard");
    expect(await button("mardi 20 octobre")).toHaveAttribute("aria-pressed", "true");
    // Un autre appareil repart de l'écran.
    await press("Lave-linge");
    expect(await button("Dès que possible")).toHaveAttribute("aria-pressed", "true");
    await press("Ce jour-là");
    expect(await button("dimanche 18 octobre")).toHaveAttribute("aria-pressed", "true");
    await press("Dès que possible");
    await press("Demander");
    await waitFor(() => expect(sent[0]).toContain('"latest":null'));
  });

  it("modifier depuis demain : une date d'aujourd'hui ne bouge pas, sans date c'est demain", async () => {
    const sent = server(twice(), [PLACED[0], request(2, { ...PLACED[1], flexible: false })]);
    window.location.hash = "#/planning/2026-10-18";
    show();
    await press("Faire tourner");
    await press(/Lave-linge.*2 en attente/);
    await press(/#2.*prévu à 18h/);
    expect(await button("samedi 17 octobre")).toHaveAttribute("aria-pressed", "true");
    await press("Faire tourner");
    await press(/Lave-linge.*2 en attente/);
    await press(/prévu à 14h/);
    await press("Ce jour-là");
    await press("Enregistrer");
    await waitFor(() => expect(sent).toEqual(['PUT api/requests/1 {"latest":"2026-10-18","flexible":false,"finish_hour":null}']));
  });

  it("minuit passe, panneau ouvert : le jour se montre et s'envoie pour aujourd'hui", async () => {
    const sent = server(twice(), []);
    const at = (today: string) => (
      <I18nProvider>
        <ShellContext.Provider value={{ today, shownDay: null } as unknown as Shell}>
          <RequestEdit request={request(2, { latest: `${DAY}T23:59:00`, flexible: false })} onClose={() => undefined} />
        </ShellContext.Provider>
      </I18nProvider>
    );
    const { rerender } = render(at(DAY));
    expect(await button("samedi 17 octobre")).toHaveAttribute("aria-pressed", "true");
    rerender(at("2026-10-18"));
    expect(await button("dimanche 18 octobre")).toHaveAttribute("aria-pressed", "true");
    await press("Enregistrer");
    await waitFor(() => expect(sent[0]).toContain('"latest":"2026-10-18"'));
  });

  it("heure limite : jamais proposée passée, ni gardée passée pour aujourd'hui", async () => {
    vi.setSystemTime(new Date("2026-10-17T13:20:00Z")); // 15 h 20
    const sent = server(TODAY, []);
    show();
    await press("Faire tourner");
    await press("Lave-linge");
    await press("Ce jour-là");
    await press("Ajouter une heure limite");
    const hours = () => [...screen.getByRole<HTMLSelectElement>("combobox", { name: "Terminé avant" }).options].map((item) => Number(item.value));
    expect(screen.getByRole("combobox", { name: "Terminé avant" })).toHaveValue("23");
    expect(hours()[0]).toBe(16);
    // Demain, 10 h se tient ; revenir à aujourd'hui ne l'emporte pas.
    await press("dimanche 18 octobre");
    fireEvent.change(screen.getByRole("combobox", { name: "Terminé avant" }), { target: { value: "10" } });
    await press("samedi 17 octobre");
    expect(screen.getByRole("combobox", { name: "Terminé avant" })).toHaveValue("23");
    // Dès que possible : 10 h vaut pour demain, et c'est dit.
    await press("Dès que possible");
    fireEvent.change(screen.getByRole("combobox", { name: "Terminé avant" }), { target: { value: "10" } });
    expect(screen.getByText(/au plus tôt demain/)).toBeInTheDocument();
    await press("Demander");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toContain('"finish_hour":10');
  });

  it("modifier une demande dont l'heure limite est passée : à changer avant d'enregistrer", async () => {
    vi.setSystemTime(new Date("2026-10-17T13:20:00Z"));
    server(twice([]), [request(4, { latest: DAY, flexible: false, finish_hour: 12, planned_day: DAY })]);
    show();
    await openTab();
    await press("Modifier la demande, Lave-linge");
    expect(await screen.findByRole("alert")).toHaveTextContent("déjà passée");
    expect(await button("Enregistrer")).toBeDisabled();
    await press("Retirer");
    expect(await button("Enregistrer")).toBeEnabled();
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
    ["C'est lancé", ["C'est lancé, Lave-linge #2"], 'POST api/planning/launched {"device":"Lave-linge #2","request":"app-2"}'],
    ["Reporter à demain", ["Autres actions, Lave-linge #2", "Reporter à demain"], 'POST api/planning/cancelled {"device":"Lave-linge #2","request":"app-2"}'],
    ["Annuler la demande", ["Autres actions, Lave-linge #2", "Annuler la demande", "Annuler la demande"], "DELETE api/requests/2"],
    ["C'est terminé", ["Autres actions, Lave-linge #2", "C'est terminé"], "/2/"],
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
    await press("Autres actions, Lave-linge #2");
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
    await press("Autres actions, Lave-linge #2");
    await press("Retirer la demande");
    expect(screen.getByText(/continue de tourner : WattSlot ne l'arrête pas/)).toBeInTheDocument();
    await press("Retirer");
    await waitFor(() => expect(sent).toEqual(["DELETE api/requests/2"]));
  });

  it("annulées aujourd'hui : remettre l'une aujourd'hui ne touche pas l'autre", async () => {
    const view = twice();
    const names = [{ device: "Lave-linge", request: "app-1" }, { device: "Lave-linge #2", request: "app-2" }];
    view.timeline = { ...view.timeline, rows: view.timeline.rows.filter((row) => row.device !== "Lave-linge"), statuses: [], cancelled: names.map((item) => item.device), cancellations: names };
    const sent = server(view, PLACED.map((item) => ({ ...item, cycle: null, planned_day: null, start_min: null })));
    show();
    await openTab();
    expect(await screen.findByRole("region", { name: "Reportées" })).toHaveTextContent("À replanifier à partir de demain");
    expect(screen.queryByText(/Demandé/)).toBeNull();
    await press("Remettre aujourd'hui, Lave-linge #2");
    await waitFor(() => expect(sent).toEqual(["DELETE api/planning/cancelled/Lave-linge #2?uid=app-2"]));
  });

  it("pas encore placée : ne prend pas l'état du cycle terminé du même appareil", async () => {
    const done = [status("Lave-linge", 10, { status: "on_time", actual_start_min: 600, actual_kwh: 0.9 })];
    const view = twice(done, [{ start_hour: 10, end_hour: 11.5, energy_kwh: 0.9, action: null, mode: null }]);
    view.timeline.rows[view.timeline.rows.length - 1].planned = [bar("Lave-linge", "app-1", 10)];
    server(view, [request(1, { cycle: "Lave-linge", planned_day: DAY, launched_on: DAY }), request(4)]);
    show();
    await openTab();
    expect(await button("Modifier la demande, Lave-linge")).toBeInTheDocument();
    expect(card("Lave-linge")).toHaveTextContent("Pas de créneau trouvé");
  });

  it("l'onglet : ouvertes et terminées en encarts, annulées en lignes ; la pastille compte les ouvertes", async () => {
    const view = twice([status("Lave-linge", 8, { status: "on_time", actual_start_min: 480 }), status("Lave-linge #2", 18)], [{ start_hour: 8, end_hour: 9.5, energy_kwh: 0.9, action: null, mode: null }]);
    server(view, [
      { ...PLACED[0], status: "done", closed_at: "2026-10-17T07:35:00Z" },
      PLACED[1],
      request(4),
      request(5, { status: "cancelled", closed_at: "2026-10-17T08:54:00Z" }),
      request(6, { status: "cancelled", closed_at: "2026-10-16T08:54:00Z" }),
    ]);
    show();
    await openTab();
    const read = (part: string) => [...document.querySelectorAll(part)].map((item) => item.textContent);
    await waitFor(() => expect(read(".nx-asks > li:not(.nx-done) > div:first-of-type > span")).toEqual(["Prévu de 18h à 19h30", "Pas de créneau trouvé"]));
    expect(read(".nx-asks-ended button > span")).toEqual(["Annulée à 10h54"]);
    expect(card("Lave-linge #1")).toHaveTextContent("Terminé, de 8h à 9h30");
    expect(document.querySelector(".nx-asks-sum")).toBeNull(); // il reste à lancer
    expect(await screen.findByRole("tab", { name: /^Demandes .*: 2$/ })).toContainHTML("nx-count");
    // Annulée : ce qui était demandé, sans passer pour un cycle ; terminée : son cycle mesuré.
    await press(/^Lave-linge.*Annulée/);
    expect(screen.getByText(/^Demandé dès que possible \(le .+ à .+\)\.$/)).toBeInTheDocument();
    await press(/^Lave-linge.*Terminé, de/);
    expect(window.location.hash).toBe("#/home/device/washer/cycles/2026-10-17/480");
  });

  it("un geste s'ouvre dans l'encart, qui prend toute la largeur ; le volet reste", async () => {
    const sent = server(twice(), PLACED);
    show();
    await openTab();
    await press("Autres actions, Lave-linge #2");
    await press("Modifier la demande");
    expect(card("Lave-linge #2").querySelector("[data-wide]")).not.toBeNull();
    expect(card("Lave-linge #1").querySelector("[data-wide]")).toBeNull();
    expect(screen.getByRole("tab", { name: /^Demandes .*: 2$/ })).toHaveAttribute("aria-selected", "true");
    await press("Fermer");
    expect(document.querySelector(".nx-asks [data-wide]")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("un bloc de la frise montre sa demande dans l'onglet, sans niveau de plus", async () => {
    server(twice(), PLACED, true);
    window.location.hash = "#/planning";
    show();
    await openSecond();
    expect(screen.getByRole("tab", { name: /^Demandes .*: 2$/ })).toHaveAttribute("aria-selected", "true");
    expect(card("Lave-linge #1")).not.toHaveAttribute("data-focus");
    expect(screen.queryByRole("button", { name: "Retour" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Coût" }));
    expect(screen.getByRole("tab", { name: "Coût" })).toHaveAttribute("aria-selected", "true");
    // Revenir à l'onglet ne la met plus en évidence ; toucher de nouveau son bloc, si.
    fireEvent.click(screen.getByRole("tab", { name: /^Demandes .*: 2$/ }));
    expect(document.querySelector(".nx-asks > li[data-focus]")).toBeNull();
    await openSecond();
  });

  it("un cycle demandé en marche passe devant, et compte encore ; « C'est terminé » vise sa demande", async () => {
    const sent = server(twice([status("Lave-linge", 11.5, { actual_start_min: 690, running: true }), status("Lave-linge #2", 18)]), [{ ...PLACED[0], launched_on: DAY }, PLACED[1]]);
    show();
    await openTab();
    expect(await screen.findByRole("tab", { name: /^Demandes .*: 2$/ })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Demandes ouvertes" })).toHaveTextContent(/^Lave-linge #1En marche/);
    await press("C'est terminé, Lave-linge #1");
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent[0]).toContain("api/requests/1/");
  });

  it("« C'est lancé » d'une ligne vise sa demande", async () => {
    const sent = server(twice(), PLACED);
    show();
    await openTab();
    await press("C'est lancé, Lave-linge #2");
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent[0]).toContain("app-2");
    expect(sent.join()).not.toContain("app-1");
  });

  it("Bilan, vue Jour : le même onglet ; sans quitter le jour", async () => {
    server(twice(), PLACED);
    window.location.hash = "#/report/day";
    show();
    fireEvent.click(await screen.findByRole("tab", { name: /^Demandes .*: 2$/ }));
    expect(await button("C'est lancé, Lave-linge #2")).toBeInTheDocument();
  });
});

describe("demandes terminées", () => {
  const washed = (start: string, end: string, extra: Partial<DayCycle> = {}): DayCycle => ({ device: "washer", start: `${DAY}T${start}:00+02:00`, end: `${DAY}T${end}:00+02:00`, minutes: 90, energy_kwh: 0.9, mean_w: 600, cost_eur: 0.002, solar_percent: 90, ...extra });
  const done = (id: number, extra: Partial<UserRequest> = {}) => request(id, { status: "done", launched_on: DAY, closed_at: `${DAY}T10:00:00Z`, ...extra });
  const RAN = [status("Lave-linge", 8, { status: "on_time", actual_start_min: 480 }), status("Lave-linge #2", 10, { status: "shifted", shift_min: -30, actual_start_min: 570 })];
  /** Une seule lessive, déjà faite. */
  const once = (extra: Partial<(typeof TODAY)["timeline"]["statuses"][number]> = {}): DayView => {
    const view = twice([RAN[0]]);
    const rows = view.timeline.rows.map((row) => ({ ...row, planned: row.planned.filter((item) => item.request !== "app-2") }));
    return { ...view, timeline: { ...view.timeline, rows, statuses: [{ ...RAN[0], ...extra }] } };
  };
  const text = async (part: string) => {
    await waitFor(() => expect(document.querySelector(part)).not.toBeNull());
    return document.querySelector(part)!.textContent!.replace(/\s+/g, " ");
  };

  it("chaque cycle a ses mesures, son écart au créneau annoncé, et le bilan les réunit", async () => {
    server(twice(RAN), [done(1), done(2)], [washed("08:00", "09:30"), washed("09:30", "11:00", { energy_kwh: 0.3, solar_percent: 50, cost_eur: 0.04 })]);
    show();
    await openTab();
    expect(await text(".nx-asks-sum")).toBe("Tout est terminé2Cycles mesurés1,20 kWhÉnergie80 %Solaire0,04 €Coût");
    expect(card("Lave-linge #1").textContent!.replace(/\s+/g, " ")).toBe("Lave-linge #1Terminé, de 8h à 9h301h30 Durée0,90 kWh Énergie90 % Solaire< 0,01 € Coût Parti à l'heure prévue");
    expect(card("Lave-linge #2")).toHaveTextContent("Prévu à 10h, parti 30 min plus tôt");
    await press(/^Lave-linge #2/);
    expect(window.location.hash).toBe(`#/home/device/washer/cycles/${DAY}/570`);
  });

  it("avec une batterie, la part solaire s'appelle autonomie et dit d'où elle vient", async () => {
    server(twice(RAN), [done(1), done(2)], [washed("08:00", "09:30", { battery_percent: 30 }), washed("09:30", "11:00", { energy_kwh: 0.3, solar_percent: 50, battery_percent: 0 })]);
    show();
    await openTab();
    expect(await text(".nx-asks-sum")).toBe("Tout est terminé2Cycles mesurés1,20 kWhÉnergie80 %Autonomie< 0,01 €Coût 57 % soleil direct 23 % batterie");
    expect(card("Lave-linge #1")).toHaveTextContent(/90 % Autonomie.*60 % soleil direct 30 % batterie/);
    // La batterie n'a rien donné : elle n'est pas citée.
    expect(card("Lave-linge #2")).toHaveTextContent("50 % soleil direct");
    expect(card("Lave-linge #2")).not.toHaveTextContent("batterie");
    expect(screen.getByText(/ne compte pas dans l'autonomie/)).toBeInTheDocument();
  });

  it("les heures sont celles de la frise, à la minute près", async () => {
    const view = once();
    const actual = [{ start_hour: 8.0119, end_hour: 9.5926, energy_kwh: 0.9, action: null, mode: null }];
    const rows = view.timeline.rows.map((row) => (row.device === "Lave-linge" ? { ...row, actual } : row));
    server({ ...view, timeline: { ...view.timeline, rows } }, [done(1)], [washed("08:00", "09:35", { start: `${DAY}T08:00:43+02:00`, end: `${DAY}T09:35:33+02:00` })]);
    show();
    await openTab();
    await waitFor(() => expect(card("Lave-linge")).toHaveTextContent("Terminé, de 8h01 à 9h36"));
  });

  it("deux coûts sous le centime se lisent comme tels, et leur total est exact", async () => {
    const small = { cost_eur: 0.0061, energy_kwh: 0.448, solar_percent: 91.2611 };
    server(twice(RAN), [done(1), done(2)], [washed("08:00", "09:30", small), washed("09:30", "11:00", { cost_eur: 0.0058, energy_kwh: 0.94, solar_percent: 96.1524 })]);
    show();
    await openTab();
    expect(await text(".nx-asks-sum")).toBe("Tout est terminé2Cycles mesurés1,39 kWhÉnergie95 %Solaire0,01 €Coût");
    for (const name of ["Lave-linge #1", "Lave-linge #2"]) expect(card(name)).toHaveTextContent("< 0,01 €");
  });

  it("un cycle passé minuit dit le lendemain, et qu'il compte en entier", async () => {
    server(once({ planned_start_min: 1320, actual_start_min: 1320 }), [done(1)], [washed("22:00", "23:00", { end: "2026-10-18T02:04:00+02:00", minutes: 244 })]);
    show();
    await openTab();
    await waitFor(() => expect(card("Lave-linge")).toHaveTextContent("Terminé, de 22h à 2h04 le lendemain"));
    expect(screen.getByText(/compte ici en entier/)).toBeInTheDocument();
  });

  it("créneau annoncé inconnu : rien n'est dit du départ ; coût inconnu : absent, pas zéro", async () => {
    server(once({ announced: false }), [done(1)], [washed("08:00", "09:30", { cost_eur: null, solar_percent: null })]);
    show();
    await openTab();
    await waitFor(() => expect(card("Lave-linge")).toHaveTextContent("0,90 kWh"));
    expect(card("Lave-linge")).not.toHaveTextContent(/prévu|€|%/);
    // Un seul cycle : le bilan ne répète pas son encart.
    expect(await text(".nx-asks-sum")).toBe("Tout est terminé");
  });

  it("déclarée sans mesure : aucune valeur, et la fiche plutôt que le cycle d'une autre", async () => {
    server(once(), [done(1), done(3, { launched_on: null, created_at: `${DAY}T09:00:00Z` }), request(5, { status: "cancelled", closed_at: `${DAY}T08:54:00Z` })], [washed("08:00", "09:30"), washed("07:00", "07:30", { device: "dryer" })]);
    show();
    await openTab();
    // Une annulée n'a pas été faite : « Tout est terminé » le laisserait croire.
    expect(await text(".nx-asks-sum")).toBe("Plus rien à lancerDéclarées sans mesure : 1");
    const own = [...document.querySelectorAll<HTMLElement>(".nx-done")].find((item) => item.textContent?.includes("Déclaré"))!;
    expect(own.textContent).toBe("Lave-lingeDéclaré terminé à 12hAucun cycle mesuré");
    fireEvent.click(own.querySelector("button")!);
    expect(window.location.hash).toBe("#/home/device/washer");
  });

  it("seulement des reportées : « Rien d'autre à lancer aujourd'hui »", async () => {
    const view = twice([RAN[0]]);
    server({ ...view, timeline: { ...view.timeline, cancellations: [{ device: "Lave-linge #2", request: "app-2" }] } as DayView["timeline"] }, [done(1), PLACED[1]], [washed("08:00", "09:30")]);
    show();
    await openTab();
    expect(await text(".nx-asks-sum")).toBe("Rien d'autre à lancer aujourd'hui");
    expect(screen.getByRole("region", { name: "Reportées" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Terminées" })).toBeInTheDocument();
  });

  it("un écart à l'habitude passe avant l'heure de départ", async () => {
    server(once(), [done(1)], [washed("08:00", "10:10", { minutes: 130, unusual: "duration", usual_minutes: 90, usual_w: 600 })]);
    show();
    await openTab();
    await waitFor(() => expect(card("Lave-linge")).toHaveTextContent("Plus long que d'habitude : 2h10 au lieu de 1h30"));
    expect(card("Lave-linge")).not.toHaveTextContent("Parti à l'heure");
  });
});

describe("demandes sans bloc, ou closes", () => {
  it("chaque demande se lit un seul jour, un cycle régulier compris", () => {
    const view = twice();
    view.timeline = { ...view.timeline, cancellations: [{ device: "Lave-linge #3", request: "app-3" }] };
    view.timeline.rows[view.timeline.rows.length - 1].planned.push(bar("Lave-linge #4", "recurrence:washer", 20));
    const gone = { status: "cancelled" as const, closed_at: "2026-10-16T12:00:00Z" };
    const all = [...PLACED, request(3), request(4), request(5, { planned_day: "2026-10-18" }), request(6, gone)];
    const on = (day: string, plan?: DayView) => askedOn(day, DAY, plan, all, (key) => key).map((item) => item.id);
    expect(on(DAY, view)).toEqual(["app-3", "app-1", "app-2", "app-4", "recurrence:washer"]);
    expect(on("2026-10-18")).toEqual(["app-5"]);
    expect(on("2026-10-16")).toEqual(["app-6"]);
  });

  it("une demande qui a donné un cycle mesuré n'est pas répétée", () => {
    const closed = { status: "done" as const, closed_at: "2026-10-17T12:00:00Z" };
    const all = [request(1, closed), request(2, { status: "cancelled", closed_at: closed.closed_at }), request(3)];
    const day = (moment: Date) => moment.toISOString().slice(0, 10);
    expect(closedAlone(all, "washer", ["2026-10-17T08:00:00Z"], day).map((item) => item.id)).toEqual([2]);
    expect(closedAlone(all, "washer", [], day).map((item) => item.id)).toEqual([1, 2]);
  });
});

describe("planification : un seul calcul pour plusieurs demandes", () => {
  const head = () => document.querySelector(".nx-top .nx-sync-button");
  const band = () => document.querySelector(".nx-asked");
  const ask = async (device: string) => {
    await press(new RegExp(`^${device} ?1 en attente`));
    await press(/^(Demander|Ajouter un cycle)/);
    await waitFor(() => expect(band()).not.toBeNull());
  };
  const placed = request(9, { device: "dryer", planned_day: DAY, start_min: 1080, cycle: "Sèche-linge" });

  it("rien ne part tant qu'on reste ; quitter « Faire tourner » lance le calcul", async () => {
    server(twice(), [request(9, { device: "dryer" })]);
    show();
    await press("Faire tourner");
    progress = { state: "planned", runs: 1, asked: [9] };
    await ask("Sèche-linge");
    await waitFor(() => expect(head()).toHaveTextContent("Recalcul automatique prévu"));
    expect(band()).toHaveTextContent("1 demande enregistrée");
    expect(band()).toHaveTextContent("Sèche-linge");
    expect(told).not.toContain("pending/compute");
    // Voir la liste n'est pas quitter : la planification continue.
    await press("Voir les demandes");
    await waitFor(() => expect(band()).toHaveTextContent("Calcul à la sortie ou après 2 min de pause"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(told).not.toContain("pending/compute");
    window.location.hash = "#/report/day";
    await waitFor(() => expect(told).toContain("pending/compute"), { timeout: 3000 });
  });

  it("« Calculer maintenant », puis les heures sur place, sans rien dans l'en-tête", async () => {
    server(twice(), [placed]);
    show();
    await press("Faire tourner");
    progress = { state: "planned", runs: 1, asked: [9] };
    await ask("Sèche-linge");
    await press("Calculer maintenant");
    expect(told).toContain("pending/compute");
    progress = { state: "idle", runs: 2, placed: [9] };
    await waitFor(() => expect(band()).toHaveTextContent("Sèche-linge prévu aujourd'hui à 18h"), { timeout: 3000 });
    expect(told).toContain("outcome/seen 9");
    expect(head()).toHaveTextContent("Données à jour");
  });

  it("le résultat s'annonce dans l'en-tête jusqu'à ce qu'on l'ouvre ; ses demandes sont encadrées", async () => {
    progress = { state: "idle", runs: 2, placed: [1, 2] };
    server(twice(), PLACED);
    show();
    await waitFor(() => expect(head()).toHaveTextContent("2 demandes placées"));
    fireEvent.click(head()!);
    progress = { state: "idle", runs: 2 };
    await waitFor(() => expect(document.querySelectorAll(".nx-asks li[data-focus]")).toHaveLength(2));
    expect(told).toEqual(["outcome/seen 1,2"]);
    expect(head()).not.toHaveTextContent("placées");
  });

  it("le résultat d'une autre demande reste annoncé pendant qu'on en fait une nouvelle", async () => {
    progress = { state: "idle", runs: 2, placed: [1] };
    server(twice(), [...PLACED, placed]);
    show();
    await press("Faire tourner");
    progress = { state: "planned", runs: 2, asked: [9], placed: [1] };
    await ask("Sèche-linge");
    await waitFor(() => expect(head()).toHaveTextContent("Recalcul automatique prévu"));
    expect(told.filter((one) => one.startsWith("outcome"))).toEqual([]);
    await press("Calculer maintenant");
    progress = { state: "idle", runs: 3, placed: [1, 9] };
    await waitFor(() => expect(band()).toHaveTextContent("Sèche-linge prévu aujourd'hui à 18h"), { timeout: 3000 });
    expect(told).toContain("outcome/seen 9");
    expect(head()).toHaveTextContent("1 demande placée");
  });

  it("quitter pendant un calcul fait suivre aussitôt la demande qu'il ne couvre pas", async () => {
    progress = { state: "running", runs: 1 };
    server(twice(), [request(9, { device: "dryer" })]);
    show();
    await press("Faire tourner");
    progress = { state: "running", runs: 1, asked: [9] };
    await ask("Sèche-linge");
    window.location.hash = "#/report/day";
    await waitFor(() => expect(told).toContain("pending/compute"), { timeout: 3000 });
  });

  it("une demande sans créneau passe devant celles qui sont placées", async () => {
    progress = { state: "idle", runs: 2, placed: [1], unplaced: [4] };
    server(twice(), [...PLACED, request(4, { device: "dryer" })]);
    show();
    await waitFor(() => expect(head()).toHaveTextContent("1 demande sans créneau"));
    expect(head()).toHaveAttribute("data-problem", "true");
  });

  it("calcul échoué : la demande est dite gardée, et se recalcule", async () => {
    progress = { state: "failed", runs: 2, asked: [9] };
    server(twice(), [request(9, { device: "dryer" })]);
    show();
    await waitFor(() => expect(head()).toHaveTextContent("Planning non recalculé"));
    await press("Faire tourner");
    expect(await screen.findByRole("alert")).toHaveTextContent("1 demande enregistrée");
    await press("Réessayer");
    await waitFor(() => expect(told).toContain("pending/compute"));
  });

  it("annulée hors de l'écran des demandes, elle se calcule aussitôt", async () => {
    server(twice(), PLACED);
    requested();
    await waitFor(() => expect(told).toEqual(["pending/compute"]));
  });
});
