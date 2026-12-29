// « Demandes » d'un jour, dans son bilan : un encart par demande encore ouverte, avec ses gestes ;
// ce qu'un geste demande s'ouvre dans l'encart. Les demandes terminées ou annulées suivent, une
// ligne chacune.

import { useEffect, useRef, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { zoned } from "../i18n/homeTime";
import { cycleLabels } from "../plan/cycleLabel";
import { time as timeOf } from "../plan/format";
import { capitalized } from "../plan/sky";
import type { DayView } from "../plan/types";
import { CycleActs } from "./CycleActs";
import CyclePanel from "./CyclePanel";
import { askedOn, factsOf, readStep, stepText, toneOf, type Asked, type Reading, type Step } from "./cycleStep";
import { shiftDay, useDay, useNowMinute } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel, type RequestsFocus, type RequestsPanelOf } from "./panel";
import { KEPT_DAYS, offOf, useRequests, wish } from "./requests";
import { useShell } from "./shell";
import { Count, Message, Plain } from "./ui";

const ENDED_SHOWN = 5; // au-delà, terminées et annulées se replient


type Group = "waiting" | "running" | "off" | "ended";
const RANK: Record<Group, number> = { running: 0, waiting: 1, off: 2, ended: 3 };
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
  // Ce qui tourne d'abord ; dans chaque groupe, l'ordre du jour ; sans heure, à la suite, dans l'ordre des demandes.
  const at = (row: DayRequest) => row.reading.placed?.bar.start_hour ?? Infinity;
  const number = (row: DayRequest) => row.reading.request?.id ?? 0;
  rows.sort((a, b) => RANK[a.group] - RANK[b.group] || (at(a) === at(b) ? number(a) - number(b) : at(a) - at(b)));
  return {
    rows,
    loading: requests === undefined && !failed,
    failed: requests === undefined && failed,
    kept: day >= shiftDay(today, -KEPT_DAYS), // avant, le serveur n'en garde rien
    open: rows.filter((row) => row.group !== "ended").length,
  };
}

export type DayRequestList = ReturnType<typeof useDayRequests>;

/** Lien du téléphone vers les demandes d'un jour, avec la même pastille que l'onglet. */
export function RequestsLink({ day, list }: { day: string; list: DayRequestList }) {
  const { t } = useI18n();
  const { open } = usePanel();
  if (list.rows.length === 0) return null;
  return (
    <Plain className="nx-phone-link" onClick={() => open({ kind: "requests", day })}>
      <span>
        {t("next.tab.requests")} <Count value={list.open} title={t("next.asked.open_count", { count: list.open })} />
      </span>
      <Glyph name="chevron-right" size={18} />
    </Plain>
  );
}

// Jours dont l'historique est déplié : gardé d'un onglet à l'autre.
const unfolded = new Set<string>();

