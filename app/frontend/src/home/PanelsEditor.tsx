// Panneaux d'une installation solaire (lot 4.4) : ce qu'il faut pour une prévision Open-Meteo
// calculée par l'application, utilisée seulement sans prévision au tableau Énergie de HA. Un ou
// plusieurs champs (puissance crête, inclinaison, orientation), l'onduleur et le rendement.

import { useId, type ReactNode } from "react";

import Advanced, { Hint } from "../common/Advanced";
import NumberInput from "../common/NumberInput";
import { useI18n } from "../i18n/I18nProvider";
import { useCards } from "../ui/cards";
import type { Configuration, PanelArray, SolarPanels } from "./configuration";

// Orientations proposées, en degrés de boussole (180 : plein sud).
const ORIENTATIONS = [
  ["north", 0],
  ["north_east", 45],
  ["east", 90],
  ["south_east", 135],
  ["south", 180],
  ["south_west", 225],
  ["west", 270],
  ["north_west", 315],
] as const;

const NEW_ARRAY: PanelArray = { kwp: 3, tilt: 30, azimuth: 180 };
const DEFAULT_EFFICIENCY = 0.9; // backend : solar_panels.SolarPanels

function NumberField({ label, unit, value, min, max, step, onChange }: {
  label: string;
  unit?: string; // dans le nouveau design, l'unité tient avec son champ
  value: number;
  min: number;
  max?: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label>
      {label}{" "}
      <NumberInput min={min} max={max} step={step} integer={step === 1} value={value} onChange={onChange} />
      {useCards() && unit && <span> {unit}</span>}
    </label>
  );
}

/** Emplacements déjà donnés, sans doublon. */
export const locationsOf = (configuration: Configuration): string[] => [
  ...new Set(configuration.devices.map((item) => item.panels?.location?.trim()).filter((item): item is string => !!item)),
];

export default function PanelsEditor({ id, panels, name, locations, onChange, children }: {
  id?: string;
  panels: SolarPanels | null;
  name: string; // nom de l'installation, pour les noms accessibles
  locations: string[];
  onChange: (panels: SolarPanels | null) => void;
  children?: ReactNode; // à la fin de la carte
}) {
  const { t } = useI18n();
  const list = useId();
  const cards = useCards(); // une carte par installation ; l'aide, commune, est au-dessus
  const legend = <legend>{cards ? name : t("panels.title", { device: name })}</legend>;

  if (panels === null) {
    return (
      <fieldset id={id} aria-label={t("panels.title", { device: name })}>
        {legend}
        <p>{t(cards ? "home_summary.panels.undescribed" : "panels.unset")}</p>
        <button type="button" onClick={() => onChange({ arrays: [NEW_ARRAY], inverter_kw: null, efficiency: DEFAULT_EFFICIENCY })}>
          {t("panels.describe")}
        </button>
        {children}
      </fieldset>
    );
  }

  const setArray = (index: number, change: Partial<PanelArray>) =>
    onChange({
      ...panels,
      arrays: panels.arrays.map((array, at) => (at === index ? { ...array, ...change } : array)),
    });

  return (
    <fieldset id={id} aria-label={t("panels.title", { device: name })}>
      {legend}
      {!cards && <p>{t("panels.help")}</p>}
      <ul>
        <li>
          <label>
            {t("roof.location")}{" "}
            <input
              type="text"
              className="panels-location"
              list={list}
              maxLength={60}
              autoComplete="off"
              value={panels.location ?? ""}
              onChange={(event) => onChange({ ...panels, location: event.target.value || null })}
            />
          </label>
          <label>
            {t("roof.count")}{" "}
            <NumberInput nullable integer min={1} max={1000} value={panels.count ?? null} onChange={(count) => onChange({ ...panels, count })} />
          </label>
          <datalist id={list}>
            {locations.filter((item) => item !== panels.location).map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        </li>
      </ul>
      <ul>
        {panels.arrays.map((array, index) => {
          const known = ORIENTATIONS.some(([, degrees]) => degrees === array.azimuth);
          return (
            <li key={index} aria-label={t("panels.array", { number: index + 1 })}>
              {cards && panels.arrays.length > 1 && <b>{t("panels.array", { number: index + 1 })}</b>}
              <NumberField
                label={t("panels.kwp")}
                unit="kWc"
                value={array.kwp}
                min={0.1}
                step={0.01}
                onChange={(kwp) => setArray(index, { kwp })}
              />{" "}
              {!cards && "kWc "}
              <NumberField
                label={t("panels.tilt")}
                unit="°"
                value={array.tilt}
                min={0}
                max={90}
                step={1}
                onChange={(tilt) => setArray(index, { tilt })}
              />
              {!cards && "° "}
              <label>
                {t("panels.orientation")}{" "}
                <select
                  value={known ? String(array.azimuth) : "custom"}
                  onChange={(event) => {
                    if (event.target.value !== "custom") setArray(index, { azimuth: Number(event.target.value) });
                  }}
                >
                  {ORIENTATIONS.map(([key, degrees]) => (
                    <option key={key} value={String(degrees)}>
                      {t(`panels.orientations.${key}`)}
                    </option>
                  ))}
                  {!known && <option value="custom">{t("panels.degrees", { degrees: array.azimuth })}</option>}
                </select>
              </label>{" "}
              {panels.arrays.length > 1 && (
                <button
                  type="button"
                  onClick={() => onChange({ ...panels, arrays: panels.arrays.filter((_, at) => at !== index) })}
                >
                  {t("panels.remove")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <button type="button" onClick={() => onChange({ ...panels, arrays: [...panels.arrays, NEW_ARRAY] })}>
        {t("panels.add")}
      </button>
      {!cards && <Hint text={t("panels.arrays_hint")} />}
      <Advanced
        name="panels"
        folded={cards}
        modified={
          panels.inverter_kw !== null ||
          panels.efficiency !== DEFAULT_EFFICIENCY ||
          panels.arrays.some((array) => !ORIENTATIONS.some(([, degrees]) => degrees === array.azimuth))
        }
      >
      <ul>
        {panels.arrays.map((array, index) => (
          <li key={index}>
            <NumberField
              label={t("panels.azimuth", { number: index + 1 })}
              unit="°"
              value={array.azimuth}
              min={0}
              max={359}
              step={1}
              onChange={(azimuth) => setArray(index, { azimuth })}
            />
            {!cards && "°"}
          </li>
        ))}
      </ul>
      <p>
        <label>
          {t("panels.inverter")}{" "}
          <NumberInput
            nullable
            min={0.1}
            step={0.1}
            value={panels.inverter_kw}
            placeholder={t("panels.no_inverter")}
            onChange={(inverter_kw) => onChange({ ...panels, inverter_kw })}
          />
          {cards && <span> kW</span>}
        </label>{" "}
        {!cards && "kW "}
        <NumberField
          label={t("panels.efficiency")}
          unit="%"
          value={Math.round(panels.efficiency * 100)}
          min={1}
          max={100}
          step={1}
          onChange={(percent) => onChange({ ...panels, efficiency: percent / 100 })}
        />{" "}
        {!cards && "%"}
      </p>
      </Advanced>
      <button type="button" onClick={() => onChange(null)}>
        {t("panels.clear")}
      </button>
      {children}
    </fieldset>
  );
}
