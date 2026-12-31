/** Attente d'un bilan de longue période. La première lecture des mois passés peut durer une minute
 * (après une mise à jour ou une reprise de l'historique) : passé quelques secondes, l'écran dit où
 * elle en est. Les fois suivantes, tout est gardé et rien de cela ne se voit. */
import { useEffect, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { useApi } from "./data";
import type { Period } from "./periods";
import { Message } from "./ui";

const PATIENCE_MS = 3000;

export default function HistoryWait({ period, start, loading }: { period: Period; start: string; loading: boolean }) {
  const { t } = useI18n();
  return loading ? <Waiting key={`${period}-${start}`} period={period} start={start} /> : <Message title={t("next.unavailable")} />;
}

function Waiting({ period, start }: { period: Period; start: string }) {
  const { t } = useI18n();
  const [long, setLong] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLong(true), PATIENCE_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const { data } = useApi<{ done: number; total: number }>(long ? `api/history/progress?period=${period}&start=${start}` : null, 2000);
  if (!long || !data || data.done >= data.total) return <Message title={t("next.loading")} />;
  return (
    <Message title={t("next.first_read", { percent: Math.floor((data.done / data.total) * 100) })}>
      <progress className="nx-first-read" max={data.total} value={data.done} aria-label={t("next.loading")} />
      <p>{t("next.first_read_once")}</p>
    </Message>
  );
}