export function DayRequests({ day, plan, list, focus = null }: { day: string; plan: DayView | undefined; list: DayRequestList; focus?: RequestsFocus | null }) {
  const { t } = useI18n();
  const [, setShown] = useState(false);
  if (list.loading || list.failed) return <Message title={t(list.loading ? "next.loading" : "requests.error")} />;
  if (list.rows.length === 0) return <Message title={t("requests.none_day")} />;
  const cards = (rows: DayRequest[]) => (
    <ul className="nx-asks">
      {rows.map((row) => (
        // Visée de nouveau, la demande rouvre ce qu'on vient y chercher.
        <Card key={row.id === focus?.id ? `${row.id} ${focus.at}` : row.id} row={row} day={day} plan={plan} focus={row.id === focus?.id ? focus : null} />
      ))}
    </ul>
  );
  const active = list.rows.filter((row) => row.group === "running" || row.group === "waiting");
  const off = list.rows.filter((row) => row.group === "off");
  const ended = list.rows.filter((row) => row.group === "ended");
  const folds = ended.length > ENDED_SHOWN && list.open > 0;
  const shown = !folds || unfolded.has(day) || ended.some((row) => row.id === focus?.id);
  const fold = () => {
    if (!unfolded.delete(day)) unfolded.add(day);
    setShown(unfolded.has(day));
  };
  return (
    <div className="nx-requests">
      {active.length > 0 && <section aria-label={t("next.asked.group_open")}>{cards(active)}</section>}
      {off.length > 0 && (
        <section aria-label={t("next.asked.group_off")}>
          <h3>{t("next.asked.group_off")}</h3>
          {cards(off)}
        </section>
      )}
      {ended.length > 0 && (
        <section aria-label={t("next.asked.group_ended")}>
          <h3>
            {folds ? (
              <Plain aria-expanded={shown} onClick={fold}>
                {t("next.asked.group_ended")} · {ended.length} <Glyph name="chevron-right" size={16} />
              </Plain>
            ) : (
              t("next.asked.group_ended")
            )}
          </h3>
          {shown && (
            <ul className="nx-asks-ended">
              {ended.map((row) => (
                <Ended key={row.id === focus?.id ? `${row.id} ${focus.at}` : row.id} row={row} day={day} focused={row.id === focus?.id} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

/** La demande visée depuis la frise ou « À venir » est amenée sous les yeux. */
function useBrought(focused: boolean) {
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);
  return box;
}

function Card({ row, day, plan, focus }: { row: DayRequest; day: string; plan: DayView | undefined; focus: RequestsFocus | null }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const house = useHouse();
  const minute = useNowMinute();
  const { requests } = useRequests();
  const box = useBrought(focus !== null);
  const { reading, name } = row;
  const request = reading.request;
  const where = { cycle: row.cycle, uid: row.uid, day, today, minute, plan, current, requests, off: row.off };
  const facts = factsOf(reading, where, language, t);
  const file = house.devices.find((item) => (request ? item.key === request.device : item.name === row.cycle.replace(/ #\d+$/, "")))?.key ?? null;
  return (
    <li ref={box} data-focus={focus !== null || undefined}>
      <DeviceGlyph kind={row.kind} size={26} />
      <div>
        <b>{name}</b>
        <span data-tone={toneOf(reading.step)}>{capitalized(stepText(reading, where, language, t, true))}</span>
        {facts && <small>{facts}</small>}
      </div>
      <CycleActs where={where} reading={reading} label={name} file={file} times={focus?.times} card />
    </li>
  );
}

/** Terminée, elle mène à son cycle mesuré ; annulée, elle n'en a pas et dit ce qui était demandé. */
function Ended({ row, day, focused }: { row: DayRequest; day: string; focused: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const { open, go } = usePanel();
  const house = useHouse();
  const minute = useNowMinute();
  const [shown, setShown] = useState(false);
  const box = useBrought(focused);
  const { reading } = row;
  const { request, step, from } = reading;
  const file = house.devices.find((item) => (request ? item.key === request.device : item.name === row.cycle.replace(/ #\d+$/, "")))?.key;
  const ran = file !== undefined && (step === "done" || request?.status === "done");
  const see = () => {
    if (!ran) return setShown(!shown);
    open(null);
    go({ view: "devices", device: file, tab: "cycles", at: from === null ? undefined : { day, minute: from } });
  };
  const moment = (iso: string) => ({ date: new Date(iso).toLocaleDateString(language, zoned({ day: "numeric", month: "long" })), time: timeOf(iso, language) });
  return (
    <li ref={box} data-focus={focused || undefined}>
      <Plain aria-expanded={ran ? undefined : shown} onClick={see}>
        <DeviceGlyph kind={row.kind} size={20} />
        <b>{row.name}</b>
        <span>{capitalized(stepText(reading, { day, today, minute, current }, language, t, true))}</span>
        <Glyph name="chevron-right" size={16} />
      </Plain>
      {shown && !ran && (
        <div>
          {request && (
            <p>
              {capitalized(wish(request, today, language, t))} ({t("next.asked.asked_at", moment(request.created_at))}).
            </p>
          )}
          {file && (
            <Plain
              className="nx-link"
              onClick={() => {
                open(null);
                go({ view: "devices", device: file, tab: null });
              }}
            >
              {t("next.open_file")} <Glyph name="chevron-right" size={16} />
            </Plain>
          )}
        </div>
      )}
    </li>
  );
}

/** Le même contenu en panneau : là où aucun volet n'a cet onglet, et sur téléphone. */
export function RequestsPanel({ panel }: { panel: RequestsPanelOf }) {
  const { t } = useI18n();
  const { day, focus = null, cycle, times } = panel;
  const { view } = useDay(day);
  const plan = view.data?.day === day ? view.data : undefined;
  const list = useDayRequests(day, plan);
  // Passée à un autre jour entre-temps, la demande visée se lit seule.
  if (focus && !list.loading && !view.loading && !list.rows.some((row) => row.id === focus)) return <CyclePanel cycle={cycle ?? focus} day={day} request={focus} times={times} />;
  return (
    <div className="nx-summary">
      <header className="nx-pane-head">
        <h2>{t("next.tab.requests")}</h2>
      </header>
      <DayRequests day={day} plan={plan} list={list} focus={focus ? { id: focus, times: times ?? false, at: 0 } : null} />
    </div>
  );
}
