// Le fil d'un jour : temps et heures, courbes, puis une ligne par équipement, tous à la même
// échelle de 0 h à 24 h. Un bloc prévu ouvre ses autres départs ; un bloc mesuré, la fiche de
// l'équipement. Dans un volet large, le nom et l'heure sont à gauche ; sinon au-dessus du bloc.

import { useCallback, useState, type CSSProperties } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { clock, kwh, wholeHour } from "../plan/format";
import { skyIcon, skyLabel } from "../plan/sky";
import type { DayView } from "../plan/types";
import type { DayReport } from "./data";
import { skyAt } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { dayLines, hourReading, labelSides, offPeak, segLabel, type DayRow, type Seg } from "./model";
import { usePanel } from "./panel";
import Plot from "./Plot";
import { useSize, type Line } from "./plotMath";
import { Plain } from "./ui";

const pct = (hour: number) => `${(Math.max(0, Math.min(24, hour)) / 24) * 100}%`;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Temps et heures, à l'échelle du graphique. Une heure sans prévision garde un tiret ; 24 h ne
 * fait que finir l'axe. */
function Weather({ view, step, end }: { view: DayView | undefined; step: number; end: boolean }) {
  const { language, t } = useI18n();
  const sky = view?.weather.sky ?? null;
  const rows = sky !== null || (view !== undefined && view.kind !== "yesterday");
  return (
    <div className="nx-weather" data-sky={sky ? "full" : rows ? "none" : undefined}>
      {[...HOURS, 24].filter((h) => h % step === 0).map((hour) => {
        const item = skyAt(sky, hour);
        const icon = item?.condition ? skyIcon(item.condition) : null;
        return (
          <span key={hour} style={{ left: pct(hour) }} data-edge={hour === 24 && end ? "end" : undefined} data-empty={hour === 24 && !item}>
            {sky && (icon ? <Glyph name={icon === "today" ? "sun" : icon} size={20} /> : <i />)}
            {rows && (
              <b title={item ? skyLabel(t, item.condition) : t("next.no_weather")}>
                {item?.temperature == null ? "—" : `${kwh(item.temperature, 0)} ${sky?.temperature_unit ?? ""}`}
              </b>
            )}
            <em>{wholeHour(hour, language)}</em>
          </span>
        );
      })}
    </div>
  );
}

export function Legend({ lines }: { lines: Line[] }) {
  const { t } = useI18n();
  const planned = lines.some((line) => line.points.some((point) => !point.measured && point.y !== null));
  const measured = lines.some((line) => line.points.some((point) => point.measured && point.y !== null));
  return (
    <div className="nx-legend">
      {lines.map((line) => (
        <span key={line.key} style={{ color: line.color }}>
          <i />
          <em>{line.label}</em>
        </span>
      ))}
      {measured && (
        <span className="nx-legend-state">
          <i />
          <em>{t("next.measured")}</em>
        </span>
      )}
      {planned && (
        <span className="nx-legend-state" data-dashed>
          <i />
          <em>{t("next.planned")}</em>
        </span>
      )}
    </div>
  );
}

