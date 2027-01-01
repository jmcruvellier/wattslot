// Puissances du moment, relues toutes les dix secondes tant qu'un écran les montre (backend :
// instant.py). Une seule lecture pour toute la page, à part de la vue du jour et de l'historique :
// seuls les chiffres du moment se redessinent. Rien n'est demandé page cachée.

import { useMemo, useSyncExternalStore } from "react";

import { getJson } from "../api";
import type { Language } from "../i18n/translate";
import { power, time } from "../plan/format";
import { RUN_EVENT } from "../plan/planView";
import type { BatteryNow, Now } from "../plan/types";
import { useShell } from "./shell";

export const EVERY = 10_000;
/** Sans réponse depuis ce délai, les puissances gardées à l'écran sont dites anciennes. */
const LOST = 60_000;

type T = (key: string, params?: Record<string, string | number>) => string;

export interface Reading {
  at: string; // dernier changement du capteur, ou fin de la moyenne
  minutes?: number; // moyenne sur cette durée ; aucune : capteur de puissance
  old?: boolean;
}

export type Measure = "sun" | "home" | "battery" | "grid";

export interface Instant {
  moment: string; // heure du serveur
  heard_at?: string; // dernier relevé reçu des panneaux, des batteries ou du réseau
  last_at?: string; // plus rien de récent
  production_w?: number;
  consumption_w?: number;
  battery_w?: number;
  grid_w?: number;
  soc_percent?: number;
  readings?: Partial<Record<Measure, Reading>>;
  batteries?: { key: string; soc_percent?: number; stored_kwh?: number; power_w?: number; reading?: Reading }[];
  devices?: Record<string, { power_w: number; reading: Reading }>;
  unsettled?: boolean; // les mesures ne vont pas ensemble : pas de consommation à dire
}

/** Le moment tel que les écrans le lisent. Sans ``instant`` : la vue du jour, comme avant. */
export type LiveNow = Now & { instant?: Instant };

interface State {
  data: Instant | null;
  failed: boolean; // la dernière lecture n'a pas abouti
  lost: boolean; // plus de réponse depuis LOST
}

const NOTHING: State = { data: null, failed: false, lost: false };
let state = NOTHING;
let readAt = 0;
let timer: number | null = null;
let controller: AbortController | null = null;
let resting = false; // maison éteinte : personne ne lit ces chiffres
const listeners = new Set<() => void>();

function set(next: State) {
  state = next;
  for (const listener of listeners) listener();
}

function read() {
  if (document.hidden || resting || controller) return; // la précédente court encore : pas de file d'attente
  const own = new AbortController();
  controller = own;
  // Une réponse qui ne vient jamais ne doit pas bloquer les suivantes.
  const limit = window.setTimeout(() => own.abort(), EVERY);
  getJson<Instant>("api/instant", own.signal)
    .then((data) => {
      if (controller !== own) return;
      readAt = Date.now();
      set({ data, failed: false, lost: false });
    })
    .catch(() => {
      if (controller === own) set({ data: state.data, failed: true, lost: Date.now() - readAt > LOST });
    })
    .finally(() => {
      window.clearTimeout(limit);
      if (controller === own) controller = null;
    });
}

/** Ne relit plus rien tant que l'écran est noir ; relit aussitôt qu'il se rallume. */
export function restInstant(on: boolean): void {
  resting = on;
  if (!on && listeners.size > 0) onShown();
}

function onShown() {
  if (document.hidden || resting) return;
  // Retour après une longue absence : les chiffres d'avant ne passent pas pour ceux du moment.
  if (state.data && Date.now() - readAt > LOST) set({ ...state, lost: true });
  read();
}

function start() {
  read();
  timer = window.setInterval(read, EVERY);
  document.addEventListener("visibilitychange", onShown);
  window.addEventListener(RUN_EVENT, read); // « Rafraîchir » : sans attendre la prochaine
}

function stop() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  const pending = controller;
  controller = null;
  pending?.abort();
  document.removeEventListener("visibilitychange", onShown);
  window.removeEventListener(RUN_EVENT, read);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    if (state.data && Date.now() - readAt > LOST) state = NOTHING;
    start();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stop();
  };
}

/** Oublie la dernière lecture (tests). */
export function forgetInstant(): void {
  state = NOTHING;
}

