import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { TODAY, WEEK } from "../plan/testViews";
import NextApp from "./NextApp";
import { balance, dayReport, reportHour } from "./testData";

const sensor = (entity: string, role: string) => ({ entity_id: entity, role, resets_daily: false, phase: null });
const device = (key: string, kind: string, name: string) => ({
  key,
  kind,
  name,
  sensors: [sensor(`sensor.${key}`, "EnergyConsumed")],
  capacity_kwh: kind === "Battery" ? 5 : null,
  custom_type: null,
  phase: null,
});
const WASHER = device("washer", "WashingMachine", "Lave-linge");
const SOLAR = device("solar", "SolarInstallation", "Panneaux");
const BATTERY = device("battery", "Battery", "Batterie maison");

const settings = { behavior: "CycleBehavior", automation: "RecommendAutomation", planned: true, default: false, constraints: [] };

function serve(devices: unknown[], extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const answers: Record<string, unknown> = {
    "api/home": { devices, types: [], supply: null },
    "api/configuration": { version: 1, devices: [{ key: "washer", ...settings }], tariff: null, battery: null, objective: null },
    "api/health": { version: "1.0.4", mode: "standalone", read_only: true, connections: { home_assistant: { state: "connected" } } },
    "api/setup": { ready: true, steps: [] },
    "api/views/today": TODAY,
    "api/views/week": WEEK,
    "api/history/devices": [],
    "api/history/devices/": {
      key: "washer",
      name: "Lave-linge",
      kind: "WashingMachine",
      behavior: "CycleBehavior",
      cycles: [],
      usual: null,
      alert: null,
      days: [],
      months: [],
      notes: [],
    },
    "api/history/day": dayReport(),
    ...extra,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      // La réponse la plus précise : « api/history/devices » avant « api/history ».
      const key = Object.keys(answers)
        .filter((item) => url.startsWith(item))
        .sort((a, b) => b.length - a.length)[0];
      const answer = key ? answers[key] : null;
      if (answer instanceof Promise) await answer; // réponse qui se fait attendre
      return key ? Response.json(answer) : new Response("{}", { status: 404 });
    }),
  );
  return calls;
}

async function open(hash = "") {
  window.location.hash = hash;
  render(
    <I18nProvider>
      <NextApp />
    </I18nProvider>,
  );
  await screen.findByRole("link", { name: /Planning/ });
}

