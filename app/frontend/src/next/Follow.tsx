// Suivi : ce que le soleil et la batterie rapportent, et si les prévisions sont fiables, dans le
// temps. Tout suit la période choisie ; seule la ligne « À ce jour » est globale. Les montants sont
// ceux de Bilan (follow.py) ; le détail d'une période s'ouvre là-bas.

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { percentText } from "../plan/format";
import { capitalized } from "../plan/sky";
import { GapKeys } from "./coverage";
import { Criteria, Weight } from "./Criteria";
import { criteriaOf, LEVEL_COLOR, type Criterion } from "./criteriaOf";
import { readAhead, shiftDay, useApi, type DayReport, type Read } from "./data";
import { DayBox, PeriodBox } from "./FollowBox";
import { noon, number, useDates } from "./followDates";
import { byConfidence, defaultIndex, endOf, ENOUGH, groupsOf, LEVELS, netPrice, paybackOf, savedUntil, slide, startOf, unpricedOf, WINDOW, type FollowData, type Group, type Level } from "./followDays";
import { ChartHead, LevelKeys } from "./FollowParts";
import { Glyph } from "./icons";
import { gapsOf } from "./model";
import { usePanel } from "./panel";
import { DayNav, PeriodPicker } from "./PeriodPicker";
import { dayName, periodName } from "./periods";
import Plot from "./Plot";
import type { Period } from "./routes";
import { useShell } from "./shell";
import { Btn, Message, Plain, Split, Tabs } from "./ui";

const GREEN = "var(--nx-stack-battery)";
const SUN = "var(--nx-stack-solar)";

interface Shown {
  period: Period;
  groups: Group[]; // la fenêtre
  chosen: number; // sa place dans la fenêtre
  span: string; // ce qu'elle couvre
  onPick: (group: Group) => void;
}

/** Les périodes côte à côte, celle choisie encadrée. */
function useAxis({ period, groups, chosen, onPick }: Shown) {
  const dates = useDates(period);
  const [low, high] = period === "year" && groups.length < 6 ? [0.2, 0.8] : [0, 1];
  return {
    domain: [0, groups.length] as [number, number],
    ticks: groups.flatMap((group, index) => {
      const tick = dates.tick(group.start, index);
      return tick ? [{ x: index + 0.5, ...tick }] : [];
    }),
    stops: groups.map((_, index) => index + 0.5),
    picked: chosen + 0.5,
    place: (index: number) => ({ from: index + low, to: index + high }),
    at: (x: number) => groups[Math.floor(x)],
    pick: (x: number) => {
      const group = groups[Math.floor(x)];
      if (group) onPick(group);
    },
    title: (group: Group) => dates.name(group.start),
  };
}

/** Économies de chaque période ; sans panneaux ni batterie, ce que l'électricité a coûté. */
function AmountsChart({ shown, own }: { shown: Shown; own: boolean }) {
  const { t } = useI18n();
  const { axis: money, money: amount, symbol } = useCurrency();
  const { period, groups, span } = shown;
  const axis = useAxis(shown);
  const value = (group: Group) => (own ? group.saved : group.cost);
  const title = t(`next.follow.${own ? "savings_by" : "cost_by"}.${period}`);
  // Un montant est aussi partiel quand le prix d'une partie de ses heures n'est pas connu.
  const stateOf = (group: Group) => (group.state === "full" && group.unpriced > 0 ? "partial" : group.state);
  const states = new Set(groups.map(stateOf));
  return (
    <section>
      <ChartHead title={title} span={span} />
      {(states.has("missing") || states.has("partial")) && (
        <div className="nx-keys">
          <GapKeys states={states} />
        </div>
      )}
      <Plot
        label={title}
        unit={symbol}
        money={money}
        domain={axis.domain}
        ticks={axis.ticks}
        stops={axis.stops}
        picked={axis.picked}
        onPick={axis.pick}
        pickHint={t("next.follow.pick")}
        min={0.01}
        gaps={gapsOf(groups.map((group, index) => ({ from: index, to: index + 1, state: stateOf(group) })))}
        columns={groups.map((group, index) => ({ ...axis.place(index), open: group.open, parts: [{ key: "amount", color: own ? GREEN : "var(--nx-grid)", value: value(group) ?? 0 }] }))}
        read={(x) => {
          const group = axis.at(x);
          if (!group) return null;
          const found = value(group);
          return {
            title: axis.title(group),
            rows: [
              { label: t(own ? "next.follow.saved" : "next.tab.cost"), value: found === null ? t(group.state === "missing" ? "next.gap_missing" : group.hours === 0 ? "next.follow.under_way" : "next.cost_unknown") : amount(found), color: own ? GREEN : "var(--nx-grid)" },
              ...(group.state === "partial" ? [{ label: t("next.gap_partial"), value: t("next.follow.hours", { count: group.hours, total: group.hours_all }) }] : []),
              ...(group.unpriced > 0 ? [{ label: t("next.follow.without_price"), value: t("next.follow.hours", { count: group.unpriced, total: group.hours }) }] : []),
            ],
          };
        }}
      />
    </section>
  );
}

