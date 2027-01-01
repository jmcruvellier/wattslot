// Fiabilité d'une période, critère par critère : ce qui a le plus pesé sur les jours moyens ou
// faibles, puis l'écart de chacun heure par heure, jour par jour ou mois par mois. Le critère
// principal d'un jour vient du serveur (``worst``) : rien n'est deviné ici.

import { useState, type CSSProperties, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { percentText, wholeHour } from "../plan/format";
import { capitalized } from "../plan/sky";
import { forecastAt } from "./Compare";
import { LEVEL_COLOR, type Criterion } from "./criteriaOf";
import { shiftDay, type DayReport, type Read } from "./data";
import { number, useDates } from "./followDates";
import { gapLevel, LEVELS, THRESHOLDS, TREND, usualGap, weigh, type FollowDay, type GapKey, type Group } from "./followDays";
import { ChartHead, LevelKeys } from "./FollowParts";
import { COLORS } from "./model";
import { usePanel } from "./panel";
import Plot, { type PlotProps } from "./Plot";
import type { Period } from "./routes";
import { Plain } from "./ui";
import { energyText } from "./units";

const OWN = { production: COLORS.sun, consumption: COLORS.home, battery: COLORS.battery };
const GREY = "var(--nx-follow-grey)";
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];

const signed = (value: number, text: string) => (value > 0 ? `+${text}` : text);
/** Dernière place où ``test`` est vrai, ou −1. */
const lastOf = <T,>(items: T[], test: (item: T) => boolean) => items.reduce((found, item, index) => (test(item) ? index : found), -1);
const isBad = (day: FollowDay | undefined) => day?.level === "fair" || day?.level === "poor";

/** Ce qui a le plus pesé : en Jour son nom, sinon le nombre de jours de chaque critère. */
export function Weight({ group, period, criteria }: { group: Group; period: Period; criteria: Criterion[] }) {
  const { language, t } = useI18n();
  if (period === "day") {
    const name = criteria.find((one) => one.key === group.days[0]?.worst)?.label;
    return isBad(group.days[0]) && name ? (
      <p>
        {t("next.follow.weight.day")} <b>{name}</b>
      </p>
    ) : null;
  }
  const { bad, counts, unknown, first } = weigh(group.days, criteria.map((one) => one.key));
  if (bad === 0) return <p>{t("next.follow.weight.none")}</p>;
  const days = (count: number) => t(`next.follow.count_${number(language, count)}`, { count });
  const rows = [...criteria.map(({ key, label }) => ({ key: key as string, label, count: counts[key] })), ...(unknown > 0 ? [{ key: "unknown", label: t("next.follow.weight.unknown"), count: unknown }] : [])];
  return (
    <div className="nx-follow-weight">
      <ChartHead title={t("next.follow.weight.title")} span={t(`next.follow.weight.among_${number(language, bad)}`, { count: bad })} />
      <dl>
        {rows.map(({ key, label, count }) => (
          <div key={key} data-first={key === first || undefined}>
            <dt>{label}</dt>
            <dd aria-hidden="true">
              <i style={{ "--part": count / bad } as CSSProperties} />
            </dd>
            <dd>{days(count)}</dd>
          </div>
        ))}
      </dl>
      {bad < TREND && <p className="nx-note">{t("next.follow.weight.few")}</p>}
    </div>
  );
}

/** Ce qui est choisi sur les graphiques, lu d'un coup pour tous les critères. */
function Picked({ title, values, worst, open }: { title: string; values: { key: string; label: string; value: string }[] | string; worst?: GapKey | null; open?: { label: string; go: () => void } }) {
  const { t } = useI18n();
  return (
    <div className="nx-follow-picked" aria-live="polite">
      <b>{title}</b>
      {typeof values === "string" ? (
        <span>{values}</span>
      ) : (
        values.map(({ key, label, value }) =>
          key === worst ? (
            <strong key={key}>
              <span aria-hidden="true">▾ </span>
              <span className="visually-hidden">{t("next.follow.weight.title")} : </span>
              {label} {value}
            </strong>
          ) : (
            <span key={key}>
              {label} {value}
            </span>
          ),
        )
      )}
      {open && (
        <Plain className="nx-link" onClick={open.go}>
          {open.label} ›
        </Plain>
      )}
    </div>
  );
}

