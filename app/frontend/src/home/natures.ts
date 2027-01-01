// Types d'appareils par famille : ceux de la bibliothèque (``DEVICE_KINDS``) et les types précis
// d'une « Autre consommation » (backend : detection.Nature), qui ne changent que le libellé et
// l'icône.

import type { DeviceKind, HomeDevice } from "./types";

export const NATURES = [
  "Hob",
  "Oven",
  "Microwave",
  "RangeHood",
  "CoffeeMaker",
  "Refrigerator",
  "Freezer",
  "WineCooler",
  "Heater",
  "AirConditioner",
  "HeatPump",
  "Ventilation",
  "Dehumidifier",
  "HotTub",
  "WaterSoftener",
  "Irrigation",
  "Lighting",
  "Television",
  "Speaker",
  "Computer",
  "NetworkEquipment",
  "Vehicle",
  "ElectricBike",
] as const;
export type Nature = (typeof NATURES)[number];

export const isNature = (value: string): value is Nature => (NATURES as readonly string[]).includes(value);

export const FAMILIES: { key: string; types: (Nature | DeviceKind)[] }[] = [
  { key: "kitchen", types: ["Hob", "Oven", "Microwave", "RangeHood", "CoffeeMaker", "Dishwasher"] },
  { key: "cold", types: ["Refrigerator", "Freezer", "WineCooler"] },
  { key: "laundry", types: ["WashingMachine", "Dryer"] },
  { key: "air", types: ["Heater", "AirConditioner", "HeatPump", "Ventilation", "Dehumidifier"] },
  { key: "water", types: ["WaterHeater", "PoolPump", "HotTub", "WaterSoftener", "Irrigation"] },
  { key: "home", types: ["Lighting", "Television", "Speaker", "Computer", "NetworkEquipment"] },
  { key: "vehicle", types: ["Vehicle", "ElectricBike"] },
  { key: "energy", types: ["SolarInstallation", "Battery", "GridConnection"] },
  { key: "other", types: ["OtherLoad"] },
];

/** Rang d'un type dans la liste, pour ranger des appareils par famille. */
export const rankOf = (type: string): number => FAMILIES.flatMap((family) => family.types as string[]).indexOf(type);

/** Type qu'on dit d'un équipement : le précis, sinon celui de la bibliothèque. */
export const typeOf = (device: Pick<HomeDevice, "kind" | "nature">): Nature | DeviceKind => device.nature ?? device.kind;

/** « Autre consommation » sans type précis ni type propre (backend : natures.unspecified). */
export const isGeneric = (device: HomeDevice): boolean => device.kind === "OtherLoad" && !device.nature && !device.custom_type;
