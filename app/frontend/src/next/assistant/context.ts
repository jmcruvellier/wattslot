// L'écran regardé, tel qu'il est joint à une question : des repères seulement (écran, jour,
// appareil, départ d'un cycle). Le serveur y ajoute les quelques chiffres de cet écran.

import { createContext, useContext, useEffect } from "react";

import { zoned } from "../../i18n/homeTime";
import type { Language } from "../../i18n/translate";
import { shiftDay } from "../data";
import type { House } from "../home";
import type { Panel } from "../panel";
import { periodName, periodStart } from "../periods";
import type { NextRoute } from "../routes";

export interface ScreenContext {
  screen: "now" | "day" | "week" | "period" | "device" | "cycle" | "battery" | "home" | "settings";
  day?: string;
  period?: "week" | "month" | "year";
  device?: string;
  cycle?: string;
}

/** Ce qu'une fiche a de plus précis que l'adresse : le cycle affiché. */
export interface Focus {
  device: string;
  cycle: string;
}

export const FocusContext = createContext<(focus: Focus | null) => void>(() => undefined);

/** Signale le cycle affiché tant que sa fiche est là. */
export function useFocus(device: string, cycle: string | undefined): void {
  const set = useContext(FocusContext);
  useEffect(() => {
    if (!cycle) return;
    set({ device, cycle });
    return () => set(null);
  }, [set, device, cycle]);
}

type T = (key: string, params?: Record<string, string | number>) => string;

export interface Shown {
  id: string; // le même écran a le même identifiant
  context: ScreenContext;
  label: string;
  questions: string; // famille de questions proposées
}

const QUESTIONS = ["one", "two", "three"] as const;

/** Trois questions que cet écran appelle. */
export function questionsOf(shown: Shown, t: T): string[] {
  return QUESTIONS.map((item) => t(`next.ask.questions.${shown.questions}.${item}`));
}

export function screenOf(route: NextRoute, panel: Panel | null, focus: Focus | null, today: string, house: House, language: string, t: T): Shown {
  const make = (context: ScreenContext, label: string, questions: string = context.screen): Shown => ({ id: JSON.stringify(context), context, label, questions });
  const date = (day: string, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "long" }) => new Date(`${day}T12:00:00`).toLocaleDateString(language, options);
  const onDay = (day: string) => make({ screen: "day", day }, day === today ? t("next.ask.on.today") : t("next.ask.on.day", { date: date(day) }), day < today ? "past" : day > today ? "ahead" : "day");
  const battery = () => make({ screen: "battery" }, t("next.battery"));
  if (panel?.kind === "energy") {
    return panel.which === "battery" ? battery() : make({ screen: "now" }, t("next.ask.on.now"));
  }
  const ofDevice = (key: string) => {
    const device = house.devices.find((item) => item.key === key);
    if (!device) return make({ screen: "now" }, t("next.ask.on.now"));
    return device.kind === "Battery" ? battery() : make({ screen: "device", device: device.key }, device.name);
  };
  if (panel?.kind === "device") return ofDevice(panel.device);
  if (panel && "day" in panel) return onDay(panel.day);
  switch (route.view) {
    case "now":
      return make({ screen: "now" }, t("next.ask.on.now"));
    case "day":
      return onDay(route.date ?? today);
    case "week":
      return make({ screen: "week" }, t("next.ask.on.week"));
    // Suivi : la même période que dans Bilan, dont l'Assistant connaît les chiffres.
    case "follow":
    case "report": {
      if (route.period === "day") return onDay(route.start ?? (route.view === "follow" ? shiftDay(today, -1) : today));
      if (route.period === "week") {
        const week = periodStart("week", route.start ?? (route.view === "follow" ? shiftDay(today, -7) : today));
        return make({ screen: "period", day: week, period: "week" }, t("next.ask.on.report", { period: periodName("week", week, language as Language) }));
      }
      const month = route.period === "month";
      const start = `${(route.start ?? today).slice(0, month ? 7 : 4)}${month ? "-01" : "-01-01"}`;
      return make({ screen: "period", day: start, period: route.period }, t("next.ask.on.report", { period: date(start, month ? { month: "long", year: "numeric" } : { year: "numeric" }) }));
    }
    case "devices": {
      if (route.device === null) return make({ screen: "home" }, t("next.nav.devices"));
      if (route.device === "battery") return battery();
      const device = house.devices.find((item) => item.key === route.device);
      if (device && device.kind !== "Battery" && focus && focus.device === device.key && (route.tab === "cycles" || route.tab === "check" || route.tab === null)) {
        const day = new Date(focus.cycle).toLocaleDateString(language, zoned({ day: "numeric", month: "long" }));
        return make({ screen: "cycle", device: device.key, cycle: focus.cycle }, t("next.ask.on.cycle", { device: device.name, date: day }));
      }
      return ofDevice(route.device);
    }
    case "settings":
      return make({ screen: "settings" }, t("next.nav.settings"));
  }
}
