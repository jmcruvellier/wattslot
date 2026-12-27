// Appareils : tous ceux de la maison, chacun avec son moment du jour, et sa fiche à droite
// (est-ce normal, cycles, mois, carnet, réglages). La liste vient des équipements déclarés.

import { useState } from "react";

import { deleteRequest, postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { clock, duration, kwh, longDate, percent, time } from "../plan/format";
import { capitalized } from "../plan/sky";
import type { HomeDevice } from "../home/types";
import { homeDay } from "../i18n/homeTime";
import {
  useApi,
  useDay,
  useNowMinute,
  type CycleRecord,
  type DeviceHistory,
  type DeviceSummary,
  type NoteKind,
  type Usual,
} from "./data";
import { DeviceEditor } from "./editors";
import { groups, kindOf, settingsOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { dayRows, power, type DayRow } from "./model";
import { usePanel, type Which } from "./panel";
import { EnergyMonth, EnergyToday } from "./PanelView";
import Plot from "./Plot";
import type { DeviceTab } from "./routes";
import { useShell } from "./shell";
import { Btn, Facts, Message, PeriodNav, Plain, Split, Tabs } from "./ui";

const FOLLOWED = 8; // au-delà, la liste des appareils suivis se déplie

export function DevicesScreen({ device, tab }: { device: string | null; tab: DeviceTab | null }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const shell = useShell();
  const { go } = usePanel();
  const minute = useNowMinute();
  const [mode, setMode] = useState<"today" | "month">("today");
  const [all, setAll] = useState(false);
  const { report } = useDay(shell.today);
  const rows = dayRows(report.data, shell.view, house, minute / 60, language, t);
  const summaries = shell.devices.data;
  const found = groups(house);
  const consumers = [...found.placed, ...found.followed];
  const costs = (summaries ?? []).filter((item) => consumers.some((one) => one.key === item.key)).map((item) => item.cost_eur);
  const total = costs.some((cost) => cost !== null) ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) : null;
  const alert = summaries?.find((item) => item.alert);
  const open = (key: string) => go({ view: "devices", device: key, tab: null });
  // Dans l'ordre de la journée ; ceux qui n'ont rien à faire aujourd'hui ensuite.
  const start = (key: string) => rows.find((row) => row.key === key)?.start ?? 99;
  const placed = [...found.placed].sort((a, b) => start(a.key) - start(b.key));
  // Sans fiche choisie, celle de l'appareil à regarder, sinon du premier.
  const chosen = device ?? alert?.key ?? placed[0]?.key ?? consumers[0]?.key ?? found.installation[0]?.key ?? null;
  const followed = all ? found.followed : found.followed.slice(0, FOLLOWED);
  return (
    <Split
      name="devices"
      detail={device !== null}
      onBack={() => go({ view: "devices", device: null, tab: null })}
      left={
        <div className="nx-devices">
          <Tabs
            label={t("next.nav.devices")}
            value={mode}
            onChange={setMode}
            tabs={[
              { key: "today", label: t("plan.tabs.today") },
              { key: "month", label: total === null ? t("next.days30") : t("next.days30_cost", { amount: money(total, { digits: 2 }) }) },
            ]}
          />
          {alert && (
            <Plain className="nx-banner" onClick={() => go({ view: "devices", device: alert.key, tab: "check" })}>
              <span>{t("next.alert.unusual", { device: alert.name })}</span>
              <b>{t("next.is_normal")}</b>
            </Plain>
          )}
          {mode === "month" ? (
            <MonthTable summaries={(summaries ?? []).filter((item) => consumers.some((one) => one.key === item.key))} chosen={chosen} onOpen={open} />
          ) : (
            <>
              <header className="nx-section-head">
                <h2>{t("next.nav.devices")}</h2>
                <Btn onClick={() => go({ view: "settings", page: "add" })}>
                  <Glyph name="plus" size={16} /> {t("next.add_device")}
                </Btn>
              </header>
              {house.ready && consumers.length === 0 && <Message title={t("next.no_device")} />}
              <div className="nx-cards">
                {placed.map((item) => (
                  <Card key={item.key} device={item} row={rows.find((row) => row.key === item.key)} current={item.key === chosen} summary={summaries?.find((one) => one.key === item.key)} onOpen={open} />
                ))}
              </div>
              {found.installation.length > 0 && (
                <>
                  <h2>{t("next.installation")}</h2>
                  <div className="nx-cards">
                    {found.installation.map((item) => (
                      <InstallationCard key={item.key} device={item} current={item.key === chosen} onOpen={open} />
                    ))}
                  </div>
                </>
              )}
              {found.followed.length > 0 && (
                <>
                  <h2>{t("next.followed")}</h2>
                  <ul className="nx-list nx-followed">
                    {followed.map((item) => {
                      const summary = summaries?.find((one) => one.key === item.key);
                      return (
                        <li key={item.key}>
                          <Plain aria-current={item.key === chosen} onClick={() => open(item.key)}>
                            <DeviceGlyph kind={kindOf(house, item.key)} size={24} />
                            <span>
                              <b>{item.name}</b>
                            </span>
                            <small>{summary?.energy_kwh == null ? "—" : t("next.kwh_30days", { kwh: kwh(summary.energy_kwh, 1) })}</small>
                          </Plain>
                        </li>
                      );
                    })}
                  </ul>
                  {found.followed.length > FOLLOWED && (
                    <Plain className="nx-link" onClick={() => setAll(!all)}>
                      {t(all ? "next.less" : "next.show_all", { count: found.followed.length })}
                    </Plain>
                  )}
                </>
              )}
            </>
          )}
        </div>
      }
      right={chosen ? <DeviceFile key={chosen} device={chosen} tab={device ? tab : null} row={rows.find((row) => row.key === chosen)} /> : <Message title={t(house.ready ? "next.no_device" : "next.loading")} />}
    />
  );
}

/** Ce que l'appareil fait aujourd'hui, en un mot et une heure. */
function moment(row: DayRow | undefined, language: Parameters<typeof clock>[1], t: (key: string, params?: Record<string, string | number>) => string) {
  if (!row || row.state === "none" || row.start === null) return { big: "—", state: t("next.row.none"), tone: "none" };
  const start = clock(row.start * 60, language);
  if (row.state === "running") return { big: t("next.ends_big", { time: clock((row.end ?? 0) * 60, language) }), state: t("next.row.running"), tone: "running" };
  return { big: start, state: t(`next.row.${row.state}`), tone: row.state };
}

function Card({ device, row, summary, current, onOpen }: { device: HomeDevice; row: DayRow | undefined; summary: DeviceSummary | undefined; current: boolean; onOpen: (key: string) => void }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { big, state, tone } = moment(row, language, t);
  return (
    <Plain className="nx-card" aria-current={current} onClick={() => onOpen(device.key)}>
      <span className="nx-card-icon">
        <DeviceGlyph kind={kindOf(house, device.key)} size={46} />
        {summary?.alert && <i title={t("next.alert.unusual", { device: device.name })}>!</i>}
      </span>
      <span>
        <b>{device.name}</b>
        <strong>{big}</strong>
        <small data-tone={tone}>{state}</small>
      </span>
    </Plain>
  );
}

function InstallationCard({ device, current, onOpen }: { device: HomeDevice; current: boolean; onOpen: (key: string) => void }) {
  const { t } = useI18n();
  const { view, devices } = useShell();
  const house = useHouse();
  const now = view?.now ?? null;
  const same = house.devices.filter((item) => item.kind === device.kind).length;
  let big = "—";
  let state = t("next.no_reading");
  // Plusieurs installations : chacune dit sa propre puissance, pas celle de l'ensemble.
  const own_w = devices.data?.find((item) => item.key === device.key)?.power_w ?? null;
  const produced = same === 1 ? (now?.production_w ?? own_w) : own_w;
  if (device.kind === "SolarInstallation" && produced !== null) {
    big = power(produced);
    state = t("next.right_now_lower");
  } else if (device.kind === "Battery") {
    const own = now?.batteries?.find((item) => item.key === device.key);
    const level = own?.soc_percent ?? (same === 1 ? now?.soc_percent : null) ?? null;
    const flow = own ? own.power_w : same === 1 ? (now?.battery_w ?? null) : null;
    if (level !== null) {
      big = `${percent(level)} %`;
      state =
        flow !== null && Math.abs(flow) > 30
          ? t(flow > 0 ? "next.state.charging" : "next.state.discharging", { power: power(flow) })
          : t(level >= 99.5 ? "next.state.full" : "next.state.idle");
    }
  } else if (device.kind === "GridConnection" && now?.grid_w != null) {
    big = power(now.grid_w);
    state = t(Math.abs(now.grid_w) < 20 ? "next.state.grid_idle" : now.grid_w > 0 ? "next.state.buying" : "next.state.selling");
  }
  return (
    <Plain className="nx-card" aria-current={current} onClick={() => onOpen(device.key)}>
      <span className="nx-card-icon">
        <DeviceGlyph kind={device.kind} size={46} />
      </span>
      <span>
        <b>{device.name}</b>
        <strong>{big}</strong>
        <small>{state}</small>
      </span>
    </Plain>
  );
}

function MonthTable({ summaries, chosen, onOpen }: { summaries: DeviceSummary[]; chosen: string | null; onOpen: (key: string) => void }) {
  const { t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const shown = [...summaries].sort((a, b) => (b.energy_kwh ?? -1) - (a.energy_kwh ?? -1));
  if (shown.length === 0) return <Message title={t("next.no_device_energy")} />;
  const most = Math.max(0.1, ...shown.map((item) => item.energy_kwh ?? 0));
  return (
    <>
      <ul className="nx-list nx-energy-list">
        {shown.map((item) => (
          <li key={item.key}>
            <Plain aria-current={item.key === chosen} onClick={() => onOpen(item.key)}>
              <DeviceGlyph kind={kindOf(house, item.key) ?? item.kind} size={26} />
              <span>
                <b>{item.name}</b>
                <i style={{ width: `${((item.energy_kwh ?? 0) / most) * 100}%` }} />
                <small>
                  {[
                    item.energy_kwh === null ? "—" : `${kwh(item.energy_kwh, 1)} kWh`,
                    item.cycles ? t(item.cycles === 1 ? "next.cycles_one" : "next.cycles_other", { count: item.cycles }) : null,
                    item.solar_percent !== null && house.solar ? t("next.solar_share", { percent: percent(item.solar_percent) }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <strong>{item.cost_eur === null ? "—" : money(item.cost_eur, { digits: 2 })}</strong>
            </Plain>
          </li>
        ))}
      </ul>
      <p className="nx-note">{t("next.devices_cost")}</p>
    </>
  );
}

// --------------------------------------------------------------------- Fiche

const WHICH: Record<string, Which> = { SolarInstallation: "sun", Battery: "battery", GridConnection: "grid" };

function DeviceFile({ device: key, tab, row }: { device: string; tab: DeviceTab | null; row: DayRow | undefined }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { go } = usePanel();
  const device = house.devices.find((item) => item.key === key);
  const { data, loading, reload } = useApi<DeviceHistory>(`api/history/devices/${encodeURIComponent(key)}`, 5 * 60_000);
  const which = device ? WHICH[device.kind] : undefined;
  const cyclic = settingsOf(house, key)?.behavior === "CycleBehavior" || (data?.cycles.length ?? 0) > 0;
  const tabs: { key: DeviceTab; label: string }[] = [
    ...(which ? [{ key: "today" as const, label: t("plan.tabs.today") }] : []),
    ...(!which && cyclic
      ? [
          { key: "check" as const, label: t("next.file.check") },
          { key: "cycles" as const, label: t("next.file.cycles") },
        ]
      : []),
    { key: "months", label: t("next.period.month") },
    { key: "notes", label: t("next.file.notes") },
    { key: "settings", label: t("next.nav.settings") },
  ];
  const shown = tabs.find((item) => item.key === tab)?.key ?? tabs[0].key;
  if (!device) return <Message title={t(house.ready ? "next.device_unknown" : "next.loading")} />;
  return (
    <div className="nx-file">
      <header className="nx-file-head">
        <DeviceGlyph kind={kindOf(house, key)} size={36} />
        <div>
          <h2>{device.name}</h2>
          <small>
            {row && row.when ? t("next.today_when", { when: row.when }) : which ? t("next.installation") : t("next.row.none")}
          </small>
        </div>
      </header>
      <Tabs label={device.name} value={shown} tabs={tabs} onChange={(next) => go({ view: "devices", device: key, tab: next })} />
      <div className="nx-tab-body">
        {shown === "settings" ? (
          <DeviceEditor key={key} device={key} />
        ) : shown === "today" && which ? (
          <EnergyToday which={which} />
        ) : shown === "months" && which && house.devices.filter((item) => item.kind === device.kind).length === 1 ? (
          <EnergyMonth which={which} />
        ) : !data ? (
          <Message title={t(loading ? "next.loading" : "next.unavailable")}>
            {!loading && <Btn onClick={reload}>{t("next.retry")}</Btn>}
          </Message>
        ) : shown === "check" ? (
          <CheckTab history={data} onChanged={reload} />
        ) : shown === "cycles" ? (
          <CyclesTab history={data} />
        ) : shown === "months" ? (
          <MonthsTab history={data} />
        ) : (
          <NotesTab history={data} language={language} onChanged={reload} />
        )}
      </div>
    </div>
  );
}

const QUARTER = 0.25;

/** Puissance d'un cycle, quart d'heure par quart d'heure, sur la plage de ses cycles d'avant. */
export function CycleChart({ cycle, usual }: { cycle: CycleRecord; usual: Usual | null }) {
  const { language, t } = useI18n();
  const steps = Math.max(cycle.watts.length, usual?.high_w.length ?? 0);
  const hours = steps * QUARTER;
  const point = (index: number) => (index + 0.5) * QUARTER;
  const every = hours > 6 ? 2 : hours > 2 ? 1 : 0.5;
  const ticks = Array.from({ length: Math.floor(hours / every) + 1 }, (_, i) => ({ x: i * every, label: i === 0 ? "0" : duration(Math.round(i * every * 60), language) }));
  const long = usual && Math.abs(usual.minutes - cycle.minutes) > 5;
  return (
    <>
      <div className="nx-keys">
        <span>
          <i style={{ background: "var(--nx-accent)" }} />
          {new Date(cycle.start).toLocaleDateString(language, { day: "numeric", month: "long" })}
        </span>
        {usual && (
          <span>
            <i className="nx-key-band" />
            {t("next.usual")}
          </span>
        )}
      </div>
      <Plot
        label={t("next.power_curve")}
        unit="W"
        domain={[0, hours]}
        min={100}
        ticks={ticks}
        band={usual ? usual.high_w.map((high, i) => ({ x: point(i), low: usual.low_w[i] ?? 0, high })) : undefined}
        lines={[
          {
            key: "cycle",
            label: t("next.power_curve"),
            color: "var(--nx-accent)",
            unit: "W",
            points: cycle.watts.map((watts, i) => ({ x: point(i), y: watts, measured: true })),
          },
        ]}
        marks={long ? [{ x: usual.minutes / 60, label: t("next.usual_length", { length: duration(usual.minutes, language) }) }] : []}
        stops={Array.from({ length: steps }, (_, i) => point(i))}
        read={(x) => {
          const i = Math.floor(x / QUARTER);
          return {
            title: t("next.after", { length: duration(i * 15, language) }),
            rows: [
              { label: t("next.this_cycle"), value: cycle.watts[i] === undefined ? "—" : `${kwh(cycle.watts[i], 0)} W`, color: "var(--nx-accent)" },
              ...(usual?.high_w[i] !== undefined ? [{ label: t("next.usual"), value: `${kwh(usual.low_w[i], 0)} – ${kwh(usual.high_w[i], 0)} W` }] : []),
            ],
          };
        }}
      />
    </>
  );
}

function CycleFacts({ cycle, usual }: { cycle: CycleRecord; usual: Usual | null }) {
  const { language, t } = useI18n();
  const usually = (value: string) => (usual ? t("next.usually", { value }) : undefined);
  return (
    <Facts
      items={[
        { label: t("next.duration"), value: duration(cycle.minutes, language), help: usual ? usually(duration(usual.minutes, language)) : undefined },
        { label: t("next.energy"), value: `${kwh(cycle.energy_kwh, 2)} kWh`, help: usual ? usually(`${kwh(usual.energy_kwh, 2)} kWh`) : undefined },
        { label: t("next.mean_power"), value: `${kwh(cycle.mean_w, 0)} W`, help: usual ? usually(`${kwh(usual.mean_w, 0)} W`) : undefined },
      ]}
    />
  );
}

/** Le cycle inhabituel à juger, ou le dernier : l'application compare, l'utilisateur décide. */
function CheckTab({ history, onChanged }: { history: DeviceHistory; onChanged: () => void }) {
  const { language, t } = useI18n();
  const { devices } = useShell();
  const { alert } = history;
  const cycle = alert?.cycle ?? history.cycles[0];
  const usual = alert?.usual ?? history.usual;
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [asking, setAsking] = useState<NoteKind | null>(null);
  const [text, setText] = useState("");
  if (!cycle) return <Message title={t("next.no_cycle_yet")} />;
  const judge = (kind: NoteKind, why: string) => {
    setState("busy");
    postJson(`api/history/devices/${encodeURIComponent(history.key)}/notes`, { kind, text: why, code: cycle.unusual, cycle_start: cycle.start }).then(
      () => {
        setState("idle");
        setAsking(null);
        setText("");
        onChanged();
        devices.reload();
      },
      () => setState("failed"),
    );
  };
  return (
    <div className="nx-check">
      {alert ? (
        <section className="nx-judge">
          <h3>
            {t(`next.unusual.${cycle.unusual ?? "duration"}`, {
              value: cycle.unusual === "duration" ? duration(cycle.minutes, language) : `${kwh(cycle.mean_w, 0)} W`,
              usual: cycle.unusual === "duration" ? duration(alert.usual.minutes, language) : `${kwh(alert.usual.mean_w, 0)} W`,
            })}
          </h3>
          <p>{t(`next.unusual_help.${cycle.unusual ?? "duration"}`)}</p>
          {asking ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                judge(asking, text.trim());
              }}
            >
              <label>
                {t(asking === "fault" ? "next.judge.what_fault" : "next.judge.why")}
                <input value={text} maxLength={500} autoFocus onChange={(event) => setText(event.target.value)} />
              </label>
              <div className="nx-judge-actions">
                <Btn type="submit" primary disabled={state === "busy"}>
                  {t("next.judge.save")}
                </Btn>
                <Btn onClick={() => setAsking(null)}>{t("next.cancel")}</Btn>
              </div>
            </form>
          ) : (
            <>
              {alert.seen?.text && (
                <p className="nx-judge-seen">
                  <span>
                    {t("next.judge.seen", {
                      date: new Date(`${alert.seen.day}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long" }),
                      text: alert.seen.text,
                    })}
                  </span>
                  <Btn primary disabled={state === "busy"} onClick={() => judge(alert.seen?.kind ?? "normal", alert.seen?.text ?? "")}>
                    {t("next.judge.same")}
                  </Btn>
                </p>
              )}
              <div className="nx-judge-actions">
                <Btn disabled={state === "busy"} onClick={() => setAsking("normal")}>
                  {t("next.judge.normal")}
                </Btn>
                <Btn disabled={state === "busy"} onClick={() => setAsking("fault")}>
                  {t("next.judge.fault")}
                </Btn>
                <Btn disabled={state === "busy"} onClick={() => judge("unknown", "")}>
                  {t("next.judge.unknown")}
                </Btn>
              </div>
            </>
          )}
          {state === "failed" && <p role="alert">{t("next.failed")}</p>}
        </section>
      ) : (
        <p className="nx-fine">
          <Glyph name="check" size={20} />
          {usual ? t("next.as_usual", { count: usual.cycles }) : t("next.not_enough_cycles")}
        </p>
      )}
      <CycleChart cycle={cycle} usual={usual} />
      <CycleFacts cycle={cycle} usual={usual} />
    </div>
  );
}

function CyclesTab({ history }: { history: DeviceHistory }) {
  const { language, t } = useI18n();
  const [index, setIndex] = useState(0);
  const { cycles, usual } = history;
  if (cycles.length === 0) return <Message title={t("next.no_cycle_yet")} />;
  const cycle = cycles[Math.min(index, cycles.length - 1)];
  const name = (item: CycleRecord) => `${capitalized(new Date(item.start).toLocaleDateString(language, { weekday: "short", day: "numeric", month: "short" }))}, ${time(item.start, language)}`;
  // Du plus ancien au plus récent, de gauche à droite.
  const shown = cycles.slice(0, 30).reverse();
  return (
    <div className="nx-cycles">
      <PeriodNav
        label={name(cycle)}
        previous={index < cycles.length - 1 ? () => setIndex(index + 1) : null}
        next={index > 0 ? () => setIndex(index - 1) : null}
        options={{ value: String(index), items: cycles.map((item, i) => ({ value: String(i), label: name(item) })), onChange: (value) => setIndex(Number(value)) }}
      />
      <CycleChart cycle={cycle} usual={usual} />
      <CycleFacts cycle={cycle} usual={usual} />
      {shown.length > 1 && (
        <>
          <h3>{t("next.cycle_lengths", { count: shown.length })}</h3>
          <Plot
            label={t("next.cycle_lengths", { count: shown.length })}
            unit="h"
            domain={[0, shown.length]}
            min={0.5}
            ticks={[
              { x: 0.5, label: new Date(shown[0].start).toLocaleDateString(language, { day: "numeric", month: "short" }) },
              { x: shown.length - 0.5, label: new Date(shown[shown.length - 1].start).toLocaleDateString(language, { day: "numeric", month: "short" }) },
            ]}
            columns={shown.map((item, i) => ({
              from: i,
              to: i + 1,
              parts: [{ key: "length", color: item.unusual ? "var(--nx-alert)" : "var(--nx-stack-battery)", value: item.minutes / 60 }],
            }))}
            stops={shown.map((_, i) => i + 0.5)}
            read={(x) => {
              const item = shown[Math.floor(x)];
              if (!item) return null;
              return {
                title: name(item),
                rows: [
                  { label: t("next.duration"), value: duration(item.minutes, language) },
                  { label: t("next.energy"), value: `${kwh(item.energy_kwh, 2)} kWh` },
                ],
              };
            }}
          />
        </>
      )}
    </div>
  );
}

function MonthsTab({ history }: { history: DeviceHistory }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const [span, setSpan] = useState<"days" | "months">("days");
  const items = span === "days" ? history.days : history.months;
  const name = (day: string, long = false) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(
      language,
      span === "days" ? { weekday: long ? "long" : undefined, day: "numeric", month: long ? "long" : "short" } : { month: long ? "long" : "short", year: long ? "numeric" : undefined },
    );
  const returned = items.some((item) => (item.returned_kwh ?? 0) > 0);
  const every = Math.max(1, Math.ceil(items.length / 6));
  const latest = [...history.months].reverse();
  return (
    <div className="nx-months">
      <Tabs
        label={t("next.period.month")}
        value={span}
        onChange={setSpan}
        tabs={[
          { key: "days", label: t("next.last_days") },
          { key: "months", label: t("next.by_month") },
        ]}
      />
      {items.every((item) => item.energy_kwh === null) ? (
        <Message title={t("next.no_measure_period")} />
      ) : (
        <Plot
          label={t("next.energy")}
          unit="kWh"
          domain={[0, items.length]}
          min={0.5}
          ticks={items.map((item, i) => ({ x: i + 0.5, label: name(item.start) })).filter((_, i) => i % every === 0)}
          columns={items.map((item, i) => ({
            from: i,
            to: i + 1,
            parts: [
              { key: "energy", color: "var(--nx-stack-battery)", value: item.energy_kwh ?? 0 },
              ...(returned ? [{ key: "returned", color: "var(--nx-stack-low)", value: -(item.returned_kwh ?? 0) }] : []),
            ],
          }))}
          stops={items.map((_, i) => i + 0.5)}
          read={(x) => {
            const item = items[Math.floor(x)];
            if (!item) return null;
            return {
              title: capitalized(name(item.start, true)),
              rows: [
                { label: t(returned ? "next.line.charge" : "next.energy"), value: item.energy_kwh === null ? "—" : `${kwh(item.energy_kwh, 1)} kWh` },
                ...(returned ? [{ label: t("next.line.discharge"), value: item.returned_kwh === null ? "—" : `${kwh(item.returned_kwh, 1)} kWh` }] : []),
                ...(item.cost_eur !== null ? [{ label: t("next.tab.cost"), value: money(item.cost_eur, { digits: 2 }) }] : []),
                ...(item.cycles !== null ? [{ label: t("next.file.cycles"), value: String(item.cycles) }] : []),
              ],
            };
          }}
        />
      )}
      {latest.length > 0 && (
        <table className="nx-table">
          <thead>
            <tr>
              <th scope="col">{t("next.period.month")}</th>
              <th scope="col">{t("next.energy")}</th>
              {history.cycles.length > 0 && <th scope="col">{t("next.file.cycles")}</th>}
              <th scope="col">{t("next.tab.cost")}</th>
            </tr>
          </thead>
          <tbody>
            {latest.slice(0, 12).map((item) => (
              <tr key={item.start}>
                <th scope="row">{capitalized(new Date(`${item.start}T12:00:00`).toLocaleDateString(language, { month: "long", year: "numeric" }))}</th>
                <td>{item.energy_kwh === null ? "—" : `${kwh(item.energy_kwh, 1)} kWh`}</td>
                {history.cycles.length > 0 && <td>{item.cycles ?? "—"}</td>}
                <td>{item.cost_eur === null ? "—" : money(item.cost_eur, { digits: 2 })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function NotesTab({ history, language, onChanged }: { history: DeviceHistory; language: Parameters<typeof longDate>[1]; onChanged: () => void }) {
  const { t } = useI18n();
  const today = homeDay();
  const [text, setText] = useState("");
  const [day, setDay] = useState(today);
  const [kind, setKind] = useState<"note" | "maintenance" | "fault">("note");
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const url = `api/history/devices/${encodeURIComponent(history.key)}/notes`;
  const act = (run: () => Promise<unknown>, done?: () => void) => {
    setState("busy");
    run().then(
      () => {
        setState("idle");
        done?.();
        onChanged();
      },
      () => setState("failed"),
    );
  };
  return (
    <div className="nx-notes">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) act(() => postJson(url, { kind, text: text.trim(), day }), () => setText(""));
        }}
      >
        <label>
          {t("next.notes.kind")}
          <select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
            {(["note", "maintenance", "fault"] as const).map((value) => (
              <option key={value} value={value}>
                {t(`next.notes.kinds.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("next.notes.day")}
          <input type="date" value={day} max={today} onChange={(event) => event.target.value && setDay(event.target.value)} />
        </label>
        <label className="nx-wide">
          {t("next.notes.text")}
          <input value={text} maxLength={500} placeholder={t("next.notes.example")} onChange={(event) => setText(event.target.value)} />
        </label>
        <Btn type="submit" primary disabled={state === "busy" || !text.trim()}>
          {t("next.notes.add")}
        </Btn>
      </form>
      {state === "failed" && <p role="alert">{t("next.failed")}</p>}
      {history.notes.length === 0 && <p className="nx-note">{t("next.notes.none")}</p>}
      <ul className="nx-list">
        {history.notes.map((note) => (
          <li key={note.id} className="nx-note-row">
            <span>
              <b>{t(`next.notes.kinds.${note.kind}`)}</b>
              {note.text && <span>{note.text}</span>}
              <small>{capitalized(longDate(note.day, language))}</small>
            </span>
            <Btn aria-label={t("next.notes.remove_label", { date: longDate(note.day, language) })} disabled={state === "busy"} onClick={() => act(() => deleteRequest(`${url}/${note.id}`))}>
              {t("next.notes.remove")}
            </Btn>
          </li>
        ))}
      </ul>
    </div>
  );
}
