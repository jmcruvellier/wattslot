// Capteurs publiés dans Home Assistant (expérimental) : la prévision de consommation de la
// maison (trois capteurs), et le plan du jour (prochaine action et cycles de la journée, issue
// 437), écrits par le serveur (/api/settings/sensors). Chaque interrupteur enregistre tout de
// suite, sans « Enregistrer » : la réponse dit si Home Assistant a accepté l'écriture. Sans
// réponse du serveur à l'ouverture, la section n'est pas affichée.

import { useEffect, useState } from "react";

import { getJson, putJson } from "../api";
import { time } from "../plan/format";
import { useI18n } from "../i18n/I18nProvider";
import { SettingList } from "../ui/SettingRow";
import Switch from "../ui/Switch";

export interface PublishedSensorsState {
  consumption_forecast: boolean;
  entities: string[];
  plan?: boolean;
  plan_entities?: string[];
  available: boolean; // faux : pas de connexion à Home Assistant réglée
  read_only?: boolean; // version d'essai : connectée, mais rien n'est écrit
  published_at: string | null;
  error: "refused" | "unreachable" | "unknown" | null;
}

type Settings = { consumption_forecast: boolean; plan: boolean };

function Entities({ entities }: { entities: string[] }) {
  return (
    <ul className="settings-note published-sensors">
      {entities.map((entity) => (
        <li key={entity}>
          <code>{entity}</code>
        </li>
      ))}
    </ul>
  );
}

export default function PublishedSensors() {
  const { language, t } = useI18n();
  const [state, setState] = useState<PublishedSensorsState | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    getJson<PublishedSensorsState>("api/settings/sensors", controller.signal)
      .then(setState)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (state === null) return null;

  const plan = state.plan ?? false;
  const change = async (update: Partial<Settings>) => {
    setSaving(true);
    setFailed(false);
    try {
      const settings: Settings = {
        consumption_forecast: state.consumption_forecast,
        plan,
        ...update,
      };
      setState(
        await putJson<PublishedSensorsState>("api/settings/sensors", settings),
      );
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <h3 id="published-sensors" className="home-summary-heading">
        {t("settings.sensors.title")}
        <span className="settings-aside">
          {" "}
          · {t("settings.sensors.experimental")}
        </span>
      </h3>
      <p className="settings-note settings-intro">
        {t("settings.sensors.help")}
      </p>
      <SettingList>
        <Switch
          label={t("settings.sensors.consumption_forecast")}
          description={t("settings.sensors.consumption_forecast_help")}
          checked={state.consumption_forecast}
          disabled={saving}
          onChange={(checked) => void change({ consumption_forecast: checked })}
        />
        <Switch
          label={t("settings.sensors.plan")}
          description={t("settings.sensors.plan_help")}
          checked={plan}
          disabled={saving}
          onChange={(checked) => void change({ plan: checked })}
        />
      </SettingList>
      {failed && (
        <p role="alert" className="settings-note settings-danger">
          {t("settings.failed")}
        </p>
      )}
      {(state.consumption_forecast || plan) && (
        <>
          <Entities
            entities={[
              ...(state.consumption_forecast ? state.entities : []),
              ...(plan ? (state.plan_entities ?? []) : []),
            ]}
          />
          {state.available && state.read_only && (
            <p role="status" className="settings-note">
              {t("settings.sensors.read_only")}
            </p>
          )}
          {!state.available && (
            <p role="status" className="settings-note">
              {t("settings.sensors.not_connected")}
            </p>
          )}
          {state.error && (
            <p role="alert" className="settings-note settings-danger">
              {t(`settings.sensors.error_${state.error}`)}
            </p>
          )}
          {!state.error && state.published_at && (
            <p role="status" className="settings-note settings-ok">
              {t("settings.sensors.published", {
                time: time(state.published_at, language),
              })}
            </p>
          )}
        </>
      )}
    </>
  );
}
