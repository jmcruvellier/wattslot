import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import Plot from "./Plot";

const WIDTH = 340;
const WIDE = [120, 260]; // largeur de la bulle, selon le texte de l'heure lue

describe("bulle d'un graphique", () => {
  const measured: { left: number; width: number; hidden: boolean }[] = [];
  beforeEach(() => {
    measured.length = 0;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly run: () => void) {}
        observe() {
          this.run();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
      const width = WIDE[this.textContent?.includes("longue") ? 1 : 0];
      measured.push({ left: parseFloat(this.style.left), width, hidden: this.style.visibility === "hidden" });
      return width;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("ne dépasse jamais du graphique, même le temps d'être mesurée", () => {
    render(
      <I18nProvider>
        <Plot
          label="Maison"
          unit="kWh"
          domain={[0, 24]}
          ticks={[]}
          stops={[2.5, 14.5, 20.5]}
          lines={[{ key: "home", label: "Maison", unit: "kWh", color: "red", points: [2.5, 14.5, 20.5].map((x) => ({ x, y: 1, measured: true })) }]}
          read={(x) => ({ title: `${x}`, rows: [{ label: x > 15 ? "longue" : "brève", value: "1" }] })}
        />
      </I18nProvider>,
    );
    const plot = screen.getByRole("group", { name: "Maison" });
    for (const clientX of [60, 210, 290]) {
      fireEvent(plot, new MouseEvent("pointermove", { bubbles: true, clientX, clientY: 90, buttons: 1 }));
      const tip = screen.getByRole("status");
      expect(tip.style.visibility).toBe("");
      expect(parseFloat(tip.style.left) + WIDE[clientX > 250 ? 1 : 0]).toBeLessThanOrEqual(WIDTH);
    }
    expect(measured).toHaveLength(3);
    for (const { left, width, hidden } of measured) {
      expect(left + width).toBeLessThanOrEqual(WIDTH);
      expect(hidden).toBe(true);
    }
  });

  it.each([
    [-0.004, false],
    [-0.049, false],
    [-0.2, true],
    [-1, true],
  ])("un négatif infime n'ajoute pas de graduation sous zéro (%s)", (low, shown) => {
    const { container } = render(
      <I18nProvider>
        <Plot label="Réseau" unit="kW" domain={[0, 24]} ticks={[]} stops={[2.5]} faint min={0.5} lines={[{ key: "grid", label: "Réseau", unit: "", color: "red", points: [2.04, low].map((y, x) => ({ x, y, measured: true })) }]} read={() => null} />
      </I18nProvider>,
    );
    expect([...container.querySelectorAll(".nx-axis")].some((mark) => mark.textContent?.includes("−"))).toBe(shown);
    expect(container.querySelectorAll(".nx-zero")).toHaveLength(1);
    // La courbe reste dans le cadre.
    const svg = container.querySelector("svg")!;
    const ys = [...container.querySelectorAll(".nx-line")].flatMap((path) => [...(path.getAttribute("d") ?? "").matchAll(/-?[\d.]+ (-?[\d.]+)/g)].map((found) => Number(found[1])));
    expect(Math.max(...ys)).toBeLessThanOrEqual(Number(svg.getAttribute("height")));
  });
});