export default function Timeline({
  report,
  view,
  rows,
  now,
  column = false,
}: {
  report: DayReport | undefined;
  view: DayView | undefined;
  rows: DayRow[];
  now: number | null; // heure courante, aujourd'hui seulement
  column?: boolean; // noms à gauche quand le volet est assez large
}) {
  const { language, t } = useI18n();
  const house = useHouse();
  const [size, measure] = useSize();
  const [font, setFont] = useState(14); // taille des petits textes, en px
  const text = useCallback((node: HTMLElement | null) => {
    if (node) setFont(parseFloat(getComputedStyle(node).fontSize) || 14);
  }, []);
  const aside = column && size.width >= 560;
  const lines = dayLines(report, { solar: report?.solar ?? house.solar, battery: report?.battery ?? house.battery }, t);
  const level = lines.some((line) => line.right);
  // Les graduations ont leur place de chaque côté : temps, courbes et blocs gardent la même échelle.
  const names = aside ? Math.round(Math.max(148, Math.min(340, font * 13))) : 0;
  const [before, after] = [Math.round(font * 2.3 + 6), level ? Math.round(font * 1.8 + 8) : 0];
  const track = size.width - names - before - after;
  const step = track >= 540 ? 3 : 6;
  const shades = offPeak(report?.hours ?? []);
  const style = { "--names": `${names}px`, "--before": `${before}px`, "--after": `${after}px`, "--count": rows.length } as CSSProperties;
  return (
    <div ref={measure} className="nx-timeline" data-aside={aside} style={style}>
      <div className="nx-timeline-head">
        <Weather view={view} step={step} end={!level} />
      </div>
      <div className="nx-timeline-body">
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
          {aside && <Legend lines={lines} />}
          <Plot
            label={t("next.chart_day")}
            unit="kW"
            domain={[0, 24]}
            lines={lines}
            shades={shades}
            shadeLabel={t("next.off_peak_short")}
            now={now}
            ticks={[]}
            hideTicks
            gutters={[before, after]}
            stops={HOURS.map((hour) => hour + 0.5)}
            read={(x) => hourReading(report, x, lines, language, t)}
          />
        </div>
        {!aside && <Legend lines={lines} />}
        <ul className="nx-rows">
          {rows.map((row) => (
            <Row key={row.id} row={row} day={report?.day ?? view?.day ?? ""} width={track} char={font * 0.56} now={now} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function Row({ row, day, width, char, now }: { row: DayRow; day: string; width: number; char: number; now: number | null }) {
  const { language, t } = useI18n();
  const { open, go } = usePanel();
  const file = () =>
    row.key ? go({ view: "devices", device: row.key, tab: null }) : open({ kind: "energy", which: "battery" });
  const act = (item: Seg) => {
    if (row.type === "cycle" && item.cycle && (item.state === "planned" || item.state === "missed") && !item.carried) {
      open({ kind: "start", cycle: item.cycle, day });
    } else if (row.type === "cycle") file();
    else setRead(row.segs.indexOf(item)); // batterie, marche continue : la valeur ; la fiche s'ouvre par le nom
  };
  const sides = labelSides(row.segs, width, t, char);
  // Un bloc trop court pour son énergie la donne au survol, au clavier et au toucher.
  const [read, setRead] = useState<number | null>(null);
  const shown = read === null ? undefined : row.segs[read];
  const times = (item: Seg) => `${clock(item.start * 60, language)} – ${clock(item.end * 60, language)}${item.end > 24.01 ? ` (${t("next.tomorrow_lower")})` : ""}`;
  const middle = shown ? (Math.max(0, shown.start) + Math.min(24, shown.end)) / 2 : 0;
  return (
    <li className="nx-row" data-kind={row.kind ?? "OtherLoad"} data-sub={row.sub}>
      <Plain className="nx-row-name" onClick={file}>
        {!row.sub && <DeviceGlyph kind={row.kind} size={24} />}
        <b title={row.name}>{row.name}</b>
        <span data-state={row.state}>{row.when}</span>
      </Plain>
      <div className="nx-track">
        {row.segs.map((item, index) => {
          const label = segLabel(item, t);
          const from = Math.max(0, item.start);
          const to = Math.min(24, item.end);
          const title = `${row.name}, ${label}, ${times(item)}`;
          return (
            <Plain
              key={`${item.start}-${item.state}-${item.sign}`}
              className="nx-seg"
              data-state={item.state}
              data-sign={item.sign}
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
              {sides[index] && <span data-side={sides[index]}>{label}</span>}
            </Plain>
          );
        })}
        {shown && (
          <div className="nx-reading nx-seg-reading" role="status" style={middle > 12 ? { right: `${100 - (middle / 24) * 100}%` } : { left: pct(middle) }}>
            <strong>{times(shown)}</strong>
            <span>
              {t(shown.sign > 0 ? "next.line.charge" : shown.sign < 0 ? "next.line.discharge" : `next.row.${shown.state}`)} <b>{segLabel(shown, t)}</b>
            </span>
          </div>
        )}
      </div>
    </li>
  );
}
