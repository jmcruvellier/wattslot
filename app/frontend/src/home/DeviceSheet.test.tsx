// Fiche d'un appareil de Ma maison : réglages, capteurs, nom et type au même endroit (refonte de
// Ma maison, 2/2), appareils proposés par HA, retrait, recherche.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { Configuration } from "./configuration";
import HomeScreen from "./HomeScreen";
import type { DeviceProposal, EntityChoice, HomeModel, Role } from "./types";

const ENERGY_ROLES: Role[] = [
  "EnergyProduced",
  "EnergyImported",
  "EnergyExported",
  "EnergyCharged",
  "EnergyDischarged",
  "EnergyConsumed",
];
const POWER_ROLES: Role[] = ["PowerProduced", "PowerConsumed"];

const sensor = (entity_id: string, role: "EnergyConsumed" | "PowerConsumed" | "EnergyImported") => ({
  entity_id,
  role,
  name: null,
  unit: "kWh",
  resets_daily: false,
  excluded: false,
  issues: [],
});

// Capteurs de HA proposés au choix pour remplacer celui d'un appareil suivi.
const ENTITY = (entity_id: string, roles: Role[], name: string | null = null, resets_daily = false): EntityChoice => ({
  entity_id,
  name,
  unit: roles === POWER_ROLES ? "W" : "kWh",
  roles,
  resets_daily,
});

const ENTITIES: EntityChoice[] = [
  ENTITY("sensor.washer_energy", ENERGY_ROLES, "Lave-linge"),
  ENTITY("sensor.new_plug_energy", ENERGY_ROLES, "Prise du garage"),
  ENTITY("sensor.new_plug_daily_energy", ENERGY_ROLES, "Prise du garage, du jour", true),
  ENTITY("sensor.washer_power", POWER_ROLES),
  ENTITY("sensor.new_plug_power", POWER_ROLES, "Prise du garage"),
];

const PROPOSALS: DeviceProposal[] = [
  {
    key: "washer",
    kind: "WashingMachine",
    name: "Lave-linge",
    capacity_kwh: null,
    issues: [],
    sensors: [sensor("sensor.washer_energy", "EnergyConsumed"), sensor("sensor.washer_power", "PowerConsumed")],
  },
  {
    key: "grid",
    kind: "GridConnection",
    name: "Réseau",
    capacity_kwh: null,
    issues: [],
    sensors: [
      sensor("sensor.linky_hc", "EnergyImported"),
      { ...sensor("sensor.subscription_cost", "EnergyImported"), issues: [{ code: "not_energy_unit", params: { entity: "sensor.subscription_cost", unit: "EUR" } }] },
    ],
  },
  { key: "dryer", kind: "Dryer", name: "Sèche-linge", capacity_kwh: null, issues: [], sensors: [sensor("sensor.dryer_energy", "EnergyConsumed")] },
];

// Maison enregistrée : le lave-linge et le réseau ; le sèche-linge est seulement proposé.
const HOME: HomeModel = {
  devices: [
    {
      key: "washer",
      kind: "WashingMachine",
      name: "Lave-linge",
      capacity_kwh: null,
      sensors: [
        { entity_id: "sensor.washer_energy", role: "EnergyConsumed", resets_daily: false },
        { entity_id: "sensor.washer_power", role: "PowerConsumed", resets_daily: false },
      ],
    },
    {
      key: "grid",
      kind: "GridConnection",
      name: "Réseau",
      capacity_kwh: null,
      sensors: [
        { entity_id: "sensor.linky_hc", role: "EnergyImported", resets_daily: false },
        { entity_id: "sensor.subscription_cost", role: "EnergyImported", resets_daily: false },
      ],
    },
  ],
};

const CONFIGURATION: Configuration = {
  version: 1,
  devices: [
    { key: "washer", behavior: "CycleBehavior", automation: "RecommendAutomation", planned: true, default: true },
    { key: "grid", behavior: "GridBehavior", automation: "InformAutomation", planned: true, default: true },
  ],
  tariff: null,
};

type Sent = { url: string; body: unknown };

function mockApi(home: HomeModel = HOME, entities: EntityChoice[] | null = ENTITIES) {
  const sent: Sent[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as unknown;
      sent.push({ url, body });
      return Response.json(body);
    }
    if (url === "api/home") return Response.json(home);
    if (url === "api/configuration") return Response.json(CONFIGURATION);
    if (url === "api/home/entities") {
      return entities ? Response.json(entities) : new Response(null, { status: 503 });
    }
    if (url.startsWith("api/home/proposals")) return Response.json({ energy_dashboard: true, devices: PROPOSALS });
    if (url === "api/home/types") return Response.json({ parents: [], types: [], library: [] });
    return new Response(null, { status: 404 });
  });
  return sent;
}

