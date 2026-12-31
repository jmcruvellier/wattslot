// Fiche d'un appareil ou d'une installation : aujourd'hui, est-ce normal, cycles, mois, carnet et
// réglages, selon ce qu'il est. Chaque valeur vient de ses propres capteurs ; ce qui n'est connu
// que pour l'ensemble des panneaux ou des batteries reste dans la fiche de l'ensemble.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import Help from "../common/Help";
import { deleteRequest, postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, hourOfDay, minuteOfDay, zoned } from "../i18n/homeTime";
import { clock, duration, kwh, longDate, percentText, power, sharePart, time, wholeHour } from "../plan/format";
import { capitalized } from "../plan/sky";
import { useFocus } from "./assistant/context";
import { GapKeys } from "./coverage";
import { useApi, useDay, useNowMinute, type CycleRecord, type DayReport, type DaySum, type DeviceHistory, type LatestAnswer, type LatestCycle, type NoteKind, type PowerPoint, type Usual } from "./data";
import { shortDay } from "./units";
import { DeviceEditor } from "./editors";
import { kindOf, settingsOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { ownPower, readingNote, type LiveNow } from "./instant";
import { WithNow } from "./WithNow";
import { groupKey, ownNow, partsOf, sourceOf, type Source } from "./installation";
import { COLORS, costOf, currentCycle, cycleShape, gapsOf, periodCells, powerRuns, powerSpeeds, speedColor, STACK, type DayRow } from "./model";
import { usePanel } from "./panel";
import { EnergyMonth, EnergyToday } from "./PanelView";
import Plot from "./Plot";
import { closedAlone, useRequests } from "./requests";
import { RoofTab } from "./RoofTab";
import type { DeviceTab } from "./routes";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";
import { useShell } from "./shell";
import Unsaved from "../ui/UnsavedForm";
import { PastEstimates } from "./UnmeteredViews";
import { Btn, Facts, FileFrame, Message, PeriodNav, Plain, Tabs } from "./ui";

const SOURCE_KINDS: Record<string, Source | undefined> = { SolarInstallation: "sun", Battery: "battery", GridConnection: "grid" };

/** Ce que comptent les capteurs de l'installation, au-dessus puis au-dessous de zéro. */
const OWN_SIDES: Record<Source, { label: string; color: string }[]> = {
  sun: [{ label: "next.produced", color: STACK.solar }],
  battery: [
    { label: "next.line.charge", color: STACK.battery },
    { label: "next.line.discharge", color: STACK.low },
  ],
  grid: [
    { label: "next.bought", color: STACK.high },
    { label: "next.sold", color: STACK.sent },
  ],
};

export function DeviceFile({ device: key, tab, at, row, state, aside = false }: { device: string; tab: DeviceTab | null; at?: { day: string; minute: number }; row: DayRow | undefined; state: string; aside?: boolean /* ouverte à côté d'un écran, qui reste affiché */ }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { devices } = useShell();
  const { go, open } = usePanel();
  const device = house.devices.find((item) => item.key === key);
  const { data, loading, reload } = useHistory(key, row?.state === "running" || row?.state === "waiting");
  if (!device) return <Message title={t(house.ready ? "next.device_unknown" : "next.loading")} />;
  const which = sourceOf(device);
  const alone = which !== null && partsOf(house, which).length === 1; // l'ensemble, c'est elle
  const cyclic = settingsOf(house, key)?.behavior === "CycleBehavior" || (data?.cycles.length ?? 0) > 0;
  const tabs: { key: DeviceTab; label: string }[] = [
    ...(which || !cyclic ? [{ key: "today" as const, label: t("plan.tabs.today") }] : []),
    ...(!which && cyclic
      ? [
          { key: "check" as const, label: t("next.file.check") },
          { key: "cycles" as const, label: t("next.file.cycles") },
        ]
      : []),
    { key: "months", label: t("next.period.month") },
    { key: "notes", label: t("next.file.notes") },
    // Panneaux : leur place sur le toit ; leurs réglages sont avec ceux de la maison.
    which === "sun" ? { key: "roof", label: t("roof.tab") } : { key: "settings", label: t("next.nav.settings") },
  ];
  const shown = tabs.find((item) => item.key === tab)?.key ?? tabs[0].key;
  // Arrêté sans que sa fin soit établie : ni « en cours jusqu'à… », ni terminé.
  const stopped = data?.latest?.state === "pending" && data.latest.end ? t("next.cycle_stopped", { time: time(data.latest.end, language) }) : null;
  const when = stopped ?? (row?.state !== "none" ? row?.when : null);
  const said = (now: LiveNow | null) => {
    if (which) {
      const { value, state: doing } = ownNow(device, house, now, devices, language, t);
      return [value, doing].filter(Boolean).join(", ");
    }
    const draws = ownPower(now, key);
    return [when ? t("next.today_when", { when }) : state, draws !== null && t("next.instant.draws", { power: power(draws) }), above && t("next.upstream.file", { device: above })].filter(Boolean).join(" · ");
  };
  // Branché derrière un autre : sa consommation est déjà dans la sienne.
  const summary = devices.data?.find((item) => item.key === key);
  const above = house.devices.find((item) => item.key === summary?.parent)?.name;
  const wait = (
    <Message title={t(loading ? "next.loading" : "next.unavailable")}>{!loading && <Btn onClick={reload}>{t("next.retry")}</Btn>}</Message>
  );
  const content = () => {
    if (shown === "settings") return <DeviceEditor key={key} device={key} />;
    if (shown === "roof") return <RoofTab key={key} device={device} />;
    if (alone && which && shown === "today") return <EnergyToday which={which} />;
    if (alone && which && shown === "months") return <EnergyMonth which={which} />;
    if (!data) return wait;
    if (shown === "today") return <OwnToday history={data} which={which} />;
    if (shown === "check") return <CheckTab history={data} end={row?.state === "running" ? row.end : null} due={row?.over?.due ?? null} onChanged={reload} />;
    if (shown === "cycles") return <CyclesTab key={at && `${at.day} ${at.minute}`} at={at} history={data} end={row?.state === "running" ? row.end : null} due={row?.over?.due ?? null} />;
    if (shown === "months") return <MonthsTab history={data} />;
    return <NotesTab history={data} language={language} onChanged={reload} />;
  };
  return (
    <FileFrame
      icon={<DeviceGlyph kind={kindOf(house, key)} size={36} />}
      title={device.name}
      state={<WithNow>{(now) => said(now)}</WithNow>}
      up={which && !alone ? { label: t(`next.all_${which}`), onClick: () => (aside ? open({ kind: "energy", which }) : go({ view: "devices", device: groupKey(which), tab: null })) } : undefined}
      tabs={tabs}
      value={shown}
      onChange={(next) => (aside ? open({ kind: "device", device: key, tab: next }) : go({ view: "devices", device: key, tab: next }))}
    >
      <PastEstimates device={key} />
      {summary?.unchanged_since && <p className="nx-note nx-unchanged">{t("next.upstream.unchanged_file", { date: shortDay(summary.unchanged_since, language) })}</p>}
      {content()}
    </FileFrame>
  );
}

/** L'historique d'un appareil. Son cycle en cours est relu seul, chaque minute ; le reste, quand ce
 * cycle a rejoint l'historique. */
function useHistory(key: string, active: boolean) {
  const url = `api/history/devices/${encodeURIComponent(key)}`;
  const { data, loading, reload } = useApi<DeviceHistory>(url, 5 * 60_000);
  const { data: live } = useApi<LatestAnswer>(data && (active || data.latest) ? `${url}/latest` : null, 60_000);
  const [last, setLast] = useState<LatestCycle | null>(null);
  // Fini, mais l'historique affiché ne l'a pas encore : le dernier état reste à l'écran d'ici là.
  const behind = live?.last_start != null && data !== undefined && data.cycles[0]?.start !== live.last_start && !data.cycles.some((item) => item.start === live.last_start);
  const missing = behind ? live.last_start : null;
  useEffect(() => {
    if (missing !== null) reload();
  }, [missing, reload]);
  if (live?.latest && live.latest !== last) setLast(live.latest);
  const latest = live === undefined ? data?.latest : (live.latest ?? (behind ? last : null));
  return { data: data && { ...data, latest: latest ?? null, power: live?.power?.length ? live.power : data.power }, loading, reload };
}

/** Aujourd'hui, heure par heure, d'après les seuls capteurs de l'équipement. */
function OwnToday({ history, which }: { history: DeviceHistory; which: Source | null }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { devices, today: day } = useShell();
  const own = useDay(which ? null : day).report.data?.devices.find((item) => item.key === history.key);
  const minute = useNowMinute();
  const hours = history.today ?? [];
  const curve = history.power ?? [];
  const series = useSeries();
  const sides = which ? OWN_SIDES[which] : [{ label: "next.consumption", color: COLORS.home }];
  const at = (hour: number) => hours.find((item) => item.hour === hour);
  const total = (pick: "energy_kwh" | "returned_kwh") => {
    const known = hours.map((item) => item[pick]).filter((value): value is number => value !== null);
    return known.length > 0 ? known.reduce((all, value) => all + value, 0) : null;
  };
  const energy = (value: number | null | undefined, digits?: 1) => (value == null ? "—" : `${kwh(value, digits)} kWh`);
  const back = which === "battery" || (which === "grid" && total("returned_kwh") !== null);
  const known = hours.some((item) => item.energy_kwh !== null || item.returned_kwh !== null);
  const levels = hours.filter((item) => item.soc_percent !== null);
  const device = house.devices.find((item) => item.key === history.key);
  const last = hours.at(-1)?.hour;
  const ticks = [0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }));
  const factsOf = (live: LiveNow | null) => {
    const now = which && device ? ownNow(device, house, live, devices, language, t) : null;
    const summary = devices.data?.find((item) => item.key === history.key);
    const [since, until] = which === "sun" ? [summary?.power_from, summary?.power_until] : [live?.since, live?.until];
    const battery = live?.batteries?.find((item) => item.key === history.key);
    const reading = live?.instant?.devices?.[history.key]?.reading ?? (which ? live?.instant?.readings?.[which] : undefined);
    const draws = ownPower(live, history.key);
    // Compteur peut-être figé : son zéro n'est pas une consommation nulle.
    const still = !which && total("energy_kwh") === 0 && summary?.unchanged_since;
    return [
      now && { label: t("next.right_now"), value: now.value ?? "—", help: now.value === null || which === "battery" ? now.state : live?.instant ? readingNote(reading, language, t) : since && until ? t("next.mean_of", { start: time(since, language), end: time(until, language) }) : undefined },
      !which && draws !== null && { label: t("next.right_now"), value: power(draws) },
      battery !== undefined && { label: t("next.stored"), value: energy(battery.stored_kwh, 1) },
      ...(back
        ? sides.map((side, index) => ({ label: t(side.label), value: energy(total(index === 0 ? "energy_kwh" : "returned_kwh"), 1) }))
        : [{ label: t(which === "sun" ? "next.produced_so_far" : which ? "next.bought" : "next.consumed_so_far"), value: still ? "—" : energy(total("energy_kwh")), help: still ? t("next.upstream.unknown") : last !== undefined ? t("next.until", { time: wholeHour(last + 1, language) }) : undefined }]),
      own?.exceeded ? { label: t("next.upstream.undetailed"), value: "—", help: t("next.upstream.exceeded") } : null,
      own?.undetailed_kwh != null && own.undetailed_kwh >= 0.005 ? { label: t("next.upstream.undetailed"), value: energy(own.undetailed_kwh), help: t("next.upstream.undetailed_help") } : null,
    ];
  };
  const stops = Array.from({ length: 24 }, (_, hour) => hour + 0.5);
  // Dernier niveau reçu, à son heure : les heures closes seules s'arrêtaient jusqu'à une heure avant.
  const latest = (live: LiveNow | null) => {
    const instant = live?.instant;
    const level = instant?.batteries?.find((item) => item.key === history.key)?.soc_percent;
    const x = instant?.heard_at && homeDay(new Date(instant.heard_at)) === homeDay() ? hourOfDay(new Date(instant.heard_at)) : null;
    const end = (levels.at(-1)?.hour ?? -2) + 1;
    return level == null || x === null || x <= end || x - end > 2 ? [] : [{ x, y: level, measured: true }];
  };
  const title = (hour: number) => `${wholeHour(hour, language)} – ${wholeHour(hour + 1, language)}`;
  return (
    <div className="nx-consumption">
      {levels.length > 0 && (
        <>
          <h3>{t("next.battery_percent")}</h3>
          <WithNow>
            {(live) => (
              <Plot
                label={t("next.battery_percent")}
                unit="%"
                domain={[0, 24]}
                min={100}
                ticks={ticks}
                now={minute / 60}
                lines={[{ key: "soc", label: t("next.battery_percent"), color: COLORS.battery, unit: "%", points: [...levels.map((item) => ({ x: item.hour + 1, y: item.soc_percent, measured: true })), ...latest(live)] }]}
                stops={stops}
                read={(x) => {
                  const hour = Math.min(23, Math.floor(x));
                  const level = at(hour)?.soc_percent ?? latest(live).find((point) => Math.floor(point.x) === hour)?.y;
                  return { title: title(hour), rows: [{ label: t("next.battery"), value: level == null ? "—" : percentText(level), color: COLORS.battery }] };
                }}
              />
            )}
          </WithNow>
        </>
      )}
      <h3>{t(curve.length > 0 ? "next.day_power" : "next.own_hours")}</h3>
      {back && (
        <div className="nx-keys">
          {sides.map((side, i) => (
            <SeriesKey key={side.label} id={SIDE_KEYS[i]} name={t(side.label)} series={series}>
              <i style={{ background: side.color }} />
              {t(side.label)}
            </SeriesKey>
          ))}
        </div>
      )}
      {curve.length > 0 ? (
        <DayPower points={curve} ticks={ticks} now={minute / 60} />
      ) : known ? (
        <Plot
          label={t("next.own_hours")}
          unit="kWh"
          domain={[0, 24]}
          min={0.1}
          hidden={series.hidden}
          ticks={ticks}
          now={minute / 60}
          columns={hours.map((item) => ({
            from: item.hour,
            to: item.hour + 1,
            parts: [
              { key: "energy", color: sides[0].color, value: item.energy_kwh ?? 0 },
              ...(back ? [{ key: "returned", color: sides[1].color, value: -(item.returned_kwh ?? 0), apart: which === "grid" }] : []),
            ],
          }))}
          stops={stops}
          read={(x) => {
            const hour = Math.min(23, Math.floor(x));
            const item = at(hour);
            if (!item) return { title: title(hour), rows: [{ label: t(hour + 1 > minute / 60 ? "next.to_come" : "next.gap_missing"), value: "" }] };
            return {
              title: title(hour),
              rows: [
                { key: "energy", label: t(sides[0].label), value: energy(item.energy_kwh), color: sides[0].color },
                ...(back ? [{ key: "returned", label: t(sides[1].label), value: energy(item.returned_kwh), color: sides[1].color }] : []),
              ],
            };
          }}
        />
      ) : (
        <Message title={t("next.no_measure_day")} />
      )}
      <WithNow>{(live) => <Facts items={factsOf(live)} />}</WithNow>
      {which && <p className="nx-note">{t(`next.only_whole_${which}`)}</p>}
    </div>
  );
}

