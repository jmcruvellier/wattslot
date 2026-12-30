// « Pourquoi ce plan ? » : les raisons du plan, chacune avec son horaire ; les chiffres sont ailleurs.

import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { TODAY } from "../plan/testViews";
import type { Bar, DayView, TimelineRow } from "../plan/types";
import type { DayReport } from "./data";
import { HouseContext } from "./home";
import { dayReport, house } from "./testData";
import WhyPanel from "./WhyPanel";

const shown = vi.hoisted(() => ({ view: null as unknown, report: null as unknown, hour: 13.5 }));
vi.mock("./data", async (load) => ({
  ...(await load<typeof import("./data")>()),
  useDay: () => ({ view: { data: shown.view, loading: false }, report: { data: shown.report, loading: false } }),
  useDayHour: () => ({ hour: shown.hour, past: false }),
}));

const bar = (start_hour: number, end_hour: number, values: Partial<Bar> = {}): Bar => ({ start_hour, end_hour, energy_kwh: 1, action: null, mode: null, ...values });
const row = (device: string, kind: TimelineRow["kind"], planned: Bar[], actual: Bar[] = []): TimelineRow => ({ device, kind, planned, actual });
const why = (device: string, text = "100 % solaire.") => ({ device, text: `Placé pour le coût le plus bas. ${text}`, why: text });
const status = (device: string, start: number, running: boolean) => ({ ...TODAY.timeline.statuses[0], device, actual_start_min: start * 60, running });

function show(rows: TimelineRow[], view: Partial<DayView>, statuses: DayView["timeline"]["statuses"] = [], report: Partial<DayReport> = {}) {
  shown.view = { ...TODAY, notices: [], departure: null, objective: "cost", ...view, timeline: { ...TODAY.timeline, rows, statuses } };
  shown.report = dayReport({ day: TODAY.day, ...report });
  const { container } = render(
    <I18nProvider>
      <HouseContext.Provider value={house()}>
        <WhyPanel day={TODAY.day} />
      </HouseContext.Provider>
    </I18nProvider>,
  );
  const items = [...container.querySelectorAll<HTMLElement>(".nx-why-devices > li")];
  return {
    names: items.map((item) => item.querySelector("b")?.textContent),
    of: (name: string) => items.find((item) => item.querySelector("b")?.textContent === name)!,
    when: (name: string) => items.find((item) => item.querySelector("b")?.textContent === name)?.querySelector("small")?.textContent,
  };
}