function AutonomyChart({ shown }: { shown: Shown }) {
  const { t } = useI18n();
  const { groups, chosen } = shown;
  const axis = useAxis(shown);
  const series = [
    { key: "autonomy", label: t("next.autonomy"), color: GREEN, of: (group: Group) => group.autonomy },
    { key: "self", label: t("next.self_consumption"), color: SUN, of: (group: Group) => group.self_consumption },
  ];
  return (
    <section>
      <h3>{t("next.follow.autonomy")}</h3>
      <div className="nx-keys">
        {series.map((one) => (
          <span key={one.key}>
            <i style={{ background: one.color }} />
            {t("next.follow.pair", { name: one.label, value: percentText(one.of(groups[chosen])) })}
          </span>
        ))}
      </div>
      <Plot
        label={t("next.follow.autonomy")}
        unit="%"
        domain={axis.domain}
        ticks={axis.ticks}
        stops={axis.stops}
        picked={axis.picked}
        onPick={axis.pick}
        pickHint={t("next.follow.pick")}
        min={100}
        lines={series.map((one) => ({
          key: one.key,
          label: one.label,
          color: one.color,
          unit: "%",
          marked: groups.length < 4,
          points: groups.map((group, index) => ({ x: index + 0.5, y: one.of(group), measured: true })),
        }))}
        read={(x) => {
          const group = axis.at(x);
          return group ? { title: axis.title(group), rows: series.map((one) => ({ label: one.label, value: percentText(one.of(group)), color: one.color })) } : null;
        }}
      />
    </section>
  );
}

/** Prix couvert à la fin de la période choisie, puis à ce jour. */
function Gauge({ data, group, period }: { data: FollowData; group: Group; period: Period }) {
  const { t } = useI18n();
  const { axis: whole, money } = useCurrency();
  const { go } = usePanel();
  const dates = useDates(period);
  const { purchases } = data.installation;
  const { rows, today } = data;
  if (purchases.length === 0) {
    return (
      <p className="nx-follow-ask">
        {t("next.follow.no_price")}{" "}
        <Plain className="nx-link" onClick={() => go({ view: "settings", page: "cost" })}>
          {t("next.follow.set_price")}
        </Plain>
      </p>
    );
  }
  const round = (value: number) => (Math.abs(value) >= 10 ? whole(Math.round(value), 0) : money(value));
  const price = netPrice(purchases, group.end);
  const saved = savedUntil(rows, group.end);
  const before = savedUntil(rows, shiftDay(group.start, -1));
  const now = { price: netPrice(purchases, today), saved: savedUntil(rows, today) };
  const payback = paybackOf(rows, now.price, today);
  const part = (value: number) => Math.max(0, Math.min(1, value / price));
  // À l'échelle : la part d'un jour ou d'une semaine n'y serait qu'un trait, elle est dite en haut.
  const split = (period === "month" || period === "year") && saved > before;
  return (
    <>
      {price > 0 ? (
        <>
          <div className="nx-gauge" role="img" aria-label={t("next.follow.covered", { percent: percentText((100 * saved) / price) })}>
            <i style={{ "--part": part(split ? before : saved), background: GREEN } as CSSProperties} />
            {split && <i style={{ "--part": part(saved) - part(before), background: SUN } as CSSProperties} />}
          </div>
          <p className="nx-gauge-text">
            <b>
              {group.end >= today
                ? capitalized(t("next.follow.covered", { percent: percentText((100 * saved) / price) }))
                : t(`next.follow.covered_at.${period === "day" || period === "week" ? "day" : "month"}`, { date: dates.end(group), percent: percentText((100 * saved) / price) })}
            </b>
            <small>{t("next.follow.of_price", { saved: round(saved), price: round(price) })}</small>
          </p>
          {split && (
            <div className="nx-keys">
              <span>
                <i style={{ background: GREEN }} />
                {t("next.follow.before")}
              </span>
              <span>
                <i style={{ background: SUN }} />
                {t(`next.follow.this.${period}`)}
              </span>
            </div>
          )}
        </>
      ) : (
        <p className="nx-note">{t("next.follow.bought_later")}</p>
      )}
      <p className="nx-follow-now">
        {t(now.price > 0 ? "next.follow.to_date" : "next.follow.to_date_only", { saved: round(now.saved), since: dates.month(rows[0].day), percent: now.price > 0 ? percentText((100 * now.saved) / now.price) : "" })}{" "}
        {payback?.kind === "year" && (
          <>
            {t("next.follow.payback.year")} <b>{t("next.follow.payback.about", { year: payback.year })}</b>.{" "}
          </>
        )}
        {payback && payback.kind !== "year" && <>{t(`next.follow.payback.${payback.kind}`, { date: payback.kind === "wait" ? dates.month(payback.from) : "" })} </>}
        {unpricedOf(rows) > 0 && <>{t("next.follow.uncounted", { count: unpricedOf(rows) })} </>}
        <Help label={t("next.how")} about={t("next.follow.profit")} text={t("next.follow.how")} />
      </p>
    </>
  );
}