/** Puissance du jour d'une marche continue, d'une couleur par vitesse, comme sur la frise. */
function DayPower({ points, ticks, now }: { points: PowerPoint[]; ticks: { x: number; label: string }[]; now: number }) {
  const { language, t } = useI18n();
  const color = (point: PowerPoint) => speedColor(point.speed) ?? "var(--text-dim)";
  const speeds = powerSpeeds(points);
  const plain = speeds.length === 0; // une seule vitesse, ou à l'arrêt depuis minuit
  return (
    <>
      {!plain && (
        <div className="nx-keys">
          {speeds.map((point) => (
            <span key={point.speed}>
              <i style={{ background: color(point) }} />
              {point.mode}
            </span>
          ))}
        </div>
      )}
      <Plot
        label={t("next.day_power")}
        unit="W"
        domain={[0, 24]}
        min={100}
        ticks={ticks}
        now={now}
        lines={powerRuns(points).map((run) => ({
          key: String(run.from),
          label: run.point.mode ?? t("next.consumption"),
          color: plain ? COLORS.home : color(run.point),
          unit: "W",
          points: run.points,
        }))}
        stops={points.map((point) => point.hour)}
        read={(x) => {
          const point = points.find((item) => item.hour === x);
          return point ? { title: clock(point.hour * 60, language), rows: [{ label: point.mode ?? t("next.consumption"), value: `${kwh(point.watts, 0)} W`, color: plain ? COLORS.home : color(point) }] } : null;
        }}
      />
    </>
  );
}

