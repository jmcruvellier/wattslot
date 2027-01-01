// Section « Notifications » des réglages (lot 5.6), en listes comme les autres pages : l'envoi
// (appareil commun, autre service, langue), puis une ligne par notification du catalogue avec
// son interrupteur. Une notification activée montre ses options en résumé (rythme, appareil,
// heures de silence), qui se déplie pour les régler et envoyer un essai. Le planning de la semaine
// a ses jours d'envoi et son heure. Réglages de /api/settings/notifications, enregistrés avec le
// reste de la page.

import { useState } from "react";

import { useCards } from "../ui/cards";
import { putJson } from "../api";
import { useHomeFeatures } from "../home/features";
import { useI18n } from "../i18n/I18nProvider";
import { LANGUAGE_NAMES, LANGUAGES, type Language } from "../i18n/translate";
import { duration, hourText } from "../plan/format";
import Icon from "../ui/Icon";
import { SettingList } from "../ui/SettingRow";
import Switch from "../ui/Switch";
import Select from "../ui/Select";
import Unsaved from "../ui/UnsavedForm";

export type NotificationKind =
  | "recommendation"
  | "week"
  | "device_now"
  | "plan_gap"
  | "battery_full"
  | "forecast_drop"
  | "full_charge"
  | "unusual_cycle"
  | "resources";
export const KINDS: NotificationKind[] = [
  "recommendation",
  "week",
  "device_now",
  "plan_gap",
  "battery_full",
  "forecast_drop",
  "full_charge",
  "unusual_cycle",
  "resources",
];

// Jours de la semaine, lundi = 0 comme côté serveur ; libellés de l'éditeur de cycle.
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] as const;

export interface QuietHours {
  start: string; // « 22:00:00 »
  end: string;
}

export interface Rule {
  enabled: boolean;
  service: string | null; // aucun : l'appareil commun
  quiet_hours: QuietHours | null;
  // Silence des heures de sommeil de la maison ; ``own_hours`` : les siennes, gardées pendant ce
  // temps. Absents d'un serveur d'avant le 01/01/2027.
  follows_sleep?: boolean;
  own_hours?: QuietHours | null;
}

// Heures de sommeil de la maison (/api/settings/sleep), à son heure.
export interface SleepHours extends QuietHours {
  enabled: boolean;
  configured: boolean; // déjà activées une fois
  lights_out: boolean; // lumière éteinte dans la maison dessinée, sur tous les écrans
}

export interface RecommendationRule extends Rule {
  cadence: "every_run" | "when_changed" | "daily";
  daily_at: string;
  // La veille au soir, le plan de demain, à partir de cette heure ; null : pas d'envoi.
  evening_at?: string | null;
}

const DEFAULT_EVENING = "21:00";

export interface WeekRule extends Rule {
  weekdays: number[]; // lundi = 0
  at: string;
}

// « Lancez X » (18/12/2026) : l'avance avant le départ prévu, puis le rappel jusqu'à l'heure,
// plus fréquent que l'avance ; absents d'un serveur d'avant.
export interface DeviceNowRule extends Rule {
  lead_min?: number;
  repeat_min?: number | null;
  announced?: boolean; // aussi les équipements sans capteur annoncés, sur demande
}

const LEADS = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 90, 120];
const REPEATS = [5, 10, 15, 20, 30, 45, 60, 90];
const DEFAULT_LEAD = 15;

// Charge complète de la batterie (issue 462) : la veille, à partir de cette heure.
export interface FullChargeRule extends Rule {
  at: string;
}

// Cycle inhabituel (31/12/2026) : sa puissance ; les cycles trop longs aussi, sur demande.
export interface UnusualRule extends Rule {
  long?: boolean;
}

export interface NotificationSettings {
  service: string | null;
  language: Language;
  recommendation: RecommendationRule;
  week: WeekRule;
  device_now: DeviceNowRule;
  plan_gap: Rule;
  battery_full: Rule;
  forecast_drop: Rule;
  full_charge?: FullChargeRule; // absente d'un serveur d'avant l'issue 462
  unusual_cycle?: UnusualRule; // absente d'un serveur d'avant le 31/12/2026
  resources: Rule; // alertes de ressources (disque, mémoire, calcul lent), activées par défaut
}