/** La vue du jour, ses puissances et ses niveaux remplacés par ceux de l'instant. */
export function merged(now: Now | null | undefined, instant: Instant | null, lost = false): LiveNow | null {
  if (!instant) return now ?? null;
  const known = new Map((now?.batteries ?? []).map((item) => [item.key, item]));
  const batteries = (instant.batteries ?? []).map((item): BatteryNow => {
    const before = known.get(item.key);
    return {
      key: item.key,
      name: before?.name ?? item.key,
      capacity_kwh: before?.capacity_kwh ?? null,
      soc_percent: item.soc_percent ?? null,
      stored_kwh: item.stored_kwh ?? null,
      power_w: item.power_w ?? null,
    };
  });
  const aged = (reading: Reading): Reading => ({ ...reading, old: true });
  const readings = instant.readings ?? {};
  return {
    off_peak: false,
    sentence: null,
    ...now,
    since: null,
    until: null,
    last_at: instant.last_at ?? null,
    production_w: instant.production_w ?? null,
    consumption_w: instant.consumption_w ?? null,
    battery_w: instant.battery_w ?? null,
    grid_w: instant.grid_w ?? null,
    soc_percent: instant.soc_percent ?? null,
    batteries,
    instant: lost
      ? {
          ...instant,
          readings: Object.fromEntries(Object.entries(readings).map(([key, item]) => [key, aged(item)])),
          batteries: instant.batteries?.map((item) => (item.reading ? { ...item, reading: aged(item.reading) } : item)),
        }
      : instant,
  };
}

/** Le moment, à jour toutes les dix secondes. Le composant qui l'appelle se redessine seul. */
export function useNow(): { now: LiveNow | null; loading: boolean } {
  const { view, viewLoading } = useShell();
  const { data, failed, lost } = useSyncExternalStore(subscribe, () => state);
  const base = view?.now;
  const now = useMemo(() => (data || failed ? merged(base, data, lost) : null), [base, data, failed, lost]);
  return { now, loading: now === null && (viewLoading || (!data && !failed)) };
}

/** Puissance d'un appareil à cet instant, si son capteur répond et n'est pas resté figé. */
export function ownPower(now: LiveNow | null, key: string | null): number | null {
  const own = key === null ? undefined : now?.instant?.devices?.[key];
  return own && !own.reading.old ? own.power_w : null;
}

/** Plus rien de récent dans toute la maison : maison muette ou liaison perdue. Une seule puissance ancienne
 * ne dit rien de l'âge des autres mesures. */
export function allOld(now: LiveNow | null): boolean {
  if (now?.last_at) return true;
  const readings = [...Object.values(now?.instant?.readings ?? {}), ...(now?.instant?.batteries ?? []).flatMap((item) => item.reading ?? [])];
  return readings.length > 0 && readings.every((reading) => reading.old);
}

/** « ≈ 640 W » pour une moyenne, « 640 W » pour un capteur de puissance. */
export const watts = (value: number, reading: Reading | undefined): string => `${reading?.minutes ? "≈ " : ""}${power(value)}`;

/** Ce qu'une valeur a de particulier : une moyenne, ou un relevé ancien. Rien si elle est directe. */
export function readingNote(reading: Reading | undefined, language: Language, t: T): string | undefined {
  if (!reading) return undefined;
  if (reading.old) return t("next.instant.old", { time: time(reading.at, language) });
  return reading.minutes ? t("next.instant.mean", { count: Math.max(1, Math.round(reading.minutes)) }) : undefined;
}

/** « il y a 12 s », « il y a 7 min », puis l'heure. ``moment`` : l'horloge du serveur. */
export function agoText(moment: string, at: string, language: Language, t: T): string {
  const seconds = Math.max(0, Math.round((Date.parse(moment) - Date.parse(at)) / 1000));
  if (seconds < 60) return t("next.instant.seconds", { count: seconds });
  return seconds < 3600 ? t("next.instant.minutes", { count: Math.floor(seconds / 60) }) : time(at, language);
}

/** L'âge des mesures de la maison, d'après l'heure du dernier relevé et non celle de la lecture. */
export function ageText(now: LiveNow | null, language: Language, t: T): string | null {
  const instant = now?.instant;
  if (!instant) return now?.since && now.until ? t("next.mean_of", { start: time(now.since, language), end: time(now.until, language) }) : null;
  if (!instant.heard_at || instant.last_at) return null; // chaque mesure le dit déjà
  const age = t("next.instant.read", { when: agoText(instant.moment, instant.heard_at, language, t) });
  const spans = Object.values(instant.readings ?? {}).flatMap((item) => (item.minutes ? [item.minutes] : []));
  return spans.length > 0 ? `${age} · ${t("next.instant.legend", { count: Math.max(1, Math.round(Math.max(...spans))) })}` : age;
}

/** Textes rares qui, sur ordinateur, toucheraient le toit : « always » dans toute fenêtre (relevé
 * ancien, mesures non concordantes), « small » dans une fenêtre étroite ou basse (production
 * négligeable, 10 kW et plus). La maison leur laisse alors leur rangée (`next.css`). */
export function longText(now: LiveNow | null | undefined): "always" | "small" | undefined {
  if (!now) return undefined;
  const readings = Object.values(now.instant?.readings ?? {});
  if (now.last_at || now.instant?.unsettled || readings.some((reading) => reading.old)) return "always";
  const watts = [now.production_w, now.consumption_w, now.grid_w].map((value) => Math.abs(value ?? 0));
  const faint = now.production_w != null && now.production_w <= 20 && Math.round(now.production_w) > 0;
  return faint || Math.max(...watts) >= 9950 ? "small" : undefined;
}