function renderHome() {
  return render(
    <I18nProvider>
      <HomeScreen page="main" onNavigate={vi.fn()} />
    </I18nProvider>,
  );
}

async function openDevices() {
  await userEvent.click(await screen.findByRole("tab", { name: "Appareils" }));
}

describe("fiche d'un appareil", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renomme un appareil et retire un capteur, dans la même fiche que ses réglages", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    expect(within(sheet).getByLabelText("Comportement")).toHaveValue("CycleBehavior");
    const details = within(sheet).getByText("Capteurs, nom et type").closest("details")!;
    expect(details.open).toBe(false); // rien à vérifier : replié

    await userEvent.click(within(sheet).getByText("Capteurs, nom et type"));
    const name = within(details).getByLabelText("Nom");
    await userEvent.clear(name);
    await userEvent.type(name, "Lave-linge du garage");
    await userEvent.click(within(details).getByLabelText("Retenir sensor.washer_power"));
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeInTheDocument();
    expect(sent.map((s) => s.url)).toEqual(["api/home"]); // réglages inchangés : la maison seule
    const washer = (sent[0].body as HomeModel).devices.find((d) => d.key === "washer")!;
    expect(washer.name).toBe("Lave-linge du garage");
    expect(washer.sensors.map((s) => s.entity_id)).toEqual(["sensor.washer_energy"]);
  });

  it("remplace le capteur d'un appareil par un autre capteur de Home Assistant du même rôle", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    const details = within(sheet).getByText("Capteurs, nom et type").closest("details")!;
    await userEvent.click(within(sheet).getByText("Capteurs, nom et type"));
    const energy = within(details).getByLabelText("Choisir le capteur Énergie consommée") as HTMLSelectElement;
    expect(energy).toHaveValue("sensor.washer_energy");
    // l'unité se lit à droite de la liste, sur sa ligne, pas dessous
    expect(energy.parentElement?.textContent).toContain("(kWh)");
    // seuls les capteurs d'énergie sont proposés ; le capteur actuel reste en tête s'il a disparu de HA
    expect(Array.from(energy.options).map((option) => option.value)).toEqual([
      "sensor.washer_energy",
      "sensor.new_plug_energy",
      "sensor.new_plug_daily_energy",
    ]);
    const power = within(details).getByLabelText("Choisir le capteur Puissance consommée") as HTMLSelectElement;
    expect(Array.from(power.options).map((option) => option.value)).toEqual([
      "sensor.washer_power",
      "sensor.new_plug_power",
    ]);
    await userEvent.selectOptions(energy, "sensor.new_plug_daily_energy");
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    await screen.findByText("Réglages enregistrés.");
    expect(sent.map((s) => s.url)).toEqual(["api/home"]);
    const washer = (sent[0].body as HomeModel).devices.find((d) => d.key === "washer")!;
    expect(washer.sensors).toContainEqual({
      entity_id: "sensor.new_plug_daily_energy",
      role: "EnergyConsumed",
      resets_daily: true, // lu dans HA, le capteur choisi se remet à zéro chaque jour
    });
  });

  it("laisse le capteur actuel écrit, sans possibilité de le changer, quand HA n'est pas connecté", async () => {
    mockApi(HOME, null);
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    const details = within(sheet).getByText("Capteurs, nom et type").closest("details")!;
    await userEvent.click(within(sheet).getByText("Capteurs, nom et type"));
    expect(within(details).getByText("sensor.washer_energy")).toBeInTheDocument();
    expect(within(details).queryByLabelText("Choisir le capteur Énergie consommée")).toBeNull();
  });

  it("montre les capteurs à vérifier du réseau et laisse en retirer un", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(screen.getByText("Réseau", { selector: "summary .ui-row-label" }));
    await userEvent.click(screen.getByRole("button", { name: "Réseau" }));
    const sheet = screen.getByRole("dialog", { name: "Réseau" });
    expect(within(sheet).getByText("Capteurs, nom et type").closest("details")!.open).toBe(true);
    await userEvent.click(within(sheet).getByLabelText("Retenir sensor.subscription_cost"));
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    await screen.findByText("Réglages enregistrés.");
    const grid = (sent[0].body as HomeModel).devices.find((d) => d.key === "grid")!;
    expect(grid.sensors.map((s) => s.entity_id)).toEqual(["sensor.linky_hc"]);
  });

  it("change le type : la maison d'abord, puis les réglages du nouveau type", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    await userEvent.click(within(sheet).getByText("Capteurs, nom et type"));
    await userEvent.selectOptions(within(sheet).getByLabelText("Type d'appareil"), "PoolPump");
    expect(within(sheet).getByLabelText("Comportement")).toHaveValue("RuntimeBehavior");
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    await screen.findByText("Réglages enregistrés.");
    expect(sent.map((s) => s.url)).toEqual(["api/home", "api/configuration"]);
    expect((sent[1].body as Configuration).devices.find((d) => d.key === "washer")).toMatchObject({
      behavior: "RuntimeBehavior",
      default: false,
    });
  });

  it("retire un appareil de la maison après confirmation", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    await userEvent.click(within(sheet).getByText("Capteurs, nom et type"));
    await userEvent.click(within(sheet).getByRole("button", { name: "Retirer de ma maison" }));
    expect(sent).toHaveLength(0);
    await userEvent.click(within(sheet).getByRole("button", { name: "Confirmer le retrait" }));

    await screen.findByText("Réglages enregistrés.");
    expect((sent[0].body as HomeModel).devices.map((d) => d.key)).toEqual(["grid"]);
  });

  it("ajoute à la maison un appareil proposé par Home Assistant", async () => {
    const sent = mockApi();
    renderHome();
    await openDevices();
    const summary = await screen.findByText("Sèche-linge", { selector: "summary .ui-row-label" });
    await userEvent.click(summary);
    await userEvent.click(screen.getByRole("button", { name: "Sèche-linge" }));
    const sheet = screen.getByRole("dialog", { name: "Sèche-linge" });
    expect(within(sheet).getByText(/pas encore suivi/)).toBeInTheDocument();
    expect(within(sheet).queryByLabelText("Comportement")).toBeNull();
    await userEvent.click(within(sheet).getByRole("button", { name: "Ajouter à ma maison" }));

    await screen.findByText("Réglages enregistrés.");
    expect((sent[0].body as HomeModel).devices.map((d) => d.key)).toEqual(["washer", "grid", "dryer"]);
  });

  it("cherche un appareil parmi de nombreux appareils suivis", async () => {
    const plugs = Array.from({ length: 10 }, (_, n) => ({
      key: `plug-${n}`,
      kind: "OtherLoad" as const,
      name: n === 7 ? "Prise du congélateur" : `Prise ${n}`,
      capacity_kwh: null,
      sensors: [],
    }));
    mockApi({ devices: plugs });
    vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "api/home") return Response.json({ devices: plugs });
      if (url === "api/configuration") {
        return Response.json({
          version: 1,
          devices: plugs.map((p) => ({ key: p.key, behavior: "UncontrolledBehavior", automation: "InformAutomation", planned: true, default: true })),
          tariff: null,
        });
      }
      return new Response(null, { status: 503 });
    });
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByText(/Prise 0, Prise 1, Prise 2 et 7 autres/));
    await userEvent.type(screen.getByRole("searchbox", { name: "Rechercher un appareil" }), "congelateur");
    expect(screen.getByRole("button", { name: "Prise du congélateur" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Prise 3" })).toBeNull();
  });
});