interface CriteriaProps {
  group: Group;
  before: Group | null;
  period: Period;
  today: string;
  criteria: Criterion[];
  report: Pick<Read<DayReport>, "data" | "error">; // le jour, heure par heure ; lu une fois pour les deux volets
}

/** Un critère : son écart sur la période et sur celle d'avant, puis son graphique. */
function Row({ criterion: { key, label }, group, before, period, note, children }: Omit<CriteriaProps, "criteria" | "today" | "report"> & { criterion: Criterion; note?: string | null; children: ReactNode }) {
  const { t } = useI18n();
  const dates = useDates(period);
  const value = usualGap(group.days, key);
  const former = before && usualGap(before.days, key);
  const said = () => {
    if (value === null) return "—";
    const percent = percentText(value);
    const raw = group.days[0]?.[`${key}_gap`] ?? 0;
    if (period === "day" && key !== "battery") return Math.round(value) === 0 ? percent : t(raw > 0 ? "next.follow.gap.more" : "next.follow.gap.less", { percent });
    if (period === "year") return t(key === "battery" ? "next.follow.gap.usual_capacity" : "next.follow.gap.usual_of", { percent });
    return key === "battery" ? t("next.follow.gap.capacity", { percent }) : percent;
  };
  return (
    <div className="nx-criterion" data-key={key}>
      <dl className="nx-facts nx-follow-gaps">
        <div>
          <dt>{label}</dt>
          <dd>
            {former !== null && before && <small>{t("next.follow.pair", { name: dates.before(before.start), value: percentText(former) })}</small>}
            <span>{said()}</span>
          </dd>
        </div>
      </dl>
      {note && <p className="nx-note">{note}</p>}
      {children}
    </div>
  );
}

