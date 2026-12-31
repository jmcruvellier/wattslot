// Ce que le soleil et la batterie ont évité d'acheter, appareil par appareil, jusqu'à l'économie de
// la maison : chaque ligne vient du serveur (house_history), le reste est ce que la maison compte
// de plus que ses appareils.

import type { Balance, DeviceEnergy, Estimate } from "./data";
import { withEstimates, type Row } from "./unmetered";
import { branches, countedOnce, leastOf, type Branch } from "./upstream";

/** Payé au réseau, puis achat évité par le soleil direct et par la batterie. */
export interface Amounts {
  paid: number;
  solar: number;
  battery: number;
}

export const whole = ({ paid, solar, battery }: Amounts) => paid + solar + battery;
export const savedOf = ({ solar, battery }: Amounts) => solar + battery;

const add = (all: Amounts, one: Amounts | null): Amounts => (one ? { paid: all.paid + one.paid, solar: all.solar + one.solar, battery: all.battery + one.battery } : all);
const NONE: Amounts = { paid: 0, solar: 0, battery: 0 };

type Priced = Pick<DeviceEnergy, "cost_eur" | "priced_cost_eur" | "saved_solar_eur" | "saved_battery_eur">;

/** Sur les heures dont le prix est connu ; ``null`` s'il n'y en a pas. */
export function amountsOf(item: Priced): Amounts | null {
  const paid = item.priced_cost_eur ?? item.cost_eur;
  if (paid === null || item.saved_solar_eur == null || item.saved_battery_eur == null) return null;
  return { paid, solar: item.saved_solar_eur, battery: item.saved_battery_eur };
}

export interface SavingRow {
  row: Row;
  amounts: Amounts | null;
  inside: Row[]; // branchés derrière lui : déjà dans sa ligne
}

export interface Savings {
  rows: SavingRow[]; // de ce qui a le plus économisé au moins
  others: SavingRow[]; // les plus petits, réunis en une ligne
  rest: { kwh: number; amounts: Amounts; inside: Estimate[] };
  devices: Amounts;
  sold: number;
  recharge: number;
  cost: number;
  reference: number; // leur écart est l'économie de la maison
}

const FIRST = 7;
const LARGE = 0.05; // part de la consommation à partir de laquelle un appareil a toujours sa ligne

const inside = <T,>(branch: Branch<T>): T[] => branch.children.flatMap((child) => [child.item, ...inside(child)]);

/** ``null`` : maison sans panneaux ni batterie, ou prix inconnus. */
export function savingsOf(devices: DeviceEnergy[], estimates: Estimate[], balance: Balance): Savings | null {
  const { reference_cost_eur: reference, cost_eur: cost, saved_solar_eur: solar, saved_battery_eur: battery } = balance;
  if (reference === null || cost === null || solar == null || battery == null) return null;
  const every = withEstimates(devices, estimates);
  // Un équipement seulement estimé reste dans « Reste de la maison » : aucun compteur ne l'en sépare.
  const guessed = (row: Row) => row.estimate !== undefined && !row.estimate.linked;
  const measured = every.filter((row) => !guessed(row));
  const shown = every.filter((row) => (row.energy_kwh ?? 0) >= 0.005 || (row.partial_kwh ?? 0) >= 0.05 || row.estimate?.parent || row.estimate?.missing_hours);
  const roots = branches(shown.filter((row) => !guessed(row) || row.estimate?.parent), every)
    .filter((branch) => !guessed(branch.item))
    .map((branch): SavingRow => ({ row: branch.item, amounts: amountsOf(branch.item), inside: inside(branch) }))
    .sort((a, b) => (b.amounts ? savedOf(b.amounts) : -1) - (a.amounts ? savedOf(a.amounts) : -1) || (leastOf(b.row) ?? 0) - (leastOf(a.row) ?? 0));
  const once = countedOnce(measured);
  const all = once.reduce((sum, item) => add(sum, amountsOf(item)), NONE);
  const house: Amounts = { paid: reference - (balance.subscription_eur ?? 0) - solar - battery, solar, battery };
  const least = LARGE * (balance.consumption_kwh ?? 0);
  const own = (one: SavingRow, index: number) => index < FIRST || (one.row.energy_kwh ?? 0) >= least;
  // Un seul petit appareil garde son nom : « 1 autre appareil » n'en dirait pas plus.
  const alone = roots.filter((one, index) => !own(one, index)).length === 1;
  return {
    rows: roots.filter((one, index) => alone || own(one, index)),
    others: alone ? [] : roots.filter((one, index) => !own(one, index)),
    rest: {
      kwh: (balance.consumption_kwh ?? 0) - once.reduce((sum, item) => sum + (item.covered_kwh ?? 0), 0),
      amounts: { paid: house.paid - all.paid, solar: house.solar - all.solar, battery: house.battery - all.battery },
      inside: estimates.filter((one) => !one.linked && !one.parent && one.energy_kwh > 0),
    },
    devices: all,
    sold: balance.export_income_eur ?? 0,
    recharge: balance.recharge_eur ?? 0,
    cost,
    reference,
  };
}

/** Plusieurs lignes en une ; les montants inconnus n'y comptent pas. */
export const together = (rows: SavingRow[]): { kwh: number; amounts: Amounts } => ({
  kwh: rows.reduce((sum, one) => sum + (one.row.energy_kwh ?? 0), 0),
  amounts: rows.reduce((sum, one) => add(sum, one.amounts), NONE),
});
