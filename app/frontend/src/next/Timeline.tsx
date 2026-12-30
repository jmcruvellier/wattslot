// Le fil d'un jour : temps et heures, courbes, puis une ligne par équipement, tous à la même
// échelle de 0 h à 24 h. Un bloc prévu ouvre ses autres départs ; un bloc mesuré, la fiche de
// l'équipement. Le nom et l'heure sont au-dessus du bloc : le graphique et la frise ont toute la
// largeur, sur Maintenant, Journée et Semaine.

import { useCallback, useState, type CSSProperties } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { clock, endClock, kwh, wholeHour } from "../plan/format";
import { capitalized, skyIcon, skyLabel } from "../plan/sky";
import type { DayView } from "../plan/types";
import { weatherAt, type DayReport, type DayWeather } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import Links from "./Links";
import { dayLines, drawnEnds, eveTotal, hourReading, isEstimate, joints, labelSides, offPeak, rests, segLabel, speedOf, type DayRow, type Seg } from "./model";
import { cyclePanel, useHourPick, usePanel } from "./panel";
import Plot from "./Plot";
import { useSize, type Line } from "./plotMath";
import { listed } from "./requests";
import { useSeries, type Series } from "./series";
import { SeriesKey } from "./SeriesKey";
import { useShell } from "./shell";
import { Plain } from "./ui";
import { withUnmetered } from "./unmetered";

const pct = (hour: number) => `${(Math.max(0, Math.min(24, hour)) / 24) * 100}%`;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Temps et heures, à l'échelle du graphique dessous. Une heure sans relevé ni prévision reçue
 * garde un tiret ; 24 h ne fait que finir l'axe. Le repère de la tranche en cours (12 h jusqu'à
 * 15 h) ressort en gras, sans pâlir : son relevé n'arrive qu'au calcul suivant. */
function Weather({ weather, now, dashes, step, end }: { weather: DayWeather | null | undefined; now: number | null; dashes: boolean; step: number; end: boolean }) {
  const { language, t } = useI18n();
  const full = (weather?.hours.length ?? 0) > 0;
  return (
    <div className="nx-weather" data-sky={full ? "full" : dashes ? "none" : undefined}>
      {[...HOURS, 24].filter((h) => h % step === 0).map((hour) => {
        const item = weatherAt(weather, hour);
        const icon = item?.condition ? skyIcon(item.condition, item.night) : null;
        // Une heure passée sans relevé garde la dernière prévision reçue : elle se dit.
        const old = item !== null && item.past && item.source === "forecast";
        const current = now !== null && hour === Math.floor(now / step) * step && item?.temperature != null;
        const title = item ? [capitalized(skyLabel(t, item.condition, item.night)), old && t("next.weather_forecast")].filter(Boolean).join(", ") : t("next.no_weather");
        return (
          <span key={hour} style={{ left: pct(hour) }} data-edge={hour === 24 && end ? "end" : undefined} data-empty={hour === 24 && !item} data-old={(old && !current) || undefined} aria-current={current ? "time" : undefined} title={title}>
            {full && (icon ? <Glyph name={icon === "today" ? "sun" : icon} size={20} /> : <i />)}
            {(full || dashes) && <b>{item?.temperature == null ? "—" : `${kwh(item.temperature, 0)} ${weather?.temperature_unit ?? ""}`}</b>}
            <em>{wholeHour(hour, language)}</em>
          </span>
        );
      })}
    </div>
  );
}

/** Mesures communes au temps et aux courbes : graduations de chaque côté, puis la même échelle. */
function useScale(width: number, level: boolean) {
  const [font, setFont] = useState(14); // taille des petits textes, en px
  const text = useCallback((node: HTMLElement | null) => {
    if (node) setFont(parseFloat(getComputedStyle(node).fontSize) || 14);
  }, []);
  const [before, after] = [Math.round(font * 2.3 + 6), level ? Math.round(font * 1.8 + 8) : 0];
  const track = width - before - after;
  return { font, text, before, after, track, step: track >= 540 ? 3 : 6 };
}

