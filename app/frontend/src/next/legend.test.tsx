// Légendes : un clic masque la série, sans toucher aux données, aux totaux ni aux axes restants.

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

    await user.click(key);
    expect(key).toHaveAttribute("aria-pressed", "false");
    expect(key).toHaveAttribute("title", "Afficher : Batterie");
    expect(fills("green")).toHaveLength(0);
    // Ce qui reste repart de zéro, à sa propre échelle.
    expect(fills("gold")).toHaveLength(2);
    expect(heightOf("gold")).toBeGreaterThan(before * 3);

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