const QUARTER = 0.25;

const CYCLE_COLORS = 5;
const SIDE_KEYS = ["energy", "returned"];
/** Couleur d'un cycle parmi ceux de sa journée : elle suit son rang, pas le choix. */
const cycleColor = (index: number) => `var(--nx-cycle-${(index % CYCLE_COLORS) + 1})`;

/** Un cycle en marche finit sur la puissance du moment, relue avec celle de l'en-tête. */
function CycleChart({ device, ...props }: { device: string; cycles: CycleRecord[]; chosen: CycleRecord; usual: Usual | null }) {
  if (!props.cycles.some((item) => item.current === "running")) return <CyclePlot {...props} live={null} />;
  return <WithNow>{(now) => <CyclePlot {...props} live={ownPower(now, device)} />}</WithNow>;
}

/** Puissance d'un cycle, quart d'heure par quart d'heure, sur la plage de ses cycles d'avant. Les
 * cycles d'une même journée se superposent, chacun depuis son départ. Un cycle reconstitué n'a pas
 * de courbe : la plage habituelle reste seule, et sa durée approchée n'étire pas l'axe. */
function CyclePlot({ cycles: all, chosen, usual, live }: { cycles: CycleRecord[]; chosen: CycleRecord; usual: Usual | null; live: number | null }) {
  const { language, t } = useI18n();
  const several = all.length > 1;
  const series = useSeries();
  const cycles = all.filter((item) => !item.hourly);
  const rank = (index: number) => all.indexOf(cycles[index]);
  const name = (index: number) => (several ? t("next.cycle_n", { n: rank(index) + 1 }) : t("next.this_cycle"));
  const steps = Math.max(0, ...cycles.map((item) => item.watts.length), usual?.high_w.length ?? 0);
  if (steps === 0)
    return (
      <div className="nx-plot nx-plot-empty">
        <p>{t("next.no_usual_profile")}</p>
      </div>
    );
  const hours = Math.max(steps * QUARTER, ...cycles.map((item) => item.minutes / 60)) + QUARTER;
  const lines = cycles.map((item, i) => ({
    key: item.start,
    label: name(i),
    color: several ? cycleColor(rank(i)) : "var(--nx-accent)",
    unit: "W",
    points: cycleShape(item, usual, live).points,
    weight: !several ? undefined : item === chosen ? ("strong" as const) : ("light" as const),
  }));
  const point = (index: number) => (index + 0.5) * QUARTER;
  const every = hours > 6 ? 2 : hours > 2 ? 1 : 0.5;
  const ticks = Array.from({ length: Math.floor(hours / every) + 1 }, (_, i) => ({ x: i * every, label: i === 0 ? "0" : duration(Math.round(i * every * 60), language) }));
  const current = cycles.find((item) => item.current);
  const direct = current?.current === "running" && live !== null ? { key: current.start, x: current.minutes / 60, y: live, label: power(live) } : undefined;
  const long = usual !== null && (chosen.hourly || cycles.some((item) => Math.abs(usual.minutes - item.minutes) > 5));
  return (
    <>
      <div className="nx-keys">
        {lines.map((line) => {
          const text = several ? line.label : new Date(chosen.start).toLocaleDateString(language, zoned({ day: "numeric", month: "long" }));
          return (
            <SeriesKey key={line.key} id={line.key} name={text} series={series} alone={lines.length === 1 && !usual}>
              <i style={{ background: line.color }} />
              {text}
            </SeriesKey>
          );
        })}
        {usual && (
          <SeriesKey id="usual" name={t("next.usual")} series={series} alone={lines.length === 0}>
            <i className="nx-key-band" />
            {t("next.usual")}
          </SeriesKey>
        )}
      </div>
      <Plot
        label={t("next.power_curve")}
        unit="W"
        domain={[-QUARTER, hours]}
        min={100}
        tight={cycles.length > 1}
        ticks={ticks}
        hidden={series.hidden}
        band={usual ? cycleShape(cycles[0] ?? chosen, usual).band : undefined}
        // La courbe choisie est dessinée en dernier, par-dessus les autres.
        lines={[...lines.filter((line) => line.weight !== "strong"), ...lines.filter((line) => line.weight === "strong")]}
        marks={[
          // Dernière mesure d'un cycle en cours : rien n'est tracé au-delà.
          ...(current ? [{ key: current.start, x: current.minutes / 60, label: duration(current.minutes, language) }] : []),
          ...(long ? [{ key: "usual", x: usual.minutes / 60, label: t("next.usual_length", { length: duration(usual.minutes, language) }) }] : []),
        ]}
        live={direct}
        stops={Array.from({ length: steps }, (_, i) => point(i))}
        read={(x) => {
          const i = Math.floor(x / QUARTER);
          return {
            title: t("next.after", { length: duration(i * 15, language) }),
            rows: [
              ...cycles.map((item, n) => ({ key: item.start, label: name(n), value: item.watts[i] === undefined ? "—" : `${kwh(item.watts[i], 0)} W`, color: lines[n].color })),
              // Quart d'heure entamé : sa moyenne n'est pas la puissance au bout de la courbe.
              ...(direct && i === (current?.watts.length ?? 0) - 1 ? [{ key: direct.key, label: t("next.right_now"), value: direct.label }] : []),
              ...(usual?.high_w[i] !== undefined ? [{ key: "usual", label: t("next.usual"), value: `${kwh(usual.low_w[i], 0)} – ${kwh(usual.high_w[i], 0)} W` }] : []),
            ],
          };
        }}
      />
    </>
  );
}