/** Courbes d'un jour sous son temps, à la même échelle : Semaine et Bilan. */
export function DayCurves({ report, now, label }: { report: DayReport; now: number | null; label: string }) {
  const { language, t } = useI18n();
  const [size, measure] = useSize();
  const lines = dayLines(report, { solar: report.solar, battery: report.battery }, t);
  const level = lines.some((line) => line.right);
  const { text, before, after, step } = useScale(size.width, level);
  const pick = useHourPick(report);
  const series = useSeries();
  return (
    <div ref={measure} className="nx-curves" style={{ "--before": `${before}px`, "--after": `${after}px` } as CSSProperties}>
      <Legend lines={lines} series={series} />
      <div ref={text} className="nx-timeline-head">
        <Weather weather={report.weather} now={now} dashes={report.when !== "past"} step={step} end={!level} />
      </div>
      <Plot
        label={label}
        unit="kW"
        domain={[0, 24]}
        lines={lines}
        hidden={series.hidden}
        shades={offPeak(report.hours)}
        shadeLabel={t("next.off_peak_short")}
        now={now}
        ticks={[]}
        hideTicks
        gutters={[before, after]}
        stops={HOURS.map((hour) => hour + 0.5)}
        read={(x) => hourReading(report, x, lines, language, t)}
        {...pick}
        pickHint={t("next.hour_hint")}
      />
    </div>
  );
}

/** Noms courts de la légende de Planning, les mêmes que dans la lecture d'une heure ; le nom entier
 * reste au survol. */
const SHORT: Record<string, string> = { sun: "next.sun", home: "next.house", battery: "next.battery" };

export function Legend({ lines, series, note, short = false, hatched = false }: { lines: Line[]; series: Series; note?: string | false; short?: boolean; hatched?: boolean }) {
  const { t } = useI18n();
  const planned = lines.some((line) => line.points.some((point) => !point.measured && point.y !== null));
  const measured = lines.some((line) => line.points.some((point) => point.measured && point.y !== null));
  // Un trait qu'aucune courbe visible ne porte : expliqué, mais estompé.
  const off = (kind: boolean) => !lines.some((line) => !series.hidden.has(line.key) && line.points.some((point) => point.measured === kind && point.y !== null)) || undefined;
  return (
    <div className="nx-legend">
      {lines.map((line) => (
        <SeriesKey key={line.key} id={line.key} name={line.label} series={series} alone={lines.length === 1} style={{ color: line.color }}>
          <i />
          <em>{short && SHORT[line.key] ? t(SHORT[line.key]) : line.label}</em>
        </SeriesKey>
      ))}
      {note && <small className="nx-legend-note">{note}</small>}
      {(measured || planned) && (
        <span className="nx-legend-states">
          {measured && (
            <span className="nx-legend-state" data-off={off(true)}>
              <i />
              <em>{t("next.measured")}</em>
            </span>
          )}
          {planned && (
            <span className="nx-legend-state" data-dashed data-off={off(false)}>
              <i />
              <em>{t("next.planned")}</em>
            </span>
          )}
          {hatched && (
            <span className="nx-legend-state" data-hatched>
              <i />
              <em>{t("next.unmetered.no_sensor")}</em>
            </span>
          )}
        </span>
      )}
    </div>
  );
}

