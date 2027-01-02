import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TARIFF_TEMPLATES } from "../home/configuration";
import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { RUN_EVENT } from "../plan/planView";
import { TODAY, WEEK } from "../plan/testViews";
import NextApp from "./NextApp";
import { forgetInstant } from "./instant";
import { balance, dayReport, reportHour } from "./testData";

const sensor = (entity: string, role: string) => ({ entity_id: entity, role, resets_daily: false, phase: null, issues: [] });
const device = (key: string, kind: string, name: string) => ({
  key,
  kind,
  name,
  included: true,
  issues: [],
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
    "api/home/entities": [],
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
  const view = render(
    <I18nProvider>
      <NextApp />
    </I18nProvider>,
  );
  await screen.findByRole("link", { name: /Planning/ });
  return view;
}

/** Le lave-linge du 8 juin : deux cycles, leurs notes, et une réponse donnée au plus récent. */
function notebook() {
  const cycle = (start: string, values = {}) => ({ start, end: new Date(Date.parse(start) + 94 * 60_000).toISOString(), minutes: 94, energy_kwh: 1, mean_w: 645, unusual: null, verdict: null, judgement: null, notes: [], watts: [400, 300], ...values });
  const note = (id: number, day: string, text: string, values = {}) => ({ id, created_at: "2026-06-10T18:00:00Z", day, until: null, kind: "note", code: null, cycle_start: null, text, ...values });
  return {
    key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", alert: null, days: [], months: [],
    usual: { cycles: 10, minutes: 100, energy_kwh: 1, mean_w: 480, low_w: [], high_w: [] },
    cycles: [
      cycle("2026-06-10T12:00:00+02:00", { unusual: "power_high", verdict: "normal", judgement: 4, notes: [5] }),
      cycle("2026-06-08T16:20:00+02:00", { notes: [3, 2, 1] }),
      cycle("2026-06-08T11:50:00+02:00", { notes: [2, 1] }),
    ],
    notes: [
      note(4, "2026-06-10", "programme à 90 °C", { kind: "normal", code: "power_high", cycle_start: "2026-06-10T10:00:00+00:00" }),
      note(3, "2026-06-08", "Draps", { cycle_start: "2026-06-08T14:20:00+00:00" }),
      note(2, "2026-06-08", "Coupure d'eau"),
      note(1, "2026-06-08", "Filtre", { kind: "maintenance" }),
      note(5, "2026-06-07", "Absents", { until: "2026-06-09" }),
    ],
  };
}

describe("nouveau design", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    setHomeTimeZone("Europe/Paris"); // la CI est en UTC, un poste où il veut
  });

  afterEach(() => {
    vi.useRealTimers();
    setHomeTimeZone(undefined);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.location.hash = "";
  });

  describe("notes du carnet", () => {
    const shown = () => [...document.querySelectorAll(".nx-cycle-notes li")].map((item) => [...item.children].map((part) => part.textContent));
    const sent = () =>
      vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST" || init?.method === "PUT").map(([url, init]) => [init?.method, String(url).split("/").slice(-2).join("/"), JSON.parse(String(init?.body))]);

    it("chaque cycle a les siennes, puis celles du jour ; au-delà de deux, le carnet", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/cycles/2026-06-08/980");
      await screen.findByText("Draps");
      expect(shown()).toEqual([["Cycle de 16h20", "Draps"], ["Journée du 8 juin", "Coupure d'eau"]]);
      expect(screen.getByRole("button", { name: "Toutes les notes (3)" })).toBeTruthy();
      expect(screen.getAllByTitle("A une note")).toHaveLength(1);
      fireEvent.click(within(screen.getByRole("table")).getByRole("button", { name: /Cycle 1/ }));
      expect(shown()).toEqual([["Journée du 8 juin", "Coupure d'eau"], ["Entretien · Journée du 8 juin", "Filtre"]]);
    });

    it("Normal ? : la réponse donnée d'abord, l'écart ensuite, puis la période d'avant", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/check");
      expect(await screen.findByText("Jugé normal le 10 juin : programme à 90 °C")).toBeTruthy();
      expect(screen.getByText("645 W en moyenne, au lieu de 480 W")).toBeTruthy();
      expect(shown()).toEqual([["7–9 juin · Avant ce cycle", "Absents"]]);
    });

    it("depuis un cycle : il est déjà choisi, et un autre jour l'oublie", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/cycles/2026-06-08/980");
      fireEvent.click(await screen.findByRole("button", { name: "Ajouter une note" }));
      const choice = await screen.findByLabelText<HTMLSelectElement>("Cycle concerné");
      expect([...choice.options].map((item) => item.textContent)).toEqual(["Aucun cycle précis", "11h50 à 13h24", "16h20 à 17h54"]);
      expect(choice.selectedOptions[0].textContent).toBe("16h20 à 17h54");
      fireEvent.change(screen.getByLabelText("Ce qui s'est passé"), { target: { value: " Serviettes " } });
      fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
      await waitFor(() => expect(sent()).toEqual([["POST", "washer/notes", { kind: "note", text: "Serviettes", day: "2026-06-08", until: null, cycle_start: "2026-06-08T16:20:00+02:00", code: null }]]));
      await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("Cycle concerné").value).toBe(""));
      // Un seul cycle ce jour-là : rien à choisir.
      fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-06-10" } });
      expect(screen.queryByLabelText("Cycle concerné")).toBeNull();
    });

    it("une saisie commencée n'est pas perdue en ouvrant une autre note", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/notes");
      const text = await screen.findByLabelText<HTMLInputElement>("Ce qui s'est passé");
      fireEvent.change(text, { target: { value: "À garder" } });
      fireEvent.click(screen.getAllByRole("button", { name: /^Modifier/ })[1]);
      fireEvent.click(await screen.findByRole("button", { name: "Rester" }));
      expect(text.value).toBe("À garder");
      fireEvent.click(screen.getAllByRole("button", { name: /^Modifier/ })[1]);
      fireEvent.click(await screen.findByRole("button", { name: "Quitter sans enregistrer" }));
      expect(text.value).toBe("Draps");
    });

    it("un défaut dit quelle réponse il remplace, et le cycle retiré se reprend", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/notes/2026-06-10/720");
      fireEvent.change(await screen.findByLabelText("Type"), { target: { value: "fault" } });
      expect(screen.getByText("Ce défaut remplacera votre réponse. Jugé normal le 10 juin : programme à 90 °C")).toBeTruthy();
      fireEvent.change(screen.getByLabelText("Cycle concerné"), { target: { value: "" } });
      expect(screen.queryByText(/remplacera/)).toBeNull();
      expect(screen.getByLabelText<HTMLSelectElement>("Cycle concerné").options).toHaveLength(2);
    });

    it("plusieurs jours : une date de fin, sans cycle", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/notes/2026-06-08/980");
      fireEvent.click(await screen.findByRole("button", { name: "Plusieurs jours" }));
      expect(screen.queryByLabelText("Cycle concerné")).toBeNull();
      fireEvent.change(screen.getByLabelText("Au"), { target: { value: "2026-06-12" } });
      fireEvent.change(screen.getByLabelText("Ce qui s'est passé"), { target: { value: "Absents" } });
      fireEvent.click(screen.getByRole("button", { name: "Ajouter" }));
      await waitFor(() => expect(sent()[0][2]).toMatchObject({ day: "2026-06-08", until: "2026-06-12", cycle_start: null }));
    });

    it("modifier : la note garde son cycle ; d'une réponse, seul le texte change", async () => {
      serve([WASHER], { "api/history/devices/": notebook() });
      await open("#/home/device/washer/notes");
      const edit = async (at: number) => fireEvent.click((await screen.findAllByRole("button", { name: /^Modifier/ }))[at]);
      await edit(1);
      expect(screen.getByLabelText<HTMLSelectElement>("Cycle concerné").selectedOptions[0].textContent).toBe("16h20 à 17h54");
      await edit(0);
      expect(screen.getByLabelText<HTMLInputElement>("Date").disabled).toBe(true);
      expect(screen.getByLabelText<HTMLSelectElement>("Type").disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Plusieurs jours" })).toBeNull();
      fireEvent.change(screen.getByLabelText("Ce qui s'est passé"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
      await waitFor(() => expect(sent()).toEqual([["PUT", "notes/4", { kind: "normal", text: "", day: "2026-06-10", until: null, cycle_start: "2026-06-10T12:00:00+02:00", code: "power_high" }]]));
    });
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
    for (const name of ["Lave-linge", "Soleil", "Batterie"]) {
      expect(await screen.findByRole("button", { name: new RegExp(name) })).toBeInTheDocument();
    }
  });

  const energy = (key: string, name: string, kwh: number | null, values = {}) => ({ key, name, kind: "OtherLoad", energy_kwh: kwh, cost_eur: null, solar_percent: null, cycles: null, ...values });
  const names = () => [...document.querySelectorAll(".nx-energy-list b")].map((item) => item.textContent);

  it("Appareils suivis : comptés, cherchés, triés ; sans mesure n'est pas zéro", async () => {
    const plugs = [device("tv", "OtherLoad", "Télévision"), device("oven", "OtherLoad", "Four"), device("pump", "OtherLoad", "Pompe"), device("lamp", "OtherLoad", "Lampe")];
    serve([WASHER, ...plugs], {
      "api/history/day": dayReport({ devices: [energy("tv", "Télévision", 0), energy("oven", "Four", 2, { cost_eur: 0.1 }), energy("pump", "Pompe", 1, { cost_eur: 0.3 })] }),
      "api/history/devices": plugs.map((item) => energy(item.key, item.name, item.key === "lamp" ? 90 : 3)),
    });
    await open("#/home");
    const user = userEvent.setup();
    expect(await screen.findByRole("tab", { name: "Pilotables" })).toHaveAttribute("aria-selected", "true");
    // Rien de prévu se dit en toutes lettres, sans tiret.
    const card = document.querySelector(".nx-card")!;
    expect(card.querySelector("strong")?.textContent).not.toBe("—");
    await user.click(screen.getByRole("tab", { name: "Suivis" }));
    expect(document.querySelector(".nx-card")).toBeNull();
    await waitFor(() => expect(names()).toEqual(["Four", "Pompe", "Télévision", "Lampe"]));
    const line = (name: string) => screen.getByText(name).closest("li")!;
    expect(line("Télévision")).toHaveTextContent("0,0 kWh");
    expect(line("Lampe")).toHaveTextContent("sans mesure—");
    await user.selectOptions(screen.getByRole("combobox", { name: "Trier" }), "cost");
    expect(names().slice(0, 2)).toEqual(["Pompe", "Four"]);
    await user.type(screen.getByRole("searchbox"), "tele");
    expect(names()).toEqual(["Télévision"]);
    await user.clear(screen.getByRole("searchbox"));
    // Sur 30 jours, sans aucun coût : le tri par coût disparaît.
    await user.click(screen.getByRole("tab", { name: "30 jours" }));
    await waitFor(() => expect(names()[0]).toBe("Lampe"));
    expect(screen.queryByRole("option", { name: "Par coût" })).toBeNull();
    await user.click(screen.getByText("Lampe"));
    expect(await screen.findByRole("heading", { name: "Lampe" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Suivis" })).toHaveAttribute("aria-selected", "true");
  });

  it("Plusieurs installations solaires : le total d'un côté, chacune avec ses propres valeurs", async () => {
    const shed = device("shed", "SolarInstallation", "Cabane");
    const own = (key: string, name: string, kwh: number) => ({
      key, name, kind: "SolarInstallation", behavior: "ProductionBehavior", cycles: [], usual: null, alert: null, days: [], months: [], notes: [],
      today: [{ hour: 12, energy_kwh: kwh, returned_kwh: null, soc_percent: null }],
    });
    serve([WASHER, SOLAR, shed], {
      "api/views/today": { ...TODAY, now: { ...TODAY.now, production_w: 516 } },
      "api/history/devices": [energy("solar", "Panneaux", 9, { power_w: 423 }), energy("shed", "Cabane", 2, { power_w: 93 })],
      "api/history/devices/solar": own("solar", "Panneaux", 0.41),
      "api/history/devices/shed": own("shed", "Cabane", 0.09),
    });
    await open("#/home");
    const user = userEvent.setup();
    const sun = await screen.findByRole("button", { name: /Soleil/ });
    await waitFor(() => expect(sun).toHaveTextContent(/516 W2 installations/));
    await user.click(sun);
    await user.click(await screen.findByRole("tab", { name: "Installations (2)" }));
    const part = await screen.findByRole("button", { name: /Cabane/ });
    await waitFor(() => expect(part).toHaveTextContent(/0,09 kWh aujourd'hui93 W/));
    await user.click(part);
    const file = (await screen.findByRole("heading", { name: "Cabane" })).closest<HTMLElement>(".nx-file")!;
    await waitFor(() => expect(file).toHaveTextContent("La prévision n'existe que pour l'ensemble des panneaux."));
    expect(file).toHaveTextContent("93 W");
    expect(file).toHaveTextContent("0,09 kWh");
    expect(file).not.toHaveTextContent("516");
    await user.click(within(file).getByRole("button", { name: /Tout le soleil/ }));
    expect(await screen.findByRole("heading", { name: "Soleil" })).toBeInTheDocument();
  });

  it("Fenêtre d'une seule installation : sa fiche s'ouvre depuis l'en-tête, jamais par-dessus le graphique", async () => {
    serve([WASHER, SOLAR, BATTERY]);
    await open("#/today");
    const user = userEvent.setup();
    const [sun] = await screen.findAllByRole("button", { name: /Soleil/ });
    await waitFor(() => expect(sun).toBeEnabled());
    await user.click(sun);
    const link = await screen.findByRole("button", { name: /Ouvrir sa fiche/ });
    expect(link.closest(".nx-file-head")).not.toBeNull();
    await user.click(link);
    expect(await screen.findByRole("heading", { name: "Panneaux" })).toBeInTheDocument();
  });

  it("Toit de Maintenant : les panneaux déclarés, leur jauge, et leur installation au clic", async () => {
    const shed = device("shed", "SolarInstallation", "Cabane");
    const rules = (key: string, roof: object) => ({ key, behavior: "ProductionBehavior", automation: "InformAutomation", planned: false, default: true, ...roof });
    const described = (count: number | null, kwp: number) => ({ panels: { arrays: [{ kwp, tilt: 30, azimuth: 180 }], inverter_kw: null, efficiency: 0.9, count, location: null } });
    const configuration = (roof: object) => ({ version: 1, tariff: null, battery: null, objective: null, devices: [rules("solar", described(4, 1)), rules("shed", roof)] });
    const now = {
      "api/views/today": { ...TODAY, now: { ...TODAY.now, production_w: 516 } },
      "api/history/devices": [energy("solar", "Panneaux", 9, { power_w: 420 }), energy("shed", "Cabane", 2, { power_w: 96 })],
    };
    // Une installation n'a pas dit combien elle a de panneaux : le toit habituel.
    serve([WASHER, SOLAR, shed], { ...now, "api/configuration": configuration({}) });
    await open("#/today");
    await waitFor(() => expect(document.querySelector(".nx-moment > img")).not.toBeNull());
    expect(document.querySelector(".nx-roofed")).toBeNull();
    cleanup();

    serve([WASHER, SOLAR, shed], { ...now, "api/configuration": configuration(described(2, 0.4)) });
    await open("#/today");
    const panels = await screen.findByRole("button", { name: /Panneaux : 420 W, 42 %/ });
    expect(panels.querySelectorAll(".nx-roof-hit")).toHaveLength(4);
    expect(panels.querySelectorAll(".nx-roof-empty")).toHaveLength(4);
    const other = screen.getByRole("button", { name: "Cabane : 96 W, 24 %" });
    expect(other.querySelectorAll(".nx-roof-hit")).toHaveLength(2);
    // La bulle est celle des graphiques, pas celle du navigateur.
    expect(document.querySelector(".nx-roofed title")).toBeNull();
    await userEvent.hover(other);
    expect(document.querySelector(".nx-reading")).toHaveTextContent("Cabane96 W, 24 %");
    await userEvent.unhover(other);
    expect(document.querySelector(".nx-reading")).toBeNull();
    await userEvent.setup().click(other);
    // Sa fiche s'ouvre à droite, comme celle de « Soleil » : la maison reste affichée.
    const right = screen.getByRole("region", { name: "Détail" });
    expect(await within(right).findByRole("heading", { name: "Cabane" })).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(within(right).getByRole("tab", { name: "Sur le toit" }));
    expect(await within(right).findByRole("img", { name: "Panneaux sur le toit" })).toBeInTheDocument();
    await user.click(within(right).getByRole("button", { name: /Tout le soleil/ }));
    await user.click(await within(right).findByRole("tab", { name: /Installations/ }));
    await user.click(await within(right).findByRole("button", { name: /Panneaux/ }));
    expect(await within(right).findByRole("heading", { name: "Panneaux" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/today");
    expect(document.querySelector(".nx-roofed")).not.toBeNull();
    await user.click(within(right).getByRole("button", { name: "Retour" }));
    expect(within(right).getByRole("heading", { name: "Le fil de la journée" })).toBeInTheDocument();
  });

  it("Décor : la maison s'assombrit la nuit, et le navigateur s'en souvient ; sans lever connu, rien ne change", async () => {
    const image = () => document.querySelector<HTMLElement>(".nx-moment > img");
    serve([WASHER], {});
    await open("#/today");
    await waitFor(() => expect(image()).not.toBeNull());
    expect(image()!.style.filter).toBe("");
    expect(document.querySelector(".nx-decor")).toBeNull();
    cleanup();

    const night = { sunrise: null, sunset: null, up: false }; // nuit polaire : à toute heure
    serve([WASHER], { "api/history/day": dayReport({ daylight: night }) });
    await open("#/today");
    await waitFor(() => expect(image()?.style.filter).toContain("nx-shade-of-now"));
    expect(document.querySelector("#nx-shade-of-now")).not.toBeNull();
    await waitFor(() => expect(document.querySelectorAll('.nx-decor[aria-hidden="true"]')).toHaveLength(2));
    expect(JSON.parse(window.localStorage.getItem("wattslot-daylight")!)).toEqual(night);
  });

  it("Sur le toit : la place d'un groupe s'essaie puis s'enregistre ; ses réglages sont dans Votre maison", async () => {
    const shed = device("shed", "SolarInstallation", "Cabane");
    const rules = (key: string, count: number, location: string) => ({
      key, behavior: "ProductionBehavior", automation: "InformAutomation", planned: false, default: false,
      panels: { arrays: [{ kwp: 1, tilt: 30, azimuth: 180 }], inverter_kw: null, efficiency: 0.9, count, location },
    });
    const configuration = { version: 1, tariff: null, battery: null, objective: null, devices: [rules("solar", 4, "Jardin"), rules("shed", 2, "Garage")] };
    serve([WASHER, SOLAR, shed], { "api/configuration": configuration });
    await open("#/home/device/shed/roof");
    const user = userEvent.setup();
    const press = (name: string | RegExp) => screen.findByRole("button", { name });
    expect(await press(/En colonne/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("group", { name: "Hauteur" })).toBeNull(); // deux rangées : toute la hauteur
    // Jardin prend ses deux rangées : à côté, deux panneaux en ligne tiennent, en haut ou en bas.
    await user.click(await press(/En ligne/));
    await user.click(await press("En bas"));
    expect(screen.getByRole("button", { name: "À droite de Jardin" })).toHaveAttribute("aria-pressed", "true");
    await user.click(await press("À gauche de Jardin"));
    expect(screen.getByText("Modifications non enregistrées")).toBeInTheDocument();
    await user.click(await press("Enregistrer"));
    await screen.findByText("Réglages enregistrés.");
    const put = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PUT")!;
    const sent = JSON.parse(String(put[1]!.body)) as { devices: { panels: object }[] };
    expect(sent.devices[0].panels).toMatchObject({ roof_rows: 2, roof_row: null, roof_order: 1 });
    expect(sent.devices[1].panels).toMatchObject({ roof_rows: 1, roof_row: "bottom", roof_order: 0 });
    cleanup();

    // L'ancienne adresse de ses réglages, celle des avertissements, mène à sa carte.
    serve([WASHER, SOLAR, shed], { "api/configuration": configuration });
    await open("#/home/device/shed/settings");
    const card = await screen.findByRole("group", { name: /Cabane/ });
    expect(within(card).getByLabelText("Nombre de panneaux")).toHaveValue("2");
    await user.click(within(card).getByText("Capteurs, nom et type"));
    await user.clear(within(card).getByLabelText("Nom"));
    await user.type(within(card).getByLabelText("Nom"), "Abri");
    await user.click(screen.getByRole("button", { name: "Enregistrer les réglages" }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PUT").map(([url]) => String(url))).toEqual(["api/home", "api/configuration"]));
    const home = vi.mocked(fetch).mock.calls.find(([url, init]) => init?.method === "PUT" && String(url) === "api/home")!;
    expect((JSON.parse(String(home[1]!.body)) as { devices: { name: string }[] }).devices.map((item) => item.name)).toContain("Abri");
  });

  it("Sur le toit : l'ordre dans un groupe s'inverse, ou se change une installation à la fois", async () => {
    const parts = ["Un", "Deux", "Trois"].map((name) => device(name.toLowerCase(), "SolarInstallation", name));
    const panels = { arrays: [{ kwp: 1, tilt: 30, azimuth: 180 }], inverter_kw: null, efficiency: 0.9, count: 1, location: "Jardin" };
    const rules = parts.map(({ key }) => ({ key, behavior: "ProductionBehavior", automation: "InformAutomation", planned: false, default: false, panels }));
    serve([WASHER, ...parts], { "api/configuration": { version: 1, tariff: null, battery: null, objective: null, devices: rules } });
    await open("#/home/device/un/roof");
    const user = userEvent.setup();
    const order = await screen.findByRole("group", { name: "Ordre dans le groupe" });
    const names = () => within(order).getAllByRole("listitem").map((item) => item.textContent);
    const before = names();
    await user.click(within(order).getByRole("button", { name: "Inverser l'ordre" }));
    expect(names()).toEqual([...before].reverse());
    await user.click(within(order).getByRole("button", { name: names()[0]! }));
    expect(within(order).getByRole("button", { name: "À gauche" })).toBeDisabled();
    await user.click(within(order).getByRole("button", { name: "À droite" }));
    const wanted = [before[1], before[2], before[0]];
    expect(names()).toEqual(wanted);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await screen.findByText("Réglages enregistrés.");
    const put = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "PUT")!;
    const sent = JSON.parse(String(put[1]!.body)) as { devices: { key: string; panels: { roof_rank: number } }[] };
    expect([...sent.devices].sort((a, b) => a.panels.roof_rank - b.panels.roof_rank).map((item) => item.key)).toEqual(wanted.map((name) => name!.toLowerCase()));
  });

  it("Bilan : ce qu'aucun appareil n'explique est dit au-dessus du classement", async () => {
    const energy = (key: string, name: string, kwh: number) => ({ key, name, kind: "WashingMachine", energy_kwh: kwh, cost_eur: 0.2, solar_percent: null, cycles: null });
    const report = dayReport({
      devices: [energy("washer", "Lave-linge", 1), energy("oven", "Four", 5)],
      unmeasured: { energy_kwh: 3.2, cost_eur: null, solar_percent: null },
    });
    serve([WASHER], { "api/history/day": report });
    await open("#/report/day");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Appareils" }));
    const rest = (await screen.findByText("Consommation non attribuée")).closest(".nx-devices-share")!;
    expect(rest).toHaveTextContent(/Consommation non attribuée3,2 kWh/);
    const names = [...document.querySelectorAll(".nx-energy-list b")].map((item) => item.textContent);
    expect(names).toEqual(["Four", "Lave-linge"]);
  });

  it("Bilan d'une année : mois sans mesure, mesurés en partie, et appareils mesurés depuis plus longtemps", async () => {
    const year = {
      period: "year",
      start: "2026-01-01",
      end: "2026-12-31",
      since: "2025-09-01",
      measured_from: "2026-05-11T22:00:00+02:00",
      measured_to: "2026-06-10T13:00:00+02:00",
      solar: true,
      battery: true,
      balance: balance({ hours: 680, hours_missing: 3000, hours_priced: 680, consumption_kwh: 200, autonomy_percent: 60, cost_eur: 20 }),
      previous_cost_eur: null,
      buckets: [
        { start: "2026-04-01", balance: balance({ hours: 0, hours_missing: 720 }) },
        { start: "2026-05-01", balance: balance({ hours: 480, hours_missing: 264, consumption_kwh: 150, solar_kwh: 100, battery_kwh: 10, grid_peak_kwh: 40, grid_charge_kwh: 5 }) },
        { start: "2026-06-01", balance: balance({ hours: 200, consumption_kwh: 0, solar_kwh: 0, battery_kwh: 0, grid_peak_kwh: 0 }) },
      ],
      devices: [
        { key: "washer", name: "Lave-linge", kind: "WashingMachine", energy_kwh: 300, cost_eur: null, solar_percent: null, cycles: null, covered_kwh: 150, priced_kwh: 150, priced_cost_eur: 12 },
        { key: "oven", name: "Four", kind: "OtherLoad", energy_kwh: 20, cost_eur: null, solar_percent: null, cycles: null, covered_kwh: 0, priced_kwh: 0, priced_cost_eur: null },
      ],
      unmeasured: { energy_kwh: 50, cost_eur: 3, solar_percent: 40 },
    };
    serve([WASHER, SOLAR, BATTERY], { "api/history/period/year": year, "api/views/today": { ...TODAY, day: "2026-06-10" } });
    await open("#/report/year");
    expect(await screen.findByText("Maison mesurée du 11 mai au 10 juin ; 3 000 h sans mesure sur la période, absentes des totaux. Période en cours, mesurée jusqu'au 10 juin à 14h.")).toBeInTheDocument();
    const chart = await screen.findByRole("group", { name: "Consommation et échanges réseau" });
    expect(document.querySelectorAll(".nx-summary .nx-plot")).toHaveLength(1);
    // Le mois en cours a son propre signe, distinct de « mesuré en partie ».
    const keys = document.querySelector(".nx-summary .nx-keys")!;
    expect(keys).toHaveTextContent(/Mesuré en partie.*En cours/);
    const user = userEvent.setup();
    chart.focus();
    const reading = async (month: number) => {
      await user.keyboard("{Escape}" + "{ArrowRight}".repeat(month));
      return within(chart).findByRole("status");
    };
    expect(await reading(1)).toHaveTextContent(/janvier.*Sans mesure/); // pas de mois du tout
    expect(await reading(4)).toHaveTextContent(/avril.*Sans mesure/);
    expect(await reading(5)).toHaveTextContent(/mai.*Maison 150,0 kWh.*Achat pour la batterie 5,00 kWh.*Heures mesurées 480 sur 744/);
    expect(await reading(6)).toHaveTextContent(/juin.*Maison 0,00 kWh.*En cours mesuré jusqu'au 10 juin à 14h/); // zéro mesuré
    expect(await reading(7)).toHaveTextContent(/juillet.*À venir/);

    await user.click(screen.getByRole("tab", { name: "Appareils" }));
    const share = document.querySelector(".nx-devices-share")!;
    expect(share).toHaveTextContent(/mêmes heures150,0 kWh/);
    expect(share).toHaveTextContent(/Consommation non attribuée50,0 kWh25 % de la maison/);
    expect(share).toHaveTextContent(/La liste compte aussi 170,0 kWh/);
    expect(screen.getByRole("button", { name: /Lave-linge/ })).toHaveTextContent(/300,0 kWhcycles inconnus12,00 €sur 50 %/);
    expect(screen.getByRole("button", { name: /Four/ })).toHaveTextContent(/20,0 kWhnon chiffré/);
  });

  it("Bilan d'aujourd'hui : mesuré seul ou estimé à minuit, dit près du coût et suivi partout", async () => {
    const hours = Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: hour < 16, soc_percent: hour < 16 ? 40 : 80, cost_eur: 0.1 }));
    const report = dayReport({
      hours,
      measured_until: 16,
      balance: balance({ consumption_kwh: 15.6, cost_eur: 2.15 }),
      measured: { until: "2026-06-10T14:00:00Z", balance: balance({ hours: 16, consumption_kwh: 11.2, cost_eur: 1.69, subscription_eur: 0.4 }), costs: null },
    });
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": report });
    await open("#/report/day");
    const user = userEvent.setup();
    const left = (await screen.findByText("Coût estimé en fin de journée")).closest(".nx-cost")!;
    expect(left).toHaveTextContent(/Consommation : 11,2 kWh mesurés jusqu'à 16h, 15,6 kWh estimés à minuit\./);
    expect(left).toHaveTextContent("2,15 €");
    const energy = () => document.querySelector(".nx-day-energy")!;
    expect(energy()).toHaveTextContent(/Consommation estimée15,6 kWh/);

    await user.click(screen.getByRole("tab", { name: "Mesuré" }));
    expect(left).toHaveTextContent(/Coût mesuré jusqu'à 16h.*1,69 €/);
    expect(left).toHaveTextContent(/l'abonnement compte pour la journée entière/);
    expect(energy()).toHaveTextContent(/Consommation mesurée11,2 kWh/);
    expect(energy()).toHaveTextContent(/→ 40 %de 0h à 16h/);
    expect(energy()).not.toHaveTextContent("Prévu");
    const chart = screen.getByRole("group", { name: "Consommation et échanges réseau" });
    chart.focus();
    await user.keyboard("{ArrowRight}".repeat(21));
    expect(within(chart).getByRole("status")).toHaveTextContent(/20h – 21h.*À venir/);
  });

  it("panneaux d'aujourd'hui : le mesuré d'abord, l'estimation du jour dite comme telle", async () => {
    const report = dayReport({
      hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: hour < 16 })),
      measured_until: 16,
      balance: balance({ import_kwh: 10.1, grid_off_peak_kwh: 8, export_kwh: 0.4, charge_kwh: 3.4, discharge_kwh: 2.9 }),
      measured: { until: "2026-06-10T14:00:00Z", balance: balance({ hours: 16, import_kwh: 7.3, grid_off_peak_kwh: 6, export_kwh: 0, charge_kwh: 2.2, discharge_kwh: 0.79 }), costs: null },
    });
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": report });
    await open("#/today");
    const user = userEvent.setup();
    const fact = (label: string) => screen.getAllByText(label, { selector: ".nx-facts dt" })[0].closest("div")!;
    const moment = () => within(screen.getByRole("group", { name: "La maison en ce moment" }));
    await user.click(await moment().findByRole("button", { name: /Réseau/ }));
    await screen.findByText("Acheté", { selector: ".nx-facts dt" });
    expect(fact("Acheté")).toHaveTextContent("Acheté7,3 kWhestimé sur la journée : 10,1 kWh");
    expect(fact("Dont heures creuses")).toHaveTextContent(/6,0 kWhestimé sur la journée : 8,0 kWh/);
    expect(screen.getByText("Énergies mesurées jusqu'à 16h ; l'estimation porte sur la journée entière.")).toBeInTheDocument();
    await user.click(moment().getByRole("button", { name: /Batterie/ }));
    await screen.findByText("Chargé", { selector: ".nx-facts dt" });
    expect(fact("Chargé")).toHaveTextContent(/2,2 kWhestimé sur la journée : 3,4 kWh/);
    expect(fact("Déchargé")).toHaveTextContent(/estimé sur la journée : 2,9 kWh/);
  });

  it("première lecture d'une année : l'écran dit où elle en est", async () => {
    serve([WASHER], { "api/history/period/year": new Promise(() => {}), "api/history/progress": { done: 102, total: 408 } });
    await open("#/report/year/2024-01-01"); // une année qu'aucun autre test n'a lue
    // Quelques secondes de patience d'abord : une lecture ordinaire ne montre rien.
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(await screen.findByText("Première lecture de l'historique : 25 %", {}, { timeout: 6000 })).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("value", "102");
  }, 10_000);

  it("Bilan : la production et où elle est allée, sous la maison", async () => {
    const day = (values: Parameters<typeof balance>[0]) => ({ "api/history/day": dayReport({ day: "2026-06-09", when: "past", measured_until: null, balance: balance({ consumption_kwh: 9, cost_eur: 1, ...values }) }) });
    serve([WASHER, SOLAR, BATTERY], day({ production_kwh: 6.162, solar_kwh: 3.912, solar_charge_kwh: 2.2, solar_export_kwh: 0.05 }));
    const { unmount } = await open("#/report/day/2026-06-09");
    expect(await screen.findByText(/^Production solaire :/)).toHaveTextContent("Production solaire : 6,2 kWh, dont 3,9 kWh consommés en direct, 2,2 kWh vers la batterie et 0,05 kWh vers le réseau.");
    // La répartition est calculée, pas mesurée : dit à la demande.
    fireEvent.click(screen.getByRole("button", { name: "Aide : Production solaire" }));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Seule la production est mesurée : sa répartition est calculée d'après les autres compteurs.");
    unmount();

    // Sans panneaux, ou sans production : rien à répartir.
    serve([WASHER], day({ grid_peak_kwh: 9 }));
    await open("#/report/day/2026-06-09");
    await screen.findAllByText(/9,0 kWh/);
    expect(screen.queryByText(/^Production solaire :/)).toBeNull();
  });

  it("Bilan : l'autonomie dit la part de la batterie chargée au réseau, qu'elle ne compte pas", async () => {
    // 29/12/2026 : 24 % de soleil et 25 % de batterie se lisaient à côté de 37 % d'autonomie.
    const day = (grid: number, share: number) => ({ "api/history/day": dayReport({ day: "2026-06-09", when: "past", measured_until: null, balance: balance({ consumption_kwh: 16.5, solar_kwh: 3.96, battery_kwh: 4.16, battery_grid_kwh: grid, autonomy_percent: share, cost_eur: 1 }) }) });
    serve([WASHER, SOLAR, BATTERY], day(1.96, 37.4));
    const { unmount } = await open("#/report/day/2026-06-09");
    const autonomy = () => document.querySelector(".nx-energy-autonomy")!;
    await waitFor(() => expect(autonomy()).toHaveTextContent(/37 %.*2,0 kWh fournis par la batterie proviennent du réseau \(12 % de la consommation\)\./));
    unmount();

    // Rien, ou presque, venu du réseau : pas de ligne en plus.
    serve([WASHER, SOLAR, BATTERY], day(0.02, 49.1));
    await open("#/report/day/2026-06-09");
    await waitFor(() => expect(autonomy()).toHaveTextContent(/49 %/));
    expect(autonomy()).not.toHaveTextContent(/réseau/);
  });

  it("Bilan juste après minuit : aucune heure complète mesurée, dit sans tiret", async () => {
    const report = dayReport({ measured_until: 0, balance: balance({ consumption_kwh: 12.8, cost_eur: 2.15 }), measured: { until: "2026-06-09T22:00:00Z", balance: balance({ hours: 0 }), costs: null } });
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": report });
    await open("#/report/day");
    expect(await screen.findByText("Consommation : aucune heure complète mesurée pour l'instant, 12,8 kWh estimés à minuit.")).toBeInTheDocument();
    expect(screen.getByText("Prévision uniquement, aucune heure complète mesurée pour l'instant.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Mesuré jusqu'à 0h");
  });

  it("Maintenant : météo, à venir, puis coût, qui ouvre le bilan, sans second coût plus bas", async () => {
    serve([WASHER], { "api/history/day": dayReport({ balance: balance({ consumption_kwh: 12, cost_eur: 2.15 }) }) });
    await open("#/today");
    const cost = await screen.findByRole("button", { name: /2,15\s€\s*Prévus aujourd'hui/ });
    const band = [...document.querySelectorAll(".nx-now-band > *")];
    expect(band).toHaveLength(3);
    expect(band[0]).toHaveClass("nx-band-fact");
    expect(band[1]).not.toHaveClass("nx-band-fact");
    expect(band[2]).toBe(cost);
    expect(screen.getAllByText(/2,15/)).toHaveLength(1);
    // Aucune invitation permanente : le graphique dit son geste aux seuls lecteurs d'écran.
    expect(screen.queryByText(/^Touchez/)).toBeNull();
    expect(document.querySelector('.nx-plot[aria-description^="Touchez"]')).not.toBeNull();
    fireEvent.click(cost);
    expect(window.location.hash).toBe("#/report/day");
  });

  it("Bilan d'un jour passé : mesuré, sans choix à faire", async () => {
    serve([WASHER], { "api/history/day": dayReport({ day: "2026-06-09", when: "past", measured_until: null, balance: balance({ consumption_kwh: 9, cost_eur: 1 }) }) });
    await open("#/report/day/2026-06-09");
    await screen.findAllByText(/9,0 kWh/);
    expect(screen.queryByRole("tab", { name: "Fin de journée estimée" })).toBeNull();
    expect(screen.queryByText("Coût estimé en fin de journée")).toBeNull();
  });

  it("Détail de l'heure en cours : le mesuré à côté de la prévision sur la même durée, puis de l'heure entière", async () => {
    const hours = Array.from({ length: 24 }, (_, hour) =>
      reportHour(hour, { measured: hour < 15, production_kwh: 0.33, consumption_kwh: 0.36, import_kwh: 0, solar_kwh: 0.3, battery_kwh: 0.06, soc_percent: 40 }),
    );
    const mean = (kwh: number) => ({ kwh, kw: kwh, at: 15.3, last_kw: kwh, until: 15 + 41 / 60 });
    const open_hours = [{ hour: 15, production: mean(0.2), consumption: mean(0.29), bought: mean(0.01), sold: null, soc: null }];
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ hours, open_hours }) });
    await open("#/report/day");
    const user = userEvent.setup();
    const chart = await screen.findByRole("group", { name: "Consommation et échanges réseau" });
    chart.focus();
    await user.keyboard("{ArrowRight}".repeat(16) + "{Enter}");
    const pane = (await screen.findByRole("heading", { name: "Détail de l'heure" })).closest(".nx-hour")! as HTMLElement;
    const table = await within(pane).findByRole("table");
    expect(within(table).getAllByRole("columnheader").map((item) => item.textContent)).toEqual(["Mesuré jusqu'à 15h41", "Prévu, même durée", "Prévu, heure entière"]);
    const row = (name: string) => within(within(table).getByRole("rowheader", { name }).closest("tr")!).getAllByRole("cell").map((item) => item.textContent);
    expect(row("Production solaire")).toEqual(["0,20 kWh", "≈ 0,23 kWh", "0,33 kWh"]);
    expect(row("Consommation")).toEqual(["0,29 kWh", "≈ 0,25 kWh", "0,36 kWh"]);
    expect(row("Acheté au réseau")).toEqual(["0,01 kWh", "≈ 0,00 kWh", "0,00 kWh"]);
    expect(row("Batterie")).toEqual(["—", "—", "40 % à 16h"]); // pas de relevé : rien n'est inventé
    // Une heure close garde sa seule valeur.
    await user.click(within(pane).getByRole("button", { name: /Précédent/ }));
    expect(within(pane).queryByRole("table")).toBeNull();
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
    expect(pane).toHaveTextContent(/Autonomie estimée —/);
    // Le niveau de la batterie, dit une seule fois.
    expect(pane).toHaveTextContent(/Batterie50 % → —de 0h à 24h, prévu/);
    expect(pane).not.toHaveTextContent("€");
    // La lecture d'une heure : la maison sans la charge de la batterie.
    chart.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowRight}");
    expect(await within(chart).findByRole("status")).toHaveTextContent(/2h – 3h.*Maison 0,50 kWh.*Achat pour la batterie 1,50 kWh/);
  });

  it("rien à lancer : dit une seule fois, et la météo absente garde son tiret", async () => {
    const idle = { ...TODAY, next_action: null, idle_reason: "nothing_planned", weather: { ...TODAY.weather, sky: null }, timeline: { ...TODAY.timeline, rows: [], statuses: [] } };
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY.day}T12:00:00Z`) });
    serve([WASHER, SOLAR, BATTERY], { "api/views/today": idle });
    await open();
    expect(await screen.findByText("Rien de prévu pour les prochaines heures")).toBeInTheDocument();
    expect(screen.queryByText("Rien d'autre de prévu aujourd'hui.")).toBeNull();
    expect(document.querySelector(".nx-band-fact")).toHaveTextContent("—Météo non disponible");
  });

  it("minuit passé, plan de la veille encore là : l'écran le dit et ne propose rien à lancer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-17T22:00:30Z") }); // 0 h 00 le 18
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ day: TODAY.day, when: "past", view: "yesterday" }) });
    await open();
    expect(await screen.findByText("Le plan d'aujourd'hui n'est pas encore calculé : voici la journée du samedi 17 octobre.")).toBeInTheDocument();
    expect(document.querySelector(".nx-up-frame")).toBeNull();
  });

  it("charge complète confirmée : son état et sa plage, rien de plus dans le bloc", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY.day}T01:00:00Z`) }); // 3 h
    const option = { kind: "grid", day: TODAY.day, from_hour: 2, to_hour: 6, cost_eur: 0.08, max_percent: 100, end_percent: 29 };
    const full_charge = { due: TODAY.day, status: "variant", day: null, late: false, options: [option] };
    serve([WASHER, BATTERY], { "api/views/today": { ...TODAY, full_charge, full_charge_programmed: option, full_charge_by_hand: true } });
    await open();
    const title = await screen.findByRole("heading", { name: "Charge complète" });
    const text = title.closest(".nx-launch-text");
    expect(text).toHaveTextContent(/^Charge complèteEn coursCharge réseau de 2h à 6h$/);
  });

  it("frise : le sèche-linge est relié au lave-linge qu'il suit", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY.day}T10:00:00Z`) });
    const row = (device: string, type: string, start: number, end: number, follows: string | null) => ({
      device, kind: "cycle", planned: [{ start_hour: start, end_hour: end, energy_kwh: 1, action: null, mode: null, carried: false }], actual: [], phase: null, batteries: [], type, follows,
    });
    const rows = [row("Lave-linge", "WashingMachine", 15, 16.6, null), row("Sèche-linge", "Dryer", 17, 19.5, "Lave-linge")];
    const links = [{ source: "Lave-linge", target: "Sèche-linge", from_hour: 16.6, to_hour: 17, started: false }];
    serve([WASHER, device("dryer", "Dryer", "Sèche-linge")], { "api/views/today": { ...TODAY, timeline: { ...TODAY.timeline, rows, links, statuses: [] } } });
    await open();
    const drawn = await screen.findByRole("img", { name: "Sèche-linge démarre après Lave-linge" });
    expect(drawn.querySelectorAll('path[data-planned="true"]')).toHaveLength(1);
  });

  it("frise : la charge complète confirmée est sur la ligne de la batterie, et ouvre sa fiche", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY.day}T01:00:00Z`) }); // 3 h
    const bar = (start: number, end: number, kwh: number) => ({ start_hour: start, end_hour: end, energy_kwh: kwh, action: "charge", mode: null, carried: false });
    const row = { device: "Batterie", kind: "battery", planned: [bar(9, 15, 2.8)], actual: [bar(2, 3, 0.8)], phase: null, batteries: [], type: null, follows: null };
    const option = { kind: "grid", day: TODAY.day, from_hour: 2, to_hour: 6, cost_eur: 0.08, max_percent: 100, energy_kwh: 4 };
    serve([WASHER, BATTERY], { "api/views/today": { ...TODAY, timeline: { ...TODAY.timeline, rows: [row], statuses: [] }, full_charge: null, full_charge_programmed: option, full_charge_by_hand: true }, "api/history/day": dayReport({ day: TODAY.day, view: "today" }) });
    await open();
    const line = await waitFor(() => {
      const found = document.querySelectorAll<HTMLElement>(".nx-row");
      expect(found).toHaveLength(1);
      return found[0];
    });
    expect([...line.querySelectorAll(".nx-seg")].map((item) => item.getAttribute("data-state"))).toEqual(["done", "programmed", "planned"]);
    expect(within(line).getByRole("button", { name: /Charge complète, .*\+3,0 kWh, 3h – 6h/ })).toBeInTheDocument();
    // Sur la frise, son état et ses heures ; ce qu'elle a déjà reçu est dans son panneau.
    await userEvent.click(within(line).getByRole("button", { name: "Charge complète réglée à la main, 2h – 6h" }));
    await waitFor(() => expect(document.querySelector(".nx-charge-panel")).toHaveTextContent(/Charge complète.*Chargé : 0,8 sur 4,0 kWh/));
  });

  it("Maintenant, fil allégé : noms courts, le nom entier au survol, icônes gardées, « Mesuré » et « Prévu » ensemble à la fin", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY.day}T10:00:00Z`) });
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ day: TODAY.day }) });
    await open();
    const legend = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".nx-thread .nx-legend");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(within(legend).getByRole("button", { name: "Soleil" })).toHaveAttribute("title", "Masquer : Production solaire");
    expect(within(legend).getByRole("button", { name: "Maison" })).toHaveAttribute("title", "Masquer : Consommation");
    expect(legend.lastElementChild).toHaveClass("nx-legend-states");
    for (const name of document.querySelectorAll(".nx-thread .nx-rows > .nx-row .nx-row-name")) expect(name.querySelector("svg, img")).not.toBeNull();
  });

  it("Appareils, minuit passé : le cycle parti hier garde sa fin, son départ et toute son énergie", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T22:07:00Z") }); // 0 h 07 le 17
    const bar = (values = {}) => ({ start_hour: 0, end_hour: 0.12, energy_kwh: 0.09, action: null, mode: null, carried: false, ...values });
    const row = { device: "Lave-linge", kind: "cycle", planned: [bar({ end_hour: 1.0833, carried: true })], actual: [bar({ running: true, since_hour: 22, whole_kwh: 1.42 })], phase: null, batteries: [], type: "WashingMachine", follows: null };
    serve([WASHER], { "api/views/today": { ...TODAY, timeline: { ...TODAY.timeline, rows: [row], statuses: [] } }, "api/history/day": dayReport({ day: TODAY.day }) });
    await open("#/home");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(".nx-card");
      expect(found).toHaveTextContent("1,42 kWh depuis hier 22h");
      return found as HTMLElement;
    });
    expect(card).toHaveTextContent("Fin 1h05");
    expect(card).not.toHaveTextContent("aujourd'hui");
    expect(card.querySelector("i")?.style.right).toBe("calc(95.4862%)"); // 1 h 05, pas l'heure qu'il est
  });

  it("Appareils : fin prévue dépassée, l'heure de départ n'est écrite qu'une fois", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T23:10:00Z") }); // 1 h 10 le 17
    const bar = (values = {}) => ({ start_hour: 0, end_hour: 1.16, energy_kwh: 0.86, action: null, mode: null, carried: false, ...values });
    const row = { device: "Lave-linge", kind: "cycle", planned: [bar({ end_hour: 1.0833, carried: true })], actual: [bar({ running: true, since_hour: 22, whole_kwh: 2.14 })], phase: null, batteries: [], type: "WashingMachine", follows: null };
    serve([WASHER], { "api/views/today": { ...TODAY, timeline: { ...TODAY.timeline, rows: [row], statuses: [] } }, "api/history/day": dayReport({ day: TODAY.day }) });
    await open("#/home");
    await waitFor(() => expect(document.querySelector(".nx-card")).toHaveTextContent("2,14 kWh depuis hier"));
    expect(document.querySelector(".nx-card")?.textContent?.match(/22h/g)).toHaveLength(1);
    // Le dépassement est écrit, et la fin prévue marquée sur la barre.
    expect(document.querySelector(".nx-card")).toHaveTextContent("en marche · 5 min de plus");
    expect(document.querySelector<HTMLElement>(".nx-card .nx-due")?.style.left).toMatch(/^4\.51/);
    expect(document.querySelector(".nx-file")).toHaveTextContent("en cours depuis hier 22h, 5 min de plus que prévu");
  });

  it("frise : un cycle parti hier sans être prévu dit l'énergie du jour, et le cycle entier dans la bulle", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-17T05:00:00Z") }); // 7 h
    const bar = { start_hour: 0, end_hour: 2.0695, energy_kwh: 1.591, action: null, mode: null, carried: false, since_hour: 22, whole_kwh: 2.908 };
    const row = { device: "Lave-linge", kind: "cycle", planned: [], actual: [bar], phase: null, batteries: [], type: "WashingMachine", follows: null };
    serve([WASHER], { "api/views/today": { ...TODAY, timeline: { ...TODAY.timeline, rows: [row], statuses: [] } }, "api/history/day": dayReport({ day: TODAY.day }) });
    await open("#/plan/day");
    const block = await screen.findByRole("button", { name: /1,6 kWh, 22h \(hier\) – 2h04, 2,91 kWh depuis hier$/ });
    fireEvent.focus(block);
    const bubble = document.querySelector(".nx-seg-reading");
    expect(bubble).toHaveTextContent("22h (hier) – 2h04");
    expect(bubble).toHaveTextContent("1,59 kWh aujourd'hui");
    expect(bubble).toHaveTextContent("2,91 kWh depuis hier");
    expect(block.closest(".nx-row")?.querySelector(".nx-row-name")).toHaveTextContent("22h (hier) à 2h04");
  });

  it("une heure de la journée s'ouvre d'un clic, d'un toucher bref ou au clavier ; glisser ne fait que lire", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly told: () => void) {}
        observe() {
          this.told();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ day: TODAY.day }) });
    await open("#/planning");
    const chart = await screen.findByRole("group", { name: /Puissances de la journée/ });
    const press = (from: number, to: number, pointerType: string) => {
      for (const [type, clientX] of [["pointerDown", from], ["pointerMove", to], ["pointerUp", to]] as const) fireEvent[type](chart, { clientX, clientY: 100, pointerType, buttons: type === "pointerUp" ? 0 : 1, button: 0 });
    };
    press(300, 340, "touch");
    expect(screen.queryByRole("heading", { name: "Détail de l'heure" })).toBeNull();
    press(300, 302, "touch");
    const title = await screen.findByRole("heading", { name: "Détail de l'heure" });
    const pane = title.closest(".nx-hour")! as HTMLElement;
    await waitFor(() => expect(pane).toHaveTextContent(/Consommation0,50 kWh/));
    // Les équipements de l'heure de 10h : prévu et mesuré, à la minute.
    await userEvent.selectOptions(within(pane).getByRole("combobox"), "10");
    await waitFor(() => expect(document.querySelector(".nx-hour")).toHaveTextContent(/Lave-linge.*Mesuré 10h05 – 11h30, 1,30 kWh.*Prévu 10h – 11h30, 1,00 kWh/));
    chart.focus();
    await userEvent.keyboard("{ArrowRight}{Enter}");
    await waitFor(() => expect(document.querySelector(".nx-hour")).toHaveTextContent(/Batterie à 12h/));
  });

  it("maison du bilan : kWh et pourcentages toujours écrits, sans clic", async () => {
    serve([WASHER, SOLAR, BATTERY], {
      "api/history/day": dayReport({ balance: balance({ consumption_kwh: 13.2, solar_kwh: 1.8, battery_kwh: 1.3, grid_off_peak_kwh: 5.8, grid_peak_kwh: 4.3, cost_eur: 2.23, reference_cost_eur: 3.1 }) }),
    });
    await open("#/report/day");
    await waitFor(() => expect(document.querySelector(".nx-stack")).not.toBeNull());
    const house = document.querySelector(".nx-stack")! as HTMLElement;
    expect(within(house).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringMatching(/Soleil en direct.*1,8 kWh.*14 %/),
      expect.stringMatching(/Batterie.*1,3 kWh.*10 %/),
      expect.stringMatching(/Heures creuses.*5,8 kWh.*44 %/),
      expect.stringMatching(/Heures pleines.*4,3 kWh.*33 %/),
    ]);
    expect(house).toHaveTextContent("13,2 kWh");
    expect(within(house).queryByRole("button")).toBeNull();
    expect(document.body).toHaveTextContent(/0,87.€ évités \(28 %\)/);
  });

  it("surcoût : sa portée, et la charge de la batterie seulement quand elle l'explique", async () => {
    const spent = balance({ cost_eur: 2.22, reference_cost_eur: 2.15 });
    const show = async (values: Parameters<typeof dayReport>[0]) => {
      serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ balance: spent, ...values }) });
      const view = await open("#/report/day");
      await waitFor(() => expect(document.querySelector(".nx-cost-line")).not.toBeNull());
      const text = document.querySelector(".nx-cost-line")!.textContent;
      view?.unmount();
      return text;
    };
    const costs = { bands: [], battery_kwh: 4, battery_eur: 0.55 };
    const charged = await show({ costs });
    expect(charged).toMatch(/0,07.€ de plus \(3 %\) prévus sur la journée\. La charge de la batterie depuis le réseau \(0,55.€\) ne serait pas compensée/);
    expect(charged).not.toContain("grâce");
    expect(await show({ costs: { ...costs, battery_eur: 0 } })).toMatch(/de plus \(3 %\) prévus sur la journée\. Comment/);
  });

  it("prévu : des chiffres seulement, le texte du plan est sous « Pourquoi ce plan ? »", async () => {
    serve([WASHER, SOLAR, BATTERY], { "api/views/today": { ...TODAY, recommendation: "Lave-linge à 13h, sur le surplus solaire. ".repeat(10), battery_curves: [] } });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    expect(await screen.findByRole("heading", { name: "La journée en chiffres" })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Lave-linge à 13h, sur le surplus solaire.");
    expect(document.querySelector(".nx-forecast-cols")).not.toHaveAttribute("data-beside");
  });

  it("appareils : l'énergie des cycles et celle hors cycle expliquent la différence avec la frise", async () => {
    const used = (values = {}) => ({ key: "washer", name: "Lave-linge", kind: "WashingMachine", energy_kwh: 1.07, returned_kwh: null, cost_eur: 0.1, cycles: 1, solar_percent: null, cycles_kwh: 0.94, ...values });
    serve([WASHER], { "api/history/day": dayReport({ devices: [used()] as never }) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Appareils" }));
    expect(await screen.findByText(/1 cycle : 0,94 kWh · hors cycle : 0,13 kWh/)).toBeInTheDocument();
  });

  it("Prévu : la précision constatée est dite quand elle est connue, jamais inventée", async () => {
    const accuracy = {
      status: "ok",
      level: "fair",
      worst: "consumption",
      hours: 14,
      until: 14,
      items: [{ key: "consumption", forecast: 10, measured: 11.6, gap: 1.6, percent: 16, level: "fair" }],
      recalibrated_points: null,
      recalibrated_hour: null,
    };
    serve([WASHER], { "api/history/day": dayReport({ accuracy } as never) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    const label = await screen.findByText("Précision constatée");
    const row = label.closest("div")!;
    expect(row).toHaveTextContent("Moyenne");
    expect(row).not.toHaveTextContent("déjà mesurées"); // le détail attend dans sa fenêtre
    await userEvent.click(within(row).getByRole("button", { name: "Aide : Précision constatée" }));
    expect(within(row).getByRole("tooltip")).toHaveTextContent(/^La plus mauvaise/); // la règle seule, sans chiffre du jour
    await userEvent.click(within(row).getByRole("button", { name: "Précision constatée : Moyenne" }));
    expect(await screen.findByRole("dialog", { name: "Écarts avec la prévision" })).toHaveTextContent(
      /14 h déjà mesurées.*La maison a consommé plus que prévu\..*\+1,6 kWh \(\+16 %\)Mesuré 11,6 Prévu 10,0 kWh/,
    );
  });

  it("Prévu : l'écart déjà mesuré à côté de celui de la fin de journée, chacun avec sa période", async () => {
    const own = (key: string, forecast: number, measured: number, percent: number | null) => ({ key, forecast, measured, percent });
    const accuracy = { status: "ok", level: "good", worst: "production", hours: 11, until: 11, items: [], recalibrated_points: null, recalibrated_hour: null, compared: [own("production", 1.3, 1.1, -8), own("consumption", 5, 5.04, 0.8), own("grid_import", 0.4, 0.44, null)] };
    const line = (key: string, estimated_kwh: number, measured_kwh: number) => ({ key, estimated_kwh, measured_kwh });
    const cards = { ...TODAY.cards, day: [line("production", 5.1, 4.1), line("consumption", 14, 14), line("grid_import", 9, 10), line("soc", 0.6, 0.6)] };
    const day = (more: object) => ({ "api/views/today": { ...TODAY, cards, battery_capacity_kwh: 5 }, "api/history/day": dayReport({ accuracy, ...more } as never) });
    serve([WASHER, SOLAR, BATTERY], day({}));
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByRole("columnheader", { name: "Écart mesuré jusqu'à 11h" })).toBeInTheDocument();
    expect(within(table).getByRole("columnheader", { name: "Écart estimé fin de journée" })).toBeInTheDocument();
    const cells = (name: RegExp) => within(within(table).getByRole("row", { name })).getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells(/^Production solaire/)[2]).toContain("↓ −15 %");
    expect(cells(/^Consommation/)[2]).toContain("Égal"); // 5,0 et 5,0 kWh à l'écran
    expect(cells(/^Acheté au réseau/)[2]).toContain("Minime"); // 0,04 kWh
    expect(cells(/^Batterie en fin de journée/)[2]).toContain("Pas comparé avant la fin de la journée");
    await userEvent.click(within(table).getByRole("button", { name: /15 %/ }));
    expect(within(table).getByText("Jusqu'à 11h : 1,1 kWh au lieu de 1,3 kWh prévus.")).toBeInTheDocument();
    await userEvent.click(within(table).getByRole("button", { name: /Égal/ }));
    expect(within(table).getByText("Jusqu'à 11h : 5,0 kWh, comme prévu.")).toBeInTheDocument();
    expect(within(table).queryByText(/au lieu de/)).toBeNull(); // une bulle à la fois
  });

  it("Prévu : une journée bien prévue le dit, sans chercher d'écart", async () => {
    const good = (key: string, forecast: number, measured: number) => ({ key, forecast, measured, gap: measured - forecast, percent: 2, level: "good", ranges: [], others: null, offset: false });
    const accuracy = {
      status: "ok",
      level: "good",
      worst: "consumption",
      hours: 14,
      until: 14,
      items: [good("consumption", 5, 5.1), good("production", 3, 3.06)],
      missing: [],
      recalibrated_points: null,
      recalibrated_hour: null,
      made_at: "2026-10-01T00:01:00+02:00",
      by_device: true,
      purchase: { forecast: 2, measured: 2.1 },
    };
    serve([WASHER], { "api/history/day": dayReport({ accuracy } as never) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    await userEvent.click(await screen.findByRole("button", { name: "Précision constatée : Bonne" }));
    const dialog = await screen.findByRole("dialog", { name: "Bien prévu jusqu'à 14h" });
    expect(dialog).toHaveTextContent(/Prévision de 0h01, mesures jusqu'à 14h/);
    expect(dialog.querySelector(".nx-gap-story")).toHaveTextContent(/^Jusqu'à 14h, la journée s'est déroulée à peu près comme prévu\.$/);
    expect(dialog).not.toHaveTextContent("Achat au réseau"); // 0,1 kWh d'achat ne se remarque pas
    expect(dialog).toHaveTextContent(/\+0,1 kWh \(\+2 %\)Mesuré 5,1 Prévu 5,0 kWh/);
  });

  it("Prévu : la fenêtre dit quand l'écart s'est creusé et ce que les mesures en disent", async () => {
    const accuracy = {
      status: "ok",
      level: "poor",
      worst: "battery",
      hours: 21,
      until: 23,
      made_at: "2026-12-29T00:01:00+01:00",
      by_device: true,
      purchase: { forecast: 5.54, measured: 12.36 },
      items: [
        {
          key: "battery", forecast: 12, measured: 38, gap: 44, percent: null, level: "poor", final_gap: 26, final_hour: 22, others: null,
          ranges: [
            { start_hour: 2, end_hour: 6, gap_kwh: 3.97, sense: "charged", reasons: [{ code: "grid_charge", kwh: 3.97, planned_kwh: 0, decision: "set" }] },
            { start_hour: 6, end_hour: 9, gap_kwh: -0.885, sense: "discharged", reasons: [] },
          ],
        },
        {
          key: "consumption", forecast: 12.85, measured: 16.1, gap: 3.25, percent: 25.3, level: "poor", others: -0.52,
          ranges: [
            { start_hour: 4, end_hour: 6, gap_kwh: 2.87, reasons: [{ code: "unattributed", kwh: 3.37, total_kwh: 3.95 }] },
            { start_hour: 13, end_hour: 15, gap_kwh: 0.9, reasons: [{ code: "moved", device: "Sèche-linge", kwh: 0.65, planned_kwh: 0, start_hour: 10, end_hour: 12, decision: "asked", at_min: 501 }] },
          ],
        },
        { key: "production", forecast: 5.7, measured: 6.2, gap: 0.5, percent: 8.1, level: "good", offset: true },
      ],
      recalibrated_points: null,
      recalibrated_hour: null,
    };
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ accuracy } as never) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    await userEvent.click(await screen.findByRole("button", { name: "Précision constatée : Faible" }));
    const dialog = await screen.findByRole("dialog", { name: "Écarts avec la prévision" });
    // Ce qui s'est écarté d'abord, sans chiffre, puis l'achat au réseau et chaque grandeur.
    expect(dialog.querySelector(".nx-gap-story")).toHaveTextContent(
      /^La batterie s'est chargée depuis le réseau de 2h à 6h, sans que ce soit prévu\. L'écart de consommation s'est surtout creusé de 4h à 6h\.$/,
    );
    expect(dialog).toHaveTextContent(/Prévision de 0h01, 21 h mesurées jusqu'à 23h/);
    expect(dialog).toHaveTextContent(/décisions prises après cette prévision/);
    // La batterie se lit en % seulement : ni points, ni écart moyen.
    expect(dialog).not.toHaveTextContent(/pts|44/);
    const [purchase, battery, consumption, production] = [...dialog.querySelectorAll<HTMLElement>(".nx-gaps section")];
    expect(purchase).toHaveTextContent(/^Achat au réseau\+6,9 kWhMesuré 12,4 Prévu 5,5 kWh$/);
    expect(battery).toHaveTextContent(/À 22hMesuré 38 % Prévu 12 %/);
    expect(battery).toHaveTextContent(/2h – 6hÉcart \+4,0 kWhCharge depuis le réseau, non prévue\. Cette charge était confirmée\./);
    expect(battery).toHaveTextContent(/6h – 9hÉcart −0,89 kWhDécharge non prévue\./);
    // L'écart d'une plage est celui de la maison, pas d'un appareil.
    expect(consumption).toHaveTextContent(/\+3,2 kWh \(\+25 %\)Mesuré 16,1 Prévu 12,9 kWh/);
    expect(consumption).toHaveTextContent(/4h – 6hMaison \+2,9 kWh3,4 kWh sur 4,0 kWh n'ont pas pu être attribués aux appareils suivis\./);
    expect(consumption).toHaveTextContent(/Sèche-linge : à ces heures au lieu de 10h à 12h\. Vous l'avez demandé à 8h21, après cette prévision\./);
    expect(consumption).toHaveTextContent(/Autres heures mesurées : −0,52 kWh/);
    expect(production).toHaveTextContent(/des écarts contraires se compensent/);
    expect(production.querySelector("ul")).toBeNull();
  });

  it("Prévu : sans fait connu, le soleil se passe de phrase et la maison dit « Cause inconnue »", async () => {
    const range = (start_hour: number, end_hour: number, gap_kwh: number) => ({ start_hour, end_hour, gap_kwh, sense: null, reasons: [] });
    const accuracy = {
      status: "ok", level: "poor", worst: "production", hours: 17, until: 17, made_at: "2026-10-01T00:01:00+02:00", by_device: true, recalibrated_points: null, recalibrated_hour: null,
      items: [
        { key: "production", forecast: 6.1, measured: 4.4, gap: -1.7, percent: -28, level: "poor", others: 0.3, ranges: [range(11, 16, -2)] },
        { key: "consumption", forecast: 8, measured: 9.4, gap: 1.4, percent: 17.5, level: "fair", ranges: [range(8, 9, 0.5)] },
        { key: "battery", forecast: 42, measured: 20, gap: 9, percent: null, level: "fair", final_gap: -22, final_hour: 17, ranges: [{ ...range(2, 4, -1), sense: "discharged_instead", reasons: [{ code: "grid_charge_less", kwh: 0, planned_kwh: 1 }] }, { ...range(12, 16, -1.6), sense: "both_less", reasons: [{ code: "flows", consumption_kwh: 0, production_kwh: 0 }] }] },
      ],
    };
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ accuracy } as never) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    await userEvent.click(await screen.findByRole("button", { name: "Précision constatée : Faible" }));
    const dialog = await screen.findByRole("dialog", { name: "Écarts avec la prévision" });
    expect(dialog.querySelector(".nx-gap-story")).toHaveTextContent(/^Les panneaux ont moins produit, surtout de 11h à 16h\. La maison a consommé plus que prévu\. À 17h, la batterie était moins chargée que prévu\.$/);
    const [sun, house, battery] = [...dialog.querySelectorAll<HTMLElement>(".nx-gaps section")];
    expect(sun).toHaveTextContent(/Mesuré 4,4 Prévu 6,1 kWh11h – 16h−2,0 kWhAutres heures mesurées : \+0,30 kWh$/);
    expect(house).toHaveTextContent(/8h – 9hMaison \+0,50 kWhCause inconnue\.$/);
    expect(battery).toHaveTextContent(/Elle devait se charger et s'est déchargée\. Moins de charge depuis le réseau\./);
    expect(battery).toHaveTextContent(/12h – 16hÉcart −1,6 kWhMoins de charge et plus de décharge\.$/);
  });

  it("Consommation : un petit envoi au réseau se voit sous zéro, une journée sans envoi n'en parle pas", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly told: () => void) {}
        observe() {
          this.told();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    for (const [sent, shown] of [[0.004, true], [0, false]] as const) {
      const hours = Array.from({ length: 24 }, (_, hour) => ({ ...dayReport({}).hours[0], hour, measured: false, consumption_kwh: 0.5, solar_kwh: 0.5, export_kwh: hour >= 9 && hour < 18 ? sent : 0 }));
      serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ hours }) });
      const { unmount } = await open("#/planning");
      await userEvent.click(await screen.findByRole("tab", { name: "Consommation" }));
      const chart = await screen.findByRole("group", { name: "Consommation et échanges réseau" });
      expect(screen.queryByText("Envoi au réseau, sous zéro") !== null).toBe(shown);
      // Une couleur pleine à elle, et jamais moins de 3 px de haut.
      const bars = [...chart.querySelectorAll('rect[fill="var(--nx-stack-sent)"]')];
      expect(bars).toHaveLength(shown ? 9 : 0);
      for (const bar of bars) expect(Number(bar.getAttribute("height"))).toBeGreaterThanOrEqual(3);
      unmount();
    }
  });

  it("Prévu et Bilan écrivent la même énergie pour la journée", async () => {
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": dayReport({ balance: balance({ consumption_kwh: 13.2, production_kwh: 23, import_kwh: 4.1, export_kwh: 4.3 }) }) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    const line = async (name: string) => (await screen.findByRole("rowheader", { name })).closest("tr")!;
    expect(await line("Consommation")).toHaveTextContent("13,2 kWh");
    expect(await line("Production solaire")).toHaveTextContent("23,0 kWh");
  });

  it("Prévu, demain : pas d'heure de maximum pour une batterie qui ne bouge presque pas", async () => {
    const day = WEEK.days.find((item) => item.detail_view === "tomorrow")!.day;
    const hours = (last: number) => Array.from({ length: 24 }, (_, hour) => reportHour(hour, { measured: false, soc_percent: hour < 23 ? 12 : last }));
    for (const [last, shown] of [[11, /^12.%$/], [30, /^30.%.*à 24h$/]] as const) {
      const report = dayReport({ day, when: "future", view: "tomorrow", measured_until: null, hours: hours(last), soc_start_percent: 12, soc_max_percent: Math.max(12, last), soc_max_hour: last > 12 ? 24 : 0 });
      serve([WASHER, BATTERY], { [`api/history/day/${day}`]: report, "api/views/tomorrow": { ...TODAY, kind: "tomorrow", day } });
      await open(`#/planning/${day}`);
      await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
      expect((await screen.findByText("Batterie au plus haut")).nextElementSibling).toHaveTextContent(shown);
      cleanup();
    }
  });

  it("Prévu : trop tôt pour juger, aucun résultat n'est affiché", async () => {
    const accuracy = { status: "too_early", level: null, worst: null, hours: 3, until: 3, items: [], recalibrated_points: null, recalibrated_hour: null };
    serve([WASHER], { "api/history/day": dayReport({ accuracy } as never) });
    await open("#/planning");
    await userEvent.click(await screen.findByRole("tab", { name: "Prévu" }));
    const label = await screen.findByText("Précision constatée");
    const row = label.closest("div")!;
    expect(row).toHaveTextContent("Trop tôt");
    expect(row).not.toHaveTextContent(/Bonne|Moyenne|Faible|Mauvaise/);
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("Cycles : une barre choisit son cycle, les flèches et la liste suivent", async () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly told: () => void) {}
        observe() {
          this.told();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    const cycle = (start: string, minutes: number, values = {}) => ({ start, end: start, minutes, energy_kwh: 1, mean_w: 400, unusual: null, verdict: null, watts: [400, 400], ...values });
    const usual = { cycles: 5, minutes: 150, energy_kwh: 1, mean_w: 400, low_w: [300, 300], high_w: [500, 500] };
    // Deux cycles du même jour, et un cycle au-delà des trente premiers.
    const old = Array.from({ length: 30 }, (_, i) => cycle(`2026-04-${String(30 - i).padStart(2, "0")}T10:00:00+02:00`, 140));
    const cycles = [cycle("2026-06-09T14:45:00+02:00", 151, { split: true }), cycle("2026-06-09T12:00:00+02:00", 152, { split: true }), cycle("2026-06-01T10:00:00+02:00", 320, { unusual: "duration" }), ...old];
    const history = { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [], cycles };
    const calls = serve([WASHER], { "api/history/devices/": history });
    await open("#/home/device/washer/cycles");
    const chart = await screen.findByRole("group", { name: "Durée des 30 derniers cycles" });
    const picker = () => within(document.querySelector(".nx-cycles")! as HTMLElement).getByRole("combobox");
    const chosen = () => [...chart.querySelectorAll("g")].findIndex((item) => item.querySelector(".nx-chosen:not([data-near])"));
    expect(picker()).toHaveValue("2026-06-09T14:45:00+02:00");
    expect(chart.querySelectorAll(".nx-chosen:not([data-near])")).toHaveLength(1);
    // Le total d'une journée à plusieurs cycles est lu une fois ; le reste, jamais relu.
    const reads = () => calls.filter((url) => !url.includes("api/history/day/")).length;
    const before = reads();
    const colors = [...chart.querySelectorAll("g rect:not(.nx-chosen)")].map((item) => item.getAttribute("fill"));
    // Cadre de 600 : la 29e barre est le premier des deux cycles du 9 juin.
    const at = (bar: number) => 44 + ((600 - 44 - 8) * (bar - 0.5)) / 30;
    const tap = (bar: number, pointerType: string) => {
      for (const type of ["pointerDown", "pointerUp"] as const) fireEvent[type](chart, { clientX: at(bar), clientY: 100, pointerType, button: 0 });
    };
    tap(29, "mouse");
    expect(picker()).toHaveValue("2026-06-09T12:00:00+02:00");
    expect(document.querySelector(".nx-cycles")).toHaveTextContent(/Cycle 112h2h32/);
    tap(28, "touch");
    expect(picker()).toHaveValue("2026-06-01T10:00:00+02:00");
    expect(document.querySelector(".nx-cycle-state")).toHaveTextContent(/5h20 de marche, au lieu de 2h30/);
    expect([...chart.querySelectorAll("g rect:not(.nx-chosen)")].map((item) => item.getAttribute("fill"))).toEqual(colors);
    const place = chosen();
    chart.focus();
    await userEvent.keyboard("{ArrowRight}{Enter}");
    expect(picker()).toHaveValue("2026-06-09T12:00:00+02:00");
    expect(chosen()).toBe(place + 1);
    expect(document.querySelector(".nx-cycles")).toHaveTextContent(/les deux charges sont séparées/);
    await userEvent.selectOptions(picker(), "2026-04-01T10:00:00+02:00");
    expect(chart).toHaveAccessibleName("Durée de 3 cycles plus anciens");
    expect(chart.querySelectorAll(".nx-chosen:not([data-near])")).toHaveLength(1);
    expect(reads()).toBe(before);
  });

  describe("Cycles d'une même journée", () => {
    const cycle = (start: string, minutes: number, values = {}) => ({ start, end: new Date(Date.parse(start) + minutes * 60_000).toISOString(), minutes, energy_kwh: 1, mean_w: 400, unusual: null, verdict: null, watts: [400, 300], ...values });
    const usual = { cycles: 5, minutes: 150, energy_kwh: 1.04, mean_w: 407, low_w: [300, 300], high_w: [500, 500] };
    const day = [
      cycle("2026-06-05T18:00:00+02:00", 237, { energy_kwh: 1.52, unusual: "duration" }),
      cycle("2026-06-05T12:45:00+02:00", 165, { energy_kwh: 1.07 }),
      cycle("2026-06-05T10:00:00+02:00", 150, { energy_kwh: 0.96 }),
    ];
    const show = async (cycles: object[], meter: object = {}) => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly told: () => void) {}
          observe() {
            this.told();
          }
          disconnect() {}
        },
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
      serve([WASHER], {
        "api/history/devices/": { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [], cycles },
        "api/history/day/2026-06-05": { day: "2026-06-05", when: "past", devices: [{ key: "washer", name: "Lave-linge", kind: "WashingMachine", ...meter }] },
      });
      await open("#/home/device/washer/cycles");
      await screen.findByRole("group", { name: "Puissance du cycle" });
    };
    const rows = () => screen.getAllByRole("row").slice(1);
    const picker = () => within(document.querySelector(".nx-cycles")! as HTMLElement).getByRole("combobox");
    const curves = () => [...document.querySelectorAll(".nx-cycles .nx-plot g[data-weight]")].map((item) => item.getAttribute("data-weight"));

    it("date et heure de la maison, où que soit le navigateur", async () => {
      setHomeTimeZone("Pacific/Auckland");
      await show([cycle("2026-06-05T00:30:00+12:00", 150), cycle("2026-06-03T23:30:00+12:00", 150)]);
      expect([...picker().querySelectorAll("option")].map((item) => item.textContent)).toEqual(["Ven. 5 juin, 0h30", "Mer. 3 juin, 23h30"]);
    });

    it("un seul : les trois valeurs, sans tableau", async () => {
      await show([cycle("2026-06-05T10:00:00+02:00", 150), cycle("2026-06-04T10:00:00+02:00", 150)]);
      expect(screen.queryByRole("table")).toBeNull();
      expect(document.querySelectorAll(".nx-cycles > .nx-facts > div")).toHaveLength(3);
      expect(curves()).toHaveLength(0);
    });

    it("plusieurs : une ligne chacun dans l'ordre, l'habitude une fois, la consommation hors cycle à part", async () => {
      await show(day, { energy_kwh: 3.7, cycles: 3, cycles_kwh: 3.55 });
      expect(rows().map((row) => row.textContent)).toEqual([
        "Cycle 110h2h300,96 kWh400 W",
        "Cycle 212h452h451,07 kWh400 W",
        "Cycle 3Durée inhabituelle18h3h571,52 kWh400 W",
        "D'habitude—2h301,04 kWh407 W",
      ]);
      expect(document.querySelector(".nx-cycles > .nx-facts")).toBeNull();
      expect(screen.getByText("3 cycles, 3,55 kWh au total")).toBeInTheDocument();
      expect(await screen.findByText("Hors cycle : 0,15 kWh")).toBeInTheDocument();
      expect(document.querySelectorAll(".nx-chosen")).toHaveLength(3);
      expect(document.querySelectorAll(".nx-chosen[data-near]")).toHaveLength(2);
    });

    it("la ligne touchée choisit sa courbe, les autres restent ; flèches et liste suivent", async () => {
      await show(day);
      expect(curves()).toEqual(["light", "light", "strong"]); // la choisie par-dessus
      await userEvent.click(within(rows()[0]).getByText("0,96 kWh"));
      expect(picker()).toHaveValue(day[2].start);
      expect(within(rows()[0]).getByRole("button")).toHaveAttribute("aria-pressed", "true");
      expect(curves()).toHaveLength(3);
      within(rows()[1]).getByRole("button").focus();
      await userEvent.keyboard("{Enter}");
      expect(picker()).toHaveValue(day[1].start);
      await userEvent.selectOptions(picker(), day[0].start);
      expect(rows()[2]).toHaveAttribute("data-chosen");
    });

    it("un compteur qui ne compte pas les mêmes cycles : rien n'est dit hors cycle", async () => {
      await show(day, { energy_kwh: 3.7, cycles: 1, cycles_kwh: 3.6 });
      await waitFor(() => expect(screen.getByText("3 cycles, 3,55 kWh au total")).toBeInTheDocument());
      expect(screen.queryByText(/Hors cycle/)).toBeNull();
    });
  });

  describe("Cycles reconstitués et nombres de cycles", () => {
    const usual = { cycles: 5, minutes: 150, energy_kwh: 1.04, mean_w: 407, low_w: [300, 300], high_w: [500, 500] };
    const cycle = (start: string, minutes: number, values = {}) => ({ start, end: start, minutes, energy_kwh: 1.5, mean_w: 400, unusual: null, verdict: null, watts: [400, 300], ...values });
    const rebuilt = (start: string) => cycle(start, 240, { watts: [], hourly: true });
    const show = async (tab: string, values: object) => {
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(private readonly told: () => void) {}
          observe() {
            this.told();
          }
          disconnect() {}
        },
      );
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
      serve([WASHER], { "api/history/devices/": { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [], cycles: [], ...values } });
      await open(`#/home/device/washer/${tab}`);
    };
    const blocks = () => [...document.querySelector(".nx-cycles")!.children].map((item) => item.getAttribute("class"));

    it("même écran pour un cycle reconstitué : la plage habituelle seule, sans courbe ni jugement", async () => {
      await show("cycles", { cycles: [cycle("2026-06-05T10:00:00+02:00", 150), rebuilt("2026-06-03T10:00:00+02:00")] });
      const chart = await screen.findByRole("group", { name: "Puissance du cycle" });
      const before = blocks();
      expect(chart.querySelectorAll(".nx-line:not([d=''])").length).toBeGreaterThan(0);
      await userEvent.click(screen.getByRole("button", { name: /précédent/i }));
      expect(blocks()).toEqual(before);
      const alone = screen.getByRole("group", { name: "Puissance du cycle" });
      expect(alone.querySelector(".nx-band")).not.toBeNull();
      expect(alone.querySelectorAll(".nx-line")).toHaveLength(0);
      expect(alone).toHaveTextContent("2h30 d'habitude");
      expect(document.querySelector(".nx-cycle-state")).toHaveTextContent("Cycle reconstitué — Courbe réelle indisponible. Le profil habituel est affiché à titre de référence.");
      expect(document.querySelector(".nx-cycles > .nx-facts")).toHaveTextContent(/≈ 4h.*d'habitude 2h30.*1,50 kWh.*d'habitude 1,04 kWh/);
      expect(document.querySelector(".nx-cycle-note")).toHaveTextContent(/Deux cycles enchaînés peuvent n'en faire qu'un/);
      expect(screen.queryByText("Rien d'inhabituel pour ce cycle.")).toBeNull();
      expect(document.querySelector(".nx-cycle-bars")).toHaveTextContent(/Cycle détaillé.*Cycle reconstitué/);
    });

    const pending = { state: "pending", day: "2026-06-10", start: "2026-06-10T10:01:00+02:00", end: "2026-06-10T11:32:00+02:00", minutes: 91, energy_kwh: 0.92 };
    const last = cycle("2026-06-05T10:00:00+02:00", 150);

    it.each(["cycles", "check"])("%s : le cycle qui vient de finir est annoncé, l'ancien ne passe pas pour le dernier", async (tab) => {
      await show(tab, { cycles: [last], latest: pending });
      const line = (await screen.findByText("Cycle du 10 juin — Analyse en attente de finalisation.")).closest("p");
      expect(line).toHaveTextContent("Provisoire : 10h01 – 11h32, 1h31, 0,92 kWh");
      expect(screen.getByRole("group", { name: "Puissance du cycle" })).toBeInTheDocument(); // le précédent reste lisible
      if (tab === "check") expect(screen.getByRole("heading", { name: "Dernier cycle analysé : 5 juin" })).toBeInTheDocument();
    });

    it("en marche, ou parti la veille : rien d'inventé", async () => {
      await show("cycles", { latest: { state: "running", day: "2026-06-09", start: null, end: null, minutes: null, energy_kwh: null } });
      expect((await screen.findByText("Cycle du 9 juin en cours.")).closest("p")).not.toHaveTextContent("Provisoire");
      expect(screen.getByText("Aucun cycle mesuré pour l'instant.")).toBeInTheDocument();
    });

    it("dès qu'il est établi, il prend la place, sauf si l'on consulte un ancien", async () => {
      const older = cycle("2026-06-03T10:00:00+02:00", 150);
      const values: { cycles: object[]; latest: object | null } = { cycles: [last, older], latest: pending };
      const history = { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [] };
      const answer = { ...history, ...values };
      serve([WASHER], { "api/history/devices/": answer });
      await open("#/home/device/washer/cycles");
      await screen.findByText(/Analyse en attente/);
      const picked = () => (within(document.querySelector(".nx-cycles")! as HTMLElement).getByRole("combobox") as HTMLSelectElement).value;
      expect(picked()).toBe(last.start);

      const fresh = cycle("2026-06-10T10:01:00+02:00", 91);
      Object.assign(answer, { cycles: [fresh, last, older], latest: null });
      window.dispatchEvent(new Event(RUN_EVENT));
      await waitFor(() => expect(picked()).toBe(fresh.start));
      expect(screen.queryByText(/Analyse en attente/)).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: /précédent/i }));
      Object.assign(answer, { cycles: [cycle("2026-06-10T14:00:00+02:00", 91), fresh, last, older] });
      window.dispatchEvent(new Event(RUN_EVENT));
      await waitFor(() => expect(document.querySelectorAll(".nx-cycles option")).toHaveLength(4));
      expect(picked()).toBe(last.start);
    });

    describe("cycle en cours", () => {
      const running = { state: "running", day: "2026-06-10", start: "2026-06-10T12:00:00+02:00", end: "2026-06-10T12:40:00+02:00", minutes: 40, energy_kwh: 0.48, mean_w: 720, watts: [700, 740, 720], before_w: 2, unheard_since: null };
      const stopped = { ...running, state: "pending" };
      const alert = { cycle: { ...cycle("2026-06-05T10:00:00+02:00", 320), unusual: "duration" }, usual, seen: null };
      const state = () => document.querySelector(".nx-latest");
      const facts = () => document.querySelector(".nx-check > .nx-facts, .nx-cycles > .nx-facts");
      const picker = () => within(document.querySelector(".nx-cycles")! as HTMLElement).getByRole("combobox") as HTMLSelectElement;

      it("Normal ? : sa courbe, sa dernière mesure, l'habitude ; aucun verdict avant la fin", async () => {
        await show("check", { cycles: [last], latest: running });
        const chart = await screen.findByRole("group", { name: "Puissance du cycle" });
        expect(state()).toHaveTextContent(/^Cycle en cours$/);
        expect(chart.querySelectorAll(".nx-line:not([d=''])")).toHaveLength(2); // clos, puis en cours
        expect(chart.querySelector(".nx-live-label")).toBeNull(); // capteur muet
        expect(chart.querySelector(".nx-band")).not.toBeNull();
        expect([...chart.querySelectorAll(".nx-mark-label")].map((item) => item.textContent)).toEqual(["40 min", "2h30 d'habitude"]);
        expect(facts()).toHaveTextContent(/Durée écoulée.*40 min.*sur 2h30 d'habitude.*Énergie à ce stade.*0,48 kWh.*sur 1,04 kWh d'habitude.*Moyenne à ce stade.*720 W.*d'habitude 407 W/);
        expect(screen.queryByText(/semblable/)).toBeNull();
      });

      it("la courbe s'arrête à la dernière mesure", async () => {
        await show("check", { cycles: [last], latest: running });
        const chart = await screen.findByRole("group", { name: "Puissance du cycle" });
        const numbers = (chart.querySelector(".nx-line-planned:not([d=''])")!.getAttribute("d")!.match(/-?[\d.]+/g) ?? []).map(Number);
        const mark = Number(chart.querySelector(".nx-markline")!.getAttribute("x1"));
        expect(Math.max(...numbers.filter((_, i) => i % 2 === 0))).toBeCloseTo(mark, 0);
      });

      it.each(["check", "cycles"])("%s : la courbe finit sur la puissance que dit l'en-tête", async (tab) => {
        const at = "2026-06-10T10:40:00Z";
        const values = { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [], cycles: [last], latest: running };
        await show(tab, values);
        serve([WASHER], { "api/history/devices/": values, "api/instant": { moment: at, devices: { washer: { power_w: 393, reading: { at } } } } });
        window.dispatchEvent(new Event(RUN_EVENT));
        await waitFor(() => expect(document.querySelector(".nx-live-label")).toHaveTextContent("393 W"));
        expect(screen.getByText(/393 W en ce moment/)).toBeInTheDocument();
        const chart = screen.getByRole("group", { name: "Puissance du cycle" });
        const [x, y] = (chart.querySelector(".nx-line-planned")!.getAttribute("d")!.match(/-?[\d.]+/g) ?? []).map(Number).slice(-2);
        const dot = chart.querySelector(".nx-dot")!;
        expect(Number(dot.getAttribute("cx"))).toBeCloseTo(x, 0);
        expect(Number(dot.getAttribute("cy"))).toBeCloseTo(y, 0);
      });

      it("arrêté : dernière courbe gardée, fin à confirmer ; mesures interrompues dites", async () => {
        await show("check", { cycles: [last], latest: { ...stopped, unheard_since: "2026-06-10T12:42:00+02:00" } });
        await screen.findByRole("group", { name: "Puissance du cycle" });
        expect(state()).toHaveTextContent("Arrêté à 12h40, mesures interrompues depuis 12h42");
        expect(screen.queryByText(/Analyse en attente/)).toBeNull();
      });

      it("un cycle à juger reste à un clic", async () => {
        await show("check", { cycles: [alert.cycle], alert, latest: running });
        await userEvent.click(await screen.findByRole("button", { name: "Cycle du 5 juin à vérifier" }));
        expect(document.querySelector(".nx-judge")).not.toBeNull();
      });

      it("sans profil habituel : la courbe seule", async () => {
        await show("check", { cycles: [], usual: null, latest: running });
        const chart = await screen.findByRole("group", { name: "Puissance du cycle" });
        expect(chart.querySelector(".nx-band")).toBeNull();
        expect(chart.querySelectorAll(".nx-line:not([d=''])")).toHaveLength(2);
        expect(facts()).not.toHaveTextContent("d'habitude");
      });

      it("Cycles : choisi d'emblée, hors de l'histogramme et du total du jour", async () => {
        await show("cycles", { cycles: [cycle("2026-06-10T08:00:00+02:00", 90), cycle("2026-06-10T06:00:00+02:00", 90), last], latest: running });
        await waitFor(() => expect(picker().value).toBe(running.start));
        expect(picker().options).toHaveLength(4);
        const bars = screen.getByRole("group", { name: "Durée des 3 derniers cycles" });
        expect(bars.querySelectorAll(".nx-chosen:not([data-near])")).toHaveLength(0);
        expect(document.querySelectorAll(".nx-day-cycles tbody tr:not(.nx-usual-row)")).toHaveLength(3);
        expect(document.querySelector(".nx-day-sum")).toHaveTextContent("2 cycles, 3,00 kWh au total");
      });

      it("fini : il rejoint l'historique sans doublon ; un ancien consulté n'est pas quitté", async () => {
        const history = { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual, alert: null, days: [], months: [], notes: [], cycles: [last] as object[], latest: running as object | null };
        const live = { latest: running as object | null, last_start: last.start };
        const calls = serve([WASHER], { "api/history/devices/": history, "api/history/devices/washer/latest": live });
        await open("#/home/device/washer/cycles");
        await waitFor(() => expect(picker().value).toBe(running.start));
        await userEvent.click(screen.getByRole("button", { name: /précédent/i }));
        expect(picker().value).toBe(last.start);

        const tick = () => window.dispatchEvent(new Event(RUN_EVENT));
        Object.assign(live, { latest: { ...stopped, minutes: 41 } });
        tick();
        await waitFor(() => expect(calls.filter((url) => url.endsWith("/latest")).length).toBeGreaterThan(1));
        expect(picker().value).toBe(last.start);

        const done = { ...cycle(running.start, 40), energy_kwh: 0.48 };
        Object.assign(live, { latest: null, last_start: done.start });
        Object.assign(history, { cycles: [done, last], latest: null });
        tick();
        await waitFor(() => expect(state()).toBeNull());
        expect([...picker().options].map((item) => item.value)).toEqual([done.start, last.start]);
        expect(picker().value).toBe(last.start);
      });
    });

    it("sans profil habituel, le cadre le dit", async () => {
      await show("cycles", { usual: null, cycles: [rebuilt("2026-06-05T10:00:00+02:00"), rebuilt("2026-06-03T10:00:00+02:00")] });
      expect(await screen.findByText("Pas encore de profil habituel : trop peu de cycles détaillés.")).toBeInTheDocument();
      expect(document.querySelector(".nx-cycle-state")).not.toHaveTextContent(/profil habituel/);
      expect(document.querySelector(".nx-cycles .nx-band")).toBeNull();
    });

    it("journée mêlée : le cycle reconstitué garde son rang, sans courbe", async () => {
      await show("cycles", { cycles: [cycle("2026-06-05T18:00:00+02:00", 150), rebuilt("2026-06-05T10:00:00+02:00")] });
      const chart = await screen.findByRole("group", { name: "Puissance du cycle" });
      expect(chart.querySelectorAll("g[data-weight]")).toHaveLength(1);
      expect(document.querySelector(".nx-cycles > .nx-keys")).toHaveTextContent("Cycle 2");
      expect(document.querySelectorAll(".nx-day-cycles i[data-hollow]")).toHaveLength(1);
    });

    const month = (start: string, cycles: number | null, values = {}) => ({ start, energy_kwh: 10, returned_kwh: null, cost_eur: 1, cycles, hours: 9999, ...values });
    const months = [month("2026-01-01", 4, { cycles_at_least: true }), month("2026-02-01", null), month("2026-03-01", 0), month("2026-04-01", 3), month("2026-05-01", 2, { cycles_since: "2026-05-10" }), month("2026-06-01", 1)];

    it("Mois : énergie et cycles, établis pleins, minimums creux, inconnus laissés vides", async () => {
      await show("months", { months, cycles: [cycle("2026-06-05T10:00:00+02:00", 150)] });
      await userEvent.click(await screen.findByText("Par mois"));
      const chart = await screen.findByRole("group", { name: "Énergie et cycles" });
      const dots = [...chart.querySelectorAll("circle")];
      expect(dots.map((item) => item.hasAttribute("data-least"))).toEqual([true, false, false, true, false]);
      // Chaque point est au milieu de sa colonne, à la hauteur du nombre écrit dans le tableau.
      const bars = [...chart.querySelectorAll("svg g rect")].map((item) => Number(item.getAttribute("x")) + Number(item.getAttribute("width")) / 2);
      expect(dots.map((item) => Math.round(Number(item.getAttribute("cx"))))).toEqual([0, 2, 3, 4, 5].map((i) => Math.round(bars[i])));
      const [y4, y0, y3] = dots.map((item) => Number(item.getAttribute("cy")));
      expect((y0 - y3) / (y0 - y4)).toBeCloseTo(3 / 4);
      expect(screen.getAllByRole("row").slice(-6).map((row) => row.querySelectorAll("td")[1].textContent)).toEqual(["1", expect.stringMatching(/2$/), "3", "0", "inconnus", "≥\u00a04"]);
      chart.focus();
      await userEvent.keyboard("{ArrowRight}");
      expect(chart.querySelector(".nx-reading")).toHaveTextContent(/Janvier 2026.*Énergie.*Cycles ≥ 4.*Coût/);
      await userEvent.keyboard("{ArrowRight}");
      expect(chart.querySelector(".nx-reading")).toHaveTextContent(/Cycles inconnus/);
    });

    it("Mois : la période en cours est nommée, jamais « en cours » ni incomplète ; un mois troué l'est", async () => {
      const first = month("2026-01-01", 5, { cycles_since: "2026-01-01" });
      await show("months", { months: [first, month("2026-02-01", 3)], cycles: [cycle("2026-06-05T10:00:00+02:00", 150)] });
      await userEvent.click(await screen.findByText("Par mois"));
      const rows = screen.getAllByRole("row").slice(1);
      expect(rows.map((row) => /ce mois-ci/.test(row.querySelector("th")!.textContent ?? ""))).toEqual(rows.map((_, i) => i === 0));
      expect(screen.getByRole("table")).not.toHaveTextContent(/en cours/);
      expect(rows.at(-1)).toHaveTextContent(/Janvier 2026.*connus en partie 5/);
      expect(rows.at(-2)).not.toHaveTextContent(/connus/);
      const chart = await screen.findByRole("group", { name: "Énergie et cycles" });
      expect([...chart.querySelectorAll("circle")].map((item) => item.hasAttribute("data-least"))).toEqual([true, false]);
      chart.focus();
      await userEvent.keyboard("{ArrowRight}");
      expect(chart.querySelector(".nx-reading")).toHaveTextContent(/Janvier 2026.*Cycles 5, connus en partie/);
    });

    it("Mois : le jour d'un cycle parti la veille et fini est « aujourd'hui », jamais « en cours »", async () => {
      const day = (start: string, energy_kwh: number, cycles: number | null) => ({ ...month(start, cycles), energy_kwh });
      await show("months", { days: [day("2026-10-16", 1.32, 1), day("2026-10-17", 1.6, null)], latest: null, cycles: [cycle("2026-10-16T22:00:00+02:00", 244)] });
      const table = await screen.findByRole("table");
      expect(within(table).getAllByRole("row")[1]).toHaveTextContent(/17 octobre aujourd'hui.*1,60/);
      expect(table).not.toHaveTextContent(/en cours/);
      const chart = screen.getByRole("group", { name: "Énergie et cycles" });
      chart.focus();
      await userEvent.keyboard("{ArrowRight}".repeat(31));
      expect(chart.querySelector(".nx-reading")).toHaveTextContent(/17 octobre, aujourd'hui.*1,60/);
    });

    it("Mois : aucun nombre connu, ni courbe ni axe", async () => {
      await show("months", { months: months.map((item) => ({ ...item, cycles: null })), cycles: [cycle("2026-06-05T10:00:00+02:00", 150)] });
      await userEvent.click(await screen.findByText("Par mois"));
      expect(await screen.findByRole("group", { name: "Énergie" })).toBeInTheDocument();
      expect(document.querySelector(".nx-dot, .nx-axis-count, [data-count]")).toBeNull();
    });
  });

  it("Cycles : un cycle douteux est dit", async () => {
    const cycle = { start: "2026-06-01T10:00:00+02:00", end: "2026-06-01T15:00:00+02:00", minutes: 300, energy_kwh: 1, mean_w: 400, unusual: null, verdict: null, watts: [400, 400], uncertain: true };
    serve([WASHER], { "api/history/devices/": { key: "washer", name: "Lave-linge", kind: "WashingMachine", behavior: "CycleBehavior", usual: null, alert: null, days: [], months: [], notes: [], cycles: [cycle] } });
    await open("#/home/device/washer/cycles");
    expect(await screen.findByText(/ne compte pas dans vos cycles habituels/)).toBeInTheDocument();
    expect(screen.getByText("À vérifier")).toBeInTheDocument();
  });

  it("Semaine : la frise de Journée, avec énergies, coûts et cycle qui passe minuit", async () => {
    const planned = (start: number, end: number, kwh: number, values = {}) => ({ start_hour: start, end_hour: end, energy_kwh: kwh, action: null, mode: null, carried: false, ...values });
    const line = (device: string, kind: string, bars: unknown[]) => ({ device, kind, planned: bars, actual: [], phase: null, batteries: [], type: null, follows: null });
    const day = WEEK.days.find((item) => item.detail_view === "tomorrow")!.day;
    const rows = [line("Lave-linge", "cycle", [planned(10, 11.6, 0.5)]), line("Chauffe-eau", "cycle", [planned(22, 25, 2.2)]), line("Batterie", "battery", [planned(9, 15, 1.3, { action: "charge" }), planned(15, 20, 1.2, { action: "discharge" })])];
    serve([WASHER, BATTERY], {
      [`api/history/day/${day}`]: dayReport({ day, when: "future", view: "tomorrow", measured_until: null, planned_costs: { "Lave-linge": 0.12, "Chauffe-eau": 0.3 } }),
      "api/views/tomorrow": { ...TODAY, day, timeline: { ...TODAY.timeline, rows, statuses: [] } },
    });
    await open("#/week");
    await userEvent.click((await screen.findByText("Demain")).closest("button")!);
    await waitFor(() => expect(document.querySelectorAll(".nx-week-detail .nx-row")).toHaveLength(3));
    const [washer, heater, battery] = document.querySelectorAll(".nx-week-detail .nx-row");
    expect(washer).toHaveTextContent(/10h à 11h36 · 0,12.€/);
    expect(heater).toHaveTextContent(/22h à 1h.* · 0,30.€ avant minuit/);
    expect(heater.querySelectorAll(".nx-seg[data-over]")).toHaveLength(1);
    expect(battery.querySelectorAll(".nx-seg")).toHaveLength(2);
    expect(document.querySelectorAll('.nx-week-detail .nx-seg:not([data-state="planned"])')).toHaveLength(0);
  });

  describe("Semaine : ce qui quitte le volet du jour", () => {
    const sky = { condition: "sunny", temperature_min: 13, temperature_max: 23, precipitation: null, temperature_unit: "°C", precipitation_unit: "mm", hours: [], now: null };
    const late = { code: "heure_limite_depassee", info: false, text: "Sèche-linge : ne sera pas terminé avant 10h.", short: "Sèche-linge : fin prévue à 18h30." };
    const [first, second, ...others] = WEEK.days;
    const points = WEEK.points.map((point) => ({ ...point, production_kwh: point.hour >= 10 && point.hour < 18 ? 3 : 0 }));
    const announced = [{ device: "Climatisation", icon: "AirConditioner", start_hour: 14, end_hour: 16 }];
    const week = { ...WEEK, points, days: [first, { ...second, weather: "sunny", sky, announced, notices: [late] }, ...others] };
    const tomorrow = { ...TODAY, day: second.day, kind: "tomorrow", notices: [late], weather: { ...TODAY.weather, quality: "sunny", today_gap_percent: 3 } };
    const show = async (devices = [WASHER, SOLAR, BATTERY], values = {}) => {
      serve(devices, {
        "api/views/week": { ...week, ...values },
        "api/views/tomorrow": tomorrow,
        [`api/history/day/${second.day}`]: dayReport({ day: second.day, when: "future", view: "tomorrow", measured_until: null }),
      });
      await open("#/week");
      return (await screen.findByText("Demain")).closest("button")!;
    };

    it("la ligne donne le temps, les heures favorables, l'annonce et l'avertissement en court", async () => {
      const row = await show();
      expect(row).toHaveTextContent(/13–23 °C/);
      expect(row).toHaveTextContent(/Favorable 10h–18h/);
      expect(row.querySelector("[data-told]")).toHaveTextContent("Climatisation : annoncé de 14h à 16h, sans capteur 14h");
      expect(row).toHaveTextContent("fin prévue à 18h30");
      expect(screen.getByText("Annoncé, sans capteur")).toBeInTheDocument();
      await userEvent.click(row);
      const detail = document.querySelector(".nx-week-detail")!;
      // Le volet ne répète pas l'avertissement sur un écran large ; un téléphone le garde entier.
      await waitFor(() => expect(within(detail as HTMLElement).getByText(late.text).closest(".nx-on-phone")).not.toBeNull());
      expect(detail).toHaveTextContent("Soleil favorable de");
      expect(detail).not.toHaveTextContent("3 % de plus");
    });

    it("annonce passée : l'heure que la maison a montrée, non confirmée sinon, et jamais « — »", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${first.day}T12:00:00Z`) }); // avant 4 h, elle est encore à venir
      const heater = { id: "a", device: "Climatisation", icon: "Heater", start_hour: 4, end_hour: 6 };
      const seen = { key: "unmetered:a", devices: ["a"], names: ["Climatisation"], icon: "Heater", planned_hours: {}, cost_eur: 0.4, bars: [{ start_hour: 4, end_hour: 6, energy_kwh: 2.9, planned: false, start_min: 255, end_min: 360 }] };
      const load = async (unmetered_rows: unknown[]) => {
        serve([WASHER, SOLAR, BATTERY], {
          "api/views/week": { ...week, days: [{ ...first, devices: [], announced: [heater] }, ...week.days.slice(1)] },
          [`api/history/day/${first.day}`]: { ...dayReport({ day: first.day, when: "today" }), unmetered_rows },
        });
        await open("#/week");
        return (await screen.findByText("Aujourd'hui", { selector: ".nx-week-sun *" })).closest("button")!;
      };
      const row = await load([seen]);
      await waitFor(() => expect(row.querySelector('[data-told="estimated"]')).toHaveTextContent(/estimé de 4h15 à 6h, sans capteur ≈.4h15/));
      expect(row.querySelectorAll("[data-told]")).toHaveLength(1);
      expect(row).not.toHaveTextContent("Aucun départ");
    });

    it("deux cycles du même appareil : à chacun son état, et l'heure confirmée fait foi", async () => {
      const bar = (cycle: string, start: number, launched = false) => ({ cycle, start_hour: start, end_hour: start + 1, energy_kwh: 0.8, action: null, launched, running: false, waiting: false });
      const actual = { ...bar("Lave-linge", 10), cycle: null };
      const status = (device: string, planned: number, measured: number | null) => ({ device, appliance: "Lave-linge", status: measured ? "on_time" : "planned", planned_start_min: planned, actual_start_min: measured, running: false, waiting: false, ended_min: null });
      const today = {
        ...TODAY,
        day: first.day,
        timeline: { ...TODAY.timeline, statuses: [status("Lave-linge", 590, 600), status("Lave-linge #2", 1200, null)], rows: [{ device: "Lave-linge", kind: "cycle", type: "WashingMachine", planned: [bar("Lave-linge", 10, true), bar("Lave-linge #2", 20)], actual: [actual], phase: null, batteries: [], follows: null }] },
        confirmed_starts: [{ device: "Lave-linge #2", request: null, at_min: 1175 }],
      };
      const devices = [600, 1200].map((start) => ({ device: "Lave-linge", start_min: start, end_min: start + 60 }));
      serve([WASHER, SOLAR, BATTERY], { "api/views/week": { ...week, days: [{ ...first, devices }, ...week.days.slice(1)] }, "api/views/today": today });
      await open("#/week");
      const row = (await screen.findByText("Aujourd'hui", { selector: ".nx-week-sun *" })).closest("button")!;
      await waitFor(() => expect([...row.querySelectorAll("[data-state]")].map((item) => [item.getAttribute("data-state"), item.querySelector("small")!.lastChild!.textContent])).toEqual([["done", "10h"], ["confirmed", "19h35"]]));
    });

    it("Courbes et Tableau : le volet garde l'avertissement, le tableau dit le temps", async () => {
      await userEvent.click(await show());
      await userEvent.click(screen.getByRole("tab", { name: "Tableau" }));
      expect(screen.queryByText("Annoncé, sans capteur")).toBeNull();
      expect(screen.getByRole("rowheader", { name: /13–23 °C.*Favorable 10h–18h/ })).toBeInTheDocument();
      const short = await within(document.querySelector(".nx-week-detail") as HTMLElement).findByText(late.short);
      expect(short.closest(".nx-on-phone")).toBeNull();
    });

    it("sans panneaux ni batterie : ni production, ni heures favorables, ni niveau", async () => {
      const row = await show([WASHER], { solar: false });
      expect(row).toHaveTextContent(/13–23 °C/);
      expect(row).not.toHaveTextContent(/Favorable|kWh|Max\./);
      expect(row.closest("ul")).toHaveAttribute("data-sun", "false");
      expect(screen.getByRole("heading", { name: "Planning de la semaine" })).toBeInTheDocument();
    });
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

  it("Réglages : le menu compte les mêmes problèmes que la fiche État", async () => {
    const watch = (entity: string) => ({ code: "sensor_unavailable", severity: "watch", params: { device: "Lave-linge", role: "PowerConsumed", entity }, target: "home", doc: null });
    serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [watch("sensor.a"), watch("sensor.b")] });
    await open("#/settings/status");
    const menu = await screen.findByRole("button", { name: /^État/ });
    await waitFor(() => expect(menu).toHaveTextContent("2 problèmes à regarder"));
    expect(menu).toHaveAttribute("aria-current", "true");
    await waitFor(() => expect(document.querySelectorAll(".nx-set-page .problem")).toHaveLength(2));
    expect(document.querySelector(".nx-set-page")).not.toHaveTextContent(/tout fonctionne/i);
  });

  const TARIFF = {
    ...TARIFF_TEMPLATES.TimeOfUseTariff,
    bands: [{ start_hour: 22, start_minute: 30, end_hour: 6, end_minute: 30, eur_kwh: 0.2, weekdays: [], months: [] }],
  };
  const withTariff = (tariff: unknown) => ({ "api/configuration": { version: 1, devices: [{ key: "washer", ...settings }], tariff, battery: null, objective: null } });

  it("Contrat : les trois sous-vues modifient la même copie, enregistrée d'un coup", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    const price = await screen.findByRole("textbox", { name: /22h30/ });
    await user.clear(price);
    await user.type(price, "0.18");
    await user.click(screen.getByRole("tab", { name: "Plages horaires" }));
    await user.selectOptions(await screen.findByLabelText("De"), "23");
    await user.click(screen.getByRole("tab", { name: "Autres" }));
    const subscription = await screen.findByRole("textbox", { name: /Abonnement/ });
    await user.clear(subscription);
    await user.type(subscription, "15");
    expect(screen.getByText("Modifications non enregistrées")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enregistrer les réglages" }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    const sent = JSON.parse(String(puts()[0]![1]!.body)) as { tariff: typeof TARIFF & { subscription_eur_month: number } };
    expect(sent.tariff.bands[0]).toMatchObject({ start_hour: 23, start_minute: 30, end_hour: 6, end_minute: 30, eur_kwh: 0.18 });
    expect(sent.tariff.subscription_eur_month).toBe(15);
  });

  const leaving = () => screen.queryByRole("dialog", { name: "Des modifications ne sont pas enregistrées" });
  const puts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PUT");
  const changePrice = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
    const price = await screen.findByRole("textbox", { name: /22h30/ });
    await user.clear(price);
    await user.type(price, value);
  };

  it("Contrat modifié : quitter demande, rester garde la saisie, quitter l'abandonne", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    await changePrice(user, "0,18");
    // D'un onglet à l'autre du même formulaire : ni question ni perte.
    await user.click(screen.getByRole("tab", { name: "Autres" }));
    expect(leaving()).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Tarif" }));
    expect(screen.getByRole("textbox", { name: /22h30/ })).toHaveValue("0,18");

    await user.click(screen.getByRole("link", { name: /Bilan/ }));
    expect(leaving()).toBeInTheDocument();
    expect(window.location.hash).toBe("#/settings/tariff");
    await user.click(screen.getByRole("button", { name: "Rester" }));
    expect(leaving()).toBeNull();
    expect(screen.getByRole("textbox", { name: /22h30/ })).toHaveValue("0,18");

    await user.click(screen.getByRole("button", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: "Quitter sans enregistrer" }));
    await waitFor(() => expect(window.location.hash).toBe("#/settings/notifications"));
    expect(puts()).toHaveLength(0);
    // Plus rien à perdre : la suite ne demande rien.
    await user.click(screen.getByRole("link", { name: /Bilan/ }));
    expect(leaving()).toBeNull();
  });

  it("Contrat modifié : enregistrer puis quitter, en un geste", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    await changePrice(user, "0,18");
    await user.click(screen.getByRole("link", { name: /Bilan/ }));
    await user.click(within(leaving()!).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/report/));
    expect(puts()).toHaveLength(1);
    expect(leaving()).toBeNull();
  });

  it("Contrat : enregistrement refusé, on reste avec sa saisie", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => (init?.method === "PUT" ? Response.json({ detail: "refusé" }, { status: 422 }) : answer(input, init)));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    await changePrice(user, "0,18");
    await user.click(screen.getByRole("link", { name: /Bilan/ }));
    await user.click(within(leaving()!).getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(leaving()).toBeNull());
    expect(window.location.hash).toBe("#/settings/tariff");
    expect(screen.getByRole("textbox", { name: /22h30/ })).toHaveValue("0,18");
  });

  it("Contrat : une valeur remise comme avant n'est pas une modification", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    const reload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    expect(reload()).toBe(true);
    await changePrice(user, "0,18");
    expect(reload()).toBe(false); // l'avertissement du navigateur
    await changePrice(user, "0,2");
    expect(reload()).toBe(true);
    expect(screen.queryByText("Modifications non enregistrées")).toBeNull();
    await user.click(screen.getByRole("link", { name: /Bilan/ }));
    expect(leaving()).toBeNull();
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/report/));
  });

  it("Contrat modifié : le retour du navigateur demande aussi, et l'adresse reste", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF));
    await open("#/settings/tariff");
    const user = userEvent.setup();
    await changePrice(user, "0,18");
    window.location.hash = "#/week";
    await waitFor(() => expect(leaving()).toBeInTheDocument());
    expect(window.location.hash).toBe("#/settings/tariff");
    await user.click(screen.getByRole("button", { name: "Quitter sans enregistrer" }));
    await waitFor(() => expect(window.location.hash).toBe("#/week"));
  });

  it("Règles d'un appareil : trois onglets, et les réglages de l'appareil d'un geste", async () => {
    serve([WASHER, device("tv", "OtherLoad", "Télévision"), SOLAR, BATTERY]);
    await open("#/settings/rules");
    const user = userEvent.setup();
    expect(await screen.findByRole("tab", { name: "Pilotables (1)" })).toHaveAttribute("aria-selected", "true");
    const page = document.querySelector<HTMLElement>(".nx-set-page")!;
    expect(page).not.toHaveTextContent("Télévision");
    await user.click(screen.getByRole("tab", { name: "Suivis (1)" }));
    expect(page).toHaveTextContent("Télévision");
    expect(page).not.toHaveTextContent("Lave-linge");
    await user.click(screen.getByRole("tab", { name: "Production et stockage (2)" }));
    expect(page).toHaveTextContent("Batterie maison");
    await user.click(screen.getByRole("tab", { name: "Pilotables (1)" }));
    await user.click(within(page).getByRole("button", { name: /Lave-linge/ }));
    expect(await screen.findByRole("tab", { name: "Réglages" })).toHaveAttribute("aria-selected", "true");
  });

  it("Appareils : la fiche suit l'onglet", async () => {
    serve([WASHER, device("tv", "OtherLoad", "Télévision")], { "api/history/devices/": { key: "tv", name: "Télévision", kind: "OtherLoad", behavior: null, cycles: [], usual: null, alert: null, days: [], months: [], notes: [] } });
    await open("#/home");
    const user = userEvent.setup();
    const title = () => document.querySelector(".nx-right h2")?.textContent;
    await waitFor(() => expect(title()).toBe("Lave-linge"));
    await user.click(await screen.findByRole("tab", { name: "Suivis" }));
    await waitFor(() => expect(title()).toBe("Télévision"));
    await user.click(screen.getByRole("tab", { name: "Pilotables" }));
    await waitFor(() => expect(title()).toBe("Lave-linge"));
  });

  it("Contrat : pas de plages pour un prix unique, et le choix fait est marqué", async () => {
    serve([WASHER, SOLAR, BATTERY], withTariff(TARIFF_TEMPLATES.SingleTariff));
    await open("#/settings/tariff");
    expect(await screen.findByRole("radio", { name: /Prix unique/ })).toBeChecked();
    expect(screen.queryByRole("tab", { name: "Plages horaires" })).toBeNull();
    await userEvent.setup().click(screen.getByRole("radio", { name: /Heures creuses/ }));
    expect(screen.getByRole("tab", { name: "Plages horaires" })).toBeInTheDocument();
  });

  describe("fraîcheur dans l'en-tête", () => {
    const now = "2026-06-10T12:00:00Z";
    const source = (minutes: number, late = false) => ({ at: new Date(Date.parse(now) - minutes * 60_000).toISOString(), late });
    const fresh = {
      moment: now,
      connected: true,
      instant: source(0.2),
      history: source(5),
      weather: { ...source(20), configured: true },
      plan: { ...source(20), manual: false, failed: false },
    };
    const button = () => document.querySelector<HTMLElement>(".nx-top .nx-sync-button")!;
    const start = async (extra: Record<string, unknown> = {}) => {
      const calls = serve([WASHER, SOLAR, BATTERY], { "api/freshness": { ...fresh, ...extra }, "api/planning/actual": {}, "api/planning/run": { errors: [] } });
      await open();
      const user = userEvent.setup();
      await user.click(button());
      return { calls, user };
    };
    const posts = (calls: string[]) => calls.filter((call) => call.startsWith("POST"));

    it("tout va bien : « Données à jour », et l'heure propre à chaque sorte de données", async () => {
      await start();
      await waitFor(() => expect(button()).toHaveTextContent("Données à jour"));
      expect(button()).toHaveAttribute("data-problem", "false");
      const menu = within(document.querySelector<HTMLElement>(".nx-top .nx-sync-menu")!);
      expect(menu.getByText("il y a 12 s")).toBeInTheDocument();
      for (const name of ["Mesures instantanées", "Mesures historiques", "Prévisions météo", "Calcul automatique"]) expect(menu.getByText(name)).toBeInTheDocument();
      expect(menu.getByText(/rien n'est envoyé à Home Assistant/)).toBeInTheDocument();
    });

    it.each([
      ["Mesures anciennes", { instant: source(20, true) }],
      ["Home Assistant déconnecté", { instant: source(20, true), connected: false }],
      ["Planning en retard", { plan: { ...source(180, true), manual: false, failed: false } }],
      ["Planning non recalculé", { plan: { ...source(180, true), manual: false, failed: true } }],
      ["Prévisions météo anciennes", { weather: { ...source(300, true), configured: true } }],
      ["Historique en retard", { history: source(60, true) }],
    ])("%s : jamais « à jour »", async (text, extra) => {
      await start(extra);
      await waitFor(() => expect(button()).toHaveTextContent(text));
      expect(button()).toHaveAttribute("data-problem", "true");
    });

    it("Rafraîchir ne recalcule pas le planning, et un double clic ne part qu'une fois", async () => {
      const { calls } = await start();
      const refresh = screen.getByRole("button", { name: "Rafraîchir les données" });
      fireEvent.click(refresh);
      fireEvent.click(refresh);
      await waitFor(() => expect(screen.getByText("Données rafraîchies.")).toBeInTheDocument());
      expect(posts(calls)).toEqual(["POST api/planning/actual"]);
    });

    it("relu sans mesure récente : le dit, au lieu de « rafraîchies »", async () => {
      const { user } = await start({ instant: source(20, true) });
      await user.click(screen.getByRole("button", { name: "Rafraîchir les données" }));
      expect(await screen.findByText(/n'a pas envoyé de mesure récente/)).toBeInTheDocument();
    });

    it("Recalculer est une autre action", async () => {
      const { calls, user } = await start();
      await user.click(screen.getByRole("button", { name: "Recalculer le planning" }));
      expect(await screen.findByText("Planning recalculé.")).toBeInTheDocument();
      expect(posts(calls)).toEqual(["POST api/planning/run"]);
    });

    it("l'avancement se lit dans le bouton, et dans l'en-tête seulement une fois la fenêtre fermée", async () => {
      const { user } = await start();
      const real = globalThis.fetch;
      let answer = () => {};
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
        init?.method === "POST" ? new Promise<Response>((resolve) => (answer = () => resolve(new Response(JSON.stringify({ errors: [] }))))) : real(url, init),
      );
      await user.click(screen.getByRole("button", { name: "Recalculer le planning" }));
      const running = screen.getByRole("button", { name: "Calcul…" });
      expect(running).toHaveFocus(); // grisé, mais le clavier garde sa place
      expect(running).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("button", { name: "Rafraîchir les données" })).toHaveAttribute("aria-disabled", "true");
      expect(button()).toHaveTextContent("Données à jour");
      await user.click(button());
      expect(button()).toHaveTextContent("Calcul du planning…");
      await user.click(button());
      answer();
      expect(await screen.findByRole("button", { name: "Recalculé" })).toBeInTheDocument();
      expect(document.querySelector(".nx-sync-result")).toBeNull(); // rien ne s'ajoute à la fenêtre
    });

    it("un calcul lancé ailleurs se voit dans l'en-tête, puis l'écran se relit", async () => {
      const progress = { state: "idle", runs: 4 };
      const calls = serve([WASHER, SOLAR, BATTERY], { "api/freshness": fresh, "api/planning/progress": progress });
      await open();
      await waitFor(() => expect(button()).toHaveTextContent("Données à jour"));
      Object.assign(progress, { state: "running" });
      await waitFor(() => expect(button()).toHaveTextContent("Calcul du planning…"), { timeout: 4000 });
      expect(button()).toHaveAttribute("data-problem", "false");
      const reads = () => calls.filter((call) => call.includes("api/views/today")).length;
      const before = reads();
      Object.assign(progress, { state: "idle", runs: 5 });
      await waitFor(() => expect(button()).toHaveTextContent("Données à jour"), { timeout: 4000 });
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
    }, 12_000);

    it("un échec s'explique sous son groupe, et le retard s'écrit", async () => {
      const { user } = await start({ plan: { ...source(180, true), manual: false, failed: false } });
      const plan = within(await screen.findByRole("region", { name: "Planning" }));
      expect(await plan.findByText("En retard")).toBeInTheDocument();
      expect(plan.getByText("Calcul automatique")).toBeInTheDocument();
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (init?.method === "POST" ? Promise.resolve(new Response(null, { status: 500 })) : real(url, init)));
      await user.click(plan.getByRole("button", { name: "Recalculer le planning" }));
      expect(await plan.findByRole("alert")).toHaveTextContent(/n'a pas pu être recalculé/);
      expect(plan.getByRole("button", { name: "Recalculer le planning" })).toHaveAttribute("aria-disabled", "false");
    });
  });

  it("un problème à surveiller se compte sur Réglages, et le menu ne dit pas que tout fonctionne", async () => {
    const problem = (severity: string, setup = false) => ({ code: "disk_low", severity, params: {}, target: null, doc: null, setup });
    serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [problem("watch")] });
    const { unmount } = await open();
    expect(await screen.findByTitle("1 problème à regarder")).toHaveTextContent("1");
    await userEvent.setup().click(document.querySelector(".nx-top .nx-sync-button")!);
    expect(screen.getByRole("button", { name: "1 problème à regarder" })).toBeInTheDocument();
    expect(screen.queryByText("Tout fonctionne")).toBeNull();
    unmount();
    // Les étapes de la mise en route ne sont pas des problèmes.
    serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [problem("blocking", true)] });
    await open();
    expect(document.querySelector('a[data-section="settings"] b')).toBeNull();
  });

  describe("anomalies : rien sous Maintenant", () => {
    const problem = (code: string, severity: string) => ({ code, severity, params: {}, target: null, doc: null });
    const notices = () => document.querySelectorAll(".nx-now > .nx-day-notice, .nx-now > .nx-day-notices");
    const badge = () => document.querySelector('a[data-section="settings"] b');

    it("aucune : ni ligne ni pastille", async () => {
      serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [], "api/views/today": { ...TODAY, notices: [] } });
      await open();
      expect(notices()).toHaveLength(0);
      expect(badge()).toBeNull();
    });

    it("mineures : la pastille seule, et elle mène à l'État", async () => {
      serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [problem("disk_low", "watch"), problem("no_statistics", "degraded")], "api/views/today": { ...TODAY, notices: [] } });
      await open();
      await waitFor(() => expect(badge()).toHaveTextContent("2"));
      expect(notices()).toHaveLength(0);
      expect(screen.queryByText("À vérifier")).toBeNull();
      await userEvent.setup().click(document.querySelector('a[data-section="settings"]')!);
      await waitFor(() => expect(document.querySelectorAll(".nx-set-page .problem")).toHaveLength(2));
    });

    it("critique, avec un avertissement du plan : la pastille seule, la cause est dans l'État", async () => {
      const warning = { code: "x", info: false, text: "Prévision solaire incomplète" };
      serve([WASHER, SOLAR, BATTERY], { "api/diagnostic/problems": [problem("no_forecast", "blocking"), problem("disk_low", "watch")], "api/views/today": { ...TODAY, notices: [warning] } });
      await open();
      await waitFor(() => expect(badge()).toHaveAttribute("data-level", "blocking"));
      expect(notices()).toHaveLength(0);
      expect(screen.queryByText("Aucune prévision solaire : pas de plan possible.")).toBeNull();
      expect(screen.queryByText("Prévision solaire incomplète")).toBeNull();
      await userEvent.setup().click(document.querySelector('a[data-section="settings"]')!);
      expect(await screen.findByText("Aucune prévision solaire : pas de plan possible.")).toBeInTheDocument();
    });
  });

  describe("une consommation à identifier", () => {
    const suggestion = { start: 19, end: 21, days: 12, measured_days: 28, energy_kwh: 0.8, mean_w: 510 };
    const waiting = { "api/unmetered": { devices: [], suggestion, similar: null, dismissed: [] } };
    const link = () => document.querySelector<HTMLElement>('nav a[data-section="devices"]')!;

    it("signalée depuis le Planning ; son repère mène à la question, et reste sans réponse", async () => {
      serve([WASHER], waiting);
      await open();
      await waitFor(() => expect(link().querySelector("b")).toHaveAttribute("title", "Une consommation qui revient attend d'être identifiée"));
      const user = userEvent.setup();
      await user.click(link());
      expect(await screen.findByRole("tab", { name: /^Sans capteur/ })).toHaveAttribute("aria-selected", "true");
      expect(await screen.findByRole("button", { name: "Ignorer" })).toBeInTheDocument();
      await user.click(screen.getByRole("tab", { name: /Pilotables/ }));
      expect(screen.getByRole("tab", { name: /Sans capteur.*attend d'être identifiée/ })).toBeInTheDocument();
      // Partir sans répondre ne l'efface pas.
      await user.click(document.querySelector<HTMLElement>('nav a[data-section="planning"]')!);
      expect(link().querySelector("b")).not.toBeNull();
    });

    const strong = { cycle: { start: "2026-06-02T10:00:00+02:00", unusual: "power_high" }, usual: {}, seen: null };
    const listed = (key: string, alert: object | null) => energy(key, key === "tv" ? "Télévision" : "Lave-linge", 1, { alert: alert as never });

    const types = { "api/home/natures": { proposals: [{ key: "tv", nature: "Television" }, { key: "fridge", nature: "Refrigerator" }], others: 0 } };

    it("types proposés : leur nombre, dans la couleur normale", async () => {
      serve([WASHER], types);
      await open();
      await waitFor(() => expect(link().querySelector("b")).toHaveTextContent("2"));
      expect(link().querySelector("b")).not.toHaveAttribute("data-level");
      expect(link().querySelector("b")).toHaveAttribute("title", "Types proposés pour 2 appareils");
    });

    it("types proposés et appareil à vérifier : lui seul est compté", async () => {
      serve([WASHER], { ...types, "api/history/devices": [listed("washer", strong)] });
      await open();
      await waitFor(() => expect(link().querySelector("b")).toHaveAttribute("data-level", "alert"));
      expect(link().querySelector("b")).toHaveTextContent("1");
      expect(link().querySelector("b")).toHaveAttribute("title", "1 appareil à vérifier");
    });

    it("la pastille additionne celles des onglets, dans la couleur de la plus grave", async () => {
      serve([WASHER, device("tv", "OtherLoad", "Télévision")], { ...waiting, "api/history/devices": [listed("washer", strong), listed("tv", strong)] });
      await open();
      await waitFor(() => expect(link().querySelector("b")).toHaveTextContent("3"));
      expect(link().querySelector("b")).toHaveAttribute("data-level", "alert");
      expect(link().querySelector("b")).toHaveAttribute("title", expect.stringMatching(/^2 appareils à vérifier, .*attend d'être identifiée$/));
      await userEvent.setup().click(link());
      expect(await screen.findByRole("tab", { name: /^Pilotables 1 appareil à vérifier$/ })).toHaveAttribute("aria-selected", "true");
      expect(screen.getByRole("tab", { name: /^Suivis 1 appareil à vérifier$/ })).toBeInTheDocument();
      const mark = screen.getByRole("tab", { name: /^Sans capteur .*attend d'être identifiée$/ }).querySelector("b");
      expect(mark).not.toHaveAttribute("data-level");
      expect(document.querySelector(".nx-card[data-alert]")).toHaveTextContent(/Lave-linge.*Puissance inhabituelle/);
      await userEvent.setup().click(screen.getByRole("tab", { name: /^Suivis/ }));
      expect(await screen.findByText("Puissance inhabituelle")).toBeInTheDocument();
    });

    it("un écart semblable à un cas jugé normal ne compte pas", async () => {
      serve([WASHER], { "api/history/devices": [listed("washer", { ...strong, known: true })] });
      await open("#/home");
      expect(await screen.findByRole("tab", { name: "Pilotables" })).toBeInTheDocument();
      expect(link().querySelector("b")).toBeNull();
      expect(document.querySelector(".nx-card[data-alert]")).toBeNull();
    });

    it("à vérifier parmi les suivis seulement : leur onglet s'ouvre, l'appareil en tête", async () => {
      serve([WASHER, device("lamp", "OtherLoad", "Lampe"), device("tv", "OtherLoad", "Télévision")], {
        "api/history/devices": [listed("washer", null), energy("lamp", "Lampe", 9), listed("tv", strong)],
      });
      await open();
      await waitFor(() => expect(link().querySelector("b")).toHaveTextContent("1"));
      await userEvent.setup().click(link());
      expect(await screen.findByRole("tab", { name: /^Suivis/ })).toHaveAttribute("aria-selected", "true");
      await waitFor(() => expect(document.querySelector(".nx-energy-list li")).toHaveTextContent("Télévision"));
      expect(document.querySelector(".nx-energy-list li")).toHaveAttribute("data-alert");
    });
  });

  it("serveur sans réponse : l'écran le dit, sans valeur", async () => {
    serve([WASHER, SOLAR, BATTERY], { "api/history/day": undefined });
    await open("#/planning/2026-06-02");
    expect(screen.queryByText(/0,00 €/)).toBeNull();
  });

  it("Piscine de Maintenant : seulement avec une filtration, sa vitesse au survol et sa fiche au clic", async () => {
    serve([WASHER, SOLAR]);
    await open("#/today");
    await waitFor(() => expect(document.querySelector(".nx-moment > img")).not.toBeNull());
    expect(document.querySelector(".nx-pool")).toBeNull();
    expect(document.querySelector(".nx-moment")).not.toHaveAttribute("data-pool");
    cleanup();

    const pump = device("pump", "PoolPump", "Filtration");
    const speeds = [{ name: "Silence", kw: 0.13 }, { name: "Éco", kw: 0.415 }];
    serve([WASHER, SOLAR, pump], {
      "api/instant": { moment: "2026-10-14T14:30:00+02:00", devices: { pump: { power_w: 415, reading: { at: "2026-10-14T14:29:58+02:00" } } } },
      "api/configuration": { version: 1, tariff: null, battery: null, objective: null, devices: [{ key: "pump", behavior: "RuntimeBehavior", automation: "RecommendAutomation", planned: true, default: false, runtime: { speeds, minimum_hours: { summer: 2, mid_season: 1, winter: 0 }, skip_days: { summer: 1, mid_season: 2, winter: 365 }, max_starts: 2 } }] },
    });
    await open("#/today");
    const pool = await screen.findByLabelText("Filtration : 415 W, Éco");
    expect(document.querySelector(".nx-moment")).toHaveAttribute("data-pool");
    await userEvent.hover(pool);
    expect(document.querySelector(".nx-pool-reading")).toHaveTextContent("Filtration415 W, Éco");
    await userEvent.setup().click(pool);
    const right = screen.getByRole("region", { name: "Détail" });
    expect(await within(right).findByRole("heading", { name: "Filtration" })).toBeInTheDocument();
    expect(window.location.hash).toBe("#/today");
  });

  describe("Batteries de Maintenant", () => {
    const at = "2026-10-14T14:30:00+02:00";
    const some = (count: number) => Array.from({ length: count }, (_, index) => device(`b${index + 1}`, "Battery", `Batterie ${index + 1}`));
    const levels = (values: (number | null)[]) => ({
      "api/instant": { moment: at, batteries: values.map((soc, index) => ({ key: `b${index + 1}`, ...(soc === null ? {} : { soc_percent: soc }) })) },
    });
    const all = (selector: string) => document.querySelectorAll(selector);

    it("sans batterie, aucun boîtier", async () => {
      serve([WASHER, SOLAR]);
      await open("#/today");
      await waitFor(() => expect(document.querySelector(".nx-moment > img")).not.toBeNull());
      expect(document.querySelector(".nx-batteries")).toBeNull();
    });

    it("une jauge par batterie, barrée sans relevé, pas à 0 % ; les niveaux au survol et la fiche au clic", async () => {
      serve([WASHER, ...some(3)], levels([62, null, 0]));
      await open("#/today");
      const group = await screen.findByLabelText(/^Batterie 1 : 62 %, puissance non mesurée, Batterie 2 : aucun relevé, Batterie 3 : 0 %, puissance non mesurée$/);
      expect(all(".nx-battery-box")).toHaveLength(3);
      expect(all(".nx-battery-level")).toHaveLength(2);
      expect(all(".nx-battery-level")[1]).toHaveAttribute("height", "0");
      expect([...all(".nx-battery-level")].map((level) => level.getAttribute("data-charge"))).toEqual(["medium", "low"]);
      expect(all(".nx-battery-unread")).toHaveLength(1);
      await userEvent.hover(group);
      expect(document.querySelector(".nx-batteries-reading")).toHaveTextContent(/Batterie 162 %, puissance non mesurée/);
      await userEvent.setup().click(group);
      const right = screen.getByRole("region", { name: "Détail" });
      expect(await within(right).findByRole("heading", { name: "Batteries" })).toBeInTheDocument();
      expect(window.location.hash).toBe("#/today");
    });

    it("pas encore lue, ni fenêtre vide ni jauge ; un relevé ancien est dit, pour la seule batterie concernée", async () => {
      forgetInstant();
      serve([WASHER, ...some(2)], {
        "api/instant": { moment: at, batteries: [{ key: "b1", soc_percent: 62, power_w: 800, reading: { at: "2026-10-14T13:00:00+02:00", old: true } }, { key: "b2", soc_percent: 35, power_w: 0, reading: { at } }] },
      });
      const real = globalThis.fetch;
      let answer = () => {};
      vi.stubGlobal("fetch", (url: string, init?: RequestInit) => (String(url).includes("api/instant") ? new Promise<Response>((resolve) => (answer = () => resolve(real(url, init)))) : real(url, init)));
      await open("#/today");
      await waitFor(() => expect(all(".nx-battery-box")).toHaveLength(2));
      expect(all(".nx-battery-window, .nx-battery-level, .nx-battery-unread")).toHaveLength(0);
      answer();
      expect(await screen.findByLabelText(/^Batterie 1 : 62 %, relevé de 13h, Batterie 2 : 35 %, au repos$/)).toBeInTheDocument();
      expect(all(".nx-battery-window")).toHaveLength(2);
      // Sa puissance est ancienne, pas forcément son niveau : il garde sa couleur.
      expect([...all(".nx-battery-level")].map((level) => level.getAttribute("data-charge"))).toEqual(["medium", "medium"]);
      expect(all(".nx-battery-clock")).toHaveLength(1);
      expect(all(".nx-battery-idle")).toHaveLength(1);
      expect([...all(".nx-battery-halo")].map((halo) => halo.getAttribute("data-way"))).toEqual(["idle"]);
    });

    it("dit ce que fait chaque batterie : charge, décharge, repos, ou rien si personne ne le mesure", async () => {
      forgetInstant();
      const reading = { at };
      serve([WASHER, ...some(4)], {
        "api/instant": {
          moment: at,
          batteries: [{ key: "b1", soc_percent: 15, power_w: 1200, reading }, { key: "b2", soc_percent: 55, power_w: -800, reading }, { key: "b3", soc_percent: 100, power_w: 20, reading }, { key: "b4", soc_percent: 80 }],
        },
      });
      await open("#/today");
      expect(await screen.findByLabelText(/^Batterie 1 : 15 %, charge, 1,2 kW, Batterie 2 : 55 %, fournit 800 W, Batterie 3 : 100 %, pleine, au repos, Batterie 4 : 80 %, puissance non mesurée$/)).toBeInTheDocument();
      expect([...all(".nx-battery-way")].map((way) => way.getAttribute("data-way"))).toEqual(["charging", "discharging"]);
      // La lumière : qui monte, qui descend, tout autour au repos ; aucune quand la puissance n'est pas mesurée.
      expect([...all(".nx-battery-halo")].map((halo) => halo.getAttribute("data-way"))).toEqual(["charging", "discharging", "idle"]);
      expect(all(".nx-battery-halo rect")).toHaveLength(1);
      expect(all(".nx-battery-lamp")).toHaveLength(2);
      expect(all(".nx-battery-idle")).toHaveLength(1);
      expect(all(".nx-battery-clock")).toHaveLength(0);
    });

    it("sans niveau, sa puissance reste dite ; sans rien de récent dans la maison, le niveau perd sa couleur", async () => {
      forgetInstant();
      serve([WASHER, ...some(2)], { "api/instant": { moment: at, batteries: [{ key: "b1", power_w: 1200, reading: { at } }, { key: "b2" }] } });
      const first = await open("#/today");
      expect(await screen.findByLabelText(/^Batterie 1 : charge, 1,2 kW, Batterie 2 : aucun relevé$/)).toBeInTheDocument();
      expect(all(".nx-battery-unread")).toHaveLength(2);
      expect(all(".nx-battery-lamp")).toHaveLength(1);
      expect(all('.nx-battery-halo[data-way="charging"]')).toHaveLength(1);
      first.unmount();

      forgetInstant();
      serve([WASHER, ...some(1)], { "api/instant": { moment: at, last_at: "2026-10-14T11:00:00+02:00", batteries: [{ key: "b1", soc_percent: 62 }] } });
      await open("#/today");
      expect(await screen.findByLabelText(/^Batterie 1 : 62 %, aucun relevé depuis 11h$/)).toBeInTheDocument();
      expect(all('.nx-battery-level[data-charge="old"]')).toHaveLength(1);
      expect(all(".nx-battery-halo")).toHaveLength(0);
      expect(all(".nx-battery-clock")).toHaveLength(1);
    });

    it("au-delà de quatre : quatre boîtiers, le nombre dans l'angle et tous les niveaux dits", async () => {
      serve(some(6), levels([10, 20, 30, 40, 50, 60]));
      await open("#/today");
      expect(await screen.findByLabelText(/Batterie 6 : 60 %, puissance non mesurée$/)).toBeInTheDocument();
      expect(all(".nx-battery-box")).toHaveLength(4);
      expect(screen.getByText("6 batteries")).toBeInTheDocument();
    });
  });
});
