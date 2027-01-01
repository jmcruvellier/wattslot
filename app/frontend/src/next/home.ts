// La maison déclarée (/api/home et /api/configuration), en tête de tous les écrans du nouveau
// design : ses équipements, leur type et leur place (placés par le calcul, suivis, installation).

import { createContext, useContext } from "react";

import type { Configuration, DeviceSettings } from "../home/configuration";
import type { HomeData } from "../home/HomeSummary";
import { PLACED } from "../home/summaryText";
import type { HomeDevice, HomeModel } from "../home/types";

export interface House {
  ready: boolean; // les deux réponses sont lues
  devices: HomeDevice[];
  configuration: Configuration | null;
  supply: HomeModel["supply"];
  meterSumsPhases: boolean | undefined;
  solar: boolean;
  battery: boolean;
  reload: () => void;
}

export const EMPTY_HOUSE: House = {
  ready: false,
  devices: [],
  configuration: null,
  supply: undefined,
  meterSumsPhases: undefined,
  solar: true,
  battery: true,
  reload: () => undefined,
};

export const HouseContext = createContext<House>(EMPTY_HOUSE);
export const useHouse = (): House => useContext(HouseContext);

export function settingsOf(house: House, key: string): DeviceSettings | undefined {
  return house.configuration?.devices.find((item) => item.key === key);
}

/** Type d'un équipement pour son icône : son type précis s'il en a un ; sinon, un appareil qui
 * attend une énergie avant une heure est une voiture. */
export function kindOf(house: House, key: string): string | null {
  const device = house.devices.find((item) => item.key === key);
  if (!device) return null;
  if (device.nature) return device.nature;
  if (device.kind === "OtherLoad" && settingsOf(house, key)?.behavior === "EnergyByDeadlineBehavior") return "Vehicle";
  return device.kind;
}

/** Clé d'un équipement du plan, connu par son nom (« Lave-linge #2 » : le lave-linge). */
export function keyOf(house: House, name: string): string | null {
  const bare = name.replace(/ #\d+$/, "");
  return house.devices.find((item) => item.name === bare)?.key ?? null;
}

const INSTALLATION = ["ProductionBehavior", "StorageBehavior", "GridBehavior"];

export interface Groups {
  placed: HomeDevice[]; // placés au meilleur moment
  installation: HomeDevice[]; // panneaux, batteries, réseau
  followed: HomeDevice[]; // suivis seulement
}

export function groups(house: House): Groups {
  const found: Groups = { placed: [], installation: [], followed: [] };
  for (const device of house.devices) {
    const settings = settingsOf(house, device.key);
    const behavior = settings?.behavior ?? "";
    if (INSTALLATION.includes(behavior) || ["SolarInstallation", "Battery", "GridConnection"].includes(device.kind)) {
      found.installation.push(device);
    } else if (PLACED.has(behavior) && settings?.planned) found.placed.push(device);
    else found.followed.push(device);
  }
  const order = ["SolarInstallation", "Battery", "GridConnection"];
  found.installation.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return found;
}

/** La maison telle que les éditeurs repris l'attendent. */
export function homeData(house: House): HomeData | null {
  if (!house.configuration) return null;
  return { devices: house.devices, configuration: house.configuration, supply: house.supply, meterSumsPhases: house.meterSumsPhases };
}