/** Durée d'un cycle ; connue à l'heure près, elle est dite approchée. */
const lasting = (cycle: CycleRecord, language: Parameters<typeof duration>[1], t: ReturnType<typeof useI18n>["t"]) => {
  const length = duration(cycle.minutes, language);
  return cycle.hourly ? t("next.about", { value: length }) : length;
};

function CycleFacts({ cycle, usual }: { cycle: CycleRecord; usual: Usual | null }) {
  const { language, t } = useI18n();
  const usually = (value: string) => (usual ? t("next.usually", { value }) : undefined);
  const whole = (value: string) => t("next.cycle_now_whole", { value });
  if (cycle.current)
    return (
      <Facts
        items={[
          { label: t("next.cycle_now_elapsed"), value: duration(cycle.minutes, language), help: usual ? whole(duration(usual.minutes, language)) : undefined },
          { label: t("next.cycle_now_energy"), value: `${kwh(cycle.energy_kwh, 2)} kWh`, help: usual ? whole(`${kwh(usual.energy_kwh, 2)} kWh`) : undefined },
          { label: t("next.cycle_now_mean"), value: `${kwh(cycle.mean_w, 0)} W`, help: usual ? usually(`${kwh(usual.mean_w, 0)} W`) : undefined },
        ]}
      />
    );
  return (
    <Facts
      items={[
        { label: t("next.duration"), value: lasting(cycle, language, t), help: usual ? usually(duration(usual.minutes, language)) : undefined },
        { label: t("next.energy"), value: `${kwh(cycle.energy_kwh, 2)} kWh`, help: usual ? usually(`${kwh(usual.energy_kwh, 2)} kWh`) : undefined },
        { label: t("next.mean_power"), value: cycle.hourly ? "—" : `${kwh(cycle.mean_w, 0)} W`, help: usual ? usually(`${kwh(usual.mean_w, 0)} W`) : undefined },
      ]}
    />
  );
}

/** Ce qu'on sait du cycle en cours : ni « semblable aux précédents », ni inhabituel avant sa fin. */
function CurrentLine({ latest, end, due }: { latest: LatestCycle; end: number | null; due: number | null }) {
  const { language, t } = useI18n();
  const cut = latest.unheard_since ? t("next.cycle_now_cut", { time: time(latest.unheard_since, language) }) : null;
  const text =
    latest.state === "pending"
      ? t("next.cycle_now_stopped", { time: latest.end ? time(latest.end, language) : "—" })
      : end !== null
        ? t("next.cycle_now_until", { time: clock(end * 60, language) })
        : due !== null
          ? t("next.cycle_now_over", { time: clock(due * 60, language) })
          : t("next.cycle_now");
  return (
    <p className="nx-fine nx-cycle-state nx-latest" role="status">
      <Glyph name={cut || latest.state === "pending" ? "info" : "run"} size={18} />
      <span>
        <b>{text}</b>
        {cut && `, ${cut}`}
      </span>
    </p>
  );
}

/** Le tout dernier cycle, quand l'historique ne l'a pas encore : sans cette ligne, le précédent
 * passerait pour le dernier. */
