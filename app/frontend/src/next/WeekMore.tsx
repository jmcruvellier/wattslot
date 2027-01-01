// La semaine autrement que jour par jour : ses courbes d'un seul tenant, et un tableau des achats,
// du surplus et de la batterie. En complément de la liste des jours, jamais à sa place.

import { useI18n } from "../i18n/I18nProvider";
import { percent, percentText, wholeHour } from "../plan/format";
import { actions } from "../plan/fullCharge";
import { capitalized, skyLabel, temperatureSpan } from "../plan/sky";
import type { WeekDay, WeekView } from "../plan/types";
import type { DayReport } from "./data";
import { COLORS, dayTotals } from "./model";
import { levelPoints, meanPoints, openMean, openOf, readHour } from "./openHours";
import Plot from "./Plot";
import type { Line, LinePoint } from "./plotMath";
import { useSeries } from "./series";
import { SkyMark } from "./Planning";
import { Legend } from "./Timeline";
import { Plain } from "./ui";
import { energyNumber, energyText } from "./units";

const shortDay = (day: string, language: string) => capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "short" }));
const dayName = (day: string, language: string, weekday: "short" | "long" = "short") =>
  capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday, day: "numeric" }));

/** Tous les jours de la semaine, y compris ceux que le calcul n'a pas atteints. */
export function weekDays(week: WeekView): string[] {
  return [...new Set([...week.days.map((day) => day.day), ...week.missing_days])].sort();
}

