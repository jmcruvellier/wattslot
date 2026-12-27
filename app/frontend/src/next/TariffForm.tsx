// Contrat en trois sous-vues : les prix, les plages horaires avec leur aperçu, le reste du
// contrat. Elles reçoivent la même copie du tarif : passer de l'une à l'autre ne perd rien.
// Les champs sont ceux de l'éditeur de l'ancien design (TariffEditor), rangés autrement.

import { lazy, Suspense } from "react";

import Advanced, { Hint } from "../common/Advanced";
import {
  DEFAULT_PRICE_EUR_KWH,
  TARIFF_KINDS,
  TARIFF_TEMPLATES,
  type ColorPrices,
  type PriceBand,
  type Tariff,
} from "../home/configuration";
import { bandTime } from "../home/summaryText";
import {
  BandDays,
  Contract,
  Entity,
  HolidaysSetting,
  Hour,
  Minute,
  Price,
  PriceUnit,
  ProposeButton,
  StatesInput,
} from "../home/TariffEditor";
import { readsFixedPrices, withKind, withPreset } from "../home/tariffDraft";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import Choices from "../ui/Choices";
import { Plain, Tabs } from "./ui";

const TariffPreview = lazy(() => import("../home/TariffPreview"));

export type TariffTab = "price" | "hours" | "other";
type Change = (tariff: Tariff | null) => void;

const BASE_LABEL = {
  SingleTariff: "tariff.base_single",
  TimeOfUseTariff: "tariff.base_time_of_use",
  DayColorTariff: "tariff.base_unknown",
  DynamicTariff: "tariff.base_unknown",
} as const;

export default function TariffForm({ tariff, tab, onTab, onChange }: { tariff: Tariff | null; tab: TariffTab; onTab: (tab: TariffTab) => void; onChange: Change }) {
  const { t } = useI18n();
  const { perKwh } = useCurrency();
  if (tariff === null) {
    return (
      <div className="expert-form nx-tariff">
        <p>{t("tariff.none", { price: perKwh(DEFAULT_PRICE_EUR_KWH) })}</p>
        <div className="nx-actions">
          <ProposeButton onChange={onChange} />
          {TARIFF_KINDS.map((kind) => (
            <button key={kind} type="button" onClick={() => onChange(TARIFF_TEMPLATES[kind])}>
              {t(`tariff.use.${kind}`)}
            </button>
          ))}
          <button type="button" onClick={() => onChange(withPreset(TARIFF_TEMPLATES.DayColorTariff, "ejp"))}>
            {t("tariff.use.ejp")}
          </button>
        </div>
      </div>
    );
  }
  // Un prix unique et un prix dynamique n'ont pas de plages.
  const timed = tariff.kind === "TimeOfUseTariff" || tariff.kind === "DayColorTariff";
  const tabs: TariffTab[] = timed ? ["price", "hours", "other"] : ["price", "other"];
  const shown = tabs.includes(tab) ? tab : "price";
  return (
    <div className="expert-form nx-tariff">
      <Tabs label={t("tariff.title")} value={shown} onChange={onTab} tabs={tabs.map((key) => ({ key, label: t(`next.set.tariff.${key}`) }))} />
      <div className="nx-tab-body">
        {shown === "price" && <Prices tariff={tariff} onChange={onChange} />}
        {shown === "hours" && <Bands tariff={tariff} onChange={onChange} onPrices={() => onTab("price")} />}
        {shown === "other" && <Others tariff={tariff} onChange={onChange} />}
      </div>
    </div>
  );
}

function useBandName(): (band: PriceBand) => string {
  const { t, language } = useI18n();
  return (band) => {
    const hour = (value: number, minute = 0) => bandTime(value * 60 + minute, language);
    const days = band.weekdays.map((day) => t(`cycle.weekdays.${["MO", "TU", "WE", "TH", "FR", "SA", "SU"][day]}`)).join(" ");
    const months = band.months.map((month) => new Date(2026, month - 1, 1).toLocaleDateString(language, { month: "short" })).join(" ");
    return [`${hour(band.start_hour, band.start_minute)} – ${hour(band.end_hour, band.end_minute)}`, days, months].filter(Boolean).join(", ");
  };
}

/** Un prix par ligne : hors plages, puis celui de chaque plage. */
function BandPrices({ bands, onChange }: { bands: PriceBand[]; onChange: (bands: PriceBand[]) => void }) {
  const name = useBandName();
  return bands.map((band, index) => {
    const set = (change: Partial<PriceBand>) => onChange(bands.map((item, at) => (at === index ? { ...item, ...change } : item)));
    return (
      <div key={index} className="nx-price">
        <Price
          label={name(band)}
          value={band.eur_kwh}
          onChange={(eur_kwh) => set({ eur_kwh })}
          entity={band.eur_kwh_entity}
          onEntity={(eur_kwh_entity) => set({ eur_kwh_entity })}
        />
      </div>
    );
  });
}

