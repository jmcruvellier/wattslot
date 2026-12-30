// Consommation non attribuée : parts écrites, graphique lu au clavier, et trop peu de jours.

import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { Unattributed, UnattributedPart } from "./data";
import { UnattributedSplit } from "./UnattributedSplit";
import { roundedParts } from "./units";

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

const part = (kind: UnattributedPart["kind"], energy_kwh: number, more: Partial<UnattributedPart> = {}): UnattributedPart => ({ kind, energy_kwh, days: 1, mean_w: null, slots: [], more_slots: false, ...more });
const slot = (start: number, end: number, days = 1) => ({ start, end, days, energy_kwh: 1 });
const DAY: Unattributed = {
  days: 1,
  refining: true,
  parts: [part("base", 3.372, { mean_w: 144 }), part("recurring", 3.127, { slots: [slot(4, 6)] }), part("peak", 0.371, { slots: [slot(13, 14)] }), part("other", 0.178)],
  bars: Array.from({ length: 24 }, (_, start) => ({ start, parts: start === 4 ? { base: 0.151, recurring: 1.308 } : { base: 0.15 } })).filter((bar) => bar.start !== 9),
};

function show(split: Unattributed, energy: number, period: "day" | "month" | "year") {
  render(
    <I18nProvider>
      <UnattributedSplit split={split} energy={energy} period={period} />
    </I18nProvider>,
  );
  return screen.queryAllByRole("listitem").map((item) => item.textContent?.replaceAll("\u00a0", " "));
}

describe("répartition de la consommation non attribuée", () => {
  it("un jour : ce qui est écrit s'additionne au total et à 100 %", () => {
    expect(show(DAY, 7.048, "day")).toEqual([
      "Consommation de fondenviron 140 W en moyenne3,3 kWh48 %",
      "Consommation récurrente4h à 6h3,1 kWh44 %",
      "Pics ponctuels13h à 14h0,4 kWh5 %",
      "Autres consommationspetits écarts au-dessus du fond0,2 kWh3 %",
    ]);
    expect(screen.getByText(/Répartition estimée.*Elle peut encore s'affiner/)).toBeInTheDocument();
  });

  it("chaque barre donne son heure, son total et ses parts, au clavier comme au doigt", async () => {
    show(DAY, 7.048, "day");
    const chart = screen.getByRole("group", { name: "Consommation non attribuée, Heure par heure" });
    chart.focus();
    await userEvent.setup().keyboard("{ArrowRight}".repeat(5));
    expect(within(chart).getByRole("status")).toHaveTextContent(/4h – 5h.*Total 1,46 kWh.*Consommation de fond 0,15 kWh.*Consommation récurrente 1,31 kWh/);
  });

  it("une heure sans mesure le dit, au milieu comme à la fin du jour", async () => {
    show({ ...DAY, bars: DAY.bars.filter((bar) => bar.start < 14) }, 7.048, "day");
    const chart = screen.getByRole("group", { name: "Consommation non attribuée, Heure par heure" });
    chart.focus();
    const user = userEvent.setup();
    await user.keyboard("{ArrowRight}".repeat(10));
    expect(within(chart).getByRole("status")).toHaveTextContent(/^9h – 10hAucune mesure disponible$/);
    await user.keyboard("{ArrowRight}".repeat(14));
    expect(within(chart).getByRole("status")).toHaveTextContent(/^23h – 24hAucune mesure disponible$/);
  });

  it("lue au doigt, la bulle se ferme d'un toucher ailleurs, même après un glissement", () => {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private seen: () => void) {}
      observe() { this.seen(); }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
    show(DAY, 7.048, "day");
    const chart = screen.getByRole("group", { name: "Consommation non attribuée, Heure par heure" });
    fireEvent.pointerDown(chart, { pointerType: "touch", clientX: 100, clientY: 50 });
    fireEvent.pointerUp(chart, { pointerType: "touch", clientX: 160, clientY: 50 });
    expect(within(chart).getByRole("status")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByText("Pics ponctuels"), { pointerType: "touch" });
    expect(within(chart).queryByRole("status")).toBeNull();
  });

  it("un mois : plages avec leurs jours, et profil moyen distinct du jour", () => {
    const month = { ...DAY, days: 29, refining: false, parts: [part("base", 104, { mean_w: 150 }), part("recurring", 53.2, { slots: [slot(4, 6, 18), slot(19, 21, 13)], more_slots: true }), part("peak", 8.6, { days: 13 })] };
    expect(show(month, 165.8, "month").slice(1)).toEqual(["Consommation récurrente4h à 6h, 18 jours sur 29\n19h à 21h, 13 jours sur 29\net à d'autres heures53,2 kWh32 %", "Pics ponctuels13 jours sur 298,6 kWh5 %"]);
    expect(screen.getByText("Profil horaire moyen")).toBeInTheDocument();
    expect(screen.queryByText(/s'affiner/)).toBeNull();
  });

  it("une année : une barre par mois mesuré, et rien d'emprunté au mois voisin", async () => {
    show({ ...DAY, days: 60, bars: [{ start: 11, parts: { base: 98.9 } }, { start: 12, parts: { base: 104, recurring: 53 } }] }, 7, "year");
    const chart = screen.getByRole("group", { name: "Consommation non attribuée, Mois par mois" });
    chart.focus();
    const user = userEvent.setup();
    await user.keyboard("{ArrowRight}");
    expect(within(chart).getByRole("status")).toHaveTextContent(/^janvierAucune mesure disponible$/);
    await user.keyboard("{ArrowRight}".repeat(11));
    expect(within(chart).getByRole("status")).toHaveTextContent(/décembre.*Total 157,0 kWh.*Consommation récurrente 53,0 kWh/);
  });

  it("les parts d'une bulle s'additionnent à son total", async () => {
    show({ ...DAY, days: 20, bars: [{ start: 6, parts: { base: 50.963, recurring: 8.702, peak: 8.872, other: 5.567 } }] }, 74.1, "year");
    const chart = screen.getByRole("group", { name: "Consommation non attribuée, Mois par mois" });
    chart.focus();
    await userEvent.setup().keyboard("{ArrowRight}".repeat(6));
    expect(within(chart).getByRole("status")).toHaveTextContent(/Total 74,1 kWh.*fond 50,9 kWh.*récurrente 8,7 kWh.*ponctuels 8,9 kWh.*Autres consommations 5,6 kWh/);
  });

  it("trop peu de jours : la raison, sans graphique ni part", () => {
    expect(show({ days: 5, parts: [], bars: [], refining: true }, 7, "day")).toEqual([]);
    expect(screen.getByText(/il faut au moins 14 jours mesurés/)).toBeInTheDocument();
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("les plus forts restes complètent la somme", () => {
    expect(roundedParts([106.8, 52.2, 7.0, 11.3], 177.2, 1).reduce((all, value) => all + value, 0)).toBeCloseTo(177.2);
    expect(roundedParts([1, 1, 1], 100, 0)).toEqual([34, 33, 33]);
    expect(roundedParts([0, 0], 0, 1)).toEqual([0, 0]);
  });
});
