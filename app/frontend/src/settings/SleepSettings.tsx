// Heures de sommeil de la maison (note 44, 01/01/2027) : un début et une fin communs, et les
// notifications qui les suivent (/api/settings/sleep). Un message qui ne les suit pas garde ses
// propres heures de silence, ou aucune ; le même choix se fait depuis chaque notification. La lumière
// de la maison dessinée s'éteint aussi, au choix de chaque appareil (gardé dans le navigateur).

import { useEffect, useState } from "react";

import { ApiError, getJson, putJson } from "../api";
import { useHomeFeatures } from "../home/features";
import { useI18n } from "../i18n/I18nProvider";
import { hourText } from "../plan/format";
import { SettingList } from "../ui/SettingRow";
import StateMessage from "../ui/StateMessage";
import Switch from "../ui/Switch";
import Unsaved from "../ui/UnsavedForm";
import { settingsChanged } from "./changed";
import { readHouseSleeps, storeHouseSleeps } from "./houseSleeps";
import { KINDS, ownHours, shownKinds, type NotificationKind, type NotificationSettings, type SleepHours } from "./NotificationSettings";

// Pas proposées à la première activation : un départ de nuit passerait inaperçu, et une alerte
// de ressources attendrait.
const SPARED: readonly NotificationKind[] = ["device_now", "resources"];

interface Form {
  sleep: SleepHours;
  followers: NotificationKind[];
  dark: boolean; // lumière de la maison dessinée éteinte, sur cet appareil
}

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; form: Form; saved: Form; notifications: NotificationSettings };
type Save = "idle" | "saving" | "saved" | "invalid" | "failed";

const same = (one: Form, other: Form) => JSON.stringify(one) === JSON.stringify(other);

