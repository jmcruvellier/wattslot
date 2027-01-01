// Réglages de fonctionnement (lot 4.2) : liste de tâches, prévision de repli et calcul
// automatique (/api/settings/planning) ; notifications (lot 5.6, /api/settings/notifications) ;
// thème, gardé sur l'appareil (lot 6b.1). Lot 6b.6 : la page Réglages est une liste
// (`SettingsHome`) ; notifications, calcul et affichage ont chacun leur sous-page, et chaque
// sous-page enregistre ses propres réglages. La sous-page « Assistant vocal » (`VoiceSettings`)
// lit et modifie l'assistant dans Home Assistant.
// Les choix sont lus dans HA (/api/settings/choices) ; sans HA, ou pour une valeur absente de la
// liste, la saisie libre reste possible.
// La sous-page du calcul règle aussi la durée de l'historique par heure
// (/api/settings/retention) : en extension, elle vient des options de Home Assistant et se lit
// seulement ; la raccourcir demande une confirmation (purge de la nuit ; l'allonger ensuite relit HA).
// Elle règle aussi la relecture des mesures entre deux calculs (`actual_refresh_minutes`) et l'heure
// de la maintenance de nuit (/api/settings/maintenance, réglable aussi en extension) : deux
// réglages que seule l'API changeait, ou le code (constaté le 02/12/2026).

import { useEffect, useState } from "react";

import { useCards } from "../ui/cards";
import { ApiError, getJson, putJson } from "../api";
import NumberInput from "../common/NumberInput";
import { zoned } from "../i18n/homeTime";
import { useI18n } from "../i18n/I18nProvider";
import type { Health } from "../nav/about";
import AppearanceSection from "./AppearanceSection";
import { settingsChanged } from "./changed";
import SettingsHome from "./SettingsHome";
import NotificationSettingsSection, { type NotificationSettings, type SleepHours } from "./NotificationSettings";
import PublishedSensors from "./PublishedSensors";
import Button from "../ui/Button";
import { SettingList } from "../ui/SettingRow";
import Sheet from "../ui/Sheet";
import StateMessage from "../ui/StateMessage";
import Switch from "../ui/Switch";
import VoiceSettings from "./VoiceSettings";
import SleepSettings from "./SleepSettings";
import Unsaved from "../ui/UnsavedForm";
import Select from "../ui/Select";

export interface PlanningSettings {
  objective: string; // ancien réglage, gardé tel quel (l'objectif se règle dans Ma maison)
  todo_entity: string | null;
  forecast_entities: string[];
  // Entité météo de HA : temps et températures prévus, lus à chaque calcul (issue 454) ;
  // absente des réglages d'avant.
  weather_entity?: string | null;
  scheduler_enabled: boolean;
  run_minute: number;
  actual_refresh_minutes: number; // relecture des mesures entre deux calculs ; 0 : jamais
  // Réglages d'avant le lot 5.6, gardés tels quels : les notifications ont leurs réglages.
  notify_service: string | null;
  notify_language: string;
}

export interface Choice {
  id: string;
  name: string | null;
}

export interface SettingsChoices {
  connected: boolean;
  todo_lists: Choice[];
  notify_services: Choice[];
  forecast_entities: Choice[];
  weather_entities?: Choice[];
}

export interface Retention {
  raw_days: number;
  quarter_days: number;
  hour_days: number | null; // null : sans limite
}

// Durées proposées pour l'historique par heure, en jours ; une autre valeur (API, options de
// l'extension) s'affiche en jours.
const HOUR_CHOICES = [92, 183, 365, 456, 730, 1825, 3650];

// Rythmes proposés pour relire les mesures entre deux calculs, en minutes ; 0 : seulement au
// calcul et au bouton « Rafraîchir ». Une autre valeur (API) reste proposée telle quelle.
const REFRESH_CHOICES = [0, 5, 10, 15, 30, 60];

interface MaintenanceSchedule {
  at: string; // heure de la maison, « HH:MM:SS »
}

interface SchedulerStatus {
  enabled: boolean;
  next_run_at: string | null;
}