/** Jour : mesuré moins prévu, heure par heure, tant que la première prévision est gardée. */
function Hours({ criteria, report: { data: report, error }, ...own }: CriteriaProps) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { group } = own;
  const [at, setAt] = useState<number | null>(null);
  const first = report?.first_forecast;
  const gone = error !== null || (report !== undefined && !first);
  const gapOf = (key: GapKey, hour: number): number | null => {
    const item = report?.hours.find((one) => one.hour === hour);
    if (!first || !item?.measured) return null;
    const [measured, planned] = key === "production" ? [item.production_kwh, forecastAt(first, "sun", hour)] : key === "consumption" ? [item.consumption_kwh, forecastAt(first, "home", hour)] : [item.soc_percent, forecastAt(first, "battery", hour)];
    return measured === null || planned === null ? null : measured - planned;
  };
  const gaps = Object.fromEntries(criteria.map(({ key }) => [key, HOURS.map((hour) => gapOf(key, hour))])) as Record<GapKey, (number | null)[]>;
  const most = (keys: GapKey[]) => Math.max(0, ...keys.flatMap((key) => (gaps[key] ?? []).map((gap) => Math.abs(gap ?? 0))));
  const ruleOf = (size: number, least: number) => STEPS.find((step) => step >= least && 2 * step >= size) ?? Math.ceil(size / 2);
  // Soleil et maison à la même échelle : leurs écarts se comparent d'un graphique à l'autre.
  const energy = ruleOf(most(["production", "consumption"]), 0.1);
  const text = (key: GapKey, gap: number | null) => (gap === null ? "—" : signed(gap, key === "battery" ? percentText(gap) : energyText(gap, 2)));
  // Sans choix : l'heure où le critère principal, ou sinon la maison, s'écarte le plus.
  const main = criteria.find((one) => one.key === group.days[0]?.worst)?.key ?? "consumption";
  const known = [main, ...criteria.map((one) => one.key)].find((key) => gaps[key].some((gap) => gap !== null)) ?? main;
  const size = (hour: number) => Math.abs(gaps[known][hour] ?? 0);
  const largest = HOURS.reduce((best, hour) => (gaps[known][hour] !== null && (gaps[known][best] === null || size(hour) > size(best)) ? hour : best), 12);
  const shown = at ?? largest;
  const range = (hour: number) => `${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`;
  return (
    <>
      <h3>{t("next.follow.by_hour")}</h3>
      <p className="nx-note">{t(gone ? "next.follow.hours_gone" : "next.follow.by_hour_text")}</p>
      {!gone && (
        <Picked
          title={first ? range(shown) : t("next.loading")}
          values={!first ? "" : criteria.map(({ key, label }) => ({ key, label, value: text(key, gaps[key][shown]) }))}
          open={{ label: t("next.follow.open_report"), go: () => go({ view: "report", period: "day", start: group.start }) }}
        />
      )}
      {criteria.map((criterion) => {
        const { key, label } = criterion;
        const rule = key === "battery" ? ruleOf(most(["battery"]), 5) : energy;
        return (
          <Row key={key} criterion={criterion} {...own}>
            {gone ? null : !report ? (
              <div className="nx-plot" aria-busy="true" />
            ) : (
              <Plot
                label={`${t("next.follow.by_hour")} : ${label}`}
                unit={key === "battery" ? "%" : "kWh"}
                domain={[0, 24]}
                ticks={[0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
                stops={HOURS.map((hour) => hour + 0.5)}
                min={0}
                rules={[-rule, rule]}
                range={[-2 * rule, 2 * rule]}
                signed
                picked={first ? shown + 0.5 : null}
                onPick={(x) => setAt(Math.floor(x))}
                pickHint={t("next.follow.pick_hour")}
                gaps={first ? HOURS.flatMap((hour) => (gaps[key][hour] === null && hour >= first.first_hour ? [{ from: hour, to: hour + 1, partial: false }] : [])) : []}
                columns={HOURS.map((hour) => ({ from: hour, to: hour + 1, parts: [{ key, color: OWN[key], value: gaps[key][hour] ?? 0 }] }))}
                read={(x) => {
                  const hour = Math.min(23, Math.floor(x));
                  return first ? { title: range(hour), rows: [{ label, value: text(key, gaps[key][hour]), color: OWN[key] }] } : null;
                }}
              />
            )}
          </Row>
        );
      })}
    </>
  );
}

/** Semaine et mois : l'écart de chaque jour, à la couleur de son niveau, et un repère au-dessus du
 * critère qui a le plus pesé sur la note. */
function Days({ criteria, ...own }: CriteriaProps) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { group, period, today } = own;
  const dates = useDates("day");
  const [at, setAt] = useState<number | null>(null);
  const by = new Map(group.days.map((day) => [day.day, day]));
  const days: string[] = [];
  for (let day = group.start; day <= group.end; day = shiftDay(day, 1)) days.push(day);
  const last = (test: (day: FollowDay | undefined) => boolean) => lastOf(days, (day) => test(by.get(day)));
  // Sans choix : le dernier jour moyen ou faible, sinon le dernier jugé.
  const shown = at ?? [last(isBad), last((day) => day?.level != null)].find((index) => index >= 0) ?? 0;
  const day = by.get(days[shown]);
  const text = (key: GapKey, gap: number | null | undefined) => (gap == null ? "—" : key === "battery" ? percentText(Math.abs(gap)) : signed(Math.round(gap), percentText(gap)));
  const date = (value: string, options: Intl.DateTimeFormatOptions) => new Date(`${value}T12:00:00`).toLocaleDateString(language, options);
  const signs = (key: GapKey) => {
    if (key === "battery") return t("next.follow.signs.battery");
    const known = group.days.flatMap((one) => one[`${key}_gap`] ?? []);
    const [more, less] = [known.filter((gap) => gap > 0).length, known.filter((gap) => gap < 0).length];
    if (more === 0 && less === 0) return null;
    if (more === less) return t("next.follow.signs.even");
    const count = Math.max(more, less);
    return t(`next.follow.signs.${more > less ? "more" : "less"}_${number(language, count)}`, { count, total: known.length });
  };
  return (
    <>
      <h3>{t("next.follow.by_day")}</h3>
      <LevelKeys />
      <p className="nx-note">{t("next.follow.by_day_text")}</p>
      <Picked
        title={capitalized(date(days[shown], { weekday: "long", day: "numeric", month: "long" }))}
        values={day?.level ? criteria.map(({ key, label }) => ({ key, label, value: text(key, day[`${key}_gap`]) })) : t(days[shown] === today ? "next.follow.under_way" : "next.follow.unjudged")}
        worst={isBad(day) ? day?.worst : null}
        open={day && { label: t("next.follow.open.day"), go: () => go({ view: "follow", period: "day", start: day.day }) }}
      />
      {criteria.map((criterion) => {
        const { key, label } = criterion;
        const [good, fair] = THRESHOLDS[key];
        const flat = key === "battery";
        return (
          <Row key={key} criterion={criterion} {...own} note={signs(key)}>
            <Plot
              label={`${t("next.follow.by_day")} : ${label}`}
              unit="%"
              domain={[0, days.length]}
              ticks={days.flatMap((one, index) => {
                if (period === "week") return [{ x: index + 0.5, label: date(one, { weekday: "short", day: "numeric" }), short: date(one, { weekday: "short" }) }];
                return index % 7 === 0 ? [{ x: index + 0.5, label: dates.short(one) }] : [];
              })}
              stops={days.flatMap((one, index) => (one <= today ? [index + 0.5] : []))}
              rules={flat ? [good, fair] : [-fair, -good, good, fair]}
              range={flat ? [0, 15] : [-30, 30]}
              signed={!flat}
              picked={shown + 0.5}
              onPick={(x) => setAt(Math.floor(x))}
              pickHint={t("next.follow.pick_day")}
              flags={days.flatMap((one, index) => (isBad(by.get(one)) && by.get(one)?.worst === key ? [index + 0.5] : []))}
              gaps={days.flatMap((one, index) => (one < today && !by.get(one)?.level ? [{ from: index, to: index + 1, partial: false }] : []))}
              columns={days.map((one, index) => {
                const gap = by.get(one)?.[`${key}_gap`] ?? null;
                const level = by.get(one)?.level;
                return { from: index, to: index + 1, parts: gap === null || !level ? [] : [{ key, color: LEVEL_COLOR[gapLevel(key, gap)], value: flat ? Math.abs(gap) : gap }] };
              })}
              read={(x) => {
                const one = by.get(days[Math.floor(x)]);
                const gap = one?.[`${key}_gap`] ?? null;
                return { title: dates.name(days[Math.floor(x)]), rows: [one?.level ? { label, value: text(key, gap), ...(gap !== null && { color: LEVEL_COLOR[gapLevel(key, gap)] }) } : { label: t("next.follow.unjudged"), value: "" }] };
              }}
            />
          </Row>
        );
      })}
    </>
  );
}

