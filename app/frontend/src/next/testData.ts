// Données des tests du nouveau design : une maison, et le bilan d'un jour mesuré jusqu'à 14 h.

import type { Balance, DayReport, ReportHour } from "./data";
import type { House } from "./home";

export function balance(values: Partial<Balance> = {}): Balance {
  return {
    hours: 24,
    hours_planned: 0,
    hours_missing: 0,
    hours_priced: 24,
    consumption_kwh: null,
    solar_kwh: null,
    battery_kwh: null,
    battery_grid_kwh: null,
    grid_off_peak_kwh: null,
    grid_peak_kwh: null,
    grid_unpriced_kwh: null,
    production_kwh: null,
    import_kwh: null,
    export_kwh: null,
    charge_kwh: null,
    discharge_kwh: null,
    autonomy_percent: null,
    self_consumption_percent: null,
    cost_eur: null,
    subscription_eur: null,
    export_income_eur: null,
    reference_cost_eur: null,
    ...values,
  };
}

export function reportHour(hour: number, values: Partial<ReportHour> = {}): ReportHour {
  return {
    hour,
    measured: hour < 14,
    production_kwh: hour >= 8 && hour < 18 ? 1 : 0,
    consumption_kwh: 0.5,
    solar_kwh: 0,
    battery_kwh: 0,
    grid_kwh: 0.5,
    grid_charge_kwh: 0,
    import_kwh: 0.5,
    export_kwh: 0,
    soc_percent: 50,
    price_eur_kwh: 0.2,
    off_peak: hour < 6 || hour >= 22,
    ...values,
  };
}

export function dayReport(values: Partial<DayReport> = {}): DayReport {
  return {
    day: "2026-06-10",
    when: "today",
    view: "today",
    solar: true,
    battery: true,
    hours: Array.from({ length: 24 }, (_, hour) => reportHour(hour)),
    measured_until: 14,
    soc_start_percent: 50,
    balance: balance({ hours_planned: 10, consumption_kwh: 12, cost_eur: 1.2 }),
    devices: [],
    unmeasured: null,
    planned_costs: {},
    rows: [],
    ...values,
  };
}

export function house(values: Partial<House> = {}): House {
  return {
    ready: true,
    devices: [],
    configuration: null,
    supply: null as unknown as House["supply"],
    meterSumsPhases: undefined,
    solar: true,
    battery: true,
    reload: () => undefined,
    ...values,
  };
}