const movable = (item: HTMLElement) => within(item).queryByRole("button", { name: /Changer l'heure/ }) !== null;

describe("Pourquoi ce plan ?", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    shown.hour = 13.5;
  });

  it("range les raisons dans l'ordre de la journée, la batterie en dernier, avec les horaires de la frise", () => {
    const { names, when, of } = show(
      [row("Batterie", "battery", [bar(9, 13, { action: "charge" })]), row("Lave-vaisselle", "cycle", [bar(15, 17)]), row("Chauffe-eau", "cycle", [bar(10, 12)], [bar(10, 12)])],
      { explanations: [why("Batterie", "Jamais sous 10 %."), why("Lave-vaisselle"), why("Chauffe-eau")] },
      [status("Chauffe-eau", 10, false)],
      { soc_max_percent: 64, soc_max_hour: 15 },
    );
    expect(names).toEqual(["Chauffe-eau", "Lave-vaisselle", "Batterie"]);
    expect(when("Lave-vaisselle")).toBe("15h à 17h");
    // Un maximum partiel n'est jamais une batterie pleine.
    expect(when("Batterie")).toMatch(/64/);
    expect(when("Batterie")).not.toMatch(/pleine/);
    expect(of("Batterie")).toHaveTextContent("Jamais sous 10 %.");
  });

  it("dit l'objectif une fois, et aucun chiffre déjà donné par Prévu", () => {
    show([row("Lave-vaisselle", "cycle", [bar(15, 17)])], { explanations: [why("Lave-vaisselle")] });
    expect(screen.getByText("Objectif : le coût le plus bas.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("Placé pour");
    expect(document.body).not.toHaveTextContent(/Autoconsommation|Confiance dans la prévision/);
  });

  it("ne propose de changer l'heure que d'un appareil pas encore parti", () => {
    const { of } = show(
      [row("Chauffe-eau", "cycle", [bar(10, 12)], [bar(10, 12)]), row("Lave-linge", "cycle", [bar(13, 15)], [bar(13, 13.5)]), row("Lave-vaisselle", "cycle", [bar(15, 17)])],
      { explanations: [why("Chauffe-eau"), why("Lave-linge"), why("Lave-vaisselle")] },
      [status("Chauffe-eau", 10, false), status("Lave-linge", 13, true)],
    );
    expect(movable(of("Chauffe-eau"))).toBe(false);
    expect(movable(of("Lave-linge"))).toBe(false);
    expect(movable(of("Lave-vaisselle"))).toBe(true);
  });

  it("ne propose rien à changer un jour passé", () => {
    const { of } = show([row("Lave-vaisselle", "cycle", [bar(15, 17)])], { explanations: [why("Lave-vaisselle")] }, [], { when: "past" });
    expect(movable(of("Lave-vaisselle"))).toBe(false);
  });

  it("donne chaque plage d'une filtration, sans combler la pause", () => {
    shown.hour = 6;
    const { when } = show([row("Filtration", "runtime", [bar(9, 10), bar(10, 11), bar(14, 17)])], { explanations: [why("Filtration")] });
    expect(when("Filtration")).toBe("9h à 11h et 14h à 17h");
  });

  it("ne donne pas d'horaire à une filtration lancée sans être prévue", () => {
    const off = { ...why("Filtration", "Aucune heure de marche prévue."), explanation: { raisons: [{ code: "objective" }, { code: "runtime_off" }] } };
    const { names, when } = show(
      [row("Filtration", "runtime", [], [bar(12.75, 14.28)]), row("Sèche-linge", "cycle", [bar(13.25, 15)], [bar(13.25, 15)])],
      { explanations: [off, why("Sèche-linge")] },
      [status("Sèche-linge", 13.25, false)],
      { when: "past" },
    );
    expect(names).toEqual(["Sèche-linge", "Filtration"]);
    expect(when("Filtration")).toBeUndefined();
    expect(when("Sèche-linge")).toBe("13h15 à 15h");
  });

  it("donne à chaque cycle d'un même appareil son propre horaire", () => {
    shown.hour = 6;
    const { names, when } = show(
      [row("Lave-linge", "cycle", [bar(10, 12, { cycle: "Lave-linge" }), bar(15, 17, { cycle: "Lave-linge #2" })])],
      { explanations: [why("Lave-linge #2"), why("Lave-linge")] },
    );
    expect(names).toEqual(["Lave-linge", "Lave-linge #2"]);
    expect(when("Lave-linge")).toBe("10h à 12h");
    expect(when("Lave-linge #2")).toBe("15h à 17h");
  });

  it("hier, dit qu'un des cycles s'est fini le lendemain", () => {
    const { when } = show(
      [row("Lave-linge", "cycle", [bar(10, 12, { cycle: "Lave-linge" }), bar(23, 25, { cycle: "Lave-linge #2" })])],
      { explanations: [why("Lave-linge"), why("Lave-linge #2")] },
      [],
      { when: "past" },
    );
    expect(when("Lave-linge #2")).toMatch(/lendemain/);
  });

  it("n'annonce pas des horaires quand seule la batterie est expliquée", () => {
    show([row("Batterie", "battery", [bar(9, 13, { action: "charge" })])], { explanations: [why("Batterie", "Jamais sous 10 %.")] });
    expect(screen.queryByRole("heading", { name: "Pourquoi ces horaires" })).toBeNull();
    expect(document.querySelector(".nx-why-devices p")!.textContent).toBe("Jamais sous 10\u00a0%."); // jamais coupé avant « % »
  });

  it("sans autre raison que l'objectif, garde le nom et l'horaire, sans ligne vide", () => {
    const { of, when } = show([row("Lave-vaisselle", "cycle", [bar(15, 17)])], { explanations: [why("Lave-vaisselle", "")] });
    expect(when("Lave-vaisselle")).toBe("15h à 17h");
    expect(of("Lave-vaisselle").querySelector("p")).toBeNull();
  });

  it("garde les avertissements, dont le départ approximatif de la batterie pour demain", () => {
    show([], { explanations: [], notices: [{ code: "x", info: false, text: "Le lave-linge ne tient pas" }], departure: { ...TODAY.departure!, source: "now", badge: "approximate" } });
    expect(screen.getByText("Le lave-linge ne tient pas")).toBeInTheDocument();
    expect(screen.getByText("Départ de la batterie · approximatif")).toBeInTheDocument();
  });
});
