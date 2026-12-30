// Choix d'un mois : Soleil, Batterie et Réseau n'offraient que le mois affiché (28/12/2026).

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { setHomeTimeZone } from "../i18n/homeTime";
import { TODAY, WEEK } from "../plan/testViews";
import { forgetReads } from "./data";
import NextApp from "./NextApp";
import { lastMeasure } from "./PeriodPicker";
import { dayName, periodsOf, periodStart, shiftPeriod } from "./periods";
import { balance } from "./testData";

const CURRENT = periodStart("month", TODAY.day); // le jour de la maison, celui de la vue
const FIRST = shiftPeriod("month", CURRENT, -15);
const kinds = [
  ["solar", "SolarInstallation", "Panneaux"],
  ["battery", "Battery", "Batterie maison"],
] as const;

function serve(slow = false) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "api/history/first") return Response.json({ since: FIRST });
      if (url.startsWith("api/history/period/")) {
        if (slow) return new Promise<Response>(() => {});
        const start = url.split("start=")[1];
        asked.push(start);
        const empty = start === shiftPeriod("month", CURRENT, -3);
        const one = { ...balance(), hours_missing: 0 };
        return Response.json({
          period: "month",
          start,
          end: start,
          since: FIRST,
          measured_from: empty ? null : `${start}T00:00:00`,
          measured_to: empty ? null : `${start}T23:00:00`,
          solar: true,
          battery: true,
          balance: one,
          previous_cost_eur: null,
          buckets: empty ? [] : [{ start, balance: one }],
          devices: [],
        });
      }
      if (url.startsWith("api/home/entities")) return Response.json([]);
      if (url.startsWith("api/home"))
        return Response.json({
          devices: kinds.map(([key, kind, name]) => ({ key, kind, name, included: true, issues: [], sensors: [], capacity_kwh: 5, custom_type: null, phase: null })),
          types: [],
          supply: null,
        });
      if (url.startsWith("api/views/today")) return Response.json(TODAY);
      if (url.startsWith("api/views/week")) return Response.json(WEEK);
      if (url.startsWith("api/health")) return Response.json({ version: "1.1.0", mode: "standalone", read_only: false, connections: {} });
      return new Response("{}", { status: 404 });
    }),
  );
  return asked;
}

describe("périodes", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    forgetReads();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.location.hash = "";
  });

  it("de la plus récente à la plus ancienne, avec celle affichée même hors limites", () => {
    expect(periodsOf("month", "2025-11-01", "2026-01-01", "2026-02-01")).toEqual(["2026-02-01", "2026-01-01", "2025-12-01", "2025-11-01"]);
    expect(periodsOf("year", "2025-01-01", "2024-01-01", "2026-01-01")).toEqual(["2026-01-01", "2025-01-01", "2024-01-01"]);
  });

  it("l'année est dite pour un jour d'une autre année", () => {
    expect(dayName("2026-06-10", "2026-12-28", "fr")).toBe("Mercredi 10 juin");
    expect(dayName("2025-06-10", "2026-12-28", "fr")).toBe("Mardi 10 juin 2025");
  });

  it("une période mesurée jusqu'à minuit finit à 24h, pas à 0h du même jour", () => {
    setHomeTimeZone("Europe/Paris");
    expect(lastMeasure("2026-12-29T22:00:00Z", "fr")).toEqual({ date: "29 décembre", time: "24h" });
    expect(lastMeasure("2026-12-29T22:00:00Z", "en").time).toBe("24:00");
    expect(lastMeasure("2026-12-29T12:00:00Z", "fr")).toEqual({ date: "29 décembre", time: "14h" });
    setHomeTimeZone(null);
  });

  it("la liste est entière sans attendre le bilan du mois", async () => {
    serve(true);
    window.location.hash = "#/home/device/@grid/months";
    render(
      <I18nProvider>
        <NextApp />
      </I18nProvider>,
    );
    await waitFor(() => expect(within(screen.getByRole("combobox", { name: "Choisir une période" })).getAllByRole("option")).toHaveLength(16));
    expect(screen.getByRole("button", { name: "Précédent" })).toBeEnabled();
  });

  it.each(["solar", "battery", "@grid"])("%s : tous les mois gardés, en accès direct", async (which) => {
    const asked = serve();
    window.location.hash = `#/home/device/${which}/months`;
    render(
      <I18nProvider>
        <NextApp />
      </I18nProvider>,
    );
    const select = () => screen.getByRole("combobox", { name: "Choisir une période" }) as HTMLSelectElement;
    await waitFor(() => expect(within(select()).getAllByRole("option")).toHaveLength(16));
    const values = within(select()).getAllByRole("option").map((item) => (item as HTMLOptionElement).value);
    expect(values[0]).toBe(CURRENT);
    expect(values.at(-1)).toBe(FIRST);
    const previous = () => screen.getByRole("button", { name: "Précédent" });
    const next = () => screen.getByRole("button", { name: "Suivant" });
    expect(next()).toBeDisabled();

    // Le plus ancien, d'un coup : la flèche s'arrête là, et la liste reste entière.
    fireEvent.change(select(), { target: { value: FIRST } });
    expect(select().value).toBe(FIRST);
    expect(within(select()).getAllByRole("option")).toHaveLength(16);
    await waitFor(() => expect(asked).toContain(FIRST));
    expect(previous()).toBeDisabled();
    fireEvent.click(next());
    expect(select().value).toBe(shiftPeriod("month", FIRST, 1));

    // Un mois sans mesure le dit.
    fireEvent.change(select(), { target: { value: shiftPeriod("month", CURRENT, -3) } });
    expect(await screen.findByText("La maison n'est pas mesurée sur cette période.")).toBeInTheDocument();
  });
});
