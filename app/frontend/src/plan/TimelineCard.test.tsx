import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { TODAY } from "./testViews";
import TimelineCard from "./TimelineCard";
import { startChoices, type StartChoice } from "./startChoices";
import type { DayView, Timeline } from "./types";

type Call = { url: string; method: string; body: unknown };

/** Renvoie les appels passés, et répond aux changements de départ (choix, annulation, calcul). */
function mockChoices(): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
    });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({});
  });
  return calls;
}

function renderTimeline(
  timeline: Timeline,
  readingHour: number | null = 14.5,
  props: {
    choices?: Record<string, StartChoice>;
    onChanged?: () => void;
    day?: string;
    hours?: DayView["hours"];
    declared?: string[];
  } = {},
) {
  render(
    <I18nProvider>
      <TimelineCard timeline={timeline} readingHour={readingHour} {...props} />
    </I18nProvider>,
  );
}

/** Piste de ``width`` pixels, donnée dès l'observation comme le fait un vrai ResizeObserver. */
function stubTrackWidth(width: number) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe() {
        this.callback();
      }
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width } as DOMRect);
}

describe("frise des équipements", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("une ligne par équipement, prévu et réel, positionnés sur 24 heures", () => {
    renderTimeline(TODAY.timeline);

    const card = screen.getByRole("article", { name: "Planning des équipements" });
    const washer = within(card).getByLabelText("Lave-linge");
    const planned = within(washer).getByRole("button", { name: "Prévu 10h → 11h30 : Lave-linge, 1,00 kWh" });
    expect(planned).toHaveClass("tl-planned");
    // jsdom arrondit les pourcentages du style à 4 décimales : on compare la valeur, pas le texte.
    expect(planned.style.left).toMatch(/%$/);
    expect(parseFloat(planned.style.left)).toBeCloseTo((10 / 24) * 100, 3);
    expect(within(washer).getByRole("button", { name: "Réel 10h05 → 11h30 : Lave-linge, 1,30 kWh" })).toHaveClass(
      "tl-actual",
    );

    const battery = within(card).getByLabelText("Batterie");
    expect(within(battery).getByRole("button", { name: "Prévu 9h → 13h : charge, 2,00 kWh" })).toBeInTheDocument();
    const pool = within(card).getByLabelText("Piscine");
    expect(within(pool).getAllByRole("button")).toHaveLength(1);
    expect(within(pool).getByRole("button", { name: /mode eco/ })).toBeInTheDocument();
    expect(card.querySelectorAll(".tl-now")).toHaveLength(3);
  });

  it("écrit l'énergie dans les blocs assez larges, sans légende", () => {
    stubTrackWidth(960); // 40 px par heure
    renderTimeline(TODAY.timeline);

    const card = screen.getByRole("article", { name: "Planning des équipements" });
    const battery = within(card).getByLabelText("Batterie");
    // Le prévu que le réel recouvre n'est qu'un crochet : son énergie est dans l'info-bulle.
    const planned = within(battery).getByRole("button", { name: "Prévu 9h → 13h : charge, 2,00 kWh" });
    expect(planned).not.toHaveClass("tl-upcoming");
    expect(planned).toHaveTextContent("");
    expect(within(battery).getByRole("button", { name: /^Réel 9h15/ })).toHaveTextContent("2,1 kWh");
    expect(card.querySelector(".tl-legend")).toBeNull();
    expect(within(card).queryByText("prévu")).toBeNull();
  });

  it("centre l'énergie mesurée sur la partie du bloc que les décharges ne recouvrent pas", () => {
    stubTrackWidth(960); // 40 px par heure
    const battery = {
      device: "Batterie",
      kind: "battery",
      planned: [],
      // Charge de 9h à 15h, recouverte par deux décharges : 9h–12h30 visible (3,5 h), puis 13h–15h.
      actual: [
        { start_hour: 9, end_hour: 15, energy_kwh: 2, action: "charge", mode: null },
        { start_hour: 12.5, end_hour: 13, energy_kwh: 0.1, action: "discharge", mode: null },
        { start_hour: 14.5, end_hour: 14.75, energy_kwh: 0.1, action: "discharge", mode: null },
      ],
    } as unknown as Timeline["rows"][number];
    renderTimeline({ ...TODAY.timeline, rows: [battery] });

    const charge = screen.getByRole("button", { name: /^Réel 9h → 15h/ });
    const value = charge.querySelector(".tl-value") as HTMLElement;
    expect(value).toHaveTextContent("2,0 kWh");
    expect(value.style.left).toMatch(/%$/);
    expect(parseFloat(value.style.left)).toBeCloseTo(((10.75 - 9) / 6) * 100, 3); // milieu de 9h–12h30
    expect(charge).toHaveClass("tl-actual");
  });

  it("dessine en pilule, avec son énergie, le prévu à venir que rien de réel ne recouvre", () => {
    stubTrackWidth(960);
    const rows = TODAY.timeline.rows.map((row) => (row.kind === "battery" ? { ...row, actual: [] } : row));
    // Dernier relevé à 10 h : la charge prévue de 9 h à 13 h n'est pas finie.
    renderTimeline({ ...TODAY.timeline, rows }, 10);

    const planned = screen.getByRole("button", { name: "Prévu 9h → 13h : charge, 2,00 kWh" });
    expect(planned).toHaveClass("tl-upcoming");
    expect((planned.querySelector(".tl-value") as HTMLElement).style.left).toBe("50%");
    expect(document.querySelector(".tl-now-label")).toHaveTextContent("10h");
  });

  it("ne garde qu'un crochet pour le prévu passé que rien n'a réalisé", () => {
    stubTrackWidth(960);
    const rows = TODAY.timeline.rows.map((row) => (row.kind === "battery" ? { ...row, actual: [] } : row));
    renderTimeline({ ...TODAY.timeline, rows }, 14);

    const planned = screen.getByRole("button", { name: "Prévu 9h → 13h : charge, 2,00 kWh" });
    expect(planned).not.toHaveClass("tl-upcoming");
    expect(planned.querySelector(".tl-value")).toBeNull();
  });

  it("laisse vides les blocs trop étroits pour leur énergie", () => {
    stubTrackWidth(240); // 10 px par heure : 4 heures font 40 px
    renderTimeline(TODAY.timeline);

    expect(document.querySelectorAll(".tl-value")).toHaveLength(0);
  });

  it("affiche le détail d'une barre au toucher", async () => {
    const user = userEvent.setup();
    renderTimeline(TODAY.timeline, null);

    await user.click(screen.getByRole("button", { name: /^Réel 9h15/ }));
    expect(screen.getByRole("status")).toHaveTextContent("9h15 → 13h30 2,10");
    expect(document.querySelector(".tl-now")).toBeNull();
  });

  it("au clic sur un bloc, donne ensemble le prévu et le réel de la ligne à cette heure", async () => {
    const user = userEvent.setup();
    renderTimeline(TODAY.timeline, null);

    await user.click(screen.getByRole("button", { name: /^Réel 9h15/ }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Équipement Prévu kWh Réel kWh Écart Batterie charge 9h → 13h 2,00 9h15 → 13h30 2,10");
  });

  it("dit l'écart de démarrage et l'écart d'énergie d'un cycle dans la colonne Écart", async () => {
    const user = userEvent.setup();
    const statuses = (TODAY.timeline.statuses ?? []).map((status) =>
      status.device === "Lave-linge" ? { ...status, energy_gap_percent: 30 } : status,
    );
    renderTimeline({ ...TODAY.timeline, statuses }, null);

    await user.click(screen.getByRole("button", { name: /^Réel 10h05/ }));
    const row = within(screen.getByRole("status"))
      .getAllByRole("row")
      .find((one) => one.textContent?.includes("Lave-linge")) as HTMLElement;
    expect(within(row).getAllByRole("cell")).toHaveLength(6);
    expect(row).toHaveTextContent(/\+5 min \+30 %$/);
  });

  it("dit l'écart d'énergie de la batterie une fois son bloc prévu terminé (16/12/2026)", async () => {
    const user = userEvent.setup();
    const short = (timeline: Timeline, kwh: number): Timeline => ({
      ...timeline,
      rows: timeline.rows.map((row) =>
        row.kind === "battery" ? { ...row, actual: row.actual.map((bar) => ({ ...bar, energy_kwh: kwh })) } : row,
      ),
    });
    const batteryRow = () =>
      within(screen.getByRole("status"))
        .getAllByRole("row")
        .find((one) => one.textContent?.includes("Batterie")) as HTMLElement;

    // Charge réseau arrêtée plus tôt : 1,2 kWh mesurés pour 2 prévus.
    renderTimeline(short(TODAY.timeline, 1.2), 14.5);
    await user.click(screen.getByRole("button", { name: /^Réel 9h15/ }));
    expect(batteryRow()).toHaveTextContent(/−40 %$/);
    cleanup();

    // Bloc prévu pas encore fini : pas d'écart.
    renderTimeline(short(TODAY.timeline, 1.2), 12);
    await user.click(screen.getByRole("button", { name: /^Réel 9h15/ }));
    expect(batteryRow()).not.toHaveTextContent("%");
  });

  it("la dernière heure se dit « 23h → 24h », comme la fin de l'axe (07/12/2026)", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 960, left: 0 } as DOMRect);
    renderTimeline(TODAY.timeline, null);

    const track = screen.getByLabelText("Batterie").querySelector(".tl-track") as HTMLElement;
    fireEvent.click(track, { clientX: 23.5 * 40, detail: 1 });
    // « 23h → 0h » se lisait sous un axe fini par « 24h ».
    expect(screen.getByRole("status")).toHaveTextContent("23h → 24h");
  });

  it("au clic sur une heure sans bloc, le dit et marque l'heure sur la ligne", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 960, left: 0 } as DOMRect);
    renderTimeline(TODAY.timeline, null);

    const track = screen.getByLabelText("Batterie").querySelector(".tl-track") as HTMLElement;
    fireEvent.click(track, { clientX: 20.5 * 40, detail: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("20h → 21h Rien de prévu ni de mesuré sur cette heure.");
    expect(track.querySelector(".tl-zone")).toHaveStyle({ left: `${(20 / 24) * 100}%` });
    // La même heure est marquée sur toutes les lignes de la frise.
    expect(document.querySelectorAll(".tl-zone")).toHaveLength(document.querySelectorAll(".tl-track").length);

    // Un clic dans l'heure d'un bloc, à côté de lui, le trouve quand même.
    fireEvent.click(track, { clientX: 13.75 * 40, detail: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("9h15 → 13h30 2,10");
    // Un second clic sur la même heure retire le détail.
    fireEvent.click(track, { clientX: 13.75 * 40, detail: 1 });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("donne à chaque ligne l'icône de son équipement et une ligne d'état", () => {
    const rows = TODAY.timeline.rows.map((row) =>
      row.device === "Lave-linge" ? { ...row, type: "WashingMachine" } : row,
    );
    renderTimeline({ ...TODAY.timeline, rows }, 14.5);

    const icon = (name: string) => screen.getByLabelText(name).querySelector(".tl-icon svg")?.innerHTML;
    const state = (name: string) => screen.getByLabelText(name).querySelector(".tl-name small")?.textContent;
    // Lave-linge : son icône (un hublot), pas la prise des équipements sans type connu.
    expect(icon("Lave-linge")).toContain("<circle");
    expect(icon("Lave-linge")).not.toBe(icon("Batterie"));
    expect(state("Batterie")).toBe("+2,1 / −0,0 kWh mesurés");
    expect(state("Lave-linge")).toBe("lancé à 10h05");
  });

  it("finit son axe par « 24h », comme les graphiques de Courbes", () => {
    // L'axe finissait par « 0h » quand les graphiques finissaient par « 24h » (02/12/2026).
    renderTimeline(TODAY.timeline, 14.5);
    const ticks = [...document.querySelectorAll(".tl-axis span")].map((tick) => tick.textContent);
    expect(ticks).toEqual(["0h", "4h", "8h", "12h", "16h", "20h", "24h"]);
  });

  it("avec les heures du jour, montre heures creuses et soleil, et les dit au clic", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 960, left: 0 } as DOMRect);
    renderTimeline(TODAY.timeline, 14.5, { hours: TODAY.hours });

    const track = screen.getByLabelText("Batterie").querySelector(".tl-track") as HTMLElement;
    expect(track.querySelectorAll(".tl-offpeak")).toHaveLength(2); // 0h–6h et 22h–24h
    expect(document.querySelector(".tl-sun")).not.toBeNull();
    expect(screen.getByText("Production solaire")).toBeInTheDocument();
    expect(screen.getByText("Heures creuses")).toBeInTheDocument();

    fireEvent.click(track, { clientX: 22.5 * 40, detail: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("22h → 23h heures creuses");
    fireEvent.click(track, { clientX: 10.5 * 40, detail: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("10h → 11h heures pleines solaire 1,00 kWh");
  });

  it("explique une journée sans équipement planifié", () => {
    renderTimeline({ ...TODAY.timeline, rows: [], empty: "no_surplus" });
    expect(screen.getByText(/Pas de surplus solaire prévu \(production 10,0 kWh, consommation 9,6 kWh\)/)).toBeInTheDocument();
  });

  // Sèche-linge prévu à 16h : deux autres départs à 18h et 19h.
  const FUTURE = {
    device: "Sèche-linge",
    kind: "cycle",
    planned: [{ start_hour: 16, end_hour: 17, energy_kwh: 1, action: null, mode: null }],
    actual: [],
  } as unknown as Timeline["rows"][number];
  // Sèche-linge prévu à 10h mais jamais lancé : le créneau est passé, pas l'équipement.
  const MISSED = {
    ...FUTURE,
    planned: [{ start_hour: 10, end_hour: 11, energy_kwh: 1, action: null, mode: null }],
  };
  const CHOICES: Record<string, StartChoice> = {
    "Sèche-linge": {
      alternatives: [
        { start_min: 1080, cost_eur_delta: 0.05, import_kwh_delta: 0.2 },
        { start_min: 1140, cost_eur_delta: -0.099, import_kwh_delta: -0.732 },
      ],
      chosen: false,
    },
  };

  it("sans choix possibles (autres jours), garde l'info-bulle au clic sur une prévision", async () => {
    const user = userEvent.setup();
    renderTimeline(TODAY.timeline, 14.5);

    await user.click(screen.getByRole("button", { name: "Prévu 10h → 11h30 : Lave-linge, 1,00 kWh" }));
    expect(screen.getByRole("status")).toHaveTextContent("Lave-linge 10h → 11h30 1,00 10h05 → 11h30 1,30");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("pas de feuille pour un équipement lancé ou en cours : son bloc reste une info-bulle", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00")); // le Lave-linge réel a commencé à 10h05
    const user = userEvent.setup();
    renderTimeline(TODAY.timeline, 14.5, {
      choices: { "Lave-linge": { alternatives: [], chosen: false } },
      onChanged: () => undefined,
    });

    await user.click(screen.getByRole("button", { name: "Prévu 10h → 11h30 : Lave-linge, 1,00 kWh" }));
    expect(screen.getByRole("status")).toHaveTextContent("Lave-linge 10h → 11h30 1,00 10h05 → 11h30 1,30");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // Bilan d'un sèche-linge lancé à `start` (minutes).
  const started = (start: number) => ({
    ...TODAY.timeline.statuses[0],
    device: "Sèche-linge",
    status: "shifted" as const,
    planned_start_min: 960,
    planned_end_min: 1020,
    actual_start_min: start,
  });

  it("ne montre plus le créneau annoncé d'un cycle fini avant lui", () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    // 19/12/2026 : annoncé à 19 h, lancé à 14 h et fini à 16 h 45, toujours « prévu » à 19 h.
    const row = {
      ...MISSED,
      planned: [{ ...MISSED.planned[0], start_hour: 16, end_hour: 17, launched: true }],
      actual: [{ ...MISSED.planned[0], start_hour: 9, end_hour: 10 }],
    };
    renderTimeline({ ...TODAY.timeline, rows: [row], statuses: [started(540)] }, 12);

    expect(screen.queryByRole("button", { name: /^Prévu/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Réel 9h → 10h : Sèche-linge, 1,00 kWh" })).toBeInTheDocument();
  });

  it("dit la minute entamée, comme « lancé à » sur la même ligne", async () => {
    // 19/12/2026 : lancé à 0 h 03 min 36 s, « lancé à 0h03 » mais « Réel 0h04 » dans l'infobulle.
    const row = {
      ...MISSED,
      planned: [{ ...MISSED.planned[0], start_hour: 0.0167, end_hour: 2.0667, launched: true }],
      actual: [{ ...MISSED.planned[0], start_hour: 0.06, end_hour: 2.1261 }],
    };
    renderTimeline({ ...TODAY.timeline, rows: [row], statuses: [started(3)] }, 12);

    expect(screen.getByText("lancé à 0h03")).toBeInTheDocument();
    const actual = screen.getByRole("button", { name: "Réel 0h03 → 2h07 : Sèche-linge, 1,00 kWh" });
    expect(screen.getByRole("button", { name: "Prévu 0h01 → 2h04 : Sèche-linge, 1,00 kWh" })).toBeInTheDocument();
    await userEvent.setup().click(actual);
    expect(screen.getByRole("status")).toHaveTextContent("0h01 → 2h04 1,00 0h03 → 2h07 1,00 +2 min");
  });

  it("garde en crochet le créneau annoncé qu'un cycle lancé plus tôt recouvre", () => {
    vi.setSystemTime(new Date("2026-10-17T18:00:00"));
    const row = {
      ...MISSED,
      planned: [{ ...MISSED.planned[0], start_hour: 16, end_hour: 17, launched: true }],
      actual: [{ ...MISSED.planned[0], start_hour: 15.5, end_hour: 16.5 }],
    };
    renderTimeline({ ...TODAY.timeline, rows: [row], statuses: [started(930)] }, 18);

    expect(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" })).toBeInTheDocument();
  });

  it("n'offre pas au choix le créneau annoncé d'un cycle lancé que le bilan ne connaît pas", () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const row = {
      ...MISSED,
      planned: [{ ...MISSED.planned[0], start_hour: 16, end_hour: 17, launched: true }],
      actual: [{ ...MISSED.planned[0], start_hour: 9, end_hour: 10 }],
    };
    renderTimeline({ ...TODAY.timeline, rows: [row] }, 12, {
      choices: { "Sèche-linge": { alternatives: [], chosen: false } },
      onChanged: () => undefined,
    });

    const planned = screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" });
    expect(planned).not.toHaveClass("tl-pickable");
    expect(planned).not.toHaveClass("tl-upcoming");
  });

  it("ouvre la feuille sur un créneau passé jamais lancé, avec le bouton Annuler", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [MISSED] }, 14.5, {
      choices: { "Sèche-linge": { alternatives: [], chosen: false } },
      onChanged: () => undefined,
    });

    const planned = screen.getByRole("button", { name: "Prévu 10h → 11h : Sèche-linge, 1,00 kWh" });
    expect(planned).toHaveClass("tl-pickable");
    await user.click(planned);

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Départ de Sèche-linge" })).toBeInTheDocument();
    expect(within(sheet).getByText("Prévu 10h → 11h : 1,00 kWh")).toBeInTheDocument();
    // Sans autre départ proposé, la feuille propose d'annuler la planification.
    expect(within(sheet).queryByText("Autres départs possibles :")).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Annuler le lancement" })).toBeInTheDocument();
  });

  it("un appareil déclaré lancé ne change plus de départ : seulement « Annuler le départ »", async () => {
    // 23/11/2026 : chauffe-eau marqué « C'est lancé », et la feuille proposait encore d'autres
    // départs et « Annuler le lancement ».
    vi.setSystemTime(new Date("2026-10-17T09:00:00"));
    const user = userEvent.setup();
    const calls = mockChoices();
    const onChanged = vi.fn();
    renderTimeline({ ...TODAY.timeline, rows: [MISSED] }, 9, {
      choices: { "Sèche-linge": { alternatives: [{ start_min: 780, cost_eur_delta: 0, import_kwh_delta: 0 }], chosen: false } },
      onChanged,
      declared: ["Sèche-linge"],
    });

    await user.click(screen.getByRole("button", { name: "Prévu 10h → 11h : Sèche-linge, 1,00 kWh" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByText(/Sèche-linge : départ confirmé/)).toBeInTheDocument();
    expect(within(sheet).queryByText("Autres départs possibles :")).toBeNull();
    expect(within(sheet).queryByLabelText("Autre heure de départ :")).toBeNull();
    expect(within(sheet).queryByRole("button", { name: "Annuler le lancement" })).toBeNull();

    await user.click(within(sheet).getByRole("button", { name: "Annuler le départ" }));
    expect(calls.some((call) => call.method === "DELETE" && call.url.startsWith("api/planning/launched/"))).toBe(true);
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("ouvre la feuille des autres départs d'un équipement pas encore lancé", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE] }, 14.5, { choices: CHOICES, onChanged: () => undefined });

    const planned = screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" });
    expect(planned).toHaveClass("tl-pickable");
    await user.click(planned);

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Départ de Sèche-linge" })).toBeInTheDocument();
    expect(within(sheet).getByText("Prévu 16h → 17h : 1,00 kWh")).toBeInTheDocument();
    expect(within(sheet).getByText("Autres départs possibles :")).toBeInTheDocument();
    expect(within(sheet).getAllByRole("button", { name: /Choisir le départ de/ })).toHaveLength(2);
  });

  it("choisit un autre départ depuis la feuille, puis relance le calcul", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const calls = mockChoices();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE] }, 14.5, { choices: CHOICES, onChanged });

    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    await user.click(screen.getByRole("button", { name: /Choisir le départ de 19h/ }));

    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "api/planning/choices"],
      ["GET", "api/planning/settled"],
    ]);
    expect(calls[0].body).toEqual({ device: "Sèche-linge", start_min: 1140 });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull(); // la feuille se ferme, le plan recalcule
  });

  it("choisit une heure libre pour aujourd'hui, seulement parmi les heures à venir", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const calls = mockChoices();
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE] }, 14.5, { choices: CHOICES, onChanged: vi.fn() });

    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    const hours = within(screen.getByRole("combobox", { name: "Autre heure de départ :" })).getAllByRole("option");
    expect(hours[0]).toHaveTextContent("13h");
    await user.selectOptions(screen.getByRole("combobox"), "20");
    await user.click(screen.getByRole("button", { name: "Démarrer à 20h" }));

    expect(calls[0].body).toEqual({ device: "Sèche-linge", start_min: 1200 });
  });

  it("change le départ d'un jour à venir (demain, J+2…) à toute heure, sans bouton Annuler", async () => {
    vi.setSystemTime(new Date("2026-10-17T22:00:00"));
    const calls = mockChoices();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE] }, null, {
      choices: { "Sèche-linge": { alternatives: [], chosen: true } },
      onChanged,
      day: "2026-10-18",
    });

    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).queryByRole("button", { name: "Annuler le lancement" })).toBeNull();
    expect(within(within(sheet).getByRole("combobox")).getAllByRole("option")).toHaveLength(24); // 0h à 23h
    await user.selectOptions(within(sheet).getByRole("combobox"), "1");
    await user.click(within(sheet).getByRole("button", { name: "Démarrer à 1h" }));

    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "api/planning/choices"],
      ["GET", "api/planning/settled"],
    ]);
    expect(calls[0].body).toEqual({ device: "Sèche-linge", start_min: 60, day: "2026-10-18" });
    expect(onChanged).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    await user.click(screen.getByRole("button", { name: "Revenir au choix du calcul" }));
    expect(calls[2].url).toBe("api/planning/choices/S%C3%A8che-linge?day=2026-10-18");
  });

  it("coupe à minuit un cycle qui finit le lendemain, et montre la suite de celui de la veille", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const user = userEvent.setup();
    const heater = {
      device: "Chauffe-eau",
      kind: "cycle",
      planned: [
        { start_hour: 0, end_hour: 1, energy_kwh: 0.6, action: null, mode: null, carried: true },
        { start_hour: 22, end_hour: 25, energy_kwh: 3, action: null, mode: null },
      ],
      actual: [],
    } as unknown as Timeline["rows"][number];
    renderTimeline({ ...TODAY.timeline, rows: [heater] }, 14.5, {
      choices: { "Chauffe-eau": { alternatives: [], chosen: false } },
      onChanged: () => undefined,
    });

    const evening = screen.getByRole("button", { name: "Prévu 22h → 1h : Chauffe-eau #2, 3,00 kWh" });
    // De 22 h à minuit : 2/24 de la piste (l'écriture du nombre varie selon jsdom).
    expect(Number(/max\(3px, ([\d.]+)%\)/.exec(evening.style.width)?.[1])).toBeCloseTo(100 / 12, 3);
    expect(evening).toHaveClass("tl-pickable");
    const carried = screen.getByRole("button", { name: "Suite de la veille 0h → 1h : Chauffe-eau #1, 0,60 kWh" });
    expect(carried).not.toHaveClass("tl-pickable");
    await user.click(carried);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ne prend pas la suite mesurée du cycle de la veille pour le lancement du cycle du soir", () => {
    // 07/12/2026 : chauffe-eau lancé la veille à 22 h, mesuré de 0 h à 3 h 40, replanifié à 22 h.
    vi.setSystemTime(new Date("2026-10-17T07:00:00"));
    const heater = {
      device: "Chauffe-eau",
      kind: "cycle",
      planned: [
        { start_hour: 0, end_hour: 1.35, energy_kwh: 1.2, action: null, mode: null, carried: true },
        { start_hour: 22, end_hour: 25, energy_kwh: 3, action: null, mode: null },
      ],
      actual: [{ start_hour: 0, end_hour: 3.6667, energy_kwh: 3.2, action: null, mode: null }],
    } as unknown as Timeline["rows"][number];
    renderTimeline({ ...TODAY.timeline, rows: [heater] }, 7, {
      choices: { "Chauffe-eau": { alternatives: [], chosen: false } },
      onChanged: () => undefined,
    });

    const evening = screen.getByRole("button", { name: "Prévu 22h → 1h : Chauffe-eau #2, 3,00 kWh" });
    expect(evening).toHaveClass("tl-pickable");
  });

  it("suite mesurée d'un cycle de la veille : l'énergie du jour, et le cycle entier dans la bulle", async () => {
    vi.setSystemTime(new Date("2026-10-17T00:15:00"));
    const user = userEvent.setup();
    const heater = {
      device: "Chauffe-eau",
      kind: "cycle",
      planned: [{ start_hour: 0, end_hour: 1.2167, energy_kwh: 0.88, action: null, mode: null, carried: true }],
      actual: [
        { start_hour: 0, end_hour: 0.25, energy_kwh: 0.15, action: null, mode: null, since_hour: 22, whole_kwh: 1.3 },
      ],
    } as unknown as Timeline["rows"][number];
    renderTimeline({ ...TODAY.timeline, rows: [heater], statuses: [] }, 0.25);

    // « Réel 0h01 → 0h15, 0,15 kWh » se lisait comme un nouveau cycle.
    const measured = screen.getByRole("button", { name: "Réel 22h (la veille) → 0h15 : Chauffe-eau, 0,15 kWh (1,30 kWh depuis la veille)" });
    await user.click(measured);
    const row = within(screen.getByRole("status"))
      .getAllByRole("row")
      .find((one) => one.textContent?.includes("Chauffe-eau")) as HTMLElement;
    expect(row).toHaveTextContent("22h (la veille) → 0h15 1,30");
    expect(document.body).toHaveTextContent("0,2 kWh mesurés");
  });

  it("montre jusqu'à minuit une activité mesurée qui passe minuit (vue Hier)", () => {
    const heater = {
      device: "Chauffe-eau",
      kind: "cycle",
      planned: [{ start_hour: 22, end_hour: 25.3, energy_kwh: 3.2, action: null, mode: null }],
      actual: [{ start_hour: 22, end_hour: 24, energy_kwh: 2.1, action: null, mode: null }],
    } as unknown as Timeline["rows"][number];
    renderTimeline({ ...TODAY.timeline, rows: [heater] }, null);

    const measured = screen.getByRole("button", { name: /^Réel 22h → 24h/ });
    expect(Number(/max\(3px, ([\d.]+)%\)/.exec(measured.style.width)?.[1])).toBeCloseTo(100 / 12, 3);
  });

  it("annule le départ choisi depuis la feuille (retour au choix du calcul)", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const calls = mockChoices();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE] }, 14.5, {
      choices: { "Sèche-linge": { alternatives: [], chosen: true } },
      onChanged,
    });

    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    await user.click(screen.getByRole("button", { name: "Revenir au choix du calcul" }));

    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["DELETE", "api/planning/choices/S%C3%A8che-linge"],
      ["GET", "api/planning/settled"],
    ]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("lit les autres départs dans les explications du plan du jour", () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const view = {
      ...TODAY,
      timeline: { ...TODAY.timeline, rows: [FUTURE] },
      explanations: [
        {
          device: "Sèche-linge",
          text: "Placé à 16h.",
          explanation: {
            alternatives: [
              { debut_min: 1140, ecart_cout_eur: -0.099, ecart_soutirage_kwh: -0.732 },
              { debut_min: 600, ecart_cout_eur: 0.4, ecart_soutirage_kwh: 1 }, // déjà passé : écarté
            ],
            choisi: true,
          },
        },
        // La batterie et la filtration (piscine) ne sont pas des cycles : jamais de feuille.
        { device: "Piscine", text: "Toute la journée." },
      ],
    } as unknown as DayView;

    expect(startChoices(view)).toEqual({
      "Sèche-linge": {
        alternatives: [{ start_min: 1140, cost_eur_delta: -0.099, import_kwh_delta: -0.732 }],
        chosen: true,
      },
    });
    const [dryer, ...rest] = view.explanations;
    const after = { ...view, explanations: [{ ...dryer, explanation: { ...dryer.explanation, apres_min: 756 } }, ...rest] };
    expect(startChoices(after)["Sèche-linge"].after).toBe(756);
  });

  it("deux cycles du même équipement : une ligne, et chaque cycle a sa feuille et son Annuler", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const user = userEvent.setup();
    const calls = mockChoices();
    // Le premier lave-linge a tourné à 10h05 ; le second est prévu à 16h.
    const twice = {
      device: "Lave-linge",
      kind: "cycle" as const,
      planned: [
        { start_hour: 10, end_hour: 11.5, energy_kwh: 1, action: null, mode: null, cycle: "Lave-linge" },
        { start_hour: 16, end_hour: 17.5, energy_kwh: 1, action: null, mode: null, cycle: "Lave-linge #2" },
      ],
      actual: [
        { start_hour: 7, end_hour: 7.25, energy_kwh: 0.06, action: null, mode: null },
        { start_hour: 10.0833, end_hour: 11.5, energy_kwh: 1, action: null, mode: null },
      ],
    };
    const statuses = [
      { device: "Lave-linge", appliance: "Lave-linge", status: "on_time", actual_start_min: 605 },
      { device: "Lave-linge #2", appliance: "Lave-linge", status: "planned", actual_start_min: null },
    ];
    const view = {
      ...TODAY,
      timeline: { ...TODAY.timeline, rows: [twice], statuses },
      explanations: [
        { device: "Lave-linge", text: "Lancé à 10h05." },
        {
          device: "Lave-linge #2",
          text: "Placé à 16h.",
          explanation: { alternatives: [{ debut_min: 1080, ecart_cout_eur: 0.1, ecart_soutirage_kwh: 0.2 }] },
        },
      ],
    } as unknown as DayView;
    const choices = startChoices(view);
    expect(Object.keys(choices)).toEqual(["Lave-linge", "Lave-linge #2"]);
    expect(choices["Lave-linge #2"].alternatives).toHaveLength(1);

    renderTimeline(view.timeline, 14.5, { choices, onChanged: () => undefined });
    expect(screen.getAllByLabelText("Lave-linge")).toHaveLength(1); // une seule ligne

    // La légende dit de quel cycle il s'agit ; le mesuré aussi, d'après le bilan du serveur.
    expect(screen.getByRole("button", { name: "Réel 10h05 → 11h30 : Lave-linge #1, 1,00 kWh" })).toBeInTheDocument();
    // Activité qui n'est le démarrage d'aucun cycle : le nom de l'équipement seul.
    expect(screen.getByRole("button", { name: "Réel 7h → 7h15 : Lave-linge, 0,06 kWh" })).toBeInTheDocument();
    // Le cycle déjà fait ne se déplace plus ; le second, pas encore lancé, s'ouvre.
    const done = screen.getByRole("button", { name: "Prévu 10h → 11h30 : Lave-linge #1, 1,00 kWh" });
    expect(done).not.toHaveClass("tl-pickable");
    const second = screen.getByRole("button", { name: "Prévu 16h → 17h30 : Lave-linge #2, 1,00 kWh" });
    expect(second).toHaveClass("tl-pickable");
    await user.click(second);

    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Départ de Lave-linge #2" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Annuler le lancement" }));
    const cancelled = calls.find((call) => call.url.endsWith("api/planning/cancelled"));
    expect(cancelled?.body).toEqual({ device: "Lave-linge #2" });
  });

  it("annule la planification depuis la feuille, puis la rétablit depuis la frise", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const calls = mockChoices();
    const onChanged = vi.fn();
    const user = userEvent.setup();
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE], cancelled: ["Lave-linge"] }, 14.5, {
      choices: { ...CHOICES, "Lave-linge": { alternatives: [], chosen: false } },
      onChanged,
    });

    // « Annuler » dans la feuille du départ.
    await user.click(screen.getByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    await user.click(screen.getByRole("button", { name: "Annuler le lancement" }));
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "api/planning/cancelled"],
      ["GET", "api/planning/settled"],
    ]);
    expect(calls[0].body).toEqual({ device: "Sèche-linge" });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // « Rétablir » sous la frise, pour un équipement annulé plus tôt dans la journée.
    await user.click(screen.getByRole("button", { name: "Rétablir Lave-linge" }));
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "api/planning/cancelled"],
      ["GET", "api/planning/settled"],
      ["DELETE", "api/planning/cancelled/Lave-linge"],
      ["GET", "api/planning/settled"],
    ]);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("ne rétablit que sur la vue Aujourd'hui (sans choix possibles, rien n'est affiché)", () => {
    renderTimeline({ ...TODAY.timeline, rows: [FUTURE], cancelled: ["Lave-linge"] }, 14.5);
    expect(screen.queryByRole("button", { name: /Rétablir/ })).toBeNull();
  });

  it("relie le cycle d'un équipement à celui qu'il suit : plein s'il est lancé, pointillé sinon", () => {
    const cycle = (start: number, end: number) => ({
      start_hour: start,
      end_hour: end,
      energy_kwh: 1,
      action: null,
      mode: null,
    });
    renderTimeline(
      {
        ...TODAY.timeline,
        rows: [
          { device: "Lave-linge", kind: "cycle", planned: [], actual: [cycle(3, 4.25), cycle(10, 11.75)] },
          {
            device: "Sèche-linge",
            kind: "cycle",
            planned: [cycle(17, 19)],
            actual: [cycle(12, 14)],
            follows: "Lave-linge",
          },
        ],
        statuses: [],
        links: [
          { source: "Lave-linge", target: "Sèche-linge", from_hour: 4.25, to_hour: 12, started: true },
          { source: "Lave-linge", target: "Sèche-linge", from_hour: 11.75, to_hour: 17, started: false },
        ],
      },
      14.5,
    );

    // Premier morceau : un par liaison, depuis la fin du cycle suivi.
    const outs = [...document.querySelectorAll<HTMLElement>(".tl-link-across")];
    expect(outs.map((out) => out.classList.contains("tl-link-dashed"))).toEqual([false, true]);
    const percent = (piece: HTMLElement, name: string) => parseFloat(piece.style.getPropertyValue(name));
    // De la fin du cycle suivi au début de celui qui suit, en parts de la journée.
    expect(percent(outs[0], "--x1")).toBeCloseTo((4.25 / 24) * 100);
    expect(percent(outs[0], "--x2")).toBeCloseTo((12 / 24) * 100);
    expect(percent(outs[1], "--x1")).toBeCloseTo((11.75 / 24) * 100);
    expect(percent(outs[1], "--x2")).toBeCloseTo((17 / 24) * 100);
    // Une seule descente par liaison, dans l'espace libre : entre la fin de la première lessive
    // et le début de la seconde (10 h), puis entre la fin du séchage mesuré (14 h) et 17 h.
    expect(percent(outs[0], "--via")).toBeCloseTo(((4.25 + 10) / 2 / 24) * 100);
    expect(percent(outs[1], "--via")).toBeCloseTo(((14 + 17) / 2 / 24) * 100);
    // Deux morceaux par liaison, tracés dans la piste du sèche-linge ; décor pour un lecteur
    // d'écran, la dépendance est dite dans le nom de la ligne et dans la légende.
    const pieces = [...document.querySelectorAll(".tl-link")];
    expect(
      pieces.map((piece) => piece.className.replace(/tl-link-dashed /, "").replace("tl-link tl-link-", "")),
    ).toEqual(["across", "into", "across", "into"]);
    for (const piece of pieces) {
      expect(piece.getAttribute("aria-hidden")).toBe("true");
      expect(piece.closest(".tl-row")?.getAttribute("aria-label")).toBe("Sèche-linge");
    }
    expect(screen.getByText("démarre après Lave-linge")).toBeTruthy();
    expect(screen.getByText(/À la suite d'un autre équipement/)).toBeTruthy();
  });

  it("ne trace aucune liaison et n'en parle pas quand le plan n'en a pas", () => {
    renderTimeline(TODAY.timeline, 14.5);
    expect(document.querySelector(".tl-link")).toBeNull();
    expect(screen.queryByText(/À la suite/)).toBeNull();
  });

  it("pose la charge réseau proposée sur la ligne de la batterie, sans la décharge prévue (issue 462)", () => {
    stubTrackWidth(960);
    const battery = {
      device: "Batterie",
      kind: "battery",
      planned: [
        { start_hour: 10, end_hour: 17, energy_kwh: 2.7, action: "charge", mode: null },
        { start_hour: 17, end_hour: 23, energy_kwh: 2.6, action: "discharge", mode: null },
      ],
      actual: [],
    } as unknown as Timeline["rows"][number];
    render(
      <I18nProvider>
        <TimelineCard
          timeline={{ ...TODAY.timeline, rows: [battery] }}
          readingHour={null}
          day="2026-10-18"
          proposals={[
            { kind: "grid", day: "2026-10-18", from_hour: 3, to_hour: 6, cost_eur: 0.35, max_percent: 100, full_hour: 14, energy_kwh: 3.1 },
          ]}
        />
      </I18nProvider>,
    );

    const grid = screen.getByRole("button", { name: /^Proposé : charge réseau de 3h à 6h/ });
    expect(grid).toHaveClass("tl-proposed", "tl-proposed-grid");
    expect(grid.getAttribute("aria-label")?.replace(/\s/g, " ")).toBe(
      "Proposé : charge réseau de 3h à 6h · environ 0,35 € de plus · pleine vers 14h · à régler dans l'application de la batterie",
    );
    expect(grid).toHaveTextContent("réseau 3,1 kWh");
    expect(screen.getByRole("button", { name: /^Prévu 10h → 17h : charge/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /décharge/ })).toBeNull();
    expect(screen.getByText("100 % proposé")).toBeInTheDocument();
  });

  it("ajoute la ligne de la batterie quand le plan n'y prévoit rien (16/12/2026)", () => {
    const heater = TODAY.timeline.rows.find((row) => row.kind !== "battery")!;
    render(
      <I18nProvider>
        <TimelineCard
          timeline={{ ...TODAY.timeline, rows: [heater] }}
          readingHour={null}
          day="2026-10-18"
          proposals={[
            { kind: "grid", day: "2026-10-18", from_hour: 1, to_hour: 6, cost_eur: 0, max_percent: 100, full_hour: 6, energy_kwh: 4.5 },
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: /^Proposé : charge réseau de 1h à 6h/ })).toBeInTheDocument();
    expect(screen.getByText("Batterie")).toBeInTheDocument();
  });

  it("montre l'option programmée en bloc plein, sans retirer la décharge prévue (lot 5)", () => {
    const battery = {
      device: "Batterie",
      kind: "battery",
      planned: [{ start_hour: 17, end_hour: 23, energy_kwh: 2.6, action: "discharge", mode: null }],
      actual: [],
    } as unknown as Timeline["rows"][number];
    render(
      <I18nProvider>
        <TimelineCard
          timeline={{ ...TODAY.timeline, rows: [battery] }}
          readingHour={null}
          day="2026-10-18"
          programmed={{ kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100, energy_kwh: 4.5 }}
          // L'avis gardé peut encore la proposer jusqu'au calcul suivant : elle la remplace.
          proposals={[
            { kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100, full_hour: 6, energy_kwh: 4.5 },
          ]}
        />
      </I18nProvider>,
    );

    const grid = screen.getByRole("button", { name: /^Programmée : charge réseau de 4h à 6h/ });
    expect(grid).toHaveClass("tl-proposed-grid", "tl-programmed");
    expect(grid.getAttribute("aria-label")).toBe("Programmée : charge réseau de 4h à 6h · script lancé à 4h, puis à 6h");
    expect(screen.getByRole("button", { name: /^Prévu 17h → 23h : décharge/ })).toBeInTheDocument();
    expect(screen.queryByText("100 % proposé")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Proposé/ })).toBeNull();
  });

  it("au clic sur l'heure d'une charge confirmée, la donne comme prévue (17/12/2026)", async () => {
    const user = userEvent.setup();
    const battery = { device: "Batterie", kind: "battery", planned: [], actual: [] } as unknown as Timeline["rows"][number];
    render(
      <I18nProvider>
        <TimelineCard
          timeline={{ ...TODAY.timeline, rows: [battery] }}
          readingHour={null}
          day="2026-10-18"
          programmed={{ kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100, energy_kwh: 3 }}
          byHand
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: /^Confirmée : charge réseau de 4h à 6h/ }));
    const status = screen.getByRole("status");
    // « Rien de prévu ni de mesuré » disait l'heure vide alors que le plan compte la charge.
    expect(status).not.toHaveTextContent("Rien de prévu");
    expect(status).toHaveTextContent("Batterie charge 4h → 6h 3,00");
  });

  it("ne retire la décharge que sur les heures de la plage sans décharge proposée", () => {
    const battery = {
      device: "Batterie",
      kind: "battery",
      planned: [{ start_hour: 0, end_hour: 12, energy_kwh: 1.2, action: "discharge", mode: null }],
      actual: [],
    } as unknown as Timeline["rows"][number];
    render(
      <I18nProvider>
        <TimelineCard
          timeline={{ ...TODAY.timeline, rows: [battery] }}
          readingHour={null}
          day="2026-10-18"
          proposals={[
            { kind: "hold", day: "2026-10-18", from_hour: 6, to_hour: 13, cost_eur: 0.4, max_percent: 100, full_hour: 15 },
          ]}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: /^Prévu 0h → 6h : décharge, 0,60 kWh/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Proposé : pas de décharge de 6h à 13h/ })).toHaveClass("tl-proposed-hold");
  });
});
