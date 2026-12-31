// Bilan : un jour, un mois ou une année. La consommation par source en maison à étages, ce
// qu'elle a coûté, puis heure par heure (ou jour par jour), par équipement et face à la prévision.
// Le bilan d'un jour est le même dans Planning › Journée. Les totaux viennent du serveur
// (house_history) ; ce qui manque reste « — », et les heures sans mesure sont dites.

import { useState, type CSSProperties } from "react";

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import PhasesCard from "../plan/PhasesCard";
import { endClock, percentText, sharePart, shareText, time, wholeHour } from "../plan/format";
import { LevelPill, QualityBadge } from "../plan/QualityBadge";
import { capitalized } from "../plan/sky";
import type { CardLine, DayView, LineKey } from "../plan/types";
import DeviceSavings from "./DeviceSavings";
import { measuredOnly, shiftDay, useApi, useDay, useNowMinute, type Accuracy, type Balance, type DayReport, type DeviceEnergy, type Estimate, type PeriodReport, type Unmeasured } from "./data";
import { chargeBehind, complete, dayCostState, gapText, shownSaving, type CostState } from "./cost";
import { GapKeys } from "./coverage";
import { Gaps } from "./Gaps";
import HistoryWait from "./HistoryWait";
import { EnergyList } from "./EnergyList";
import { countedOnce, leastOf } from "./upstream";
import { DayRequests, RequestsLink, useDayRequests } from "./DayRequests";
import { useHouse } from "./home";
import { savingsOf } from "./savings";
import { Glyph } from "./icons";
import { COLORS, coverageOf, dayTotals, floors, floorShares, namePlaces, NAME_LINES, gapsOf, partText, STACK, sum, trend, type Coverage, keptLines, steadyDay } from "./model";
import { useHourPick, usePanel, useRequestsTab, type RequestsFocus } from "./panel";
import { WeatherStrip } from "./Planning";
import Plot from "./Plot";
import { useSize } from "./plotMath";
import type { Period } from "./routes";
import { useSeries } from "./series";
import { SeriesKey } from "./SeriesKey";
import { useShell } from "./shell";
import { solarText } from "./solarShare";
import { DayCurves } from "./Timeline";
import { co2Fact, co2Text } from "./co2";
import { BatteryPhases, CompareChart } from "./Compare";
import { CoverageNote, DayNav, lastMeasure, PeriodPicker } from "./PeriodPicker";
import { dayName, periodName, periodStart, useFirstPeriod, type Period as LongPeriod } from "./periods";
import { Btn, Facts, Message, Plain, Split, Tabs } from "./ui";
import { energyText } from "./units";
import { UnattributedSplit } from "./UnattributedSplit";
import { Suggestion } from "./UnmeteredViews";
import { namesOf, PREFIX, withEstimates } from "./unmetered";

