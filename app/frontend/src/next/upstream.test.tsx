// Équipements branchés derrière un autre : l'arbre des listes et les totaux, sans double compte.

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { DeviceEnergy } from "./data";
import { EnergyList } from "./EnergyList";
import { EMPTY_HOUSE, HouseContext, type House } from "./home";
import { branches, countedOnce, leastOf, type Branch } from "./upstream";

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

const device = (key: string, energy: number | null, more: Partial<DeviceEnergy> = {}): DeviceEnergy => ({ key, name: key, kind: "OtherLoad", energy_kwh: energy, cost_eur: null, solar_percent: null, cycles: null, ...more });
const outside = (energy: number | null) => ({ energy_kwh: energy, cost_eur: null, covered_kwh: energy, priced_kwh: null, priced_cost_eur: null });
const UPS = device("onduleur", 3);
const SERVER = device("serveur", 2, { parent: "onduleur", outside: outside(null) });
const DISK = device("disque", 0.5, { parent: "serveur", outside: outside(null) });
const TV = device("télé", 1);

const shape = (list: Branch<DeviceEnergy>[]): unknown[] => list.map(({ item, children }) => (children.length > 0 ? [item.key, shape(children)] : item.key));
const sum = (list: DeviceEnergy[]) => list.reduce((all, item) => all + (item.energy_kwh ?? 0), 0);

function show(devices: DeviceEnergy[], more: Partial<Parameters<typeof EnergyList>[0]> = {}) {
  render(
    <I18nProvider>
      <HouseContext value={EMPTY_HOUSE as House}>
        <EnergyList onOpen={() => undefined} devices={devices} {...more} />
      </HouseContext>
    </I18nProvider>,
  );
  return (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

describe("l'arbre", () => {
  it("range chaque équipement sous le plus proche de la liste, dans son ordre", () => {
    expect(shape(branches([UPS, SERVER, TV, DISK]))).toEqual([["onduleur", [["serveur", ["disque"]]]], "télé"]);
    expect(shape(branches([TV, UPS]))).toEqual(["télé", "onduleur"]);
  });

  it("traverse celui que la liste ne montre pas, et le dit s'il n'y en a aucun", () => {
    const every = [UPS, SERVER, DISK];
    expect(shape(branches([UPS, DISK], every))).toEqual([["onduleur", ["disque"]]]);
    expect(branches([DISK], every)[0].apart).toBe("serveur");
    expect(branches([UPS], every)[0].apart).toBeNull();
  });
});

describe("les totaux", () => {
  it("ne comptent qu'une fois ce que l'équipement en amont mesure", () => {
    expect(sum(countedOnce([UPS, SERVER, DISK, TV]))).toBe(4);
    // Cherché seul, ou dans l'autre onglet : sa mesure entière.
    expect(sum(countedOnce([SERVER], [UPS, SERVER]))).toBe(2);
    expect(sum(countedOnce([UPS, DISK], [UPS, SERVER, DISK]))).toBe(3);
  });

  it("gardent les heures où l'équipement en amont manque", () => {
    expect(sum(countedOnce([UPS, { ...SERVER, outside: outside(0.7) }]))).toBeCloseTo(3.7);
  });
});

describe("le rang", () => {
  it("sans mesure, vient du minimum connu", () => {
    expect([device("a", null, { partial_kwh: 2 }), device("b", 1, { partial_kwh: 9 }), device("c", null)].map(leastOf)).toEqual([2, 1, null]);
  });
});

describe("la liste", () => {
  it("garde le nom de chacun, en retrait, sans « dont »", () => {
    const row = show([UPS, SERVER, TV]);
    expect(screen.getAllByRole("button").map((item) => item.querySelector("b")?.textContent).filter(Boolean)).toEqual(["onduleur", "serveur", "télé"]);
    expect(row("serveur").closest("li")).toHaveAttribute("data-inside", "true");
    expect(row("serveur")).not.toHaveTextContent("inclus");
    expect(row("télé").closest("li")).toHaveAttribute("data-inside", "false");
  });

  it("dit où est compté un équipement montré sans celui d'en amont", () => {
    expect(show([SERVER], { every: [UPS, SERVER] })("serveur")).toHaveTextContent("inclus dans onduleur");
  });

  it("ne fait pas passer un total partiel pour une mesure, et signale une incohérence", () => {
    const row = show([device("onduleur", null, { partial_kwh: 2 }), SERVER, device("prise", 1, { exceeded: true }), device("coupé", 3, { partial_kwh: 0.5 }), device("année", 748.6, { partial_kwh: 0.09 })]);
    expect(row("onduleur")).toHaveTextContent("≥ 2,0 kWh");
    expect(row("onduleur")).toHaveTextContent("mesure absente");
    expect(row("prise")).toHaveTextContent("mesures à vérifier");
    expect(row("coupé")).toHaveTextContent("il manque au moins 0,50 kWh pendant ses heures sans mesure");
    expect(row("année")).not.toHaveTextContent("il manque"); // moins d'un demi pour cent : tu
  });

  it("dit un compteur inchangé, jamais quand il a compté", () => {
    const year = new Date().getFullYear();
    const row = show([device("borne", 0), device("télé", 1)], { unchanged: () => `${year}-08-04` });
    expect(row("borne")).toHaveTextContent("inchangé depuis le 4 août");
    expect(row("télé")).not.toHaveTextContent("inchangé");
  });

  it("replie un grand groupe, sauf si l'équipement choisi s'y trouve", () => {
    const many = Array.from({ length: 9 }, (_, index) => device(`prise ${index}`, 0.2, { parent: "onduleur" }));
    show([UPS, ...many]);
    expect(screen.queryByText("prise 8")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Afficher 3 de plus" }));
    expect(screen.getByText("prise 8")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Réduire" }));
    expect(screen.queryByText("prise 8")).toBeNull();
  });

  it("montre le groupe entier quand l'équipement choisi serait caché", () => {
    const many = Array.from({ length: 9 }, (_, index) => device(`prise ${index}`, 0.2, { parent: "onduleur" }));
    show([UPS, ...many], { chosen: "prise 8" });
    expect(screen.getByText("prise 8")).toBeInTheDocument();
  });
});
