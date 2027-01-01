// Équipements sans capteur : estimations jamais prises pour des mesures, et rien au passé sans un
// choix explicite.

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { forgetReads, type DeviceEnergy, type Estimate } from "./data";
import { EnergyList } from "./EnergyList";
import { EMPTY_HOUSE, HouseContext, type House } from "./home";
import { PanelContext, type Panel } from "./panel";
import { ShellContext, type Shell } from "./shell";
import { useSuggested, withEstimates, withSlot, type Declared, type Overview } from "./unmetered";
import UnmeteredPanel from "./UnmeteredForms";
import { DayBars, Suggestion, UnmeteredFile, UnmeteredList } from "./UnmeteredViews";

const device = (key: string, energy: number | null, more: Partial<DeviceEnergy> = {}): DeviceEnergy => ({ key, name: key, kind: "OtherLoad", energy_kwh: energy, cost_eur: null, solar_percent: null, cycles: null, ...more });
const estimate = (more: Partial<Estimate> = {}): Estimate => ({
  key: "unmetered:a",
  devices: ["a"],
  names: ["Climatisation"],
  icon: "AirConditioner",
  linked: null,
  parent: null,
  energy_kwh: 3.1,
  cost_eur: 0.43,
  solar_percent: 0,
  covered_kwh: 3.1,
  priced_kwh: 3.1,
  priced_cost_eur: 0.43,
  days: 1,
  slots: [[4, 6]],
  ...more,
});
const declared = (more: Partial<Declared> = {}): Declared => ({
  id: "a",
  name: "Climatisation",
  icon: "AirConditioner",
  habit: { slots: [{ start: 4, end: 6 }], power_w: null, parent: null },
  versions: [],
  linked: null,
  measured_from: null,
  seen_days: 18,
  measured_days: 28,
  energy_kwh: 43.1,
  shared_kwh: 0,
  cost_eur: 6.1,
  days: [{ day: "2026-12-29", kwh: 3.1, shared_kwh: 0, measured_kwh: null }],
  ...more,
});
const PATTERN = { start: 4, end: 6, days: 18, measured_days: 28, energy_kwh: 2.4, mean_w: 1198 };
const overview = (more: Partial<Overview> = {}): Overview => ({ devices: [], suggestion: null, similar: null, dismissed: [], ...more });
const PREVIEW = { days: [{ day: "2026-12-29", kwh: 3.1, shared_kwh: 0, measured_kwh: null }], seen_days: 18, measured_days: 28, energy_kwh: 43.1, mean_w: 1198, change: null };
const CHANGE = { since: "2026-12-02", before_kwh: 46.04, after_kwh: 25.13, shared_before_kwh: 0, shared_after_kwh: 0, others_before_kwh: 0, others_after_kwh: 0, unattributed_before_kwh: 136.46, unattributed_after_kwh: 157.37 };

const text = () => document.body.textContent?.replace(/[\u00a0\u202f]/g, " ") ?? "";
const open = vi.fn<(panel: Panel | null) => void>();