function Prices({ tariff, onChange }: { tariff: Tariff; onChange: Change }) {
  const { t } = useI18n();
  const setColor = (index: number, change: Partial<ColorPrices>) =>
    onChange({ ...tariff, colors: tariff.colors.map((color, at) => (at === index ? { ...color, ...change } : color)) });
  return (
    <>
      <Choices
        label={t("tariff.kind")}
        value={tariff.kind}
        options={TARIFF_KINDS.map((kind) => ({ value: kind, label: t(`tariff.kinds.${kind}`), hint: t(`tariff.kind_hints.${kind}`) }))}
        onChange={(kind) => onChange(withKind(tariff, kind))}
      />

      {tariff.kind === "DynamicTariff" && (
        <section>
          <h3>{t("next.set.tariff.source")}</h3>
          <Entity label={t("tariff.price_entity")} value={tariff.price_entity} onChange={(price_entity) => onChange({ ...tariff, price_entity })} />
          <Hint text={t("tariff.price_entity_hint")} />
        </section>
      )}

      {tariff.kind === "DayColorTariff" && (
        <section>
          <h3>{t("next.set.tariff.source")}</h3>
          <Entity label={t("tariff.color_entity")} value={tariff.color_entity} onChange={(color_entity) => onChange({ ...tariff, color_entity })} />
          <Hint text={t("tariff.color_entity_hint")} />
          <Advanced name="colors" modified={tariff.color_tomorrow_entity !== null}>
            <Entity
              label={t("tariff.color_tomorrow_entity")}
              value={tariff.color_tomorrow_entity}
              onChange={(color_tomorrow_entity) => onChange({ ...tariff, color_tomorrow_entity })}
            />
          </Advanced>
        </section>
      )}

      <section>
        <h3>{t("next.set.tariff.prices")}</h3>
        <div className="nx-price">
          <Price
            label={t(BASE_LABEL[tariff.kind])}
            value={tariff.base_eur_kwh}
            onChange={(base_eur_kwh) => onChange({ ...tariff, base_eur_kwh })}
            entity={tariff.base_eur_kwh_entity}
            onEntity={(base_eur_kwh_entity) => onChange({ ...tariff, base_eur_kwh_entity })}
          />
        </div>
        {tariff.kind === "TimeOfUseTariff" && <BandPrices bands={tariff.bands} onChange={(bands) => onChange({ ...tariff, bands })} />}
        {(tariff.kind === "DynamicTariff" || readsFixedPrices(tariff)) && <PriceUnit tariff={tariff} onChange={onChange} />}
      </section>

      {tariff.kind === "DayColorTariff" && (
        <>
          <p>{t("tariff.colors_hint")}</p>
          <div className="nx-colors">
            {tariff.colors.map((color, index) => (
              <fieldset key={index} aria-label={t("tariff.color_named", { color: color.color })}>
                <legend>{color.color ? t("tariff.color_named", { color: color.color }) : t("tariff.add_color")}</legend>
                <label>
                  {t("tariff.color")} <input value={color.color} onChange={(event) => setColor(index, { color: event.target.value })} />
                </label>
                <StatesInput states={color.states ?? []} onChange={(states) => setColor(index, { states })} />
                <div className="nx-price">
                  <Price
                    label={t("tariff.base_color")}
                    value={color.base_eur_kwh}
                    onChange={(base_eur_kwh) => setColor(index, { base_eur_kwh })}
                    entity={color.base_eur_kwh_entity}
                    onEntity={(base_eur_kwh_entity) => setColor(index, { base_eur_kwh_entity })}
                  />
                </div>
                <BandPrices bands={color.bands} onChange={(bands) => setColor(index, { bands })} />
                <button type="button" className="nx-quiet" onClick={() => onChange({ ...tariff, colors: tariff.colors.filter((_, at) => at !== index) })}>
                  {t("tariff.remove_color")}
                </button>
              </fieldset>
            ))}
          </div>
          <div className="nx-actions">
            <button
              type="button"
              onClick={() => onChange({ ...tariff, colors: [...tariff.colors, { color: "", states: [], base_eur_kwh: tariff.base_eur_kwh, bands: [] }] })}
            >
              {t("tariff.add_color")}
            </button>
            <span>{t("tariff.preset")}</span>
            {(["tempo", "ejp"] as const).map((preset) => (
              <button key={preset} type="button" onClick={() => onChange(withPreset(tariff, preset))}>
                {t(`tariff.presets.${preset}`)}
              </button>
            ))}
            <Hint text={t("tariff.preset_hint")} />
          </div>
        </>
      )}

      <div className="nx-actions nx-actions-apart">
        <ProposeButton onChange={onChange} />
        <button type="button" className="nx-quiet" onClick={() => onChange(null)}>
          {t("tariff.reset")}
        </button>
      </div>
    </>
  );
}

