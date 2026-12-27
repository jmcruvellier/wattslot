// Le fil d'un jour : temps et heures, courbes, puis une ligne par équipement, tous à la même
// échelle de 0 h à 24 h. Un bloc prévu ouvre ses autres départs ; un bloc mesuré, la fiche de
// l'équipement. Dans un volet large, le nom et l'heure sont à gauche ; sinon au-dessus du bloc.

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

export function Weather({ view, step, edges = true }: { view: DayView | undefined; step: number; edges?: boolean }) {
  const { language, t } = useI18n();
  const sky = view?.weather.sky ?? null;
  const hours = HOURS.filter((h) => h % step === 0).concat(edges ? [24] : []);
  return (
    <div className="nx-weather" data-sky={sky !== null}>
      {hours.map((hour) => {
        const item = skyAt(sky, hour);
        return (
          <span key={hour} style={{ left: pct(hour) }} data-edge={hour === 0 ? "start" : hour === 24 ? "end" : undefined}>
            {sky && (
              <>
                {item ? (
                  <Glyph name={skyIcon(item.condition) === "today" ? "sun" : skyIcon(item.condition)} size={20} />
                ) : (
                  <i />
                )}
                <b title={skyLabel(t, item?.condition ?? null)}>
                  {item?.temperature == null ? " " : `${kwh(item.temperature, 0)} ${sky.temperature_unit}`}
                </b>
              </>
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
  const [size, ref] = useSize();
  const aside = column && size.width >= 560;
  const track = size.width - (aside ? 148 : 0);
  const step = track >= 540 ? 3 : 6;
  const lines = dayLines(report, { solar: report?.solar ?? house.solar, battery: report?.battery ?? house.battery }, t);
  const shades = offPeak(report?.hours ?? []);
  return (
    <div ref={ref} className="nx-timeline" data-aside={aside}>
      <div className="nx-timeline-head">
        <Weather view={view} step={step} />
      </div>
      <div className="nx-timeline-body">
        <div className="nx-timeline-overlay" aria-hidden="true">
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
            ticks={[]}
            hideTicks
            insideAxis
            stops={HOURS.map((hour) => hour + 0.5)}
            read={(x) => hourReading(report, x, lines, language, t)}
          />
        </div>
        {!aside && <Legend lines={lines} />}
        <ul className="nx-rows">
          {rows.map((row) => (
            <Row key={row.id} row={row} day={report?.day ?? view?.day ?? ""} width={track} now={now} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function Row({ row, day, width, now }: { row: DayRow; day: string; width: number; now: number | null }) {
  const { language, t } = useI18n();
  const { open, go } = usePanel();
  const file = () =>
    row.key ? go({ view: "devices", device: row.key, tab: null }) : open({ kind: "energy", which: "battery" });
  const act = (item: Seg) => {
    if (row.type === "cycle" && item.cycle && (item.state === "planned" || item.state === "missed") && !item.carried) {
      open({ kind: "start", cycle: item.cycle, day });
    } else file();
  };
  const sides = labelSides(row.segs, width, t);
  return (
    <li className="nx-row" data-kind={row.kind ?? "OtherLoad"} data-sub={row.sub}>
      <Plain className="nx-row-name" onClick={file}>
        {!row.sub && <DeviceGlyph kind={row.kind} size={24} />}
        <b>{row.name}</b>
        <span data-state={row.state}>{row.when}</span>
      </Plain>
      <div className="nx-track">
        {row.segs.map((item, index) => {
          const label = segLabel(item, t);
          const from = Math.max(0, item.start);
          const to = Math.min(24, item.end);
          const title = `${row.name}, ${label}, ${clock(item.start * 60, language)} – ${clock(item.end * 60, language)}${item.end > 24.01 ? ` (${t("next.tomorrow_lower")})` : ""}`;
          return (
            <Plain
              key={`${item.start}-${item.state}-${item.sign}`}
              className="nx-seg"
              data-state={item.state}
              data-sign={item.sign}
              data-over={item.end > 24.01 ? "end" : item.carried ? "start" : undefined}
              style={{ left: pct(from), width: `max(6px, ${((to - from) / 24) * 100}%)` }}
              title={title}
              aria-label={title}
              onClick={() => act(item)}
            >
              {item.state === "running" && now !== null && (
                <i style={{ width: `${Math.max(0, Math.min(1, (now - item.start) / (item.end - item.start))) * 100}%` }} />
              )}
              {sides[index] && <span data-side={sides[index]}>{label}</span>}
            </Plain>
          );
        })}
      </div>
    </li>
  );
}
