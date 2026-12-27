// Fonctions de la 1.0.4 rétablies dans le nouveau design (lot 7).

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { TODAY, WEEK } from "../plan/testViews";
import type { FullChargeOption } from "../plan/types";
import { co2Fact, co2Text } from "./co2";
import { CompareChart, forecastAt } from "./Compare";
import NextApp from "./NextApp";
import { optionsOf } from "./notices";
import { balance, dayReport } from "./testData";

const WASHER = { key: "washer", kind: "WashingMachine", name: "Lave-linge", included: true, issues: [], sensors: [], capacity_kwh: null, custom_type: null, phase: null };
const settings = { key: "washer", behavior: "CycleBehavior", automation: "RecommendAutomation", planned: true, default: false, constraints: [] };
const flat = (value: number) => Array.from({ length: 24 }, () => value);
const warning = (text: string, info = false) => ({ code: text, info, text });

function serve(extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const answers: Record<string, unknown> = {
    "api/home": { devices: [WASHER, { ...WASHER, key: "solar", kind: "SolarInstallation", name: "Panneaux" }, { ...WASHER, key: "battery", kind: "Battery", name: "Batterie", capacity_kwh: 5 }], types: [], supply: null },
    "api/configuration": { version: 1, devices: [settings], tariff: null, battery: null, objective: null },
    "api/health": { version: "1.0.4", mode: "standalone", read_only: true, connections: { home_assistant: { state: "connected" } } },
    "api/setup": { ready: true, steps: [] },
    "api/views/today": TODAY,
    "api/views/week": WEEK,
    "api/history/devices": [],
    "api/history/day": dayReport(),
    ...extra,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      const key = Object.keys(answers)
        .filter((item) => url.startsWith(item))
        .sort((a, b) => b.length - a.length)[0];
      return key ? Response.json(answers[key]) : new Response("{}", { status: 404 });
    }),
  );
  return calls;
}

async function open(hash: string) {
  window.location.hash = hash;
  render(
    <I18nProvider>
      <NextApp />
    </I18nProvider>,
  );
  await screen.findByRole("link", { name: /Planning/ });
}

