// Équipements annulés pour aujourd'hui, sous les demandes du jour : le calcul ne les place plus,
// ils n'ont donc plus de bloc sur la frise d'où les rétablir. Maintenant n'en dit rien.

import { useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { restoreTask } from "../plan/cancelled";
import { useSettled } from "../plan/declared";
import { useShell } from "./shell";
import { Btn } from "./ui";

export default function Cancelled() {
  const { t } = useI18n();
  const { view, reloadView } = useShell();
  const cancelled = view?.timeline.cancelled ?? [];
  const settled = useSettled(cancelled.join("|"));
  const [restoring, setRestoring] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (cancelled.length === 0) return null;
  const restore = (device: string) => {
    setRestoring(device);
    setFailed(false);
    restoreTask(device)
      .then(reloadView, () => setFailed(true))
      .finally(() => setRestoring(null));
  };
  return (
    <ul className="nx-cancelled">
      {cancelled.map((device) => (
        <li key={device}>
          <span>{t("next.alert.cancelled", { device })}</span>
          <Btn aria-label={t("plan.timeline.restore", { device })} disabled={!settled || restoring !== null} onClick={() => restore(device)}>
            {t("next.alert.restore")}
          </Btn>
        </li>
      ))}
      {failed && <li role="alert">{t("next.failed")}</li>}
    </ul>
  );
}
