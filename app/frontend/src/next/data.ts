// Lectures de l'API pour le nouveau design : la dernière réponse de chaque adresse reste à
// l'écran pendant une relecture ; une valeur jamais lue reste absente (« — »), jamais remplacée.

import { useCallback, useEffect, useMemo, useState } from "react";

import { ApiError, getJson } from "../api";
import type { Nature } from "../home/natures";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, minuteOfDay } from "../i18n/homeTime";
import { rereading, RUN_EVENT } from "../plan/planView";
import type { AnnouncedRun, DayKind, DayView, WeekView } from "../plan/types";
import type { Daylight } from "./decor";

const cache = new Map<string, unknown>();

/** Oublie les réponses gardées (tests). */
export function forgetReads(): void {
  cache.clear();
}

/** Lit d'avance une page voisine, pour l'afficher sans attente. Un échec ne dit rien : elle sera
 * lue pour de bon en l'ouvrant. */
export function readAhead(url: string): void {
  if (!cache.has(url)) void getJson<unknown>(url).then((data) => cache.set(url, data)).catch(() => undefined);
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
    // Page cachée (autre onglet, téléphone éteint) : rien n'est demandé ; relu au retour.
    let missed = false;
    const tick = () => {
      missed = document.hidden;
      if (!missed) void read();
    };
    const timer = every > 0 ? window.setInterval(tick, every) : null;
    const onShown = () => missed && tick();
    document.addEventListener("visibilitychange", onShown);
    const onRun = (event: Event) => rereading(event, read());
    window.addEventListener(RUN_EVENT, onRun);
    return () => {
      controller.abort();
      if (timer !== null) window.clearInterval(timer);
      window.removeEventListener(RUN_EVENT, onRun);
      document.removeEventListener("visibilitychange", onShown);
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
  // Où est allée la production, avec solar_kwh.
  solar_charge_kwh?: number | null;
  solar_export_kwh?: number | null;
  charge_kwh: number | null;
  grid_charge_kwh?: number | null; // dont achetée au réseau, hors de la consommation
  discharge_kwh: number | null;
  autonomy_percent: number | null;
  self_consumption_percent: number | null;
  cost_eur: number | null;
  subscription_eur: number | null;
  export_income_eur: number | null;
  reference_cost_eur: number | null;
  // Achat évité par le soleil direct et par la batterie ; acheté pour la recharger, sans être consommé.
  saved_solar_eur?: number | null;
  saved_battery_eur?: number | null;
  recharge_eur?: number | null;
  // CO₂ des achats, sur les seules heures dont l'intensité du réseau est connue.
  co2_kg?: number | null;
  co2_import_kwh?: number | null;
  co2_hours?: number;
  co2_hours_estimated?: number;
  co2_reference_kg?: number | null;
}

/** Première prévision du jour telle qu'elle a été gardée ; une série absente ne l'était pas. */
export interface FirstForecast {
  first_hour: number; // avant, rien n'était plus à prévoir
  production: number[];
  consumption: number[];
  soc_percent: number[];
  grid_import: number[] | null;
  grid_export: number[] | null;
  co2_g_kwh: number[] | null;
}

export interface DeviceEnergy {
  key: string;
  name: string;
  kind: string;
  energy_kwh: number | null;
  cost_eur: number | null;
  solar_percent: number | null; // du soleil, direct ou par la batterie
  cycles: number | null;
  cycles_at_least?: boolean; // minimum : en partie reconstruits sur les heures
  cycles_since?: string | null; // période connue en partie seulement : premier jour connu
  cycles_kwh?: number | null; // énergie de ces cycles ; le reste du total : hors des cycles
  // Pendant les heures où la maison est mesurée ; puis la part dont le prix est connu, et son coût.
  covered_kwh?: number | null;
  priced_kwh?: number | null;
  priced_cost_eur?: number | null;
  saved_solar_eur?: number | null; // achat évité sur cette même part
  saved_battery_eur?: number | null;
  // Branché derrière un autre, dont la mesure le compte déjà ; ``outside`` : les seules heures où
  // celle-ci manque.
  parent?: string | null;
  outside?: { energy_kwh: number | null; cost_eur: number | null; covered_kwh: number | null; priced_kwh: number | null; priced_cost_eur: number | null; saved_solar_eur?: number | null; saved_battery_eur?: number | null } | null;
  // En amont d'autres : ce qu'ils ont consommé pendant qu'il n'était pas mesuré, ce qu'aucun d'eux
  // n'explique, et s'ils comptent plus que lui.
  partial_kwh?: number | null;
  undetailed_kwh?: number | null;
  exceeded?: boolean;
}

/** Consommation de la maison qu'aucun équipement suivi n'explique. */
export interface Unmeasured {
  energy_kwh: number;
  cost_eur: number | null;
  solar_percent: number | null;
  split?: Unattributed | null;
}

export type UnattributedKind = "base" | "recurring" | "peak" | "other" | "unsplit";

export interface UnattributedPart {
  kind: UnattributedKind;
  energy_kwh: number;
  days: number; // jours où il y en a
  mean_w: number | null; // fond seulement
  slots: { start: number; end: number; days: number; energy_kwh: number }[]; // les plus grosses d'abord
  more_slots: boolean;
}

/** Répartition estimée ; ``parts`` vide : trop peu de jours mesurés. */
export interface Unattributed {
  days: number;
  parts: UnattributedPart[];
  bars: { start: number; parts: Partial<Record<UnattributedKind, number>> }[]; // heure, ou mois de 1 à 12
  refining: boolean; // les jours d'après manquent encore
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
  cost_eur?: number | null; // tout l'achat de l'heure, sans l'abonnement
  income_eur?: number | null;
  span?: number; // heures réelles réunies : 2 pour celle du passage à l'heure d'hiver
}

/** Part mesurée d'une heure pas encore close ; ``at`` et ``until`` en heures du jour. */
export interface OpenMean {
  kwh: number; // depuis le début de l'heure
  kw: number; // puissance moyenne, posée à ``at``
  at: number;
  last_kw: number; // dernier quart d'heure, posé à ``until``
  until: number;
}

export interface OpenLevel {
  percent: number;
  until: number;
}

export interface OpenHour {
  hour: number;
  production?: OpenMean | null;
  consumption?: OpenMean | null;
  bought?: OpenMean | null;
  sold?: OpenMean | null;
  soc?: OpenLevel | null;
}

/** Niveaux d'une batterie, ou d'un groupe (``phase`` seule), plus récents que ceux du plan. */
export interface BatteryLevels {
  key: string | null;
  phase: number | null;
  hours: Record<string, number>; // heures closes, à leur fin
  now: OpenLevel | null;
}

export interface CostBand {
  kind: "single" | "off_peak" | "peak" | "level" | "dynamic";
  price_eur_kwh: number | null;
  energy_kwh: number;
  cost_eur: number;
}

export interface DayCosts {
  bands: CostBand[];
  battery_kwh: number | null; // dont acheté pour la batterie
  battery_eur: number | null;
}

export type Level = "good" | "fair" | "poor";

export interface Accuracy {
  status: "ok" | "too_early" | "incomplete" | "no_forecast" | "no_detail";
  level: Level | null;
  worst: "production" | "consumption" | "battery" | null;
  hours: number;
  until: number | null;
  items: AccuracyItem[];
  missing?: ("production" | "consumption" | "battery")[]; // trop peu mesurées pour être jugées
  recalibrated_points: number | null;
  recalibrated_hour: number | null;
  made_at?: string | null; // calcul de la première prévision
  purchase?: { forecast: number; measured: number } | null; // achat au réseau, mêmes heures
  compared?: ComparedSoFar[]; // aujourd'hui : chaque énergie jusqu'à la dernière heure mesurée
  by_device?: boolean; // elle garde les heures prévues de chaque appareil
}

/** Une énergie mesurée et la prévision des mêmes heures ; ``percent`` : aucun si elle est petite. */
export interface ComparedSoFar {
  key: "production" | "consumption" | "grid_import" | "grid_export" | "charge" | "discharge";
  forecast: number;
  measured: number;
  percent: number | null;
}

export interface AccuracyItem {
  key: "production" | "consumption" | "battery";
  forecast: number;
  measured: number;
  gap: number; // batterie : écart moyen du niveau, en points
  percent: number | null;
  level: Level | null;
  final_hour?: number | null; // heure de ce niveau
  final_gap?: number | null; // batterie : écart signé du niveau de fin
  ranges?: GapRange[]; // quand l'écart s'est creusé ; batterie : ses échanges
  others?: number | null; // écart des autres heures
  offset?: boolean; // bien prévue au total, avec des écarts contraires
}

export interface GapRange {
  start_hour: number;
  end_hour: number;
  gap_kwh: number;
  /** Batterie : ce qu'elle a fait, d'après sa charge et sa décharge mesurées. */
  sense?: "charged" | "charge_more" | "charge_less" | "not_charged" | "discharged" | "discharge_more" | "discharge_less" | "not_discharged" | "charged_instead" | "discharged_instead" | "both_more" | "both_less" | "cycled_more" | "cycled_less" | null;
  reasons: GapReason[];
}

/** Un fait mesuré pendant une plage, jamais une cause supposée (``forecast_gaps.py``). */
export interface GapReason {
  code: "unplanned" | "moved" | "more" | "less" | "absent" | "elsewhere" | "running" | "announced" | "announced_off" | "unattributed" | "grid_charge" | "grid_charge_less" | "flows" | "level";
  device?: string | null;
  kwh?: number | null;
  planned_kwh?: number | null;
  total_kwh?: number | null;
  estimated_kwh?: number | null; // part qui pourrait correspondre à ``estimated_for``
  estimated_for?: string[]; // équipements déclarés sans capteur
  consumption_kwh?: number | null;
  production_kwh?: number | null;
  level_percent?: number | null;
  planned_percent?: number | null;
  start_hour?: number | null;
  end_hour?: number | null;
  decision?: "chosen" | "asked" | "cancelled" | "replanned" | "programmed" | "set" | null;
  at_min?: number | null;
}

/** Temps d'un jour : chaque heure relevée, ou la dernière prévision reçue pour elle. */
export interface DayWeather {
  condition: string | null;
  temperature_min: number | null;
  temperature_max: number | null;
  temperature_unit: string;
  hours: { hour: number; condition: string | null; temperature: number | null; source: "observed" | "forecast"; past: boolean; night?: boolean | null }[];
  midnight?: DayWeather["hours"][number] | null; // fin du jour : 0 h du lendemain
  // ``wind_kmh`` : relevé ; ``rate_mm_h`` : pluie ou neige prévue en ce moment.
  now: { condition: string | null; temperature: number | null; at: string; night?: boolean | null; wind_kmh?: number | null; rate_mm_h?: number | null } | null;
}

export interface PastRow {
  key: string;
  device: string;
  type: string;
  kind: "battery" | "cycle" | "runtime";
  actual: DayView["timeline"]["rows"][number]["actual"];
}

/** Le jour en cours sans sa prévision. */
export interface SoFar {
  until: string | null; // fin de la dernière heure comptée
  balance: Balance;
  costs: DayCosts | null;
}

/** Cycle fini parti ce jour-là, même s'il a fini le lendemain. */
export interface DayCycle {
  device: string; // clé de l'équipement
  start: string;
  end: string;
  minutes: number;
  energy_kwh: number;
  mean_w: number;
  hourly?: boolean; // reconstruit sur les heures : bornes à l'heure près
  unusual?: CycleRecord["unusual"]; // pas encore jugé par l'utilisateur
  usual_minutes?: number | null;
  usual_w?: number | null;
  cost_eur?: number | null; // calculés d'après le partage de la maison heure par heure
  solar_percent?: number | null; // aucun tant qu'une de ses heures n'est pas connue
  battery_percent?: number | null; // dont par la batterie ; aucun dans une maison sans batterie
}

export type EstimateIcon = Nature | "OtherLoad";

/** Énergie estimée d'un équipement sans capteur, ou de plusieurs dont le partage n'est pas connu
 * (``unmetered.py``). Jamais une mesure. */
export interface Estimate {
  key: string; // « unmetered: » et les identifiants
  devices: string[];
  names: string[];
  icon: EstimateIcon;
  linked: string | null; // appareil suivi qui a pris la suite
  parent: string | null; // appareil suivi qui le mesure déjà
  energy_kwh: number;
  cost_eur: number | null;
  solar_percent: number | null;
  covered_kwh?: number | null;
  priced_kwh?: number | null;
  priced_cost_eur?: number | null;
  saved_solar_eur?: number | null;
  saved_battery_eur?: number | null;
  days: number;
  slots: [number, number][];
  reduced?: boolean; // des mesures ont changé depuis
  refining?: boolean;
  missing_hours?: number; // heures sans mesure de son capteur
}

/** Ligne de la frise d'un équipement sans capteur : estimé aux heures mesurées ; aux heures prévues,
 * la part de lui que la courbe contient. */
export interface UnmeteredRow {
  key: string;
  devices: string[];
  names: string[];
  icon: EstimateIcon;
  // ``start_min`` et ``end_min`` : vraies bornes, au quart d'heure, quand la maison les montre.
  bars: { start_hour: number; end_hour: number; energy_kwh: number; planned: boolean; start_min?: number | null; end_min?: number | null }[];
  planned_hours: Record<string, number>;
  runs?: boolean | null; // annoncé pour ce jour : tournera, ou non
  skipped?: { start_hour: number; end_hour: number; energy_kwh: number; planned: boolean }[]; // ce qui n'est plus prévu
  cost_eur: number | null;
}

export interface DayReport {
  day: string;
  when: "past" | "today" | "future";
  view: DayKind | null;
  solar: boolean;
  battery: boolean;
  hours: ReportHour[];
  measured_until: number | null;
  measured?: SoFar | null; // aujourd'hui : les heures closes seules, comme dans le mois
  basis?: "measured"; // réduit à ce qui est mesuré (``measuredOnly``)
  open_hours?: OpenHour[]; // pour les courbes : les totaux ne comptent que les heures closes
  battery_levels?: BatteryLevels[];
  soc_start_percent: number | null;
  soc_start_measured?: boolean; // faux : niveau que le plan suppose à minuit
  soc_max_percent?: number | null; // le plus haut du jour, relevé puis prévu
  soc_max_hour?: number | null;
  balance: Balance;
  costs?: DayCosts | null;
  accuracy?: Accuracy | null;
  first_forecast?: FirstForecast | null;
  carbon?: boolean; // une entité donne l'intensité carbone du réseau
  device_hours?: Record<string, Record<string, number>>; // énergie mesurée de chaque heure
  weather?: DayWeather | null;
  daylight?: Daylight | null; // aujourd'hui : lever et coucher du soleil
  devices: DeviceEnergy[]; // jusqu'à la dernière heure close
  devices_now?: Record<string, number>; // aujourd'hui, appareils à cycles : jusqu'au dernier relevé
  unmeasured: Unmeasured | null;
  estimates?: Estimate[]; // équipements déclarés sans capteur, à part des appareils suivis
  estimate_hours?: Record<string, Record<string, number>>; // leur part de chaque heure
  unmetered_rows?: UnmeteredRow[]; // les mêmes dans la frise
  announced?: AnnouncedRun[]; // ce que l'utilisateur avait dit qui tournerait
  planned_costs: Record<string, number>;
  rows: PastRow[];
  cycles?: DayCycle[]; // cycles finis partis ce jour-là
  cycles_unknown?: string[]; // équipements dont les cycles de ce jour ne sont pas connus
}

export interface PeriodReport {
  period: "week" | "month" | "year";
  start: string;
  end: string;
  since: string | null;
  measured_from?: string | null; // première heure où la maison est mesurée
  measured_to?: string | null; // début de la dernière
  solar: boolean;
  battery: boolean;
  carbon?: boolean;
  balance: Balance;
  previous_cost_eur: number | null;
  buckets: { start: string; balance: Balance }[];
  devices: DeviceEnergy[];
  unmeasured: Unmeasured | null;
  estimates?: Estimate[];
}

export interface CycleRecord {
  start: string;
  end: string;
  minutes: number;
  energy_kwh: number;
  mean_w: number;
  unusual: "duration" | "power_high" | "power_low" | null;
  verdict: string | null;
  judgement?: number | null; // la note qui porte ce jugement
  notes?: number[]; // notes à montrer avec lui, dans l'ordre
  watts: number[];
  before_w?: number | null; // au repos, juste avant et juste après : pour le dessin seulement
  after_w?: number | null;
  split?: boolean; // une des charges d'une activité qui en enchaînait plusieurs
  uncertain?: boolean; // peut-être plusieurs charges : hors des cycles habituels
  hourly?: boolean; // reconstruit sur les heures : bornes à l'heure près, pas de courbe
  current?: LatestCycle["state"]; // pas encore fini : valeurs provisoires, hors des statistiques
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
  until?: string | null; // dernier jour, quand elle en couvre plusieurs
  kind: NoteKind;
  code: string | null;
  cycle_start: string | null;
  text: string;
}

export interface Alert {
  cycle: CycleRecord;
  usual: Usual;
  seen: Note | null;
  known?: boolean; // écart semblable déjà jugé normal : dit dans la fiche seulement
}

export interface DaySum {
  start: string;
  energy_kwh: number | null;
  returned_kwh: number | null;
  cost_eur: number | null;
  cycles: number | null; // null : inconnus, pas zéro
  cycles_at_least?: boolean;
  cycles_since?: string | null;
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

export interface DeviceSummary extends DeviceEnergy {
  behavior: string | null;
  unchanged_since?: string | null; // compteur peut-être figé : dernier jour où il a avancé
  last_start: string | null;
  alert: Alert | null;
  power_w: number | null; // panneaux : moyenne du dernier quart d'heure clos
  power_from?: string | null;
  power_until?: string | null;
}

/** Cycle pas encore dans l'historique : en marche, ou arrêté sans que sa fin soit établie. */
export interface LatestCycle {
  state: "running" | "pending";
  day: string;
  start: string | null; // valeurs provisoires ; aucune quand il est parti la veille
  end: string | null;
  minutes: number | null;
  energy_kwh: number | null;
  mean_w?: number | null;
  watts?: number[]; // chaque quart d'heure écoulé
  before_w?: number | null;
  unheard_since?: string | null; // mesures interrompues depuis
}

/** Le cycle en cours seul, relu chaque minute par la fiche ouverte. */
/** Puissance moyenne de cinq minutes, et la vitesse d'alors. */
export interface PowerPoint {
  hour: number;
  watts: number;
  mode: string | null;
  speed: number | null; // rang de la vitesse, 0 pour la moins puissante ; aucun à l'arrêt
}

export interface LatestAnswer {
  latest: LatestCycle | null;
  last_start: string | null; // dernier cycle fini : s'il change, l'historique est à relire
  power?: PowerPoint[];
}

export interface DeviceHistory {
  key: string;
  name: string;
  kind: string;
  behavior: string | null;
  cycles: CycleRecord[];
  latest?: LatestCycle | null;
  usual: Usual | null;
  alert: Alert | null;
  today?: DeviceHour[];
  power?: PowerPoint[]; // marche continue (filtration) : sa puissance d'aujourd'hui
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

/** Une ligne par heure d'horloge : le jour du passage à l'heure d'hiver en a deux de 2 h à 3 h,
 * réunies ici ; celui de l'heure d'été n'en a pas, et l'heure manque. */
export function clockHours(hours: ReportHour[]): ReportHour[] {
  const found: ReportHour[] = [];
  for (const item of hours) {
    const last = found[found.length - 1];
    if (last?.hour !== item.hour) {
      found.push(item);
      continue;
    }
    const both: ReportHour = { ...item, span: (last.span ?? 1) + 1, measured: last.measured && item.measured };
    for (const key of Object.keys(item) as (keyof ReportHour)[]) {
      const [a, b] = [last[key], item[key]];
      if (/_(kwh|eur)$/.test(key) && key !== "price_eur_kwh" && typeof a === "number") Object.assign(both, { [key]: typeof b === "number" ? a + b : null });
    }
    found[found.length - 1] = both;
  }
  return found;
}

/** Un jour : son bilan heure par heure, et sa vue du plan tant qu'elle existe. */
export function useDay(day: string | null): { report: Read<DayReport>; view: Read<DayView> } {
  const { language } = useI18n();
  const report = useApi<DayReport>(day ? `api/history/day/${day}?lang=${language}` : null);
  // Vue demandée en même temps que le bilan : aujourd'hui et demain se reconnaissent à leur date.
  // Le bilan, une fois là, a le dernier mot.
  const today = homeDay();
  const likely = day === today ? "today" : day === shiftDay(today, 1) ? "tomorrow" : null;
  const kind = report.data ? (report.data.view ?? null) : likely;
  const view = useApi<DayView>(kind ? `api/views/${kind}?lang=${language}` : null);
  const data = useMemo(() => report.data && { ...report.data, hours: clockHours(report.data.hours) }, [report.data]);
  return { report: { ...report, data }, view };
}

/** Le bilan du jour en cours, réduit à ses heures mesurées ; les autres restent à venir. Un jour
 * passé ou à venir ne change pas. */
export function measuredOnly(report: DayReport): DayReport {
  if (!report.measured) return report;
  const { balance, costs } = report.measured;
  const none = { production_kwh: null, consumption_kwh: null, solar_kwh: null, battery_kwh: null, grid_kwh: null, grid_charge_kwh: null, import_kwh: null, export_kwh: null, soc_percent: null, cost_eur: null, income_eur: null };
  return { ...report, basis: "measured", balance, costs, hours: report.hours.map((item) => (item.measured ? item : { ...item, ...none })) };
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

/** L'heure qu'il est dans ``day``, le jour du plan montré. Passé minuit, avant le calcul du
 * nouveau jour, c'est encore celui de la veille : il est fini (24 h), pas à son début. */
export function useDayHour(day: string): { hour: number; past: boolean } {
  const minute = useNowMinute();
  const past = day < homeDay();
  return { hour: past ? 24 : minute / 60, past };
}

export function shiftDay(day: string, count: number): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + count)).toISOString().slice(0, 10);
}

/** Temps d'une heure, si l'entité météo l'a donné ; rien n'est interpolé. */
export function weatherAt(weather: DayWeather | null | undefined, hour: number) {
  if (hour === 24) return weather?.midnight ?? null;
  return weather?.hours.find((item) => item.hour === hour) ?? null;
}
