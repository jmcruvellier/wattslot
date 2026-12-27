// Lectures de l'API pour le nouveau design : la dernière réponse de chaque adresse reste à
// l'écran pendant une relecture ; une valeur jamais lue reste absente (« — »), jamais remplacée.

import { useCallback, useEffect, useState } from "react";

import { ApiError, getJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, minuteOfDay } from "../i18n/homeTime";
import { RUN_EVENT } from "../plan/planView";
import type { DayKind, DayView, SkyDay, WeekView } from "../plan/types";

const cache = new Map<string, unknown>();

/** Oublie les réponses gardées (tests). */
export function forgetReads(): void {
  cache.clear();
}

export interface Read<T> {
  data: T | undefined;
  error: number | null; // code HTTP ; 0 : serveur injoignable
  loading: boolean;
  reload: () => void;
}

export function useApi<T>(url: string | null, every = 60_000): Read<T> {
  const [state, setState] = useState<{ url: string; data: unknown; error: number | null } | null>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    const read = () =>
      getJson<unknown>(url, controller.signal)
        .then((data) => {
          cache.set(url, data);
          setState({ url, data, error: null });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const status = error instanceof ApiError ? error.status : 0;
          if (status === 404) cache.delete(url);
          setState({ url, data: cache.get(url), error: status });
        });
    void read();
    const timer = every > 0 ? window.setInterval(() => void read(), every) : null;
    const onRun = () => void read();
    window.addEventListener(RUN_EVENT, onRun);
    return () => {
      controller.abort();
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener(RUN_EVENT, onRun);
    };
  }, [url, every, count]);
  const own = state !== null && state.url === url ? state : null;
  const data = (own ? own.data : url === null ? undefined : cache.get(url)) as T | undefined;
  const reload = useCallback(() => setCount((value) => value + 1), []);
  return { data, error: own?.error ?? null, loading: url !== null && own === null && data === undefined, reload };
}

// Réponses de backend : house_history.py.
export interface Balance {
  hours: number;
  hours_planned: number;
  hours_missing: number;
  hours_priced: number;
  consumption_kwh: number | null;
  solar_kwh: number | null;
  battery_kwh: number | null;
  battery_grid_kwh: number | null;
  grid_off_peak_kwh: number | null;
  grid_peak_kwh: number | null;
  grid_unpriced_kwh: number | null;
  production_kwh: number | null;
  import_kwh: number | null;
  export_kwh: number | null;
  charge_kwh: number | null;
  grid_charge_kwh?: number | null; // dont achetée au réseau, hors de la consommation
  discharge_kwh: number | null;
  autonomy_percent: number | null;
  self_consumption_percent: number | null;
  cost_eur: number | null;
  subscription_eur: number | null;
  export_income_eur: number | null;
  reference_cost_eur: number | null;
}

export interface DeviceEnergy {
  key: string;
  name: string;
  kind: string;
  energy_kwh: number | null;
  cost_eur: number | null;
  solar_percent: number | null;
  cycles: number | null;
  // Pendant les heures où la maison est mesurée ; puis la part dont le prix est connu, et son coût.
  covered_kwh?: number | null;
  priced_kwh?: number | null;
  priced_cost_eur?: number | null;
}

/** Consommation de la maison qu'aucun équipement suivi n'explique. */
export interface Unmeasured {
  energy_kwh: number;
  cost_eur: number | null;
  solar_percent: number | null;
}

export interface ReportHour {
  hour: number;
  measured: boolean;
  production_kwh: number | null;
  consumption_kwh: number | null;
  solar_kwh: number | null;
  battery_kwh: number | null;
  grid_kwh: number | null;
  grid_charge_kwh?: number | null; // acheté pour charger la batterie, hors de la consommation
  import_kwh: number | null;
  export_kwh: number | null;
  soc_percent: number | null;
  price_eur_kwh: number | null;
  off_peak: boolean;
}

export interface PastRow {
  key: string;
  device: string;
  type: string;
  kind: "battery" | "cycle" | "runtime";
  actual: DayView["timeline"]["rows"][number]["actual"];
}

export interface DayReport {
  day: string;
  when: "past" | "today" | "future";
  view: DayKind | null;
  solar: boolean;
  battery: boolean;
  hours: ReportHour[];
  measured_until: number | null;
  soc_start_percent: number | null;
  balance: Balance;
  devices: DeviceEnergy[];
  unmeasured: Unmeasured | null;
  planned_costs: Record<string, number>;
  rows: PastRow[];
}

