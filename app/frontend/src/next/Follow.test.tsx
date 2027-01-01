// Suivi à l'écran : chaque période, sans soleil ni batterie, sans prix, et ce qui n'est pas jugé.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { forgetReads } from "./data";
import { FollowScreen } from "./Follow";
import type { FollowData, FollowDay } from "./followDays";
import { PanelContext, type PanelState } from "./panel";
import type { Period } from "./routes";
import { ShellContext, type Shell } from "./shell";

const row = (day: string, more: Partial<FollowDay> = {}): FollowDay => ({
  day, hours: 24, hours_missing: 0, hours_priced: 24, consumption_kwh: 10, own_kwh: 5, production_kwh: 8, sold_kwh: 1, cost_eur: 1, saved_eur: 2,
  level: null, worst: null, confidence: null, production_gap: null, consumption_gap: null, battery_gap: null, ...more,
});
const DATA: FollowData = {
  solar: true, battery: true, today: "2026-06-03", installation: { purchases: [] },
  rows: [row("2026-06-01"), row("2026-06-02", { level: "good", worst: "consumption", confidence: "good", production_gap: -4.2, consumption_gap: 6.1, battery_gap: 2.4 }), row("2026-06-03", { hours: 10 })],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

async function show(period: Period, start: string | null, more: Partial<FollowData> = {}, report: object | null = null, go: PanelState["go"] = vi.fn()) {
  forgetReads();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).includes("history/day/") ? new Response(JSON.stringify(report ?? {}), { status: report ? 200 : 404, headers: { "content-type": "application/json" } }) : new Response(JSON.stringify({ ...DATA, ...more }), { headers: { "content-type": "application/json" } })));
  const { container } = render(
    <I18nProvider>
      <ShellContext value={{ today: DATA.today } as Shell}>
        <PanelContext value={{ panel: null, open: vi.fn(), go } as unknown as PanelState}>
          <FollowScreen period={period} start={start} />
        </PanelContext>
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
    expect(text).toContain("Confiance annoncée : élevée");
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

  it("ce qui a le plus pesé : les jours de chaque critère, et le premier mis en avant", async () => {
    const bad = (index: number, worst: FollowDay["worst"], gap: number) => row(`2026-05-0${index}`, { level: "fair", worst, production_gap: gap, consumption_gap: 4, battery_gap: 2 });
    const rows = [bad(1, "production", -12), bad(2, "production", -14), bad(3, "production", 11), bad(4, "battery", -3), row("2026-05-05", { level: "good", worst: "production", production_gap: 1, consumption_gap: 1, battery_gap: 1 }), row("2026-06-03", { hours: 10 })];
    const text = (await show("month", "2026-05-01", { rows }))();
    expect(text).toContain("Ce qui a le plus peséSoleil3 des 4 jours moyens ou faiblesCes jours-là : plus que prévu 1 fois, moins que prévu 2 fois.");
    expect(text).toContain("Jours moyens ou faibles, par critère4 au totalSoleil3 joursMaison0 jourBatterie1 jour");
    expect(text).toContain("Moins que prévu 3 jours sur 5");
    expect(text).toContain("▾ Soleil · critère principal 3 jours sur 4");
    expect(text).toContain("Vendredi 1er mai");
    expect(document.querySelectorAll(".nx-follow-weight")[0].querySelector("[data-first]")?.textContent).toContain("Soleil");
    cleanup();
    const year = (await show("year", "2026-01-01", { rows }))();
    expect(year).toContain("Mai 2026Soleil 3 joursMaison 0 jourBatterie 1 jour");
    cleanup();
    const unknown = (await show("year", "2026-01-01", { rows: rows.map((one) => ({ ...one, worst: null })) }))();
    expect(unknown).toContain("Batterie 0 jourNon déterminé 4 jours");
  });

  it("peu de jours, un critère pas gardé, ou rien à expliquer : l'écran le dit", async () => {
    const text = (await show("month", null, { rows: [row("2026-06-01", { level: "poor" }), ...DATA.rows.slice(1)] }))();
    expect(text).toContain("Non déterminé1 jour");
    expect(text).toContain("Trop tôt pour le dire1 seul jour moyen ou faible");
    expect(document.querySelector("[data-first]")).toBeNull();
    cleanup();
    // Mai est fini : attendre n'y changera rien.
    const past = (await show("month", "2026-05-30", { rows: [row("2026-05-30", { level: "poor" }), ...DATA.rows] }))();
    expect(past).toContain("Pas assez de jours1 seul jour moyen ou faible");
    expect(past).not.toContain("Trop tôt");
    cleanup();
    expect((await show("month", null))()).toContain("Tous les jours jugés ont été bien prévus.");
  });

  it("un jour moyen : le critère qui a le plus pesé, et la fin du détail par heure après 90 jours", async () => {
    const text = await show("day", "2026-06-02", { rows: [DATA.rows[0], { ...DATA.rows[1], level: "fair", worst: "consumption", consumption_gap: 17.6 }, DATA.rows[2]] });
    await screen.findAllByText(/La cause n'est plus disponible/);
    expect(text()).toContain("Ce qui a le plus peséMaison+18 %La cause n'est plus disponible");
    expect(text()).toContain("18 % de plus que prévu");
    await screen.findAllByText(/n'est plus disponible/);
  });

  it("un jour moyen dont la prévision est gardée : sa cause, et toutes les autres dans le détail", async () => {
    const accuracy = { status: "ok", level: "fair", worst: "consumption", hours: 24, until: 24, recalibrated_points: null, recalibrated_hour: null, made_at: "2026-06-02T00:01:00+02:00", by_device: true, items: [{ key: "consumption", forecast: 10, measured: 11.8, gap: 1.8, percent: 18, level: "fair", ranges: [{ start_hour: 15, end_hour: 17, gap_kwh: 1.5, reasons: [{ code: "unplanned", device: "Lave-vaisselle", kwh: 1.5, planned_kwh: 0 }] }] }] };
    await show("day", "2026-06-02", { rows: [DATA.rows[0], { ...DATA.rows[1], level: "fair", worst: "consumption", consumption_gap: 18 }, DATA.rows[2]] }, { hours: [], accuracy });
    expect((await screen.findAllByText("De 15h à 17h, Lave-vaisselle a tourné sans que ce soit prévu.")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByText(/^Détail ›$/)[0]);
    expect(await screen.findByRole("dialog")).toHaveTextContent("Lave-vaisselle a tourné sans que ce soit prévu ce jour-là.");
  });

  it("un jour passé sans confiance enregistrée le dit, au lieu d'un tiret", async () => {
    const text = (await show("day", "2026-06-02", { rows: [DATA.rows[0], { ...DATA.rows[1], confidence: null }, DATA.rows[2]] }))();
    expect(text).toContain("Confiance annoncée : pas gardée ce jour-là");
  });

  it("un jour pas jugé garde la bande et les cadres, et dit quand il le sera", async () => {
    const text = (await show("day", "2026-06-03"))();
    expect(text).toContain("Pas encore jugéesAujourd'hui sera jugé demain, une fois la journée terminée.");
    expect(text).toContain("Confiance annoncée : —");
    expect(document.querySelectorAll(".nx-criterion .nx-plot").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/^Détail ›$/)).toBeNull();
  });

  it("le jour suivi passe d'une vue à l'autre, et se choisit dans les graphiques", async () => {
    const go = vi.fn();
    await show("month", "2026-06-02", {}, null, go);
    fireEvent.click(screen.getByRole("tab", { name: "Semaine" }));
    expect(go).toHaveBeenLastCalledWith({ view: "follow", period: "week", start: "2026-06-02" });
    fireEvent.click(screen.getAllByText(/^Ouvrir ce jour ›$/)[0]);
    expect(go).toHaveBeenLastCalledWith({ view: "follow", period: "day", start: "2026-06-02" });
    cleanup();
    await show("year", "2026-06-02", {}, null, go);
    fireEvent.click(screen.getAllByText(/^Ouvrir ce mois ›$/)[0]);
    expect(go).toHaveBeenLastCalledWith({ view: "follow", period: "month", start: "2026-06-02" });
  });

  it("« › » puis « ‹ » ramène au même jour, même par une période qui commence à peine", async () => {
    forgetReads();
    const rows = [row("2026-05-01"), row("2026-05-29", { level: "poor" }), row("2026-06-01"), row("2026-06-03")];
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...DATA, rows }), { headers: { "content-type": "application/json" } })));
    const seen: (string | null)[] = [];
    function Screen() {
      const [start, setStart] = useState<string | null>("2026-05-29");
      const go: PanelState["go"] = (route) => {
        if (route.view !== "follow") return;
        seen.push(route.start);
        setStart(route.start);
      };
      return (
        <PanelContext value={{ panel: null, open: vi.fn(), go } as unknown as PanelState}>
          <FollowScreen period="month" start={start} />
        </PanelContext>
      );
    }
    render(
      <I18nProvider>
        <ShellContext value={{ today: DATA.today } as Shell}>
          <Screen />
        </ShellContext>
      </I18nProvider>,
    );
    await screen.findAllByText("Fiabilité des prévisions");
    const arrows = () => screen.getAllByRole("button").filter((one) => one.closest(".nx-tabs + *"));
    fireEvent.click(arrows().at(-1)!);
    fireEvent.click(arrows()[0]);
    expect(seen).toEqual(["2026-06-03", "2026-05-29"]);
  });

  it("une période pas jugée garde tous ses cadres", async () => {
    const rows = [row("2026-05-20"), ...DATA.rows];
    for (const period of ["week", "month", "year"] as const) {
      const text = (await show(period, "2026-05-20", { rows: period === "year" ? rows.map((one) => ({ ...one, level: null })) : rows }))();
      expect(text).toContain("Jours moyens ou faibles, par critèrePas jugéSoleil—Maison—Batterie—");
      expect(text).toContain("Confiance élevée—");
      expect(document.querySelectorAll(".nx-criterion .nx-plot").length).toBeGreaterThanOrEqual(3);
      cleanup();
    }
  });

  it("un autre critère hors des seuils est dit à côté du principal, sans lien entre les deux", async () => {
    const items = [{ key: "consumption", forecast: 10, measured: 15, gap: 5, percent: 50, level: "poor", ranges: [{ start_hour: 4, end_hour: 6, gap_kwh: 2.9, reasons: [] }] }, { key: "battery", forecast: 0, measured: 0, gap: 35, percent: 35, level: "poor", ranges: [{ start_hour: 2, end_hour: 6, gap_kwh: 4, sense: "charged", reasons: [{ code: "grid_charge", kwh: 4, planned_kwh: 0 }] }] }];
    const accuracy = { status: "ok", level: "poor", worst: "battery", hours: 24, until: 24, recalibrated_points: null, recalibrated_hour: null, made_at: "2026-06-02T00:01:00+02:00", by_device: true, items };
    const poor = { ...DATA.rows[1], level: "poor" as const, worst: "battery" as const, consumption_gap: 50, battery_gap: 35 };
    await show("day", "2026-06-02", { rows: [DATA.rows[0], poor, DATA.rows[2]] }, { hours: [], accuracy });
    await screen.findAllByText("Maison aussi : +50 %, surtout de 4h à 6h.");
    cleanup();
    await show("day", "2026-06-02", { rows: [DATA.rows[0], { ...poor, production_gap: -25 }, DATA.rows[2]] }, { hours: [], accuracy });
    await screen.findAllByText(/^Aussi : Soleil .25 %, Maison \+50 %\.$/);
  });

  it("chaque carré se lit dans la bulle de l'application, à la souris, au doigt et au clavier", async () => {
    const go = vi.fn();
    await show("day", "2026-06-02", {}, null, go);
    const bubble = () => document.querySelector(".nx-follow-days .nx-reading")?.textContent;
    const square = (name: string) => document.querySelector<HTMLButtonElement>(`.nx-follow-days button[aria-label="${name}"]`)!;
    const good = square("Mar. 2 juin : Bonne");
    expect(document.querySelectorAll(".nx-follow-days [title]")).toHaveLength(0);

    fireEvent.pointerEnter(good, { pointerType: "mouse" });
    expect(bubble()).toContain("Mar. 2 juinBonne");
    expect(document.querySelector(".nx-follow-days .nx-reading")?.getAttribute("aria-hidden")).toBe("true");
    expect(go).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(bubble()).toBeUndefined();

    const other = square("Lun. 1er juin : Pas jugé");
    fireEvent.pointerDown(other, { pointerType: "touch" });
    expect(bubble()).toBeUndefined();
    fireEvent.click(other, { detail: 1 });
    expect(bubble()).toContain("Lun. 1er juinPas jugé");
    expect(go).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    expect(bubble()).toBeUndefined();

    vi.spyOn(good, "matches").mockReturnValue(true);
    fireEvent.focus(good);
    expect(bubble()).toContain("Mar. 2 juinBonne");
    fireEvent.pointerEnter(other, { pointerType: "mouse" });
    expect(bubble()).toContain("Lun. 1er juinPas jugé");
    fireEvent.pointerLeave(document.querySelector(".nx-follow-days")!, { pointerType: "mouse" });
    expect(bubble()).toContain("Mar. 2 juinBonne");
    fireEvent.blur(good);
    expect(bubble()).toBeUndefined();
  });

  it("aides au-delà des achats : aucun pourcentage", async () => {
    const text = (await show("month", null, { installation: { purchases: [{ day: "2026-01-01", amount_eur: 100, label: "", aid: true }] } }))();
    expect(text).not.toContain("du prix couvert");
    expect(text).toMatch(/À ce jour : 6,00 € économisés depuis juin 2026\./);
  });
});