/** Plages d'une journée : heures à la minute, jours, mois ; leur prix se change avec les autres. */
function BandList({ bands, fallback, label, onChange, onPrices }: {
  bands: PriceBand[];
  fallback: number;
  label: string;
  onChange: (bands: PriceBand[]) => void;
  onPrices: () => void;
}) {
  const { t } = useI18n();
  const { perKwh } = useCurrency();
  return (
    <>
      <ul className="nx-bands">
        {bands.map((band, index) => {
          const set = (change: Partial<PriceBand>) => onChange(bands.map((item, at) => (at === index ? { ...item, ...change } : item)));
          const whole = band.end_hour === 24;
          return (
            <li key={index} aria-label={`${label}${t("tariff.band", { number: index + 1 })}`}>
              <div className="nx-band-hours">
                <Hour label={t("tariff.from")} value={band.start_hour} from={0} to={23} onChange={(start_hour) => set({ start_hour })} />
                <Minute label={t("tariff.start_minute")} value={band.start_minute ?? 0} onChange={(start_minute) => set({ start_minute })} />
                <Hour
                  label={t("tariff.to")}
                  value={band.end_hour}
                  from={1}
                  to={24}
                  onChange={(end_hour) => set({ end_hour, end_minute: end_hour === 24 ? 0 : (band.end_minute ?? 0) })}
                />
                <Minute label={t("tariff.end_minute")} value={whole ? 0 : (band.end_minute ?? 0)} disabled={whole} onChange={(end_minute) => set({ end_minute })} />
                <Plain className="nx-link" aria-label={t("next.set.tariff.edit_price", { price: perKwh(band.eur_kwh) })} onClick={onPrices}>
                  {perKwh(band.eur_kwh)}
                </Plain>
                <button type="button" className="nx-quiet" onClick={() => onChange(bands.filter((_, at) => at !== index))}>
                  {t("tariff.remove_band")}
                </button>
              </div>
              <BandDays band={band} onChange={set} />
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={() => onChange([...bands, { start_hour: 0, start_minute: 0, end_hour: 6, end_minute: 0, eur_kwh: fallback, weekdays: [], months: [] }])}
      >
        {t("tariff.add_band")}
      </button>
    </>
  );
}

function Bands({ tariff, onChange, onPrices }: { tariff: Tariff; onChange: Change; onPrices: () => void }) {
  const { t } = useI18n();
  return (
    <div className="nx-columns">
      <section>
        {tariff.kind === "TimeOfUseTariff" ? (
          <BandList bands={tariff.bands} fallback={tariff.base_eur_kwh} label="" onPrices={onPrices} onChange={(bands) => onChange({ ...tariff, bands })} />
        ) : (
          tariff.colors.map((color, index) => (
            <section key={index}>
              <h3>{t("tariff.color_named", { color: color.color })}</h3>
              <BandList
                bands={color.bands}
                fallback={color.base_eur_kwh}
                label={`${color.color} · `}
                onPrices={onPrices}
                onChange={(bands) => onChange({ ...tariff, colors: tariff.colors.map((item, at) => (at === index ? { ...item, bands } : item)) })}
              />
            </section>
          ))
        )}
      </section>
      <section>
        <Suspense fallback={null}>
          <TariffPreview tariff={tariff} />
        </Suspense>
        {tariff.kind === "DayColorTariff" && (
          <Hour
            label={t("tariff.color_day_start")}
            value={tariff.color_day_start_hour}
            from={0}
            to={23}
            onChange={(color_day_start_hour) => onChange({ ...tariff, color_day_start_hour })}
          />
        )}
        <HolidaysSetting tariff={tariff} onChange={onChange} />
      </section>
    </div>
  );
}

function Others({ tariff, onChange }: { tariff: Tariff; onChange: Change }) {
  const { t } = useI18n();
  const alone = tariff.kind !== "DynamicTariff" && !readsFixedPrices(tariff) && tariff.export_entity !== null;
  return (
    <div className="nx-columns">
      <section>
        <h3>{t("next.set.tariff.subscription")}</h3>
        <Contract tariff={tariff} onChange={onChange} />
      </section>
      <section>
        <h3>{t("next.set.tariff.resale")}</h3>
        <div className="nx-price">
          <Price
            label={t(tariff.export_entity ? "tariff.export_unknown" : "tariff.export")}
            value={tariff.export_eur_kwh}
            onChange={(export_eur_kwh) => onChange({ ...tariff, export_eur_kwh })}
          />
        </div>
        <Hint text={t("tariff.export_hint")} />
        <Advanced name="export" modified={tariff.export_entity !== null}>
          <Entity label={t("tariff.export_entity")} value={tariff.export_entity} onChange={(export_entity) => onChange({ ...tariff, export_entity })} />
          {alone && <PriceUnit tariff={tariff} onChange={onChange} />}
        </Advanced>
      </section>
    </div>
  );
}