export default function SleepSettings() {
  const { language, t } = useI18n();
  const features = useHomeFeatures();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [save, setSave] = useState<Save>("idle");
  const [attempt, setAttempt] = useState(0); // « Réessayer »
  const [proposed, setProposed] = useState(false); // messages conseillés, une seule fois

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      getJson<SleepHours>("api/settings/sleep", controller.signal),
      getJson<NotificationSettings>("api/settings/notifications", controller.signal),
    ])
      .then(([sleep, notifications]) => {
        // Toutes, même celles que cette maison ne montre pas : leur choix est gardé.
        const followers = KINDS.filter((kind) => notifications[kind]?.follows_sleep);
        const form = { sleep, followers, dark: readHouseSleeps() };
        setLoad({ status: "ready", form, saved: form, notifications });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ status: "error" });
      });
    return () => controller.abort();
  }, [attempt]);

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

  const { saved, notifications } = load;
  // Jamais activées, et coupées avant d'enregistrer : aucun message ne les suit pour autant.
  const form = load.form.sleep.enabled || load.form.sleep.configured ? load.form : { ...load.form, followers: saved.followers };
  const { sleep, followers, dark } = form;
  const shown = shownKinds(notifications, features);
  const empty = sleep.enabled && sleep.start.slice(0, 5) === sleep.end.slice(0, 5);
  const change = (patch: Partial<Form>) => {
    setSave("idle");
    setLoad({ ...load, form: { ...load.form, ...patch } });
  };
  const ordered = (kinds: NotificationKind[]) => KINDS.filter((kind) => kinds.includes(kind));

  const enable = (enabled: boolean) => {
    // Coupées avec deux heures identiques : les dernières valables, le serveur refuse les autres.
    const hours = empty ? { start: saved.sleep.start, end: saved.sleep.end } : {};
    const patch: Partial<Form> = { sleep: { ...sleep, ...hours, enabled } };
    // La première fois : les messages conseillés, à enregistrer ou non. Ensuite, son choix.
    if (enabled && !sleep.configured && !proposed) {
      setProposed(true);
      patch.followers = ordered(shown.filter((kind) => !SPARED.includes(kind) && ownHours(notifications[kind]!) === null));
    }
    change(patch);
  };

  const onSave = async () => {
    if (empty) return false;
    setSave("saving");
    try {
      // Seulement les choix changés ici : un autre, fait depuis sa notification, reste.
      const changed = KINDS.filter((kind) => followers.includes(kind) !== saved.followers.includes(kind));
      const follows = Object.fromEntries(changed.map((kind) => [kind, followers.includes(kind)]));
      const kept = await putJson<SleepHours>("api/settings/sleep", { sleep, follows });
      storeHouseSleeps(dark);
      const next = { sleep: kept, followers, dark };
      setLoad({ ...load, form: next, saved: next });
      setSave("saved");
      settingsChanged();
      return true;
    } catch (error) {
      setSave(error instanceof ApiError && error.status === 422 ? "invalid" : "failed");
      return false;
    }
  };

  const help = (kind: NotificationKind) => {
    const rule = notifications[kind]!;
    const own = ownHours(rule);
    const parts: string[] = [];
    if (!rule.enabled) parts.push(t("settings.sleep.disabled"));
    if (!followers.includes(kind) && own) {
      parts.push(t("settings.sleep.own", { start: hourText(own.start, language), end: hourText(own.end, language) }));
    } else if (rule.enabled && kind === "device_now") parts.push(t("settings.sleep.night_start"));
    else if (rule.enabled && kind === "unusual_cycle") parts.push(t("settings.sleep.waits"));
    return parts.join(" · ") || undefined;
  };

  return (
    <section className="settings-page" aria-labelledby="sleep-title">
      <h2 id="sleep-title" className="visually-hidden">
        {t("settings.sleep.title")}
      </h2>
      <h3 className="home-summary-heading">{t("settings.sleep.hours")}</h3>
      <SettingList>
        <Switch label={t("settings.sleep.enabled")} description={t("settings.sleep.enabled_help")} checked={sleep.enabled} disabled={save === "saving"} onChange={enable} />
        {sleep.enabled && (
          <div className="ui-setting-row settings-times">
            {(["start", "end"] as const).map((bound) => (
              <label key={bound} className="settings-inline">
                {t(`settings.notification.quiet.${bound === "start" ? "from" : "to"}`)}{" "}
                <input
                  type="time"
                  disabled={save === "saving"}
                  value={sleep[bound].slice(0, 5)}
                  aria-invalid={empty || undefined}
                  aria-describedby={empty ? "sleep-empty" : undefined}
                  onChange={(event) => event.target.value && change({ sleep: { ...sleep, [bound]: event.target.value } })}
                />
              </label>
            ))}
          </div>
        )}
        {empty && (
          <p id="sleep-empty" role="alert" className="settings-note">
            {t("settings.sleep.empty")}
          </p>
        )}
      </SettingList>

      {sleep.enabled && (
        <>
          <h3 className="home-summary-heading">{t("settings.sleep.device")}</h3>
          <SettingList>
            <Switch
              label={t("settings.sleep.dark")}
              description={t("settings.sleep.dark_help")}
              checked={dark}
              disabled={save === "saving"}
              onChange={(on) => change({ dark: on })}
            />
          </SettingList>
          <h3 id="sleep-messages" className="home-summary-heading">
            {t("settings.sleep.messages")}
          </h3>
          <div className="ui-setting-list" role="group" aria-labelledby="sleep-messages">
            <p className="settings-note">{t("settings.sleep.messages_help")}</p>
            {shown.map((kind) => (
              <Switch
                key={kind}
                label={t(`settings.notification.kinds.${kind}.title`)}
                description={help(kind)}
                checked={followers.includes(kind)}
                disabled={save === "saving"}
                onChange={(on) => change({ followers: ordered(on ? [...followers, kind] : followers.filter((other) => other !== kind)) })}
              />
            ))}
          </div>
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
          <Unsaved dirty={!same(form, saved)} save={onSave} />
        </span>
        <button type="button" className="ui-button ui-button-primary" disabled={save === "saving" || empty} onClick={() => void onSave()}>
          {t("settings.save")}
        </button>
      </div>
    </section>
  );
}
