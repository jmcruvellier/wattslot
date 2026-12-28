// Légendes : un clic masque la série, sans toucher aux données, aux totaux ni aux axes.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import Plot from "./Plot";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";

vi.mock("./plotMath", async (load) => ({ ...(await load<typeof import("./plotMath")>()), useSize: () => [{ width: 600, height: 300, zoom: 1 }, () => {}] }));

function Chart() {
  const series = useSeries();
  return (
    <>
      <SeriesKey id="a" name="Soleil" series={series}>
        Soleil
      </SeriesKey>
      <SeriesKey id="b" name="Batterie" series={series}>
        Batterie
      </SeriesKey>
      <SeriesKey id="c" name="Seule" series={series} alone>
        Seule
      </SeriesKey>
      <Plot
        label="Essai"
        unit="kWh"
        domain={[0, 2]}
        ticks={[]}
        stops={[0.5, 1.5]}
        hidden={series.hidden}
        columns={[0, 1].map((from) => ({ from, to: from + 1, parts: [{ key: "a", color: "gold", value: 1 }, { key: "b", color: "green", value: 9 }] }))}
        lines={[{ key: "soc", label: "Niveau", color: "blue", unit: "%", right: true, points: [{ x: 0, y: 50, measured: true }, { x: 2, y: 60, measured: true }] }]}
        read={() => ({ title: "0h", rows: [{ key: "a", label: "Soleil lu", value: "1" }, { key: "b", label: "Batterie lue", value: "9" }, { label: "Réseau lu", value: "2" }] })}
      />
    </>
  );
}

const fills = (color: string) => document.querySelectorAll(`rect[fill="${color}"]`);
const axes = () => [...document.querySelectorAll<HTMLElement>(".nx-axis")].map((item) => item.textContent);
const heightOf = (color: string) => Number(fills(color)[0].getAttribute("height"));

describe("légende d'un graphique", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    render(
      <I18nProvider>
        <Chart />
      </I18nProvider>,
    );
  });

  it("montre tout, masque la série cliquée, puis la remontre", async () => {
    const user = userEvent.setup();
    const key = screen.getByRole("button", { name: "Batterie" });
    expect(key).toHaveAttribute("aria-pressed", "true");
    expect(key).toHaveAttribute("title", "Masquer : Batterie");
    const before = heightOf("gold");
    const scales = axes();
    expect(scales).toContain("10 kWh");
    expect(scales).toContain("100 %");

    await user.click(key);
    expect(key).toHaveAttribute("aria-pressed", "false");
    expect(key).toHaveAttribute("title", "Afficher : Batterie");
    expect(fills("green")).toHaveLength(0);
    // Ce qui reste repart de zéro, sans changer d'échelle.
    expect(fills("gold")).toHaveLength(2);
    expect(heightOf("gold")).toBe(before);
    expect(axes()).toEqual(scales);

    await user.click(key);
    expect(fills("green")).toHaveLength(2);
    expect(heightOf("gold")).toBe(before);
  });

  it("se commande au clavier, et l'infobulle ne lit plus la série masquée", async () => {
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    expect(screen.getByRole("button", { name: "Batterie" })).toHaveFocus();
    await user.keyboard(" ");
    await user.tab();
    await user.keyboard("{ArrowRight}");
    const tip = within(screen.getByRole("status"));
    expect(tip.getByText(/Soleil lu/)).toBeInTheDocument();
    expect(tip.queryByText(/Batterie lue/)).toBeNull();
    expect(tip.getByText(/Réseau lu/)).toBeInTheDocument();
  });

  it("une série seule dans son graphique ne se masque pas", () => {
    expect(screen.queryByRole("button", { name: "Seule" })).toBeNull();
  });
});

/** Tout ce qu'une légende commande : colonnes, courbes, niveau, nombre de cycles et repère. */
function Every() {
  const series = useSeries();
  const line = (key: string, y: number, more = {}) => ({ key, label: key, color: key, unit: "kW", points: [{ x: 0, y, measured: true }, { x: 2, y, measured: true }], ...more });
  return (
    <>
      {["colonne", "maison", "soleil", "niveau", "cycles", "usual"].map((id) => (
        <SeriesKey key={id} id={id} name={id} series={series}>
          {id}
        </SeriesKey>
      ))}
      <SeriesKey id="cycles" name="cycles" series={series} state>
        minimum
      </SeriesKey>
      <Plot
        label="Essai"
        unit="kW"
        domain={[0, 2]}
        ticks={[{ x: 1, label: "1h" }]}
        stops={[1]}
        hidden={series.hidden}
        columns={[{ from: 0, to: 1, parts: [{ key: "colonne", color: "gold", value: -1.4 }] }]}
        lines={[line("maison", 2.4), line("soleil", 1.1), line("niveau", 80, { right: true }), line("cycles", 7, { right: true, dots: true })]}
        band={[{ x: 0, low: 0, high: 3.6 }, { x: 2, low: 0, high: 3.6 }]}
        marks={[{ key: "usual", x: 1.5, label: "habitude" }]}
        read={() => null}
      />
    </>
  );
}

describe("échelles stables", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    render(
      <I18nProvider>
        <Every />
      </I18nProvider>,
    );
  });
  const placed = () => [...document.querySelectorAll<HTMLElement>(".nx-axis:not(.nx-mark-label)")].map((item) => [item.textContent, item.style.top, item.style.left, item.style.right]);
  const rules = () => [...document.querySelectorAll(".nx-rule, .nx-zero")].map((item) => [item.getAttribute("x1"), item.getAttribute("x2"), item.getAttribute("y1")]);
  const path = (color: string) => document.querySelector(`path[stroke="${color}"]`)?.getAttribute("d");

  it.each(["colonne", "maison", "soleil", "niveau", "cycles", "usual"])("masquer « %s » ne change ni les axes, ni les autres courbes", async (id) => {
    const user = userEvent.setup();
    const others = ["maison", "soleil", "niveau", "cycles"].filter((item) => item !== id);
    const before = [placed(), rules(), others.map(path)];
    const key = screen.getByRole("button", { name: id });
    await user.click(key);
    expect([placed(), rules(), others.map(path)]).toEqual(before);
    expect(path(id)).toBeUndefined();
    await user.click(key);
    expect([placed(), rules(), others.map(path)]).toEqual(before);
  });

  it("tout masqué : le cadre et ses graduations restent, sans courbe, plage ni repère", async () => {
    const user = userEvent.setup();
    const before = [placed(), rules()];
    for (const key of screen.getAllByRole("button")) await user.click(key);
    expect([placed(), rules()]).toEqual(before);
    expect(document.querySelectorAll(".nx-line, .nx-band, .nx-markline, .nx-mark-label, .nx-dot")).toHaveLength(0);
    for (const key of screen.getAllByRole("button")) await user.click(key);
    expect(document.querySelectorAll(".nx-band, .nx-markline, .nx-mark-label")).toHaveLength(3);
  });

  it("un état de la série s'estompe avec elle, et ne la commande pas", async () => {
    const user = userEvent.setup();
    const least = screen.getByText("minimum");
    expect(least).not.toHaveAttribute("data-off");
    await user.click(screen.getByRole("button", { name: "cycles" }));
    expect(least).toHaveAttribute("data-off");
    expect(least).toHaveTextContent("minimum");
    await user.click(screen.getByRole("button", { name: "cycles" }));
    expect(least).not.toHaveAttribute("data-off");
  });
});
