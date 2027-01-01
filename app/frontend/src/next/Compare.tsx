// La première prévision du jour face aux mesures, heure par heure, une grandeur à la fois ; le jour
// en cours, les mesures se poursuivent par la prévision du plan actuel, jusqu'à minuit. Puis,
// pour une maison à plusieurs batteries, le niveau de chaque groupe ou de chacune.

import { useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { clock, percentText, wholeHour } from "../plan/format";
import type { BatteryCurve, DayView } from "../plan/types";
import type { DayReport, FirstForecast, OpenLevel, ReportHour } from "./data";
import { COLORS } from "./model";
import { compareOpen, levelPoints, meanPoints, openMean, openNet, openOf } from "./openHours";
import type { Which } from "./panel";
import Plot from "./Plot";
import { toEdges, type Line, type LinePoint } from "./plotMath";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";
import { Tabs } from "./ui";
import { energyText, shownGap } from "./units";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const TICKS = [0, 6, 12, 18, 24];

const net = (bought: number | null | undefined, sold: number | null | undefined) => (bought == null && sold == null ? null : (bought ?? 0) - (sold ?? 0));

const MEASURED: Record<Which, (hour: ReportHour) => number | null> = {
  sun: (hour) => hour.production_kwh,
  home: (hour) => hour.consumption_kwh,
  battery: (hour) => hour.soc_percent,
  grid: (hour) => net(hour.import_kwh, hour.export_kwh),
};

/** Valeur annoncée pour une heure ; rien avant l'heure du premier calcul, ni si elle n'a pas été
 * gardée. */
export function forecastAt(first: FirstForecast, which: Which, hour: number): number | null {
  if (hour < first.first_hour) return null;
  switch (which) {
    case "sun":
      return first.production[hour];
    case "home":
      return first.consumption[hour];
    case "battery":
      return first.soc_percent[hour];
    case "grid":
      return net(first.grid_import?.[hour], first.grid_export?.[hour]);
  }
}

export function CompareChart({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const kinds: Which[] = [...(report.solar ? ["sun" as const] : []), "home", ...(report.battery ? ["battery" as const] : []), "grid"];
  const [chosen, setChosen] = useState<Which>(kinds[0]);
  const which = kinds.includes(chosen) ? chosen : kinds[0];
  const first = report.first_forecast;
  if (!first) return <p className="nx-note">{t("next.compare.none")}</p>;
  const level = which === "battery";
  const measured = new Map(report.hours.filter((item) => item.measured).map((item) => [item.hour, MEASURED[which](item)]));
  // Aujourd'hui, les heures qui suivent la dernière mesurée : la prévision du plan actuel. Une heure
  // sans mesure plus tôt dans la journée reste un trou.
  const closed = Math.max(-1, ...measured.keys());
  const ahead = new Map(report.when === "today" ? report.hours.filter((item) => !item.measured && item.hour > closed).map((item) => [item.hour, MEASURED[which](item)]) : []);
  const color = COLORS[which];
  const shift = level ? 1 : 0.5; // niveau de la batterie : à la fin de l'heure
  const openAt = (hour: number) => openOf(report, report.hours.find((item) => item.hour === hour));
  // L'heure entamée : une moyenne, à la même échelle que les énergies des heures d'à côté.
  const seen = (hour: number): LinePoint[] => {
    const planned = ahead.has(hour);
    const point: LinePoint = { x: hour + shift, y: (planned ? ahead : measured).get(hour) ?? null, measured: !planned, span: [hour, hour + 1] };
    const open = openAt(hour);
    if (level) return levelPoints({ ...point, measured: !planned && point.y !== null }, open?.soc);
    return meanPoints(point, which === "grid" ? openNet(open) : openMean(open, which === "sun" ? "production" : "consumption"));
  };
  // Le jour entier, de 0h à 24h : la prévision commençait à 0h30 et finissait à 23h30 (31/12/2026).
  // La batterie part de son niveau au début de la première heure.
  const start = first.first_hour;
  const midnight = report.soc_start_measured === false ? null : report.soc_start_percent;
  const whole = (points: LinePoint[], from: number, before: number | null): LinePoint[] =>
    level ? [{ x: from, y: before, measured: points[0].measured }, ...points] : toEdges(points, from, 24);
  const planned = HOURS.map((hour): LinePoint => ({ x: hour + shift, y: forecastAt(first, which, hour), measured: false, span: [hour, hour + 1] }));
  const day = whole(HOURS.flatMap((hour) => seen(hour)), 0, midnight);
  const continued = day.some((point) => !point.measured && point.y !== null);
  // Le dernier relevé, là où la prévision prend la suite.
  const reached = day.filter((point) => point.measured && point.y !== null && point.span?.[1] === point.x).at(-1);
  const lines: Line[] = [
    // En gris : la couleur est à la journée réelle et à sa suite, sinon deux prévisions se confondent.
    { key: "forecast", label: t("next.first_forecast"), color: "var(--text-dim)", unit: "", dashes: true, points: whole(planned.slice(start), start, start === 0 ? report.soc_start_percent : (measured.get(start - 1) ?? null)) },
    { key: "measured", label: t("next.measured"), color, unit: "", weight: "strong", points: day },
  ];
  const known = planned.some((point) => point.y !== null);
  const text = (value: number | null | undefined) => (value == null ? "—" : level ? percentText(value) : energyText(value, 2));
  const gap = (before: number | null, after: number | null) => {
    if (before === null || after === null) return "—";
    const value = shownGap(after, before, level ? 0 : 2);
    if (level) return value === 0 ? "–" : t(value > 0 ? "next.level_higher" : "next.level_lower");
    const size = energyText(Math.abs(value), 2);
    return `${value > 0 ? "+" : value < 0 ? "−" : ""}${size}`;
  };
  const counted = (own: ReturnType<typeof openNet> | OpenLevel | null): string =>
    t(which === "sun" ? "next.produced_so_far" : which === "grid" ? (own && "kwh" in own && own.kwh < 0 ? "next.sold" : "next.bought") : "next.consumed_so_far");
  const readOpen = (hour: number) => {
    const open = openAt(hour);
    const own = level ? open?.soc : which === "grid" ? openNet(open) : openMean(open, which === "sun" ? "production" : "consumption");
    return measured.get(hour) == null ? compareOpen(open, own, forecastAt(first, which, hour), text, gap, counted(own), language, t) : null;
  };
  return (
    <section className="nx-compare">
      <h3>{t("next.compare.title")}</h3>
      <Tabs compact label={t("next.compare.choose")} value={which} onChange={setChosen} tabs={kinds.map((key) => ({ key, label: t(key === "home" ? "next.house" : `next.${key}`) }))} />
      {known ? (
        <>
          <div className="nx-legend" data-states>
            {lines.map((line) => (
              <span key={line.key} style={{ color: line.color }} data-dashed={line.dashes}>
                <i />
                <em>{line.label}</em>
              </span>
            ))}
            {continued && (
              <span style={{ color }} data-dotted>
                <i />
                <em>{t("next.now_planned")}</em>
              </span>
            )}
          </div>
          <Plot
            label={`${t("next.compare.title")} : ${t(which === "home" ? "next.house" : `next.${which}`)}`}
            unit={level ? "%" : "kW"}
            domain={[0, 24]}
            lines={lines}
            live={continued && reached ? { x: reached.x, y: reached.y ?? 0, label: "", key: "measured" } : undefined}
            min={level ? 100 : 0.5}
            faint
            ticks={TICKS.map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
            stops={HOURS.map((hour) => hour + 0.5)}
            read={(x) => {
              const hour = Math.min(23, Math.floor(x));
              const now = readOpen(hour);
              if (now) return now;
              const planned = ahead.has(hour);
              const value = (planned ? ahead : measured).get(hour);
              return {
                title: `${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`,
                rows: [
                  { label: t("next.first_forecast"), value: text(forecastAt(first, which, hour)) },
                  { label: t(planned ? "next.now_planned" : "next.measured"), value: text(value) },
                  { label: t("next.gap_column"), value: gap(forecastAt(first, which, hour), value ?? null) },
                ],
              };
            }}
          />
          {(which === "grid" || first.first_hour > 0) && (
            <p className="nx-note">
              {[which === "grid" && t("next.compare.grid_help"), first.first_hour > 0 && t("next.compare.from", { time: wholeHour(first.first_hour, language) })].filter(Boolean).join(" ")}
            </p>
          )}
        </>
      ) : (
        <p className="nx-note">{t(which === "grid" ? "next.compare.no_grid" : "next.compare.none")}</p>
      )}
    </section>
  );
}

type Levels = BatteryCurve & { now: OpenLevel | null };

const openHour = (now: OpenLevel | null) => (now ? Math.ceil(now.until) - 1 : null);

/** Niveaux mesurés d'une courbe, sans attendre le prochain calcul : ceux que le plan garde datent
 * du dernier, et son niveau de l'heure entamée se plaçait à la fin de celle-ci. */
export function withLevels(curve: BatteryCurve, report: DayReport | undefined): Levels {
  const found = report?.battery_levels?.find((one) => (one.key ?? null) === curve.key && (curve.key !== null || one.phase === curve.phase));
  if (!found) return { ...curve, now: null };
  const now = found.now ?? null;
  const last = openHour(now);
  return { ...curve, now, actual: HOURS.map((hour) => found.hours[hour] ?? (last === null || hour < last ? (curve.actual[hour] ?? null) : null)) };
}

/** Niveau de chaque groupe de batteries (plan par phase), mesuré puis prévu ; sans groupes, celui
 * de chaque batterie, mesuré seulement : le plan n'en prévoit pas. */
export function BatteryPhases({ view, report }: { view: DayView; report: DayReport | undefined }) {
  const { language, t } = useI18n();
  const series = useSeries();
  const all = (view.battery_curves ?? []).map((curve) => withLevels(curve, report?.day === view.day ? report : undefined));
  const some = (curve: BatteryCurve) => curve.actual.some((level) => level !== null) || (curve.planned ?? []).some((level) => level !== null);
  const groups = all.filter((curve) => curve.key === null && some(curve));
  const singles = all.filter((curve) => curve.key !== null && some(curve));
  const curves = groups.length > 1 ? groups : singles;
  if (curves.length < 2) return null;
  const name = (curve: BatteryCurve) => curve.name ?? (curve.phase ? t("phases.phase", { number: curve.phase }) : t("next.battery"));
  const lines: Line[] = curves.map((curve, index) => ({
    key: curve.key ?? `phase-${curve.phase}`,
    label: name(curve),
    color: `var(--nx-cycle-${(index % 5) + 1})`,
    unit: "%",
    points: [
      { x: 0, y: curve.midnight_percent, measured: true },
      ...HOURS.flatMap((hour) => levelPoints({ x: hour + 1, y: curve.actual[hour] ?? curve.planned?.[hour] ?? null, measured: curve.actual[hour] != null, span: [hour, hour + 1] }, hour === openHour(curve.now) ? curve.now : null)),
    ],
  }));
  const title = t(groups.length > 1 ? "next.battery_phases" : "next.battery_each");
  return (
    <section className="nx-compare">
      <h3>{title}</h3>
      <div className="nx-legend">
        {lines.map((line) => (
          <SeriesKey key={line.key} id={line.key} name={line.label} series={series} style={{ color: line.color }}>
            <i />
            <em>{line.label}</em>
          </SeriesKey>
        ))}
      </div>
      <Plot
        label={title}
        unit="%"
        domain={[0, 24]}
        min={100}
        lines={lines}
        hidden={series.hidden}
        ticks={TICKS.map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
        stops={HOURS.map((hour) => hour + 0.5)}
        read={(x) => {
          const hour = Math.min(23, Math.floor(x));
          return {
            title: t("next.battery_at", { time: wholeHour(hour + 1, language) }),
            rows: lines.map((line, index) => {
              const curve = curves[index];
              const open = hour === openHour(curve.now) ? curve.now : null;
              const value = curve.actual[hour] ?? curve.planned?.[hour] ?? null;
              const state = open ? `${t("next.measured")} ${t("next.until", { time: clock(open.until * 60, language) })}` : t(curve.actual[hour] != null ? "next.measured" : "next.planned");
              return { key: line.key, label: line.label, value: value === null && !open ? "—" : `${percentText(open?.percent ?? value)} · ${state}`, color: line.color };
            }),
          };
        }}
      />
    </section>
  );
}