function Profit({ data, group, period, own }: { data: FollowData; group: Group; period: Period; own: boolean }) {
  const { t } = useI18n();
  const { axis: whole, money } = useCurrency();
  const dates = useDates(period);
  const value = own ? group.saved : group.cost;
  const long = period === "month" || period === "year";
  const said = value === null ? "—" : long && Math.abs(value) >= 10 ? whole(Math.round(Math.abs(value)), 0) : money(Math.abs(value));
  const text = !own ? "cost_when" : value !== null && value < -0.005 ? "extra_when" : "saved_when";
  return (
    <section className="nx-follow-profit">
      <h3>{t(own ? "next.follow.profit" : "next.tab.cost")}</h3>
      <p className="nx-cost-value">
        <strong>{said}</strong>
        <small>
          {t(`next.follow.${text}`, { when: dates.when(group) })}
          {group.open && ` · ${t("next.follow.under_way")}`}
        </small>
      </p>
      {group.state === "partial" && <p className="nx-note">{t("next.follow.partial", { count: group.hours_all - group.hours })}</p>}
      {group.unpriced > 0 && <p className="nx-note">{t("next.follow.unpriced", { count: group.unpriced })}</p>}
      {own && data.rows.some((row) => row.saved_eur !== null) && <Gauge data={data} group={group} period={period} />}
    </section>
  );
}

/** La fiabilité de la période, et ce qui a le plus pesé sur elle. En Jour, chaque ligne est
 * toujours là : rien ne bouge d'un jour à l'autre. */
function Verdict({ group, period, since, today, criteria, report }: { group: Group; period: Period; since: string | null; today: string; criteria: Criterion[]; report: Pick<Read<DayReport>, "data" | "error"> }) {
  const { language, t } = useI18n();
  const dates = useDates(period);
  const { levels, judged } = group;
  const day = period === "day" ? group.days[0] : undefined;
  const boxed = period === "day" || criteria.length > 1;
  return (
    <section className="nx-follow-reliability">
      <div className="nx-follow-top">
        <div>
          <h2>{t("next.follow.reliability")}</h2>
          <p className="nx-cost-value">
            {judged === 0 ? (
              <strong>{t("next.follow.unjudged")}</strong>
            ) : (
              <strong>{day?.level ? t(`next.precision_level.${day.level}`) : t(`next.follow.days_${number(language, levels.good)}`, { count: levels.good, total: judged })}</strong>
            )}
            <small>{t(judged === 0 ? "next.follow.nothing_when" : period === "day" ? "next.follow.accuracy_when" : "next.follow.good_when", { when: dates.when(group) })}</small>
          </p>
          {period === "day" && (
            <p>
              {t("next.follow.told")} <b>{day?.confidence ? t(`next.follow.told_level.${day.confidence}`) : "—"}</b>
            </p>
          )}
          <p>
            <Help label={t("next.follow.judged_how")} about={t("next.follow.reliability")} text={t("next.follow.judged_text")} />
          </p>
        </div>
        {period === "day" ? <DayBox group={group} today={today} since={since} criteria={criteria} report={report} /> : boxed && <PeriodBox group={group} since={since} criteria={criteria} />}
      </div>
      {!boxed && judged === 0 && <p className="nx-note">{since === null ? t("next.follow.starts") : t("next.follow.gap.none")}</p>}
      {period !== "day" && boxed && <Weight group={group} criteria={criteria} />}
    </section>
  );
}

