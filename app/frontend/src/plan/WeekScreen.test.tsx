import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { WEEK, WEEK_WITHOUT_BATTERY } from "./testViews";
import type { WeekView } from "./types";
import WeekScreen, { WeekDetails } from "./WeekScreen";
import { DEFAULT_LAYOUT, type ViewLayout } from "./layout";

// Recharts mesure son conteneur, ce que jsdom ne sait pas faire : graphique remplacé.
vi.mock("./Charts", () => ({
  WeekChart: ({ points, series, nowIndex }: { points: unknown[]; series: string; nowIndex: number | null }) => (
    <p>
      {series} {points.length} heures, relevé {nowIndex ?? "aucun"}
    </p>
  ),
}));

function renderWeek(view: WeekView, onOpen = vi.fn(), layout: ViewLayout = DEFAULT_LAYOUT.week) {
  render(
    <I18nProvider>
      <WeekScreen view={view} onOpen={onOpen} />
      <WeekDetails view={view} onOpen={onOpen} layout={layout} />
    </I18nProvider>,
  );
  return { onOpen };
}

describe("vue Semaine", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("en-tête, avertissements de l'horizon et un tableau d'une ligne par jour", async () => {
    const user = userEvent.setup();
    renderWeek(WEEK);

    expect(screen.getByText("Semaine du samedi 17 octobre au lundi 19 octobre")).toBeInTheDocument();
    expect(screen.getByText(/Horizon calculé à 13h59 \(à la main\) · calcul en 4,2 s/)).toBeInTheDocument();
    expect(screen.getByText(/Prévision manquante pour le 23 octobre/)).toBeInTheDocument();
    expect(screen.getByText(/ne sont placées que sur demain/)).toBeInTheDocument();
    const table = within(screen.getByRole("region", { name: "Semaine" })).getByRole("table");
    const [head, ...rows] = within(table).getAllByRole("row");
    expect(within(head).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
      "Jour",
      "Météo",
      "Production",
      "Batterie",
      "Achat",
      "dont heures pleines",
      "Surplus",
      "Équipements",
    ]);
    expect(rows).toHaveLength(3); // un jour par ligne, aucun déplié

    const today = rows[0];
    expect(within(today).getByRole("button", { name: "samedi 17" })).toHaveTextContent("sam. 17"); // abrégé sur téléphone
    expect(today).toHaveTextContent("Aujourd'hui");
    expect(today).toHaveTextContent("12,3 kWh");
    expect(today).toHaveTextContent("40 → 55 %maximum 98 %");
    expect(today).toHaveTextContent("0,25 kWh");
    expect(today).toHaveTextContent("Lave-linge");
    expect(within(today).getByTitle(/ensoleillée/)).toBeInTheDocument();

    // Une ligne touchée déplie le détail du jour : équipements et heures, avertissements.
    await user.click(within(rows[1]).getByRole("button", { name: /dimanche 18/ }));
    expect(within(rows[1]).getByRole("button", { name: /dimanche 18/ })).toHaveAttribute("aria-expanded", "true");
    const detail = within(table).getAllByRole("row")[3]; // en-tête, samedi, dimanche, son détail
    expect(detail).toHaveTextContent("Aucun équipement prévu");
    expect(detail).toHaveTextContent(/Sèche-linge reporté/);
    await user.click(within(rows[0]).getByRole("button", { name: /samedi 17/ }));
    expect(within(table).getAllByRole("row")[2]).toHaveTextContent("Lave-linge 10h05–11h30");
    expect(within(table).getAllByRole("row")).toHaveLength(5); // un seul jour déplié à la fois
  });

  it("la semaine en agenda : une ligne par jour", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderWeek(WEEK);
    const rows = within(screen.getByRole("list", { name: "Agenda de la semaine" })).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("sam. 17Aujourd'hui");
    expect(rows[0]).toHaveTextContent("ensoleillée · 12,3 kWh");
    // La batterie du matin au soir, en passant par son plus haut.
    expect(rows[0]).toHaveTextContent("40 → 98 → 55 %");
    expect(rows[0]).toHaveTextContent("Lave-linge 10h05");
    expect(rows[1]).toHaveTextContent("Aucun équipement prévu");
    // Toute la ligne du jour l'ouvre.
    await user.click(within(rows[1]).getByTitle("Ouvrir Demain"));
    expect(onOpen).toHaveBeenCalledWith("tomorrow");
    expect(within(rows[2]).queryByRole("button")).toBeNull();
  });

  it("avec l'entité météo de HA : le temps et les températures de chaque jour", () => {
    // Issue 454 : la pluie n'était qu'une journée « couverte » tirée de la production.
    const rain = {
      condition: "rainy",
      temperature_min: 9,
      temperature_max: 13,
      precipitation: 38.7,
      temperature_unit: "°C",
      precipitation_unit: "mm",
      hours: [],
      now: null,
    };
    const odd = { ...rain, condition: "brume-de-mer", temperature_min: null, temperature_max: 50, temperature_unit: "°F" };
    renderWeek({ ...WEEK, days: [{ ...WEEK.days[0], sky: rain }, { ...WEEK.days[1], sky: odd }, WEEK.days[2]] });

    const rows = within(screen.getByRole("list", { name: "Agenda de la semaine" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("pluie · 9 à 13 °C · 12,3 kWh");
    // Un état inconnu tel que HA le donne, la seule température connue, dans l'unité de l'entité.
    expect(rows[1]).toHaveTextContent("brume-de-mer · 50 °F · 12,3 kWh");
    expect(rows[2]).toHaveTextContent("ensoleillée · 12,3 kWh"); // sans temps de HA : comme avant
  });

  it("résume la batterie et le soleil sur la semaine", () => {
    renderWeek(WEEK);
    const panel = screen.getByRole("heading", { name: "Batterie sur la semaine" }).closest("section") as HTMLElement;
    const total = WEEK.days.reduce((sum, day) => sum + day.production_kwh, 0);
    expect(within(panel).getByText("Au plus haut").closest("div")).toHaveTextContent("98 % · samedi");
    expect(within(panel).getByText("Soleil prévu").closest("div")).toHaveTextContent(
      `${total.toFixed(1).replace(".", ",")} kWh`,
    );
  });

  it("« Voir le détail » ouvre la vue du jour", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderWeek(WEEK);
    const table = screen.getByRole("table");
    await user.click(within(table).getByRole("button", { name: /dimanche 18/ }));
    await user.click(within(table).getByRole("button", { name: /Voir le détail/ }));
    expect(onOpen).toHaveBeenCalledWith("tomorrow");
    await user.click(within(table).getByRole("button", { name: /lundi 19/ }));
    expect(within(table).queryByRole("button", { name: /Voir le détail/ })).toBeNull(); // pas de vue du jour
  });

  it("graphiques de la semaine : production, consommation et SoC", async () => {
    renderWeek(WEEK);
    expect(await screen.findByText("soc 72 heures, relevé 13.5")).toBeInTheDocument();
    expect(screen.getByText("production 72 heures, relevé 13.5")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Consommation prévue" })).toHaveTextContent("Heures creuses");
  });

  it("sans batterie : ni colonne Batterie ni graphique du SoC", async () => {
    renderWeek(WEEK_WITHOUT_BATTERY);
    expect(await screen.findByText("consumption 72 heures, relevé 13.5")).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: "Batterie (SoC prévu)" })).toBeNull();
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).not.toContain("Batterie");
    expect(headers).toContain("Achat");
  });

  it("sans panneaux : ni météo, ni production, ni graphique de production", async () => {
    renderWeek({ ...WEEK, solar: false });
    expect(await screen.findByText("consumption 72 heures, relevé 13.5")).toBeInTheDocument();
    expect(screen.queryByText("production 72 heures, relevé 13.5")).toBeNull();
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).not.toContain("Météo");
    expect(headers).not.toContain("Production");
    expect(headers).not.toContain("Surplus");
    expect(headers).toContain("Achat");
  });

  it("tableau des jours avant les graphiques, production masquée", async () => {
    renderWeek(WEEK, vi.fn(), { order: ["days", "soc", "consumption", "production"], hidden: ["production"] });
    expect(await screen.findByText("soc 72 heures, relevé 13.5")).toBeInTheDocument();
    expect(screen.queryByText(/^production 72/)).toBeNull();
    const region = screen.getByRole("region", { name: "Semaine" });
    const chart = screen.getByRole("article", { name: "Batterie (SoC prévu)" });
    expect(region.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("affiche les jours que le calcul n'a pas atteints, sans données", () => {
    renderWeek({ ...WEEK, missing_days: ["2026-10-20", "2026-10-21"] });

    const agenda = screen.getByRole("list", { name: "Agenda de la semaine" });
    const rows = within(agenda).getAllByRole("listitem");
    expect(rows.at(-2)).toHaveTextContent("mar. 20");
    expect(rows.at(-1)).toHaveTextContent("mer. 21");
    expect(rows.at(-1)).toHaveTextContent("Pas de plan pour ce jour : le calcul s'est arrêté avant");
    expect(screen.getByText("Semaine du samedi 17 octobre au mercredi 21 octobre")).toBeInTheDocument();
    const missing = within(screen.getByRole("table")).getByRole("rowheader", { name: "mardi 20" }).closest("tr")!;
    expect(missing).toHaveTextContent("La cause est expliquée dans Planning, onglet Semaine.");
  });

  it("recommande la plage sans décharge qui atteint la charge complète due (issue 462)", () => {
    renderWeek({
      ...WEEK,
      full_charge: {
        due: "2026-10-19",
        status: "variant",
        day: null,
        options: [
          { kind: "hold", day: "2026-10-18", from_hour: 6, to_hour: 13, cost_eur: 0.4, max_percent: 100, end_percent: 70 },
        ],
      },
    });

    const notice = screen.getByRole("list", { name: "Charge complète" });
    expect(notice).toHaveTextContent(
      "Charge complète due lundi 19. Pour l'atteindre dimanche 18 : pas de décharge de 6h à 13h ce jour-là (environ 0,40 € de plus).",
    );
    // La batterie avec la proposition, et dessous telle qu'elle est réglée.
    expect(screen.getByText("40 → 100 → 70 %")).toBeInTheDocument();
    expect(screen.getByText("réglée telle quelle : 40 → 98 → 55 %")).toBeInTheDocument();
    expect(screen.getByText("proposé : pas de décharge de 6h à 13h")).toBeInTheDocument();
  });

  it("signale l'option programmée sur la ligne de son jour (lot 5)", () => {
    renderWeek({
      ...WEEK,
      full_charge_programmed: { kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100 },
    });
    expect(screen.getByText("programmé : charge réseau de 4h à 6h")).toBeInTheDocument();
  });

  it("prévient quand la charge complète est impossible avant son échéance", () => {
    renderWeek({ ...WEEK, full_charge: { due: "2026-10-19", status: "impossible", day: null, options: [] } });

    expect(screen.getByRole("list", { name: "Charge complète" })).toHaveTextContent(
      "Charge complète due lundi 19 : pas possible d'ici là avec le soleil prévu, même sans décharge.",
    );
    expect(screen.queryByText(/réglée telle quelle/)).not.toBeInTheDocument();
  });

  it("en retard, la charge complète se cherche sur la semaine, sans échéance à donner", () => {
    renderWeek({
      ...WEEK,
      full_charge: {
        due: "2026-10-17",
        status: "variant",
        day: null,
        late: true,
        options: [{ kind: "hold", day: "2026-10-18", from_hour: 6, to_hour: 10, cost_eur: 0.2, max_percent: 100 }],
      },
    });

    expect(screen.getByRole("list", { name: "Charge complète" })).toHaveTextContent(
      "Charge complète en retard. Pour l'atteindre dimanche 18 : pas de décharge de 6h à 10h ce jour-là",
    );
  });

  it("dit « sans surcoût » ou l'économie plutôt qu'un coût nul", () => {
    renderWeek({
      ...WEEK,
      full_charge: {
        due: "2026-10-19",
        status: "variant",
        day: null,
        options: [
          { kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: -0.12, max_percent: 100, energy_kwh: 2 },
          { kind: "hold", day: "2026-10-19", from_hour: 6, to_hour: 13, cost_eur: 0.004, max_percent: 100 },
          { kind: "hold", day: "2026-10-20", from_hour: 6, to_hour: 13, cost_eur: 0, max_percent: 100 },
          { kind: "hold", day: "2026-10-21", from_hour: 6, to_hour: 13, cost_eur: null, max_percent: 100 },
        ],
      },
    });

    const notice = screen.getByRole("list", { name: "Charge complète" });
    expect(within(notice).getAllByRole("listitem").slice(1).map((item) => item.textContent?.replace(/\s/g, " "))).toEqual([
      "dimanche 18 : charge réseau de 4h à 6h, environ 0,12 € d'économie",
      "lundi 19 : pas de décharge de 6h à 13h, moins de 0,01 € de plus",
      "mardi 20 : pas de décharge de 6h à 13h, sans surcoût",
      "mercredi 21 : pas de décharge de 6h à 13h, coût inconnu",
    ]);
  });

  it("donne les options au choix, charge réseau comprise, puis attendre", () => {
    renderWeek({
      ...WEEK,
      full_charge: {
        due: "2026-10-19",
        status: "variant",
        day: null,
        options: [
          { kind: "grid", day: "2026-10-18", from_hour: 2, to_hour: 4, cost_eur: 0.35, max_percent: 100, energy_kwh: 3.1 },
          { kind: "hold", day: "2026-10-19", from_hour: 6, to_hour: 13, cost_eur: 0.4, max_percent: 100 },
          { kind: "wait", day: null, from_hour: null, to_hour: null, cost_eur: null, max_percent: null },
        ],
      },
    });

    const notice = screen.getByRole("list", { name: "Charge complète" });
    expect(notice).toHaveTextContent("Charge complète due lundi 19. Au choix, à régler dans l'application de la batterie :");
    expect(within(notice).getAllByRole("listitem").slice(1).map((item) => item.textContent?.replace(/\s/g, " "))).toEqual([
      "dimanche 18 : charge réseau de 2h à 4h, environ 0,35 € de plus",
      "lundi 19 : pas de décharge de 6h à 13h, environ 0,40 € de plus",
      "attendre : pas assez de soleil cette semaine",
    ]);
    expect(screen.getAllByText("40 → 100 → 55 %")).toHaveLength(2);
    expect(screen.getByText("proposé : charge réseau de 2h à 4h")).toBeInTheDocument();
  });
});