type Load =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      settings: PlanningSettings;
      notifications: NotificationSettings;
      sleep: SleepHours | null; // heures de sommeil, lues pour les notifications
      choices: SettingsChoices;
      scheduler: SchedulerStatus | null;
      retention: Retention | null; // null : non lue, la section ne s'affiche pas
      savedHours: number | null; // durée enregistrée, pour savoir si on la raccourcit
      addon: boolean;
      schedule: MaintenanceSchedule | null; // heure de la maintenance ; null : non lue
      savedSchedule: string | null;
      nextMaintenance: string | null; // prochaine maintenance (instant), si elle tourne
      saved: string; // réglages enregistrés, pour savoir si le formulaire est modifié
    };

type Save = "idle" | "saving" | "saved" | "invalid" | "failed";
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function label(choice: Choice): string {
  return choice.name ? `${choice.name} (${choice.id})` : choice.id;
}

// Liste déroulante des choix de HA, « aucun » compris, et la valeur actuelle si HA ne la propose
// pas (entité supprimée, HA déconnecté).
function ChoiceSelect({
  id,
  value,
  choices,
  onChange,
}: {
  id: string;
  value: string | null;
  choices: Choice[];
  onChange: (value: string | null) => void;
}) {
  const { t } = useI18n();
  const known = value === null || choices.some((choice) => choice.id === value);
  return (
    <Select id={id} value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
      <option value="">{t("settings.none")}</option>
      {!known && <option value={value}>{t("settings.unknown", { id: value })}</option>}
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id}>
          {label(choice)}
        </option>
      ))}
    </Select>
  );
}

export type SettingsPage = "main" | "notifications" | "voice" | "calculation" | "display" | "sleep";

export default function SettingsScreen({ page = "main" }: { page?: SettingsPage }) {
  const { t } = useI18n();
  if (page === "main") return <SettingsHome />;
  if (page === "voice") return <VoiceSettings />;
  if (page === "sleep") return <SleepSettings />;
  if (page === "display") {
    return (
      <section className="settings-page" aria-labelledby="display-title">
        <h2 id="display-title" className="visually-hidden">
          {t("settings.appearance.title")}
        </h2>
        <AppearanceSection />
      </section>
    );
  }
  return <SettingsForm page={page} />;
}

