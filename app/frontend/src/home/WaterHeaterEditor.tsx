// Réglages d'un chauffe-eau (issue 455, lot 1), dans sa feuille de « Ma maison », sous
// « Comportement » : à résistance ou thermodynamique, et pour un thermodynamique l'air aspiré, sa
// sonde (capteurs de température de HA) et l'appoint électrique. Listes déroulantes, comme le reste
// de la feuille (maquette validée le 14/12/2026). Au lot 1, enregistrés sans rien changer au calcul.

import { useEffect, useState } from "react";

import { getJson } from "../api";
import { Hint } from "../common/Advanced";
import NumberInput from "../common/NumberInput";
import { useI18n } from "../i18n/I18nProvider";
import { duration, kwh } from "../plan/format";
import { DEFAULT_WATER_HEATER, type AirSource, type HeaterType, type WaterHeaterSettings } from "./configuration";
import type { EntityChoice } from "./types";
import Select from "../ui/Select";

const DEFAULT_BACKUP = -5; // °C, proposé quand on choisit un appoint automatique
const DEFAULT_GAP = 12; // heures, proposé quand on choisit un écart entre deux chauffes

export default function WaterHeaterEditor({
  settings,
  saved = null,
  deviceKey,
  name,
  onChange,
}: {
  settings: WaterHeaterSettings | null;
  saved?: WaterHeaterSettings | null; // réglages enregistrés, pour l'aperçu appris
  deviceKey: string;
  name: string;
  onChange: (settings: WaterHeaterSettings) => void;
}) {
  const { t } = useI18n();
  const current = settings ?? DEFAULT_WATER_HEATER;
  const heatPump = current.type === "HeatPumpWaterHeater";
  // Capteurs de température de HA, lus quand un thermodynamique est choisi ; HA déconnecté :
  // seule la sonde déjà enregistrée reste proposée.
  const [sensors, setSensors] = useState<EntityChoice[]>([]);
  useEffect(() => {
    if (!heatPump) return;
    const controller = new AbortController();
    getJson<EntityChoice[]>("api/home/temperature-sensors", controller.signal)
      .then(setSensors)
      .catch(() => undefined);
    return () => controller.abort();
  }, [heatPump]);
  const change = (update: Partial<WaterHeaterSettings>) => onChange({ ...current, ...update });
  // L'aperçu appris suit les réglages enregistrés : un thermodynamique pas encore enregistré, ou
  // une autre sonde choisie, le disent avant d'enregistrer.
  const savedHeatPump =
    saved?.type === "HeatPumpWaterHeater" && saved.air_sensor === current.air_sensor && saved.air === current.air;
  const known = current.air_sensor === null || sensors.some((sensor) => sensor.entity_id === current.air_sensor);

  return (
    <fieldset aria-label={t("water_heater.title", { device: name })}>
      <legend className="visually-hidden">{t("water_heater.title", { device: name })}</legend>
      <label>
        {t("water_heater.type")}{" "}
        <select value={current.type} onChange={(event) => change({ type: event.target.value as HeaterType })}>
          <option value="ResistiveWaterHeater">{t("water_heater.types.ResistiveWaterHeater")}</option>
          <option value="HeatPumpWaterHeater">{t("water_heater.types.HeatPumpWaterHeater")}</option>
        </select>
      </label>
      <Hint text={t("water_heater.type_hint")} />
      {/* Écart entre deux chauffes, tous types : un cycle fini à 1h ne laisse plus placer le
          suivant à 2h, ballon encore chaud (17/12/2026). */}
      <p>
        <label>
          {t("water_heater.gap")}{" "}
          <select
            value={current.min_gap_hours ? "min" : "none"}
            onChange={(event) =>
              change({ min_gap_hours: event.target.value === "none" ? null : current.min_gap_hours || DEFAULT_GAP })
            }
          >
            <option value="none">{t("water_heater.gap_none")}</option>
            <option value="min">{t("water_heater.gap_min")}</option>
          </select>
        </label>{" "}
        {!!current.min_gap_hours && (
          <>
            <NumberInput
              aria-label={t("water_heater.gap_hours")}
              min={1}
              max={24}
              step={1}
              integer
              value={current.min_gap_hours}
              onChange={(min_gap_hours) => change({ min_gap_hours })}
            />{" "}
            h
          </>
        )}
        <Hint text={t("water_heater.gap_hint")} />
      </p>
      {heatPump && (
        <>
          <p>
            <label>
              {t("water_heater.air")}{" "}
              <select value={current.air} onChange={(event) => change({ air: event.target.value as AirSource })}>
                <option value="OutdoorAir">{t("water_heater.airs.OutdoorAir")}</option>
                <option value="IndoorAir">{t("water_heater.airs.IndoorAir")}</option>
              </select>
            </label>
          </p>
          <p>
            <label>
              {t("water_heater.sensor")}{" "}
              <Select
                value={current.air_sensor ?? ""}
                onChange={(event) => change({ air_sensor: event.target.value || null })}
              >
                <option value="">{t("water_heater.no_sensor")}</option>
                {!known && current.air_sensor && <option value={current.air_sensor}>{current.air_sensor}</option>}
                {sensors.map((sensor) => (
                  <option key={sensor.entity_id} value={sensor.entity_id}>
                    {sensor.name ? `${sensor.name} (${sensor.entity_id})` : sensor.entity_id}
                  </option>
                ))}
              </Select>
            </label>
            <Hint text={t("water_heater.sensor_hint")} />
          </p>
          <p>
            <label>
              {t("water_heater.backup")}{" "}
              <select
                value={current.backup_below === null ? "none" : "below"}
                onChange={(event) =>
                  change({ backup_below: event.target.value === "none" ? null : current.backup_below ?? DEFAULT_BACKUP })
                }
              >
                <option value="none">{t("water_heater.backup_none")}</option>
                <option value="below">{t("water_heater.backup_below")}</option>
              </select>
            </label>{" "}
            {current.backup_below !== null && (
              <>
                <NumberInput
                  aria-label={t("water_heater.backup_threshold")}
                  min={-30}
                  max={20}
                  step={1}
                  integer
                  value={current.backup_below}
                  onChange={(backup_below) => change({ backup_below })}
                />{" "}
                °C
              </>
            )}
            {current.backup_below !== null && <Hint text={t("water_heater.backup_hint")} />}
          </p>
          <LearnedPreview deviceKey={deviceKey} saved={savedHeatPump} />
        </>
      )}
    </fieldset>
  );
}

