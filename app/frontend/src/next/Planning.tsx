// Planning : Maintenant (la maison en ce moment, l'appareil à lancer, la suite), Journée (un jour
// au choix, son fil et son bilan) et Semaine (sept jours, et le détail du jour choisi).

import { useState } from "react";

import { postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { declareLaunched } from "../plan/declared";
import { clock, kwh, longDate, percent, time } from "../plan/format";
import { FullChargeNotice, PlanFullChargePanel } from "../plan/fullCharge";
import { shortReason } from "../plan/shortReason";
import { capitalized, skyHourTemperature, skyIcon, skyLabel, temperatureRange } from "../plan/sky";
import type { DayView, NextAction, SkyDay, WeekDay } from "../plan/types";
import plain from "./assets/house-plain.webp";
import solar from "./assets/house-solar.webp";
import { shiftDay, skyAt, useDay, useNowMinute, useWeekView, type DayReport } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { batteryText, dayLines, dayRows, hourReading, houseSoc, offPeak, power, type DayRow } from "./model";
import { usePanel, type Which } from "./panel";
import Plot from "./Plot";
import { DaySummary } from "./Report";
import { useShell } from "./shell";
import Sync from "./Sync";
import Timeline, { Legend } from "./Timeline";
import { Btn, Message, PeriodNav, Plain, Split, Tabs } from "./ui";
import { energyText } from "./units";

function shortDay(day: string, language: string): string {
  return capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long" }));
}

function Head({ tab, day, title }: { tab: "now" | "day" | "week"; day: string; title?: string }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { today } = useShell();
  const last = shiftDay(today, 6);
  const open = (next: string) => go({ view: "day", date: next === today ? null : next });
  return (
    <>
      <Sync phone />
      {title ? (
        <h1 className="nx-week-title">{title}</h1>
      ) : (
        <h1 className="nx-day-title">
          <PeriodNav
            label={shortDay(day, language)}
            previous={() => open(shiftDay(day, -1))}
            next={day < last ? () => open(shiftDay(day, 1)) : null}
            date={{ value: day, max: last, onChange: open }}
          />
        </h1>
      )}
      <Tabs
        label={t("next.nav.planning")}
        value={tab}
        tabs={[
          { key: "now", label: t("next.tabs.now") },
          { key: "day", label: t("next.tabs.day") },
          { key: "week", label: t("next.tabs.week") },
        ]}
        onChange={(key) => go(key === "now" ? { view: "now" } : key === "day" ? { view: "day", date: null } : { view: "week" })}
      />
    </>
  );
}

// ---------------------------------------------------------------- Maintenant

export function NowScreen() {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const minute = useNowMinute();
  const { view, today } = shell;
  const { report } = useDay(today);
  const rows = dayRows(report.data, view, house, minute / 60, language, t);
  return (
    <Split
      name="now"
      left={
        <div className="nx-now">
          <Head tab="now" day={today} />
          <div className="nx-now-band">
            <InstantWeather view={view} />
            {view ? (
              <LaunchCard view={view} rows={rows} />
            ) : (
              <div className="nx-launch nx-launch-idle">
                <p>{t(shell.viewLoading ? "today.loading" : shell.viewError === 404 ? "today.no_plan" : "today.error")}</p>
                {!shell.viewLoading && shell.viewError !== 404 && <Btn onClick={shell.reloadView}>{t("next.retry")}</Btn>}
              </div>
            )}
          </div>
          <Moment view={view} loading={shell.viewLoading} />
          <Later rows={rows} next={view?.next_action ?? null} cost={report.data?.balance.cost_eur ?? null} />
          <AlertLine />
        </div>
      }
      right={
        <div className="nx-thread">
          <header className="nx-pane-head">
            <h2>{t("next.thread")}</h2>
            <span>{t("next.thread_help")}</span>
          </header>
          {report.data || (view && !report.loading) ? (
            <Timeline report={report.data} view={view} rows={rows} now={minute / 60} />
          ) : (
            <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
          )}
        </div>
      }
    />
  );
}

function InstantWeather({ view }: { view: DayView | undefined }) {
  const { language, t } = useI18n();
  const sky = view?.weather.sky ?? null;
  const now = sky?.now ?? null;
  const at = view?.computed_at ? time(view.computed_at, language) : null;
  if (!now) {
    // Le temps du moment seulement : une prévision ne le remplace pas.
    return (
      <div className="nx-weather-now" data-missing>
        <Glyph name="cloud" size={40} />
        <div>
          <b>—</b>
          <small>{t(view ? "next.no_weather" : "next.loading")}</small>
        </div>
      </div>
    );
  }
  const icon = skyIcon(now.condition);
  return (
    <div className="nx-weather-now">
      <Glyph name={icon === "today" ? "sun" : icon} size={40} />
      <div>
        <b>{[capitalized(skyLabel(t, now.condition)), skyHourTemperature(now, sky?.temperature_unit ?? "°C")].filter(Boolean).join(" · ")}</b>
        {at && <small>{t("next.weather_at", { time: at })}</small>}
      </div>
    </div>
  );
}

function LaunchCard({ view, rows }: { view: DayView; rows: DayRow[] }) {
  const { language, t } = useI18n();
  const { reloadView } = useShell();
  const { open, go } = usePanel();
  const house = useHouse();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reminded, setReminded] = useState<string | null>(null);
  const action: NextAction | null = view.next_action ?? null;

  if (!action) {
    const none = house.ready && !rows.some((row) => row.type !== "battery") && !house.configuration?.devices.some((d) => d.planned && d.behavior === "CycleBehavior");
    const reason = none ? "no_appliance" : (view.idle_reason ?? "none");
    return (
      <div className="nx-launch nx-launch-idle">
        <div className="nx-launch-text">
          <h2>{t(`today.next.${reason}`)}</h2>
          {/* « Rien » se dit une fois : l'explication seulement quand elle apprend quelque chose. */}
          {(reason === "no_appliance" || reason === "cancelled") && (
            <p>{t(`today.next.${reason}_help`, { devices: (view.timeline.cancelled ?? []).join(", ") })}</p>
          )}
        </div>
        {none ? (
          <Btn primary onClick={() => go({ view: "settings", page: "add" })}>
            {t("today.next.add_appliance")}
          </Btn>
        ) : (
          <Btn onClick={() => open({ kind: "run" })}>{t("next.nav.run")}</Btn>
        )}
      </div>
    );
  }

  const act = async (run: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      reloadView();
    } catch {
      setError(t(failure));
    } finally {
      setBusy(false);
    }
  };
  const own = rows.find((row) => row.device === action.device.replace(/ #\d+$/, ""));
  const late = action.late ?? false;
  const start = clock(action.start_min, language);
  const reason = shortReason(view.explanations.find((item) => item.device === action.device)?.explanation, t);
  const reminder = action.reminder || reminded === action.device;
  const before = rows.find((row) => row.device === (action.waits_for ?? own?.follows)?.replace(/ #\d+$/, ""));
  return (
    <div className="nx-launch" data-late={late}>
      <DeviceGlyph kind={own?.kind} size={46} className="nx-launch-icon" />
      <div className="nx-launch-text">
        <h2>{action.device}</h2>
        <p className="nx-launch-time">{late ? t("next.launch_late", { time: start }) : t("next.launch_at", { time: start })}</p>
        {before && <Dependency row={before} waiting={Boolean(action.waits_for)} />}
        <Plain className="nx-launch-why" onClick={() => open({ kind: "start", cycle: action.device, day: view.day })}>
          {reason ? capitalized(reason) : t("next.why")} <Glyph name="down" size={15} />
        </Plain>
      </div>
      <div className="nx-launch-actions">
        <Btn primary disabled={busy} onClick={() => void act(() => declareLaunched(action.device), "today.next.launched_failed")}>
          {t("today.next.launched")}
        </Btn>
        <Btn onClick={() => open({ kind: "start", cycle: action.device, day: view.day })}>{t("today.next.other_time")}</Btn>
        {action.can_remind && (
          <Btn
            aria-pressed={reminder}
            disabled={busy || reminder}
            onClick={() =>
              void act(async () => {
                await postJson("api/reminders", { device: action.device });
                setReminded(action.device);
              }, "today.next.remind_failed")
            }
          >
            {t(reminder ? "next.reminder_set" : "today.next.remind")}
          </Btn>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** Le cycle à finir avant celui-ci : vert seulement quand il est vraiment terminé. */
function Dependency({ row, waiting }: { row: DayRow; waiting: boolean }) {
  const { language, t } = useI18n();
  const done = row.state === "done" && !waiting;
  const end = row.end === null ? null : clock(row.end * 60, language);
  const text = done
    ? t("next.before.done", { device: row.name })
    : row.state === "running" && end
      ? t("next.before.running", { device: row.name, time: end })
      : row.state === "planned" && end
        ? t("next.before.planned", { device: row.name, time: end })
        : t("next.before.waiting", { device: row.name });
  return (
    <p className="nx-before" data-done={done}>
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d={done ? "m7 12 3.5 3.5 7-7" : "M12 6v6l4 2"} />
      </svg>
      {text}
    </p>
  );
}

const ICONS: Record<Which, Glyph> = { sun: "sun", home: "house", battery: "battery", grid: "grid" };

/** La maison et ses quatre mesures du moment ; chacune ouvre son détail. */
function Moment({ view, loading }: { view: DayView | undefined; loading: boolean }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { open } = usePanel();
  const now = view?.now ?? null;
  const hasSun = view ? view.solar !== false : house.solar;
  const hasBattery = view ? view.battery_capacity_kwh !== null : house.battery;
  const items: { which: Which; name: string; value: string; state: string; off?: boolean }[] = [];
  const watts = (value: number | null | undefined) => (value == null ? "—" : power(value));
  // Tant que la vue du jour n'est pas lue, rien ne dit qu'un relevé manque.
  const none = t(loading ? "next.loading" : "next.no_reading");
  items.push(
    hasSun
      ? {
          which: "sun",
          name: t("next.sun"),
          value: watts(now?.production_w),
          state: now?.production_w == null ? none : t(now.production_w > 20 ? "next.state.producing" : "next.state.sun_off"),
        }
      : { which: "sun", name: t("next.sun"), value: "—", state: t("next.state.not_installed"), off: true },
  );
  // Une consommation de 0 W ne veut rien dire sans mesure du réseau, ni quand la maison envoie du
  // courant sans panneaux ni batterie connus : il manque alors une mesure.
  const plausible = now !== null && now.grid_w !== null && (now.grid_w >= 0 || hasSun || hasBattery);
  const known = now !== null && now.consumption_w !== null && (now.consumption_w > 0 || plausible);
  items.push({
    which: "home",
    name: t("next.house"),
    value: known ? watts(now?.consumption_w) : "—",
    state: known ? t("next.state.consuming") : none,
  });
  const count = now?.batteries?.length ?? 1;
  const flow = now?.battery_w ?? null;
  const level = houseSoc(now);
  const full = (level ?? 0) >= 99.5;
  items.push(
    hasBattery
      ? {
          which: "battery",
          name: t(count > 1 ? "next.batteries" : "next.battery"),
          value: level !== null ? `${percent(level)} %` : flow !== null ? power(flow) : "—",
          state:
            flow !== null && Math.abs(flow) > 30
              ? t(flow > 0 ? "next.state.charging" : "next.state.discharging", { power: power(flow) })
              : level === null && flow === null
                ? none
                : t(full ? "next.state.full" : "next.state.idle"),
        }
      : { which: "battery", name: t("next.battery"), value: "—", state: t("next.state.not_installed_f"), off: true },
  );
  const grid = now?.grid_w ?? null;
  items.push({
    which: "grid",
    name: t("next.grid"),
    value: watts(grid),
    state: grid === null ? none : t(Math.abs(grid) < 20 ? "next.state.grid_idle" : grid > 0 ? "next.state.buying" : "next.state.selling"),
  });
  const measured = now?.since && now.until ? t("today.now.measured", { start: time(now.since, language), end: time(now.until, language) }) : undefined;
  return (
    <div className="nx-moment" role="group" aria-label={t("next.moment")} title={measured}>
      <img src={hasSun ? solar : plain} width={1104} height={736} alt="" />
      {items.map((item) => (
        <Plain
          key={item.which}
          className="nx-metric"
          data-which={item.which}
          disabled={item.off}
          onClick={() => open({ kind: "energy", which: item.which })}
        >
          <span>
            <Glyph name={ICONS[item.which]} size={26} />
            {item.name}
          </span>
          <b>{item.value}</b>
          <small>{item.state}</small>
        </Plain>
      ))}
    </div>
  );
}

const LATER = 3;

function Later({ rows, next, cost }: { rows: DayRow[]; next: NextAction | null; cost: number | null }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const { go } = usePanel();
  const minute = useNowMinute();
  const card = next?.device.replace(/ #\d+$/, "");
  const waiting = rows
    .filter((row) => row.type !== "battery" && row.key !== null)
    .filter((row) => row.state === "running" || ((row.state === "planned" || row.state === "late") && row.device !== card))
    .sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || (a.start ?? 0) - (b.start ?? 0));
  return (
    <div className="nx-later" data-empty={waiting.length === 0 && !next}>
      {/* Sans rien à lancer ni en cours, le haut de l'écran l'a déjà dit. */}
      {(waiting.length > 0 || next) && <h2>{t("next.later")}</h2>}
      <div className="nx-later-row">
        {waiting.length === 0 && next && <p>{t("next.later_none")}</p>}
        {waiting.slice(0, LATER).map((row) => {
          const running = row.state === "running";
          const share = running && row.start !== null && row.end !== null ? (minute / 60 - row.start) / (row.end - row.start) : 0;
          return (
            <Plain key={row.id} className="nx-later-item" onClick={() => row.key && go({ view: "devices", device: row.key, tab: null })}>
              <DeviceGlyph kind={row.kind} size={32} />
              <span>
                <b>{row.name}</b>
                <small>
                  {running
                    ? t("next.ends", { time: clock((row.end ?? 0) * 60, language) })
                    : clock((row.start ?? 0) * 60, language)}
                </small>
              </span>
              {running && <i className="nx-ring" style={{ ["--share" as string]: `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%` }} />}
            </Plain>
          );
        })}
        {waiting.length > LATER && (
          <Plain className="nx-later-more" onClick={() => go({ view: "day", date: null })}>
            {t("next.more", { count: waiting.length - LATER })}
          </Plain>
        )}
        <Plain className="nx-later-cost" onClick={() => go({ view: "report", period: "day", start: null })}>
          <Glyph name="coins" size={30} />
          <span>
            <b>{cost === null ? "—" : money(cost, { digits: 2 })}</b>
            <small>{t("next.cost_planned")}</small>
          </span>
        </Plain>
      </div>
    </div>
  );
}

function AlertLine() {
  const { t } = useI18n();
  const { alerts } = useShell();
  const { open, go } = usePanel();
  if (alerts.length === 0) return null;
  const [first, ...others] = alerts;
  const alone = others.length === 0 && first.route && !first.action && !first.charge ? first.route : null;
  return (
    <Plain className="nx-alert-line" data-tone={first.tone} onClick={() => (alone ? go(alone) : open({ kind: "alerts" }))}>
      <Glyph name={first.tone === "warning" ? "alert" : "info"} size={22} />
      <span>{first.text}</span>
      {others.length > 0 && <b>{t("next.alert.others", { count: others.length })}</b>}
      <Glyph name="chevron-right" size={18} />
    </Plain>
  );
}

// ------------------------------------------------------------------- Journée

export function DayScreen({ date }: { date: string | null }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const { open } = usePanel();
  const minute = useNowMinute();
  const day = date ?? shell.today;
  const { report, view } = useDay(day);
  const now = report.data?.when === "today" || (!report.data && day === shell.today) ? minute / 60 : null;
  // Le même jour qu'à l'écran seulement : une réponse d'hier ne s'affiche pas sous demain.
  const shown = view.data?.day === day ? view.data : undefined;
  const rows = dayRows(report.data, shown, house, now, language, t);
  const empty = report.data !== undefined && report.data.hours.every((h) => h.consumption_kwh === null && h.production_kwh === null) && rows.length === 0;
  return (
    <Split
      name="day"
      left={
        <div className="nx-day">
          <Head tab="day" day={day} />
          {report.loading && <Message title={t("next.loading")} />}
          {!report.data && report.error !== null && (
            <Message title={t("next.unavailable")}>
              <Btn onClick={report.reload}>{t("next.retry")}</Btn>
            </Message>
          )}
          {empty && <Message title={t(report.data?.when === "future" ? "next.no_plan_day" : "next.no_measure_day")} />}
          {report.data && !empty && <Timeline report={report.data} view={shown} rows={rows} now={now} column />}
          {report.data && !empty && (
            <Plain className="nx-phone-link" onClick={() => open({ kind: "summary", day })}>
              {t("next.day_summary")} <Glyph name="chevron-right" size={18} />
            </Plain>
          )}
        </div>
      }
      right={<DaySummary day={day} heading={t("next.day_summary")} />}
    />
  );
}

// ------------------------------------------------------------------- Semaine

interface WeekLine {
  day: string;
  name: string;
  production: number | null;
  sky: SkyDay | null;
  quality: WeekDay["weather"];
  soc: number | null;
  devices: { name: string; start: number; done: boolean }[] | null; // null : pas encore lus
}

export function WeekScreen() {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const minute = useNowMinute();
  const week = useWeekView();
  const yesterday = shiftDay(shell.today, -1);
  const past = useDay(yesterday);
  const today = useDay(shell.today);
  const [chosen, setChosen] = useState<string | null>(null);
  const [phone, setPhone] = useState(false); // téléphone : le détail prend l'écran
  const hasSun = week.data?.solar !== false && house.solar;
  const name = (day: string) =>
    day === yesterday
      ? t("plan.tabs.yesterday")
      : day === shell.today
        ? t("plan.tabs.today")
        : day === shiftDay(shell.today, 1)
          ? t("plan.tabs.tomorrow")
          : capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "short", day: "numeric" }));
  const lines: WeekLine[] = [];
  const waiting = past.report.loading || past.view.loading;
  if (past.report.data || past.report.loading) {
    const rows = dayRows(past.report.data, past.view.data, house, null, language, t);
    const known = (past.report.data?.hours ?? []).map((h) => h.soc_percent).filter((v): v is number => v !== null);
    lines.push({
      day: yesterday,
      name: name(yesterday),
      production: past.report.data?.balance.production_kwh ?? null,
      sky: past.view.data?.weather.sky ?? null,
      quality: past.view.data?.weather.quality ?? null,
      soc: known.length > 0 ? Math.max(...known) : null,
      devices: waiting
        ? null
        : rows
            .filter((row) => row.type !== "battery" && row.state === "done" && row.start !== null)
            .map((row) => ({ name: row.device, start: (row.start ?? 0) * 60, done: true })),
    });
  }
  const todayRows = dayRows(today.report.data, today.view.data, house, minute / 60, language, t);
  for (const day of week.data?.days ?? []) {
    const current = day.day === shell.today;
    lines.push({
      day: day.day,
      name: name(day.day),
      production: day.production_kwh,
      sky: day.sky ?? null,
      quality: day.weather,
      soc: day.soc_max_percent,
      devices: day.devices.map((item) => ({
        name: item.device,
        start: item.start_min,
        done: current && todayRows.find((row) => row.device === item.device.replace(/ #\d+$/, ""))?.state === "done",
      })),
    });
  }
  const selected = lines.find((line) => line.day === chosen) ?? lines.find((line) => line.day === shell.today) ?? null;
  const most = Math.max(1, ...lines.map((line) => line.production ?? 0));
  const coming = lines.filter((line) => line.day >= shell.today);
  const best = coming.reduce<WeekLine | null>((top, line) => ((line.production ?? 0) > (top?.production ?? 0) ? line : top), null);
  const title =
    hasSun && best && coming.length > 1
      ? t("next.week_best", { day: best.day === shell.today ? t("next.today_lower") : new Date(`${best.day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" }) })
      : t("next.week_title");
  return (
    <Split
      name="week"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-week">
          <Head tab="week" day={shell.today} title={title} />
          {week.data?.full_charge && !week.data.full_charge_programmed && <FullChargeNotice advice={week.data.full_charge} />}
          {(week.data?.notices ?? []).filter((notice) => !notice.info).map((notice, index) => (
            <p key={`${notice.code}-${index}`} className="nx-note">
              {notice.text}
            </p>
          ))}
          {week.loading && <Message title={t("next.loading")} />}
          {!week.data && !week.loading && (
            <Message title={t(week.error === 404 ? "today.no_plan" : "next.unavailable")}>
              <Btn onClick={week.reload}>{t("next.retry")}</Btn>
            </Message>
          )}
          {week.data && (
            <>
              <div className="nx-week-head" aria-hidden="true">
                <span>{hasSun ? t("next.sun") : t("next.week_day")}</span>
                <span>{t("next.starts")}</span>
                {house.battery && <span>{t("next.battery_max")}</span>}
              </div>
              <ul className="nx-week-rows">
                {lines.map((line) => (
                  <li key={line.day} data-empty={!line.devices?.length}>
                    <Plain
                      className="nx-week-row"
                      aria-pressed={selected?.day === line.day}
                      onClick={() => {
                        setChosen(line.day);
                        setPhone(true);
                      }}
                    >
                      <span className="nx-week-sun">
                        <b>
                          {line.name} <SkyMark sky={line.sky} quality={hasSun ? line.quality : null} />
                        </b>
                        {hasSun && (
                          <>
                            <small>{energyText(line.production)}</small>
                            <i style={{ width: `${((line.production ?? 0) / most) * 100}%` }} />
                          </>
                        )}
                      </span>
                      <span className="nx-week-devices">
                        {line.devices === null && <small>{t("next.loading")}</small>}
                        {line.devices?.length === 0 && (
                          <small title={t("next.no_start")}>
                            <em className="nx-sr">{t("next.no_start")}</em>
                            <span aria-hidden="true">—</span>
                          </small>
                        )}
                        {line.devices?.map((item) => (
                          <span key={`${item.name}-${item.start}`} data-done={item.done} title={item.name}>
                            <DeviceGlyph kind={kindByName(house, item.name)} size={24} />
                            <small>
                              <em className="nx-sr">{item.name} </em>
                              {clock(item.start, language)}
                            </small>
                          </span>
                        ))}
                      </span>
                      {house.battery && (
                        <span className="nx-week-battery">
                          <BatteryLevel value={line.soc} />
                          <small>{line.soc === null ? "—" : `${percent(line.soc)} %`}</small>
                        </span>
                      )}
                    </Plain>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      }
      right={selected ? <WeekDetail key={selected.day} day={selected.day} /> : <Message title={t("next.loading")} />}
    />
  );
}

function kindByName(house: ReturnType<typeof useHouse>, name: string): string | null {
  const bare = name.replace(/ #\d+$/, "");
  const device = house.devices.find((item) => item.name === bare);
  if (!device) return null;
  const settings = house.configuration?.devices.find((item) => item.key === device.key);
  return device.kind === "OtherLoad" && settings?.behavior === "EnergyByDeadlineBehavior" ? "Vehicle" : device.kind;
}

export function SkyMark({ sky, quality }: { sky: SkyDay | null | undefined; quality?: WeekDay["weather"] }) {
  const { t } = useI18n();
  if (sky?.condition) {
    const icon = skyIcon(sky.condition);
    return (
      <span title={skyLabel(t, sky.condition)} className="nx-sky">
        <Glyph name={icon === "today" ? "sun" : icon} size={17} />
      </span>
    );
  }
  if (!quality) return null;
  return (
    <span title={t(`next.quality.${quality}`)} className="nx-sky">
      <Glyph name={quality === "sunny" ? "sun" : quality === "mixed" ? "cloud-sun" : "cloud"} size={17} />
    </span>
  );
}

function BatteryLevel({ value }: { value: number | null }) {
  const height = 15 * Math.max(0, Math.min(1, (value ?? 0) / 100));
  return (
    <svg className="nx-level" viewBox="0 0 16 24" width="17" height="25" aria-hidden="true">
      <rect x="5" y="1" width="6" height="3" rx="1" />
      <rect x="1.8" y="3.8" width="12.4" height="19" rx="2.5" className="nx-level-frame" />
      {value !== null && <rect x="4" y={6 + 15 - height} width="8" height={height} rx="1" className="nx-level-fill" />}
    </svg>
  );
}

/** Temps d'un jour en une ligne : l'état, les températures, puis les heures repères. */
export function WeatherStrip({ view, missing = false }: { view: DayView | undefined; missing?: boolean }) {
  const { language, t } = useI18n();
  const sky = view?.weather.sky ?? null;
  if (!sky) return missing && view && view.kind !== "yesterday" ? <p className="nx-strip nx-strip-none">{t("next.no_weather")}</p> : null;
  return (
    <div className="nx-strip">
      <SkyMark sky={sky} />
      <span className="nx-strip-text">
        <b>
          {capitalized(skyLabel(t, sky.condition))} {temperatureRange(t, sky)}
        </b>
      </span>
      {[6, 9, 12, 15, 18, 21].map((hour) => {
        const item = skyAt(sky, hour);
        if (!item && !missing) return null;
        const icon = item?.condition ? skyIcon(item.condition) : null;
        return (
          <span key={hour} className="nx-strip-hour" title={item ? skyLabel(t, item.condition) : t("next.no_weather")}>
            <small>{clock(hour * 60, language)}</small>
            {icon && <Glyph name={icon === "today" ? "sun" : icon} size={17} />}
            <b>{item?.temperature == null ? "—" : `${kwh(item.temperature, 0)}°`}</b>
          </span>
        );
      })}
    </div>
  );
}

export function DayCurves({ report, now, label, named = false }: { report: DayReport; now: number | null; label: string; named?: boolean }) {
  const { language, t } = useI18n();
  const lines = dayLines(report, { solar: report.solar, battery: report.battery }, t);
  return (
    <div className="nx-curves">
      <Legend lines={lines} />
      <Plot
        label={label}
        unit="kW"
        domain={[0, 24]}
        lines={lines}
        shades={offPeak(report.hours)}
        shadeLabel={named ? t("next.off_peak_short") : undefined}
        now={now}
        ticks={[0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: language === "fr" ? `${hour}h` : `${hour}:00` }))}
        stops={report.hours.map((hour) => hour.hour + 0.5)}
        read={(x) => hourReading(report, x, lines, language, t)}
      />
    </div>
  );
}

function WeekDetail({ day }: { day: string }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const { go } = usePanel();
  const { today, reloadView } = useShell();
  const minute = useNowMinute();
  const { report, view } = useDay(day);
  const shown = view.data?.day === day ? view.data : undefined;
  const now = day === today ? minute / 60 : null;
  const rows = dayRows(report.data, shown, house, now, language, t);
  const costs = report.data?.planned_costs ?? {};
  const spent = new Map(report.data?.devices.map((item) => [item.key, item.cost_eur]));
  const cost = (row: DayRow) => {
    const known = report.data?.when === "past" ? (row.key ? spent.get(row.key) : undefined) : (costs[row.device] ?? (row.key ? spent.get(row.key) : undefined));
    return known == null ? "—" : money(known, { digits: 2 });
  };
  const levels = (report.data?.hours ?? []).map((h) => h.soc_percent).filter((v): v is number => v !== null);
  return (
    <div className="nx-week-detail">
      <header className="nx-pane-head">
        <h2>{capitalized(longDate(day, language))}</h2>
        <Plain className="nx-link" onClick={() => go({ view: "day", date: day === today ? null : day })}>
          {t("next.open_day")} <Glyph name="chevron-right" size={16} />
        </Plain>
      </header>
      <WeatherStrip view={shown} missing />
      {report.loading && <Message title={t("next.loading")} />}
      {report.data && <DayCurves report={report.data} now={now} label={t("next.chart_day")} named />}
      {shown && <PlanFullChargePanel view={shown} onChanged={reloadView} />}
      <ul className="nx-list">
        {rows
          .filter((row) => !row.sub)
          .map((row) => (
            <li key={row.id}>
              <Plain onClick={() => (row.key ? go({ view: "devices", device: row.key, tab: null }) : go({ view: "day", date: day }))}>
                <DeviceGlyph kind={row.kind} size={28} />
                <span>
                  <b>{row.name}</b>
                  <small>
                    {row.type === "battery" && report.data
                      ? batteryText(report.data.hours.map((item) => item.soc_percent), language, t)
                      : [row.when, row.state === "none" || row.state === "running" ? null : t(`next.row.${row.state}`)].filter(Boolean).join(", ")}
                  </small>
                </span>
                <strong>{row.type === "battery" ? (levels.length > 0 ? `${percent(Math.max(...levels))} %` : "—") : cost(row)}</strong>
              </Plain>
            </li>
          ))}
        {report.data && rows.length === 0 && <li className="nx-empty">{t("next.no_start")}</li>}
      </ul>
    </div>
  );
}
