// Réglages d'un chauffe-eau (issue 455, lot 1), dans sa feuille de « Ma maison », sous
// « Comportement » : à résistance ou thermodynamique, et pour un thermodynamique l'air aspiré, sa
// sonde (capteurs de température de HA) et l'appoint électrique. Listes déroulantes, comme le reste
// de la feuille (maquette validée le 14/12/2026). Au lot 1, enregistrés sans rien changer au calcul.

import { useEffect, useState } from "react";

import { getJson } from "../api";
import { Hint } from "../common/Advanced";
import NumberInput from "../common/NumberInput";
import { useI18n } from "../i18n/I18nProvider";
import { DEFAULT_WATER_HEATER, type AirSource, type HeaterType, type WaterHeaterSettings } from "./configuration";
import type { EntityChoice } from "./types";

const DEFAULT_BACKUP = -5; // °C, proposé quand on choisit un appoint automatique

export default function WaterHeaterEditor({
  settings,
  name,
  onChange,
}: {
  settings: WaterHeaterSettings | null;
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
              <select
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
              </select>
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
        </>
      )}
    </fieldset>
  );
}