/** La fiabilité des autres périodes, celle choisie encadrée. ``keys`` : la légende des couleurs,
 * quand aucun graphique au-dessus ne la donne. */
function Others({ shown, keys }: { shown: Shown; keys: boolean }) {
  const { language, t } = useI18n();
  const { period, groups, chosen, span, onPick } = shown;
  const dates = useDates(period);
  const axis = useAxis(shown);
  const name = (level: Level) => t(`next.precision_level.${level}`);
  const by = t(`next.follow.reliability_by.${period}`);
  if (period === "day")
    return (
      <section>
        <h3>{capitalized(span)}</h3>
        {keys && <LevelKeys />}
        <div className="nx-follow-days" role="group" aria-label={by} style={{ "--days": groups.length } as CSSProperties}>
          {groups.map((one, index) => {
            const level = one.days[0]?.level ?? null;
            const label = t("next.follow.pair", { name: dates.name(one.start), value: level ? name(level) : t("next.follow.unjudged") });
            return <Plain key={one.start} aria-pressed={index === chosen} aria-label={label} title={label} data-level={level ?? "none"} style={level ? { background: LEVEL_COLOR[level] } : undefined} onClick={() => onPick(one)} />;
          })}
        </div>
      </section>
    );
  return (
    <section>
      <ChartHead title={by} span={span} />
      {keys && <LevelKeys />}
      <Plot
        label={by}
        unit="%"
        domain={axis.domain}
        ticks={axis.ticks}
        stops={axis.stops}
        picked={axis.picked}
        onPick={axis.pick}
        pickHint={t("next.follow.pick")}
        min={100}
        gaps={groups.flatMap((one, index) => (one.judged === 0 ? [{ from: index, to: index + 1, partial: false }] : []))}
        columns={groups.map((one, index) => ({ ...axis.place(index), parts: LEVELS.map((level) => ({ key: level, color: LEVEL_COLOR[level], value: one.judged ? (100 * one.levels[level]) / one.judged : 0 })) }))}
        read={(x) => {
          const one = axis.at(x);
          if (!one) return null;
          return {
            title: axis.title(one),
            rows: one.judged === 0 ? [{ label: t("next.follow.unjudged"), value: "" }] : LEVELS.map((level) => ({ label: name(level), value: t(`next.follow.count_${number(language, one.levels[level])}`, { count: one.levels[level] }), color: LEVEL_COLOR[level] })),
          };
        }}
      />
    </section>
  );
}

/** Ce que valait la confiance annoncée. */
function Told({ group }: { group: Group }) {
  const { language, t } = useI18n();
  const told = byConfidence(group.days);
  return (
    <section className="nx-follow-told">
      <h3>{t("next.follow.by_confidence")}</h3>
      {told.length === 0 ? (
        <p className="nx-note">{t("next.follow.no_confidence")}</p>
      ) : (
        told.map(({ confidence, levels, judged }) => (
          <div key={confidence}>
            <p>
              <b>{t(`next.follow.confidence.${confidence}`)}</b>
              <small>
                {t(`next.follow.good_of_${number(language, levels.good)}`, { count: levels.good, total: judged })} · {judged >= ENOUGH ? percentText((100 * levels.good) / judged) : t("next.follow.too_few")}
              </small>
            </p>
            <div className="nx-follow-bar" aria-hidden="true">
              {LEVELS.map((level) => levels[level] > 0 && <i key={level} style={{ flexGrow: levels[level], background: LEVEL_COLOR[level] }} />)}
            </div>
          </div>
        ))
      )}
    </section>
  );
}

