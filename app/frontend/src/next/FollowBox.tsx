// L'encadré de Suivi, à droite de la fiabilité : ce qui a le plus pesé, et pourquoi. Sa place et sa
// hauteur ne changent pas d'un jour à l'autre ni d'une vue à l'autre.

import { useState, type CSSProperties } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { minuteOfDay } from "../i18n/homeTime";
import { percentText, wholeHour } from "../plan/format";
import { LEVEL_COLOR, type Criterion } from "./criteriaOf";
import { shiftDay, type DayReport, type Read } from "./data";
import { causeOf, hoursOf } from "./followCause";
import { number, useDates } from "./followDates";
import { gapLevel, TREND, weigh, type FollowDay, type Group } from "./followDays";
import { PrecisionSheet } from "./Gaps";
import { Plain } from "./ui";

interface Said {
  label: string;
  title: string;
  value?: string;
  more?: string; // sous le titre, hors Jour
  text: string;
  also?: string; // Jour : les autres critères moyens ou faibles
}

function Box({ said, color, detail }: { said: Said; color?: string; detail?: { open: () => void; ready: boolean } }) {
  const { t } = useI18n();
  return (
    <div className="nx-follow-box" data-tone={color ? "" : undefined} style={color ? ({ "--tone": color } as CSSProperties) : undefined}>
      <small>{said.label}</small>
      {detail && (
        <Plain className="nx-link" disabled={!detail.ready} aria-haspopup="dialog" onClick={detail.open}>
          {t("next.follow.box.detail")} ›
        </Plain>
      )}
      <strong>
        <span>{said.title}</span>
        {said.value && <span>{said.value}</span>}
      </strong>
      {said.more !== undefined && <p>{said.more}</p>}
      <p className="nx-follow-two" title={said.text}>
        {said.text}
      </p>
      {said.more === undefined && <p>{said.also}</p>}
    </div>
  );
}

/** « +50 % » ; pour la batterie, l'écart moyen de son niveau, sans signe. */
function sized(key: Criterion["key"], day: FollowDay): string {
  const gap = day[`${key}_gap`] ?? 0;
  return key === "battery" ? percentText(Math.abs(gap)) : `${Math.round(gap) > 0 ? "+" : ""}${percentText(gap)}`;
}