export interface Choice {
  id: string;
  name: string | null;
}

type Test = { status: "idle" | "sending" } | { status: "sent"; message: string } | { status: "failed"; reason: string };

// Service ou entité notify, ou script de HA (issue 444), comme le serveur.
const NOTIFY_PATTERN = /^(notify|script)\.[a-z0-9_]+$/;

/** Les notifications à montrer. Sans batterie ni panneaux, leurs messages n'ont pas lieu d'être
 * (sauf déjà activés). La charge complète : seulement avec une batterie, et un serveur qui la
 * connaît. */
export function shownKinds(settings: NotificationSettings, features: { battery: boolean; solar: boolean }): NotificationKind[] {
  return KINDS.filter(
    (kind) =>
      settings[kind] !== undefined &&
      (settings[kind].enabled ||
        ((kind !== "battery_full" || features.battery) &&
          (kind !== "full_charge" || features.battery) &&
          (kind !== "forecast_drop" || features.solar))),
  );
}

/** Ses propres heures de silence, même quand elle suit celles de la maison. */
export const ownHours = (rule: Rule): QuietHours | null => (rule.follows_sleep ? (rule.own_hours ?? null) : rule.quiet_hours);

const DEFAULT_QUIET: QuietHours = { start: "22:00", end: "07:00" };

/** « 22:00:00 » → « 22:00 » pour un champ d'heure. */
const hhmm = (value: string) => value.slice(0, 5);

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Nom d'un service dans les listes : son nom dans HA, sinon son identifiant. */
function label(choice: Choice): string {
  return choice.name ?? choice.id;
}

function ServiceSelect({
  id,
  value,
  choices,
  empty,
  onChange,
}: {
  id: string;
  value: string | null;
  choices: Choice[];
  empty: string;
  onChange: (value: string | null) => void;
}) {
  const { t } = useI18n();
  const known = value === null || choices.some((choice) => choice.id === value);
  return (
    <Select id={id} value={value ?? ""} onChange={(event) => onChange(event.target.value || null)}>
      <option value="">{empty}</option>
      {!known && <option value={value}>{t("settings.unknown", { id: value })}</option>}
      {choices.map((choice) => (
        <option key={choice.id} value={choice.id} title={choice.id}>
          {label(choice)}
        </option>
      ))}
    </Select>
  );
}

