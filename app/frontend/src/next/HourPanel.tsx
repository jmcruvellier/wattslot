// Une heure d'un jour, ouverte d'un clic sur ses courbes : ce que la maison a consommé et d'où cela
// venait, puis chaque équipement, prévu et mesuré, avec ses horaires à la minute. Même contenu que
// le détail d'une heure de la frise classique (plan/hourDetail.ts).

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { clock, kwh, longDate, percent, wholeHour } from "../plan/format";
import { hourDetails, type Detail } from "../plan/hourDetail";
import { capitalized, skyLabel, temperature } from "../plan/sky";
import type { Bar, Timeline } from "../plan/types";
import { useDay, useNowMinute, weatherAt } from "./data";
import { keyOf, kindOf, useHouse } from "./home";
import { DeviceGlyph } from "./icons";
import { usePanel } from "./panel";
import { Facts, Message, PeriodNav, Plain } from "./ui";
import { energyText } from "./units";

export default function HourPanel({ day, hour }: { day: string; hour: number }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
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
              t(item.measured ? "next.measured" : "next.planned"),
              item.price_eur_kwh !== null && `${twoPrices ? `${t(item.off_peak ? "next.source.off_peak" : "next.source.peak")}, ` : ""}${money(item.price_eur_kwh, { digits: 4 })}/kWh`,
              sky && [capitalized(skyLabel(t, sky.condition, sky.night)), temperature(sky.temperature, data.weather?.temperature_unit ?? "°C"), sky.past && sky.source === "forecast" && `(${t("next.weather_forecast")})`].filter(Boolean).join(" "),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <Facts
            items={[
              { label: t("next.consumption"), value: energy(item.consumption_kwh) },
              data.solar && { label: t("next.source.solar"), value: energy(item.solar_kwh) },
              data.battery && { label: t("next.from_battery"), value: energy(item.battery_kwh) },
              { label: t("next.bought_grid"), value: energy(item.import_kwh), help: item.cost_eur == null ? undefined : money(item.cost_eur, { digits: 2 }) },
              (item.export_kwh ?? 0) >= 0.005 && { label: t("next.sent"), value: energy(item.export_kwh) },
              data.battery && { label: t("next.battery_at", { time: wholeHour(hour + 1, language) }), value: item.soc_percent === null ? "—" : `${percent(item.soc_percent)} %` },
            ]}
          />
          <h3>{t("next.nav.devices")}</h3>
          <Devices lines={hourDetails(timeline, hour, data.when === "today" ? minute / 60 : null, t)} timeline={timeline} own={(key) => (item.measured ? data.device_hours?.[key]?.[hour] : undefined)} />
        </>
      )}
    </div>
  );
}

function Devices({ lines, timeline, own }: { lines: Detail[]; timeline: Partial<Timeline>; own: (key: string) => number | undefined }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const house = useHouse();
  const text = (bar: Bar) =>
    `${clock((bar.since_hour ?? bar.start_hour) * 60, language)}${bar.since_hour != null ? ` (${t("next.eve")})` : ""} – ${clock(bar.end_hour * 60, language)}, ${kwh(bar.whole_kwh ?? bar.energy_kwh)} kWh`;
  const known = lines.some((line) => own(keyOf(house, line.device) ?? "") !== undefined);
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
                        ` (${[shift !== 0 && `${shift > 0 ? "+" : "−"}${Math.abs(shift)} min`, gap !== null && `${gap > 0 ? "+" : "−"}${Math.abs(gap)} %`].filter(Boolean).join(", ")})`}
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
      <p className="nx-note">{t(known ? "next.hour_whole" : "next.hour_whole_planned")}</p>
    </>
  );
}
