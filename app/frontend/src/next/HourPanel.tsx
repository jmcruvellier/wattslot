// Une heure d'un jour, ouverte d'un clic sur ses courbes : ce que la maison a consommé et d'où cela
// venait, puis chaque équipement, prévu et mesuré, avec ses horaires à la minute. Même contenu que
// le détail d'une heure de la frise classique (plan/hourDetail.ts).

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { clock, duration, endClock, kwh, longDate, percentText, wholeHour } from "../plan/format";
import { hourDetails, type Detail } from "../plan/hourDetail";
import { capitalized, skyLabel, temperature } from "../plan/sky";
import type { Bar, Timeline } from "../plan/types";
import { useDay, useNowMinute, weatherAt, type DayReport, type OpenHour, type ReportHour } from "./data";
import { keyOf, kindOf, useHouse } from "./home";
import { DeviceGlyph } from "./icons";
import { usePanel } from "./panel";
import { hourState, levelAt, openMean, openOf, ownEnd, sameSpan } from "./openHours";
import { Facts, Message, PeriodNav, Plain } from "./ui";
import { fileOf, namesOf } from "./unmetered";
import { energyText } from "./units";

export default function HourPanel({ day, hour }: { day: string; hour: number }) {
  const { language, t } = useI18n();
  const { money, price } = useCurrency();
  const { open } = usePanel();
  const minute = useNowMinute();
  const { report, view } = useDay(day);
  const data = report.data;
  const name = (value: number) => `${wholeHour(value, language)} – ${wholeHour(value + 1, language)}`;
  const show = (value: number) => open({ kind: "hour", day, hour: value });
  const item = data?.hours.find((one) => one.hour === hour);
  const plan = view.data?.day === day ? view.data.timeline : undefined;
  // Un jour dont le plan n'est plus gardé : ce qui y a tourné, sans prévision.
  const timeline: Pick<Timeline, "rows"> & Partial<Timeline> = plan ?? { rows: (data?.rows ?? []).map((row) => ({ ...row, planned: [] })) };
  const sky = weatherAt(data?.weather, hour);
  const energy = (value: number | null | undefined) => energyText(value ?? null, 2);
  const started = openOf(data, item);
  const twoPrices = new Set(data?.hours.map((one) => one.price_eur_kwh)).size === 2;
  return (
    <div className="nx-hour">
      <header className="nx-pane-head nx-pane-head-stacked">
        <h2>{t("next.hour_detail")}</h2>
        <small>{capitalized(longDate(day, language))}</small>
      </header>
      <PeriodNav
        label={name(hour)}
        previous={hour > 0 ? () => show(hour - 1) : null}
        next={hour < 23 ? () => show(hour + 1) : null}
        options={{ value: String(hour), items: Array.from({ length: 24 }, (_, value) => ({ value: String(value), label: name(value) })), onChange: (value) => show(Number(value)) }}
      />
      {!data || !item ? (
        <Message title={t(report.loading ? "next.loading" : data ? "next.no_hour" : "next.unavailable")} />
      ) : (
        <>
          <p className="nx-note">
            {[
              hourState(item, started, language, t),
              item.price_eur_kwh !== null && `${twoPrices ? `${t(item.off_peak ? "next.source.off_peak" : "next.source.peak")}, ` : ""}${price(item.price_eur_kwh)}/kWh`,
              sky && [capitalized(skyLabel(t, sky.condition, sky.night)), temperature(sky.temperature, data.weather?.temperature_unit ?? "°C"), sky.past && sky.source === "forecast" && `(${t("next.weather_forecast")})`].filter(Boolean).join(" "),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {started ? (
            <OpenHourTable report={data} item={item} open={started} />
          ) : (
          <Facts
            items={[
              { label: t("next.consumption"), value: energy(item.consumption_kwh) },
              data.solar && { label: t("next.source.solar"), value: energy(item.solar_kwh) },
              data.battery && { label: t("next.from_battery"), value: energy(item.battery_kwh) },
              { label: t("next.bought_grid"), value: energy(item.import_kwh), help: item.cost_eur == null ? undefined : money(item.cost_eur) },
              (item.export_kwh ?? 0) >= 0.005 && { label: t("next.sent"), value: energy(item.export_kwh) },
              data.battery && { label: t("next.battery_at", { time: wholeHour(hour + 1, language) }), value: item.soc_percent === null ? "—" : percentText(item.soc_percent) },
            ]}
          />
          )}
          <h3>
            {t("next.nav.devices")}{"\u00a0"}<Help text={t(item.measured ? "next.hour_whole" : "next.hour_whole_planned")} about={t("next.nav.devices")} />
          </h3>
          <Devices lines={hourDetails(timeline, hour, data.when === "today" ? minute / 60 : null, t)} timeline={timeline} past={data.when === "past"} own={(key) => (item.measured ? data.device_hours?.[key]?.[hour] : undefined)} />
          <Estimates report={data} hour={hour} />
        </>
      )}
    </div>
  );
}

/** Équipements sans capteur : la part estimée de cette heure, ou celle que sa prévision contient. */
function Estimates({ report, hour }: { report: DayReport; hour: number }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const measured = (report.estimates ?? []).flatMap((item) => {
    const kwh = report.estimate_hours?.[item.key]?.[hour] ?? 0;
    return kwh >= 0.005 ? [{ item, kwh, linked: item.linked, usual: false }] : [];
  });
  const planned = (report.unmetered_rows ?? []).flatMap((item) => {
    const kwh = item.planned_hours[hour] ?? 0;
    return kwh >= 0.005 ? [{ item, kwh, linked: null, usual: true }] : [];
  });
  const found = [...measured, ...planned];
  if (found.length === 0) return null;
  return (
    <ul className="nx-list">
      {found.map(({ item, kwh, linked, usual }) => (
        <li key={item.key}>
          <Plain onClick={() => go({ view: "devices", device: linked ?? fileOf(item.key), tab: null })}>
            <DeviceGlyph kind={item.icon} size={28} />
            <span>
              <b>{namesOf(item.names)}</b>
              <small>{t(item.devices.length > 1 ? "next.unmetered.unknown_split" : usual ? "next.unmetered.usual" : "next.unmetered.estimated")}</small>
            </span>
            <strong>{`≈\u00a0${energyText(kwh, 2)}`}</strong>
          </Plain>
        </li>
      ))}
    </ul>
  );
}

/** L'heure entamée : ce qui est déjà mesuré, à côté de la prévision sur les mêmes minutes, puis de
 * celle de l'heure entière. Jamais une somme : une énergie partielle ne se compare pas à celle d'une
 * heure. */
function OpenHourTable({ report, item, open }: { report: DayReport; item: ReportHour; open: OpenHour }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const energy = (value: number | null | undefined) => energyText(value ?? null, 2);
  const level = (value: number | null | undefined) => (value == null ? "—" : percentText(value));
  const mean = (key: Parameters<typeof openMean>[1]) => energy(openMean(open, key)?.kwh);
  const sold = open.sold?.kwh ?? 0;
  const same = (planned: number | null | undefined, key: Parameters<typeof openMean>[1]) => sameSpan(planned ?? null, openMean(open, key), open, energy);
  const ends = [open.production, open.consumption, open.bought, open.sold, open.soc];
  const [sun, home, bought, sent, soc] = ends.map((own) => ownEnd(own, open, language, t));
  const rows: (false | [string, string, string, string, string?, string?])[] = [
    report.solar && [t("next.solar_production"), mean("production"), same(item.production_kwh, "production"), energy(item.production_kwh), sun],
    [t("next.consumption"), mean("consumption"), same(item.consumption_kwh, "consumption"), energy(item.consumption_kwh), home],
    report.solar && [t("next.source.solar"), "—", "—", energy(item.solar_kwh)],
    report.battery && [t("next.from_battery"), "—", "—", energy(item.battery_kwh)],
    [t("next.bought_grid"), mean("bought"), same(item.import_kwh, "bought"), energy(item.import_kwh), bought, item.cost_eur == null ? undefined : money(item.cost_eur)],
    (sold >= 0.005 || (item.export_kwh ?? 0) >= 0.005) && [t("next.sent"), mean("sold"), same(item.export_kwh, "sold"), energy(item.export_kwh), sent],
    report.battery && [t("next.battery_level"), level(open.soc?.percent), "—", levelAt(item.soc_percent, item.hour, language, t), soc],
  ];
  return (
    <>
      <table className="nx-table nx-open-hour">
        <thead>
          <tr>
            <td />
            <th scope="col">{hourState(item, open, language, t)}</th>
            <th scope="col">{t("next.hour_planned_same")}</th>
            <th scope="col">{t("next.hour_planned_whole")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(
            (row) =>
              row && (
                <tr key={row[0]}>
                  <th scope="row">{row[0]}</th>
                  <td>
                    <b>{row[1]}</b>
                    {row[4] && <small>{row[4]}</small>}
                  </td>
                  <td>{row[2]}</td>
                  <td>
                    {row[3]}
                    {row[5] && <small>{row[5]}</small>}
                  </td>
                </tr>
              ),
          )}
        </tbody>
      </table>
      <p className="nx-note">{t("next.hour_open_note")}</p>
    </>
  );
}

function Devices({ lines, timeline, past, own }: { lines: Detail[]; timeline: Partial<Timeline>; past: boolean; own: (key: string) => number | undefined }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const house = useHouse();
  const text = (bar: Bar) =>
    `${clock((bar.since_hour ?? bar.start_hour) * 60, language)}${bar.since_hour != null ? ` (${t(past ? "next.day_before" : "next.eve")})` : ""} – ${endClock(bar.end_hour * 60, language)}, ${kwh(bar.whole_kwh ?? bar.energy_kwh)} kWh`;
  if (lines.length === 0) return <p className="nx-note">{t("plan.timeline.detail.none")}</p>;
  return (
    <>
      <ul className="nx-list">
        {lines.map((line) => {
          const battery = timeline.rows?.find((row) => row.device === line.device)?.kind === "battery";
          const key = battery ? null : keyOf(house, line.device);
          const { planned, actual } = line;
          const energy = key ? own(key) : undefined; // celle du compteur pendant cette heure
          const shift = line.cycle && planned && actual && !planned.carried ? Math.round((actual.start_hour - planned.start_hour) * 60) : 0;
          const status = planned && actual && timeline.statuses?.find((one) => one.device === (planned.cycle ?? line.device));
          const gap = (line.cycle && status ? status.energy_gap_percent : line.gapPercent) ?? null;
          return (
            <li key={line.key}>
              <Plain disabled={!key} onClick={() => key && go({ view: "devices", device: key, tab: null })}>
                <DeviceGlyph kind={battery ? "Battery" : key ? kindOf(house, key) : null} size={28} />
                <span>
                  <b>
                    {line.name}
                    {line.what && `, ${line.what}`}
                  </b>
                  {actual && (
                    <small>
                      {t("next.measured")} {text(actual)}
                      {(shift !== 0 || gap !== null) &&
                        ` (${[shift !== 0 && `${shift > 0 ? "+" : "−"}${duration(Math.abs(shift), language)}`, gap !== null && `${gap > 0 ? "+" : "−"}${percentText(Math.abs(gap))}`].filter(Boolean).join(", ")})`}
                    </small>
                  )}
                  {planned && (
                    <small>
                      {t("next.planned")} {text(planned)}
                    </small>
                  )}
                </span>
                {energy !== undefined ? (
                  <strong>
                    {energyText(energy, 2)}
                    <small>{t("next.hour_energy")}</small>
                  </strong>
                ) : null}
              </Plain>
            </li>
          );
        })}
      </ul>
    </>
  );
}