describe("parité avec la 1.0.4", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    setHomeTimeZone("Europe/Paris");
  });

  afterEach(() => {
    setHomeTimeZone(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.location.hash = "";
  });

  it("Journée : le premier avertissement est écrit, les autres sont comptés et se déplient", async () => {
    serve({ "api/views/today": { ...TODAY, notices: [warning("Prix de la veille repris", true), warning("Le lave-linge ne tient pas")] } });
    await open("#/planning");
    const line = await screen.findByText("Le lave-linge ne tient pas");
    const details = line.closest("details") as HTMLElement;
    expect(within(details).getByText("et 1 de plus")).toBeInTheDocument();
    expect(within(details).getByText("Prix de la veille repris")).toBeInTheDocument();
  });

  it("Journée : la légende vient avant les heures et les courbes, et le nom de chaque appareil au-dessus de sa frise", async () => {
    window.localStorage.setItem("wattslot.legends", "hide");
    serve({ "api/views/today": TODAY });
    await open("#/planning");
    const legend = (await screen.findAllByText("Production solaire")).map((item) => item.closest(".nx-legend")).find(Boolean) as HTMLElement;
    const timeline = legend.closest(".nx-timeline") as HTMLElement;
    expect(timeline.firstElementChild).toBe(legend);
    expect(within(legend).getByText("Mesuré")).toBeInTheDocument();
    for (const row of timeline.querySelectorAll(".nx-rows > .nx-row")) {
      expect(row.firstElementChild).toHaveClass("nx-row-name");
      expect(row.lastElementChild).toHaveClass("nx-track");
    }
  });

  it("Appareils : tant que la journée n'est pas lue, rien ne dit « aucun départ prévu »", async () => {
    serve({});
    const read = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => (/api\/(views|history)\//.test(String(input)) ? new Promise(() => {}) : read(input, init)));
    await open("#/home");
    expect((await screen.findAllByText(/Lecture en cours/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Aucun départ prévu")).toBeNull();
  });

  it("Semaine : un jour sans plan se distingue d'un jour sans départ, et ses avertissements sont sur sa ligne", async () => {
    const [first, ...rest] = WEEK.days;
    const missing = "2099-01-01";
    serve({ "api/views/week": { ...WEEK, missing_days: [missing], days: [{ ...first, devices: [], notices: [warning("Prévision solaire absente")] }, ...rest] } });
    await open("#/week");
    const without = (await screen.findByText("Pas de plan pour ce jour")).closest("li") as HTMLElement;
    expect(without).not.toHaveTextContent("Aucun départ");
    const idle = screen.getAllByText("Prévision solaire absente")[0].closest("li") as HTMLElement;
    expect(idle).toHaveTextContent("Aucun départ");
    // Le tableau garde lui aussi le jour sans plan, et ne lui donne aucune valeur.
    await userEvent.click(screen.getByRole("tab", { name: "Tableau" }));
    const row = within(screen.getByRole("table")).getAllByRole("row").at(-1) as HTMLElement;
    expect(row).toHaveTextContent("Pas de plan pour ce jour");
    expect(row).not.toHaveTextContent("0,0");
  });

  it("Pourquoi ce plan ? réunit l'objectif, les raisons et les avertissements du plan", async () => {
    serve({ "api/views/today": { ...TODAY, explanations: [{ device: "Lave-linge", text: "Au soleil de midi" }] } });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("button", { name: /Pourquoi ce plan/ }));
    expect(await screen.findByRole("heading", { name: "Ce que vise le calcul" })).toBeInTheDocument();
    expect(screen.getByText("Au soleil de midi")).toBeInTheDocument();
  });

  it("une charge complète proposée n'est jamais montrée comme programmée", () => {
    const option = (kind: FullChargeOption["kind"], day = "2026-06-10"): FullChargeOption => ({ kind, day, from_hour: 2, to_hour: 6, cost_eur: 0.4, max_percent: 100 });
    const advice = { due: "2026-06-12", status: "variant" as const, day: null, late: false, options: [option("hold"), option("grid", "2026-06-11"), option("wait")] };
    expect(optionsOf("2026-06-10", advice, null)).toEqual([{ option: option("hold"), programmed: false }]);
    expect(optionsOf("2026-06-11", advice, option("grid", "2026-06-11"))).toEqual([{ option: option("grid", "2026-06-11"), programmed: true }]);
    expect(optionsOf("2026-06-10", advice, option("grid", "2026-06-11"))).toEqual([]);
  });

  it("première prévision : rien avant l'heure du premier calcul, le réseau seulement s'il était gardé", async () => {
    const first = { first_hour: 6, production: flat(1), consumption: flat(0.5), soc_percent: flat(40), grid_import: null, grid_export: null, co2_g_kwh: null };
    expect(forecastAt(first, "sun", 5)).toBeNull();
    expect(forecastAt(first, "sun", 6)).toBe(1);
    expect(forecastAt(first, "grid", 8)).toBeNull();
    expect(forecastAt({ ...first, grid_import: flat(0.2), grid_export: flat(1) }, "grid", 8)).toBeCloseTo(-0.8);
    render(
      <I18nProvider>
        <CompareChart report={dayReport({ first_forecast: first })} />
      </I18nProvider>,
    );
    expect(screen.getByText(/commence à 6h/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Réseau" }));
    expect(screen.getByText(/n'étaient pas gardés/)).toBeInTheDocument();
  });

  it("CO₂ : une intensité inconnue ne donne pas zéro, une estimation se dit", () => {
    const t = (key: string, params?: Record<string, string | number>) => `${key}${params ? JSON.stringify(params) : ""}`;
    expect(co2Fact(balance(), false, t)).toBeNull();
    expect(co2Fact(balance(), true, t)).toMatchObject({ value: "—", help: "next.co2.unavailable" });
    expect(co2Fact(balance({ co2_kg: 0.34, co2_hours: 24, co2_hours_estimated: 0 }), true, t)).toMatchObject({ value: "340 g", help: "next.co2.measured" });
    const partial = co2Fact(balance({ co2_kg: 1.2, co2_hours: 20, co2_hours_estimated: 3 }), true, t);
    expect(partial?.help).toContain("next.co2.partial");
    expect(partial?.help).toContain("next.co2.estimated");
    expect(co2Text(1.24)).toBe("1,2 kg");
  });
});
