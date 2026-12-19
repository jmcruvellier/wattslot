// Agenda d'un jour (lot 6b.4).

import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import Agenda from "./Agenda";
import { agenda, firstUpcoming, sunWindow } from "./agendaEntries";
import { TODAY } from "./testViews";
import type { DayView } from "./types";

const TOMORROW: DayView = { ...TODAY, kind: "tomorrow" };

describe("construction de l'agenda", () => {
  it("lit la frise prévue comme des actions datées, triées par heure", () => {
    const entries = agenda(TOMORROW); // la batterie vient du plan ; le lave-linge est lancé à 10h05
    expect(entries.map((entry) => [entry.kind, entry.minute])).toEqual([
      ["battery_charge", 540],
      ["cycle", 605],
      ["runtime", 660],
      ["battery_max", 960],
    ]);
    expect(entries[2]).toMatchObject({ device: "Piscine", end: 900, mode: "eco" });
  });

  it("n'annonce pas la fin d'un cycle commencé la veille, et garde la fin le lendemain", () => {
    const view: DayView = {
      ...TODAY,
      timeline: {
        ...TODAY.timeline,
        rows: [
          {
            device: "Chauffe-eau",
            kind: "cycle",
            planned: [
              { start_hour: 0, end_hour: 1, energy_kwh: 0.6, action: null, mode: null, carried: true },
              { start_hour: 22, end_hour: 25, energy_kwh: 3, action: null, mode: null },
            ],
            actual: [],
          },
        ],
      },
    };
    const cycles = agenda(view).filter((entry) => entry.kind === "cycle");
    expect(cycles.map((entry) => [entry.minute, entry.end])).toEqual([[1320, 1500]]);
  });

  it("numérote le premier cycle d'un équipement qui en a plusieurs dans la journée", () => {
    // 28/11/2026 : « Sèche Linge » puis « Sèche Linge #2 » dans « La journée ».
    const rows = TOMORROW.timeline.rows.map((row) =>
      row.device === "Lave-linge"
        ? {
            ...row,
            actual: [],
            planned: [
              { ...row.planned[0], cycle: "Lave-linge" },
              { ...row.planned[0], start_hour: 15, end_hour: 16.5, cycle: "Lave-linge #2" },
            ],
          }
        : row,
    );
    const cycles = agenda({ ...TOMORROW, timeline: { ...TOMORROW.timeline, rows } }).filter(
      (entry) => entry.kind === "cycle",
    );

    // Le nom affiché est numéroté ; l'identité, que prennent les actions, ne change pas.
    expect(cycles.map((entry) => (entry.kind === "cycle" ? [entry.device, entry.label] : []))).toEqual([
      ["Lave-linge", "Lave-linge #1"],
      ["Lave-linge #2", "Lave-linge #2"],
    ]);
  });

  it("range un cycle lancé à l'heure de son départ réel, pas à celle annoncée", () => {
    // 19/12/2026 : deux sèche-linges, le second annoncé à 19 h, lancé à 14 h 01, fini à 16 h 44.
    const bar = { energy_kwh: 1.1, action: null, mode: null };
    const status = { ...TODAY.timeline.statuses[0], status: "shifted" as const };
    const view = {
      ...TODAY,
      timeline: {
        ...TODAY.timeline,
        rows: [
          {
            device: "Sèche-linge",
            kind: "cycle" as const,
            planned: [
              { ...bar, start_hour: 11, end_hour: 13.5, cycle: "Sèche-linge", launched: true },
              { ...bar, start_hour: 19, end_hour: 21.5, cycle: "Sèche-linge #2", launched: true },
            ],
            actual: [
              { ...bar, start_hour: 11.3833, end_hour: 13.9667 },
              { ...bar, start_hour: 14.0247, end_hour: 16.7333 },
            ],
          },
        ],
        statuses: [
          { ...status, device: "Sèche-linge", actual_start_min: 683 },
          { ...status, device: "Sèche-linge #2", actual_start_min: 841 },
        ],
      },
    };
    const entries = agenda(view);
    const cycles = entries.filter((entry) => entry.kind === "cycle");
    expect(cycles.map((entry) => [entry.label, entry.minute, entry.end, entry.launched])).toEqual([
      ["Sèche-linge #1", 683, 838, true],
      ["Sèche-linge #2", 841, 1004, true],
    ]);
    // À 18 h 59, plus aucun appareil n'est à venir.
    expect(entries.slice(firstUpcoming(entries, 1139)).some((entry) => entry.kind === "cycle")).toBe(false);
  });

  it("joint son explication à chaque appareil", () => {
    const view = { ...TODAY, explanations: [{ device: "Lave-linge", text: "Au plus fort du soleil." }] };
    expect(agenda(view)[1]).toMatchObject({ device: "Lave-linge", explanation: "Au plus fort du soleil." });
  });

  it("à la même heure : les appareils, puis le maximum de la batterie avant son relais", () => {
    const [battery, washer] = TODAY.timeline.rows;
    const view: DayView = {
      ...TOMORROW,
      summary: { ...TODAY.summary, soc_max_hour: 15, soc_max_percent: 32 },
      timeline: {
        ...TODAY.timeline,
        statuses: [], // lave-linge pas lancé
        rows: [
          {
            ...battery,
            planned: [
              { start_hour: 15, end_hour: 20, energy_kwh: 1, action: "discharge", mode: null },
              { start_hour: 9, end_hour: 15, energy_kwh: 2, action: "charge", mode: null },
            ],
          },
          { ...washer, planned: [{ start_hour: 15, end_hour: 16, energy_kwh: 1, action: null, mode: null }] },
        ],
      },
    };
    expect(agenda(view).map((entry) => [entry.kind, entry.minute])).toEqual([
      ["battery_charge", 540],
      ["cycle", 900],
      ["battery_max", 900],
      ["battery_discharge", 900],
    ]);
  });

  it("aujourd'hui : la batterie d'après ses mesures jusqu'au relevé, d'après le plan ensuite", () => {
    // Relevé à 14 h 30. Charge prévue de 9 h à 16 h, mesurée de 9 h 15 à 14 h 15 : une seule
    // ligne, du début mesuré à la fin prévue ; le relais du soir reste celui du plan.
    const [battery, ...others] = TODAY.timeline.rows;
    const view: DayView = {
      ...TODAY,
      timeline: {
        ...TODAY.timeline,
        rows: [
          {
            ...battery,
            planned: [
              { start_hour: 9, end_hour: 16, energy_kwh: 3, action: "charge", mode: null },
              { start_hour: 19, end_hour: 23, energy_kwh: 2, action: "discharge", mode: null },
            ],
            actual: [
              { start_hour: 9.25, end_hour: 14.25, energy_kwh: 2.1, action: "charge", mode: null },
              { start_hour: 12, end_hour: 12.1, energy_kwh: 0.02, action: "discharge", mode: null }, // trop petit
            ],
          },
          ...others,
        ],
      },
    };
    const moves = agenda(view).filter((entry) => entry.kind === "battery_charge" || entry.kind === "battery_discharge");
    expect(moves.map((entry) => [entry.kind, entry.minute, "end" in entry ? entry.end : null])).toEqual([
      ["battery_charge", 555, 960],
      ["battery_discharge", 1140, 1380],
    ]);
  });

  it("hier : le plus haut niveau vient des mesures, à sa place parmi les phases mesurées", () => {
    // 22/11/2026 : le plan gardé prévoyait la décharge dès 15 h, la batterie a chargé jusqu'à
    // 16 h ; l'agenda disait « 15 h prend le relais » puis « 16 h au plus haut ».
    const [battery, ...others] = TODAY.timeline.rows;
    const view: DayView = {
      ...TODAY,
      kind: "yesterday",
      summary: { ...TODAY.summary, soc_max_hour: 15, soc_max_percent: 55 },
      hours: TODAY.hours.map((hour) => ({
        ...hour,
        soc_percent: hour.hour === 14 ? 55 : 20,
        soc_actual_percent: hour.hour === 15 ? 60 : hour.hour < 15 ? 20 + hour.hour : 30,
      })),
      timeline: {
        ...TODAY.timeline,
        rows: [
          {
            ...battery,
            planned: [
              { start_hour: 9, end_hour: 15, energy_kwh: 3, action: "charge", mode: null },
              { start_hour: 15, end_hour: 24, energy_kwh: 2, action: "discharge", mode: null },
            ],
            actual: [
              { start_hour: 9.25, end_hour: 16, energy_kwh: 3.2, action: "charge", mode: null },
              { start_hour: 16, end_hour: 22, energy_kwh: 2.4, action: "discharge", mode: null },
            ],
          },
          ...others,
        ],
      },
    };
    const battery_story = agenda(view)
      .filter((entry) => entry.kind.startsWith("battery"))
      .map((entry) => [entry.kind, entry.minute]);
    expect(battery_story).toEqual([
      ["battery_charge", 555],
      ["battery_max", 960],
      ["battery_discharge", 960],
    ]);
    expect(agenda(view).find((entry) => entry.kind === "battery_max")).toMatchObject({ percent: 60 });
  });

  it("place le plus haut niveau juste avant une décharge commencée dans la même heure", () => {
    // Le niveau n'est connu qu'en fin d'heure (18 h) ; la décharge mesurée commence à 17 h 55.
    const [battery, ...others] = TODAY.timeline.rows;
    const view: DayView = {
      ...TODAY,
      kind: "yesterday",
      hours: TODAY.hours.map((hour) => ({
        ...hour,
        soc_percent: 20,
        soc_actual_percent: hour.hour === 17 ? 100 : 40,
      })),
      timeline: {
        ...TODAY.timeline,
        rows: [
          {
            ...battery,
            planned: [],
            actual: [
              { start_hour: 9, end_hour: 17.8, energy_kwh: 4, action: "charge", mode: null },
              { start_hour: 17.92, end_hour: 21.5, energy_kwh: 4, action: "discharge", mode: null },
            ],
          },
          ...others,
        ],
      },
    };
    const story = agenda(view)
      .filter((entry) => entry.kind.startsWith("battery"))
      .map((entry) => [entry.kind, entry.minute]);
    expect(story).toEqual([
      ["battery_charge", 540],
      ["battery_max", 1075],
      ["battery_discharge", 1075],
    ]);
  });

  it("sans batterie ni rien à placer : un agenda vide", () => {
    const view = { ...TODAY, battery_capacity_kwh: null, timeline: { ...TODAY.timeline, rows: [] } };
    expect(agenda(view)).toEqual([]);
  });

  it("trouve la plage de soleil et la première action à venir", () => {
    expect(sunWindow(TODAY)).toEqual([8, 18]);
    expect(sunWindow({ ...TODAY, hours: TODAY.hours.map((h) => ({ ...h, production_kwh: 0 })) })).toBeNull();
    const entries = agenda(TODAY);
    expect(firstUpcoming(entries, 0)).toBe(0);
    expect(firstUpcoming(entries, 630)).toBe(2);
    expect(firstUpcoming(entries, 23 * 60)).toBe(entries.length);
  });
});

