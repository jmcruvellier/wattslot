// « Demandes » d'un jour, dans son bilan : ce qui attend, ce qui tourne, ce qui est mis de côté,
// puis ce qui est terminé ou annulé. Une ligne porte le geste le plus utile de son état ; elle
// ouvre le détail, avec tous les autres.

import { useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { restoreTask } from "../plan/cancelled";
import { cycleLabels } from "../plan/cycleLabel";
import { confirmEnd, confirmStart, endKey, keyOfStart, refresh, useSettled, useStarts, waitingFor } from "../plan/declared";
import { capitalized } from "../plan/sky";
import type { DayView } from "../plan/types";
import { askedOn, readStep, stepText, type Asked, type Reading, type Step } from "./cycleStep";
import { shiftDay, useDay, useNowMinute } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { offOf, uidOf, useRequests, wish } from "./requests";
import { useShell } from "./shell";
import { Btn, Message, Plain } from "./ui";

const KEPT_DAYS = 7; // demandes closes gardées par le serveur

type Group = "waiting" | "running" | "off" | "ended";
const GROUPS: { key: Group; title: string }[] = [
  { key: "waiting", title: "next.asked.group_waiting" },
  { key: "running", title: "next.asked.group_running" },
  { key: "off", title: "next.asked.not_today" },
  { key: "ended", title: "next.asked.group_ended" },
];
const GROUP: Record<Step, Group> = {
  planned: "waiting",
  late: "waiting",
  later: "waiting",
  dated: "waiting",
  unplaced: "waiting",
  confirmed: "running",
  running: "running",
  waiting: "running",
  off: "off",
  done: "ended",
  closed: "ended",
  gone: "ended",
};

export interface DayRequest extends Asked {
  name: string;
  kind: string | null;
  group: Group;
  reading: Reading;
}

/** Les demandes de ``day``, dont ``plan`` est la vue ; aucune tant qu'elles ne sont pas lues. */
export function useDayRequests(day: string, plan: DayView | undefined) {
  const { today, view: current } = useShell();
  const house = useHouse();
  const minute = useNowMinute();
  const { requests, failed } = useRequests();
  const nameOf = (key: string) => house.devices.find((item) => item.key === key)?.name ?? key;
  // Demandes illisibles : ce que le plan en dit seul reste montré par « À venir ».
  const list = requests || failed ? askedOn(day, today, plan, requests ?? [], nameOf) : [];
  const labels = cycleLabels([...(plan ? list.map((item) => item.cycle) : []), ...offOf(day === today ? current : undefined).map((item) => item.device)]);
  const rows = list.map((item): DayRequest => {
    const reading = readStep({ cycle: item.cycle, uid: item.uid, day, today, minute, plan, current, requests, off: item.off });
    const request = reading.request;
    const owned = house.devices.find((one) => (request ? one.key === request.device : one.name === item.cycle.replace(/ #\d+$/, "")));
    return { ...item, reading, group: GROUP[reading.step], name: reading.known ? (labels.get(reading.known) ?? reading.known) : (owned?.name ?? item.cycle), kind: owned?.kind ?? null };
  });
  // Dans chaque groupe, l'ordre du jour ; sans heure, à la suite, dans l'ordre des demandes.
  const at = (row: DayRequest) => row.reading.placed?.bar.start_hour ?? Infinity;
  const number = (row: DayRequest) => row.reading.request?.id ?? 0;
  rows.sort((a, b) => (at(a) === at(b) ? number(a) - number(b) : at(a) - at(b)));
  return {
    rows,
    loading: requests === undefined && !failed,
    failed: requests === undefined && failed,
    kept: day >= shiftDay(today, -KEPT_DAYS), // avant, le serveur n'en garde rien
    open: rows.filter((row) => row.group !== "ended").length,
  };
}

export type DayRequestList = ReturnType<typeof useDayRequests>;

/** « Demandes · 3 » : celles encore ouvertes, mises de côté comprises. */
export function useRequestsTitle(list: DayRequestList): string {
  const { t } = useI18n();
  return list.open > 0 ? `${t("next.tab.requests")} · ${list.open}` : t("next.tab.requests");
}

// Jours dont l'historique est déplié : gardé le temps d'ouvrir un détail et d'en revenir.
const unfolded = new Set<string>();

export function DayRequests({ day, plan, list, panel = false }: { day: string; plan: DayView | undefined; list: DayRequestList; panel?: boolean }) {
  const { t } = useI18n();
  const [, setShown] = useState(false);
  if (list.loading || list.failed) return <Message title={t(list.loading ? "next.loading" : "requests.error")} />;
  if (list.rows.length === 0) return <Message title={t("requests.none_day")} />;
  const fold = () => {
    if (!unfolded.delete(day)) unfolded.add(day);
    setShown(unfolded.has(day));
  };
  return (
    <div className="nx-requests">
      {GROUPS.map(({ key, title }) => {
        const rows = list.rows.filter((row) => row.group === key);
        // Seules, elles sont ce qu'on vient lire : un jour passé les montre d'emblée.
        const folds = key === "ended" && list.open > 0;
        const shown = !folds || unfolded.has(day);
        return (
          rows.length > 0 && (
            <section key={key} aria-label={t(title)}>
              <h3>
                {folds ? (
                  <Plain aria-expanded={shown} onClick={fold}>
                    {t(title)} · {rows.length} <Glyph name="chevron-right" size={16} />
                  </Plain>
                ) : (
                  t(title)
                )}
              </h3>
              {shown && (
                <ul>
                  {rows.map((row) => (
                    <Line key={row.id} row={row} day={day} plan={plan} panel={panel} />
                  ))}
                </ul>
              )}
            </section>
          )
        );
      })}
    </div>
  );
}

function Line({ row, day, plan, panel }: { row: DayRequest; day: string; plan: DayView | undefined; panel: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const { open } = usePanel();
  const minute = useNowMinute();
  const starts = useStarts();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { step, request, placed, known } = row.reading;
  const settled = useSettled(`${row.id} ${step}`);
  const uid = request ? uidOf(request) : row.uid;
  const target = { cycle: placed?.id ?? "", request: uid, name: row.name };
  // Le détail ouvert depuis le panneau y revient ; depuis l'onglet, le volet est déjà dessous.
  const see = () => open({ kind: "start", cycle: row.cycle, day, request: uid, back: panel ? { kind: "requests", day } : undefined });
  const restore = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await restoreTask(row.off?.device ?? row.cycle, row.off?.request);
      refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const act = ((): { label: string; run: () => void; sending?: boolean } | null => {
    switch (step) {
      case "planned":
      case "late":
        // Un appareil qui en attend un autre demande confirmation, dans le détail.
        return { label: t("today.next.launched"), sending: starts.busy === keyOfStart(target), run: () => (plan && known && waitingFor(plan)[known] ? see() : void confirmStart(target)) };
      case "confirmed":
      case "running":
      case "waiting":
        return request ? { label: t("next.asked.finished"), sending: starts.busy === endKey(request.id), run: () => void confirmEnd(request.id, target) } : null;
      case "unplaced":
      case "later":
      case "dated":
        return request ? { label: t("requests.edit"), run: () => open({ kind: "edit", request: request.id }) } : null;
      case "off":
        return { label: t("next.alert.restore"), sending: busy, run: () => void restore() };
      default:
        return null;
    }
  })();
  const text = step === "off" && request ? wish(request, today, language, t) : stepText(row.reading, { day, today, minute, current }, language, t, true);
  return (
    <li data-dim={row.group === "ended" || undefined}>
      <Plain className="nx-requests-see" onClick={see}>
        <DeviceGlyph kind={row.kind} size={24} />
        <span>
          <b>{row.name}</b>
          <small data-tone={step === "late" ? "late" : undefined}>{capitalized(text)}</small>
          {failed && <small role="alert">{t("next.failed")}</small>}
        </span>
      </Plain>
      {act && (
        <Btn disabled={busy || starts.busy !== null || !settled} aria-label={`${act.label}, ${row.name}`} onClick={act.run}>
          {act.sending ? t("starts.sending") : act.label}
        </Btn>
      )}
      <Glyph name="chevron-right" size={16} />
    </li>
  );
}

/** Le même contenu en panneau : depuis « À venir », et sur téléphone. */
export function RequestsPanel({ day }: { day: string }) {
  const { t } = useI18n();
  const { view } = useDay(day);
  const plan = view.data?.day === day ? view.data : undefined;
  const list = useDayRequests(day, plan);
  return (
    <div className="nx-summary">
      <header className="nx-pane-head">
        <h2>{t("next.tab.requests")}</h2>
      </header>
      <DayRequests day={day} plan={plan} list={list} panel />
    </div>
  );
}
