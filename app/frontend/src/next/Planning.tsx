// Planning : Maintenant (la maison en ce moment, l'appareil à lancer, la suite), Journée (un jour
// au choix, son fil et son bilan) et Semaine (sept jours, et le détail du jour choisi).

import { useState, type CSSProperties } from "react";

import { postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { confirmStart, keyOfStart, type StartTarget, useSettled, useStarts, withdrawStart } from "../plan/declared";
import { clock, longDate, percent, power, time } from "../plan/format";
import { FullChargeNotice, PlanFullChargePanel } from "../plan/fullCharge";
import { shortReason } from "../plan/shortReason";
import { capitalized, skyIcon, skyLabel, temperature, temperatureRange } from "../plan/sky";
import type { DayView, NextAction, Notice, WeekDay } from "../plan/types";
import plain from "./assets/house-plain.webp";
import solar from "./assets/house-solar.webp";
import { shiftDay, useDay, useNowMinute, useWeekView, type DayReport } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { ChargeForecast, DayNotices, optionsOf, SunText, useChargeRows } from "./notices";
import { cycleState, dayRows, houseSoc, type DayRow, type RowState } from "./model";
import { usePanel, type Which } from "./panel";
import { DaySummary } from "./Report";
import { useShell } from "./shell";
import Timeline from "./Timeline";
import { Btn, Message, Plain, Split, Tabs } from "./ui";
import { energyText } from "./units";
import { DayNav } from "./PeriodPicker";
import { dayName } from "./periods";
import { asReported, weekDays, WeekCurves, WeekTable } from "./WeekMore";

function Head({ tab, day, title }: { tab: "now" | "day" | "week"; day: string; title?: string }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { today } = useShell();
  const last = shiftDay(today, 6);
  const open = (next: string) => go({ view: "day", date: next === today ? null : next });
  return (
    <>
      {title ? (
        <h1 className="nx-week-title">{title}</h1>
      ) : (
        <h1 className="nx-day-title">
          <DayNav label={dayName(day, today, language)} day={day} last={last} onChange={open} />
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
  const charge = useChargeRows(view);
  return (
    <Split
      name="now"
      left={
        <div className="nx-now">
          <Head tab="now" day={today} />
          <div className="nx-now-band">
            <InstantWeather report={report.data} />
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
            <Timeline report={report.data} view={view} rows={[...rows, ...charge]} now={minute / 60} />
          ) : (
            <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
          )}
        </div>
      }
    />
  );
}

function InstantWeather({ report }: { report: DayReport | undefined }) {
  const { language, t } = useI18n();
  const now = report?.weather?.now ?? null;
  // Le dernier relevé seulement, avec son heure : une prévision ne le remplace pas.
  const icon = now ? skyIcon(now.condition, now.night) : "cloud";
  return (
    <div className="nx-weather-now" data-missing={now ? undefined : ""}>
      <Glyph name={icon === "today" ? "sun" : icon} size={40} />
      <div>
        <b>{now ? [capitalized(skyLabel(t, now.condition, now.night)), temperature(now.temperature, report?.weather?.temperature_unit ?? "°C")].filter(Boolean).join(" · ") : "—"}</b>
        <small>{now ? t("next.weather_at", { time: time(now.at, language) }) : t(report ? "next.no_weather" : "next.loading")}</small>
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
  const target: StartTarget | null = action && { cycle: action.device, request: action.request, name: action.device };
  const key = target ? keyOfStart(target) : "";
  const settled = useSettled(key);
  const starts = useStarts();
  const [asked, setAsked] = useState<string | null>(null); // confirmation demandée : l'appareil d'avant n'a pas fini
  const asking = asked === key;
  const askedReady = useSettled(asking ? key : "");

  if (!action || !target) {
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
        <ConfirmedStarts view={view} />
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
  // Le bouton attend la réponse, puis la relecture ; et un appareil qui vient de prendre la place
  // d'un autre ne se confirme pas aussitôt.
  const locked = busy || starts.busy !== null || starts.said === key || !settled;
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
        <Btn
          primary
          aria-busy={starts.busy === key}
          disabled={locked || asking}
          onClick={() => (action.waits_for ? setAsked(key) : void confirmStart(target))}
        >
          {t(starts.busy === key ? "starts.sending" : "today.next.launched")}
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
      {asking && (
        <div className="nx-launch-ask" role="group" aria-label={t("today.next.launched")}>
          <p>{t("starts.waits", { before: action.waits_for ?? "", device: action.device })}</p>
          <Btn
            primary
            disabled={locked || !askedReady}
            onClick={() => {
              setAsked(null);
              void confirmStart(target);
            }}
          >
            {t("starts.waits_yes")}
          </Btn>
          <Btn onClick={() => setAsked(null)}>{t("starts.waits_no")}</Btn>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <ConfirmedStarts view={view} />
    </div>
  );
}

/** Départs confirmés que les mesures ne montrent pas encore : ils restent sous les yeux, et se
 * reprennent. */
function ConfirmedStarts({ view }: { view: DayView }) {
  const { language, t } = useI18n();
  const starts = useStarts();
  const list = view.confirmed_starts ?? [];
  const settled = useSettled(list.map((item) => item.device).join("|"));
  if (list.length === 0) return null;
  return (
    <ul className="nx-launch-said">
      {list.map((item) => (
        <li key={item.device}>
          <span>
            <b>{item.device}</b> {t("starts.state_at", { time: clock(item.at_min, language) })}
          </span>
          <Btn disabled={!settled || starts.busy !== null} onClick={() => void withdrawStart({ cycle: item.device, request: item.request, name: item.device })}>
            {t("starts.withdraw")}
          </Btn>
        </li>
      ))}
    </ul>
  );
}

/** Le cycle à finir avant celui-ci : vert seulement quand il est vraiment terminé. */
function Dependency({ row, waiting }: { row: DayRow; waiting: boolean }) {
  const { language, t } = useI18n();
  const done = row.state === "done" && !waiting;
  const end = row.end === null ? null : clock(row.end * 60, language);
  const text = done
    ? t("next.before.done", { device: row.name })
    : row.still != null
      ? t("starts.before_still", { device: row.name, power: power(row.still) })
    : row.state === "running" && end
      ? t("next.before.running", { device: row.name, time: end })
      : row.state === "running"
        ? `${row.name}\u00a0: ${row.when}`
      : row.state === "confirmed"
        ? t("next.before.confirmed", { device: row.name })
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
                  {row.still != null
                    ? t("starts.still", { power: power(row.still) })
                    : running
                    ? row.end === null ? row.when : t("next.ends", { time: clock(row.end * 60, language) })
                    : clock((row.start ?? 0) * 60, language)}
                </small>
              </span>
              {running && row.end !== null && <i className="nx-ring" style={{ ["--share" as string]: `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%` }} />}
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
  const charge = useChargeRows(shown);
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
          {report.data && !empty && <DayIntro day={day} report={report.data} view={shown} />}
          {report.data && !empty && <Timeline report={report.data} view={shown} rows={[...rows, ...charge]} now={now} />}
          {report.data && !empty && <PastCycles report={report.data} />}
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

/** Ce qu'il faut savoir du jour avant son fil : son temps, son soleil, ses avertissements, et la
 * raison de son plan. */
/** Un jour ancien : ce que la frise ne peut pas montrer, ou seulement à l'heure près. */
function PastCycles({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const unknown = report.cycles_unknown ?? [];
  const hourly = report.rows.some((row) => row.kind === "cycle" && row.actual.some((bar) => bar.hourly));
  if (unknown.length === 0 && !hourly) return null;
  return (
    <p className="nx-note">
      {[hourly && t("next.day_hourly"), unknown.length > 0 && t("next.day_cycles_unknown", { devices: new Intl.ListFormat(language).format(unknown) })].filter(Boolean).join(" ")}
    </p>
  );
}

function DayIntro({ day, report, view }: { day: string; report: DayReport; view: DayView | undefined }) {
  const { t } = useI18n();
  const { open } = usePanel();
  return (
    <div className="nx-day-intro">
      <div className="nx-day-facts">
        <WeatherStrip report={report} />
        <SunText view={view} />
        {view && (
          <Plain className="nx-link" onClick={() => open({ kind: "why", day })}>
            {t("next.why_plan")} <Glyph name="chevron-right" size={16} />
          </Plain>
        )}
      </div>
      {view && <DayNotices notices={view.notices} />}
    </div>
  );
}

// ------------------------------------------------------------------- Semaine

interface WeekLine {
  day: string;
  name: string;
  production: number | null;
  sky: { condition: string | null } | null;
  quality: WeekDay["weather"];
  soc: number | null;
  devices: { name: string; start: number; state: RowState | null }[] | null; // null : pas encore lus
  noPlan?: boolean; // le calcul n'a pas atteint ce jour : ni plan, ni départ à y chercher
  notices?: Notice[];
  charge?: "proposed" | "programmed" | null; // charge complète ce jour-là
  chargeTo?: number | null; // niveau atteint avec la charge proposée, que ``soc`` ne compte pas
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
  const [shape, setShape] = useState<"days" | "curves" | "table">("days");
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
    lines.push({
      day: yesterday,
      name: name(yesterday),
      production: past.report.data?.balance.production_kwh ?? null,
      sky: past.report.data?.weather ?? null,
      quality: past.view.data?.weather.quality ?? null,
      soc: past.report.data?.soc_max_percent ?? null,
      devices: waiting
        ? null
        : rows
            .filter((row) => row.type !== "battery" && row.state === "done" && row.start !== null)
            .map((row) => ({ name: row.device, start: (row.start ?? 0) * 60, state: "done" as const })),
    });
  }
  const todayRows = dayRows(today.report.data, today.view.data, house, minute / 60, language, t);
  for (const planned of week.data?.days ?? []) {
    const day = asReported(planned, today.report.data);
    const current = day.day === shell.today;
    const options = optionsOf(day.day, week.data?.full_charge, week.data?.full_charge_programmed);
    lines.push({
      day: day.day,
      name: name(day.day),
      production: day.production_kwh,
      sky: day.sky ?? null,
      quality: day.weather,
      // Le niveau de minuit compte : une batterie pleine la veille au soir l'est encore à 0 h.
      soc: day.soc_max_percent === null ? null : Math.max(day.soc_max_percent, day.soc_start_percent ?? 0),
      devices: day.devices.map((item) => ({
        name: item.device,
        start: item.start_min,
        state: current ? cycleState(todayRows, item.device) : null,
      })),
      notices: day.notices,
      charge: options.length === 0 ? null : options[0].programmed ? "programmed" : "proposed",
      chargeTo: options[0]?.option.max_percent ?? null,
    });
  }
  for (const day of week.data?.missing_days ?? []) {
    lines.push({ day, name: name(day), production: null, sky: null, quality: null, soc: null, devices: [], noPlan: true });
  }
  lines.sort((a, b) => a.day.localeCompare(b.day));
  const selected = lines.find((line) => line.day === chosen) ?? lines.find((line) => line.day === shell.today) ?? null;
  const most = Math.max(1, ...lines.map((line) => line.production ?? 0));
  const coming = lines.filter((line) => line.day >= shell.today && !line.noPlan);
  const choose = (day: string) => {
    setChosen(day);
    setPhone(true);
  };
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
            <Tabs
              compact
              label={t("next.week_views")}
              value={shape}
              onChange={setShape}
              tabs={[
                { key: "days", label: t("next.week_days") },
                { key: "curves", label: t("next.week_curves") },
                { key: "table", label: t("next.week_table") },
              ]}
            />
          )}
          {week.data && shape === "curves" && (
            <WeekCurves week={week.data} today={today.report.data} now={weekDays(week.data).includes(shell.today) ? minute / 60 : null} solar={hasSun} battery={house.battery} />
          )}
          {week.data && shape === "table" && (
            <WeekTable week={week.data} today={shell.today} report={today.report.data} solar={hasSun} battery={house.battery} chosen={selected?.day ?? null} onChoose={choose} />
          )}
          {week.data && shape === "days" && (
            <>
              <div className="nx-week-head" aria-hidden="true">
                <span>{hasSun ? t("next.sun") : t("next.week_day")}</span>
                <span>{t("next.starts")}</span>
                {house.battery && <span>{t("next.battery_max")}</span>}
              </div>
              <ul className="nx-week-rows" style={{ "--count": lines.length } as CSSProperties}>
                {lines.map((line) => (
                  <li key={line.day} data-empty={!line.devices?.length} data-no-plan={line.noPlan}>
                    <Plain
                      className="nx-week-row"
                      aria-pressed={selected?.day === line.day}
                      onClick={() => choose(line.day)}
                    >
                      <span className="nx-week-sun">
                        <b>
                          {line.name} <SkyMark sky={line.sky} quality={hasSun ? line.quality : null} />
                        </b>
                        {hasSun && !line.noPlan && (
                          <>
                            <small>{energyText(line.production)}</small>
                            <i style={{ width: `${((line.production ?? 0) / most) * 100}%` }} />
                          </>
                        )}
                      </span>
                      <span className="nx-week-devices">
                        {line.devices === null && <small>{t("next.loading")}</small>}
                        {line.noPlan && <small>{t("next.no_plan")}</small>}
                        {line.devices?.length === 0 && !line.noPlan && (
                          <small title={t("next.no_start")}>
                            <em className="nx-sr">{t("next.no_start")}</em>
                            <span aria-hidden="true">—</span>
                          </small>
                        )}
                        {line.devices?.map((item) => (
                          <span
                            key={`${item.name}-${item.start}`}
                            data-state={item.state ?? undefined}
                            title={item.state ? `${item.name}, ${t(`next.row.${item.state}`)}` : item.name}
                          >
                            <DeviceGlyph kind={kindByName(house, item.name)} size={24} />
                            <small>
                              <em className="nx-sr">
                                {item.name} {item.state && `${t(`next.row.${item.state}`)} `}
                              </em>
                              {clock(item.start, language)}
                            </small>
                          </span>
                        ))}
                        <WeekMarks line={line} />
                      </span>
                      {house.battery && !line.noPlan && (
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

/** Sur la ligne d'un jour : une charge complète, puis le premier avertissement ; le reste, et le
 * détail, dans le volet du jour. */
function WeekMarks({ line }: { line: WeekLine }) {
  const { t } = useI18n();
  const notices = [...(line.notices ?? [])].sort((a, b) => Number(a.info) - Number(b.info));
  if (!line.charge && notices.length === 0) return null;
  return (
    <span className="nx-week-marks">
      {line.charge && (
        <span className="nx-week-mark" data-charge={line.charge}>
          <Glyph name="battery" size={16} />
          {line.charge === "programmed"
            ? t("next.charge.mark_programmed")
            : line.chargeTo == null
              ? `${t("next.charge.row")} · ${t("plan.full_charge.panel.proposed")}`
              : t("next.charge.mark_proposed", { percent: percent(line.chargeTo) })}
        </span>
      )}
      {notices.length > 0 && (
        <span className="nx-week-mark" data-tone={notices[0].info ? "info" : "warning"} title={notices.map((notice) => notice.text).join("\n")}>
          <Glyph name={notices[0].info ? "info" : "alert"} size={16} />
          <em>{notices[0].text}</em>
          {notices.length > 1 && <b>+{notices.length - 1}</b>}
        </span>
      )}
    </span>
  );
}

function kindByName(house: ReturnType<typeof useHouse>, name: string): string | null {
  const bare = name.replace(/ #\d+$/, "");
  const device = house.devices.find((item) => item.name === bare);
  if (!device) return null;
  const settings = house.configuration?.devices.find((item) => item.key === device.key);
  return device.kind === "OtherLoad" && settings?.behavior === "EnergyByDeadlineBehavior" ? "Vehicle" : device.kind;
}

export function SkyMark({ sky, quality }: { sky: { condition: string | null } | null | undefined; quality?: WeekDay["weather"] }) {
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

/** Temps d'un jour en une ligne : l'état et les températures ; les heures sont sur les courbes. */
export function WeatherStrip({ report }: { report: DayReport | undefined }) {
  const { t } = useI18n();
  const weather = report?.weather ?? null;
  if (!weather?.condition) return null;
  return (
    <p className="nx-strip">
      <SkyMark sky={weather} />
      <b>
        {capitalized(skyLabel(t, weather.condition))} {temperatureRange(t, weather)}
      </b>
    </p>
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
  const charge = useChargeRows(shown);
  const empty = report.data?.when === "future" && !report.loading && !view.loading && !shown;
  const costs = report.data?.planned_costs ?? {};
  const spent = new Map(report.data?.devices.map((item) => [item.key, item.cost_eur]));
  const cost = (row: DayRow) => {
    if (row.type === "battery") return null;
    const known = report.data?.when === "past" ? (row.key ? spent.get(row.key) : undefined) : (costs[row.device] ?? (row.key ? spent.get(row.key) : undefined));
    if (known == null) return null;
    // Un cycle qui passe minuit : ses heures d'après sont comptées au lendemain.
    const over = report.data?.when !== "past" && row.segs.some((item) => item.end > 24);
    return over ? t("next.before_midnight", { cost: money(known, { digits: 2 }) }) : money(known, { digits: 2 });
  };
  return (
    <div className="nx-week-detail">
      <header className="nx-pane-head">
        <h2>{capitalized(longDate(day, language))}</h2>
        <Plain className="nx-link" onClick={() => go({ view: "day", date: day === today ? null : day })}>
          {t("next.open_day")} <Glyph name="chevron-right" size={16} />
        </Plain>
      </header>
      <div className="nx-day-facts">
        <WeatherStrip report={report.data} />
        <SunText view={shown} />
      </div>
      {shown && <DayNotices notices={shown.notices} />}
      {empty && <Message title={t("next.no_plan")} />}
      {report.loading && <Message title={t("next.loading")} />}
      {report.data && !empty && <Timeline report={report.data} view={shown} rows={[...rows, ...charge]} now={now} cost={cost} />}
      {shown && report.data && (
        <div className="nx-charge">
          <PlanFullChargePanel view={shown} onChanged={reloadView} />
          <ChargeForecast view={shown} report={report.data} />
        </div>
      )}
      {report.data && !empty && !view.loading && rows.length === 0 && <p className="nx-empty">{t("next.no_start")}</p>}
    </div>
  );
}
