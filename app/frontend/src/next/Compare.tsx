// La première prévision du jour face aux mesures, heure par heure, une grandeur à la fois ; puis,
// pour une maison à plusieurs batteries, le niveau de chaque groupe ou de chacune.

import { useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { percent, wholeHour } from "../plan/format";
import type { BatteryCurve, DayView } from "../plan/types";
import type { DayReport, FirstForecast, ReportHour } from "./data";
import { COLORS } from "./model";
import type { Which } from "./panel";
import Plot from "./Plot";
import type { Line } from "./plotMath";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";
import { Tabs } from "./ui";
import { energyText } from "./units";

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
  const color = COLORS[which];
  const shift = level ? 1 : 0.5; // niveau de la batterie : à la fin de l'heure
  const lines: Line[] = [
    { key: "forecast", label: t("next.first_forecast"), color, unit: "", points: HOURS.map((hour) => ({ x: hour + shift, y: forecastAt(first, which, hour), measured: false })) },
    { key: "measured", label: t("next.measured"), color, unit: "", weight: "strong", points: HOURS.map((hour) => ({ x: hour + shift, y: measured.get(hour) ?? null, measured: true })) },
  ];
  const known = lines[0].points.some((point) => point.y !== null);
  const text = (value: number | null | undefined) => (value == null ? "—" : level ? `${percent(value)} %` : energyText(value, 2));
  const gap = (hour: number) => {
    const [before, after] = [forecastAt(first, which, hour), measured.get(hour) ?? null];
    if (before === null || after === null) return "—";
    const value = after - before;
    const size = level ? t(Math.round(Math.abs(value)) === 1 ? "next.point_one" : "next.point_other", { count: percent(Math.abs(value)) }) : energyText(Math.abs(value), 2);
    return `${value > 0 ? "+" : value < 0 ? "−" : ""}${size}`;
  };
  return (
    <section className="nx-compare">
      <h3>{t("next.compare.title")}</h3>
      <Tabs compact label={t("next.compare.choose")} value={which} onChange={setChosen} tabs={kinds.map((key) => ({ key, label: t(key === "home" ? "next.house" : `next.${key}`) }))} />
      {known ? (
        <>
          <div className="nx-legend">
            {lines.map((line) => (
              <span key={line.key} style={{ color }} data-dashed={line.key === "forecast" || undefined}>
                <i />
                <em>{line.label}</em>
              </span>
            ))}
          </div>
          <Plot
            label={`${t("next.compare.title")} : ${t(which === "home" ? "next.house" : `next.${which}`)}`}
            unit={level ? "%" : "kWh"}
            domain={[0, 24]}
            lines={lines}
            min={level ? 100 : 0.5}
            ticks={TICKS.map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
            stops={HOURS.map((hour) => hour + 0.5)}
            read={(x) => {
              const hour = Math.min(23, Math.floor(x));
              return {
                title: `${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`,
                rows: [
                  { label: t("next.first_forecast"), value: text(forecastAt(first, which, hour)) },
                  { label: t("next.measured"), value: text(measured.get(hour)) },
                  { label: t("next.gap_column"), value: gap(hour) },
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

/** Niveau de chaque groupe de batteries (plan par phase), mesuré puis prévu ; sans groupes, celui
 * de chaque batterie, mesuré seulement : le plan n'en prévoit pas. */
export function BatteryPhases({ view }: { view: DayView }) {
  const { language, t } = useI18n();
  const series = useSeries();
  const all = view.battery_curves ?? [];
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
      ...HOURS.map((hour) => ({ x: hour + 1, y: curve.actual[hour] ?? curve.planned?.[hour] ?? null, measured: curve.actual[hour] != null })),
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
            rows: lines.map((line) => {
              const point = line.points[hour + 1];
              return { key: line.key, label: line.label, value: point.y === null ? "—" : `${percent(point.y)} % · ${t(point.measured ? "next.measured" : "next.planned")}`, color: line.color };
            }),
          };
        }}
      />
    </section>
  );
}