/** Année : les jours de chaque mois par niveau, puis ceux où chaque critère a donné la note. */
function Months({ criteria, ...own }: CriteriaProps) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { group, today } = own;
  const dates = useDates("month");
  const [at, setAt] = useState<number | null>(null);
  const keys = criteria.map((one) => one.key);
  const months = Array.from({ length: 12 }, (_, index) => {
    const start = `${group.start.slice(0, 5)}${String(index + 1).padStart(2, "0")}-01`;
    const days = group.days.filter((day) => day.day.startsWith(start.slice(0, 7)));
    const count = (level: string) => days.filter((day) => day.level === level).length;
    const levels = { good: count("good"), fair: count("fair"), poor: count("poor") };
    const judged = levels.good + levels.fair + levels.poor;
    return { start, days, levels, judged, unjudged: days.filter((day) => day.day < today).length - judged, ...weigh(days, keys) };
  });
  // Sans choix : le dernier mois qui a un jour moyen ou faible, sinon le dernier jugé.
  const shown = at ?? [lastOf(months, (one) => one.bad > 0), lastOf(months, (one) => one.judged > 0)].find((index) => index >= 0) ?? 0;
  const month = months[shown];
  const days = (count: number) => t(`next.follow.count_${number(language, count)}`, { count });
  const most = Math.max(4, 2 * Math.ceil(Math.max(...months.flatMap((one) => keys.map((key) => one.counts[key]))) / 2));
  const axis: Pick<PlotProps, "unit" | "domain" | "ticks" | "stops" | "picked" | "onPick" | "pickHint"> = {
    unit: t("next.follow.day_unit"),
    domain: [0, 12],
    ticks: months.map((one, index) => ({ x: index + 0.5, ...dates.tick(one.start, index)! })),
    stops: months.flatMap((one, index) => (one.days.length > 0 ? [index + 0.5] : [])),
    picked: shown + 0.5,
    onPick: (x) => setAt(Math.floor(x)),
    pickHint: t("next.follow.pick_month"),
  };
  const level = (key: (typeof LEVELS)[number]) => t(`next.precision_level.${key}`);
  const several = criteria.length > 1;
  return (
    <>
      <ChartHead title={t("next.follow.days_by_month")} span={group.start.slice(0, 4)} />
      <LevelKeys />
      <Plot
        label={t("next.follow.days_by_month")}
        {...axis}
        rules={[15, 30]}
        range={[0, 31]}
        columns={months.map((one, index) => ({ from: index, to: index + 1, parts: [...LEVELS.map((key) => ({ key, color: LEVEL_COLOR[key], value: one.levels[key] })), { key: "unjudged", color: "none", value: one.unjudged, hatched: true }] }))}
        read={(x) => {
          const one = months[Math.floor(x)];
          return { title: dates.name(one.start), rows: [...LEVELS.map((key) => ({ label: level(key), value: days(one.levels[key]), color: LEVEL_COLOR[key] })), ...(one.unjudged > 0 ? [{ label: t("next.follow.unjudged"), value: days(one.unjudged) }] : [])] };
        }}
      />
      <h3>{t(several ? "next.follow.weight_by_month" : "next.follow.gap.usual")}</h3>
      {several && <p className="nx-note">{t("next.follow.weight_by_month_text")}</p>}
      <Picked
        title={capitalized(dates.month(month.start))}
        values={several ? criteria.map(({ key, label }) => ({ key: key as string, label, value: days(month.counts[key]) })).concat(month.unknown > 0 ? [{ key: "unknown", label: t("next.follow.weight.unknown"), value: days(month.unknown) }] : []) : days(month.judged)}
        open={{ label: t("next.follow.open.month"), go: () => go({ view: "follow", period: "month", start: month.start }) }}
      />
      {criteria.map((criterion) => (
        <Row key={criterion.key} criterion={criterion} {...own}>
          {several && (
            <Plot
              label={`${t("next.follow.weight_by_month")} : ${criterion.label}`}
              {...axis}
              rules={[most / 2, most]}
              range={[0, most]}
              columns={months.map((one, index) => ({ from: index, to: index + 1, parts: [{ key: criterion.key, color: GREY, value: one.counts[criterion.key] }] }))}
              read={(x) => ({ title: dates.name(months[Math.floor(x)].start), rows: [{ label: criterion.label, value: days(months[Math.floor(x)].counts[criterion.key]) }] })}
            />
          )}
        </Row>
      ))}
    </>
  );
}

export function Criteria(props: CriteriaProps) {
  const { t } = useI18n();
  const { group, period } = props;
  if (group.judged === 0)
    return (
      <section>
        <h3>{t(period === "day" ? "next.follow.gap.day" : "next.follow.gap.usual")}</h3>
        <p className="nx-note">{t("next.follow.gap.none")}</p>
      </section>
    );
  const Charts = period === "day" ? Hours : period === "year" ? Months : Days;
  return (
    <section className="nx-follow-criteria" data-period={period}>
      <Charts {...props} />
    </section>
  );
}