/** La consommation par source, en maison à étages : chaque étage donne son énergie et sa part. */
export function StackedHouse({ balance }: { balance: Balance }) {
  const { t } = useI18n();
  const [size, names] = useSize();
  const items = floors(balance, t);
  const total = balance.consumption_kwh;
  if (total === null || items.length === 0) return <Message title={t("next.no_measure_period")} />;
  const all = items.reduce((sum, item) => sum + item.value, 0);
  // Milieu de chaque étage et de chaque nom, en % depuis le haut : le fil relie les deux. Le nom
  // est en face de son étage, écarté seulement de ce qu'il faut pour ne pas toucher son voisin.
  const { shares } = floorShares(items.map((item) => item.value));
  const middle = (index: number) => (shares.slice(0, index).reduce((sum, share) => sum + share, 0) + shares[index] / 2) * 100;
  const places = namePlaces(items.map((_, index) => middle(index)), size.height > 0 ? (NAME_LINES * 15 * size.zoom * 100) / size.height : 100 / items.length);
  return (
    <div className="nx-stack" style={{ "--floors": items.length } as CSSProperties}>
      <svg className="nx-roof" viewBox="0 0 320 44" preserveAspectRatio="none" aria-hidden="true">
        <path className="nx-chimney" d="M250 3h30v32h-30z" />
        <path d="M0 44 160 0l160 44z" />
      </svg>
      <strong className="nx-roof-total">{energyText(total)}</strong>
      <div className="nx-floors" aria-hidden="true">
        {items.map((item, index) => (
          <i key={item.key} style={{ flex: `${shares[index]} 0 0`, background: item.color }} />
        ))}
      </div>
      <svg className="nx-leaders" viewBox="0 0 30 100" preserveAspectRatio="none" aria-hidden="true">
        {items.map((item, index) => (
          <path key={item.key} d={`M0 ${middle(index)}H6L24 ${places[index]}H30`} />
        ))}
      </svg>
      <ul ref={names} className="nx-floor-names">
        {items.map((item, index) => (
          <li key={item.key} style={{ top: `${places[index]}%` }}>
            <span>
              <i style={{ background: item.color }} />
              {item.label}
            </span>
            <b>{energyText(item.value)}</b>
            <em>{partText(item.value, all)}</em>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Ce que les panneaux ont produit, et où c'est allé : la maison dessinée ne montre que ce qu'elle
 * a consommé, le soleil en direct n'est donc pas toute la production. */
function SolarLine({ balance }: { balance: Balance }) {
  const { t, language } = useI18n();
  const total = balance.production_kwh;
  if (total === null || total < 0.05) return null;
  const parts = (
    [
      ["direct", balance.solar_kwh],
      ["battery", balance.solar_charge_kwh],
      ["grid", balance.solar_export_kwh],
    ] as const
  ).filter(([, value]) => (value ?? 0) >= 0.05);
  return (
    <p className="nx-solar-line">
      {t("next.solar_line.total", { total: energyText(total) })}
      {parts.length > 0 && t("next.solar_line.of_which", { parts: new Intl.ListFormat(language).format(parts.map(([key, value]) => t(`next.solar_line.${key}`, { value: energyText(value ?? null) }))) })}.
      {/* Seule la production a son compteur : ce qui va à la batterie en est ce qui reste. */}
      {parts.length > 0 && <>{"\u00a0"}<Help text={t("next.solar_line.how")} about={t("next.solar_production")} /></>}
    </p>
  );
}

/** Coût, ce qu'il aurait été sans soleil ni batterie, et comment on le calcule. */
function CostPane({ balance, state, costs, solar, battery, footnote, coverage, day, head }: { balance: Balance; state: CostState; costs?: DayReport["costs"]; solar: boolean; battery: boolean; footnote: string; coverage?: React.ReactNode; day?: DayReport; head?: React.ReactNode }) {
  const { t } = useI18n();
  const { code, money } = useCurrency();
  const [how, setHow] = useState(false);
  const saved = balance.reference_cost_eur !== null && balance.cost_eur !== null ? balance.reference_cost_eur - balance.cost_eur : null;
  // Ce qui est écrit suit les coûts affichés ; la cause d'un surcoût se juge sur l'écart exact.
  const shown = saved === null ? null : shownSaving(balance.cost_eur ?? 0, balance.reference_cost_eur ?? 0, code);
  const more = shown !== null && shown.amount < 0;
  const charge = !more || saved === null || state === "partial" ? null : chargeBehind(-saved, balance, costs);
  const euro = (value: number | null) => (value === null ? "—" : money(value));
  const own = solar || battery;
  // Le vrai montant, comme dans le tableau des prix : la somme des lignes peut différer d'un centime
  // du total, aucune n'est retouchée pour tomber juste.
  const bought = balance.cost_eur === null ? null : balance.cost_eur - (balance.subscription_eur ?? 0) + (balance.export_income_eur ?? 0);
  return (
    <div className="nx-cost">
      {coverage}
      {/* Volet étroit et téléphone : l'un sous l'autre. Bilan de la journée : la maison à côté du coût. */}
      <div className="nx-cost-top">
        <div className="nx-cost-text">
          {head}
          <p className="nx-cost-value">
            <strong>{euro(balance.cost_eur)}</strong>
            {own && saved !== null && <small>{t("next.instead_of", { amount: euro(balance.reference_cost_eur) })}</small>}
          </p>
          <p className="nx-cost-line">
            {own && shown !== null && shown.amount !== 0 && (
              <>
                <b>
                  {t(more ? "next.extra" : "next.saved", { amount: euro(Math.abs(shown.amount)) })}
                  {shown.percent !== null && ` (${percentText(shown.percent)})`}
                </b>{" "}
                {!more
                  ? t(solar && battery ? "next.saved_both" : solar ? "next.saved_solar" : "next.saved_battery")
                  : [t(`next.extra_why.${state}`), charge !== null && t(`next.extra_why.charge_${state}`, { amount: euro(charge) })].filter(Boolean).join(" ")}{" "}
              </>
            )}
            <Plain className="nx-link" aria-expanded={how} onClick={() => setHow(!how)}>
              {t(how ? "next.how_close" : "next.how")}
            </Plain>
          </p>
        </div>
        {!how && <StackedHouse balance={balance} />}
        {!how && <SolarLine balance={balance} />}
      </div>
      {how ? (
        <div className="nx-how">
          <Facts
            items={[
              { label: t("next.calc.bought"), value: euro(bought), help: balance.import_kwh === null ? undefined : energyText(balance.import_kwh) },
              (balance.subscription_eur ?? 0) > 0 && { label: t("next.calc.subscription"), value: euro(balance.subscription_eur) },
              (balance.export_income_eur ?? 0) > 0 && {
                label: t("next.calc.sold"),
                value: euro(-(balance.export_income_eur ?? 0)),
                help: energyText(balance.export_kwh),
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
        day && <DayCosts report={day} />
      )}
      {(footnote || (!coverage && balance.hours_missing > 0)) && (
        <footer className="nx-foot">
          {footnote && <small>{footnote}</small>}
          {!coverage && balance.hours_missing > 0 && <small className="nx-missing">{t("next.hours_missing", { count: balance.hours_missing })}</small>}
        </footer>
      )}
    </div>
  );
}

/** Ce que compte le bilan du jour en cours. */
type Basis = "measured" | "estimated";

/** Aujourd'hui : mesuré seul, ou estimé jusqu'à minuit. Tout le bilan suit ce choix. */
function BasisTabs({ report, basis, onChange }: { report: DayReport | undefined; basis: Basis; onChange: (basis: Basis) => void }) {
  const { t } = useI18n();
  if (!report?.measured) return null;
  return (
    <Tabs
      compact
      label={t("next.basis.label")}
      value={basis}
      onChange={onChange}
      tabs={[
        { key: "measured", label: t("next.measured") },
        { key: "estimated", label: t("next.basis.estimated") },
      ]}
    />
  );
}

/** Heure jusqu'où le jour en cours est compté. */
function useMeasuredTime(report: DayReport | undefined): string {
  const { language } = useI18n();
  return wholeHour(report?.measured_until ?? 0, language);
}

/** Pied du jour en cours. Juste après minuit, « Mesuré jusqu'à 0h » annonçait une mesure qui n'existe pas. */
const measuredNote = (t: ReturnType<typeof useI18n>["t"], until: number, language: ReturnType<typeof useI18n>["language"]) => (until < 1 ? t("next.measured_none") : t("next.measured_until", { time: wholeHour(Math.floor(until), language) }));

/** Au-dessus du coût d'aujourd'hui : ce qu'il compte, et la consommation des deux façons. */
function DayCostHead({ report, measured }: { report: DayReport; measured: boolean }) {
  const { t } = useI18n();
  const time = useMeasuredTime(report);
  if (!report.measured) return null;
  return (
    <div className="nx-cost-basis">
      <b>{measured ? t("next.basis.cost_measured", { time }) : t("next.basis.cost_estimated")}</b>
      <small>
        {t(report.measured.balance.consumption_kwh === null ? "next.basis.consumption_none" : "next.basis.consumption", { time, measured: energyText(report.measured.balance.consumption_kwh), estimated: energyText(report.balance.consumption_kwh) })}
      </small>
    </div>
  );
}

/** Coût de chaque heure au compteur, puis le coût du jour poste par poste. L'abonnement ne se
 * répartit pas entre les heures : il est dans les postes seulement. */
function DayCosts({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const { axis, money, price: priceText, symbol } = useCurrency();
  const pick = useHourPick(report);
  const series = useSeries();
  const { hours, balance, costs } = report;
  if (!costs || !hours.some((item) => item.cost_eur != null)) return <p className="nx-note">{t("next.day_cost_none")}</p>;
  const euro = (value: number) => money(value);
  const two = costs.bands.length === 2;
  const income = hours.some((item) => (item.income_eur ?? 0) > 0.0005);
  const label = (kind: string, price: number | null) =>
    kind === "off_peak" || kind === "peak" ? t(`next.source.${kind}`) : kind === "level" && price !== null ? t("next.bought_at", { price: priceText(price) }) : t("next.calc.bought");
  const color = (low: boolean) => (low ? STACK.low : STACK.high);
  const band = (low: boolean) => (low ? "low" : "high");
  return (
    <section className="nx-day-costs">
      <h3>{t("next.cost_by_hour")}</h3>
      <div className="nx-keys">
        {(two ? [true, false] : [false]).map((low) => {
          const name = t(two ? (low ? "next.source.off_peak" : "next.source.peak") : "next.bought_grid");
          return (
            <SeriesKey key={band(low)} id={band(low)} name={name} series={series} alone={!two && !income}>
              <i style={{ background: color(low) }} />
              {name}
            </SeriesKey>
          );
        })}
        {income && (
          <SeriesKey id="sold" name={t("next.sold_below")} series={series}>
            <i style={{ background: STACK.sent }} />
            {t("next.sold_below")}
          </SeriesKey>
        )}
        {report.when === "today" && !report.basis && (
          <span className="nx-key-planned" data-off={[...(two ? ["low", "high"] : ["high"]), ...(income ? ["sold"] : [])].every((key) => series.hidden.has(key)) || undefined}>
            <i />
            {t("next.planned")}
          </span>
        )}
      </div>
      <Plot
        label={t("next.cost_by_hour")}
        unit={symbol}
        money={axis}
        domain={[0, 24]}
        ticks={[0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
        stops={hours.map((item) => item.hour + 0.5)}
        min={0.05}
        hidden={series.hidden}
        tight
        gaps={hours.filter((item) => item.cost_eur == null && (item.measured || !report.basis)).map((item) => ({ from: item.hour, to: item.hour + 1, partial: false }))}
        columns={hours.map((item) => ({
          from: item.hour,
          to: item.hour + 1,
          faded: !item.measured,
          parts: [
            { key: band(two && item.off_peak), color: color(two && item.off_peak), value: item.cost_eur ?? 0 },
            { key: "sold", color: STACK.sent, value: -(item.income_eur ?? 0), apart: true },
          ],
        }))}
        read={(x) => {
          const item = hours.find((one) => one.hour === Math.floor(x));
          if (!item) return null;
          const title = `${wholeHour(item.hour, language)} – ${wholeHour(item.hour + 1, language)} · ${t(item.measured ? "next.measured" : "next.planned")}`;
          if (item.cost_eur == null) return { title, rows: [{ label: t(report.basis && !item.measured ? "next.to_come" : "next.cost_unknown"), value: "" }] };
          return {
            title,
            rows: [
              { key: band(two && item.off_peak), label: t("next.tab.cost"), value: euro(item.cost_eur), color: color(two && item.off_peak) },
              { label: t("next.bought_grid"), value: energyText(item.import_kwh, 2) },
              { label: t("next.price"), value: item.price_eur_kwh === null ? "—" : `${priceText(item.price_eur_kwh)}/kWh` },
              ...(income ? [{ key: "sold", label: t("next.calc.sold"), value: euro(item.income_eur ?? 0), color: STACK.sent }] : []),
            ],
          };
        }}
        {...pick}
      />
      <table className="nx-table nx-cost-table">
        <tbody>
          {costs.bands.map((band) => (
            <tr key={`${band.kind}-${band.price_eur_kwh}`}>
              <th scope="row">{label(band.kind, band.price_eur_kwh)}</th>
              <td>{energyText(band.energy_kwh)}</td>
              <td>{euro(band.cost_eur)}</td>
            </tr>
          ))}
          {(costs.battery_kwh ?? 0) >= 0.05 && (
            <tr data-part>
              <th scope="row">{t("next.of_which_battery")}</th>
              <td>{energyText(costs.battery_kwh)}</td>
              <td>{euro(costs.battery_eur ?? 0)}</td>
            </tr>
          )}
          {(balance.export_income_eur ?? 0) > 0 && (
            <tr>
              <th scope="row">{t("next.calc.sold")}</th>
              <td>{energyText(balance.export_kwh)}</td>
              <td>{euro(-(balance.export_income_eur ?? 0))}</td>
            </tr>
          )}
          {(balance.subscription_eur ?? 0) > 0 && (
            <tr>
              <th scope="row">{t("next.calc.subscription")}</th>
              <td />
              <td>{euro(balance.subscription_eur ?? 0)}</td>
            </tr>
          )}
          <tr data-total>
            <th scope="row">{t("next.calc.total")}</th>
            <td>{energyText(balance.import_kwh)}</td>
            <td>{balance.cost_eur === null ? "—" : euro(balance.cost_eur)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

interface Slot {
  from: number;
  to: number;
  title: string;
  state: Coverage;
  faded?: boolean; // prévu
  open?: string; // période en cours : dernière mesure
  hours?: { count: number; total: number }; // période mesurée en partie
  total: number | null;
  solar: number | null;
  battery: number | null;
  grid: number | null;
  charge: number | null;
  sold: number | null;
}

/** Consommation et échanges avec le réseau, en un seul graphique, par heure, jour ou mois : la
 * maison au-dessus de zéro, l'envoi au réseau au-dessous. La charge achetée pour la batterie se
 * pose sur la colonne, d'une autre couleur : elle n'est pas dans la consommation. Ce qui n'est pas
 * mesuré est hachuré, jamais dessiné à zéro. */
function EnergyChart({ slots, domain, ticks, solar, battery, pick }: { slots: Slot[]; domain: [number, number]; ticks: { x: number; label: string }[]; solar: boolean; battery: boolean; pick?: ReturnType<typeof useHourPick> }) {
  const { t } = useI18n();
  const energy = (value: number | null) => energyText(value, value !== null && Math.abs(value) >= 100 ? 1 : 2);
  const some = (key: "charge" | "sold", least: number) => slots.some((slot) => (slot[key] ?? 0) > least);
  const parts = [
    solar && { key: "solar" as const, color: STACK.solar, label: t("next.source.solar") },
    battery && { key: "battery" as const, color: STACK.battery, label: t("next.battery") },
    { key: "grid" as const, color: STACK.high, label: t("next.bought_home") },
    some("charge", 0.005) && { key: "charge" as const, color: STACK.charge, label: t("next.bought_battery") },
    (solar || some("sold", 0.05)) && { key: "sold" as const, color: STACK.sent, label: t("next.sent_below"), below: true },
  ].filter((part) => part !== false);
  // Rien d'envoyé de toute la période : ni trait ni légende ; la lecture et le total le disent. Jugé
  // sur le total : 0,04 kWh étalés sur dix heures ne se voyaient pas (31/12/2026).
  const sold = slots.reduce((all, slot) => all + (slot.sold ?? 0), 0);
  const drawn = parts.filter((part) => !part.below || sold >= 0.005);
  const states = new Set(slots.map((slot) => slot.state));
  const series = useSeries();
  // Le total de la maison ne se lit que devant toutes ses parts : sinon la colonne dirait moins que lui.
  const whole = !["solar", "battery", "grid"].some((key) => series.hidden.has(key));
  return (
    <>
      <h3>{t("next.energy_chart")}</h3>
      <div className="nx-keys">
        {drawn.map((part) => (
          <SeriesKey key={part.key} id={part.key} name={part.label} series={series} alone={drawn.length === 1}>
            <i style={{ background: part.color }} />
            {part.label}
          </SeriesKey>
        ))}
        <GapKeys states={states} open={slots.some((slot) => slot.open !== undefined && slot.total !== null)} />
        {slots.some((slot) => slot.faded) && slots.some((slot) => !slot.faded) && (
          <span className="nx-key-planned" data-off={drawn.every((part) => series.hidden.has(part.key)) || undefined}>
            <i />
            {t("next.planned")}
          </span>
        )}
      </div>
      <Plot
        label={t("next.energy_chart")}
        pickHint={t("next.hour_hint")}
        unit="kWh"
        domain={domain}
        ticks={ticks}
        stops={slots.map((slot) => (slot.from + slot.to) / 2)}
        min={0.5}
        tight
        hidden={series.hidden}
        {...pick}
        gaps={gapsOf(slots)}
        columns={slots.map((slot) => ({
          from: slot.from,
          to: slot.to,
          faded: slot.faded,
          open: slot.open !== undefined,
          parts: drawn.map((part) => ({ key: part.key, color: part.color, value: (slot[part.key] ?? 0) * (part.below ? -1 : 1), apart: part.below })),
        }))}
        read={(x) => {
          const slot = slots.find((item) => x >= item.from && x < item.to);
          if (!slot) return null;
          if (slot.open !== undefined && slot.total === null) return { title: slot.title, rows: openRow(slot, t) };
          if (slot.state === "missing" || slot.state === "future") return { title: slot.title, rows: [{ label: t(slot.state === "missing" ? "next.gap_missing" : "next.to_come"), value: "" }] };
          return {
            title: slot.title,
            rows: [
              ...(whole ? [{ label: t("next.house"), value: energy(slot.total) }] : []),
              ...parts.map((part) => ({ key: part.key, label: part.below ? t("next.sent") : part.label, value: energy(slot[part.key]), color: part.color })),
              ...hoursRow(slot, t),
              ...openRow(slot, t),
            ],
          };
        }}
      />
    </>
  );
}

const openRow = (slot: Pick<Slot, "open">, t: (key: string, values?: Record<string, string | number>) => string) =>
  slot.open === undefined ? [] : [{ label: t("next.open.now"), value: slot.open || t("next.open.none") }];

const hoursRow = (slot: Pick<Slot, "hours">, t: (key: string, values?: Record<string, string | number>) => string) =>
  slot.hours ? [{ label: t("next.hours_measured"), value: t("next.hours_of", slot.hours) }] : [];

/** Consommation de la période et part couverte par le soleil et la batterie : même mesure et même
 * dessin partout. Une charge achetée au réseau puis rendue par la batterie n'y compte pas. */
function EnergyTotals({ balance, own, total, autonomy }: { balance: Balance; own: boolean; total: string; autonomy: string }) {
  const { t } = useI18n();
  const fromGrid = balance.consumption_kwh ? ((balance.battery_grid_kwh ?? 0) / balance.consumption_kwh) * 100 : 0;
  return (
    <div className="nx-day-totals" data-own={own}>
      <p className="nx-energy-total">
        <span>{total}</span>
        <b>{energyText(balance.consumption_kwh)}</b>
      </p>
      {own && (
        <p className="nx-energy-autonomy">
          <span>
            {autonomy}{"\u00a0"}<Help text={t("next.autonomy_help")} about={autonomy} />
          </span>
          <b>{shareText(balance.autonomy_percent)}</b>
          {balance.autonomy_percent !== null && (
            <i>
              <u style={{ width: `${balance.autonomy_percent}%` }} />
            </i>
          )}
          {/* Les étages comptent toute la batterie : sans cette ligne, 24 % et 25 % se lisaient à
           * côté d'une autonomie de 37 % (29/12/2026). */}
          {fromGrid >= 0.5 && <small>{t("next.autonomy_grid", { kwh: energyText(balance.battery_grid_kwh), share: shareText(fromGrid) })}</small>}
        </p>
      )}
    </div>
  );
}

/** Achat, envoi, production : les mêmes chiffres sous le graphique, quelle que soit la période. */
function EnergyFacts({ balance, solar, carbon, extra = [] }: { balance: Balance; solar: boolean; carbon?: boolean; extra?: { label: string; value: string; help?: string }[] }) {
  const { t } = useI18n();
  return (
    <Facts
      items={[
        { label: t("next.bought_grid"), value: energyText(balance.import_kwh) },
        (solar || (balance.export_kwh ?? 0) > 0.05) && { label: t("next.sent"), value: energyText(balance.export_kwh) },
        solar && { label: t("next.solar_production"), value: energyText(balance.production_kwh) },
        solar && { label: t("next.self_consumption"), value: shareText(balance.self_consumption_percent) },
        ...extra,
        co2Fact(balance, carbon, t),
      ]}
    />
  );
}

/** Consommation d'un jour, son origine et les échanges avec le réseau, heure par heure. */
function ConsumptionPane({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const { balance, hours, when, solar, battery } = report;
  const pick = useHourPick(report);
  const first = report.soc_start_percent;
  const only = report.basis === "measured";
  const time = useMeasuredTime(report);
  const last = (only ? hours.filter((item) => item.measured) : hours).at(-1)?.soc_percent ?? null;
  const share = percentText;
  const known = hours.some((item) => item.consumption_kwh !== null || item.import_kwh !== null);
  const suffix = only ? "_measured" : when === "past" ? "" : when === "today" ? "_estimated" : "_planned";
  const note = [
    when === "past" ? balance.hours_missing === 0 && t("next.all_measured") : when === "future" ? t("next.all_planned") : only ? `${t("next.measured")} ${t("next.until", { time })}.` : measuredNote(t, report.measured_until ?? 0, language),
    balance.hours_missing > 0 && t("next.hours_missing", { count: balance.hours_missing }),
  ];
  return (
    <div className="nx-consumption nx-day-energy">
      <EnergyTotals balance={balance} own={solar || battery} total={t(`next.total_consumption${suffix}`)} autonomy={t(`next.day_autonomy${only ? "" : suffix}`)} />
      {known ? (
        <EnergyChart
          solar={solar}
          battery={battery}
          pick={pick}
          domain={[0, 24]}
          ticks={[0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }))}
          slots={hours.map((item) => ({
            from: item.hour,
            to: item.hour + 1,
            title: `${wholeHour(item.hour, language)} – ${wholeHour(item.hour + 1, language)} · ${t(item.measured ? "next.measured" : "next.planned")}`,
            state: item.consumption_kwh === null ? (item.measured ? "missing" : "future") : "full",
            faded: !item.measured && !only,
            total: item.consumption_kwh,
            solar: item.solar_kwh,
            battery: item.battery_kwh,
            grid: item.grid_kwh,
            charge: item.grid_charge_kwh ?? null,
            sold: item.export_kwh,
          }))}
        />
      ) : (
        <>
          <h3>{t("next.energy_chart")}</h3>
          <Message title={t(when === "future" ? "next.no_plan_day" : "next.no_measure_day")} />
        </>
      )}
      <EnergyFacts
        balance={balance}
        solar={solar}
        carbon={report.carbon}
        extra={
          battery
            ? [
                {
                  label: t("next.battery_level"),
                  value: `${share(first)} → ${share(last)}`,
                  help: t(when === "past" || only ? "next.battery_span" : "next.battery_span_planned", { start: wholeHour(0, language), end: only ? time : wholeHour(24, language) }),
                },
              ]
            : []
        }
      />
      {note.some(Boolean) && <p className="nx-note">{note.filter(Boolean).join(" ")}</p>}
    </div>
  );
}

/** Ce que les appareils suivis expliquent de la maison, sur les heures où elle est mesurée : un
 * appareil l'est souvent depuis plus longtemps, son total ne se compare donc pas au sien. */
function DevicesShare({ devices, estimates, unmeasured, total, period, last, ended }: { devices: DeviceEnergy[]; estimates: Estimate[]; unmeasured: Unmeasured | null; total: number | null; period: Period; last: string; ended: boolean }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const { today } = useShell();
  const known = devices.some((item) => item.covered_kwh != null);
  const once = countedOnce(devices);
  const covered = once.reduce((all, item) => all + (item.covered_kwh ?? 0), 0);
  const outside = once.reduce((all, item) => all + (item.energy_kwh ?? 0), 0) - covered;
  if (total === null) return <p className="nx-note nx-devices-share">{t("next.covered_none")}</p>;
  const estimated = estimates.reduce((all, item) => all + item.energy_kwh, 0);
  // Déclaré, mais son habitude ne se voit pas dans ces mesures : le dire, sans écrire zéro.
  const unseen = ended ? estimates.filter((item) => item.energy_kwh <= 0 && !item.parent && !item.linked) : [];
  if (!known && !unmeasured) return null;
  const details = unmeasured && [
    unmeasured.cost_eur !== null && money(unmeasured.cost_eur),
    unmeasured.solar_percent !== null && house.solar && solarText(unmeasured.solar_percent, house.battery, t),
  ];
  return (
    <div className="nx-devices-share">
      <Facts
        items={[
          known && { label: t("next.share_devices"), value: energyText(covered) },
          estimated > 0 && { label: t("next.unmetered.name"), value: `≈\u00a0${energyText(estimated)}`, help: t("next.unmetered.of_house", { percent: sharePart((100 * estimated) / total) }) },
          details && {
            label: t("next.unattributed.name"),
            value: energyText(unmeasured.energy_kwh),
            help: (
              <span className="nx-unattributed-facts">
                <span>{t("next.unattributed.of_house", { percent: sharePart((100 * unmeasured.energy_kwh) / total) })}</span>
                {details.some(Boolean) && <span>{details.filter(Boolean).join(" · ")}</span>}
              </span>
            ),
          },
        ]}
      />
      {unmeasured?.split && <UnattributedSplit split={unmeasured.split} energy={unmeasured.energy_kwh} period={period} />}
      {unseen.length > 0 && <p className="nx-note">{t(period === "day" ? "next.unmetered.unseen_day" : "next.unmetered.unseen", { devices: new Intl.ListFormat(language).format(unseen.map((item) => namesOf(item.names))) })}</p>}
      {/* Sur les 28 derniers jours : elle n'aurait pas de sens sous un bilan plus ancien. */}
      {last >= shiftDay(today, -28) && <Suggestion />}
      {known && outside > 0.5 && <p className="nx-note">{t("next.share_outside", { energy: energyText(outside) })}</p>}
      {known && covered > total * 1.02 && covered - total > 0.1 && <p className="nx-note">{t("next.share_over")}</p>}
    </div>
  );
}

/** Après le compte des économies : à quelles heures tombe la consommation que rien n'explique, et ce
 * que les listes ne disent pas. */
function RestOfHouse({ devices, estimates, unmeasured, total, period, last, ended }: { devices: DeviceEnergy[]; estimates: Estimate[]; unmeasured: Unmeasured | null; total: number | null; period: Period; last: string; ended: boolean }) {
  const { language, t } = useI18n();
  const { today } = useShell();
  const once = countedOnce(devices);
  const covered = once.reduce((all, item) => all + (item.covered_kwh ?? 0), 0);
  const outside = once.reduce((all, item) => all + (item.energy_kwh ?? 0), 0) - covered;
  const unseen = ended ? estimates.filter((item) => item.energy_kwh <= 0 && !item.parent && !item.linked) : [];
  const known = devices.some((item) => item.covered_kwh != null);
  return (
    <div className="nx-savings-rest">
      {unmeasured && total !== null && (
        <>
          <h3>{t("next.unattributed.name")}</h3>
          <p className="nx-note">
            {energyText(unmeasured.energy_kwh)} · {t("next.unattributed.of_house", { percent: sharePart((100 * unmeasured.energy_kwh) / total) })}
          </p>
          {unmeasured.split && <UnattributedSplit split={unmeasured.split} energy={unmeasured.energy_kwh} period={period} />}
        </>
      )}
      {unseen.length > 0 && <p className="nx-note">{t(period === "day" ? "next.unmetered.unseen_day" : "next.unmetered.unseen", { devices: new Intl.ListFormat(language).format(unseen.map((item) => namesOf(item.names))) })}</p>}
      {last >= shiftDay(today, -28) && <Suggestion />}
      {known && outside > 0.5 && <p className="nx-note">{t("next.share_outside", { energy: energyText(outside) })}</p>}
      {known && total !== null && covered > total * 1.02 && covered - total > 0.1 && <p className="nx-note">{t("next.share_over")}</p>}
    </div>
  );
}

/** Équipements de la période, du plus gros au plus petit, à la même échelle ; ce qu'aucun
 * n'explique est dit au-dessus, hors du classement. */
export function DevicesPane({ devices, estimates = [], unmeasured, balance, period, last, ended = true, note }: { devices: DeviceEnergy[]; estimates?: Estimate[]; last: string; ended?: boolean; unmeasured: Unmeasured | null; balance: Balance; period: Period; note?: string }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const total = balance.consumption_kwh;
  const every = withEstimates(devices, estimates);
  const shown = every.filter((item) => (item.energy_kwh ?? 0) >= 0.005 || (item.partial_kwh ?? 0) >= 0.05 || item.estimate?.parent || item.estimate?.missing_hours).sort((a, b) => (leastOf(b) ?? 0) - (leastOf(a) ?? 0));
  // Une ligne commune à plusieurs équipements ouvre le premier.
  const open = (key: string) => go({ view: "devices", device: key.startsWith(PREFIX) ? key.split("+")[0] : key, tab: null });
  if (shown.length === 0 && !unmeasured) return <Message title={t("next.no_device_energy")} />;
  const savings = savingsOf(devices, estimates, balance);
  if (savings) {
    return (
      <div className="nx-devices-pane nx-devices-savings">
        <DeviceSavings savings={savings} every={every} note={note} onOpen={open} />
        <RestOfHouse devices={devices} estimates={estimates} unmeasured={unmeasured} total={total} period={period} last={last} ended={ended} />
      </div>
    );
  }
  return (
    <div className="nx-devices-pane">
      <DevicesShare devices={devices} estimates={estimates} unmeasured={unmeasured} total={total} period={period} last={last} ended={ended} />
      <EnergyList
        devices={shown}
        every={every}
        note={note}
        onOpen={open}
      />
    </div>
  );
}

/** Écart d'une ligne à la première prévision ; les niveaux de batterie en points. */
function Trend({ line, capacity, percent }: { line: Pick<CardLine, "key" | "estimated_kwh" | "measured_kwh">; capacity: number | null; percent?: boolean }) {
  const { t } = useI18n();
  const level = line.key === "soc" || line.key === "soc_max";
  const scale = (value: number | null) => (value === null || !level ? value : capacity ? (value / capacity) * 100 : null);
  const found = trend(line.key, scale(line.estimated_kwh), scale(line.measured_kwh), t, percent);
  if (!found) return <>—</>;
  return (
    <span className="nx-trend" data-tone={found.tone}>
      {found.text}
      <em className="nx-sr">{t(`next.trend.${found.tone}`)}</em>
    </span>
  );
}

/** Ce que valait la première prévision, d'après les seules heures mesurées. Rien n'est conclu
 * quand elles manquent. */
function Precision({ accuracy, today }: { accuracy: Accuracy; today: boolean }) {
  const { language, t } = useI18n();
  const ok = accuracy.status === "ok" && accuracy.level !== null;
  const missing = accuracy.missing ?? [];
  const badge = t(`next.precision_level.${accuracy.level}`);
  const partial = today || (accuracy.until ?? 24) < 24;
  const compared = accuracy.made_at
    ? t(partial ? "next.gaps.compared_so_far" : "next.gaps.compared", { hours: accuracy.hours, time: time(accuracy.made_at, language), until: wholeHour(accuracy.until ?? 24, language) })
    : t(today ? "next.precision_so_far" : "next.precision_day", { hours: accuracy.hours, time: wholeHour(accuracy.until ?? 24, language) });
  const title = t(accuracy.level !== "good" ? "next.gaps.title" : partial ? "next.gaps.title_good_so_far" : "next.gaps.title_good", { until: wholeHour(accuracy.until ?? 24, language) });
  const said = [
    accuracy.recalibrated_points !== null && t("next.recalibrated", { points: percentText(Math.abs(accuracy.recalibrated_points)), time: wholeHour(accuracy.recalibrated_hour ?? 0, language) }),
    missing.length > 0 && t("next.precision_missing", { items: missing.map((key) => t(key === "battery" ? "next.battery" : `next.line.${key}`)).join(", ") }),
  ];
  return (
    <div>
      <dt>
        {t("next.precision")}
        {ok && <>{"\u00a0"}<Help text={t("next.precision_how")} about={t("next.precision")} /></>}
      </dt>
      <dd>
        {ok ? (
          <LevelPill level={accuracy.level!} badge={badge} title={title} name={`${t("next.precision")} : ${badge}`} aside={<small>{compared}</small>}>
            <Gaps accuracy={accuracy} today={partial} />
            {said.filter(Boolean).map((line) => (
              <p key={String(line)}>{line}</p>
            ))}
          </LevelPill>
        ) : (
          <small>{t(`next.precision_none.${accuracy.status === "ok" ? "incomplete" : accuracy.status}`)}</small>
        )}
      </dd>
    </div>
  );
}

const COMPARED: LineKey[] = ["production", "consumption", "grid_import", "grid_export", "charge", "discharge", "soc_max", "soc"];

/** Un jour dont le plan n'est plus gardé : sa première prévision, telle qu'elle avait été faite,
 * face aux mesures. */
function KeptForecast({ report }: { report: DayReport }) {
  const { t } = useI18n();
  const lines = keptLines(report);
  return (
    <div className="nx-forecast">
      {report.accuracy && (
        <section>
          <h3>{t("next.forecast_trust")}</h3>
          <dl className="nx-trust">
            <Precision accuracy={report.accuracy} today={false} />
          </dl>
        </section>
      )}
      <section>
        <h3>{t("next.forecast_numbers")}</h3>
        <ComparedTable report={report} lines={lines} capacity={100} />
      </section>
      <CompareChart report={report} />
    </div>
  );
}

/** Rien à comparer avant la fin du jour : un niveau de batterie, ou trop peu de mesures. */
function NotYet() {
  const { t } = useI18n();
  return (
    <td className="nx-not-yet">
      <span aria-hidden="true">—</span>
      <span className="nx-sr">{t("next.gaps.not_yet")}</span>
    </td>
  );
}

/** Première prévision et mesures, grandeur par grandeur. Aujourd'hui, deux écarts : celui des heures
 * déjà mesurées, le même que la précision constatée, puis celui de la fin de journée estimée. Seul,
 * le second semblait contredire cette précision (31/12/2026). ``capacity`` : celle de la batterie, dont
 * les niveaux sont écrits en % ; 100 quand ils le sont déjà. */
function ComparedTable({ report, lines, capacity }: { report: DayReport; lines: CardLine[]; capacity: number | null }) {
  const { language, t } = useI18n();
  const today = report.when === "today";
  const { accuracy } = report;
  const soFar = today && accuracy?.status === "ok" && accuracy.compared?.length ? accuracy.compared : null;
  const until = t("next.until", { time: wholeHour(accuracy?.until ?? 24, language) });
  const pair = ({ measured, forecast }: { measured: number; forecast: number }) => {
    const [found, planned] = [energyText(measured), energyText(forecast)];
    return found === planned ? t("next.gaps.energy_same", { measured: found }) : t("next.gaps.energy_small", { measured: found, forecast: planned });
  };
  const amount = (line: CardLine, value: number | null) =>
    (line.key === "soc" || line.key === "soc_max") && value !== null && capacity ? percentText((value / capacity) * 100) : energyText(value);
  return (
    <div className="nx-compared-box">
      <table className="nx-table nx-compared" data-both={soFar ? "" : undefined}>
        <thead>
          <tr>
            <th scope="col">{t("next.quantity")}</th>
            <th scope="col">{t("next.first_forecast")}</th>
            <th scope="col">{t(today ? "next.now_expected" : "next.measured")}</th>
            {soFar && (
              <th scope="col">
                <b>{t("next.gap_measured")}</b> <span>{until}</span>
              </th>
            )}
            <th scope="col">
              {today ? (
                <>
                  <b>{t("next.gap_estimated")}</b> <span>{t("next.gap_day_end")}</span>
                </>
              ) : (
                t("next.gap_column")
              )}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line) => {
            const own = soFar?.find((item) => item.key === line.key);
            return (
              <tr key={line.key}>
                <th scope="row">{t(`next.line.${line.key}`)}</th>
                <td>{amount(line, line.estimated_kwh)}</td>
                <td>
                  <b>{amount(line, line.measured_kwh)}</b>
                </td>
                {soFar && !own && <NotYet />}
                {own && (
                  <td className="nx-gap-open">
                    <Help text={`${capitalized(until)} : ${pair(own)}`}>
                      <Trend line={{ key: own.key, estimated_kwh: own.forecast, measured_kwh: own.measured }} capacity={null} percent={own.percent !== null} />
                    </Help>
                  </td>
                )}
                <td>
                  <Trend line={line} capacity={capacity} />
                </td>
              </tr>
            );
          })}
          <Co2Row report={report} both={soFar !== null} />
        </tbody>
      </table>
    </div>
  );
}

/** La prévision du jour : face au mesuré pour hier et aujourd'hui, seule pour un jour à venir. */
function ForecastPane({ report, view }: { report: DayReport; view: DayView | undefined }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  if (!view) {
    if (report.when === "future") return <Message title={t("next.no_plan_day")} />;
    return report.first_forecast ? <KeptForecast report={report} /> : <Message title={t("next.forecast_none")} />;
  }
  const capacity = view.battery_capacity_kwh;
  const { balance } = report;
  // Journée entière : les totaux et les niveaux du Bilan, relus dans les mesures. Ceux gardés avec
  // le plan s'arrêtent à son dernier relevé.
  const whole = view.cards?.day != null || report.when === "past";
  const totals = dayTotals(report);
  const same = (key: LineKey) => {
    const value = whole ? totals[key] : null;
    if (key !== "soc" && key !== "soc_max") return value;
    return value !== null && capacity ? (value / 100) * capacity : null;
  };
  const beside = (view.battery_curves?.length ?? 0) > 1;
  const compared = COMPARED.map((key) => {
    const line = (view.cards?.day ?? view.cards?.at_reading)?.find((item) => item.key === key);
    return line && { ...line, measured_kwh: same(key) ?? line.measured_kwh };
  }).filter(
    (line): line is CardLine =>
      line !== undefined && (report.solar || !["production", "grid_export"].includes(line.key)) && (report.battery || !["charge", "discharge", "soc", "soc_max"].includes(line.key)),
  );
  return (
    <div className="nx-forecast">
      <div className="nx-forecast-cols" data-beside={beside || undefined}>
        <div>
          <section>
            <h3>{t("next.forecast_trust")}</h3>
            <dl className="nx-trust">
              {view.forecast_quality && (
                <div>
                  <dt>
                    {t("next.confidence")}{"\u00a0"}<Help text={t("next.confidence_help")} about={t("next.confidence")} />
                  </dt>
                  <dd>
                    <QualityBadge quality={view.forecast_quality} confidence />
                  </dd>
                </div>
              )}
              {report.accuracy && <Precision accuracy={report.accuracy} today={report.when === "today"} />}
            </dl>
          </section>
          <section>
          <h3>
            {t("next.forecast_numbers")}
            {report.when === "today" && report.accuracy?.compared?.length ? <>{"\u00a0"}<Help text={t("next.gaps.pick")} about={t("next.forecast_numbers")} /></> : null}
          </h3>
          {report.when !== "future" && compared.length > 0 ? (
            <ComparedTable report={report} lines={compared} capacity={capacity} />
          ) : (
            <Facts
              items={[
                { label: t("next.cost_estimated"), value: balance.cost_eur === null ? "—" : money(balance.cost_eur) },
                { label: t("next.line.consumption"), value: energyText(balance.consumption_kwh) },
                report.solar && {
                  label: t("next.line.production"),
                  value: energyText(totals.production ?? view.summary.production_kwh),
                  help: view.weather.best_kwh && view.weather.share_percent !== null ? t("next.share_of_best", { percent: sharePart(view.weather.share_percent), days: view.weather.best_days ?? 0 }) : undefined,
                },
                { label: t("next.line.grid_import"), value: energyText(balance.import_kwh) },
                report.solar && { label: t("next.line.grid_export"), value: energyText(balance.export_kwh) },
                report.battery && { label: t("next.line.charge"), value: energyText(balance.charge_kwh) },
                report.battery && { label: t("next.line.discharge"), value: energyText(balance.discharge_kwh) },
                report.battery && {
                  label: t("next.line.soc_max"),
                  value: percentText(report.soc_max_percent ?? view.summary.soc_max_percent),
                  help: steadyDay(report) !== null ? undefined : t("next.at_time", { time: endClock((report.soc_max_hour ?? view.summary.soc_max_hour) * 60, language) }),
                },
                report.battery && { label: t("next.line.soc"), value: percentText(totals.soc ?? view.summary.soc_end_percent) },
                co2Fact(balance, report.carbon, t),
              ]}
            />
          )}
          </section>
          {report.when !== "future" && <CompareChart report={report} />}
        </div>
        {/* Plusieurs batteries : à côté des chiffres sur un volet large, à la suite sinon. */}
        <div>
          <PhasesCard view={view} />
          <BatteryPhases view={view} report={report} />
        </div>
      </div>
    </div>
  );
}

/** CO₂ des achats : ce que la première prévision en attendait, avec l'intensité connue alors, face
 * au bilan. Rien si l'un des deux manque, ou ne couvre qu'une partie du jour. */
function Co2Row({ report, both }: { report: DayReport; both: boolean }) {
  const { t } = useI18n();
  const { first_forecast: first, balance } = report;
  const { grid_import: bought, co2_g_kwh: intensity } = first ?? {};
  if (!first || !bought || !intensity || balance.co2_kg == null || balance.co2_hours !== balance.hours) return null;
  const expected = bought.reduce((sum, kwh, hour) => sum + (kwh * intensity[hour]) / 1000, 0);
  const gap = expected >= 0.01 ? Math.round((balance.co2_kg / expected - 1) * 100) : null;
  return (
    <tr>
      <th scope="row">{t("next.co2.label")}</th>
      <td>{co2Text(expected)}</td>
      <td>
        <b>{co2Text(balance.co2_kg)}</b>
      </td>
      {both && <NotYet />}
      <td>
        {gap === null ? "—" : (
          <span className="nx-trend" data-tone={gap > 0 ? "bad" : gap < 0 ? "good" : "same"}>
            {gap === 0 ? percentText(0) : `${gap > 0 ? "↑ +" : "↓ −"}${percentText(Math.abs(gap))}`}
          </span>
        )}
      </td>
    </tr>
  );
}

function useDayFootnote(report: DayReport | undefined, now: number | null): string {
  const { language, t } = useI18n();
  const { code, money } = useCurrency();
  const { today } = useShell();
  const before = useApi<DayReport>(report?.when === "today" ? `api/history/day/${shiftDay(today, -1)}?lang=${language}` : null, 0);
  if (!report) return "";
  if (report.when === "future") return t("next.all_planned");
  if (report.basis) return (report.balance.subscription_eur ?? 0) > 0 ? t("next.basis.only_subscription") : "";
  if (report.when === "past") return report.balance.hours_missing === 0 ? t("next.all_measured") : "";
  const parts: string[] = [];
  const [cost, former] = [report.balance.cost_eur, before.data?.balance.cost_eur ?? null];
  if (cost !== null && former !== null && report.balance.hours_missing === 0 && before.data?.balance.hours_missing === 0) {
    parts.push(gapText(cost, former, "yesterday", { code, money }, t));
  }
  // Dit au-dessus du coût dès qu'une heure est mesurée (``DayCostHead``).
  const until = report.measured ? null : (report.measured_until ?? now);
  if (until !== null) parts.push(measuredNote(t, until, language));
  return parts.join(" ");
}

type DayTab = "cost" | "consumption" | "devices" | "forecast";
export type SummaryTab = DayTab | "requests";

/** ``whole`` : le jour entier, prévision comprise ; ``report`` : ce que le bilan en compte. */
function DayTabContent({ tab, whole, report, view, footnote }: { tab: DayTab; whole: DayReport; report: DayReport; view: DayView | undefined; footnote: string }) {
  const { t } = useI18n();
  if (tab === "cost") return <CostPane balance={report.balance} state={dayCostState(report)} costs={report.costs} solar={report.solar} battery={report.battery} footnote={footnote} day={report} head={<DayCostHead report={whole} measured={report.basis === "measured"} />} />;
  if (tab === "consumption") return <ConsumptionPane report={report} />;
  if (tab === "devices") {
    return <DevicesPane devices={report.devices} estimates={report.estimates} last={report.day} ended={report.when === "past"} unmeasured={report.unmeasured} balance={(report.measured ?? report).balance} period="day" note={report.when === "today" ? t("next.devices_so_far") : report.when === "future" ? t("next.devices_planned") : undefined} />;
  }
  // Une prévision porte sur le jour entier : elle ne se compare pas à une partie du jour.
  return <ForecastPane report={whole} view={view} />;
}

/** Ce que compte le bilan : par défaut la journée entière aujourd'hui, les mesures un jour passé. */
function useBasis(day: string, report: DayReport | undefined): { basis: Basis; choose: (basis: Basis) => void; counted: DayReport | undefined } {
  const [chosen, setChosen] = useState<{ day: string; basis: Basis } | null>(null);
  const basis = chosen?.day === day ? chosen.basis : "estimated";
  const counted = report && basis === "measured" ? measuredOnly(report) : report;
  return { basis, choose: (next) => setChosen({ day, basis: next }), counted };
}

/** Bilan d'un jour, à droite de Journée (et plein écran sur téléphone). ``onChoose`` : l'écran
 * garde l'onglet choisi, et montre celui des demandes ; le téléphone les ouvre à part. */
export function DaySummary({ day, heading, chosen, focus = null, onChoose }: { day: string; heading: string; chosen?: SummaryTab; focus?: RequestsFocus | null; onChoose?: (tab: SummaryTab) => void }) {
  const { t } = useI18n();
  const minute = useNowMinute();
  const [own, setOwn] = useState<SummaryTab>("cost");
  const { report, view } = useDay(day);
  const plan = view.data?.day === day ? view.data : undefined;
  const list = useDayRequests(day, plan);
  const asks = onChoose !== undefined && list.kept;
  const wanted = chosen ?? own;
  const tab = wanted === "requests" && !asks ? "cost" : wanted;
  const { basis, choose, counted } = useBasis(day, report.data);
  const footnote = useDayFootnote(counted, minute / 60);
  const future = report.data?.when === "future";
  return (
    <div className="nx-summary">
      <header className="nx-pane-head">
        <h2>{future ? t("next.day_forecast") : heading}</h2>
      </header>
      <Tabs
        label={heading}
        value={tab}
        onChange={onChoose ?? setOwn}
        tabs={[
          { key: "cost", label: t("next.tab.cost") },
          { key: "consumption", label: t("next.consumption") },
          { key: "devices", label: t("next.nav.devices") },
          { key: "forecast", label: t("next.tab.forecast") },
          ...(asks ? [{ key: "requests" as const, label: t("next.tab.requests"), count: { value: list.open, title: t("next.asked.open_count", { count: list.open }) } }] : []),
        ]}
      />
      {tab === "requests" ? (
        <div className="nx-tab-body">
          <DayRequests day={day} plan={plan} report={report.data} list={list} focus={focus} />
        </div>
      ) : report.data && counted ? (
        <div className="nx-tab-body">
          {(tab === "cost" || tab === "consumption") && <BasisTabs report={report.data} basis={basis} onChange={choose} />}
          <DayTabContent tab={tab} whole={report.data} report={counted} view={plan} footnote={footnote} />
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
        { key: "week", label: t("next.period.week") },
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
  const [wanted, setTab] = useState<"consumption" | "curve" | "cost" | "devices" | "forecast" | "requests">("consumption");
  const [phone, setPhone] = useState(false);
  const { report, view } = useDay(day);
  const shown = view.data?.day === day ? view.data : undefined;
  const list = useDayRequests(day, shown);
  // Téléphone : six onglets n'y tiennent pas, les demandes s'ouvrent par leur lien.
  const asks = list.kept && !phone;
  const { within, focus, forget } = useRequestsTab(day, (id) => asks && list.has(id), () => setTab("requests"));
  const tab = wanted === "requests" && !asks ? "consumption" : wanted;
  const { basis, choose, counted } = useBasis(day, report.data);
  const footnote = useDayFootnote(counted, minute / 60);
  const time = useMeasuredTime(report.data);
  const open = (next: string) => go({ view: "report", period: "day", start: next === today ? null : next });
  const name = day === today ? t("plan.tabs.today") : day === shiftDay(today, -1) ? t("plan.tabs.yesterday") : dayName(day, today, language);
  return (
    <Split
      name="report"
      within={within}
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-report">
          {tabs}
          <DayNav label={name} day={day} last={today} onChange={open} />
          <WeatherStrip report={report.data} />
          <BasisTabs report={report.data} basis={basis} onChange={choose} />
          {report.data && counted ? (
            <CostPane balance={counted.balance} state={dayCostState(counted)} costs={counted.costs} solar={counted.solar} battery={counted.battery} footnote={footnote} head={<DayCostHead report={report.data} measured={basis === "measured"} />} />
          ) : (
            <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
          )}
          <PhoneMore onOpen={() => setPhone(true)} />
          <RequestsLink day={day} list={list} />
        </div>
      }
      right={
        <div className="nx-summary">
          <header className="nx-pane-head nx-pane-head-stacked">
            <h2>{t("next.the_detail")}</h2>
            <small>{[name, report.data?.measured && tab !== "forecast" && tab !== "requests" && (basis === "measured" ? `${t("next.measured")} ${t("next.until", { time })}` : t("next.basis.estimated"))].filter(Boolean).join(" · ")}</small>
          </header>
          <Tabs
            label={t("next.the_detail")}
            value={tab}
            onChange={(next) => {
              forget();
              setTab(next);
            }}
            tabs={[
              { key: "consumption", label: t("next.consumption") },
              { key: "curve", label: t("next.tab.curve") },
              { key: "cost", label: t("next.tab.cost") },
              { key: "devices", label: t("next.nav.devices") },
              { key: "forecast", label: t("next.tab.forecast") },
              ...(asks ? [{ key: "requests" as const, label: t("next.tab.requests"), count: { value: list.open, title: t("next.asked.open_count", { count: list.open }) } }] : []),
            ]}
          />
          {tab === "requests" && (
            <div className="nx-tab-body">
              <DayRequests day={day} plan={shown} report={report.data} list={list} focus={focus} />
            </div>
          )}
          {tab !== "requests" && report.data && counted && (
            <div className="nx-tab-body">
              {tab === "curve" && (
                <div className="nx-consumption">
                  <h3>{t("next.hour_by_hour")}</h3>
                  <DayCurves report={counted} now={day === today ? minute / 60 : null} label={t("next.hour_by_hour")} />
                </div>
              )}
              {tab === "cost" && <DayCosts report={counted} />}
              {tab !== "curve" && tab !== "cost" && <DayTabContent tab={tab} whole={report.data} report={counted} view={shown} footnote={footnote} />}
            </div>
          )}
        </div>
      }
    />
  );
}

function PeriodScreen({ period, tabs, start }: { period: LongPeriod; tabs: React.ReactNode; start: string | null }) {
  const { language, t } = useI18n();
  const { axis, code, money, symbol } = useCurrency();
  const { go } = usePanel();
  const { today } = useShell();
  const [tab, setTab] = useState<"energy" | "cost" | "devices">("energy");
  const [phone, setPhone] = useState(false);
  const current = periodStart(period, today);
  const shown = start ? periodStart(period, start) : current;
  const read = useApi<PeriodReport>(`api/history/period/${period}?start=${shown}`, 5 * 60_000);
  const report = read.data;
  const first = useFirstPeriod(period, shown);
  const open = (next: string) => go({ view: "report", period, start: next === current ? null : next });
  const buckets = report?.buckets ?? [];
  const bucketName = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString(language, period === "year" ? { month: "long" } : { weekday: "short", day: "numeric", month: "short" });
  // Jours de la semaine ou du mois, mois de l'année : une place par case, même sans donnée.
  const size = period === "week" ? 7 : period === "month" ? new Date(Date.UTC(Number(shown.slice(0, 4)), Number(shown.slice(5, 7)), 0)).getUTCDate() : 12;
  const ticks = (period === "week" ? [1, 2, 3, 4, 5, 6, 7] : period === "month" ? [1, 5, 10, 15, 20, 25, 30].filter((day) => day <= size) : [1, 3, 5, 7, 9, 11]).map((value) => ({
    x: value - 0.5,
    label: period === "week" ? new Date(`${shiftDay(shown, value - 1)}T12:00:00`).toLocaleDateString(language, { weekday: "short", day: "numeric" }) : period === "month" ? String(value) : new Date(Date.UTC(2026, value - 1, 15)).toLocaleDateString(language, { month: "short" }),
  }));
  // Chaque jour ou mois de la période, avec ou sans données.
  const cells = Array.from({ length: size }, (_, index) => {
    const value = period !== "year" ? shiftDay(shown, index) : `${shown.slice(0, 4)}-${String(index + 1).padStart(2, "0")}-01`;
    const balance = buckets.find((bucket) => bucket.start === value)?.balance;
    // Jour ou mois en cours : pas fini, ce qui n'est pas « mesuré en partie ». Avant sa première
    // heure close, il n'a encore rien, et rien ne lui manque.
    const now = value === (period === "year" ? periodStart("month", today) : today);
    const begun = balance !== undefined && balance.hours + balance.hours_missing > 0;
    const state = now && !begun ? "future" : coverageOf(value, balance, today, report?.measured_from);
    const open = !now || !report ? undefined : begun && report.measured_to ? t("next.open.until", lastMeasure(report.measured_to, language)) : "";
    const hours = balance && state === "partial" ? { count: balance.hours, total: balance.hours + balance.hours_missing } : undefined;
    return { value, from: index, to: index + 1, title: bucketName(value), balance, state, hours, open };
  });
  const states = new Set(cells.map((cell) => cell.state));
  const coverage = report && <CoverageNote report={report} />;
  const footnote = () => {
    // Deux semaines ou deux mois se comparent seulement s'ils sont mesurés et chiffrés en entier.
    if (!report || period === "year" || shown === current || shown === first || report.balance.cost_eur === null) return "";
    const { cost_eur: cost, hours, hours_missing, hours_priced } = report.balance;
    const former = hours_missing === 0 && hours_priced === hours ? report.previous_cost_eur : null;
    if (former === null) return t("next.not_compared");
    return gapText(cost, former, "before", { code, money }, t);
  };
  const open_ = (value: string) => go({ view: "report", period: period === "year" ? "month" : "day", start: value });
  return (
    <Split
      name="report"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-report">
          {tabs}
          <PeriodPicker period={period} shown={shown} first={first} today={today} onChange={open} />
          {report ? (
            <CostPane balance={report.balance} state={!complete(report.balance) ? "partial" : shown === current ? "so_far" : "final_period"} solar={report.solar} battery={report.battery} footnote={footnote()} coverage={coverage} />
          ) : (
            <HistoryWait period={period} start={shown} loading={read.loading} />
          )}
          <PhoneMore onOpen={() => setPhone(true)} />
        </div>
      }
      right={
        <div className="nx-summary">
          <header className="nx-pane-head nx-pane-head-stacked">
            <h2>{t("next.the_detail")}</h2>
            <small>{periodName(period, shown, language)}</small>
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
                <div className="nx-consumption nx-day-energy">
                  <EnergyTotals balance={report.balance} own={report.solar || report.battery} total={t("next.total_measured")} autonomy={t("next.day_autonomy")} />
                  <EnergyChart
                    solar={report.solar}
                    battery={report.battery}
                    domain={[0, size]}
                    ticks={ticks}
                    slots={cells.map(({ balance, ...cell }) => ({
                      ...cell,
                      total: balance?.consumption_kwh ?? null,
                      solar: balance?.solar_kwh ?? null,
                      battery: balance?.battery_kwh ?? null,
                      grid: balance ? sum(balance.grid_off_peak_kwh, balance.grid_peak_kwh, balance.grid_unpriced_kwh) : null,
                      charge: balance?.grid_charge_kwh ?? null,
                      sold: balance?.export_kwh ?? null,
                    }))}
                  />
                  <EnergyFacts balance={report.balance} solar={report.solar} carbon={report.carbon} />
                </div>
              )}
              {tab === "cost" && (
                <div className="nx-consumption nx-day-energy nx-costs">
                  <h3>{t(period === "year" ? "next.cost_by_month" : "next.cost_by_day")}</h3>
                  {(states.has("missing") || states.has("partial") || cells.some((cell) => cell.open)) && (
                    <div className="nx-keys">
                      <GapKeys states={states} open={cells.some((cell) => cell.open)} />
                    </div>
                  )}
                  <Plot
                    label={t(period === "year" ? "next.cost_by_month" : "next.cost_by_day")}
                    unit={symbol}
        money={axis}
                    domain={[0, size]}
                    ticks={ticks}
                    stops={cells.map((cell) => cell.from + 0.5)}
                    gaps={gapsOf(cells)}
                    columns={cells.map(({ from, to, balance, open: under }) => ({ from, to, open: under !== undefined, parts: [{ key: "cost", color: COLORS.grid, value: balance?.cost_eur ?? 0 }] }))}
                    min={0.5}
                    read={(x) => {
                      const cell = cells[Math.floor(x)];
                      if (!cell) return null;
                      if (cell.open !== undefined && !cell.balance?.hours) return { title: cell.title, rows: openRow(cell, t) };
                      if (!cell.balance || cell.state === "missing" || cell.state === "future") {
                        return { title: cell.title, rows: [{ label: t(cell.state === "future" ? "next.to_come" : "next.gap_missing"), value: "" }] };
                      }
                      const { cost_eur: cost, reference_cost_eur: reference } = cell.balance;
                      return {
                        title: cell.title,
                        rows: [
                          { label: t("next.tab.cost"), value: cost === null ? t("next.cost_unknown") : money(cost), color: COLORS.grid },
                          ...(report.solar || report.battery
                            ? [{ label: t("next.calc.reference"), value: reference === null ? "—" : money(reference) }]
                            : []),
                          ...hoursRow(cell, t),
                        ],
                      };
                    }}
                  />
                  <ul className="nx-list nx-buckets">
                    {cells
                      .filter((cell) => cell.state !== "future")
                      .reverse()
                      .map(({ value, title, balance, state }) => (
                        <li key={value} data-state={state}>
                          <Plain onClick={() => open_(value)}>
                            <span>
                              <b>{capitalized(title)}</b>
                            </span>
                            {state === "missing" || !balance ? (
                              <small>{t("next.gap_missing")}</small>
                            ) : (
                              <>
                                <small>
                                  {state === "partial" && `${t("next.gap_partial")} · `}
                                  {energyText(balance.consumption_kwh)}
                                </small>
                                <strong>{balance.cost_eur === null ? t("next.cost_unknown") : money(balance.cost_eur)}</strong>
                              </>
                            )}
                          </Plain>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
              {tab === "devices" && <DevicesPane devices={report.devices} estimates={report.estimates} last={report.end} unmeasured={report.unmeasured} balance={report.balance} period={period} note={t("next.devices_cost")} />}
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