describe("Agenda", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // À droite d'un appareil : son énergie prévue, ou « lancé · … » une fois vu dans les mesures.
  const washer = TODAY.timeline.statuses.find((status) => status.device === "Lave-linge");
  const planned = TODAY.timeline.rows.find((row) => row.device === "Lave-linge")?.planned[0].energy_kwh ?? 0;
  const kwh1 = (value: number) => value.toFixed(2).replace(".", ","); // deux décimales, comme la tuile
  const energy =
    washer && washer.actual_start_min !== null
      ? `lancé · ${kwh1(washer.actual_kwh ?? planned)} kWh`
      : `${kwh1(planned)} kWh`;

  function renderAgenda(view: DayView) {
    return render(
      <I18nProvider>
        <Agenda view={view} />
      </I18nProvider>,
    );
  }

  it("liste la journée, une ligne par événement : l'heure, ce qui se passe, la fin ou l'énergie", () => {
    renderAgenda(TOMORROW);
    expect(screen.getByRole("heading", { name: "La journée" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Agenda de la journée" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "9hLa batterie se chargejusqu'à 13h",
      `10h05Lave-linge ${energy}Placé à 10h pour profiter du soleil.`,
      "11hPiscine, 4hVitesse eco",
      "16hBatterie au plus haut, 98 %",
    ]);
    // La raison du créneau est repliée sous la ligne de l'appareil.
    expect(within(list).getByText("Lave-linge").closest("details")).not.toHaveAttribute("open");
    expect(screen.queryByText("Maintenant")).toBeNull(); // demain : pas de repère
  });

  it("ajoute la charge complète proposée ce jour-là, à son heure, puis la batterie pleine (issue 462)", () => {
    const option = {
      kind: "grid" as const,
      day: TOMORROW.day,
      from_hour: 4,
      to_hour: 6,
      cost_eur: 0,
      max_percent: 100,
      full_hour: 6,
      energy_kwh: 2,
    };
    renderAgenda({ ...TOMORROW, full_charge: { due: TOMORROW.day, status: "variant", day: null, options: [option] } });
    const items = within(screen.getByRole("list", { name: "Agenda de la journée" })).getAllByRole("listitem");
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual([
      "4hCharge réseau proposée jusqu'à 6hsans surcoût",
      "6hBatterie pleine, 100 % (avec la proposition)",
    ]);
    expect(items[0]).toHaveClass("agenda-proposed");
  });

  it("donne l'option programmée à son heure, appliquée par le script (lot 5)", () => {
    const option = { kind: "grid" as const, day: TOMORROW.day, from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100, energy_kwh: 2 };
    renderAgenda({ ...TOMORROW, full_charge_programmed: option });
    const items = within(screen.getByRole("list", { name: "Agenda de la journée" })).getAllByRole("listitem");
    expect(items[0].textContent).toBe("4hCharge réseau programmée jusqu'à 6hpar le script");
    expect(items[0]).toHaveClass("agenda-proposed");
  });

  it("donne l'option confirmée comme telle, avec son énergie et le niveau qu'elle laisse (17/12/2026)", () => {
    const option = { kind: "grid" as const, day: TOMORROW.day, from_hour: 1, to_hour: 6, cost_eur: 0, max_percent: 100, energy_kwh: 2 };
    const hours = TOMORROW.hours.map((one) => (one.hour === 5 ? { ...one, soc_percent: 67 } : one));
    renderAgenda({ ...TOMORROW, hours, full_charge_programmed: option, full_charge_by_hand: true });
    const items = within(screen.getByRole("list", { name: "Agenda de la journée" })).getAllByRole("listitem");
    expect(items[0].textContent).toBe("1hCharge réseau confirmée jusqu'à 6h2,0 kWh");
    expect(items.map((item) => item.textContent)).toContain("6hBatterie à 67 %fin de la charge réseau");
  });

  it("sous Hier, « Pourquoi ce plan » ne redit pas le texte du plan, écrit au présent", () => {
    const view: DayView = {
      ...TODAY,
      explanations: [...TODAY.explanations, { device: "Batterie", text: "Autoconsommation de 6 h à 22 h." }],
      recommendation: "Équipements à lancer aujourd'hui : aucun.",
    };
    const { unmount } = render(
      <I18nProvider>
        <Agenda view={{ ...view, kind: "yesterday" }} why />
      </I18nProvider>,
    );
    expect(screen.getByText("Autoconsommation de 6 h à 22 h.")).toBeInTheDocument();
    expect(screen.queryByText(/à lancer aujourd'hui/)).toBeNull();
    unmount();

    render(
      <I18nProvider>
        <Agenda view={view} why />
      </I18nProvider>,
    );
    expect(screen.getByText(/à lancer aujourd'hui/)).toBeInTheDocument();
  });

  it("nomme la batterie dans la langue de l'écran sous « Pourquoi ce plan »", async () => {
    window.localStorage.setItem("wattslot.language", "en");
    try {
      const view: DayView = {
        ...TODAY,
        explanations: [...TODAY.explanations, { device: "Batterie", text: "Self-consumption from 6:00 to 22:00." }],
      };
      render(
        <I18nProvider>
          <Agenda view={view} why />
        </I18nProvider>,
      );
      const text = await screen.findByText("Self-consumption from 6:00 to 22:00.");
      expect(within(text.closest("li")!).getByText("Battery")).toBeInTheDocument();
      expect(screen.queryByText("Batterie")).toBeNull();
    } finally {
      window.localStorage.removeItem("wattslot.language");
    }
  });

  it("dit quand il n'y a rien à lancer", () => {
    renderAgenda({ ...TOMORROW, battery_capacity_kwh: null, timeline: { ...TODAY.timeline, rows: [] } });
    expect(screen.getByText("Rien à lancer ce jour-là.")).toBeInTheDocument();
  });
});