export interface PeriodReport {
  period: "month" | "year";
  start: string;
  end: string;
  since: string | null;
  measured_from?: string | null; // première heure où la maison est mesurée
  measured_to?: string | null; // début de la dernière
  solar: boolean;
  battery: boolean;
  balance: Balance;
  previous_cost_eur: number | null;
  buckets: { start: string; balance: Balance }[];
  devices: DeviceEnergy[];
  unmeasured: Unmeasured | null;
}

export interface CycleRecord {
  start: string;
  end: string;
  minutes: number;
  energy_kwh: number;
  mean_w: number;
  unusual: "duration" | "power_high" | "power_low" | null;
  verdict: string | null;
  watts: number[];
}

export interface Usual {
  cycles: number;
  minutes: number;
  energy_kwh: number;
  mean_w: number;
  low_w: number[];
  high_w: number[];
}

export type NoteKind = "note" | "normal" | "fault" | "unknown" | "maintenance";

export interface Note {
  id: number;
  created_at: string;
  day: string;
  kind: NoteKind;
  code: string | null;
  cycle_start: string | null;
  text: string;
}

export interface Alert {
  cycle: CycleRecord;
  usual: Usual;
  seen: Note | null;
}

export interface DaySum {
  start: string;
  energy_kwh: number | null;
  returned_kwh: number | null;
  cost_eur: number | null;
  cycles: number | null;
  hours?: number; // heures mesurées
  priced_kwh?: number | null; // part dont le prix est connu, et son coût
  priced_cost_eur?: number | null;
}

/** Une heure close d'aujourd'hui, d'après les seuls capteurs de l'équipement. */
export interface DeviceHour {
  hour: number;
  energy_kwh: number | null; // consommée, produite, chargée ou achetée
  returned_kwh: number | null; // rendue par la batterie, ou envoyée au réseau
  soc_percent: number | null;
}

export interface DeviceSummary {
  key: string;
  name: string;
  kind: string;
  behavior: string | null;
  energy_kwh: number | null;
  cost_eur: number | null;
  solar_percent: number | null;
  cycles: number | null;
  last_start: string | null;
  alert: Alert | null;
  power_w: number | null; // panneaux : moyenne du dernier quart d'heure clos
  power_from?: string | null;
  power_until?: string | null;
  covered_kwh?: number | null;
  priced_kwh?: number | null;
  priced_cost_eur?: number | null;
}

export interface DeviceHistory {
  key: string;
  name: string;
  kind: string;
  behavior: string | null;
  cycles: CycleRecord[];
  usual: Usual | null;
  alert: Alert | null;
  today?: DeviceHour[];
  days: DaySum[];
  months: DaySum[];
  notes: Note[];
}

/** Aujourd'hui, au calendrier de la maison d'après le plan ; sans plan, celui du navigateur. */
export function useTodayView(): Read<DayView> & { today: string } {
  const { language } = useI18n();
  const read = useApi<DayView>(`api/views/today?lang=${language}`);
  return { ...read, today: read.data?.day ?? homeDay() };
}

export function useWeekView(): Read<WeekView> {
  const { language } = useI18n();
  return useApi<WeekView>(`api/views/week?lang=${language}`);
}

/** Un jour : son bilan heure par heure, et sa vue du plan tant qu'elle existe. */
export function useDay(day: string | null): { report: Read<DayReport>; view: Read<DayView> } {
  const { language } = useI18n();
  const report = useApi<DayReport>(day ? `api/history/day/${day}?lang=${language}` : null);
  const kind = report.data?.view ?? null;
  const view = useApi<DayView>(kind ? `api/views/${kind}?lang=${language}` : null);
  return { report, view };
}

/** Minute courante, à l'heure de la maison, avancée toutes les 30 s. */
export function useNowMinute(): number {
  const [minute, setMinute] = useState(() => minuteOfDay());
  useEffect(() => {
    const timer = window.setInterval(() => setMinute(minuteOfDay()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return minute;
}

export function shiftDay(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

/** Température d'une heure, si l'entité météo la donne ; rien n'est interpolé. */
export function skyAt(sky: SkyDay | null | undefined, hour: number) {
  return sky?.hours.find((item) => item.hour === hour) ?? null;
}