interface LearnedPoint {
  temperature: number;
  minutes: number;
  energy_kwh: number;
}

interface HeaterLearning {
  available: boolean;
  reason: string | null;
  source: string | null;
  cycles: number;
  temperature_min: number | null;
  temperature_max: number | null;
  measured_slope: boolean;
  points: LearnedPoint[];
  // Avec une sonde : le recalage de la prévision sur elle (issue 464, point 2).
  air_fit?: AirFit | null;
}

interface AirFit {
  follows: boolean; // la sonde suit l'extérieur : son écart moyen ; sinon, deux exemples
  gap: number;
  at_0: number;
  at_15: number;
  days: number;
}

/** Phrase du recalage : l'écart d'une sonde qui suit l'extérieur, sinon ce qu'elle lit à 0 et
 * 15 °C dehors (une cave qui amortit). */
function airFitText(air: AirFit, t: ReturnType<typeof useI18n>["t"]): string {
  if (!air.follows) {
    return t("water_heater.learning.air_fit.damped", { at_0: kwh(air.at_0, 0), at_15: kwh(air.at_15, 0), days: air.days });
  }
  return t(`water_heater.learning.air_fit.${air.gap >= 0 ? "above" : "below"}`, { gap: kwh(Math.abs(air.gap), 1), days: air.days });
}

/** Durée de chauffe apprise selon la température de l'air (issue 455, lot 2), d'après les
 * réglages enregistrés : un choix pas encore enregistré le dit. */
function LearnedPreview({ deviceKey, saved }: { deviceKey: string; saved: boolean }) {
  const { language, t } = useI18n();
  const [learning, setLearning] = useState<HeaterLearning | null>(null);
  useEffect(() => {
    if (!saved) return;
    const controller = new AbortController();
    getJson<HeaterLearning>(`api/home/water-heater/${encodeURIComponent(deviceKey)}/learning`, controller.signal)
      .then(setLearning)
      .catch(() => undefined);
    return () => controller.abort();
  }, [deviceKey, saved]);

  if (!saved) return <p className="dim">{t("water_heater.learning.save_first")}</p>;
  if (learning === null) return null;
  if (!learning.available) return <p className="dim">{t(`water_heater.learning.reasons.${learning.reason ?? "no_cycles"}`)}</p>;
  return (
    <div className="water-heater-learning">
      <p>{t("water_heater.learning.title")}</p>
      <ul>
        {learning.points.map((point) => (
          <li key={point.temperature}>
            {t("water_heater.learning.point", {
              temperature: point.temperature,
              duration: duration(point.minutes, language),
              energy: kwh(point.energy_kwh, 1),
            })}
          </li>
        ))}
      </ul>
      <small className="dim">
        {t(`water_heater.learning.basis.${learning.source ?? "sensor"}`, {
          cycles: learning.cycles,
          min: kwh(learning.temperature_min, 0),
          max: kwh(learning.temperature_max, 0),
        })}
        {!learning.measured_slope && ` ${t("water_heater.learning.default_curve")}`}
        {learning.air_fit && ` ${airFitText(learning.air_fit, t)}`}
      </small>
    </div>
  );
}