export function FollowScreen({ period, start }: { period: Period; start: string | null }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { today: homeToday } = useShell();
  const [phone, setPhone] = useState(false);
  const [from, setFrom] = useState<number | null>(null); // début de la fenêtre des graphiques
  const read = useApi<FollowData>("api/history/follow");
  const data = read.data;
  const tabs = (
    <Tabs
      label={t("next.nav.follow")}
      value={period}
      onChange={(key) => go({ view: "follow", period: key, start: null })}
      tabs={(["day", "week", "month", "year"] as const).map((key) => ({ key, label: t(`next.period.${key}`) }))}
    />
  );
  const today = data?.today ?? homeToday;
  const groups = data ? groupsOf(data.rows, period, today) : [];
  const wanted = start === null ? -1 : groups.findIndex((group) => group.start === startOf(period, start));
  const chosen = wanted >= 0 ? wanted : defaultIndex(groups, period);
  const size = WINDOW[period];
  const at = slide(from, chosen, size, groups.length);
  if (data && at !== from) setFrom(at);
  const shownGroups = groups.slice(at, at + size);
  const dates = useDates(period);
  // Le jour choisi, puis ses deux voisins : passer de l'un à l'autre n'attend rien.
  const reportOf = (index: number) => (period === "day" && groups[index] && groups[index].start < today ? `api/history/day/${groups[index].start}?lang=${language}` : null);
  const url = reportOf(chosen);
  const report = useApi<DayReport>(url, 5 * 60_000);
  const ready = url === null || report.data !== undefined || report.error !== null;
  const [former, next] = [reportOf(chosen - 1), reportOf(chosen + 1)];
  useEffect(() => {
    if (ready) for (const one of [former, next]) if (one) readAhead(one);
  }, [ready, former, next]);
  if (!data || groups.length === 0) {
    const empty = data ? t("next.no_measure_period") : t(read.loading ? "next.loading" : "next.unavailable");
    return (
      <Split
        name="follow"
        left={
          <div className="nx-report">
            {tabs}
            <Message title={empty}>{!data && !read.loading && <Btn onClick={read.reload}>{t("next.retry")}</Btn>}</Message>
          </div>
        }
        right={null}
      />
    );
  }
  const group = groups[chosen];
  const open = (day: string) => go({ view: "follow", period, start: day });
  const last = at + shownGroups.length === groups.length;
  const first = shownGroups[0].start;
  const span =
    period === "year" || (last && groups.length < size)
      ? t("next.follow.since_month", { date: dates.month(data.rows[0].day) })
      : last
        ? t(`next.follow.last.${period}`)
        : new Intl.DateTimeFormat(language, period === "month" ? { month: "short", year: "numeric" } : { day: "numeric", month: "short", year: "numeric" }).formatRange(noon(first), noon(endOf(period, shownGroups[shownGroups.length - 1].start)));
  const shown: Shown = { period, groups: shownGroups, chosen: chosen - at, span, onPick: (one) => open(one.start) };
  const own = data.solar || data.battery;
  const since = data.rows.find((row) => row.level !== null)?.day ?? null;
  const criteria = criteriaOf(data, t);
  const verdict = <Verdict group={group} period={period} since={since} today={today} criteria={criteria} report={report} />;
  const charts = <Criteria key={period === "day" ? period : `${period}-${group.start}`} group={group} before={chosen > 0 ? groups[chosen - 1] : null} period={period} today={today} criteria={criteria} report={report} />;
  let picker: ReactNode = null;
  if (period === "day") picker = <DayNav label={dayName(group.start, today, language)} day={group.start} last={today} onChange={open} />;
  else if (period !== "year") picker = <PeriodPicker period={period} shown={group.start} first={groups[0].start} today={today} onChange={open} />;
  return (
    <Split
      name="follow"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-report nx-follow">
          {tabs}
          {picker}
          <Profit data={data} group={group} period={period} own={own} />
          <AmountsChart shown={shown} own={own} />
          <Plain className="nx-link nx-follow-open" onClick={() => go({ view: "report", period, start: group.start })}>
            {t(`next.follow.open.${period}`)} ›
          </Plain>
          {data.solar && <AutonomyChart shown={shown} />}
          <div className="nx-follow-phone">
            {verdict}
            <Others shown={shown} keys />
            {period === "day" && charts}
            {period !== "day" && (
              <Plain className="nx-phone-link" onClick={() => setPhone(true)}>
                {t("next.follow.detail")} <Glyph name="chevron-right" size={18} />
              </Plain>
            )}
          </div>
        </div>
      }
      right={
        <div className="nx-summary nx-follow">
          <div className="nx-follow-wide">
            {verdict}
            {period === "day" && <Others shown={shown} keys />}
          </div>
          <header className="nx-follow-phone nx-pane-head nx-pane-head-stacked">
            <h2>{t("next.follow.detail")}</h2>
            <small>{period === "day" ? dayName(group.start, today, language) : periodName(period, group.start, language)}</small>
          </header>
          {charts}
          {period !== "day" && <Told group={group} />}
          {period !== "day" && (
            <div className="nx-follow-wide">
              <Others shown={shown} keys={group.judged === 0} />
            </div>
          )}
        </div>
      }
    />
  );
}
