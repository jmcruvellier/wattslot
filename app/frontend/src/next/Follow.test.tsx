// Suivi à l'écran : chaque période, sans soleil ni batterie, sans prix, et ce qui n'est pas jugé.

import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { FollowScreen } from "./Follow";
import type { FollowData, FollowDay } from "./followDays";
import type { Period } from "./routes";
import { ShellContext, type Shell } from "./shell";

const row = (day: string, more: Partial<FollowDay> = {}): FollowDay => ({
  day, hours: 24, hours_missing: 0, hours_priced: 24, consumption_kwh: 10, own_kwh: 5, production_kwh: 8, sold_kwh: 1, cost_eur: 1, saved_eur: 2,
  level: null, confidence: null, production_gap: null, consumption_gap: null, battery_gap: null, ...more,
});
const DATA: FollowData = {
  solar: true, battery: true, today: "2026-06-03", installation: { purchases: [] },
  rows: [row("2026-06-01"), row("2026-06-02", { level: "good", confidence: "good", production_gap: -4.2, consumption_gap: 6.1, battery_gap: 2.4 }), row("2026-06-03", { hours: 10 })],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

async function show(period: Period, start: string | null, more: Partial<FollowData> = {}) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...DATA, ...more }), { headers: { "content-type": "application/json" } })));
  const { container } = render(
    <I18nProvider>
      <ShellContext value={{ today: DATA.today } as Shell}>
        <FollowScreen period={period} start={start} />
      </ShellContext>
    </I18nProvider>,
  );
  await screen.findAllByText("Fiabilité des prévisions");
  return () => container.textContent?.replaceAll("\u00a0", " ").replaceAll("\u202f", " ") ?? "";
}

describe("Suivi", () => {
  it("un jour jugé : son montant, son verdict et sa confiance", async () => {
    const text = (await show("day", "2026-06-02"))();
    expect(text).toContain("2,00 €économisés le 2 juin 2026");
    expect(text).toContain("Bonneprécision constatée le 2 juin 2026");
    expect(text).toContain("Confiance annoncée avant la journée : élevée.");
  });

  it("le premier du mois s'écrit « 1er », et un jour d'avant le suivi n'est pas jugé", async () => {
    const text = (await show("day", "2026-06-01"))();
    expect(text).toContain("économisés le 1er juin 2026");
    expect(text).toContain("Pas jugéle 1er juin 2026");
    expect(text).toContain("Les jours sont jugés depuis le 2 juin.");
  });

  it("un seul jour bien prévu sur deux : « 1 jour sur 2 »", async () => {
    const text = (await show("month", null, { rows: [row("2026-06-01", { level: "poor" }), ...DATA.rows.slice(1)] }))();
    expect(text).toContain("1 jour sur 2bien prévus en juin 2026");
  });

  it("sans prix saisi, la jauge laisse la place au réglage", async () => {
    const text = (await show("month", null))();
    expect(text).toContain("Saisir le prix");
    expect(text).not.toContain("du prix couvert");
    expect(text).toContain("en cours");
  });

  it("une période qui a coûté plus que le réseau seul le dit", async () => {
    const text = (await show("day", "2026-06-02", { rows: DATA.rows.map((one) => ({ ...one, saved_eur: -0.5 })) }))();
    expect(text).toContain("0,50 €payés en plus le 2 juin 2026");
  });

  it("des heures sans prix : le montant dit qu'elles n'y sont pas, et rien n'est mis à zéro", async () => {
    const mute = { hours_priced: 0, cost_eur: null, saved_eur: null };
    const some = (await show("month", null, { rows: [DATA.rows[0], { ...DATA.rows[1], ...mute }] }))();
    expect(some).toContain("24 h sans prix connu, absentes de ce montant.");
    cleanup();
    const none = (await show("day", "2026-06-02", { rows: DATA.rows.map((one) => ({ ...one, ...mute })), installation: { purchases: [{ day: "2026-01-01", amount_eur: 100, label: "", aid: false }] } }))();
    expect(none).toContain("—économisés le 2 juin 2026");
    expect(none).not.toContain("du prix couvert");
  });

  it("sans soleil ni batterie : le coût, ni jauge ni autonomie", async () => {
    const text = (await show("month", null, { solar: false, battery: false, installation: { purchases: [{ day: "2026-01-01", amount_eur: 100, label: "", aid: false }] } }))();
    expect(text).toContain("Coût par mois");
    expect(text).not.toContain("prix couvert");
    expect(text).not.toContain("Autonomie");
    expect(text).not.toContain("Batterie");
  });

  it("aides au-delà des achats : aucun pourcentage", async () => {
    const text = (await show("month", null, { installation: { purchases: [{ day: "2026-01-01", amount_eur: 100, label: "", aid: true }] } }))();
    expect(text).not.toContain("du prix couvert");
    expect(text).toMatch(/À ce jour : 6,00 € économisés depuis juin 2026\./);
  });
});
