// Adresses du nouveau design, après le « # » comme celles de l'ancien. Les anciennes adresses
// (liens du serveur, des éditeurs repris et des favoris) mènent à leur nouvelle place.

import { useCallback, useEffect, useRef, useState } from "react";

import { parseHash as parseClassic, resolveTarget } from "../nav/routes";

export const SETTINGS_PAGES = [
  "tariff",
  "objective",
  "supply",
  "cost",
  "home",
  "solar",
  "battery",
  "rules",
  "add",
  "notifications",
  "sleep",
  "assistant",
  "display",
  "status",
  "data",
  "calculation",
  "connection",
  "backup",
  "tools",
  "help",
  "news",
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

export type Period = "day" | "week" | "month" | "year";
const PERIODS: readonly string[] = ["day", "week", "month", "year"];
export type DeviceTab = "check" | "cycles" | "today" | "parts" | "months" | "notes" | "roof" | "settings";
const DEVICE_TABS: readonly string[] = ["check", "cycles", "today", "parts", "months", "notes", "roof", "settings"];

export type NextRoute =
  | { view: "now" }
  | { view: "day"; date: string | null } // aucune date : aujourd'hui
  | { view: "week" }
  | { view: "report"; period: Period; start: string | null }
  // Aucune date : la dernière période finie (jour, semaine) ou celle en cours.
  | { view: "follow"; period: Period; start: string | null }
  // ``at`` : départ, à l'heure de la maison, du cycle à montrer dans l'onglet des cycles, ou à noter
  // dans le carnet.
  | { view: "devices"; device: string | null; tab: DeviceTab | null; at?: { day: string; minute: number } }
  | { view: "settings"; page: SettingsPage | null };

/** Le jour qu'un écran montre ; ``null`` s'il n'en montre pas un seul, ou pas un de son adresse. */
export const dayOfRoute = (route: NextRoute): string | null =>
  route.view === "day" ? route.date : (route.view === "report" || route.view === "follow") && route.period === "day" ? route.start : null;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function hashOf(route: NextRoute): string {
  switch (route.view) {
    case "now":
      return "#/today";
    case "day":
      return route.date ? `#/planning/${route.date}` : "#/planning";
    case "week":
      return "#/week";
    case "report":
      return `#/report/${route.period}${route.start ? `/${route.start}` : ""}`;
    case "follow":
      return `#/follow/${route.period}${route.start ? `/${route.start}` : ""}`;
    case "devices":
      return route.device
        ? `#/home/device/${encodeURIComponent(route.device)}${route.tab ? `/${route.tab}` : ""}${route.tab && route.at ? `/${route.at.day}/${Math.round(route.at.minute)}` : ""}`
        : "#/home";
    case "settings":
      return route.page ? `#/settings/${route.page}` : "#/settings";
  }
}

// Sous-pages de l'ancien design rangées ailleurs.
const FORMER: Record<string, SettingsPage> = {
  templates: "tools",
  graph: "tools",
  library: "tools",
  backup: "backup",
  notifications: "notifications",
  voice: "assistant",
  display: "display",
  calculation: "calculation",
  status: "status",
  connection: "connection",
  news: "news",
};

export function parseNext(hash: string): NextRoute | null {
  const parts = hash.replace(/^#\/?/, "").split("/");
  const [section, first, second, third, fourth, fifth] = parts;
  if (section === "week") return { view: "week" };
  if (section === "planning") return { view: "day", date: first && DATE.test(first) ? first : null };
  if (section === "report" || section === "follow") {
    const period = PERIODS.includes(first ?? "") ? (first as Period) : "day";
    return { view: section, period, start: second && DATE.test(second) ? second : null };
  }
  if (section === "home" && first === "device" && second) {
    const tab = third && DEVICE_TABS.includes(third) ? (third as DeviceTab) : null;
    const at = (tab === "cycles" || tab === "notes") && fourth && DATE.test(fourth) && /^\d{1,4}$/.test(fifth ?? "") ? { day: fourth, minute: Number(fifth) } : undefined;
    return { view: "devices", device: decodeURIComponent(second), tab, ...(at && { at }) };
  }
  if (section === "settings" && (SETTINGS_PAGES as readonly string[]).includes(first ?? "")) {
    return { view: "settings", page: first as SettingsPage };
  }
  const former = parseClassic(hash);
  if (!former || former.section === "ui") return null;
  if (former.sub) return { view: "settings", page: FORMER[former.sub] ?? null };
  switch (former.section) {
    case "today":
      return { view: "now" };
    case "planning":
    case "curves":
      return { view: "day", date: null };
    case "home":
      return { view: "devices", device: null, tab: null };
    case "assistant":
      return { view: "settings", page: "assistant" };
    case "settings":
      return { view: "settings", page: null };
  }
}

/** Page d'un réglage demandé par une ancre de l'ancien design (« home#tariff »). */
function anchorRoute(anchor: string): NextRoute | null {
  if (["tariff", "objective", "supply", "solar", "battery", "data"].includes(anchor)) {
    return { view: "settings", page: anchor as SettingsPage };
  }
  if (anchor === "add-device") return { view: "settings", page: "add" };
  for (const prefix of ["settings-", "device-"]) {
    if (anchor.startsWith(prefix)) return { view: "devices", device: anchor.slice(prefix.length), tab: "settings" };
  }
  return null;
}

/** Cible d'un lien écrit pour l'ancien design : la mise en route, le diagnostic, les cartes. */
export function resolveNext(target: string): { route: NextRoute; anchor: string | null } | null {
  if (target.startsWith("#/")) {
    const route = parseNext(target);
    return route ? { route, anchor: null } : null;
  }
  const found = resolveTarget(target);
  if (!found) return null;
  const { anchor } = found;
  const route = (anchor && anchorRoute(anchor)) || parseNext(`#/${found.route.section}${found.route.sub ? `/${found.route.sub}` : ""}`);
  return route ? { route, anchor } : null;
}

const HOME: NextRoute = { view: "now" };

/** `leave` : exécute le changement d'adresse, ou le retient tant qu'un formulaire est modifié.
 * L'adresse suivie par le navigateur (lien, retour) revient alors à celle de la page affichée. */
export function useNextRoute(
  fallback: NextRoute = HOME,
  leave: (run: () => void) => void = (run) => run(),
  same: (a: NextRoute, b: NextRoute) => boolean = () => false,
): [NextRoute, (route: NextRoute) => void] {
  const [route, setRoute] = useState<NextRoute>(() => parseNext(window.location.hash) ?? fallback);
  const shown = useRef(route);
  const show = useCallback((next: NextRoute) => {
    shown.current = next;
    if (hashOf(next) !== window.location.hash) window.location.hash = hashOf(next);
    setRoute(next);
  }, []);
  useEffect(() => {
    const onHash = () => {
      const next = parseNext(window.location.hash) ?? HOME;
      const apply = () => {
        shown.current = next;
        setRoute(next);
      };
      if (same(shown.current, next)) {
        apply();
        return;
      }
      let free = false;
      leave(() => {
        if (free) show(next);
        else apply();
        free = true;
      });
      if (!free) window.history.pushState(null, "", hashOf(shown.current));
      free = true;
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [leave, same, show]);
  const go = useCallback(
    (next: NextRoute) => {
      if (same(shown.current, next)) show(next);
      else leave(() => show(next));
    },
    [leave, same, show],
  );
  return [route, go];
}