function LatestLine({ latest }: { latest: LatestCycle | null | undefined }) {
  const { language, t } = useI18n();
  if (!latest) return null;
  const date = new Date(`${latest.day}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long" });
  const values = [
    latest.start && latest.end && `${time(latest.start, language)} – ${time(latest.end, language)}`,
    latest.minutes !== null && duration(latest.minutes, language),
    latest.energy_kwh !== null && `${kwh(latest.energy_kwh, 2)} kWh`,
  ].filter(Boolean);
  return (
    <p className="nx-fine nx-cycle-state nx-latest" role="status">
      <Glyph name={latest.state === "running" ? "run" : "info"} size={18} />
      <span>
        <b>{latest.state === "pending" ? t("next.cycle_waiting", { date }) : latest.start ? t("next.cycle_running_since", { date, time: time(latest.start, language) }) : t("next.cycle_running", { date })}</b>{" "}
        {values.length > 0 && t("next.cycle_provisional", { values: values.join(", ") })}
      </span>
    </p>
  );
}

/** Rien dans l'historique : le cycle attendu, s'il y en a un, se dit quand même. */
function NoCycle({ latest }: { latest: LatestCycle | null | undefined }) {
  const { t } = useI18n();
  return (
    <>
      <LatestLine latest={latest} />
      <Message title={t("next.no_cycle_yet")} />
    </>
  );
}

/** Le cycle inhabituel à juger, ou le dernier : l'application compare, l'utilisateur décide. */
function CheckTab({ history, end, due, onChanged }: { history: DeviceHistory; end: number | null; due: number | null; onChanged: () => void }) {
  const { language, t } = useI18n();
  const { devices } = useShell();
  const now = currentCycle(history.latest);
  // En marche, son cycle d'abord ; celui à juger reste à un clic.
  const [judging, setJudging] = useState(false);
  const alert = now && !judging ? null : history.alert;
  const running = now !== null && alert === null ? now : null;
  // Un cycle connu à l'heure près ne se compare pas aux autres.
  const cycle = running ?? alert?.cycle ?? history.cycles.find((item) => !item.hourly) ?? history.cycles[0];
  useFocus(history.key, running ? undefined : cycle?.start);
  const usual = alert?.usual ?? history.usual;
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [asking, setAsking] = useState<NoteKind | null>(null);
  const [text, setText] = useState("");
  if (!cycle) return <NoCycle latest={history.latest} />;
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
      {running && history.latest ? <CurrentLine latest={history.latest} end={end} due={due} /> : <LatestLine latest={history.latest} />}
      {running && history.alert && (
        <p className="nx-fine nx-cycle-state" data-alert>
          <Glyph name="alert" size={18} />
          <Plain className="nx-link" onClick={() => setJudging(true)}>
            {t("next.cycle_to_check", { date: new Date(history.alert.cycle.start).toLocaleDateString(language, zoned({ day: "numeric", month: "long" })) })}
          </Plain>
        </p>
      )}
      {history.latest && !running && !alert && (
        <h3>{t("next.cycle_last", { date: new Date(cycle.start).toLocaleDateString(language, zoned({ day: "numeric", month: "long" })) })}</h3>
      )}
      {alert ? (
        <section className="nx-judge">
          <h3>
            <Glyph name="alert" size={20} />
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
      ) : running ? null : cycle.unusual && usual ? (
        <>
          {/* Durée seule, ou déjà jugé : dit, sans rien demander. */}
          <p className="nx-fine">
            <Glyph name="info" size={20} />
            {t(`next.unusual.${cycle.unusual}`, {
              value: cycle.unusual === "duration" ? duration(cycle.minutes, language) : `${kwh(cycle.mean_w, 0)} W`,
              usual: cycle.unusual === "duration" ? duration(usual.minutes, language) : `${kwh(usual.mean_w, 0)} W`,
            })}
          </p>
          {cycle.unusual === "duration" && <p className="nx-note">{t("next.unusual_help.duration")}</p>}
        </>
      ) : (
        <p className="nx-fine">
          <Glyph name="check" size={20} />
          {cycle.hourly ? t("next.cycle_hourly") : usual ? t("next.as_usual", { count: usual.cycles }) : t("next.not_enough_cycles")}
        </p>
      )}
      {!cycle.hourly && <CycleChart device={history.key} cycles={[cycle]} chosen={cycle} usual={usual} />}
      <CycleFacts cycle={cycle} usual={usual} />
      {(cycle.split || cycle.uncertain) && <p className="nx-note">{t(cycle.split ? "next.cycle_split" : "next.cycle_uncertain")}</p>}
    </div>
  );
}

/** Les cycles d'une même journée, ligne par ligne ; une ligne choisit sa courbe. */
function CycleTable({ device, cycles, chosen, usual, onChoose }: { device: string; cycles: CycleRecord[]; chosen: CycleRecord; usual: Usual | null; onChoose: (cycle: CycleRecord) => void }) {
  const { language, t } = useI18n();
  const day = homeDay(new Date(cycles[0].start));
  const { data } = useApi<DayReport>(`api/history/day/${day}?lang=${language}`, 5 * 60_000);
  // Un cycle en cours a sa ligne, pas sa part du total : ses valeurs changent encore.
  const over = cycles.filter((item) => !item.current);
  const energy = over.reduce((sum, item) => sum + item.energy_kwh, 0);
  // Le reste du compteur ce jour-là, s'il compte les mêmes cycles et qu'aucun ne déborde sur le
  // lendemain : sinon il n'est pas connu, et rien n'est écrit.
  const total = data?.day === day ? data.devices?.find((item) => item.key === device) : undefined;
  const whole = over.length === cycles.length && cycles.every((item) => homeDay(new Date(item.end)) === day);
  const outside = whole && total?.cycles === cycles.length && total.energy_kwh != null ? total.energy_kwh - energy : 0;
  const flag = (item: CycleRecord) => (item.unusual ? t(`next.cycle_flag.${item.unusual}`) : item.uncertain ? t("next.cycle_doubt") : null);
  return (
    <div className="nx-day-cycles">
      <table className="nx-table">
        <thead>
          <tr>
            <th scope="col">{t("next.cycle")}</th>
            <th scope="col">{t("next.cycle_start")}</th>
            <th scope="col">{t("next.duration")}</th>
            <th scope="col">{t("next.energy")}</th>
            <th scope="col">{t("next.cycle_power")}</th>
          </tr>
        </thead>
        <tbody>
          {cycles.map((item, i) => (
            <tr key={item.start} data-chosen={item === chosen || undefined} onClick={() => onChoose(item)}>
              <th scope="row">
                <button type="button" aria-pressed={item === chosen}>
                  <i data-hollow={item.hourly || undefined} style={{ color: cycleColor(i) }} />
                  {t("next.cycle_n", { n: i + 1 })}
                  {flag(item) && (
                    <span className="nx-cycle-flag" title={flag(item) ?? undefined}>
                      <Glyph name="alert" size={16} />
                      <span className="nx-sr">{flag(item)}</span>
                    </span>
                  )}
                  {item.current && (
                    <span className="nx-cycle-flag" data-current title={t(item.current === "running" ? "next.cycle_now" : "next.row.waiting")}>
                      <Glyph name={item.current === "running" ? "run" : "info"} size={16} />
                      <span className="nx-sr">{t(item.current === "running" ? "next.cycle_now" : "next.row.waiting")}</span>
                    </span>
                  )}
                </button>
              </th>
              <td>{time(item.start, language)}</td>
              <td data-alert={item.unusual === "duration" || undefined}>{lasting(item, language, t)}</td>
              <td>{kwh(item.energy_kwh, 2)} kWh</td>
              <td data-alert={item.unusual?.startsWith("power") || undefined}>{item.hourly ? "—" : `${kwh(item.mean_w, 0)} W`}</td>
            </tr>
          ))}
          {usual && (
            <tr className="nx-usual-row">
              <th scope="row">{t("next.usual")}</th>
              <td>—</td>
              <td>{duration(usual.minutes, language)}</td>
              <td>{kwh(usual.energy_kwh, 2)} kWh</td>
              <td>{kwh(usual.mean_w, 0)} W</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="nx-day-sum">
        {over.length > 1 && <span>{t("next.day_cycles", { count: over.length, energy: `${kwh(energy, 2)} kWh` })}</span>}
        {outside >= 0.005 && <span>{t("next.day_outside", { energy: `${kwh(outside, 2)} kWh` })}</span>}
      </p>
    </div>
  );
}

const CYCLES_SHOWN = 30;

/** Demandes closes qu'aucun cycle mesuré ne montre : sans elles, rien ne dirait plus qu'elles ont
 * existé. Celles qui ont donné un cycle sont dans la liste des cycles, et là seulement. */
function LastRequests({ history }: { history: DeviceHistory }) {
  const { language, t } = useI18n();
  const { requests } = useRequests();
  const starts = [...history.cycles.map((item) => item.start), ...(history.latest?.start ? [history.latest.start] : [])];
  const alone = closedAlone(requests ?? [], history.key, starts, homeDay);
  if (alone.length === 0) return null;
  return (
    <section className="nx-last-requests">
      <h3>{t("requests.recent")}</h3>
      <ul>
        {alone.map((item) => (
          <li key={item.id}>
            <span>
              {new Date(item.closed_at ?? item.created_at).toLocaleDateString(language, zoned({ day: "numeric", month: "short" }))}, {time(item.closed_at ?? item.created_at, language)}
            </span>
            <small>{t(item.status === "cancelled" ? "next.asked.last_cancelled" : "next.asked.last_unmeasured")}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CyclesTab({ history, end, due, at }: { at?: { day: string; minute: number }; history: DeviceHistory; end: number | null; due: number | null }) {
  const { language, t } = useI18n();
  // Un cycle est reconnu à son instant de départ : deux cycles du même jour restent distincts, et
  // le choix tient quand un nouveau cycle arrive en tête.
  const [picked, setStart] = useState<string | null | undefined>(undefined); // rien de choisi : celui visé par l'adresse
  const { cycles, usual } = history;
  const near = (item: CycleRecord) => (at && homeDay(new Date(item.start)) === at.day ? Math.abs(minuteOfDay(new Date(item.start)) - at.minute) : Infinity);
  const aimed = [...cycles].sort((a, b) => near(a) - near(b))[0];
  const start = picked === undefined ? (aimed && near(aimed) < 5 ? aimed.start : null) : picked;
  // Le tableau d'une journée à plusieurs cycles est plus haut que les trois valeurs d'un seul :
  // l'histogramme reste sous le doigt.
  const bars = useRef<HTMLHeadingElement>(null);
  const held = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (held.current === null || !bars.current) return;
    const moved = bars.current.getBoundingClientRect().top - held.current;
    held.current = null;
    for (let box = bars.current.parentElement; box && Math.abs(moved) > 1; box = box.parentElement) {
      if (box.scrollHeight <= box.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(box).overflowY)) continue;
      box.scrollTop += moved;
      break;
    }
  }, [start]);
  // Le cycle en cours se choisit comme les autres, sans entrer dans l'histogramme ni l'habitude.
  const now = currentCycle(history.latest);
  const all = now ? [now, ...cycles] : cycles;
  const index = Math.max(0, all.findIndex((item) => item.start === start));
  useFocus(history.key, all[index]?.current ? undefined : all[index]?.start);
  if (all.length === 0) {
    return (
      <>
        <NoCycle latest={history.latest} />
        <LastRequests history={history} />
      </>
    );
  }
  const cycle = all[index];
  // Sur le plus récent, la page suit les nouveaux ; sur un autre, elle y reste.
  const choose = (item: CycleRecord | undefined) => item && setStart(item === all[0] ? null : item.start);
  const day = homeDay(new Date(cycle.start));
  const together = all.filter((item) => homeDay(new Date(item.start)) === day).reverse();
  const name = (item: CycleRecord) => `${capitalized(new Date(item.start).toLocaleDateString(language, zoned({ weekday: "short", day: "numeric", month: "short" })))}, ${time(item.start, language)}`;
  // Trente cycles à la fois, dont celui choisi, du plus ancien au plus récent.
  const page = Math.floor(Math.max(0, cycles.indexOf(cycle)) / CYCLES_SHOWN);
  const shown = cycles.slice(page * CYCLES_SHOWN, (page + 1) * CYCLES_SHOWN).reverse();
  // Place gardée pour les textes d'un cycle reconstitué : rien ne bouge quand on en choisit un.
  const rebuilt = cycles.some((item) => item.hourly);
  const without = t(usual && usual.high_w.length > 0 ? "next.cycle_rebuilt" : "next.cycle_rebuilt_alone");
  const lengths = t(page === 0 ? "next.cycle_lengths" : "next.cycle_lengths_older", { count: shown.length });
  return (
    <div className="nx-cycles">
      {!now && <LatestLine latest={history.latest} />}
      <PeriodNav
        label={name(cycle)}
        previous={index < all.length - 1 ? () => choose(all[index + 1]) : null}
        next={index > 0 ? () => choose(all[index - 1]) : null}
        options={{ value: cycle.start, items: all.map((item) => ({ value: item.start, label: name(item) })), onChange: (value) => choose(all.find((item) => item.start === value)) }}
      />
      {/* À plusieurs cycles, le tableau le dit ligne par ligne ; sauf l'absence de courbe. */}
      {cycle.current && history.latest && <CurrentLine latest={history.latest} end={end} due={due} />}
      {!cycle.current && (together.length === 1 || cycle.hourly) && (
        <p className="nx-fine nx-cycle-state" data-alert={(cycle.unusual !== null && !cycle.hourly) || undefined}>
          <Glyph name={cycle.hourly ? "info" : cycle.unusual || cycle.uncertain ? "alert" : "check"} size={18} />
          <span className="nx-room" data-room={rebuilt ? without : undefined}>
            <span>
            {cycle.hourly
              ? without
              : cycle.unusual
              ? t(`next.unusual.${cycle.unusual}`, {
                  value: cycle.unusual === "duration" ? duration(cycle.minutes, language) : `${kwh(cycle.mean_w, 0)} W`,
                  usual: !usual ? "—" : cycle.unusual === "duration" ? duration(usual.minutes, language) : `${kwh(usual.mean_w, 0)} W`,
                })
              : cycle.uncertain
                ? t("next.cycle_doubt")
                : t(usual ? "next.cycle_usual" : "next.not_enough_cycles")}
            </span>
          </span>
        </p>
      )}
      <CycleChart device={history.key} cycles={together} chosen={cycle} usual={usual} />
      {together.length > 1 ? (
        <CycleTable device={history.key} cycles={together} chosen={cycle} usual={usual} onChoose={choose} />
      ) : (
        <CycleFacts cycle={cycle} usual={usual} />
      )}
      {shown.length > 1 && (
        <>
          <div className="nx-cycle-bars">
            <h3 ref={bars}>{lengths}</h3>
            {(rebuilt || cycles.some((item) => item.uncertain)) && (
              <div className="nx-keys">
                <span>
                  <i style={{ background: "var(--nx-stack-battery)" }} />
                  {t("next.cycle_detailed")}
                </span>
                <span>
                  <i className="nx-key-hollow" />
                  {t("next.cycle_hollow")}
                </span>
                {shown.some((item) => item.uncertain && !item.hourly) && (
                  <span>
                    <i className="nx-key-doubt" />
                    {t("next.cycle_doubt")}
                  </span>
                )}
              </div>
            )}
          </div>
          <Plot
            label={lengths}
            unit="h"
            domain={[0, shown.length]}
            min={0.5}
            ticks={[
              { x: 0.5, label: new Date(shown[0].start).toLocaleDateString(language, zoned({ day: "numeric", month: "short" })) },
              { x: shown.length - 0.5, label: new Date(shown[shown.length - 1].start).toLocaleDateString(language, zoned({ day: "numeric", month: "short" })) },
            ]}
            columns={shown.map((item, i) => ({
              from: i,
              to: i + 1,
              chosen: item === cycle || (together.includes(item) && "near"),
              parts: [{ key: "length", color: item.unusual ? "var(--nx-alert)" : "var(--nx-stack-battery)", value: item.minutes / 60, outline: item.hourly, doubt: item.uncertain && !item.hourly }],
            }))}
            stops={shown.map((_, i) => i + 0.5)}
            picked={cycle.current ? null : shown.indexOf(cycle) + 0.5}
            pickHint={t("next.cycle_hint")}
            onPick={(x) => {
              held.current = bars.current?.getBoundingClientRect().top ?? null;
              choose(shown[Math.floor(x)]);
            }}
            read={(x) => {
              const item = shown[Math.floor(x)];
              if (!item) return null;
              return {
                title: name(item),
                rows: [
                  { label: t("next.duration"), value: lasting(item, language, t) },
                  { label: t("next.energy"), value: `${kwh(item.energy_kwh, 2)} kWh` },
                  ...(item.hourly ? [{ label: t("next.cycle_hourly_short"), value: "" }] : []),
                  ...(item.uncertain ? [{ label: t("next.cycle_doubt"), value: "" }] : []),
                ],
              };
            }}
          />
        </>
      )}
      {(rebuilt || cycles.some((item) => item.split || item.uncertain)) && (
        <p className="nx-note nx-cycle-note nx-room" data-room={rebuilt ? t("next.cycle_hourly") : undefined}><span>{cycle.hourly ? t("next.cycle_hourly") : cycle.split ? t("next.cycle_split") : cycle.uncertain ? t("next.cycle_uncertain") : ""}</span></p>
      )}
      <LastRequests history={history} />
    </div>
  );
}

/** Derniers jours ou mois : le graphique d'abord, puis les mêmes périodes en chiffres. */
function MonthsTab({ history }: { history: DeviceHistory }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const { today } = useShell();
  const [span, setSpan] = useState<"days" | "months">("days");
  const which = SOURCE_KINDS[history.kind];
  const cells = periodCells(span === "days" ? history.days : history.months, span, today, which === "sun");
  const name = (day: string, long = false) =>
    new Date(`${day}T12:00:00`).toLocaleDateString(
      language,
      span === "days" ? { weekday: long ? "short" : undefined, day: "numeric", month: long ? "long" : "short" } : { month: long ? "long" : "short", year: long ? "numeric" : undefined },
    );
  const sides = which ? OWN_SIDES[which] : [{ label: "next.energy", color: STACK.battery }];
  const returned = sides.length > 1 && cells.some((cell) => cell.sum?.returned_kwh != null);
  const cycles = history.cycles.length > 0;
  const count = (sum: DaySum | null | undefined) => (sum?.cycles == null ? "—" : sum.cycles_at_least ? `≥\u00a0${sum.cycles}` : String(sum.cycles));
  const since = (sum: DaySum | null | undefined) => (!sum?.cycles_since ? null : sum.cycles_since === sum.start ? t("next.cycles_partly") : t("next.cycles_since", { date: shortDay(sum.cycles_since, language) }));
  // La période en cours est connue jusqu'ici : elle n'a rien de manquant, elle n'est pas finie. Elle
  // est nommée, jamais dite « en cours » : à côté d'un cycle, cela se lisait « l'appareil tourne ».
  const current = (start: string) => (start !== (span === "days" ? today : `${today.slice(0, 7)}-01`) ? null : t(span === "days" ? "next.period_today" : "next.period_this_month"));
  // Les nombres du tableau, tels quels. Un minimum, ou un mois connu en partie, n'est pas établi.
  const counts = cells.map(({ sum }, i) => ({ x: i + 0.5, y: sum?.cycles ?? null, measured: !sum?.cycles_at_least && !sum?.cycles_since }));
  const counted = cycles && counts.some((item) => item.y !== null);
  const known = (sum: DaySum | null | undefined, start: string) => (sum && sum.cycles === null && start !== today ? t("next.cycles_unknown_short") : [count(sum), since(sum)].filter(Boolean).join(", "));
  const priced = cells.some((cell) => cell.sum && costOf(cell.sum).cost !== null);
  const partial = cells.some((cell) => cell.sum && costOf(cell.sum).cost !== null && costOf(cell.sum).share < 1);
  const every = Math.max(1, Math.ceil(cells.length / 6));
  // Une veille de 0,02 kWh n'est pas zéro.
  const energy = (value: number | null | undefined) => (value == null ? "—" : `${value < 10 ? kwh(value) : kwh(value, 1)}\u00a0kWh`);
  const slots = cells.map((cell, i) => ({ from: i, to: i + 1, state: cell.state }));
  const states = new Set(cells.map((cell) => cell.state));
  const series = useSeries();
  const drawn = states.has("full") || states.has("partial");
  const sure = counts.some((item) => item.y !== null && item.measured);
  const keys = (returned || counted || states.has("missing") || states.has("partial")) && (
    <div className="nx-keys">
      {(returned || counted) &&
        (returned ? sides : sides.slice(0, 1)).map((side, i) => (
          <SeriesKey key={side.label} id={SIDE_KEYS[i]} name={t(side.label)} series={series}>
            <i style={{ background: side.color }} />
            {t(side.label)}
          </SeriesKey>
        ))}
      {counted && sure && (
        <SeriesKey id="cycles" name={t("next.cycles_axis")} series={series}>
          <i data-count />
          {t("next.cycles_axis")}
        </SeriesKey>
      )}
      {/* « Au moins » est un état de la même courbe ; il ne la masque que s'il la nomme seul. */}
      {counted && counts.some((item) => item.y !== null && !item.measured) && (
        <SeriesKey id="cycles" name={t("next.cycles_axis")} series={series} state={sure}>
          <i data-count="least" />
          {t(sure ? "next.cycles_least" : "next.cycles_least_axis")}
        </SeriesKey>
      )}
      <GapKeys states={states} />
    </div>
  );
  return (
    <div className="nx-months">
      <div className="nx-months-head">
        <Tabs
          compact
          label={t("next.period.month")}
          value={span}
          onChange={setSpan}
          tabs={[
            { key: "days", label: t("next.last_days") },
            { key: "months", label: t("next.by_month") },
          ]}
        />
        {drawn && keys}
      </div>
      {!drawn ? (
        <Message title={t("next.no_measure_period")} />
      ) : (
        <>
          <Plot
            label={counted ? t("next.energy_cycles") : t("next.energy")}
            unit="kWh"
            domain={[0, Math.max(6, cells.length)]} // peu de mois : des colonnes, pas des panneaux
            min={0.5}
            hidden={series.hidden}
            gaps={gapsOf(slots)}
            lines={counted ? [{ key: "cycles", label: t("next.file.cycles"), color: "var(--nx-sun)", unit: "", points: counts, right: true, dots: true }] : []}
            ticks={cells.map((cell, i) => ({ x: i + 0.5, label: name(cell.start) })).filter((_, i) => i % every === 0)}
            columns={cells.map(({ sum }, i) => ({
              from: i,
              to: i + 1,
              parts: [
                { key: "energy", color: sides[0].color, value: sum?.energy_kwh ?? 0 },
                ...(returned ? [{ key: "returned", color: sides[1].color, value: -(sum?.returned_kwh ?? 0), apart: which === "grid" }] : []),
              ],
            }))}
            stops={cells.map((_, i) => i + 0.5)}
            read={(x) => {
              const cell = cells[Math.floor(x)];
              if (!cell) return null;
              const title = [capitalized(name(cell.start, true)), current(cell.start)].filter(Boolean).join(", ");
              const done = counted ? [{ key: "cycles", label: t("next.file.cycles"), value: known(cell.sum, cell.start), color: "var(--nx-sun)" }] : [];
              if (!cell.sum || cell.state === "missing") return { title, rows: [{ label: t("next.gap_missing"), value: "" }, ...(cell.sum?.cycles != null ? done : [])] };
              const { cost, share } = costOf(cell.sum);
              return {
                title,
                rows: [
                  { key: "energy", label: t(sides[0].label), value: energy(cell.sum.energy_kwh), color: sides[0].color },
                  ...(returned ? [{ key: "returned", label: t(sides[1].label), value: energy(cell.sum.returned_kwh), color: sides[1].color }] : []),
                  ...done,
                  ...(cost !== null
                    ? [{ label: t("next.tab.cost"), value: [money(cost), share < 1 && t("next.cost_share", { percent: sharePart(share * 100) })].filter(Boolean).join(" ") }]
                    : []),
                  ...(cell.state === "partial" && cell.sum.hours !== undefined ? [{ label: t("next.hours_measured"), value: `${cell.sum.hours} h` }] : []),
                ],
              };
            }}
          />
          <div className="nx-table-scroll" tabIndex={0} role="group" aria-label={t(span === "days" ? "next.last_days" : "next.by_month")}>
            <table className="nx-table">
              <thead>
                <tr>
                  <th scope="col">{t(span === "days" ? "next.period.day" : "next.period.month")}</th>
                  <th scope="col">{t(sides[0].label)}</th>
                  {returned && <th scope="col">{t(sides[1].label)}</th>}
                  {cycles && <th scope="col">{t("next.file.cycles")}</th>}
                  {priced && <th scope="col">{t("next.tab.cost")}</th>}
                </tr>
              </thead>
              <tbody>
                {[...cells].reverse().map(({ start, sum, state }) => {
                  const { cost, share } = sum ? costOf(sum) : { cost: null, share: 0 };
                  return (
                    <tr key={start} data-state={state}>
                      <th scope="row">
                        {capitalized(name(start, true))}
                        {current(start) && (
                          <>
                            {" "}
                            <small className="nx-current">{current(start)}</small>
                          </>
                        )}
                      </th>
                      <td>
                        {state === "partial" && <small>{t("next.partial_lower")} </small>}
                        {state === "missing" ? <small>{t("next.no_measure_lower")}</small> : energy(sum?.energy_kwh)}
                      </td>
                      {returned && <td>{energy(sum?.returned_kwh)}</td>}
                      {cycles && (
                        <td>
                          {since(sum) && <small className="nx-since">{since(sum)} </small>}
                          {sum && sum.cycles === null && start !== today ? <small>{t("next.cycles_unknown_short")}</small> : count(sum)}
                        </td>
                      )}
                      {priced && (
                        <td>
                          {cost !== null && share < 1 && <small>{t("next.cost_share", { percent: sharePart(share * 100) })} </small>}
                          {cost !== null ? money(cost) : state === "missing" ? "" : <small>{t("next.cost_unknown")}</small>}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="nx-months-notes">
            {partial && (
              <p className="nx-note">
                <Help label={t("next.tab.cost")} about={t("next.tab.cost")} text={t("next.cost_partial")} />
              </p>
            )}
            {cells.some((cell) => cell.sum?.cycles_at_least) && <p className="nx-note">{t("next.cycles_note")} </p>}
            {!which && !priced && <p className="nx-note">{t("next.cost_none")}</p>}
          </div>
        </>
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
  const days = [...new Set(history.notes.map((note) => note.day))]; // du plus récent au plus ancien
  const act = (run: () => Promise<unknown>, done?: () => void) => {
    setState("busy");
    return run().then(
      () => {
        setState("idle");
        done?.();
        onChanged();
        return true;
      },
      () => {
        setState("failed");
        return false;
      },
    );
  };
  const add = () => act(() => postJson(url, { kind, text: text.trim(), day }), () => setText(""));
  return (
    <div className="nx-notes">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) void add();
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
        <Unsaved quiet dirty={text.trim() !== ""} save={add} />
      </form>
      {state === "failed" && <p role="alert">{t("next.failed")}</p>}
      {history.notes.length === 0 && <p className="nx-note">{t("next.notes.none")}</p>}
      <ol className="nx-log">
        {days.map((date) => (
          <li key={date}>
            <time dateTime={date}>{capitalized(new Date(`${date}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" }))}</time>
            <ul>
              {history.notes
                .filter((note) => note.day === date)
                .map((note) => (
                  <li key={note.id} data-kind={note.kind}>
                    <span>
                      <b>{t(`next.notes.kinds.${note.kind}`)}</b>
                      {note.text && <span>{note.text}</span>}
                    </span>
                    <Plain className="nx-link" aria-label={t("next.notes.remove_label", { date: longDate(note.day, language) })} disabled={state === "busy"} onClick={() => void act(() => deleteRequest(`${url}/${note.id}`))}>
                      {t("next.notes.remove")}
                    </Plain>
                  </li>
                ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}
