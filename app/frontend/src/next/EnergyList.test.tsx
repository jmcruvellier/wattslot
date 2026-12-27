// Les cycles d'une période : exacts, au moins, connus en partie, aucun, inconnus.

import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { DeviceEnergy } from "./data";
import { EnergyList } from "./EnergyList";
import { EMPTY_HOUSE, HouseContext, type House } from "./home";

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
});

const device = (key: string, more: Partial<DeviceEnergy>): DeviceEnergy => ({ key, name: key, kind: "Dryer", energy_kwh: 10, cost_eur: null, solar_percent: null, cycles: null, ...more });

it("dit ce que vaut un nombre de cycles, et ne confond pas inconnu et aucun", () => {
  const house = { ...EMPTY_HOUSE, configuration: { devices: ["exact", "part", "zero", "unknown"].map((key) => ({ key, behavior: "CycleBehavior" })) } } as unknown as House;
  const year = new Date().getFullYear();
  render(
    <I18nProvider>
      <HouseContext value={house}>
        <EnergyList
          onOpen={() => undefined}
          devices={[
            device("exact", { cycles: 16, cycles_kwh: 10 }),
            device("part", { cycles: 8, cycles_kwh: 4, cycles_at_least: true, cycles_since: `${year}-11-17` }),
            device("zero", { cycles: 0, cycles_kwh: 0 }),
            device("unknown", {}),
            device("tv", {}),
          ]}
        />
      </HouseContext>
    </I18nProvider>,
  );
  const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
  expect(row("exact")).toHaveTextContent("16 cycles");
  expect(row("part")).toHaveTextContent("≥ 8 cycles · connus depuis le 17 nov.");
  // Le reste de l'énergie contient peut-être d'autres cycles : rien n'est dit « hors cycle ».
  expect(row("part")).not.toHaveTextContent("hors cycle");
  expect(row("zero")).toHaveTextContent("aucun cycle");
  expect(row("unknown")).toHaveTextContent("cycles inconnus");
  expect(row("tv")).not.toHaveTextContent(/cycle/); // un appareil sans cycles
});