function show(content: React.ReactNode, answers: Record<string, unknown> = {}) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (method === "DELETE" || url.includes("dismissed")) return new Response(null, { status: 204 });
      const key = Object.keys(answers).filter((item) => url.startsWith(item)).sort((a, b) => b.length - a.length)[0];
      return key ? Response.json(answers[key]) : Response.json({});
    }),
  );
  const shell = { today: "2026-12-30", devices: { data: [device("garage", 0.2)], error: null, loading: false, reload: () => undefined } } as unknown as Shell;
  render(
    <I18nProvider>
      <ShellContext value={shell}>
        <HouseContext value={EMPTY_HOUSE as House}>
          <PanelContext value={{ panel: null, open, go: () => undefined, navigate: () => undefined, leave: (run) => run() }}>{content}</PanelContext>
        </HouseContext>
      </ShellContext>
    </I18nProvider>,
  );
  return sent;
}

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  open.mockClear();
  forgetReads();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("les lignes du bilan", () => {
  it("une estimation est marquée, sa barre aussi, avec son coût", () => {
    show(<EnergyList devices={withEstimates([device("lave-linge", 1, { cost_eur: 0.2 })], [estimate()])} onOpen={() => undefined} />);
    expect(text()).toContain("≈ 3,1 kWh");
    expect(text()).toContain("≈ 0,43 €");
    expect(text()).toContain("estimé, 4h à 6h");
    expect(document.querySelectorAll("[data-estimated=all]")).toHaveLength(1);
  });

  it("un capteur relié en cours de période : une seule ligne, qui dit les deux parts", () => {
    const rows = withEstimates([device("clim", 26.6, { cost_eur: 3 })], [estimate({ linked: "clim", energy_kwh: 113.8, cost_eur: 4 })]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ measured_kwh: 26.6, cost_eur: 7 });
    expect(rows[0].energy_kwh).toBeCloseTo(140.4);
    show(<EnergyList devices={rows} onOpen={() => undefined} />);
    expect(text()).toContain("26,6 kWh mesurés, ≈ 113,8 kWh estimés");
    expect(document.querySelectorAll("[data-estimated=partly]")).toHaveLength(1);
  });

  it("heures sans capteur : dites, sans revenir à une estimation", () => {
    const rows = withEstimates([device("clim", 5)], [estimate({ linked: "clim", energy_kwh: 0, cost_eur: null, missing_hours: 7 })]);
    expect(rows[0].energy_kwh).toBe(5);
    show(<EnergyList devices={rows} onOpen={() => undefined} />);
    expect(text()).toContain("7 h sans mesure du capteur");
    expect(text()).not.toContain("≈");
  });

  it("part commune à deux équipements : jamais attribuée à l'un d'eux", () => {
    show(<EnergyList devices={withEstimates([], [estimate({ key: "unmetered:a+b", devices: ["a", "b"], names: ["Climatisation", "Chauffage d'appoint"] })])} onOpen={() => undefined} />);
    expect(text()).toContain("Climatisation + Chauffage d'appoint");
    expect(text()).toContain("répartition inconnue");
  });

  it("déjà mesuré en amont : sous son parent, sans énergie à son nom", () => {
    show(<EnergyList devices={withEstimates([device("Garage", 0.2)], [estimate({ parent: "Garage", energy_kwh: 0, cost_eur: null })])} onOpen={() => undefined} />);
    expect(text()).toContain("comprise dans Garage, sans détail");
    expect(text()).not.toContain("0,0 kWh");
    expect(text()).not.toContain("≈");
  });
});

it("rattacher prolonge la plage voisine, ou en ajoute une", () => {
  const habit = { slots: [{ start: 4, end: 6 }] };
  expect(withSlot(habit, { start: 6, end: 8 }).slots).toEqual([{ start: 4, end: 8 }]);
  expect(withSlot(habit, { start: 19, end: 21 }).slots).toEqual([{ start: 4, end: 6 }, { start: 19, end: 21 }]);
  // Une plage de saison n'est jamais étendue : ses mois ne valent pas pour l'autre.
  expect(withSlot({ slots: [{ start: 4, end: 6, first_month: 11, last_month: 3 }] }, { start: 6, end: 8 }).slots).toHaveLength(2);
});

