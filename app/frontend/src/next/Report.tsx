// Bilan : un jour, un mois ou une année. La consommation par source en maison à étages, ce
// qu'elle a coûté, puis heure par heure (ou jour par jour), par équipement et face à la prévision.
// Le bilan d'un jour est le même dans Planning › Journée. Les totaux viennent du serveur
// (house_history) ; ce qui manque reste « — », et les heures sans mesure sont dites.

import { useState } from "react";

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import PhasesCard from "../plan/PhasesCard";
import { clock, kwh, longDate, percent, wholeHour } from "../plan/format";
import { QualityBadge } from "../plan/QualityBadge";
import { capitalized } from "../plan/sky";
import type { CardLine, DayView, LineKey } from "../plan/types";
import { shiftDay, useApi, useDay, useNowMinute, type Balance, type DayReport, type DeviceEnergy, type PeriodReport, type ReportHour, type Unmeasured } from "./data";
import { kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { COLORS, floors, STACK, sum } from "./model";
import { usePanel } from "./panel";
import { DayCurves, WeatherStrip } from "./Planning";
import Plot, { type Column } from "./Plot";
import type { Period } from "./routes";
import { useShell } from "./shell";
import { Btn, Facts, Message, PeriodNav, Plain, Split, Tabs } from "./ui";

export function StackedHouse({ balance }: { balance: Balance }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<string | null>(null);
  const items = floors(balance, t);
  const total = balance.consumption_kwh;
  if (total === null || items.length === 0) return <Message title={t("next.no_measure_period")} />;
  const sum = items.reduce((all, item) => all + item.value, 0);
  const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((value) => sum / value <= 3) ?? 10000;
  const ticks = Array.from({ length: Math.floor(sum / step) + 1 }, (_, i) => i * step);
  // Milieu de chaque étage et de chaque nom, en % depuis le haut : le fil relie les deux.
  const middle = (index: number) => {
    const above = items.slice(0, index).reduce((all, item) => all + item.value, 0);
    return ((above + items[index].value / 2) / sum) * 100;
  };
  return (
    <div className="nx-stack">
      <svg className="nx-roof" viewBox="0 0 320 44" preserveAspectRatio="none" aria-hidden="true">
        <path className="nx-chimney" d="M250 3h30v32h-30z" />
        <path d="M0 44 160 0l160 44z" />
      </svg>
      <strong className="nx-roof-total">{kwh(total, 1)} kWh</strong>
      <div className="nx-stack-axis" aria-hidden="true">
        {ticks.map((value) => (
          <i key={value} style={{ bottom: `${(value / sum) * 100}%` }}>
            {kwh(value, step < 1 ? 1 : 0)}
          </i>
        ))}
      </div>
      <div className="nx-floors">
        {items.map((item) => (
          <Plain
            key={item.key}
            style={{ flex: `${item.value} 0 0`, background: item.color }}
            aria-pressed={chosen === item.key}
            aria-label={`${item.label}, ${kwh(item.value, 1)} kWh, ${percent((item.value / sum) * 100)} %`}
            onClick={() => setChosen(chosen === item.key ? null : item.key)}
          />
        ))}
      </div>
      <svg className="nx-leaders" viewBox="0 0 30 100" preserveAspectRatio="none" aria-hidden="true">
        {items.map((item, index) => {
          const [y0, y1] = [middle(index), ((index + 0.5) / items.length) * 100];
          return <path key={item.key} data-on={chosen === item.key} d={`M0 ${y0}H8L22 ${y1}H30`} />;
        })}
      </svg>
      <div className="nx-floor-names">
        {items.map((item) => (
          <Plain key={item.key} data-on={chosen === item.key} onClick={() => setChosen(chosen === item.key ? null : item.key)}>
            <span>{item.label}</span>
            <b>{chosen === item.key ? `${percent((item.value / sum) * 100)} %` : `${kwh(item.value, 1)} kWh`}</b>
          </Plain>
        ))}
      </div>
    </div>
  );
}

/** Coût, ce qu'il aurait été sans soleil ni batterie, et comment on le calcule. */
function CostPane({ balance, solar, battery, footnote }: { balance: Balance; solar: boolean; battery: boolean; footnote: string }) {
  const { t } = useI18n();
  const { money } = useCurrency();
  const [how, setHow] = useState(false);
  const saved = balance.reference_cost_eur !== null && balance.cost_eur !== null ? balance.reference_cost_eur - balance.cost_eur : null;
  const euro = (value: number | null) => (value === null ? "—" : money(value, { digits: 2 }));
  const own = solar || battery;
  const bought =
    balance.cost_eur === null ? null : balance.cost_eur - (balance.subscription_eur ?? 0) + (balance.export_income_eur ?? 0);
  return (
    <div className="nx-cost">
      <p className="nx-cost-value">
        <strong>{euro(balance.cost_eur)}</strong>
        {own && saved !== null && <small>{t("next.instead_of", { amount: euro(balance.reference_cost_eur) })}</small>}
      </p>
      <p className="nx-cost-line">
        {own && saved !== null && (
          <>
            <b>{t(saved >= 0 ? "next.saved" : "next.extra", { amount: euro(Math.abs(saved)) })}</b>{" "}
            {t(solar && battery ? "next.saved_both" : solar ? "next.saved_solar" : "next.saved_battery")}{" "}
          </>
        )}
        <Plain className="nx-link" aria-expanded={how} onClick={() => setHow(!how)}>
          {t(how ? "next.how_close" : "next.how")}
        </Plain>
      </p>
      {how ? (
        <div className="nx-how">
          <Facts
            items={[
              { label: t("next.calc.bought"), value: euro(bought), help: balance.import_kwh === null ? undefined : `${kwh(balance.import_kwh, 1)} kWh` },
              (balance.subscription_eur ?? 0) > 0 && { label: t("next.calc.subscription"), value: euro(balance.subscription_eur) },
              (balance.export_income_eur ?? 0) > 0 && {
                label: t("next.calc.sold"),
                value: `− ${euro(balance.export_income_eur)}`,
                help: `${kwh(balance.export_kwh, 1)} kWh`,
              },
              { label: t("next.calc.total"), value: euro(balance.cost_eur) },
              own && { label: t("next.calc.reference"), value: euro(balance.reference_cost_eur), help: t("next.calc.reference_help") },
            ]}
          />
          {balance.hours_priced < balance.hours && (
            <p className="nx-note">{t("next.calc.unpriced", { count: balance.hours - balance.hours_priced })}</p>
          )}
        </div>
      ) : (
        <StackedHouse balance={balance} />
      )}
      <footer className="nx-foot">
        {!how && <p>{t("next.floors_help")}</p>}
        <small>{footnote}</small>
        {balance.hours_missing > 0 && <small className="nx-missing">{t("next.hours_missing", { count: balance.hours_missing })}</small>}
      </footer>
    </div>
  );
}

const SOURCES: { key: string; color: string; label: string }[] = [
  { key: "solar", color: STACK.solar, label: "next.source.solar" },
  { key: "battery", color: STACK.battery, label: "next.battery" },
  { key: "grid", color: STACK.high, label: "next.grid" },
];

function SourceKeys({ battery, solar }: { battery: boolean; solar: boolean }) {
  const { t } = useI18n();
  return (
    <div className="nx-keys">
      {SOURCES.filter((item) => (item.key !== "battery" || battery) && (item.key !== "solar" || solar)).map((item) => (
        <span key={item.key}>
          <i style={{ background: item.color }} />
          {t(item.label)}
        </span>
      ))}
    </div>
  );
}

function Autonomy({ balance }: { balance: Balance }) {
  const { t } = useI18n();
  if (balance.autonomy_percent === null) return null;
  return (
    <div className="nx-autonomy">
      <span>{t("next.autonomy")}</span>
      <b>{percent(balance.autonomy_percent)} %</b>
      <i>
        <u style={{ width: `${balance.autonomy_percent}%` }} />
      </i>
      <small>{t("next.autonomy_help")}</small>
    </div>
  );
}

/** Consommation par source au-dessus, échanges avec le réseau au-dessous, à la même échelle de temps. */
function EnergyColumns({
  slots,
  domain,
  ticks,
  solar,
  battery,
}: {
  slots: { from: number; to: number; title: string; faded: boolean; solar: number | null; battery: number | null; grid: number | null; bought: number | null; sold: number | null }[];
  domain: [number, number];
  ticks: { x: number; label: string }[];
  solar: boolean;
  battery: boolean;
}) {
  const { t } = useI18n();
  const middle = (slot: (typeof slots)[number]) => (slot.from + slot.to) / 2;
  const at = (x: number) => slots.find((slot) => x >= slot.from && x < slot.to);
  const value = (energy: number | null) => (energy === null ? "—" : `${kwh(energy, energy >= 100 ? 0 : 2)} kWh`);
  const uses: Column[] = slots.map((slot) => ({
    from: slot.from,
    to: slot.to,
    faded: slot.faded,
    parts: [
      { key: "solar", color: STACK.solar, value: slot.solar ?? 0 },
      { key: "battery", color: STACK.battery, value: slot.battery ?? 0 },
      { key: "grid", color: STACK.high, value: slot.grid ?? 0 },
    ],
  }));
  const trades: Column[] = slots.map((slot) => ({
    from: slot.from,
    to: slot.to,
    faded: slot.faded,
    parts: [
      { key: "bought", color: STACK.high, value: slot.bought ?? 0 },
      { key: "sold", color: STACK.solar, value: -(slot.sold ?? 0) },
    ],
  }));
  const stops = slots.map(middle);
  return (
    <>
      <h3>{t("next.by_source")}</h3>
      <SourceKeys solar={solar} battery={battery} />
      <Plot
        label={t("next.by_source")}
        unit="kWh"
        domain={domain}
        columns={uses}
        ticks={ticks}
        stops={stops}
        min={0.5}
        read={(x) => {
          const slot = at(x);
          if (!slot) return null;
          return {
            title: slot.title,
            rows: [
              ...(solar ? [{ label: t("next.source.solar"), value: value(slot.solar), color: STACK.solar }] : []),
              ...(battery ? [{ label: t("next.battery"), value: value(slot.battery), color: STACK.battery }] : []),
              { label: t("next.grid"), value: value(slot.grid), color: STACK.high },
            ],
          };
        }}
      />
      <h3>{t("next.exchanges")}</h3>
      <div className="nx-keys">
        <span>
          <i style={{ background: STACK.high }} />
          {t("next.bought")}
        </span>
        {solar && (
          <span>
            <i style={{ background: STACK.solar }} />
            {t("next.sold")}
          </span>
        )}
      </div>
      <Plot
        label={t("next.exchanges")}
        unit="kWh"
        domain={domain}
        columns={trades}
        ticks={ticks}
        stops={stops}
        min={0.5}
        read={(x) => {
          const slot = at(x);
          if (!slot) return null;
          return {
            title: slot.title,
            rows: [
              { label: t("next.bought"), value: value(slot.bought), color: STACK.high },
              ...(solar ? [{ label: t("next.sold"), value: value(slot.sold), color: STACK.solar }] : []),
            ],
          };
        }}
      />
    </>
  );
}

function SunFacts({ balance }: { balance: Balance }) {
  const { t } = useI18n();
  const value = (energy: number | null) => (energy === null ? "—" : `${kwh(energy, 1)} kWh`);
  return (
    <>
      <h3>{t("next.the_sun")}</h3>
      <Facts
        items={[
          { label: t("next.produced"), value: value(balance.production_kwh) },
          { label: t("next.sent"), value: value(balance.export_kwh) },
          {
            label: t("next.self_consumed"),
            value: balance.self_consumption_percent === null ? "—" : `${percent(balance.self_consumption_percent)} %`,
          },
        ]}
      />
    </>
  );
}

/** Consommation d'un jour, son origine et les échanges avec le réseau, en un seul graphique : la
 * maison au-dessus de zéro, l'envoi au réseau au-dessous. La charge achetée pour la batterie se
 * pose sur la colonne, d'une autre couleur : elle n'est pas dans la consommation. */
function ConsumptionPane({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const { balance, hours, when, solar, battery } = report;
  // Un jour à venir part du niveau prévu à la fin de la veille.
  const eve = useApi<DayReport>(battery && when === "future" ? `api/history/day/${shiftDay(report.day, -1)}?lang=${language}` : null, 0);
  const first = report.soc_start_percent ?? eve.data?.hours.at(-1)?.soc_percent ?? null;
  const last = hours.at(-1)?.soc_percent ?? null;
  const energy = (value: number | null | undefined, digits = 1) => (value == null ? "—" : `${kwh(value, digits)} kWh`);
  const share = (value: number | null) => (value === null ? "—" : `${percent(value)} %`);
  const charged = hours.some((item) => (item.grid_charge_kwh ?? 0) > 0.005);
  const sells = solar || (balance.export_kwh ?? 0) > 0.05;
  const own = solar || battery;
  const known = hours.some((item) => item.consumption_kwh !== null || item.import_kwh !== null);
  const parts = [
    solar && { key: "solar", color: STACK.solar, label: t("next.source.solar"), value: (item: ReportHour) => item.solar_kwh },
    battery && { key: "battery", color: STACK.battery, label: t("next.battery"), value: (item: ReportHour) => item.battery_kwh },
    { key: "grid", color: STACK.high, label: t("next.bought_home"), value: (item: ReportHour) => item.grid_kwh },
    charged && { key: "charge", color: STACK.charge, label: t("next.bought_battery"), value: (item: ReportHour) => item.grid_charge_kwh ?? null },
    sells && { key: "sold", color: STACK.solar, label: t("next.sent_below"), value: (item: ReportHour) => item.export_kwh, below: true },
  ].filter((part) => part !== false);
  // Rien d'envoyé de tout le jour : ni trait ni légende ; la lecture et le total le disent.
  const drawn = parts.filter((part) => !part.below || hours.some((item) => (item.export_kwh ?? 0) > 0.02));
  const suffix = when === "past" ? "" : when === "today" ? "_estimated" : "_planned";
  const note = [
    when === "past" ? t("next.all_measured") : when === "future" ? t("next.all_planned") : t("next.measured_until", { time: wholeHour(report.measured_until ?? 0, language) }),
    balance.hours_missing > 0 ? t("next.hours_missing", { count: balance.hours_missing }) : null,
  ];
  return (
    <div className="nx-consumption nx-day-energy">
      <div className="nx-day-totals">
        <p>
          <span>{t(`next.total_consumption${suffix}`)}</span>
          <b>{energy(balance.consumption_kwh)}</b>
        </p>
        {own && (
          <p>
            <span>{t(`next.day_autonomy${suffix}`)}</span>
            <b>{share(balance.autonomy_percent)}</b>
            {balance.autonomy_percent !== null && (
              <i>
                <u style={{ width: `${balance.autonomy_percent}%` }} />
              </i>
            )}
            <small>{t("next.autonomy_help")}</small>
          </p>
        )}
      </div>
      <h3>{t("next.energy_chart")}</h3>
      {known ? (
        <>
          <div className="nx-keys">
            {drawn.map((part) => (
              <span key={part.key} data-below={part.below}>
                <i style={part.below ? { borderColor: part.color } : { background: part.color }} />
                {part.label}
              </span>
            ))}
            {when === "today" && (
              <span className="nx-key-planned">
                <i />
                {t("next.planned")}
              </span>
            )}
          </div>
          <Plot
            label={t("next.energy_chart")}
            unit="kWh"
            domain={[0, 24]}
            ticks={[0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
            stops={hours.map((item) => item.hour + 0.5)}
            min={0.5}
            tight
            columns={hours.map((item) => ({
              from: item.hour,
              to: item.hour + 1,
              faded: !item.measured,
              parts: drawn.map((part) => ({ key: part.key, color: part.color, value: (part.value(item) ?? 0) * (part.below ? -1 : 1), outline: part.below })),
            }))}
            read={(x) => {
              const item = hours.find((one) => one.hour === Math.floor(x));
              if (!item) return null;
              return {
                title: `${wholeHour(item.hour, language)} – ${wholeHour(item.hour + 1, language)} · ${t(item.measured ? "next.measured" : "next.planned")}`,
                rows: [
                  { label: t("next.house"), value: energy(item.consumption_kwh, 2) },
                  ...parts.map((part) => ({ label: part.below ? t("next.sent") : part.label, value: energy(part.value(item), 2), color: part.color })),
                ],
              };
            }}
          />
        </>
      ) : (
        <Message title={t(when === "future" ? "next.no_plan_day" : "next.no_measure_day")} />
      )}
      <Facts
        items={[
          { label: t("next.bought_grid"), value: energy(balance.import_kwh) },
          sells && { label: t("next.sent"), value: energy(balance.export_kwh) },
          solar && { label: t("next.solar_production"), value: energy(balance.production_kwh) },
          solar && { label: t("next.self_consumption"), value: share(balance.self_consumption_percent) },
          battery && { label: t("next.battery_start"), value: share(first) },
          battery && { label: t(when === "past" ? "next.battery_end" : "next.battery_end_planned"), value: share(last) },
        ]}
      />
      <p className="nx-note">{note.filter(Boolean).join(" ")}</p>
    </div>
  );
}

/** Équipements de la période, du plus gros au plus petit ; le reste de la maison prend son rang. */
export function DevicesPane({ devices, unmeasured, note }: { devices: DeviceEnergy[]; unmeasured: Unmeasured | null; note?: string }) {
  const { t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const { go } = usePanel();
  const rest = unmeasured && { ...unmeasured, key: null, name: t("next.unmeasured"), kind: "", cycles: null };
  const shown = [...devices, ...(rest ? [rest] : [])]
    .filter((item) => (item.energy_kwh ?? 0) >= 0.05)
    .sort((a, b) => (b.energy_kwh ?? 0) - (a.energy_kwh ?? 0));
  if (shown.length === 0) return <Message title={t("next.no_device_energy")} />;
  const most = Math.max(...shown.map((item) => item.energy_kwh ?? 0));
  return (
    <>
      <ul className="nx-list nx-energy-list">
        {shown.map(({ key, ...item }) => {
          const line = (
            <>
              <DeviceGlyph kind={(key && kindOf(house, key)) ?? item.kind} size={28} />
              <span>
                <b>{item.name}</b>
                <i style={{ width: `${((item.energy_kwh ?? 0) / most) * 100}%` }} />
                <small>
                  {[
                    `${kwh(item.energy_kwh, 1)} kWh`,
                    item.cycles ? t(item.cycles === 1 ? "next.cycles_one" : "next.cycles_other", { count: item.cycles }) : null,
                    item.solar_percent !== null && house.solar ? t("next.solar_share", { percent: percent(item.solar_percent) }) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </span>
              <strong>{item.cost_eur === null ? "—" : money(item.cost_eur, { digits: 2 })}</strong>
            </>
          );
          return key === null ? (
            <li key="unmeasured" className="nx-note-row is-rest">
              {line}
            </li>
          ) : (
            <li key={key}>
              <Plain onClick={() => go({ view: "devices", device: key, tab: null })}>{line}</Plain>
            </li>
          );
        })}
      </ul>
      {note && <p className="nx-note">{note}</p>}
      {rest && shown.includes(rest) && <p className="nx-note">{t("next.unmeasured_note")}</p>}
    </>
  );
}

const COMPARED: LineKey[] = ["production", "consumption", "grid_import", "grid_export", "charge", "discharge", "soc_max", "soc"];

/** La prévision du jour : face au mesuré pour hier et aujourd'hui, seule pour un jour à venir. */
function ForecastPane({ report, view }: { report: DayReport; view: DayView | undefined }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  if (!view) return <Message title={t(report.when === "future" ? "next.no_plan_day" : "next.forecast_not_kept")} />;
  const energy = (value: number | null | undefined) => (value == null ? "—" : `${kwh(value, 1)} kWh`);
  const capacity = view.battery_capacity_kwh;
  const amount = (line: CardLine, value: number | null) =>
    (line.key === "soc" || line.key === "soc_max") && value !== null && capacity ? `${percent((value / capacity) * 100)} %` : energy(value);
  const compared = COMPARED.map((key) => (view.cards?.day ?? view.cards?.at_reading)?.find((line) => line.key === key)).filter(
    (line): line is CardLine =>
      line !== undefined && (report.solar || !["production", "grid_export"].includes(line.key)) && (report.battery || !["charge", "discharge", "soc", "soc_max"].includes(line.key)),
  );
  const { balance } = report;
  return (
    <div className="nx-forecast">
      <div className="nx-forecast-intro">
        <p>{t(report.when === "future" ? "next.forecast_future" : "next.forecast_compare")}</p>
        {view.forecast_quality && <QualityBadge quality={view.forecast_quality} />}
      </div>
      {report.when !== "future" && compared.length > 0 ? (
        <table className="nx-table">
          <thead>
            <tr>
              <th scope="col">{t("next.quantity")}</th>
              <th scope="col">{t("next.first_forecast")}</th>
              <th scope="col">{t(report.when === "today" ? "next.now_expected" : "next.measured")}</th>
            </tr>
          </thead>
          <tbody>
            {compared.map((line) => (
              <tr key={line.key}>
                <th scope="row">{t(`next.line.${line.key}`)}</th>
                <td>{amount(line, line.estimated_kwh)}</td>
                <td>
                  <b>{amount(line, line.measured_kwh)}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Facts
          items={[
            { label: t("next.cost_estimated"), value: balance.cost_eur === null ? "—" : money(balance.cost_eur, { digits: 2 }) },
            { label: t("next.line.consumption"), value: energy(balance.consumption_kwh) },
            report.solar && {
              label: t("next.line.production"),
              value: energy(view.weather.production_kwh ?? view.summary.production_kwh),
              help: view.weather.best_kwh && view.weather.share_percent !== null ? t("next.share_of_best", { percent: percent(view.weather.share_percent), days: view.weather.best_days ?? 0 }) : undefined,
            },
            { label: t("next.line.grid_import"), value: energy(balance.import_kwh) },
            report.solar && { label: t("next.line.grid_export"), value: energy(balance.export_kwh) },
            report.battery && { label: t("next.line.charge"), value: energy(balance.charge_kwh) },
            report.battery && { label: t("next.line.discharge"), value: energy(balance.discharge_kwh) },
            report.battery && {
              label: t("next.line.soc_max"),
              value: `${percent(view.summary.soc_max_percent)} %`,
              help: t("next.at_time", { time: clock(view.summary.soc_max_hour * 60, language) }),
            },
            report.battery && { label: t("next.line.soc"), value: `${percent(view.summary.soc_end_percent)} %` },
          ]}
        />
      )}
      {view.departure && report.battery && (
        <p className="nx-note">
          {t("next.departure", { percent: percent(view.departure.soc_percent) })}
          {view.departure.expected_percent !== null && ` ${t("next.departure_expected", { percent: percent(view.departure.expected_percent) })}`}
        </p>
      )}
      {view.recommendation && <p className="nx-note nx-lines">{view.recommendation}</p>}
      <PhasesCard view={view} />
    </div>
  );
}

function useDayFootnote(report: DayReport | undefined, now: number | null): string {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const { today } = useShell();
  const before = useApi<DayReport>(report?.when === "today" ? `api/history/day/${shiftDay(today, -1)}?lang=${language}` : null, 0);
  if (!report) return "";
  if (report.when === "future") return t("next.all_planned");
  if (report.when === "past") return t("next.all_measured");
  const parts: string[] = [];
  const [cost, former] = [report.balance.cost_eur, before.data?.balance.cost_eur ?? null];
  if (cost !== null && former !== null && before.data?.balance.hours_missing === 0) {
    const gap = cost - former;
    parts.push(t(gap <= 0 ? "next.less_than_yesterday" : "next.more_than_yesterday", { amount: money(Math.abs(gap), { digits: 2 }) }));
  }
  const until = report.measured_until ?? now;
  if (until !== null) parts.push(t("next.measured_until", { time: wholeHour(Math.floor(until), language) }));
  return parts.join(" ");
}

type DayTab = "cost" | "consumption" | "devices" | "forecast";

function DayTabContent({ tab, report, view, footnote }: { tab: DayTab; report: DayReport; view: DayView | undefined; footnote: string }) {
  const { t } = useI18n();
  if (tab === "cost") return <CostPane balance={report.balance} solar={report.solar} battery={report.battery} footnote={footnote} />;
  if (tab === "consumption") return <ConsumptionPane report={report} />;
  if (tab === "devices") {
    return <DevicesPane devices={report.devices} unmeasured={report.unmeasured} note={t(report.when === "today" ? "next.devices_so_far" : report.when === "future" ? "next.devices_planned" : "next.devices_cost")} />;
  }
  return <ForecastPane report={report} view={view} />;
}

/** Bilan d'un jour, à droite de Journée (et plein écran sur téléphone). */
export function DaySummary({ day, heading }: { day: string; heading: string }) {
  const { t } = useI18n();
  const minute = useNowMinute();
  const [tab, setTab] = useState<DayTab>("cost");
  const { report, view } = useDay(day);
  const footnote = useDayFootnote(report.data, minute / 60);
  const future = report.data?.when === "future";
  return (
    <div className="nx-summary">
      <header className="nx-pane-head">
        <h2>{future ? t("next.day_forecast") : heading}</h2>
      </header>
      <Tabs
        label={heading}
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "cost", label: t("next.tab.cost") },
          { key: "consumption", label: t("next.consumption") },
          { key: "devices", label: t("next.nav.devices") },
          { key: "forecast", label: t("next.tab.forecast") },
        ]}
      />
      {report.data ? (
        <div className="nx-tab-body">
          <DayTabContent tab={tab} report={report.data} view={view.data?.day === day ? view.data : undefined} footnote={footnote} />
        </div>
      ) : (
        <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
      )}
    </div>
  );
}

// --------------------------------------------------------------------- Bilan

export function ReportScreen({ period, start }: { period: Period; start: string | null }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const tabs = (
    <Tabs
      label={t("next.nav.report")}
      value={period}
      onChange={(key) => go({ view: "report", period: key, start: null })}
      tabs={[
        { key: "day", label: t("next.period.day") },
        { key: "month", label: t("next.period.month") },
        { key: "year", label: t("next.period.year") },
      ]}
    />
  );
  return period === "day" ? <DayReportScreen key="day" tabs={tabs} start={start} /> : <PeriodScreen key={period} period={period} tabs={tabs} start={start} />;
}

/** Téléphone : coût et détail se suivent en onglets au lieu de deux volets. */
function PhoneMore({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <Plain className="nx-phone-link" onClick={onOpen}>
      {t("next.the_detail")} <Glyph name="chevron-right" size={18} />
    </Plain>
  );
}

function DayReportScreen({ tabs, start }: { tabs: React.ReactNode; start: string | null }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { today } = useShell();
  const minute = useNowMinute();
  const day = start ?? today;
  const [tab, setTab] = useState<"curve" | "devices" | "forecast">("curve");
  const [phone, setPhone] = useState(false);
  const { report, view } = useDay(day);
  const shown = view.data?.day === day ? view.data : undefined;
  const footnote = useDayFootnote(report.data, minute / 60);
  const open = (next: string) => go({ view: "report", period: "day", start: next === today ? null : next });
  const name = day === today ? t("plan.tabs.today") : day === shiftDay(today, -1) ? t("plan.tabs.yesterday") : capitalized(longDate(day, language));
  return (
    <Split
      name="report"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-report">
          {tabs}
          <PeriodNav
            label={name}
            previous={() => open(shiftDay(day, -1))}
            next={day < today ? () => open(shiftDay(day, 1)) : null}
            date={{ value: day, max: today, onChange: open }}
          />
          <WeatherStrip view={shown} />
          {report.data ? (
            <CostPane balance={report.data.balance} solar={report.data.solar} battery={report.data.battery} footnote={footnote} />
          ) : (
            <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
          )}
          <PhoneMore onOpen={() => setPhone(true)} />
        </div>
      }
      right={
        <div className="nx-summary">
          <header className="nx-pane-head nx-pane-head-stacked">
            <h2>{t("next.the_detail")}</h2>
            <small>{name}</small>
          </header>
          <Tabs
            label={t("next.the_detail")}
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "curve", label: t("next.tab.curve") },
              { key: "devices", label: t("next.nav.devices") },
              { key: "forecast", label: t("next.tab.forecast") },
            ]}
          />
          {report.data && (
            <div className="nx-tab-body">
              {tab === "curve" && (
                <div className="nx-consumption">
                  <Autonomy balance={report.data.balance} />
                  <h3>{t("next.hour_by_hour")}</h3>
                  <DayCurves report={report.data} now={day === today ? minute / 60 : null} label={t("next.hour_by_hour")} />
                  {report.data.solar && <SunFacts balance={report.data.balance} />}
                </div>
              )}
              {tab !== "curve" && <DayTabContent tab={tab} report={report.data} view={shown} footnote={footnote} />}
            </div>
          )}
        </div>
      }
    />
  );
}

/** Mois ou année du calendrier autour de ``day``. */
function periodStart(period: "month" | "year", day: string): string {
  return period === "month" ? `${day.slice(0, 7)}-01` : `${day.slice(0, 4)}-01-01`;
}

function shiftPeriod(period: "month" | "year", start: string, count: number): string {
  const [year, month] = start.split("-").map(Number);
  return new Date(period === "month" ? Date.UTC(year, month - 1 + count, 1) : Date.UTC(year + count, 0, 1)).toISOString().slice(0, 10);
}

function PeriodScreen({ period, tabs, start }: { period: "month" | "year"; tabs: React.ReactNode; start: string | null }) {
  const { language, t } = useI18n();
  const { money, symbol } = useCurrency();
  const { go } = usePanel();
  const { today } = useShell();
  const [tab, setTab] = useState<"energy" | "cost" | "devices">("energy");
  const [phone, setPhone] = useState(false);
  const current = periodStart(period, today);
  const shown = start ? periodStart(period, start) : current;
  const read = useApi<PeriodReport>(`api/history/period/${period}?start=${shown}`, 5 * 60_000);
  const report = read.data;
  const name = (value: string) =>
    period === "year" ? value.slice(0, 4) : capitalized(new Date(`${value}T12:00:00`).toLocaleDateString(language, { month: "long", year: "numeric" }));
  const first = report?.since ? periodStart(period, report.since) : shown;
  const items: { value: string; label: string }[] = [];
  for (let value = current; value >= (first < shown ? first : shown) && items.length < 60; value = shiftPeriod(period, value, -1)) items.push({ value, label: name(value) });
  if (!items.some((item) => item.value === shown)) items.push({ value: shown, label: name(shown) });
  const open = (next: string) => go({ view: "report", period, start: next === current ? null : next });
  const buckets = report?.buckets ?? [];
  const bucketName = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString(language, period === "month" ? { weekday: "short", day: "numeric", month: "short" } : { month: "long" });
  // Jours du mois ou mois de l'année : une place par case, même sans donnée.
  const size = period === "month" ? new Date(Date.UTC(Number(shown.slice(0, 4)), Number(shown.slice(5, 7)), 0)).getUTCDate() : 12;
  const place = (value: string) => (period === "month" ? Number(value.slice(8, 10)) : Number(value.slice(5, 7))) - 1;
  const ticks = (period === "month" ? [1, 5, 10, 15, 20, 25, 30].filter((day) => day <= size) : [1, 3, 5, 7, 9, 11]).map((value) => ({
    x: value - 0.5,
    label: period === "month" ? String(value) : new Date(Date.UTC(2026, value - 1, 15)).toLocaleDateString(language, { month: "short" }),
  }));
  const footnote = () => {
    const parts: string[] = [];
    const [cost, former] = [report?.balance.cost_eur ?? null, report?.previous_cost_eur ?? null];
    if (cost !== null && former !== null && shown !== current) {
      parts.push(t(cost <= former ? "next.less_than_before" : "next.more_than_before", { amount: money(Math.abs(cost - former), { digits: 2 }) }));
    }
    if (shown === current) parts.push(t("next.period_so_far"));
    return parts.join(" ");
  };
  const open_ = (value: string) => go(period === "month" ? { view: "report", period: "day", start: value } : { view: "report", period: "month", start: value });
  return (
    <Split
      name="report"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-report">
          {tabs}
          <PeriodNav
            label={name(shown)}
            previous={shown > first ? () => open(shiftPeriod(period, shown, -1)) : null}
            next={shown < current ? () => open(shiftPeriod(period, shown, 1)) : null}
            options={{ value: shown, items, onChange: open }}
          />
          {report ? (
            <CostPane balance={report.balance} solar={report.solar} battery={report.battery} footnote={footnote()} />
          ) : (
            <Message title={t(read.loading ? "next.loading" : "next.unavailable")} />
          )}
          <PhoneMore onOpen={() => setPhone(true)} />
        </div>
      }
      right={
        <div className="nx-summary">
          <header className="nx-pane-head nx-pane-head-stacked">
            <h2>{t("next.the_detail")}</h2>
            <small>{name(shown)}</small>
          </header>
          <Tabs
            label={t("next.the_detail")}
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "energy", label: t("next.consumption") },
              { key: "cost", label: t("next.tab.cost") },
              { key: "devices", label: t("next.nav.devices") },
            ]}
          />
          {report && (
            <div className="nx-tab-body">
              {tab === "energy" && (
                <div className="nx-consumption">
                  <Autonomy balance={report.balance} />
                  <EnergyColumns
                    solar={report.solar}
                    battery={report.battery}
                    domain={[0, size]}
                    ticks={ticks}
                    slots={buckets.map(({ start: value, balance }) => ({
                      from: place(value),
                      to: place(value) + 1,
                      title: bucketName(value),
                      faded: false,
                      solar: balance.solar_kwh,
                      battery: balance.battery_kwh,
                      grid: sum(balance.grid_off_peak_kwh, balance.grid_peak_kwh, balance.grid_unpriced_kwh),
                      bought: balance.import_kwh,
                      sold: balance.export_kwh,
                    }))}
                  />
                  {report.solar && <SunFacts balance={report.balance} />}
                </div>
              )}
              {tab === "cost" && (
                <div className="nx-consumption">
                  <h3>{t(period === "month" ? "next.cost_by_day" : "next.cost_by_month")}</h3>
                  <Plot
                    label={t(period === "month" ? "next.cost_by_day" : "next.cost_by_month")}
                    unit={symbol}
                    domain={[0, size]}
                    ticks={ticks}
                    stops={buckets.map((bucket) => place(bucket.start) + 0.5)}
                    columns={buckets.map(({ start: value, balance }) => ({
                      from: place(value),
                      to: place(value) + 1,
                      parts: [{ key: "cost", color: COLORS.grid, value: balance.cost_eur ?? 0 }],
                    }))}
                    min={0.5}
                    read={(x) => {
                      const bucket = buckets.find((item) => place(item.start) === Math.floor(x));
                      if (!bucket) return null;
                      const { cost_eur: cost, reference_cost_eur: reference } = bucket.balance;
                      return {
                        title: bucketName(bucket.start),
                        rows: [
                          { label: t("next.tab.cost"), value: cost === null ? "—" : money(cost, { digits: 2 }), color: COLORS.grid },
                          ...(report.solar || report.battery
                            ? [{ label: t("next.calc.reference"), value: reference === null ? "—" : money(reference, { digits: 2 }) }]
                            : []),
                        ],
                      };
                    }}
                  />
                  <ul className="nx-list nx-buckets">
                    {[...buckets].reverse().map(({ start: value, balance }) => (
                      <li key={value}>
                        <Plain onClick={() => open_(value)}>
                          <span>
                            <b>{capitalized(bucketName(value))}</b>
                          </span>
                          <small>{balance.consumption_kwh === null ? "—" : `${kwh(balance.consumption_kwh, 1)} kWh`}</small>
                          <strong>{balance.cost_eur === null ? "—" : money(balance.cost_eur, { digits: 2 })}</strong>
                        </Plain>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {tab === "devices" && <DevicesPane devices={report.devices} unmeasured={report.unmeasured} note={t("next.devices_cost")} />}
            </div>
          )}
          {!report && !read.loading && (
            <Message title={t("next.unavailable")}>
              <Btn onClick={read.reload}>{t("next.retry")}</Btn>
            </Message>
          )}
        </div>
      }
    />
  );
}