function SettingsForm({ page }: { page: "notifications" | "calculation" }) {
  const { language, t } = useI18n();
  const cards = useCards();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [save, setSave] = useState<Save>("idle");
  const [attempt, setAttempt] = useState(0); // « Réessayer »
  const [confirming, setConfirming] = useState(false); // historique raccourci : à confirmer

  useEffect(() => {
    const controller = new AbortController();
    const optional = <T,>(url: string) =>
      page === "calculation" ? getJson<T>(url, controller.signal).catch(() => null) : Promise.resolve(null);
    Promise.all([
      getJson<PlanningSettings>("api/settings/planning", controller.signal),
      getJson<NotificationSettings>("api/settings/notifications", controller.signal),
      getJson<SettingsChoices>("api/settings/choices", controller.signal),
      getJson<SchedulerStatus>("api/planning/status", controller.signal).catch(() => null),
      optional<Retention>("api/settings/retention"),
      optional<Health>("api/health"),
      optional<MaintenanceSchedule>("api/settings/maintenance"),
      optional<{ next_run_at: string | null }>("api/maintenance"),
      page === "notifications" ? getJson<SleepHours>("api/settings/sleep", controller.signal).catch(() => null) : null,
    ])
      .then(([settings, notifications, choices, scheduler, retention, health, schedule, maintenance, sleep]) =>
        setLoad({
          status: "ready",
          settings,
          notifications,
          sleep,
          choices,
          scheduler,
          retention,
          savedHours: retention?.hour_days ?? null,
          addon: health?.mode === "addon",
          schedule,
          savedSchedule: schedule?.at ?? null,
          nextMaintenance: maintenance?.next_run_at ?? null,
          saved: JSON.stringify([settings, notifications, retention, schedule]),
        }),
      )
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ status: "error" });
      });
    return () => controller.abort();
  }, [attempt, page]);

  if (load.status === "loading") return <StateMessage kind="loading" title={t("settings.loading")} />;
  if (load.status === "error") {
    return (
      <StateMessage
        kind="error"
        title={t("settings.error")}
        onRetry={() => {
          setLoad({ status: "loading" });
          setAttempt((count) => count + 1);
        }}
      />
    );
  }
  const { settings, notifications, choices, scheduler, retention, savedHours, addon, schedule, savedSchedule, nextMaintenance } =
    load;
  const scheduleEdited = schedule !== null && schedule.at !== savedSchedule;
  const refreshText = (minutes: number) =>
    minutes === 0 ? t("settings.scheduler.refresh_off") : t("settings.scheduler.refresh_every", { minutes });
  const hours = retention?.hour_days ?? null;
  const hoursText = (days: number | null) => {
    if (days === null) return t("settings.history.unlimited");
    return HOUR_CHOICES.includes(days) ? t(`settings.history.duration.d${days}`) : t("settings.history.days", { count: days });
  };
  const hoursEdited = retention !== null && !addon && hours !== savedHours;
  // Seul un historique plus court supprime des données : allonger ne demande rien.
  const shortened = hoursEdited && hours !== null && (savedHours === null || hours < savedHours);

  const change = (patch: Partial<PlanningSettings>) => {
    setSave("idle");
    setLoad({ ...load, settings: { ...settings, ...patch } });
  };

  const changeNotifications = (next: NotificationSettings) => {
    setSave("idle");
    setLoad({ ...load, notifications: next });
  };

  const onSave = async (confirmed = false) => {
    if (page === "calculation" && shortened && !confirmed) {
      setConfirming(true);
      return false;
    }
    setConfirming(false);
    setSave("saving");
    try {
      // Chaque sous-page enregistre ses propres réglages.
      if (page === "notifications") {
        const saved = await putJson<NotificationSettings>("api/settings/notifications", notifications);
        setLoad({ ...load, notifications: saved, saved: JSON.stringify([settings, saved, retention, schedule]) });
      } else {
        const saved = await putJson<PlanningSettings>("api/settings/planning", settings);
        const kept = hoursEdited ? await putJson<Retention>("api/settings/retention", retention) : retention;
        const planned = scheduleEdited
          ? await putJson<MaintenanceSchedule>("api/settings/maintenance", schedule)
          : schedule;
        // Prochaine maintenance relue : elle suit l'heure qu'on vient d'enregistrer.
        const next = scheduleEdited
          ? await getJson<{ next_run_at: string | null }>("api/maintenance").then(
              (found) => found.next_run_at,
              () => null,
            )
          : nextMaintenance;
        setLoad({
          ...load,
          settings: saved,
          retention: kept,
          savedHours: kept?.hour_days ?? null,
          schedule: planned,
          savedSchedule: planned?.at ?? null,
          nextMaintenance: next,
          saved: JSON.stringify([saved, notifications, kept, planned]),
        });
      }
      setSave("saved");
      settingsChanged();
      return true;
    } catch (error) {
      setSave(error instanceof ApiError && error.status === 422 ? "invalid" : "failed");
      return false;
    }
  };

  const forecastChoices = [
    ...choices.forecast_entities,
    ...settings.forecast_entities
      .filter((id) => !choices.forecast_entities.some((choice) => choice.id === id))
      .map((id) => ({ id, name: null })),
  ];

  return (
    <section className="settings-page" aria-labelledby="settings-page-title">
      {/* Titre de la barre du haut, repris pour l'ordre des titres de la page. */}
      <h2 id="settings-page-title" className="visually-hidden">
        {t(page === "notifications" ? "nav.notifications" : "nav.calculation")}
      </h2>
      {!choices.connected && (
        <p role="status" className="settings-note">
          {t("settings.not_connected")}
        </p>
      )}
      {page === "calculation" && !cards && <p className="settings-note settings-intro">{t("settings.intro")}</p>}

      {page === "notifications" && (
        <NotificationSettingsSection
          settings={notifications}
          sleep={load.sleep}
          choices={choices.notify_services}
          onChange={changeNotifications}
          onSaved={() => setLoad({ ...load, saved: JSON.stringify([settings, notifications, retention, schedule]) })}
        />
      )}
      {page === "calculation" && (
        <>
          <h3 id="tasks" className="home-summary-heading">
            {t("settings.tasks.title")}
          </h3>
          <SettingList>
            <div className="ui-setting-row">
              <span>
                <label className="ui-row-label" htmlFor="todo-entity">
                  {t("settings.tasks.list")}
                </label>
                <span className="ui-row-help">{t("settings.tasks.help")}</span>
              </span>
              <ChoiceSelect
                id="todo-entity"
                value={settings.todo_entity}
                choices={choices.todo_lists}
                onChange={(todo_entity) => change({ todo_entity })}
              />
            </div>
          </SettingList>

          <h3 id="scheduler" className="home-summary-heading">
            {t("settings.scheduler.title")}
          </h3>
          <SettingList>
            <Switch
              label={t("settings.scheduler.enabled")}
              description={
                settings.scheduler_enabled && scheduler?.enabled && scheduler.next_run_at
                  ? t("settings.scheduler.next", { time: new Date(scheduler.next_run_at).toLocaleString(language, zoned()) })
                  : undefined
              }
              checked={settings.scheduler_enabled}
              onChange={(scheduler_enabled) => change({ scheduler_enabled })}
            />
            {settings.scheduler_enabled && (
              <div className="ui-setting-row settings-row-inline">
                <label className="ui-row-label" htmlFor="run-minute">
                  {capitalized(t("settings.scheduler.minute"))}
                </label>
                <NumberInput
                  id="run-minute"
                  className="settings-minute"
                  min={0}
                  max={59}
                  integer
                  value={settings.run_minute}
                  onChange={(run_minute) => change({ run_minute })}
                />
              </div>
            )}
            {settings.scheduler_enabled && (
              <div className="ui-setting-row">
                <span>
                  <label className="ui-row-label" htmlFor="refresh-minutes">
                    {t("settings.scheduler.refresh")}
                  </label>
                  <span className="ui-row-help">{t("settings.scheduler.refresh_help")}</span>
                </span>
                <select
                  id="refresh-minutes"
                  value={settings.actual_refresh_minutes}
                  onChange={(event) => change({ actual_refresh_minutes: Number(event.target.value) })}
                >
                  {[...new Set([...REFRESH_CHOICES, settings.actual_refresh_minutes])]
                    .sort((a, b) => a - b)
                    .map((minutes) => (
                      <option key={minutes} value={minutes}>
                        {refreshText(minutes)}
                      </option>
                    ))}
                </select>
              </div>
            )}
          </SettingList>

          {/* Météo de HA (issue 454) : temps et températures prévus, lus à chaque calcul. */}
          <h3 id="weather" className="home-summary-heading">
            {t("settings.weather.title")}
          </h3>
          <SettingList>
            <div className="ui-setting-row">
              <span>
                <label className="ui-row-label" htmlFor="weather-entity">
                  {t("settings.weather.entity")}
                </label>
                <span className="ui-row-help">{t("settings.weather.help")}</span>
              </span>
              <ChoiceSelect
                id="weather-entity"
                value={settings.weather_entity ?? null}
                choices={choices.weather_entities ?? []}
                onChange={(weather_entity) => change({ weather_entity })}
              />
            </div>
          </SettingList>

          <h3 id="forecast" className="home-summary-heading">
            {t("settings.forecast.title")}
            {forecastChoices.length > 0 && (
              <span className="settings-aside">
                {" "}
                ·{" "}
                {t("settings.forecast.selected", {
                  count: settings.forecast_entities.length,
                  total: forecastChoices.length,
                })}
              </span>
            )}
          </h3>
          <p className="settings-note settings-intro">{t("settings.forecast.help")}</p>
          {forecastChoices.length === 0 ? (
            <p className="settings-note">{t("settings.forecast.none")}</p>
          ) : (
            <div className="ui-setting-list forecast-sensors" role="group" aria-label={t("settings.forecast.entities")}>
              {forecastChoices.map((choice) => (
                <Switch
                  key={choice.id}
                  label={choice.name ?? choice.id}
                  description={
                    choices.forecast_entities.some((known) => known.id === choice.id)
                      ? choice.id
                      : t("settings.unknown", { id: choice.id })
                  }
                  checked={settings.forecast_entities.includes(choice.id)}
                  onChange={(checked) =>
                    change({
                      forecast_entities: checked
                        ? [...settings.forecast_entities, choice.id]
                        : settings.forecast_entities.filter((id) => id !== choice.id),
                    })
                  }
                />
              ))}
            </div>
          )}

          {retention && (
            <>
              <h3 id="history" className="home-summary-heading">
                {t("settings.history.title")}
              </h3>
              <SettingList>
                {addon ? (
                  <div className="ui-setting-row">
                    <span>
                      <span className="ui-row-label">{t("settings.history.hours")}</span>
                      <span className="ui-row-help">{t("settings.history.addon_help")}</span>
                    </span>
                    <span className="settings-readonly">{hoursText(hours)}</span>
                  </div>
                ) : (
                  <div className="ui-setting-row">
                    <span>
                      <label className="ui-row-label" htmlFor="hour-days">
                        {t("settings.history.hours")}
                      </label>
                      <span className="ui-row-help">{t("settings.history.hours_help")}</span>
                    </span>
                    <select
                      id="hour-days"
                      value={hours ?? ""}
                      onChange={(event) => {
                        setSave("idle");
                        const hour_days = event.target.value ? Number(event.target.value) : null;
                        setLoad({ ...load, retention: { ...retention, hour_days } });
                      }}
                    >
                      {[...new Set([...HOUR_CHOICES, ...(hours === null ? [] : [hours])])]
                        .sort((a, b) => a - b)
                        .map((days) => (
                          <option key={days} value={days}>
                            {hoursText(days)}
                          </option>
                        ))}
                      <option value="">{hoursText(null)}</option>
                    </select>
                  </div>
                )}
                {schedule && (
                  <div className="ui-setting-row">
                    <span>
                      <label className="ui-row-label" htmlFor="maintenance-at">
                        {t("settings.history.maintenance")}
                      </label>
                      <span className="ui-row-help">
                        {t("settings.history.maintenance_help")}
                        {nextMaintenance &&
                          ` ${t("settings.history.maintenance_next", {
                            time: new Date(nextMaintenance).toLocaleString(language, zoned()),
                          })}`}
                      </span>
                    </span>
                    <input
                      id="maintenance-at"
                      type="time"
                      step={60}
                      required
                      value={schedule.at.slice(0, 5)}
                      onChange={(event) => {
                        if (!event.target.value) return;
                        setSave("idle");
                        setLoad({ ...load, schedule: { at: `${event.target.value}:00` } });
                      }}
                    />
                  </div>
                )}
              </SettingList>
            </>
          )}
        </>
      )}

      <div className="settings-foot settings-save">
        <span>
          {save === "saved" && (
            <span role="status" className="settings-ok">
              {t("settings.saved")}
            </span>
          )}
          {(save === "invalid" || save === "failed") && <span role="alert">{t(`settings.${save}`)}</span>}
          <Unsaved dirty={JSON.stringify([settings, notifications, retention, schedule]) !== load.saved} save={() => onSave()} />
        </span>
        <button type="button" className="ui-button ui-button-primary" disabled={save === "saving"} onClick={() => void onSave()}>
          {t("settings.save")}
        </button>
      </div>

      {/* Sous « Enregistrer » : cette section enregistre elle-même, tout de suite. */}
      {page === "calculation" && <PublishedSensors />}

      <Sheet
        open={confirming}
        title={t("settings.history.confirm_title", { duration: hoursText(hours) })}
        onClose={() => setConfirming(false)}
      >
        <p>{t("settings.history.confirm_body")}</p>
        <div className="settings-confirm">
          <Button onClick={() => setConfirming(false)}>{t("settings.history.cancel")}</Button>
          <Button variant="primary" onClick={() => void onSave(true)}>
            {t("settings.history.confirm", { duration: hoursText(hours) })}
          </Button>
        </div>
      </Sheet>
    </section>
  );
}
