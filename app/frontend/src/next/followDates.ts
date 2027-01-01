// Dates et nombres tels que Suivi les écrit.

import { useI18n } from "../i18n/I18nProvider";
import { capitalized } from "../plan/sky";
import type { Group } from "./followDays";
import { periodName } from "./periods";
import type { Period } from "./routes";

/** Singulier ou pluriel : « 0 jour » en français, « 0 days » en anglais. */
export const number = (language: string, count: number) => (new Intl.PluralRules(language).select(count) === "one" ? "one" : "other");

export const noon = (day: string) => new Date(`${day}T12:00:00`);

/** Dates d'une période, telles qu'une phrase les dit. */
export function useDates(period: Period) {
  const { language, t } = useI18n();
  // Intl écrit « 1 juin » : le français dit « 1er juin ».
  const say = (day: string, options: Intl.DateTimeFormatOptions) => {
    const said = noon(day).toLocaleDateString(language, options);
    return language === "fr" ? said.replace(/(^|\s)1 /, "$11er ") : said;
  };
  const short = (day: string) => say(day, { day: "numeric", month: "short" });
  const month = (day: string) => say(day, { month: "long", year: "numeric" });
  return {
    /** « Vendredi 1er mai ». */
    long: (day: string) => capitalized(say(day, { weekday: "long", day: "numeric", month: "long" })),
    short,
    month,
    /** « le 30 déc. 2026 », « du 21 au 27 déc. 2026 », « en septembre 2026 », « en 2026 ». */
    when: ({ start, end }: { start: string; end: string }) => {
      if (period === "day") return t("next.follow.when.day", { date: say(start, { day: "numeric", month: "short", year: "numeric" }) });
      if (period === "week") {
        const same = start.slice(0, 7) === end.slice(0, 7);
        const number = Number(start.slice(8));
        const from = same ? `${number}${language === "de" ? "." : language === "fr" && number === 1 ? "er" : ""}` : say(start, { day: "numeric", month: "short", ...(start.slice(0, 4) !== end.slice(0, 4) && { year: "numeric" }) });
        return t("next.follow.when.week", { from, to: say(end, { day: "numeric", month: "short", year: "numeric" }) });
      }
      return t(`next.follow.when.${period}`, { date: period === "month" ? month(start) : start.slice(0, 4) });
    },
    /** Nom court d'une période : la bulle d'un graphique, la période d'avant. */
    name: (start: string) => (period === "day" ? capitalized(say(start, { weekday: "short", day: "numeric", month: "short" })) : periodName(period, start, language)),
    before: (start: string) => (period === "day" ? t("next.follow.day_before") : period === "week" ? t("next.follow.week_before") : period === "month" ? say(start, { month: "long" }) : start.slice(0, 4)),
    /** Fin d'une période : « 27 déc. », « septembre ». */
    end: (group: Group) => (period === "day" || period === "week" ? short(group.end) : say(group.end, { month: "long" })),
    tick: (start: string, index: number): { label: string; short?: string } | null => {
      if (period === "day") return index % 7 === 0 ? { label: short(start), short: String(Number(start.slice(8))) } : null;
      if (period === "week") return index % 4 === 0 ? { label: short(start) } : null;
      if (period === "month") return { label: say(start, { month: "short" }), short: index % 2 === 0 ? say(start, { month: "short" }) : "" };
      return { label: start.slice(0, 4) };
    },
  };
}
