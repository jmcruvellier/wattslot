// Contenu du panneau de droite ouvert depuis un écran : le détail d'une mesure de la maison, la
// demande d'un appareil, les points à voir, les autres départs d'un cycle, le bilan du jour.

import { lazy, Suspense, useState } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import { BatteryList } from "../plan/BatteryList";
import { cancelTask, restoreTask } from "../plan/cancelled";
import { cycleLabels } from "../plan/cycleLabel";
import { clock, kwh, longDate, percent, time, wholeHour } from "../plan/format";
import { PlanFullChargePanel } from "../plan/fullCharge";
import OtherStarts from "../plan/OtherStarts";
import PhasesCard from "../plan/PhasesCard";
import { capitalized } from "../plan/sky";
import { startChoices, type StartChoice } from "../plan/startChoices";
import type { CardLine } from "../plan/types";
import { stillDrawing, useStarts, waitingFor, withdrawStart } from "../plan/declared";
import RequestsSection from "../start/RequestsSection";
import Cancelled from "./Cancelled";
import { chargeDone } from "./chargeLine";
import { shiftDay, useApi, useDay, useDayHour, useNowMinute, type DeviceHistory, type PeriodReport, type ReportHour } from "./data";
import HistoryWait from "./HistoryWait";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph, type Glyph as GlyphName } from "./icons";
import { readingNote, useNow, watts as wattsOf, type LiveNow } from "./instant";
import { WithNow } from "./WithNow";
import { ownNow, partsOf, wholeNow } from "./installation";
import { BatteryPhases } from "./Compare";
import { COLORS, dayLines, dayRows, dayTotals, hourReading, houseSoc, offPeak, STACK } from "./model";
import { usePanel, type Panel, type Which } from "./panel";
import Plot, { type Column } from "./Plot";
import { DaySummary } from "./Report";
import type { DeviceTab } from "./routes";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";
import { useShell } from "./shell";
import { CoverageNote, PeriodPicker } from "./PeriodPicker";
import { periodName, periodStart, shiftPeriod, useFirstPeriod } from "./periods";
import { Btn, Facts, FileFrame, Inline, Message, Plain } from "./ui";
import { energyText } from "./units";

const HourPanel = lazy(() => import("./HourPanel"));
const WhyPanel = lazy(() => import("./WhyPanel"));
const RequestSheet = lazy(() => import("../start/RequestSheet"));

export default function PanelView({ panel }: { panel: Panel }) {
  const { t } = useI18n();
  switch (panel.kind) {
    case "energy":
      return <EnergyFile key={panel.which} which={panel.which} />;
    case "run":
      return <RunPanel />;
    case "start":
      return <StartPanel key={`${panel.cycle}-${panel.day}`} cycle={panel.cycle} day={panel.day} />;
    case "hour":
      return (
        <Suspense fallback={<Message title={t("next.loading")} />}>
          <HourPanel day={panel.day} hour={panel.hour} />
        </Suspense>
      );
    case "why":
      return (
        <Suspense fallback={<Message title={t("next.loading")} />}>
          <WhyPanel day={panel.day} />
        </Suspense>
      );
    case "charge":
      return <ChargePanel day={panel.day} />;
    case "summary":
      return <DaySummary day={panel.day} heading={t("next.day_summary")} />;
  }
}

function RunPanel() {
  const { t } = useI18n();
  const { open } = usePanel();
  const [version, setVersion] = useState(0); // « Fermer » après l'envoi : un formulaire neuf
  return (
    <div className="nx-run">
      <Suspense fallback={<Message title={t("next.loading")} />}>
        <Inline key={version}>
          <RequestSheet
            onClose={() => {
              setVersion((count) => count + 1);
              open(null);
            }}
          />
        </Inline>
      </Suspense>
      <DayRequests />
    </div>
  );
}

/** Mes demandes : celles d'un jour au choix, ou toutes. Un départ déjà vu dans les mesures compte
 * comme lancé, même si le calcul ne l'a pas encore noté sur la demande. */