describe("nouveau design", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.location.hash = "";
  });

  it("Maintenant : les quatre valeurs, avec les panneaux", async () => {
    serve([WASHER, SOLAR, BATTERY]);
    await open();
    const moment = await screen.findByRole("group", { name: /moment/i });
    expect(within(moment).getAllByRole("button")).toHaveLength(4);
    expect(moment.querySelector("img")?.getAttribute("src")).toContain("solar");
  });

  it("sans panneaux ni batterie : maison sans panneaux, rien d'inventé", async () => {
    serve([WASHER], { "api/views/today": { ...TODAY, solar: false, battery_capacity_kwh: null, departure: null, now: null } });
    await open();
    const moment = await screen.findByRole("group", { name: /moment/i });
    await waitFor(() => expect(moment.querySelector("img")?.getAttribute("src")).toContain("plain"));
    expect(within(moment).getByRole("button", { name: /Soleil/ })).toBeDisabled();
    expect(within(moment).getByRole("button", { name: /Batterie/ })).toBeDisabled();
    expect(within(moment).getByRole("button", { name: /Maison/ })).toHaveTextContent("—");
  });

  it("Appareils : une carte par équipement déclaré, et sa fiche", async () => {
    serve([WASHER, SOLAR, BATTERY]);
    await open("#/home");
    for (const name of ["Lave-linge", "Panneaux", "Batterie maison"]) {
      expect(await screen.findByRole("button", { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  it("Bilan : ce qu'aucun appareil n'explique prend son rang, sans fiche à ouvrir", async () => {
    const energy = (key: string, name: string, kwh: number) => ({ key, name, kind: "WashingMachine", energy_kwh: kwh, cost_eur: 0.2, solar_percent: null, cycles: null });
    const report = dayReport({
      devices: [energy("washer", "Lave-linge", 1), energy("oven", "Four", 5)],
      unmeasured: { energy_kwh: 3.2, cost_eur: null, solar_percent: null },
    });
    serve([WASHER], { "api/history/day": report });
    await open("#/report/day");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Appareils" }));
    const rest = (await screen.findByText("Non mesuré")).closest("li")!;
    expect(rest).toHaveTextContent(/3,2 kWh.*—/);
    expect(within(rest).queryByRole("button")).toBeNull();
    const names = [...rest.parentElement!.querySelectorAll("b")].map((item) => item.textContent);
    expect(names).toEqual(["Four", "Non mesuré", "Lave-linge"]);
  });

  it("Bilan de la journée : un seul graphique, la charge achetée à part, sans coût", async () => {
    const hours = Array.from({ length: 24 }, (_, hour) =>
      reportHour(hour, { grid_charge_kwh: hour === 2 ? 1.5 : 0, import_kwh: hour === 2 ? 2 : 0.5, export_kwh: hour === 12 ? 1 : 0, soc_percent: hour === 23 ? null : 50 }),
    );
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ hours, balance: balance({ consumption_kwh: 12, import_kwh: 13.5, export_kwh: 1, cost_eur: 1.2 }) }) });
    await open("#/planning");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Consommation" }));
    const chart = await screen.findByRole("group", { name: "Consommation et échanges réseau" });
    const pane = chart.closest(".nx-day-energy")! as HTMLElement;
    expect(pane.querySelectorAll(".nx-plot")).toHaveLength(1);
    expect(within(pane).getByText("Achat pour la batterie")).toBeInTheDocument();
    expect(within(pane).getByText("Envoi au réseau, sous zéro")).toBeInTheDocument();
    expect(pane).toHaveTextContent(/Consommation estimée12,0 kWh/);
    expect(pane).toHaveTextContent(/Autonomie estimée—/);
    expect(pane).toHaveTextContent(/Batterie en fin de journée, prévue—/);
    expect(pane).not.toHaveTextContent("€");
    // La lecture d'une heure : la maison sans la charge de la batterie.
    chart.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(await within(chart).findByRole("status")).toHaveTextContent(/2h – 3h.*Maison 0,50 kWh.*Achat pour la batterie 1,50 kWh/);
  });

  it("rien à lancer : dit une seule fois, et la météo absente garde son tiret", async () => {
    const idle = { ...TODAY, next_action: null, idle_reason: "nothing_planned", weather: { ...TODAY.weather, sky: null }, timeline: { ...TODAY.timeline, rows: [], statuses: [] } };
    serve([WASHER, SOLAR, BATTERY], { "api/views/today": idle });
    await open();
    expect(await screen.findByText("Aucun appareil prévu aujourd'hui")).toBeInTheDocument();
    expect(screen.queryByText("Rien d'autre de prévu aujourd'hui.")).toBeNull();
    expect(document.querySelector(".nx-weather-now")).toHaveTextContent("—Météo non disponible");
  });

  it("Semaine : hier n'est pas dit sans départ tant que ses appareils ne sont pas lus", async () => {
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ when: "past", view: "yesterday" }), "api/views/yesterday": new Promise(() => {}) });
    await open("#/week");
    const row = (await screen.findByText("Hier")).closest("button")!;
    expect(row).toHaveTextContent("Lecture en cours…");
    expect(row).not.toHaveTextContent("Aucun départ");
  });

  it("Réglages : la recherche trouve, et l'adresse suit", async () => {
    serve([WASHER, SOLAR, BATTERY]);
    await open("#/settings");
    const user = userEvent.setup();
    await user.type(await screen.findByRole("searchbox"), "sauvegarde");
    await user.click(await screen.findByRole("button", { name: /Sauvegarde/ }));
    expect(window.location.hash).toBe("#/settings/backup");
    expect(screen.queryByRole("button", { name: /Notifications/ })).toBeNull();
  });

  it("Calculer et Rafraîchir restent à portée, et la version d'essai se dit", async () => {
    const calls = serve([WASHER, SOLAR, BATTERY]);
    await open();
    const user = userEvent.setup();
    await user.click(document.querySelector(".nx-top .nx-sync-button")!);
    expect(await screen.findByText(/rien n'est envoyé à Home Assistant/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Calculer/ }));
    await waitFor(() => expect(calls).toContain("POST api/planning/run"));
  });

  it("serveur sans réponse : l'écran le dit, sans valeur", async () => {
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": undefined });
    await open("#/planning/2026-06-02");
    expect(screen.queryByText(/0,00 €/)).toBeNull();
  });
});