describe("la proposition", () => {
  it("n'avance aucun nom, et mène à un nouvel équipement", async () => {
    show(<Suggestion />, { "api/unmetered": overview({ suggestion: PATTERN }) });
    await userEvent.click(await screen.findByRole("button", { name: "Identifier l'équipement" }));
    expect(open).toHaveBeenCalledWith({ kind: "unmetered", act: "new", pattern: PATTERN });
    expect(text()).toContain("De 4h à 6h, une consommation revient souvent. Environ 2,4 kWh à chaque fois, 18 jours sur 28.");
  });

  it("trois actions quand un équipement est déjà déclaré", async () => {
    const sent = show(<Suggestion />, { "api/unmetered": overview({ suggestion: PATTERN, devices: [declared()] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Rattacher à un équipement existant" }));
    expect(open).toHaveBeenCalledWith({ kind: "unmetered", act: "edit", pattern: PATTERN, id: "a" });
    expect(screen.getByRole("button", { name: "Nouvel équipement" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ignorer" }));
    await waitFor(() => expect(sent).toEqual([{ method: "POST", url: "api/unmetered/dismissed", body: PATTERN }]));
  });
});

describe("les formulaires", () => {
  const answers = { "api/unmetered": overview({ devices: [declared()] }), "api/unmetered/preview": PREVIEW, "api/unmetered/sources": { devices: [["garage", "Garage"]], sensors: [] } };

  it("une déclaration ne touche pas au passé sans le demander", async () => {
    const sent = show(<UnmeteredPanel kind="unmetered" act="new" pattern={PATTERN} />, answers);
    await userEvent.type(screen.getByRole("textbox", { name: "Nom" }), "Climatisation");
    expect(await screen.findByText(/43,1 kWh sur 18 jours/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(null));
    const saved = sent.find((item) => item.url === "api/unmetered");
    expect(saved).toMatchObject({ method: "POST", body: { name: "Climatisation", since: null, habit: { slots: [{ start: 4, end: 6 }], parent: null } } });
  });

  it("sans nom, rien n'est envoyé", async () => {
    const sent = show(<UnmeteredPanel kind="unmetered" act="new" />, answers);
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Donnez-lui un nom.");
    expect(sent.some((item) => item.url === "api/unmetered")).toBe(false);
  });

  it("modifier aussi au passé : une date, puis l'avant et l'après", async () => {
    const sent = show(<UnmeteredPanel kind="unmetered" act="edit" id="a" />, { ...answers, "api/unmetered/preview": { ...PREVIEW, change: CHANGE } });
    expect(await screen.findByRole("button", { name: "Dès aujourd'hui" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("table")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Aussi au passé" }));
    expect(await screen.findByLabelText("Depuis le")).toHaveValue("2026-12-02");
    const table = await screen.findByRole("table");
    const cells = [...table.querySelectorAll("tbody td")].map((cell) => cell.textContent?.replace(/\u00a0/g, " "));
    expect(cells).toEqual(["≈ 46,0 kWh", "≈ 25,1 kWh", "136,5 kWh", "157,4 kWh"]);
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(sent.find((item) => item.method === "PUT")).toMatchObject({ url: "api/unmetered/a", body: { since: "2026-12-02" } }));
  });

  it("déjà mesuré en amont : ni heures ni énergie, et la consommation repérée reste non attribuée", async () => {
    const sent = show(<UnmeteredPanel kind="unmetered" act="new" pattern={PATTERN} />, answers);
    await userEvent.type(screen.getByRole("textbox", { name: "Nom" }), "Borne vélo");
    await userEvent.click(screen.getByRole("button", { name: "Oui" }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Lequel ?" }), "garage");
    expect(text()).toContain("Cette consommation reste non attribuée. WattSlot ne l'associera pas à cet équipement.");
    expect(screen.queryByText("Heures habituelles")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(sent.find((item) => item.url === "api/unmetered")).toMatchObject({ body: { habit: { slots: [], parent: "garage" } } }));
  });

  it("déjà mesuré en amont : une puissance ou des heures masquées ne bloquent pas l'enregistrement", async () => {
    const sent = show(<UnmeteredPanel kind="unmetered" act="new" />, answers);
    await userEvent.type(screen.getByRole("textbox", { name: "Nom" }), "Borne vélo");
    await userEvent.type(screen.getByRole("textbox", { name: /Puissance/ }), "0");
    await userEvent.click(screen.getByRole("button", { name: "Oui" }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Lequel ?" }), "garage");
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(sent.some((item) => item.url === "api/unmetered")).toBe(true));
  });

  it("supprimer garde les estimations par défaut ; les retirer est un choix", async () => {
    const past = { ...answers, "api/unmetered/a/past": { estimated_kwh: 113.8, shared_kwh: 0 } };
    const sent = show(<UnmeteredPanel kind="unmetered" act="delete" id="a" />, past);
    expect(await screen.findByRole("radio", { name: /Les garder/ })).toBeChecked();
    expect(text()).toContain("Estimations passées : ≈ 113,8 kWh.");
    await userEvent.click(screen.getByRole("radio", { name: /Les retirer aussi/ }));
    await userEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(sent).toEqual([{ method: "DELETE", url: "api/unmetered/a?withdraw=true", body: null }]));
  });

  it("relier un capteur : ce qui reste estimé et ce qui devient mesuré, avant d'enregistrer", async () => {
    show(<UnmeteredPanel kind="unmetered" act="link" id="a" />, {
      ...answers,
      "api/unmetered/a/link/preview": { measured_from: "2026-12-22T23:00:00Z", stopped_from: "2026-12-22T23:00:00Z", days: [{ day: "2026-12-03", kwh: 0, shared_kwh: 0, measured_kwh: null }, ...PREVIEW.days], estimated_kwh: 19.4, replaced_kwh: 0, measured_kwh: 26.6 },
    });
    expect(screen.queryByText(/reste estimé/)).toBeNull();
    await userEvent.selectOptions(await screen.findByRole("combobox"), "d:garage");
    expect(await screen.findByText("reste estimé")).toBeInTheDocument();
    expect(text()).toContain("≈ 19,4 kWh");
    expect(text()).toContain("26,6 kWh");
    expect(text()).toContain("WattSlot ne revient pas à l'estimation");
    // Mesuré depuis plus longtemps que les jours montrés : l'énergie est dite sur ces jours seuls.
    expect(text()).not.toContain("28 derniers jours");
  });

  it("relier un capteur ancien : son énergie porte sur les jours montrés", async () => {
    show(<UnmeteredPanel kind="unmetered" act="link" id="a" />, {
      ...answers,
      "api/unmetered/a/link/preview": { measured_from: "2026-10-01T22:00:00Z", stopped_from: "2026-10-01T22:00:00Z", days: PREVIEW.days, estimated_kwh: 0, replaced_kwh: 43.1, measured_kwh: 40 },
    });
    await userEvent.selectOptions(await screen.findByRole("combobox"), "d:garage");
    expect(await screen.findByText("28 derniers jours")).toBeInTheDocument();
  });
});

it("le jour d'un capteur : estimé et mesuré séparés, un jour muet dit sans mesure", () => {
  const days = [
    { day: "2026-12-20", kwh: 1, shared_kwh: 0, measured_kwh: 3 },
    { day: "2026-12-21", kwh: null, shared_kwh: 0, measured_kwh: null },
  ];
  show(<DayBars days={days} label="Jours" />, {});
  const bars = screen.getByRole("group", { name: "Jours" }).querySelectorAll(":scope > span");
  expect([...bars[0].querySelectorAll("i")].map((bar) => bar.getAttribute("data-kind"))).toEqual(["measured", "estimated"]);
  expect(bars[1]).toHaveAttribute("data-missing", "true");
  expect(text()).toContain("sans mesure");
});

it("chaque jour se lit dans la bulle de l'application, à la souris, au doigt et au clavier", () => {
  const days = [
    { day: "2026-12-20", kwh: 1, shared_kwh: 0.5, measured_kwh: 3 },
    { day: "2026-12-21", kwh: null, shared_kwh: 0, measured_kwh: null },
    { day: "2026-12-22", kwh: 0, shared_kwh: 0, measured_kwh: null },
    { day: "2026-12-23", kwh: null, shared_kwh: 0, measured_kwh: 0 },
  ];
  show(<DayBars days={days} label="Jours" />, {});
  const container = document.body;
  const chart = screen.getByRole("group", { name: "Jours" });
  vi.spyOn(chart, "getBoundingClientRect").mockReturnValue({ left: 100, top: 0, width: 400, height: 64 } as DOMRect);
  const bubble = () => container.querySelector(".nx-reading")?.textContent?.replace(/[\u00a0\u202f]/g, " ");
  const mouse = (clientX: number) => fireEvent.pointerMove(chart, { clientX, clientY: 30, pointerType: "mouse" });
  expect(container.querySelector("[title]")).toBeNull();
  mouse(110);
  expect(bubble()).toMatch(/^20 déc\. 2026Estimé ≈ 1,0 kWhPartagé, répartition inconnue ≈ 0,50? kWhMesuré 3,0 kWh$/);
  expect(chart.querySelector("[data-read]")).toBe(chart.children[0]);
  mouse(250);
  expect(bubble()).toMatch(/^21 déc\. 2026Sans mesure\s*$/);
  mouse(350);
  expect(bubble()).toMatch(/Habitude non visible\s*$/);
  mouse(900); // au-delà du bord : le dernier
  expect(bubble()).toMatch(/^23 déc\. 2026Mesuré 0/);
  fireEvent.pointerLeave(chart, { pointerType: "mouse" });
  expect(bubble()).toBeUndefined();

  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(bubble()).toMatch(/^23/);
  fireEvent.keyDown(chart, { key: "ArrowLeft" });
  expect(bubble()).toMatch(/^22/);
  fireEvent.keyDown(chart, { key: "Escape" });
  expect(bubble()).toBeUndefined();

  fireEvent.pointerDown(chart, { clientX: 110, clientY: 30, pointerType: "touch" });
  expect(bubble()).toMatch(/^20/);
  fireEvent.pointerDown(document.body, { pointerType: "touch" });
  expect(bubble()).toBeUndefined();

  mouse(110);
  fireEvent(window, new Event("resize"));
  expect(bubble()).toBeUndefined();
});

it("la fiche ne dit pas zéro quand l'habitude n'est pas visible", async () => {
  show(<UnmeteredFile id="a" />, { "api/unmetered": overview({ devices: [declared({ days: [{ day: "2026-12-29", kwh: 0, shared_kwh: 0, measured_kwh: null }] })] }) });
  expect(await screen.findByText("habitude non visible hier")).toBeInTheDocument();
  expect(text()).not.toContain("0,0 kWh");
});

describe("une suggestion attend", () => {
  function Mark() {
    return <output>{useSuggested() ? "attend" : "rien"}</output>;
  }
  const list = (
    <>
      <Mark />
      <UnmeteredList chosen={null} onOpen={() => {}} />
    </>
  );

  it("vue sans réponse, elle reste signalée ; ignorée, elle ne l'est plus", async () => {
    const answers = { "api/unmetered": overview({ suggestion: PATTERN }) };
    show(list, answers);
    const ignore = await screen.findByRole("button", { name: "Ignorer" });
    expect(screen.getByText("attend")).toBeInTheDocument();
    answers["api/unmetered"] = overview({ suggestion: null });
    await userEvent.click(ignore);
    expect(await screen.findByText("rien")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ignorer" })).toBeNull();
  });

  it("ignorée puis disparue : le dit, sans promettre de la proposer", async () => {
    show(<UnmeteredList chosen={null} onOpen={() => {}} />, { "api/unmetered": overview({ dismissed: [PATTERN], faded: [PATTERN] }) });
    expect(await screen.findByRole("button", { name: "Ne plus ignorer" })).toBeInTheDocument();
    expect(screen.getByText(/ne revient plus assez souvent/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Proposer à nouveau" })).toBeNull();
  });

  it("rétablissement refusé depuis Bilan : l'échec est dit", async () => {
    const answers = { "api/unmetered": overview({ suggestion: PATTERN }) };
    show(<Suggestion />, answers);
    const ignore = await screen.findByRole("button", { name: "Ignorer" });
    answers["api/unmetered"] = overview({ dismissed: [PATTERN] });
    await userEvent.click(ignore);
    const again = await screen.findByRole("button", { name: "Proposer à nouveau" });
    vi.mocked(fetch).mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await userEvent.click(again);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("ignorée depuis Bilan : dit où la retrouver, et se rétablit sur place", async () => {
    const answers = { "api/unmetered": overview({ suggestion: PATTERN }) };
    const sent = show(<Suggestion />, answers);
    const ignore = await screen.findByRole("button", { name: "Ignorer" });
    answers["api/unmetered"] = overview({ dismissed: [PATTERN] });
    await userEvent.click(ignore);
    expect(await screen.findByText(/Vous la retrouverez dans Appareils/)).toBeInTheDocument();
    answers["api/unmetered"] = overview({ suggestion: PATTERN });
    await userEvent.click(screen.getByRole("button", { name: "Proposer à nouveau" }));
    expect(sent[1]).toEqual({ method: "POST", url: "api/unmetered/dismissed/restore", body: PATTERN });
    expect(await screen.findByRole("button", { name: "Ignorer" })).toBeInTheDocument();
    expect(screen.queryByText(/Vous la retrouverez/)).toBeNull();
  });
});