function DayRequests() {
  const { language, t } = useI18n();
  const { today, view } = useShell();
  const [day, setDay] = useState<string | null>(today);
  const started = (view?.timeline.statuses ?? []).filter((status) => status.actual_start_min !== null).map((status) => status.device);
  const name = (value: string, index: number) =>
    index === 0 ? t("plan.tabs.today") : index === 1 ? t("plan.tabs.tomorrow") : capitalized(new Date(`${value}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" }));
  return (
    <>
      <label className="nx-requests-day">
        {t("next.requests_of")}
        <select value={day ?? ""} onChange={(event) => setDay(event.target.value || null)}>
          {Array.from({ length: 7 }, (_, index) => shiftDay(today, index)).map((value, index) => (
            <option key={value} value={value}>
              {name(value, index)}
            </option>
          ))}
          <option value="">{t("next.requests_all")}</option>
        </select>
      </label>
      <div className="nx-former">
        <RequestsSection
          key={day ?? "all"}
          day={day ?? undefined}
          today={day === today}
          future={day === null || day > today}
          computedAt={view?.computed_at ?? null}
          started={started}
          running={(view?.timeline.statuses ?? []).filter((status) => status.running).map((status) => status.device)}
          still={stillDrawing(view)}
          unsure={(view?.timeline.statuses ?? []).filter((status) => status.waiting && status.still_w == null).map((status) => status.device)}
          waits={waitingFor(view)}
        />
      </div>
      {(day === null || day === today) && <Cancelled />}
    </>
  );
}

function ChargePanel({ day }: { day: string }) {
  const { language, t } = useI18n();
  const { reloadView } = useShell();
  const { view, report } = useDay(day);
  const house = useHouse();
  const { today } = useShell();
  const { hour, past } = useDayHour(day);
  const shown = view.data?.day === day ? view.data : undefined;
  // En cours : ce que la batterie a déjà reçu, que la frise allégée ne dit plus à côté du nom.
  const option = shown?.full_charge_programmed?.day === day ? shown.full_charge_programmed : null;
  const now = day === today && !past ? hour : null;
  const done = option && chargeDone(dayRows(report.data, shown, house, now, language, t), option, now);
  const known = shown && (shown.full_charge_programmed?.day === day || (shown.full_charge?.options ?? []).some((option) => option.day === day && option.kind !== "wait"));
  return (
    <div className="nx-charge-panel">
      <header className="nx-pane-head nx-pane-head-stacked">
        <h2>{t("next.charge.row")}</h2>
        <small>{capitalized(longDate(day, language))}</small>
      </header>
      {known ? (
        <PlanFullChargePanel
          view={shown}
          onChanged={() => {
            reloadView();
            view.reload();
          }}
        />
      ) : (
        <Message title={t(report.loading || view.loading ? "next.loading" : "next.charge.nothing")} />
      )}
      {done != null && option?.energy_kwh != null && (
        <p className="nx-note">
          {t("next.line.charge")} : {t("next.kwh_of", { done: kwh(done, 1), total: kwh(option.energy_kwh, 1) })}
        </p>
      )}
    </div>
  );
}

/** Autres départs d'un cycle, heure libre, et annulation pour aujourd'hui. */
function StartPanel({ cycle, day }: { cycle: string; day: string }) {
  const { language, t } = useI18n();
  const { today, reloadView } = useShell();
  const { open, go } = usePanel();
  const house = useHouse();
  const minute = useNowMinute();
  const starts = useStarts();
  const { report, view } = useDay(day);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const plan = view.data?.day === day ? view.data : undefined;
  const label = cycleLabels([cycle]).get(cycle) ?? cycle;
  const device = cycle.replace(/ #\d+$/, "");
  const key = house.devices.find((item) => item.name === device)?.key ?? null;
  if (!plan) return <Message title={t(report.loading || view.loading ? "next.loading" : "next.unavailable")} />;
  const row = plan.timeline.rows.find((item) => item.device === device);
  const bar = row?.planned.find((item) => (item.cycle ?? device) === cycle && !item.carried);
  const choice: StartChoice = startChoices(plan)[cycle] ?? { alternatives: [], chosen: false };
  const explained = plan.explanations.find((item) => item.device === cycle);
  const cancelled = plan.timeline.cancelled?.includes(cycle) ?? false;
  const said = plan.confirmed_starts?.find((item) => item.device === cycle);
  const changed = () => {
    reloadView();
    view.reload();
    report.reload();
  };
  const act = (run: () => Promise<unknown>) => {
    setState("busy");
    run().then(
      () => {
        setState("idle");
        changed();
      },
      () => setState("failed"),
    );
  };
  return (
    <div className="nx-start">
      <header className="nx-pane-head nx-pane-head-stacked">
        <h2>{label}</h2>
        <small>{capitalized(longDate(day, language))}</small>
      </header>
      {bar && (
        <Facts
          items={[
            { label: t("next.start_planned"), value: clock(bar.start_hour * 60, language) },
            { label: t("next.end_planned"), value: clock(bar.end_hour * 60, language), help: bar.end_hour > 24.01 ? t("next.tomorrow_lower") : undefined },
            { label: t("next.energy_planned"), value: energyText(bar.energy_kwh) },
          ]}
        />
      )}
      {explained && (
        <>
          <h3>{t("next.why")}</h3>
          <p>{explained.text}</p>
        </>
      )}
      {said && (
        <div className="nx-start-said">
          <p>{capitalized(t("starts.state_at", { time: clock(said.at_min, language) }))}</p>
          <Btn disabled={starts.busy !== null} onClick={() => void withdrawStart({ cycle, request: said.request, name: label })}>
            {t("starts.withdraw")}
          </Btn>
        </div>
      )}
      {!said && <h3>{t("next.other_starts")}</h3>}
      {!said && <div className="nx-former">
        <OtherStarts
          device={cycle}
          alternatives={choice.alternatives}
          chosen={choice.chosen}
          onChanged={changed}
          day={day === today ? undefined : day}
          freeFrom={day === today ? minute : -1}
          after={choice.after}
        />
      </div>}
      {day === today && !said && (
        <p>
          <Btn disabled={state === "busy"} onClick={() => act(() => (cancelled ? restoreTask(cycle) : cancelTask(cycle)))}>
            {t(cancelled ? "next.alert.restore" : "today.next.cancel")}
          </Btn>
        </p>
      )}
      {state === "busy" && <p role="status">{t("plan.choice.running")}</p>}
      {state === "failed" && <p role="alert">{t("next.failed")}</p>}
      {key && (
        <Plain
          className="nx-link"
          onClick={() => {
            open(null);
            go({ view: "devices", device: key, tab: null });
          }}
        >
          {t("next.open_file")} <Glyph name="chevron-right" size={16} />
        </Plain>
      )}
    </div>
  );
}

const GLYPHS: Record<Which, GlyphName> = { sun: "sun", home: "house", battery: "battery", grid: "grid" };

/** Soleil, maison, batterie ou réseau, dans leur ensemble : aujourd'hui (mesuré, prévu, écart),
 * jour par jour, et chacune des installations s'il y en a plusieurs. */
export function EnergyFile({ which, tab: given, onTab }: { which: Which; tab?: DeviceTab | null; onTab?: (tab: DeviceTab) => void }) {
  const { language, t } = useI18n();
  const [own, setOwn] = useState<DeviceTab>("today");
  const { go } = usePanel();
  const house = useHouse();
  const parts = which === "home" ? [] : partsOf(house, which);
  const many = parts.length > 1;
  const name = t(which === "home" ? "next.house" : which === "battery" && many ? "next.batteries" : `next.${which}`);
  const tabs: { key: DeviceTab; label: string }[] = [
    { key: "today", label: t("plan.tabs.today") },
    ...(many ? [{ key: "parts" as const, label: t(which === "battery" ? "next.each_battery" : "next.each_part", { count: parts.length }) }] : []),
    { key: "months", label: t("next.period.month") },
  ];
  const tab = tabs.find((item) => item.key === (given === undefined ? own : given))?.key ?? "today";
  const state = (live: LiveNow | null) => {
    if (which === "home") return live?.consumption_w != null ? wattsOf(live.consumption_w, live.instant?.readings?.home) : t(live?.instant?.unsettled ? "next.instant.unsettled" : "next.no_reading");
    const now = wholeNow(which, live, language, t);
    return [now.value, now.state].filter(Boolean).join(", ");
  };
  return (
    <FileFrame
      icon={<Glyph name={GLYPHS[which]} size={36} />}
      title={name}
      state={<WithNow>{state}</WithNow>}
      tabs={tabs}
      value={tab}
      onChange={onTab ?? setOwn}
    >
      {tab === "parts" && which !== "home" ? (
        <ul className="nx-list nx-parts">
          {parts.map((device) => (
            <Part key={device.key} device={device} />
          ))}
        </ul>
      ) : tab === "months" ? (
        <EnergyMonth which={which} />
      ) : (
        <EnergyToday which={which} />
      )}
      {given === undefined && parts.length === 1 && (
        <p className="nx-links">
          <Plain className="nx-link" onClick={() => go({ view: "devices", device: parts[0].key, tab: null })}>
            {t("next.open_file")} <Glyph name="chevron-right" size={16} />
          </Plain>
        </p>
      )}
    </FileFrame>
  );
}

/** Une installation parmi plusieurs : sa valeur du moment et son énergie du jour, à elle seule. */
function Part({ device }: { device: HomeDevice }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { devices } = useShell();
  const { now } = useNow();
  const house = useHouse();
  const { data } = useApi<DeviceHistory>(`api/history/devices/${encodeURIComponent(device.key)}`, 5 * 60_000);
  const { value, state } = ownNow(device, house, now, devices, language, t);
  const known = (data?.today ?? []).map((item) => item.energy_kwh).filter((item): item is number => item !== null);
  const today = known.length > 0 ? t("next.measured_today", { kwh: kwh(known.reduce((sum, item) => sum + item, 0)) }) : null;
  return (
    <li>
      <Plain onClick={() => go({ view: "devices", device: device.key, tab: null })}>
        <DeviceGlyph kind={device.kind} size={24} />
        <span>
          <b>{device.name}</b>
          <small>{device.kind === "SolarInstallation" && today ? today : state}</small>
        </span>
        {value !== null && <strong>{value}</strong>}
        <Glyph name="chevron-right" size={18} />
      </Plain>
    </li>
  );
}

export function EnergyToday({ which }: { which: Which }) {
  const { language, t } = useI18n();
  const { today, view } = useShell();
  const minute = useNowMinute();
  const { report } = useDay(today);
  const data = report.data;
  if (!data) return <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />;
  const lines = dayLines(data, { solar: data.solar, battery: data.battery }, t);
  const line = lines.find((item) => item.key === which);
  const energy = energyText;
  const card = (key: CardLine["key"], when: "day" | "at_reading" = "day") => view?.cards?.[when]?.find((item) => item.key === key);
  const measured = (pick: (hour: ReportHour) => number | null) => {
    const known = data.hours.filter((hour) => hour.measured).map(pick).filter((value): value is number => value !== null);
    return known.length > 0 ? known.reduce((all, value) => all + value, 0) : null;
  };
  const { balance } = data;
  const totals = dayTotals(data);
  // Les heures closes seules, et à côté le jour entier, dit estimé : comme le bilan du jour.
  const closed = data.measured?.balance;
  const both = (label: string, pick: (from: PeriodReport["balance"]) => number | null | undefined, text: (value: number | null) => string = energy) => {
    const whole = text(pick(balance) ?? null);
    return closed ? { label, value: text(pick(closed) ?? null), help: whole === "—" ? undefined : t("next.day_estimate", { value: whole }) } : { label, value: whole };
  };
  const share = (value: number | null) => (value === null ? "—" : `${percent(value)} %`);
  // L'écart porte sur les deux chiffres écrits ici : la première prévision et le bilan du jour.
  const gap = (key: CardLine["key"]) => {
    const [first, value] = [card(key)?.estimated_kwh ?? null, totals[key]];
    if (first === null || value === null || first < 0.05) return undefined;
    const size = Math.round((value / first - 1) * 100);
    return t("next.gap", { percent: `${size < 0 ? "−" : size > 0 ? "+" : ""}${percent(Math.abs(size))}` });
  };
  const ticks = [0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }));
  const factsOf = (now: LiveNow | null) => {
    const reading = now?.instant?.readings?.[which];
    const watts = (value: number | null | undefined) => (value == null ? "—" : wattsOf(value, reading));
    const span = now?.instant ? readingNote(reading, language, t) : now?.since && now.until ? t("next.mean_of", { start: time(now.since, language), end: time(now.until, language) }) : undefined;
    const level = houseSoc(now);
    return {
      sun: [
        { label: t("next.right_now"), value: watts(now?.production_w), help: span },
        { label: t("next.produced_so_far"), value: energy(measured((hour) => hour.production_kwh)) },
        { label: t("next.expected_today"), value: energy(balance.production_kwh), help: gap("production") },
        { label: t("next.first_forecast"), value: energy(card("production")?.estimated_kwh) },
        both(t("next.self_consumed"), (from) => from.self_consumption_percent, share),
        both(t("next.sent"), (from) => from.export_kwh),
      ],
      home: [
        { label: t("next.right_now"), value: watts(now?.consumption_w), help: span },
        { label: t("next.consumed_so_far"), value: energy(measured((hour) => hour.consumption_kwh)) },
        { label: t("next.expected_today"), value: energy(balance.consumption_kwh), help: gap("consumption") },
        { label: t("next.first_forecast"), value: energy(card("consumption")?.estimated_kwh) },
        both(t("next.autonomy"), (from) => from.autonomy_percent, share),
      ],
      battery: [
        { label: t("next.right_now"), value: level === null ? "—" : `${percent(level)} %`, help: now?.battery_w ? t(now.battery_w > 0 ? "next.state.charging" : "next.state.discharging", { power: wattsOf(now.battery_w, reading) }) : span },
        { label: t("next.soc_end"), value: `${percent(totals.soc)} %` },
        both(t("next.line.charge"), (from) => from.charge_kwh),
        both(t("next.line.discharge"), (from) => from.discharge_kwh),
        ...(view?.departure
          ? [
              {
                label: t("next.soc_midnight"),
                value: `${percent(view.departure.soc_percent)} %`,
                help: view.departure.expected_percent !== null ? t("next.expected_percent", { percent: percent(view.departure.expected_percent) }) : undefined,
              },
            ]
          : []),
        ...(view?.departure?.full_charge?.days != null
          ? [{ label: t("next.last_full"), value: t("next.days_ago", { count: view.departure.full_charge.days }) }]
          : []),
      ],
      grid: [
        { label: t("next.right_now"), value: watts(now?.grid_w), help: now?.grid_w ? [t(now.grid_w > 0 ? "next.state.buying" : "next.state.selling"), now.instant && span].filter(Boolean).join(", ") : span },
        both(t("next.bought"), (from) => from.import_kwh),
        both(t("next.of_which_off_peak"), (from) => from.grid_off_peak_kwh),
        ...(data.solar ? [both(t("next.sent"), (from) => from.export_kwh)] : []),
        { label: t("next.first_forecast"), value: energy(card("grid_import")?.estimated_kwh) },
      ],
    }[which];
  };
  return (
    <div className="nx-consumption">
      {which === "grid" ? (
        <Plot
          label={t("next.exchanges")}
          unit="kWh"
          domain={[0, 24]}
          ticks={ticks}
          shades={offPeak(data.hours)}
          now={minute / 60}
          min={0.5}
          columns={data.hours.map((hour) => ({
            from: hour.hour,
            to: hour.hour + 1,
            faded: !hour.measured,
            parts: [
              { key: "bought", color: STACK.high, value: hour.import_kwh ?? 0 },
              { key: "sold", color: STACK.solar, value: -(hour.export_kwh ?? 0) },
            ],
          }))}
          stops={data.hours.map((hour) => hour.hour + 0.5)}
          read={(x) => {
            const hour = data.hours[Math.min(23, Math.floor(x))];
            return {
              title: `${wholeHour(hour.hour, language)} – ${wholeHour(hour.hour + 1, language)} · ${t(hour.measured ? "next.measured" : "next.planned")}`,
              rows: [
                { label: t("next.bought"), value: `${kwh(hour.import_kwh)} kWh`, color: STACK.high },
                ...(data.solar ? [{ label: t("next.sold"), value: `${kwh(hour.export_kwh)} kWh`, color: STACK.solar }] : []),
              ],
            };
          }}
        />
      ) : line ? (
        <Plot
          label={line.label}
          unit={line.unit}
          domain={[0, 24]}
          ticks={ticks}
          shades={offPeak(data.hours)}
          now={minute / 60}
          min={which === "battery" ? 100 : 0.5}
          lines={[{ ...line, right: false }]}
          stops={data.hours.map((hour) => hour.hour + 0.5)}
          read={(x) => hourReading(data, x, [line], language, t)}
        />
      ) : (
        <Message title={t("next.no_measure_day")} />
      )}
      <WithNow>{(now) => <Facts items={factsOf(now)} />}</WithNow>
      {closed && (
        <p className="nx-note">
          {data.measured_until === 0 ? t("next.all_planned") : data.measured_until === 24 ? t("next.all_measured") : t("next.day_basis", { time: wholeHour(data.measured_until ?? 0, language) })}
        </p>
      )}
      {which === "battery" && <WithNow>{(now) => (now?.batteries?.length ?? 0) > 1 && <BatteryList batteries={now?.batteries ?? []} />}</WithNow>}
      {which === "battery" && view && <BatteryPhases view={view} report={data} />}
      {which === "grid" && view && <PhasesCard view={view} />}
    </div>
  );
}

const SIDES: Record<Which, { key: keyof PeriodReport["balance"]; sign: 1 | -1; color: string; label: string }[]> = {
  sun: [{ key: "production_kwh", sign: 1, color: STACK.solar, label: "next.produced" }],
  home: [{ key: "consumption_kwh", sign: 1, color: COLORS.home, label: "next.consumption" }],
  battery: [
    { key: "charge_kwh", sign: 1, color: STACK.battery, label: "next.line.charge" },
    { key: "discharge_kwh", sign: -1, color: STACK.low, label: "next.line.discharge" },
  ],
  grid: [
    { key: "import_kwh", sign: 1, color: STACK.high, label: "next.bought" },
    { key: "export_kwh", sign: -1, color: STACK.solar, label: "next.sold" },
  ],
};

export function EnergyMonth({ which }: { which: Which }) {
  const { language, t } = useI18n();
  const { today } = useShell();
  const house = useHouse();
  const [start, setStart] = useState(() => periodStart("month", today));
  const series = useSeries();
  const { data, loading } = useApi<PeriodReport>(`api/history/period/month?start=${start}`, 5 * 60_000);
  const first = useFirstPeriod("month", start);
  const name = periodName("month", start, language);
  const size = Number(shiftDay(shiftPeriod("month", start, 1), -1).slice(8, 10));
  const sides = SIDES[which].filter((side) => side.key !== "export_kwh" || house.solar);
  const buckets = data?.buckets ?? [];
  const slot = (day: string) => Number(day.slice(8, 10)) - 1;
  const columns: Column[] = buckets.map((bucket) => ({
    from: slot(bucket.start),
    to: slot(bucket.start) + 1,
    parts: sides.map((side) => ({ key: side.key, color: side.color, value: side.sign * (bucket.balance[side.key] ?? 0) })),
  }));
  return (
    <div className="nx-consumption">
      <PeriodPicker period="month" shown={start} first={first} today={today} onChange={setStart} />
      {sides.length > 1 && (
        <div className="nx-keys">
          {sides.map((side) => (
            <SeriesKey key={side.key} id={side.key} name={t(side.label)} series={series}>
              <i style={{ background: side.color }} />
              {t(side.label)}
            </SeriesKey>
          ))}
        </div>
      )}
      {data ? (
        <>
          <Plot
            label={name}
            unit="kWh"
            domain={[0, size]}
            columns={columns}
            hidden={series.hidden}
            ticks={[1, 5, 10, 15, 20, 25, 30].filter((day) => day <= size).map((day) => ({ x: day - 0.5, label: String(day) }))}
            stops={columns.map((column) => column.from + 0.5)}
            read={(x) => {
              const bucket = buckets.find((item) => slot(item.start) === Math.floor(x));
              if (!bucket) return null;
              return {
                title: capitalized(longDate(bucket.start, language)),
                rows: sides.map((side) => {
                  const value = bucket.balance[side.key];
                  return { key: side.key, label: t(side.label), value: energyText(value), color: side.color };
                }),
              };
            }}
          />
          <Facts
            items={sides.map((side) => {
              const value = data.balance[side.key];
              return { label: t(side.label), value: energyText(value) };
            })}
          />
          <CoverageNote report={data} />
        </>
      ) : (
        <HistoryWait period="month" start={start} loading={loading} />
      )}
    </div>
  );
}