/** Temps d'un jour : celui du bilan pour aujourd'hui, comme dans Journée. */
const skyOf = (week: WeekView, day: string, today: DayReport | undefined) =>
  (today?.day === day && today.weather) || week.days.find((one) => one.day === day)?.sky || null;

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
    const open = openOf(today, own);
    if (own) return { open, measured: own.measured, sun: own.production_kwh, home: own.consumption_kwh, battery: own.soc_percent };
    return plan ? { open: undefined, measured: false, sun: plan.production_kwh, home: plan.consumption_kwh, battery: plan.soc_percent } : null;
  };
  const hours = Array.from({ length: days.length * 24 }, (_, hour) => hour);
  const points = (key: "sun" | "home" | "battery", shift: number): LinePoint[] =>
    hours.flatMap((hour) => {
      const item = at(hour);
      const start = hour - (hour % 24);
      const point: LinePoint = { x: hour + shift, y: item?.[key] ?? null, measured: item?.measured ?? false, span: [hour, hour + 1] };
      return key === "battery" ? levelPoints(point, item?.open?.soc, start) : meanPoints(point, openMean(item?.open, key === "sun" ? "production" : "consumption"), start);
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
  const series = useSeries();
  const index = today ? days.indexOf(today.day) : -1;
  const label = t("next.week_chart");
  return (
    <div className="nx-week-curves">
      <Legend lines={lines} series={series} note={battery && !week.full_charge_programmed && actions(week.full_charge).length > 0 && t("next.charge.curves_without")} short />
      <Plot
        label={label}
        unit="kW"
        domain={[0, days.length * 24]}
        lines={lines}
        hidden={series.hidden}
        shades={shades.length < days.length * 4 ? shades : []}
        bounds={days.slice(1).map((_, i) => (i + 1) * 24)}
        now={now !== null && index >= 0 ? index * 24 + now : null}
        ticks={days.map((day, i) => ({ x: i * 24 + 12, label: dayName(day, language), short: shortDay(day, language) }))}
        heads={days.map((day, i) => {
          const sky = skyOf(week, day, today);
          return {
            x: i * 24 + 12,
            title: sky ? [capitalized(skyLabel(t, sky.condition)), temperatureSpan(t, sky)].filter(Boolean).join(", ") : undefined,
            node: (
              <>
                <SkyMark sky={sky} quality={solar ? week.days.find((one) => one.day === day)?.weather : null} />
                {sky && <b className="nx-on-wide">{temperatureSpan(t, sky, true)}</b>}
                {sky && <b className="nx-on-phone">{temperatureSpan(t, { ...sky, temperature_min: null }, true)}</b>}
              </>
            ),
          };
        })}
        gaps={days.flatMap((day, i) => (week.missing_days.includes(day) ? [{ from: i * 24, to: (i + 1) * 24, partial: false }] : []))}
        stops={hours.map((hour) => hour + 0.5)}
        read={(x) => {
          const day = days[Math.min(days.length - 1, Math.floor(x / 24))];
          const hour = Math.floor(x) % 24;
          const item = at(x);
          const title = dayName(day, language);
          if (!item) return { title: `${title}, ${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`, rows: [{ label: t("next.no_plan"), value: "" }] };
          const rows = lines.map((line) => {
            const key = line.key as "sun" | "home" | "battery";
            const own = item.open?.[({ sun: "production", home: "consumption", battery: "soc" } as const)[key]];
            return { key, label: t(({ sun: "next.sun", home: "next.house", battery: "next.battery" } as const)[key]), planned: item[key], own, level: key === "battery", color: line.color };
          });
          return readHour(title, item, hour, item.open, rows, (value) => energyText(value, 2), language, t);
        }}
      />
    </div>
  );
}

/** Le jour en cours d'après son bilan, mesuré puis prévu : la semaine et le bilan écrivent les
 * mêmes chiffres. Tant qu'il n'est pas lu, ceux de la semaine. */
export function asReported(day: WeekDay, report: DayReport | undefined): WeekDay {
  if (report?.day !== day.day) return day;
  const totals = dayTotals(report);
  return {
    ...day,
    production_kwh: totals.production ?? day.production_kwh,
    grid_import_kwh: totals.grid_import ?? day.grid_import_kwh,
    grid_import_peak_kwh: (report.balance.grid_unpriced_kwh ? null : report.balance.grid_peak_kwh) ?? day.grid_import_peak_kwh,
    grid_export_kwh: totals.grid_export ?? day.grid_export_kwh,
    soc_start_percent: report.soc_start_percent ?? day.soc_start_percent,
    soc_end_percent: totals.soc ?? day.soc_end_percent,
    soc_max_percent: totals.soc_max ?? day.soc_max_percent,
  };
}

/** Heures favorables : près du jour sur un téléphone, près de la production ailleurs. */
export function GoodSun({ hours, where }: { hours: [number, number]; where: "phone" | "wide" }) {
  const { language, t } = useI18n();
  return <span className={`nx-week-good nx-on-${where}`}>{t("next.week_good", { start: wholeHour(hours[0], language), end: wholeHour(hours[1], language) })}</span>;
}

/** Une ligne par jour : acheté, dont heures pleines, envoyé, batterie du début à la fin. */
export function WeekTable({ week, today, report, solar, battery, good, chosen, onChoose }: { week: WeekView; today: string; report: DayReport | undefined; solar: boolean; battery: boolean; good: (day: string) => [number, number] | null; chosen: string | null; onChoose: (day: string) => void }) {
  const { language, t } = useI18n();
  const value = (energy: number) => energyNumber(energy);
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
            const planned = week.days.find((one) => one.day === day);
            const item = planned && day === today ? asReported(planned, report) : planned;
            const sky = skyOf(week, day, day === today ? report : undefined);
            const hours = good(day);
            return (
              <tr key={day} data-chosen={day === chosen || undefined}>
                <th scope="row">
                  <Plain aria-pressed={day === chosen} onClick={() => onChoose(day)}>
                    {day === today ? t("plan.tabs.today") : dayName(day, language)}
                    {(sky || item?.weather) && (
                      <small>
                        <SkyMark sky={sky} quality={solar ? item?.weather : null} /> {sky && temperatureSpan(t, sky)}
                        {hours && <GoodSun hours={hours} where="wide" />}
                      </small>
                    )}
                  </Plain>
                </th>
                {item ? (
                  <>
                    <td>{value(item.grid_import_kwh)}</td>
                    {peak && <td>{value(item.grid_import_peak_kwh)}</td>}
                    {solar && <td>{value(item.grid_export_kwh)}</td>}
                    {battery && <td>{item.soc_start_percent === null ? "—" : `${percent(item.soc_start_percent)} → ${percentText(item.soc_end_percent)}`}</td>}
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
      <p className="nx-note">
        {t("next.week_table_note")}
        {report?.day === today && !!report.measured_until && ` ${t("next.week_today_note", { time: wholeHour(report.measured_until, language) })}`}
      </p>
    </div>
  );
}
