// La semaine autrement que jour par jour : ses courbes d'un seul tenant, et un tableau des achats,
// du surplus et de la batterie. En complément de la liste des jours, jamais à sa place.

import { useI18n } from "../i18n/I18nProvider";
import { kwh, percent, wholeHour } from "../plan/format";
import { capitalized } from "../plan/sky";
import type { WeekView } from "../plan/types";
import type { DayReport } from "./data";
import { COLORS } from "./model";
import Plot from "./Plot";
import type { Line, LinePoint } from "./plotMath";
import { Legend } from "./Timeline";
import { Plain } from "./ui";
import { energyText } from "./units";

const shortDay = (day: string, language: string) => capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "short" }));
const dayName = (day: string, language: string, weekday: "short" | "long" = "short") =>
  capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday, day: "numeric" }));

/** Tous les jours de la semaine, y compris ceux que le calcul n'a pas atteints. */
export function weekDays(week: WeekView): string[] {
  return [...new Set([...week.days.map((day) => day.day), ...week.missing_days])].sort();
}

/** Soleil, consommation et batterie, heure par heure sur toute la semaine. Le jour en cours vient
 * de son bilan : ce qui y est mesuré reste en trait plein, le reste est prévu. */
export function WeekCurves({ week, today, now, solar, battery }: { week: WeekView; today: DayReport | undefined; now: number | null; solar: boolean; battery: boolean }) {
  const { language, t } = useI18n();
  const days = weekDays(week);
  const planned = new Map(week.points.map((point) => [`${point.day} ${point.hour}`, point]));
  const measured = new Map(today?.hours.map((item) => [`${today.day} ${item.hour}`, item]));
  const at = (x: number) => {
    const index = Math.min(days.length - 1, Math.floor(x / 24));
    const key = `${days[index]} ${Math.floor(x) % 24}`;
    const [own, plan] = [measured.get(key), planned.get(key)];
    if (own) return { measured: own.measured, sun: own.production_kwh, home: own.consumption_kwh, battery: own.soc_percent };
    return plan ? { measured: false, sun: plan.production_kwh, home: plan.consumption_kwh, battery: plan.soc_percent } : null;
  };
  const hours = Array.from({ length: days.length * 24 }, (_, hour) => hour);
  const points = (key: "sun" | "home" | "battery", shift: number): LinePoint[] =>
    hours.map((hour) => {
      const item = at(hour);
      return { x: hour + shift, y: item?.[key] ?? null, measured: item?.measured ?? false };
    });
  const lines: Line[] = [
    ...(solar ? [{ key: "sun", label: t("next.solar_production"), color: COLORS.sun, unit: "kW", area: true, points: points("sun", 0.5) }] : []),
    { key: "home", label: t("next.consumption"), color: COLORS.home, unit: "kW", points: points("home", 0.5) },
    ...(battery ? [{ key: "battery", label: t("next.battery_percent"), color: COLORS.battery, unit: "%", right: true, points: points("battery", 1) }] : []),
  ].filter((line) => line.points.some((point) => point.y !== null));
  const shades: [number, number][] = [];
  hours.forEach((hour) => {
    if (!planned.get(`${days[Math.floor(hour / 24)]} ${hour % 24}`)?.off_peak) return;
    const last = shades[shades.length - 1];
    if (last && last[1] === hour) last[1] = hour + 1;
    else shades.push([hour, hour + 1]);
  });
  const index = today ? days.indexOf(today.day) : -1;
  const label = t("next.week_chart");
  return (
    <div className="nx-week-curves">
      <Legend lines={lines} />
      <Plot
        label={label}
        unit="kW"
        domain={[0, days.length * 24]}
        lines={lines}
        shades={shades.length < days.length * 4 ? shades : []}
        bounds={days.slice(1).map((_, i) => (i + 1) * 24)}
        now={now !== null && index >= 0 ? index * 24 + now : null}
        ticks={days.map((day, i) => ({ x: i * 24 + 12, label: dayName(day, language), short: shortDay(day, language) }))}
        gaps={days.flatMap((day, i) => (week.missing_days.includes(day) ? [{ from: i * 24, to: (i + 1) * 24, partial: false }] : []))}
        stops={hours.map((hour) => hour + 0.5)}
        read={(x) => {
          const day = days[Math.min(days.length - 1, Math.floor(x / 24))];
          const hour = Math.floor(x) % 24;
          const item = at(x);
          const title = `${dayName(day, language)}, ${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`;
          if (!item) return { title, rows: [{ label: t("next.no_plan"), value: "" }] };
          return {
            title: `${title} · ${t(item.measured ? "next.measured" : "next.planned")}`,
            rows: lines.map((line) => {
              const value = item[line.key as "sun" | "home" | "battery"];
              return { label: line.label, value: line.key === "battery" ? `${percent(value)} %` : energyText(value, 2), color: line.color };
            }),
          };
        }}
      />
    </div>
  );
}

/** Une ligne par jour : acheté, dont heures pleines, envoyé, batterie du début à la fin. */
export function WeekTable({ week, today, solar, battery, chosen, onChoose }: { week: WeekView; today: string; solar: boolean; battery: boolean; chosen: string | null; onChoose: (day: string) => void }) {
  const { language, t } = useI18n();
  const value = (energy: number) => kwh(energy, 1);
  const peak = week.points.some((point) => point.off_peak);
  const columns = 1 + Number(peak) + Number(solar) + Number(battery);
  return (
    <div className="nx-week-table">
      <table className="nx-table">
        <thead>
          <tr>
            <th scope="col">{t("next.week_day")}</th>
            <th scope="col">{t("next.week_bought")}</th>
            {peak && <th scope="col">{t("next.week_peak")}</th>}
            {solar && <th scope="col">{t("next.week_sent")}</th>}
            {battery && <th scope="col">{t("next.week_battery")}</th>}
          </tr>
        </thead>
        <tbody>
          {weekDays(week).map((day) => {
            const item = week.days.find((one) => one.day === day);
            return (
              <tr key={day} data-chosen={day === chosen || undefined}>
                <th scope="row">
                  <Plain aria-pressed={day === chosen} onClick={() => onChoose(day)}>
                    {day === today ? t("plan.tabs.today") : dayName(day, language)}
                  </Plain>
                </th>
                {item ? (
                  <>
                    <td>{value(item.grid_import_kwh)}</td>
                    {peak && <td>{value(item.grid_import_peak_kwh)}</td>}
                    {solar && <td>{value(item.grid_export_kwh)}</td>}
                    {battery && <td>{item.soc_start_percent === null ? "—" : `${percent(item.soc_start_percent)} → ${percent(item.soc_end_percent)} %`}</td>}
                  </>
                ) : (
                  <td colSpan={columns} className="nx-no-plan">
                    {t("next.no_plan")}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="nx-note">{t("next.week_table_note")}</p>
    </div>
  );
}
