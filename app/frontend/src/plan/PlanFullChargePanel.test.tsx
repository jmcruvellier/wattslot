// Carte « Charge complète » de Planning (17/12/2026) : confirmer une option proposée pour le jour
// affiché, puis l'annuler ; un nouveau calcul suit, puis la vue est relue.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { PlanFullChargePanel } from "./fullCharge";
import { TOMORROW } from "./testViews";
import type { DayView, FullChargeOption } from "./types";

const OPTION: FullChargeOption = {
  kind: "grid",
  day: TOMORROW.day,
  from_hour: 2,
  to_hour: 6,
  cost_eur: -0.02,
  max_percent: 99.7,
  full_hour: 15,
  energy_kwh: 3,
};

const PROPOSED: DayView = {
  ...TOMORROW,
  full_charge: { due: TOMORROW.day, status: "variant", day: null, late: false, options: [OPTION] },
};

function mockApi(script: string | null) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url === "api/battery-control") return Response.json({ script, programmed: null });
    if (url === "api/battery-control/program") return Response.json({}, { status: 201 });
    if (url === "api/planning/settled") return Response.json({});
    if (url === "api/battery-control/dismiss") return Response.json({});
    return new Response(null, { status: 404 });
  });
}

function renderPanel(view: DayView, onChanged = vi.fn()) {
  render(
    <I18nProvider>
      <PlanFullChargePanel view={view} onChanged={onChanged} />
    </I18nProvider>,
  );
  return onChanged;
}

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

afterEach(() => vi.restoreAllMocks());

describe("PlanFullChargePanel", () => {
  it("propose l'option du jour, puis la confirme et relance le calcul", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi(null);
    const onChanged = renderPanel(PROPOSED);

    expect(screen.getByText("Charge réseau de 2h à 6h")).toBeInTheDocument();
    expect(screen.getByText("proposée")).toBeInTheDocument();
    expect(screen.getByText(/3,0 kWh · environ 0,02 € d'économie · pleine vers 15h/)).toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "Confirmer" }));

    const post = fetchMock.mock.calls.find(([url]) => String(url) === "api/battery-control/program");
    // Sans script de la batterie : notée à régler à la main.
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ kind: "grid", day: TOMORROW.day, manual: true });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "api/planning/settled")).toBe(true);
  });

  it("ignorer l'écarte sans nouveau calcul : seul l'avis change", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi(null);
    const onChanged = renderPanel(PROPOSED);

    await user.click(await screen.findByRole("button", { name: "Ignorer" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const post = fetchMock.mock.calls.find(([url]) => String(url) === "api/battery-control/dismiss");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ kind: "grid", day: TOMORROW.day });
    expect(fetchMock.mock.calls.some(([url]) => String(url) === "api/planning/settled")).toBe(false);
  });

  it("avec un script, confirmer la programme", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi("script.batterie");
    renderPanel(PROPOSED);

    await user.click(await screen.findByRole("button", { name: "Confirmer" }));

    const post = fetchMock.mock.calls.find(([url]) => String(url) === "api/battery-control/program");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ kind: "grid", day: TOMORROW.day });
  });

  it("confirmée : comptée dans le plan, et « Annuler »", async () => {
    const user = userEvent.setup();
    const fetchMock = mockApi(null);
    renderPanel({ ...TOMORROW, full_charge_programmed: OPTION, full_charge_by_hand: true });

    expect(screen.getByText("confirmée")).toBeInTheDocument();
    expect(screen.getByText("comptée dans le plan · à régler dans l'application de la batterie")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Annuler" }));

    const removed = fetchMock.mock.calls.find(([url]) => String(url) === "api/battery-control/program");
    expect(removed?.[1]?.method).toBe("DELETE");
  });

  it("rien sans option pour ce jour-là", () => {
    mockApi(null);
    const other = { ...OPTION, day: "2000-01-01" };
    renderPanel({ ...PROPOSED, full_charge: { ...PROPOSED.full_charge!, options: [other] } });
    expect(screen.queryByText("Charge complète")).toBeNull();
  });
});
