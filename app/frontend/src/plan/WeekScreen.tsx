// Vue Semaine (lot 5.4), comme `dashboard_semaine.py` de la v1 : aujourd'hui puis les 7 jours de
// l'horizon, un tableau d'une ligne par jour (production et météo, SoC, achat dont heures pleines,
// surplus, équipements placés ce jour-là, avertissements), avertissements du calcul de l'horizon ;
// graphiques de la production, de la consommation de base et du SoC sur toute la semaine.
// Section Planning (lot 6b.4) : « La semaine », une ligne par jour (`WeekAgenda` : le jour, sa
// météo et sa production, la batterie du matin au soir, les appareils prévus ; la ligne ouvre le
// jour), et à sa droite « Mes demandes » puis la batterie et le soleil sur la semaine
// (`WeekSummary`) ; le tableau des jours et les graphiques (`WeekDetails`) vont dans Courbes.

import { Fragment, Suspense, useState, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { BATTERY_DEVICE, deviceLabel } from "./batteryLabel";
import { clock, endClock, kwh, percent, percentText, time } from "./format";
import { availableWeekCards, shownCards, type ViewLayout, type WeekCardId } from "./layout";
import { actions, FullChargeNotice, useOptionTexts } from "./fullCharge";
import { skyIcon, skyLabel, temperatureRange } from "./sky";
import { WeekChart } from "./lazyCharts";
import type { DayKind, Notice, WeekView } from "./types";
import type { WeekSeries } from "./Charts";
import Icon from "../ui/Icon";
import type { IconName } from "../ui/iconPaths";
import Panel from "../ui/Panel";

// Météo du jour : soleil, nuages et soleil, nuages (lot 6b.7, à la place des emojis).
const WEATHER_ICONS = { sunny: "today", mixed: "cloud-sun", cloudy: "cloud" } as const;

function Notices({ notices, label }: { notices: Notice[]; label: string }) {
  if (!notices.length) return null;
  return (
    <ul className="notices" aria-label={label}>
      {notices.map((notice, index) => (
        <li key={`${notice.code}-${index}`} className={notice.info ? "pill" : "pill pill-warning"}>
          <Icon name={notice.info ? "info" : "warning"} size={18} />{" "}
          {notice.text}
        </li>
      ))}
    </ul>
  );
}

/** Les jours de la semaine dans un seul tableau, une ligne par jour (section Courbes) : on compare
 * les jours d'un coup d'œil. Une ligne touchée déplie le détail du jour (équipements et leurs
 * heures, avertissements, « Voir le détail ») ; sur téléphone, il porte aussi les colonnes
 * masquées faute de place (météo, heures pleines, surplus). */
function WeekTable({ view, onOpen }: { view: WeekView; onOpen: (kind: DayKind) => void }) {
  const { language, t } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  const withBattery = view.days.some((day) => day.soc_start_percent !== null || day.soc_end_percent !== null);
  const withSolar = view.solar !== false; // sans panneaux : ni météo, ni production, ni surplus
  const columns = 4 + (withBattery ? 1 : 0) + (withSolar ? 3 : 0);
  return (
    <section className="card card-wide week-table-card" aria-label={t("plan.tabs.week")}>
      <table className="week-table">
        <thead>
          <tr>
            <th scope="col">{t("plan.week.table.day")}</th>
            {withSolar && <th scope="col" className="week-wide">{t("plan.week.table.weather")}</th>}
            {withSolar && <th scope="col">{t("plan.week.production")}</th>}
            {withBattery && <th scope="col">{t("plan.week.table.battery")}</th>}
            <th scope="col">{t("plan.week.import")}</th>
            <th scope="col" className="week-wide">{t("plan.week.import_peak")}</th>
            {withSolar && <th scope="col" className="week-wide">{t("plan.week.export")}</th>}
            <th scope="col" className="week-wide">{t("plan.week.devices")}</th>
          </tr>
        </thead>
        <tbody>
          {view.days.map((day) => {
            const name = dayName(day.day, language);
            // Sur téléphone, le jour abrégé (« mer. 21 ») : quatre colonnes tiennent dans l'écran.
            const short = new Date(`${day.day}T12:00:00`).toLocaleDateString(language, {
              weekday: "short",
              day: "numeric",
            });
            const expanded = open === day.day;
            const devices = day.devices.map((device) => ({
              name: deviceLabel(device.device, t),
              hours: `${clock(device.start_min, language)}–${endClock(device.end_min, language)}`,
            }));
            return (
              <Fragment key={day.day}>
                <tr className={day.detail_view === "today" ? "week-today" : undefined}>
                  <th scope="row">
                    <button
                      type="button"
                      className="week-day-button"
                      aria-expanded={expanded}
                      aria-label={name}
                      onClick={() => setOpen(expanded ? null : day.day)}
                    >
                      <span className="week-wide-inline">{name}</span>
                      <span className="week-narrow-inline" aria-hidden="true">
                        {short}
                      </span>
                      {day.notices.length > 0 && <Icon name="warning" size={16} />}
                    </button>
                    {(day.detail_view === "today" || day.detail_view === "tomorrow") && <span className="week-tag">{t(`plan.tabs.${day.detail_view}`)}</span>}
                  </th>
                  {withSolar && (
                    <td className="week-wide">
                      {day.sky ? (
                        <span title={[skyLabel(t, day.sky.condition), temperatureRange(t, day.sky)].filter(Boolean).join(" · ")}>
                          <Icon name={skyIcon(day.sky.condition)} size={18} />
                        </span>
                      ) : (
                        day.weather && (
                          <span title={t(`plan.week.weather.${day.weather}`)}>
                            <Icon name={WEATHER_ICONS[day.weather]} size={18} />
                          </span>
                        )
                      )}
                    </td>
                  )}
                  {withSolar && <td>{kwh(day.production_kwh, 1)} kWh</td>}
                  {withBattery && (
                    <td>
                      {t("plan.week.soc_value", { start: percent(day.soc_start_percent), end: percent(day.soc_end_percent) })}
                      <small className="dim week-wide-block">
                        {t("plan.week.soc_max")} {percentText(day.soc_max_percent)}
                      </small>
                    </td>
                  )}
                  <td>{kwh(day.grid_import_kwh)} kWh</td>
                  <td className="week-wide">{kwh(day.grid_import_peak_kwh)} kWh</td>
                  {withSolar && <td className="week-wide">{kwh(day.grid_export_kwh)} kWh</td>}
                  <td className="week-wide week-devices-cell">
                    {devices.length ? devices.map((device) => device.name).join(", ") : "—"}
                  </td>
                </tr>
                {expanded && (
                  <tr className="week-detail">
                    <td colSpan={columns}>
                      <p className="week-narrow">
                        {withSolar &&
                          (day.sky
                            ? `${[skyLabel(t, day.sky.condition), temperatureRange(t, day.sky)].filter(Boolean).join(" · ")} · `
                            : day.weather && `${t(`plan.week.weather.${day.weather}`)} · `)}
                        {withBattery &&
                          `${t("plan.week.soc_max")} ${percentText(day.soc_max_percent)} · `}
                        {t("plan.week.import_peak")} {kwh(day.grid_import_peak_kwh)} kWh
                        {withSolar && ` · ${t("plan.week.export")} ${kwh(day.grid_export_kwh)} kWh`}
                      </p>
                      <p>
                        {devices.length
                          ? devices.map((device) => `${device.name} ${device.hours}`).join(" · ")
                          : t("plan.week.no_device")}
                      </p>
                      <Notices notices={day.notices} label={t("plan.notices")} />
                      {day.detail_view && (
                        <button type="button" className="link" onClick={() => onOpen(day.detail_view!)}>
                          {t("plan.week.detail")} →
                        </button>
                      )}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
          {/* Jours que le calcul n'a pas atteints : affichés quand même, sans données. */}
          {view.missing_days.map((day) => (
            <tr key={day} className="week-missing">
              <th scope="row">{dayName(day, language)}</th>
              <td colSpan={columns - 1} className="dim">
                <Icon name="warning" size={16} /> {t("plan.week.missing_curves")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const CHART_ICONS: Record<WeekSeries, IconName> = { production: "today", consumption: "home", soc: "battery" };

function WeekChartCard({ view, series }: { view: WeekView; series: WeekSeries }) {
  const { t } = useI18n();
  const title = t(`plan.week.charts.${series}`);
  return (
    <article className="card card-wide" aria-label={title}>
      <h3>
        <Icon name={CHART_ICONS[series]} size={20} /> {title}
      </h3>
      {series !== "production" && <p className="dim week-legend">▮ {t("plan.week.off_peak")}</p>}
      <Suspense fallback={<p>{t("plan.loading")}</p>}>
        <WeekChart points={view.points} series={series} nowIndex={view.now_index} floor={view.floor_percent} />
      </Suspense>
    </article>
  );
}

/** Nom d'un jour de la semaine : « lundi 19 ». */
function dayName(iso: string, language: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" });
}

/** Jour en court : « dim. 22 ». */
function shortDay(iso: string, language: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "short", day: "numeric" });
}

function WeekAgenda({ view, onOpen }: { view: WeekView; onOpen: (kind: DayKind) => void }) {
  const { language, t } = useI18n();
  // Programmée (lot 5) : elle remplace les propositions jusqu'au calcul suivant.
  const fullCharge = view.full_charge_programmed ? [] : actions(view.full_charge);
  const texts = useOptionTexts();
  return (
    <Panel title={t("plan.week.heading")} level={3} className="week-panel">
      <ol className="week-agenda" aria-label={t("plan.week.agenda")}>
        {view.days.map((day) => {
          const devices = day.devices.filter((device) => device.device !== BATTERY_DEVICE);
          const withBattery = day.soc_max_percent !== null;
          // Option de charge complète de ce jour-là : la batterie avec elle, la plus chère après.
          const proposed = fullCharge.find((option) => option.day === day.day && option.max_percent !== null);
          const levels = `${percent(day.soc_start_percent)} → ${percent(day.soc_max_percent)} → ${percent(day.soc_end_percent)}`;
          const line = (
            <>
              <span className="week-row-day">
                {shortDay(day.day, language)}
                {(day.detail_view === "today" || day.detail_view === "tomorrow") && (
                  <span className="week-tag">{t(`plan.tabs.${day.detail_view}`)}</span>
                )}
              </span>
              <span className="week-row-sun">
                {/* Temps de l'entité météo de HA (issue 454), même sans panneaux ; sinon le
                    temps tiré de la production. */}
                {day.sky ? (
                  <>
                    <Icon name={skyIcon(day.sky.condition)} size={16} />{" "}
                    {[skyLabel(t, day.sky.condition), temperatureRange(t, day.sky)].filter(Boolean).join(" · ")}
                    {view.solar !== false && ` · ${kwh(day.production_kwh, 1)} kWh`}
                  </>
                ) : (
                  view.solar !== false && (
                    <>
                      {day.weather && <Icon name={WEATHER_ICONS[day.weather]} size={16} />}{" "}
                      {day.weather ? `${t(`plan.week.weather.${day.weather}`)} · ` : ""}
                      {kwh(day.production_kwh, 1)} kWh
                    </>
                  )
                )}
              </span>
              {/* Batterie du matin au soir, en passant par son plus haut. */}
              {/* Avec une proposition de charge complète : la batterie avec elle, et dessous telle
                  qu'elle est réglée (le plan affiché). */}
              <span className={proposed ? `week-row-battery week-row-battery-proposed week-proposed-${proposed.kind}` : "week-row-battery"}>
                {withBattery && !proposed && `${levels} %`}
                {withBattery && proposed && (
                  <>
                    <span className="week-proposed-levels">
                      {`${percent(day.soc_start_percent)} → ${percent(proposed.max_percent)} → ${percentText(proposed.end_percent ?? day.soc_end_percent)}`}
                    </span>
                    <span className="week-as-set">{t("plan.full_charge.week_as_set", { levels })}</span>
                  </>
                )}
              </span>
              {day.detail_view && <Icon name="chevron-right" size={16} />}
              <span className={devices.length ? "week-row-devices" : "week-row-devices dim"}>
                {devices.length
                  ? devices.map((device) => `${device.device} ${clock(device.start_min, language)}`).join(" · ")
                  : t("plan.week.no_device")}
              </span>
              {day.notices.length > 0 && (
                <span className="week-row-notice dim">{day.notices.map((notice) => notice.text).join(" ")}</span>
              )}
              {/* Option programmée ce jour-là (lot 5) : le plan l'a déjà comptée. */}
              {view.full_charge_programmed?.day === day.day && (
                <span className={`week-row-notice week-row-proposed week-proposed-${view.full_charge_programmed.kind}`}>
                  {t(view.full_charge_by_hand ? "plan.full_charge.week_by_hand" : "plan.full_charge.week_programmed", {
                    range: texts(view.full_charge_programmed).range,
                  })}
                </span>
              )}
              {/* Un jour d'une option de charge complète : laquelle. */}
              {proposed && (
                <span className={`week-row-notice week-row-proposed week-proposed-${proposed.kind}`}>
                  {t("plan.full_charge.week_proposed", { range: texts(proposed).range })}
                </span>
              )}
            </>
          );
          return (
            <li key={day.day} className={day.detail_view === "today" ? "week-row week-row-today" : "week-row"}>
              {day.detail_view ? (
                <button
                  type="button"
                  className="week-line"
                  title={t("plan.week.open_day", { day: t(`plan.tabs.${day.detail_view}`) })}
                  onClick={() => onOpen(day.detail_view!)}
                >
                  {line}
                </button>
              ) : (
                <div className="week-line">{line}</div>
              )}
            </li>
          );
        })}
        {/* Jours que le calcul n'a pas atteints : affichés quand même, sans données. */}
        {view.missing_days.map((day) => (
          <li key={day} className="week-row week-row-missing">
            <div className="week-line">
              <span className="week-row-day">{shortDay(day, language)}</span>
              <span className="week-row-devices dim">{t("plan.week.missing")}</span>
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

/** La batterie et le soleil sur toute la semaine, en trois lignes. */
function WeekSummary({ view }: { view: WeekView }) {
  const { language, t } = useI18n();
  const levels = view.points.map((point) => point.soc_percent).filter((level): level is number => level !== null);
  const top = view.days
    .filter((day) => day.soc_max_percent !== null)
    .sort((a, b) => (b.soc_max_percent ?? 0) - (a.soc_max_percent ?? 0))[0];
  const sun = view.solar !== false;
  if (!top && !sun) return null;
  const weekday = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long" });
  return (
    <Panel title={t("plan.week.battery_panel")} level={3}>
      <dl className="indicators">
        {levels.length > 0 && (
          <div className="indicator">
            <dt>{t("plan.week.lowest")}</dt>
            <dd>{percentText(Math.min(...levels))}</dd>
          </div>
        )}
        {top && (
          <div className="indicator">
            <dt>{t("plan.week.highest")}</dt>
            <dd>
              {percentText(top.soc_max_percent)} · {weekday(top.day)}
            </dd>
          </div>
        )}
        {sun && (
          <div className="indicator">
            <dt>{t("plan.banner.weather_tile_forecast")}</dt>
            <dd>{kwh(view.days.reduce((total, day) => total + day.production_kwh, 0), 1)} kWh</dd>
          </div>
        )}
      </dl>
    </Panel>
  );
}

/** Cartes des jours et graphiques de la semaine, dans l'ordre de la disposition (lot 5.5). */
export function WeekDetails({
  view,
  onOpen,
  layout,
}: {
  view: WeekView;
  onOpen: (kind: DayKind) => void;
  layout: ViewLayout;
}) {
  // Les graphiques se rangent en grilles avant ou après le tableau des jours, selon l'ordre choisi.
  const segments: WeekCardId[][] = [];
  for (const id of shownCards(layout, availableWeekCards(view))) {
    const last = segments[segments.length - 1];
    if (id !== "days" && last && last[0] !== "days") last.push(id);
    else segments.push([id]);
  }
  return (
    <div className="card-stack">
      {segments.map((segment) =>
        segment[0] === "days" ? (
          <WeekTable key="days" view={view} onOpen={onOpen} />
        ) : (
          <div key={segment[0]} className="cards cards-fill">
            {segment.map((series) => (
              <WeekChartCard key={series} view={view} series={series as WeekSeries} />
            ))}
          </div>
        ),
      )}
    </div>
  );
}

// « Calculer » est à droite des onglets (`PlanActions`).
export default function WeekScreen({
  view,
  onOpen,
  side,
}: {
  view: WeekView;
  onOpen: (kind: DayKind) => void;
  side?: ReactNode; // colonne de droite, avant le résumé de la semaine : « Mes demandes »
}) {
  const { language, t } = useI18n();
  const longDay = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long" });
  const first = view.days[0]?.day;
  // Jusqu'au dernier jour prévu, jours non calculés compris.
  const last = view.missing_days[view.missing_days.length - 1] ?? view.days[view.days.length - 1]?.day;

  return (
    <>
      <div className="view-header">
        <p>
          <strong>{first && last ? t("plan.week.title", { start: longDay(first), end: longDay(last) }) : t("plan.tabs.week")}</strong>
          <br />
          <small>
            {view.computed_at
              ? t("plan.week.computed", {
                  time: time(view.computed_at, language),
                  how: t(view.manual ? "plan.header.manual" : "plan.header.auto"),
                })
              : t("plan.header.never")}
            {view.seconds !== null && ` · ${t("plan.week.seconds", { seconds: kwh(view.seconds, 1) })}`}
          </small>
        </p>
      </div>
      {view.full_charge && !view.full_charge_programmed && <FullChargeNotice advice={view.full_charge} />}
      <Notices notices={view.notices} label={t("plan.notices")} />
      {view.waiting_not_assigned && <p className="pill">ℹ️ {t("plan.week.waiting")}</p>}
      {view.days.length === 0 && <p className="pill">ℹ️ {t("plan.missing_week")}</p>}
      <div className="plan-columns">
        <div className="plan-agenda">{view.days.length > 0 && <WeekAgenda view={view} onOpen={onOpen} />}</div>
        <div className="plan-side">
          {side}
          {view.days.length > 0 && <WeekSummary view={view} />}
        </div>
      </div>
    </>
  );
}
