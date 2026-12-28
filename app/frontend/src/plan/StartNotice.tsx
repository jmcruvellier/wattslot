// Notification temporaire après « C'est lancé » : ce qui a été confirmé, et « Annuler ». Commune
// aux deux interfaces ; l'annulation reste possible ensuite dans « Mes demandes ».

import { useI18n } from "../i18n/I18nProvider";
import Icon from "../ui/Icon";
import { dismissNotice, type StartNotice as Notice, useSettled, useStarts, withdrawStart } from "./declared";
import { power } from "./format";
import "./startNotice.css";

export default function StartNotice() {
  const { notice } = useStarts();
  return (
    <div className="start-notice-place" role="status">
      {notice && <Shown key={notice.id} notice={notice} />}
    </div>
  );
}

function Shown({ notice }: { notice: Notice }) {
  const { t } = useI18n();
  const { busy } = useStarts();
  const ready = useSettled(String(notice.id), true); // venue sous le doigt : pas de second clic ici non plus
  const { kind, target, watts } = notice;
  const [before, after] = t(`starts.${kind}`, { device: "\n", power: watts === undefined ? "" : power(watts).replace(" ", "\u00a0") }).split("\n"); // le nom ne se coupe pas à son tiret
  const good = kind === "confirmed" || kind === "withdrawn" || kind === "ended";
  return (
    <div className="start-notice" data-tone={good ? "good" : "alert"} role={good ? undefined : "alert"}>
      <Icon name={good ? "check" : "warning"} size={20} />
      <p>
        {before}
        <span>{target.name ?? target.cycle}</span>
        {after}
      </p>
      {kind === "confirmed" && (
        <button type="button" disabled={!ready || busy !== null} onClick={() => void withdrawStart(target)}>
          {t("starts.undo")}
        </button>
      )}
      <button type="button" className="start-notice-close" aria-label={t("starts.close")} disabled={!ready} onClick={dismissNotice}>
        <Icon name="close" size={18} />
      </button>
    </div>
  );
}