export default function NotificationSettingsSection({
  settings,
  sleep = null,
  choices,
  onChange,
  onSaved,
}: {
  settings: NotificationSettings;
  sleep?: SleepHours | null; // heures de sommeil ; aucune : non lues
  choices: Choice[];
  onChange: (settings: NotificationSettings) => void;
  onSaved?: () => void; // réglages enregistrés par un essai
}) {
  const { language, t } = useI18n();
  const cards = useCards();
  const features = useHomeFeatures();
  const [freeService, setFreeService] = useState("");
  const [tests, setTests] = useState<Partial<Record<NotificationKind, Test>>>({});

  const setRule = <K extends NotificationKind>(kind: K, patch: Partial<NotificationSettings[K]>) =>
    onChange({ ...settings, [kind]: { ...settings[kind], ...patch } });

  // L'essai envoie avec les réglages enregistrés : on enregistre d'abord.
  const onTest = async (kind: NotificationKind) => {
    setTests((current) => ({ ...current, [kind]: { status: "sending" } }));
    let result: Test;
    try {
      await putJson<NotificationSettings>("api/settings/notifications", settings);
      onSaved?.();
      const response = await fetch(`api/notifications/${kind}/test`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { message?: string; detail?: unknown };
      if (response.ok) {
        result = { status: "sent", message: body.message ?? "" };
      } else {
        const known = ["no_notify_service", "no_plan", "no_week", "read_only"];
        const reason =
          response.status === 503
            ? "not_connected"
            : typeof body.detail === "string" && known.includes(body.detail)
              ? body.detail
              : "failed";
        result = { status: "failed", reason };
      }
    } catch {
      result = { status: "failed", reason: "failed" };
    }
    setTests((current) => ({ ...current, [kind]: result }));
  };

  const sleepText = sleep?.enabled
    ? t("settings.notification.quiet.sleep", { start: hourText(sleep.start, language), end: hourText(sleep.end, language) })
    : t("settings.notification.quiet.sleep_off");
  const chooseQuiet = (kind: NotificationKind, choice: string) => {
    const own = ownHours(settings[kind]!);
    if (choice === "sleep") setRule(kind, { follows_sleep: true, own_hours: own });
    else setRule(kind, { follows_sleep: false, own_hours: null, quiet_hours: choice === "own" ? (own ?? DEFAULT_QUIET) : null });
  };

  // Résumé des options d'une notification : rythme, appareil, heures de silence.
  const summary = (kind: NotificationKind) => {
    const rule = settings[kind]!;
    const parts: string[] = [];
    if (kind === "recommendation") {
      const { cadence, daily_at, evening_at } = settings.recommendation;
      parts.push(
        cadence === "daily"
          ? `${t("settings.notification.cadence.daily")} ${t("settings.notification.cadence.at")} ${hhmm(daily_at)}`
          : t(`settings.notification.cadence.${cadence}`),
      );
      if (evening_at) parts.push(t("settings.notification.evening.summary", { time: hhmm(evening_at) }));
    }
    if (kind === "week") {
      const { weekdays, at } = settings.week;
      const days = [...weekdays].sort((a, b) => a - b).map((day) => t(`cycle.weekdays.${WEEKDAYS[day]}`));
      parts.push(`${days.join(", ")} ${t("settings.notification.cadence.at")} ${hhmm(at)}`);
    }
    if (kind === "full_charge" && settings.full_charge) {
      parts.push(`${t("settings.notification.cadence.at")} ${hhmm(settings.full_charge.at)}`);
    }
    if (kind === "unusual_cycle" && settings.unusual_cycle?.long) parts.push(t("settings.notification.long.summary"));
    if (kind === "device_now") {
      const lead = settings.device_now.lead_min ?? DEFAULT_LEAD;
      const repeat = settings.device_now.repeat_min;
      parts.push(lead === 0 ? t("settings.notification.ahead.at_start") : t("settings.notification.ahead.before", { duration: duration(lead, language) }));
      if (repeat) parts.push(t("settings.notification.ahead.summary_repeat", { duration: duration(repeat, language) }));
      if (settings.device_now.announced) parts.push(t("settings.notification.ahead.announced_summary"));
    }
    const own = rule.service && choices.find((choice) => choice.id === rule.service);
    parts.push(rule.service ? (own ? label(own) : rule.service) : t("settings.notification.common_service"));
    if (rule.follows_sleep) parts.push(sleepText);
    else if (rule.quiet_hours) {
      parts.push(
        t("settings.notification.quiet.summary", { start: hourText(rule.quiet_hours.start, language), end: hourText(rule.quiet_hours.end, language) }),
      );
    }
    return capitalized(parts.join(" · "));
  };

  return (
    <>
      {!cards && <p className="settings-note settings-intro">{t("settings.notification.help")}</p>}

      <h3 className="home-summary-heading">{t("settings.notification.sending_title")}</h3>
      <SettingList>
        <div className="ui-setting-row">
          <span>
            <label className="ui-row-label" htmlFor="notify-service">
              {t("settings.notification.service")}
            </label>
            <span className="ui-row-help">{t("settings.notification.service_help")}</span>
          </span>
          <ServiceSelect
            id="notify-service"
            value={settings.service}
            choices={choices}
            empty={t("settings.none")}
            onChange={(service) => onChange({ ...settings, service })}
          />
        </div>
        <div className="ui-setting-row">
          <span>
            <label className="ui-row-label" htmlFor="notify-other">
              {t("settings.notification.other")}
            </label>
            <span className="ui-row-help">{t("settings.notification.other_help")}</span>
          </span>
          <span className="settings-actions">
            <input
              id="notify-other"
              value={freeService}
              placeholder="notify.mobile_app_…"
              onChange={(event) => setFreeService(event.target.value.trim())}
            />
            <button
              type="button"
              disabled={!NOTIFY_PATTERN.test(freeService)}
              onClick={() => {
                onChange({ ...settings, service: freeService });
                setFreeService("");
              }}
            >
              {t("settings.notification.use")}
            </button>
            {/* Un nom tapé sans « Utiliser » : à garder ou à quitter, pas à enregistrer tel quel. */}
            <Unsaved quiet dirty={freeService !== ""} save={null} />
          </span>
        </div>
        <div className="ui-setting-row">
          <label className="ui-row-label" htmlFor="notify-language">
            {t("settings.notification.language")}
          </label>
          <select
            id="notify-language"
            value={settings.language}
            onChange={(event) => onChange({ ...settings, language: event.target.value as Language })}
          >
            {LANGUAGES.map((code) => (
              <option key={code} value={code}>
                {LANGUAGE_NAMES[code]}
              </option>
            ))}
          </select>
        </div>
      </SettingList>

      <h3 className="home-summary-heading">{t("settings.notification.messages_title")}</h3>
      <SettingList>
        {shownKinds(settings, features).map((kind) => {
          const rule = settings[kind]!;
          const test = tests[kind] ?? { status: "idle" };
          const service = rule.service ?? settings.service;
          const title = t(`settings.notification.kinds.${kind}.title`);
          return (
            <div key={kind} role="group" aria-label={title} className="notification-item">
              <Switch
                label={title}
                description={t(
                  kind === "unusual_cycle" && rule.enabled && settings.unusual_cycle?.long
                    ? "settings.notification.long.both"
                    : `settings.notification.kinds.${kind}.help`,
                )}
                checked={rule.enabled}
                onChange={(enabled) => setRule(kind, { enabled })}
              />
              {rule.enabled && (
                <details className="settings-details notification-options">
                  <summary>
                    <span className="ui-row-help">{summary(kind)}</span>
                    <Icon name="chevron-right" size={18} />
                  </summary>
                  {kind === "recommendation" && (
                    <div className="ui-setting-row">
                      <label className="ui-row-label" htmlFor="notify-cadence">
                        {t("settings.notification.cadence.label")}
                      </label>
                      <span className="settings-actions settings-actions-wrap">
                        <select
                          id="notify-cadence"
                          value={settings.recommendation.cadence}
                          onChange={(event) =>
                            setRule("recommendation", { cadence: event.target.value as RecommendationRule["cadence"] })
                          }
                        >
                          <option value="every_run">{t("settings.notification.cadence.every_run")}</option>
                          <option value="when_changed">{t("settings.notification.cadence.when_changed")}</option>
                          <option value="daily">{t("settings.notification.cadence.daily")}</option>
                        </select>
                        {settings.recommendation.cadence === "daily" && (
                          <label className="settings-inline">
                            {t("settings.notification.cadence.at")}{" "}
                            <input
                              type="time"
                              value={hhmm(settings.recommendation.daily_at)}
                              onChange={(event) =>
                                event.target.value && setRule("recommendation", { daily_at: event.target.value })
                              }
                            />
                          </label>
                        )}
                      </span>
                    </div>
                  )}
                  {kind === "recommendation" && (
                    <div className="ui-setting-row">
                      <span>
                        <label className="ui-row-label" htmlFor="notify-evening">
                          {t("settings.notification.evening.label")}
                        </label>
                        <span className="ui-row-help">{t("settings.notification.evening.help")}</span>
                      </span>
                      <span className="settings-actions settings-actions-wrap">
                        <input
                          id="notify-evening"
                          type="checkbox"
                          checked={Boolean(settings.recommendation.evening_at)}
                          onChange={(event) =>
                            setRule("recommendation", { evening_at: event.target.checked ? DEFAULT_EVENING : null })
                          }
                        />
                        {settings.recommendation.evening_at && (
                          <label className="settings-inline">
                            {t("settings.notification.cadence.at")}{" "}
                            <input
                              type="time"
                              aria-label={t("settings.notification.evening.at")}
                              value={hhmm(settings.recommendation.evening_at)}
                              onChange={(event) =>
                                event.target.value && setRule("recommendation", { evening_at: event.target.value })
                              }
                            />
                          </label>
                        )}
                      </span>
                    </div>
                  )}
                  {kind === "week" && (
                    <div className="ui-setting-row">
                      <span className="ui-row-label" id="notify-week-days">
                        {t("settings.notification.week.days")}
                      </span>
                      <span className="notification-weekdays" role="group" aria-labelledby="notify-week-days">
                        {WEEKDAYS.map((code, day) => {
                          const checked = settings.week.weekdays.includes(day);
                          return (
                            <label key={code} className="settings-inline">
                              <input
                                type="checkbox"
                                checked={checked}
                                // Au moins un jour : le dernier coché ne se décoche pas.
                                disabled={checked && settings.week.weekdays.length === 1}
                                onChange={(event) =>
                                  setRule("week", {
                                    weekdays: event.target.checked
                                      ? [...settings.week.weekdays, day].sort((a, b) => a - b)
                                      : settings.week.weekdays.filter((d) => d !== day),
                                  })
                                }
                              />{" "}
                              {t(`cycle.weekdays.${code}`)}
                            </label>
                          );
                        })}
                      </span>
                    </div>
                  )}
                  {kind === "week" && (
                    <div className="ui-setting-row">
                      <span className="ui-row-label">{t("settings.notification.week.at")}</span>
                      <label className="settings-inline">
                        {t("settings.notification.cadence.at")}{" "}
                        <input
                          type="time"
                          value={hhmm(settings.week.at)}
                          onChange={(event) => event.target.value && setRule("week", { at: event.target.value })}
                        />
                      </label>
                    </div>
                  )}
                  {kind === "device_now" && (
                    <>
                      <div className="ui-setting-row">
                        <label className="ui-row-label" htmlFor="notify-lead">
                          {t("settings.notification.ahead.lead")}
                        </label>
                        <select
                          id="notify-lead"
                          value={settings.device_now.lead_min ?? DEFAULT_LEAD}
                          onChange={(event) => {
                            const lead = Number(event.target.value);
                            const repeat = settings.device_now.repeat_min;
                            // Le rappel reste plus fréquent que l'avance, sinon il n'y a rien à rappeler.
                            setRule("device_now", { lead_min: lead, repeat_min: repeat && repeat < lead ? repeat : null });
                          }}
                        >
                          {LEADS.map((lead) => (
                            <option key={lead} value={lead}>
                              {lead === 0
                                ? t("settings.notification.ahead.at_start")
                                : t("settings.notification.ahead.before", { duration: duration(lead, language) })}
                            </option>
                          ))}
                        </select>
                      </div>
                      {(settings.device_now.lead_min ?? DEFAULT_LEAD) > 5 && (
                        <div className="ui-setting-row">
                          <span>
                            <label className="ui-row-label" htmlFor="notify-repeat">
                              {t("settings.notification.ahead.repeat")}
                            </label>
                            <span className="ui-row-help">{t("settings.notification.ahead.repeat_help")}</span>
                          </span>
                          <select
                            id="notify-repeat"
                            value={settings.device_now.repeat_min ?? ""}
                            onChange={(event) =>
                              setRule("device_now", { repeat_min: event.target.value ? Number(event.target.value) : null })
                            }
                          >
                            <option value="">{t("settings.notification.ahead.never")}</option>
                            {REPEATS.filter((repeat) => repeat < (settings.device_now.lead_min ?? DEFAULT_LEAD)).map((repeat) => (
                              <option key={repeat} value={repeat}>
                                {t("settings.notification.ahead.every", { duration: duration(repeat, language) })}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      {settings.device_now.announced !== undefined && (
                        <Switch
                          label={t("settings.notification.ahead.announced")}
                          description={t("settings.notification.ahead.announced_help")}
                          checked={settings.device_now.announced}
                          onChange={(announced) => setRule("device_now", { announced })}
                        />
                      )}
                    </>
                  )}
                  {kind === "unusual_cycle" && settings.unusual_cycle && (
                    <Switch
                      label={t("settings.notification.long.label")}
                      description={t("settings.notification.long.help")}
                      checked={settings.unusual_cycle.long ?? false}
                      onChange={(long) => setRule("unusual_cycle", { long })}
                    />
                  )}
                  {kind === "full_charge" && settings.full_charge && (
                    <div className="ui-setting-row">
                      <span className="ui-row-label">{t("settings.notification.week.at")}</span>
                      <label className="settings-inline">
                        {t("settings.notification.cadence.at")}{" "}
                        <input
                          type="time"
                          value={hhmm(settings.full_charge.at)}
                          onChange={(event) => event.target.value && setRule("full_charge", { at: event.target.value })}
                        />
                      </label>
                    </div>
                  )}
                  <div className="ui-setting-row">
                    <label className="ui-row-label" htmlFor={`notify-service-${kind}`}>
                      {t("settings.notification.own_service")}
                    </label>
                    <ServiceSelect
                      id={`notify-service-${kind}`}
                      value={rule.service}
                      choices={choices}
                      empty={t("settings.notification.common_service")}
                      onChange={(value) => setRule(kind, { service: value })}
                    />
                  </div>
                  <div className="ui-setting-row">
                    <label className="ui-row-label" htmlFor={`notify-quiet-${kind}`}>
                      {t("settings.notification.quiet.label")}
                    </label>
                    <select
                      id={`notify-quiet-${kind}`}
                      value={rule.follows_sleep ? "sleep" : rule.quiet_hours ? "own" : "none"}
                      onChange={(event) => chooseQuiet(kind, event.target.value)}
                    >
                      <option value="none">{t("settings.notification.quiet.none")}</option>
                      {/* Jamais activées, elles ne feraient rien ici. */}
                      {(sleep?.enabled || rule.follows_sleep) && <option value="sleep">{capitalized(sleepText)}</option>}
                      <option value="own">{t("settings.notification.quiet.own")}</option>
                    </select>
                  </div>
                  {!rule.follows_sleep && rule.quiet_hours !== null && (
                    <div className="ui-setting-row settings-times">
                      <label className="settings-inline">
                        {t("settings.notification.quiet.from")}{" "}
                        <input
                          type="time"
                          value={hhmm(rule.quiet_hours.start)}
                          onChange={(event) =>
                            event.target.value &&
                            setRule(kind, { quiet_hours: { ...rule.quiet_hours!, start: event.target.value } })
                          }
                        />
                      </label>
                      <label className="settings-inline">
                        {t("settings.notification.quiet.to")}{" "}
                        <input
                          type="time"
                          value={hhmm(rule.quiet_hours.end)}
                          onChange={(event) =>
                            event.target.value &&
                            setRule(kind, { quiet_hours: { ...rule.quiet_hours!, end: event.target.value } })
                          }
                        />
                      </label>
                    </div>
                  )}
                  <div className="settings-foot">
                    <span>
                      {test.status === "sent" && (
                        <span role="status" className="settings-ok">
                          {t("settings.notification.sent", { message: test.message })}
                        </span>
                      )}
                      {test.status === "failed" && (
                        <span role="alert">{t(`settings.notification.failure.${test.reason}`)}</span>
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={service === null || test.status === "sending"}
                      aria-label={t("settings.notification.test_of", { name: title })}
                      onClick={() => void onTest(kind)}
                    >
                      {t(test.status === "sending" ? "settings.notification.sending" : "settings.notification.test")}
                    </button>
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </SettingList>
    </>
  );
}
