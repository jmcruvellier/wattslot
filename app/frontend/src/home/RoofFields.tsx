// Installation solaire : nombre de panneaux et puissance maximale, pour dessiner le toit de
// « Maintenant » et ses jauges. La prévision a sa propre description (PanelsEditor).

import { Hint } from "../common/Advanced";
import NumberInput from "../common/NumberInput";
import { useI18n } from "../i18n/I18nProvider";
import type { DeviceSettings } from "./configuration";
import { PLACES } from "../next/roof";

export default function RoofFields({ settings, name, onChange }: {
  settings: DeviceSettings;
  name: string; // nom de l'installation, pour les noms accessibles
  onChange: (update: Pick<DeviceSettings, "panel_count"> | Pick<DeviceSettings, "max_power_w">) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <label>
        <span>
          {t("roof.title")}
          <Hint text={t("roof.intro")} />
        </span>
        <NumberInput
          nullable
          integer
          min={1}
          max={1000}
          aria-label={`${t("roof.title")}, ${name}`}
          value={settings.panel_count ?? null}
          onChange={(panel_count) => onChange({ panel_count })}
        />
      </label>
      <label>
        <span>
          {t("roof.power")}
          <Hint text={t("roof.power_help")} />
        </span>
        <span className="roof-power">
          <NumberInput
            nullable
            min={1}
            max={1_000_000}
            step={10}
            aria-label={`${t("roof.power")}, ${name}`}
            value={settings.max_power_w ?? null}
            onChange={(max_power_w) => onChange({ max_power_w })}
          />{" "}
          W
        </span>
      </label>
      {(settings.panel_count ?? 0) > PLACES && <p>{t("roof.limit", { count: PLACES })}</p>}
    </>
  );
}