describe("maison en triphasé", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const THREE_PHASE: HomeModel = { ...HOME, supply: "ThreePhaseSupply", meter_sums_phases: true };

  it("ne demande pas de phase dans une maison en monophasé", async () => {
    mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));

    expect(within(screen.getByRole("dialog", { name: "Lave-linge" })).queryByLabelText("Branché sur")).toBeNull();
  });

  it("enregistre la phase d'un appareil, pas celle du raccordement au réseau", async () => {
    const sent = mockApi(THREE_PHASE);
    renderHome();
    await openDevices();
    await userEvent.click(await screen.findByRole("button", { name: /^Lave-linge/ }));
    const sheet = screen.getByRole("dialog", { name: "Lave-linge" });
    // Demandée en clair, hors de la section repliée « Capteurs, nom et type ».
    const phase = within(sheet).getByLabelText("Branché sur");
    expect(phase.closest("details")).toBeNull();
    expect(phase).toHaveValue(""); // inconnue tant qu'elle n'est pas réglée

    await userEvent.selectOptions(phase, "Phase 2");
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeInTheDocument();
    const devices = (sent[0].body as HomeModel).devices;
    expect(devices.find((d) => d.key === "washer")?.phase).toBe("PhaseL2");
    expect(devices.find((d) => d.key === "grid")?.phase).toBeNull();
  });

  it("règle l'alimentation et le compteur depuis « L'essentiel »", async () => {
    const sent = mockApi();
    renderHome();
    await userEvent.click(await screen.findByRole("button", { name: /^Mon raccordement.*Monophasé/ }));
    const sheet = await screen.findByRole("dialog", { name: "Raccordement au réseau" }); // chargée à la demande
    expect(within(sheet).queryByLabelText("Mon compteur additionne les trois phases")).toBeNull();

    await userEvent.selectOptions(within(sheet).getByLabelText("Alimentation"), "Triphasé");
    await userEvent.click(within(sheet).getByLabelText("Mon compteur additionne les trois phases"));
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeInTheDocument();
    expect(sent.map((s) => s.url)).toEqual(["api/home"]);
    const body = sent[0].body as HomeModel;
    expect(body.supply).toBe("ThreePhaseSupply");
    expect(body.meter_sums_phases).toBe(false);
    expect(body.devices).toEqual(HOME.devices); // les appareils repartent tels quels
  });

  it("ajoute au réseau un capteur qui ne mesure qu'une phase", async () => {
    const sent = mockApi(THREE_PHASE);
    renderHome();
    await openDevices();
    await userEvent.click(screen.getByText("Réseau", { selector: "summary .ui-row-label" }));
    await userEvent.click(screen.getByRole("button", { name: "Réseau" }));
    const sheet = screen.getByRole("dialog", { name: "Réseau" });
    // Le capteur déjà lié mesure le total tant qu'on ne dit pas autre chose.
    expect(await within(sheet).findByLabelText("Ce que mesure sensor.linky_hc")).toHaveValue("");

    await userEvent.click(within(sheet).getByRole("button", { name: "Ajouter un capteur de soutirage par phase" }));
    // La première entité d'énergie de HA pas encore liée, sur la première phase sans capteur.
    const added = within(sheet).getByLabelText("Ce que mesure sensor.washer_energy");
    expect(added).toHaveValue("PhaseL1");
    await userEvent.selectOptions(added, "Phase 3");
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeInTheDocument();
    const grid = (sent[0].body as HomeModel).devices.find((d) => d.key === "grid")!;
    expect(grid.sensors.find((sensor) => sensor.entity_id === "sensor.washer_energy")).toEqual({
      entity_id: "sensor.washer_energy",
      role: "EnergyImported",
      resets_daily: false,
      phase: "PhaseL3",
    });
    expect(grid.sensors.find((sensor) => sensor.entity_id === "sensor.linky_hc")).not.toHaveProperty("phase");
  });

  it("ne demande pas ce que mesurent les capteurs du réseau en monophasé", async () => {
    mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(screen.getByText("Réseau", { selector: "summary .ui-row-label" }));
    await userEvent.click(screen.getByRole("button", { name: "Réseau" }));
    const sheet = screen.getByRole("dialog", { name: "Réseau" });

    expect(within(sheet).queryByLabelText("Ce que mesure sensor.linky_hc")).toBeNull();
    expect(within(sheet).queryByRole("button", { name: "Ajouter un capteur de soutirage par phase" })).toBeNull();
  });

  it("ajoute en monophasé le capteur d'injection qui manque à une maison à panneaux", async () => {
    const solar = { key: "solar", kind: "SolarInstallation" as const, name: "Panneaux", capacity_kwh: null, sensors: [] };
    const sent = mockApi({ ...HOME, devices: [...HOME.devices, solar] });
    renderHome();
    await openDevices();
    await userEvent.click(screen.getByText("Réseau", { selector: "summary .ui-row-label" }));
    await userEvent.click(screen.getByRole("button", { name: "Réseau" }));
    const sheet = screen.getByRole("dialog", { name: "Réseau" });

    const add = await within(sheet).findByLabelText("Ajouter un capteur d'injection");
    expect(add.closest("details")).toHaveAttribute("open");
    expect(add).toHaveValue(""); // aucun capteur choisi à la place de l'utilisateur
    await userEvent.selectOptions(add, "sensor.new_plug_energy");
    expect(within(sheet).queryByLabelText("Ajouter un capteur d'injection")).toBeNull();
    await userEvent.click(within(sheet).getByRole("button", { name: "Enregistrer les réglages" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeInTheDocument();
    const grid = (sent[0].body as HomeModel).devices.find((d) => d.key === "grid")!;
    expect(grid.sensors).toContainEqual({ entity_id: "sensor.new_plug_energy", role: "EnergyExported", resets_daily: false });
  });

  it("ne demande pas de capteur d'injection sans panneaux", async () => {
    mockApi();
    renderHome();
    await openDevices();
    await userEvent.click(screen.getByText("Réseau", { selector: "summary .ui-row-label" }));
    await userEvent.click(screen.getByRole("button", { name: "Réseau" }));
    const sheet = screen.getByRole("dialog", { name: "Réseau" });

    await within(sheet).findAllByLabelText("Choisir le capteur Énergie achetée au réseau");
    expect(within(sheet).queryByLabelText("Ajouter un capteur d'injection")).toBeNull();
  });

  it("dit en une ligne comment la maison est raccordée", async () => {
    mockApi({ ...THREE_PHASE, meter_sums_phases: false });
    renderHome();

    expect(
      await screen.findByRole("button", { name: /^Mon raccordement.*Triphasé, chaque phase comptée à part/ }),
    ).toBeInTheDocument();
  });
});