/** Jour : le critère qui a donné la note, son écart et sa cause. */
export function DayBox({ group, today, since, criteria, report: { data: report, error } }: { group: Group; today: string; since: string | null; criteria: Criterion[]; report: Pick<Read<DayReport>, "data" | "error"> }) {
  const { language, t } = useI18n();
  const dates = useDates("day");
  const [open, setOpen] = useState(false);
  const day = group.days[0];
  const accuracy = report?.accuracy;
  const label = t("next.follow.box.day");
  if (!day?.level) {
    const text = () => {
      if (since === null) return t("next.follow.starts");
      if (group.start === today) return t("next.follow.box.today");
      // « 29 déc. » finit déjà par un point.
      if (group.start < since) return t("next.follow.since", { date: dates.short(since) }).replace(/\.\.$/, ".");
      if (!accuracy) return t(error === null ? "next.loading" : "next.unavailable");
      // Jugé à la prochaine passe du serveur, quelques minutes après minuit.
      if (accuracy.status === "ok") return t(group.start === shiftDay(today, -1) ? "next.follow.box.soon" : "next.precision_none.incomplete");
      return t(`next.precision_none.${accuracy.status === "no_forecast" || accuracy.status === "no_detail" ? "no_forecast" : "incomplete"}`);
    };
    const wait = group.start === today || (group.start === shiftDay(today, -1) && accuracy?.status === "ok");
    return <Box said={{ label, title: t(wait ? "next.follow.box.not_yet" : "next.follow.box.not"), text: text() }} />;
  }
  const kept = accuracy?.status === "ok" && accuracy.items.length > 0;
  const criterion = criteria.find((one) => one.key === day.worst);
  const gap = criterion && day[`${criterion.key}_gap`];
  const said = (): Said => {
    if (day.level === "good") return { label, title: t("next.follow.box.good"), text: t("next.follow.box.good_text") };
    const text = () => {
      if (!criterion) return t("next.follow.box.not_kept");
      if (kept) return causeOf(accuracy.items.find((item) => item.key === criterion.key), accuracy.made_at ? minuteOfDay(new Date(accuracy.made_at)) : null, language, t);
      if (!report && error === null) return t("next.loading");
      return t(report || error === 404 ? "next.follow.cause.gone" : "next.unavailable");
    };
    return { label: t("next.follow.weight.title"), title: criterion?.label ?? t("next.follow.weight.unknown"), value: gap == null ? undefined : sized(criterion!.key, day), text: text(), also: criterion && also() };
  };
  // Les autres critères hors des seuils : un fait de plus, jamais présenté comme lié au premier.
  const also = (): string | undefined => {
    const others = criteria.filter(({ key }) => key !== day.worst && gapLevel(key, day[`${key}_gap`] ?? 0) !== "good");
    const [one, two] = others;
    if (!one) return undefined;
    if (two) return t("next.follow.box.also_two", { one: `${one.label} ${sized(one.key, day)}`, two: `${two.label} ${sized(two.key, day)}` });
    if (one.key === "battery") return t("next.follow.box.also", { name: one.label, gap: t("next.follow.gap.capacity", { percent: sized(one.key, day) }) });
    const hours = kept ? hoursOf(accuracy.items.find((item) => item.key === one.key), []) : null;
    return t(`next.follow.box.also${hours ? "_at" : ""}`, { name: one.label, gap: sized(one.key, day), ...(hours && { start: wholeHour(hours.from, language), end: wholeHour(hours.to, language) }) });
  };
  const gone = error !== null || (report !== undefined && !kept);
  return (
    <>
      <Box said={said()} color={LEVEL_COLOR[day.level]} detail={gone ? undefined : { open: () => setOpen(true), ready: kept }} />
      {kept && <PrecisionSheet accuracy={accuracy} today={false} open={open} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Semaine, mois, année : le critère nettement en tête. En gris : il ne donne pas de note. */
export function PeriodBox({ group, since, criteria }: { group: Group; since: string | null; criteria: Criterion[] }) {
  const { language, t } = useI18n();
  const dates = useDates("day");
  const { bad, counts, first } = weigh(group.days, criteria.map((one) => one.key));
  const title = t("next.follow.weight.title");
  if (group.judged === 0) {
    const text = since === null ? t("next.follow.starts") : group.end < since ? t("next.follow.since", { date: dates.short(since) }).replace(/\.\.$/, ".") : t("next.follow.gap.none");
    return <Box said={{ label: title, title: t("next.follow.unjudged"), more: "", text }} />;
  }
  if (bad === 0) return <Box said={{ label: title, title: t("next.follow.box.nothing"), more: "", text: t("next.follow.weight.none") }} />;
  const days = t(`next.follow.box.bad_${number(language, bad)}`, { count: bad });
  // Une période finie n'aura pas d'autres jours : « trop tôt » ne se dit que de celle en cours.
  if (bad < TREND) return <Box said={{ label: title, title: t(group.open ? "next.follow.box.early" : "next.follow.box.few"), more: days, text: t("next.follow.box.early_text", { count: TREND }) }} />;
  if (!first) return <Box said={{ label: title, title: t("next.follow.box.tie"), more: days, text: "" }} />;
  const signs = group.days.flatMap((day) => (day.level !== null && day.level !== "good" && day.worst === first ? (day[`${first}_gap`] ?? []) : []));
  const text = first === "battery" ? "" : t("next.follow.box.signs", { more: signs.filter((gap) => gap > 0).length, less: signs.filter((gap) => gap < 0).length });
  return <Box said={{ label: title, title: criteria.find((one) => one.key === first)?.label ?? "", more: t("next.follow.box.of_bad", { count: counts[first], total: bad }), text }} />;
}
