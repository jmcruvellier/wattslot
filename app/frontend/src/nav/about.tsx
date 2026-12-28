// Version et liaison avec Home Assistant, communes aux deux interfaces (État de l'application) :
// à part d'App.tsx, pour que la nouvelle interface ne charge pas l'ancienne.

import { connectionError } from "../connection/service";
import { useI18n } from "../i18n/I18nProvider";
import type { LatestRelease, UpdateState } from "./updates";

export interface HomeAssistantHealth {
  state: "not_configured" | "connecting" | "connected" | "error";
  version: string | null;
  error: string | null;
  error_code: string | null;
}

export interface Health {
  version: string;
  mode: "addon" | "standalone";
  first_version?: string | null; // version de l'installation ; null : d'avant la 1.1.0
  read_only?: boolean; // version d'essai : rien n'est envoyé à Home Assistant
  connections: { home_assistant: HomeAssistantHealth };
}

/** Ligne « nouvelle version » du détail technique d'État de l'application (lot 7.1) ; rien tant
 * que la vérification n'a pas répondu. */
export function UpdateNotice({ update }: { update: UpdateState }) {
  const { t } = useI18n();
  if (update.status === "unknown") return null;
  if (update.status === "unavailable") return <span className="ui-row-help">{t("updates.unavailable")}</span>;
  if (update.status === "current") return <span className="ui-row-help">{t("updates.current")}</span>;
  return <span className="ui-row-help update-row">{t("updates.available", { version: update.latest.version })}</span>;
}

/** Encadré en tête d'État de l'application quand une version plus récente existe (lot 7.1). */
export function UpdateBanner({ latest, mode }: { latest: LatestRelease; mode: Health["mode"] }) {
  const { t } = useI18n();
  return (
    <div className="card update-banner" role="status">
      <p>
        <strong>{t("updates.available", { version: latest.version })}</strong>{" "}
        <a href={latest.url} target="_blank" rel="noreferrer">
          {t("updates.notes")}
        </a>
      </p>
      <p>{t(mode === "addon" ? "updates.addon" : "updates.standalone")}</p>
      {mode === "standalone" && <code className="update-command">docker compose pull && docker compose up -d</code>}
    </div>
  );
}

export function HomeAssistantStatus({ status }: { status: HomeAssistantHealth }) {
  const { t } = useI18n();
  return (
    <div className="ui-setting-row">
      <span>
        <span className="ui-row-label">{t("health.home_assistant")}</span>
        {status.version && <span className="ui-row-help">{t("health.home_assistant_version", { version: status.version })}</span>}
        {status.state === "error" && status.error_code && (
          <span className="ui-row-help">{t("health.home_assistant_error", { error: connectionError(t, status.error_code) })}</span>
        )}
      </span>
      <span className="settings-pill" data-state={status.state === "connected" ? "loaded" : status.state === "error" ? "error" : "not_loaded"}>
        {t(`connection.${status.state}`)}
      </span>
    </div>
  );
}