export default function Timeline({
  report,
  view,
  rows: tracked,
  now,
  cost,
}: {
  report: DayReport | undefined;
  view: DayView | undefined;
  rows: DayRow[];
  now: number | null; // heure courante, aujourd'hui seulement
  cost?: (row: DayRow) => string | null; // coût de la marche, à côté de ses horaires
}) {
  const { language, t } = useI18n();
  const house = useHouse();
  const rows = withUnmetered(tracked, report, language, t);
  const [size, measure] = useSize();
  const lines = dayLines(report, { solar: report?.solar ?? house.solar, battery: report?.battery ?? house.battery }, t);
  const level = lines.some((line) => line.right);
  // Les graduations ont leur place de chaque côté : temps, courbes et blocs gardent la même échelle.
  const { font, text, before, after, track, step } = useScale(size.width, level);
  const pick = useHourPick(report);
  const series = useSeries();
  const shades = offPeak(report?.hours ?? []);
  const style = { "--before": `${before}px`, "--after": `${after}px`, "--count": rows.length } as CSSProperties;
  // Proposée, la charge complète n'est pas dans les courbes : cela se dit à côté d'elles.
  const without = level && rows.some((row) => [...row.segs, ...(row.behind ?? [])].some((item) => item.state === "proposed"));
  // Fins de cycle d'où part une liaison : leur énergie s'écrit de l'autre côté si elle y tient.
  const leaving = (row: DayRow) => (view?.timeline.links ?? []).filter((link) => link.source === row.device).map((link) => link.from_hour);
  return (
    <div ref={measure} className="nx-timeline" style={style}>
      <Legend lines={lines} series={series} note={without && t("next.charge.curves_without")} short hatched={rows.some((row) => row.type === "unmetered")} />
      <div className="nx-timeline-head">
        <Weather weather={report?.weather} now={now} dashes={view !== undefined && view.kind !== "yesterday"} step={step} end={!level} />
      </div>
      <div className="nx-timeline-body" style={{ "--rows": Math.max(1, rows.length) } as CSSProperties}>
        <div key={Math.round(size.width / 40)} ref={text} className="nx-timeline-overlay" aria-hidden="true">
          {[6, 12, 18].map((hour) => (
            <i key={hour} style={{ left: pct(hour) }} />
          ))}
          {now !== null && (
            <b style={{ left: pct(now) }}>
              <span data-side={now < 2 ? "start" : now > 22 ? "end" : undefined}>{clock(now * 60, language)}</span>
            </b>
          )}
        </div>
        <div className="nx-timeline-curves">
          <Plot
            label={t("next.chart_day")}
            unit="kW"
            domain={[0, 24]}
            lines={lines}
            hidden={series.hidden}
            shades={shades}
            shadeLabel={t("next.off_peak_short")}
            now={now}
            ticks={[]}
            hideTicks
            gutters={[before, after]}
            stops={HOURS.map((hour) => hour + 0.5)}
            read={(x) => hourReading(report, x, lines, language, t)}
            overlay
            {...pick}
        pickHint={t("next.hour_hint")}
          />
        </div>
        {view && <Links timeline={view.timeline} rows={rows} />}
        <ul className="nx-rows">
          {rows.map((row) => (
            <Row key={row.id} row={row} day={report?.day ?? view?.day ?? ""} width={track} char={font * 0.61} now={now} cost={cost?.(row) ?? null} left={leaving(row)} />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Équipement sans capteur aux heures à venir : qui a choisi ses heures. */
const HOW: Partial<Record<Seg["state"], string>> = { usual: "usual_hours", told: "day.told_note", skipped: "day.off_note" };

function Row({ row, day, width, char, now, cost, left }: { row: DayRow; day: string; width: number; char: number; now: number | null; cost: string | null; left: number[] }) {
  const { language, t } = useI18n();
  const { open, go } = usePanel();
  const { today } = useShell();
  const file = () =>
    row.key ? go({ view: "devices", device: row.key, tab: null }) : open({ kind: "energy", which: "battery" });
  const act = (item: Seg) => {
    if (item.full) open({ kind: "charge", day });
    // La demande d'un cycle se lit dans « Demandes », tant que le serveur la garde ; lancé sans
    // demande, il n'y a rien à en dire de plus, et sa fiche s'ouvre.
    else if (row.type === "cycle" && item.cycle && !item.carried && (["planned", "confirmed", "missed"].includes(item.state) || (item.request && listed(item.request, day, today)))) {
      open(cyclePanel({ cycle: item.cycle, day, request: item.request }));
    } else if (row.type === "cycle") file();
    // Équipement sans capteur, aux heures à venir : ce qu'on peut annoncer pour ce jour.
    else if (["usual", "told", "skipped"].includes(item.state) && !item.shared && row.key) open({ kind: "requests", day, focus: row.key });
    else setRead(row.segs.indexOf(item)); // batterie, marche continue : la valeur ; la fiche s'ouvre par le nom
  };
  const sides = labelSides(row.segs, width, t, char, now, left);
  const joined = joints(row.segs);
  const ends = drawnEnds(row.segs);
  // Un bloc trop court pour son énergie la donne au survol, au clavier et au toucher.
  const [read, setRead] = useState<number | null>(null);
  const behind = row.behind ?? [];
  const idle = rests(row);
  const pause = read === null ? undefined : idle[read - row.segs.length - behind.length];
  const shown = read === null ? undefined : (row.segs[read] ?? behind[read - row.segs.length]);
  const times = (item: Pick<Seg, "start" | "end" | "since">) => `${item.since != null ? `${clock(item.since * 60, language)} (${t(day < today ? "next.day_before" : "next.eve")})` : clock(item.start * 60, language)} – ${item.end > 24.01 && day < today ? t("next.asked.next_day", { time: clock(item.end * 60, language) }) : `${endClock(item.end * 60, language)}${item.end > 24.01 ? ` (${t("next.tomorrow_lower")})` : ""}`}`;
  const said = shown ?? pause;
  const middle = said ? (Math.max(0, said.start) + Math.min(24, said.end)) / 2 : 0;
  const name = (
    <Plain className="nx-row-name" onClick={file}>
      {!row.sub && <DeviceGlyph kind={row.kind} size={24} />}
      <b title={row.name}>{row.name}</b>
      <span data-state={row.state}>{[row.when, cost].filter(Boolean).join(" · ")}</span>
    </Plain>
  );
  return (
    <li className="nx-row" data-kind={row.kind ?? "OtherLoad"} data-sub={row.sub} data-off={row.segs.every((item) => item.state === "skipped") && row.segs.length > 0 ? true : undefined}>
      {row.full?.length ? (
        <div className="nx-row-head">
          {name}
          {row.full.map((text) => (
            <Plain key={text} className="nx-row-full" onClick={() => open({ kind: "charge", day })}>
              {text}
            </Plain>
          ))}
        </div>
      ) : (
        name
      )}
      <div className="nx-track">
        {idle.map((item, index) => {
          const place = row.segs.length + behind.length + index;
          return (
            <Plain
              key={`rest-${item.start}-${item.planned}`}
              className="nx-rest"
              data-planned={item.planned || undefined}
              style={{ left: pct(item.start), width: `${((item.end - item.start) / 24) * 100}%` }}
              aria-label={`${row.name}, ${t("next.line.idle")}, ${times(item)}`}
              onPointerEnter={() => setRead(place)}
              onPointerLeave={(event) => event.pointerType === "mouse" && setRead(null)}
              onFocus={() => setRead(place)}
              onBlur={() => setRead(null)}
              onClick={() => setRead(place)}
            />
          );
        })}
        {behind.map((item, index) => (
          <Plain
            key={`behind-${item.start}-${item.state}`}
            className="nx-seg nx-seg-behind"
            data-state={item.state}
            style={{ left: pct(item.start), width: `${((item.end - item.start) / 24) * 100}%` }}
            aria-label={`${row.name}, ${t("next.charge.row")}, ${t(item.state === "proposed" ? "plan.full_charge.panel.proposed" : "plan.full_charge.panel.confirmed")}, ${times(item)}`}
            onPointerEnter={() => setRead(row.segs.length + index)}
            onPointerLeave={(event) => event.pointerType === "mouse" && setRead(null)}
            onFocus={() => setRead(row.segs.length + index)}
            onBlur={() => setRead(null)}
            onClick={() => act(item)}
          />
        ))}
        {row.segs.map((item, index) => {
          const label = segLabel(item, t);
          const from = Math.max(0, item.start);
          const to = Math.min(24, ends[index]);
          const title = [row.name, item.state === "estimated" && t("next.unmetered.estimated_no_sensor"), HOW[item.state] && t(`next.unmetered.${HOW[item.state]}`), item.full && t("next.charge.row"), item.full && t(item.state === "proposed" ? "plan.full_charge.panel.proposed" : "plan.full_charge.panel.confirmed"), item.mode, !(item.full && item.text) && label, times(item), eveTotal(item, t, day < today)].filter(Boolean).join(", ");
          return (
            <Plain
              key={`${item.start}-${item.state}-${item.sign}`}
              className="nx-seg"
              data-state={item.state}
              data-sign={item.sign}
              data-speed={speedOf(item)}
              data-join={joined[index]}
              data-over={item.end > 24.01 ? "end" : item.carried ? "start" : undefined}
              style={{ left: pct(from), width: `${((to - from) / 24) * 100}%` }}
              aria-label={title}
              onPointerEnter={() => setRead(index)}
              onPointerLeave={(event) => event.pointerType === "mouse" && setRead(null)}
              onFocus={() => setRead(index)}
              onBlur={() => setRead(null)}
              onClick={() => act(item)}
            >
              {item.state === "running" && now !== null && (
                <i style={{ width: `${Math.max(0, Math.min(1, (now - item.start) / (item.end - item.start))) * 100}%` }} />
              )}
              {item.state === "running" && row.over && <s className="nx-due" style={{ left: `${((row.over.due - from) / (to - from)) * 100}%` }} />}
              {sides[index] && (
                <span data-side={sides[index]}>
                  <em>{label}</em>
                </span>
              )}
            </Plain>
          );
        })}
        {said && (
          <div className="nx-reading nx-seg-reading" role="status" style={{ ...(middle > 12 ? { right: `${100 - (middle / 24) * 100}%` } : { left: pct(middle) }), maxWidth: `calc(${(Math.max(middle, 24 - middle) / 24) * 100}% + var(--before))` }}>
            {shown?.shared && <strong className="nx-reading-note">{row.name}</strong>}
            <strong>{times(said)}</strong>
            {!shown && <span>{t("next.line.idle")}</span>}
            {shown && <span>
              {isEstimate(shown) ? t(`next.unmetered.${shown.state === "estimated" ? "estimated_no_sensor" : shown.state === "skipped" ? "day.row_off" : "in_curve"}`) : shown.full ? `${t("next.charge.row")}, ${t(shown.state === "proposed" ? "plan.full_charge.panel.proposed" : "plan.full_charge.panel.confirmed")}` : t(shown.sign > 0 ? "next.line.charge" : shown.sign < 0 ? "next.line.discharge" : `next.row.${shown.state}`)}
              {shown.mode ? ` · ${shown.mode}` : ""}{" "}
              {!shown.text && !(shown.full && shown.sign === 0) && <b>{eveTotal(shown, t) ? t(day < today ? "next.measured_that_day" : "next.measured_today", { kwh: kwh(shown.kwh) }) : segLabel({ ...shown, shared: false }, t)}</b>}
            </span>}
            {shown && eveTotal(shown, t) && <span>{eveTotal(shown, t, day < today)}</span>}
            {shown && HOW[shown.state] && <span className="nx-reading-note">{t(`next.unmetered.${HOW[shown.state]}`)}</span>}
            {shown?.shared && <span className="nx-reading-note">{t("next.unmetered.shared_line")}</span>}
          </div>
        )}
      </div>
    </li>
  );
}
