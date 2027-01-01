// « Demandes » d'un jour, dans son bilan : un encart par demande encore ouverte, avec ses gestes ;
// ce qu'un geste demande s'ouvre dans l'encart. Les terminées suivent, avec ce que leur cycle a
// mesuré, puis les annulées, une ligne chacune.

import { useEffect, useRef, useState, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { zoned } from "../i18n/homeTime";
import { cycleLabels } from "../plan/cycleLabel";
import { longDate, time as timeOf } from "../plan/format";
import { isFramed, isPlaced, usePlanning, useProgress } from "../plan/recalculation";
import { capitalized } from "../plan/sky";
import type { DayView } from "../plan/types";
import { CycleActs } from "./CycleActs";
import CyclePanel from "./CyclePanel";
import { askedOn, factsOf, isMissing, readStep, stepText, toneOf, type Asked, type Reading, type Step } from "./cycleStep";
import { shiftDay, useDay, useNowMinute, type DayReport } from "./data";
import { pastMidnight, ranOf, type Ran } from "./doneCycles";
import { DayUnmetered, useDayDevices } from "./DayUnmetered";
import { DoneCard, DoneSummary } from "./DoneRequests";
import { kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel, type RequestsFocus, type RequestsPanelOf } from "./panel";
import { PlanBand } from "./PlanBand";
import { KEPT_DAYS, offOf, uidOf, useRequests, wish } from "./requests";
import { useShell } from "./shell";
import { Count, Message, Plain } from "./ui";
import { focusOf } from "./unmetered";
import { PREFIX } from "./unmetered";

const DONE_SHOWN = 4; // au-delà, les encarts des terminées se replient sous ce qui reste à faire
const CANCELLED_SHOWN = 5;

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
  file: string | null; // clé de l'équipement, s'il est encore dans la maison
  group: Group;
  reading: Reading;
}

/** Les demandes de ``day``, dont ``plan`` est la vue ; aucune tant qu'elles ne sont pas lues. */
export function useDayRequests(day: string, plan: DayView | undefined) {
  const { today, view: current } = useShell();
  const house = useHouse();
  const minute = useNowMinute();
  const { requests, failed } = useRequests();
  const unmetered = useDayDevices(day);
  const nameOf = (key: string) => house.devices.find((item) => item.key === key)?.name ?? key;
  // Demandes illisibles : ce que le plan en dit seul reste montré par « À venir ».
  const list = requests || failed ? askedOn(day, today, plan, requests ?? [], nameOf) : [];
  const labels = cycleLabels([...(plan ? list.map((item) => item.cycle) : []), ...offOf(day === today ? current : undefined).map((item) => item.device)]);
  const rows = list.map((item): DayRequest => {
    const reading = readStep({ cycle: item.cycle, uid: item.uid, day, today, minute, plan, current, requests, off: item.off });
    const request = reading.request;
    const owned = house.devices.find((one) => (request ? one.key === request.device : one.name === item.cycle.replace(/ #\d+$/, "")));
    return { ...item, reading, group: GROUP[reading.step], name: reading.known ? (labels.get(reading.known) ?? reading.known) : (owned?.name ?? item.cycle), kind: owned ? kindOf(house, owned.key) : null, file: owned?.key ?? null };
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
    unmetered, // équipements sans capteur : ce qui peut être annoncé pour ce jour
    has: (id: string) => rows.some((row) => row.id === id) || (unmetered?.devices.some((one) => focusOf(one.id) === id) ?? false),
  };
}

export type DayRequestList = ReturnType<typeof useDayRequests>;

/** Lien du téléphone vers les demandes d'un jour, avec la même pastille que l'onglet. */
export function RequestsLink({ day, list }: { day: string; list: DayRequestList }) {
  const { t } = useI18n();
  const { open } = usePanel();
  if (list.rows.length === 0 && !list.unmetered) return null;
  return (
    <Plain className="nx-phone-link" onClick={() => open({ kind: "requests", day })}>
      <span>
        {t("next.tab.requests")} <Count value={list.open} title={t("next.asked.open_count", { count: list.open })} />
      </span>
      <Glyph name="chevron-right" size={18} />
    </Plain>
  );
}

// Groupes dépliés de chaque jour : gardés d'un onglet à l'autre.
const unfolded = new Set<string>();

/** Un groupe et son titre, qui le replie quand il est long. */
function Section({ id, name, count, folds, forced, bare = false, children }: { id: string; name: string; count: number; folds: boolean; forced: boolean; bare?: boolean; children: ReactNode }) {
  const [, setShown] = useState(false);
  const shown = !folds || forced || unfolded.has(id);
  const fold = () => {
    if (!unfolded.delete(id)) unfolded.add(id);
    setShown(unfolded.has(id));
  };
  return (
    <section aria-label={name}>
      {(folds || !bare) && (
        <h3>
          {folds ? (
            <Plain aria-expanded={shown} onClick={fold}>
              {name} · {count} <Glyph name="chevron-right" size={16} />
            </Plain>
          ) : (
            name
          )}
        </h3>
      )}
      {shown && children}
    </section>
  );
}

const isCancelled = ({ reading }: DayRequest) => reading.step === "gone" || (reading.step === "closed" && reading.request?.status === "cancelled");

/** ``report`` : le bilan du même jour, d'où viennent les cycles mesurés. */
export function DayRequests({ day, plan, report, list, focus = null }: { day: string; plan: DayView | undefined; report: DayReport | undefined; list: DayRequestList; focus?: RequestsFocus | null }) {
  const { t } = useI18n();
  const { today } = useShell();
  const planning = useProgress();
  usePlanning();
  if (list.loading || list.failed) return <Message title={t(list.loading ? "next.loading" : "requests.error")} />;
  const told = list.unmetered && <DayUnmetered data={list.unmetered} focus={focus} />;
  if (list.rows.length === 0) return (
      <div className="nx-requests">
        <PlanBand day={day} />
        {told || <Message title={t("requests.none_day")} />}
      </div>
    );
  // Le résultat qu'on vient d'ouvrir porte souvent sur plusieurs demandes.
  const framed = (row: DayRequest) => row.reading.request !== undefined && isFramed(row.reading.request.id);
  const cards = (rows: DayRequest[]) => (
    <ul className="nx-asks">
      {rows.map((row) => (
        // Visée de nouveau, la demande rouvre ce qu'on vient y chercher.
        <Card key={row.id === focus?.id ? `${row.id} ${focus.at}` : row.id} row={row} day={day} plan={plan} focus={row.id === focus?.id ? focus : null} framed={framed(row)} pending={planning.asked.some((id) => uidOf({ id }) === row.uid) || (row.reading.request !== undefined && isPlaced(planning, row.reading.request.id))} />
      ))}
    </ul>
  );
  const active = list.rows.filter((row) => row.group === "running" || row.group === "waiting");
  const off = list.rows.filter((row) => row.group === "off");
  const ended = list.rows.filter((row) => row.group === "ended");
  const cancelled = ended.filter(isCancelled);
  const done = ended.filter((row) => !isCancelled(row));
  const own = report?.day === day ? report : undefined;
  const ran = own ? ranOf(done.map((row) => ({ id: row.id, device: row.file, reading: row.reading })), own.cycles ?? []) : new Map<string, Ran>();
  // Ce qui a tourné, dans l'ordre où cela a tourné.
  const at = (row: DayRequest) => {
    const cycle = ran.get(row.id);
    return new Date(typeof cycle === "object" ? cycle.start : (row.reading.request?.closed_at ?? `${day}T23:59:59`)).getTime();
  };
  if (own) done.sort((a, b) => at(a) - at(b));
  const over = active.length === 0 && done.length + off.length > 0;
  // Une demande annulée n'a pas été faite : le jour n'est pas dit « tout terminé ».
  const title = off.length > 0 ? t("next.asked.nothing_else") : cancelled.length === 0 ? t("next.asked.all_done") : day === today ? t("next.asked.nothing_left") : null;
  const key = (row: DayRequest) => (row.id === focus?.id ? `${row.id} ${focus.at}` : row.id);
  const aimed = (rows: DayRequest[]) => rows.some((row) => row.id === focus?.id);
  const crossed = [...ran.values()].some((item) => typeof item === "object" && pastMidnight(item));
  const shared = [...ran.values()].some((item) => typeof item === "object" && (item.cost_eur != null || item.solar_percent != null));
  const stored = [...ran.values()].some((item) => typeof item === "object" && item.battery_percent != null);
  return (
    <div className="nx-requests">
      <PlanBand day={day} />
      {over && <DoneSummary title={title} ran={[...ran.values()]} />}
      {active.length > 0 && <section aria-label={t("next.asked.group_open")}>{cards(active)}</section>}
      {off.length > 0 && (
        <section aria-label={t("next.asked.group_off")}>
          <h3>{t("next.asked.group_off")}</h3>
          {cards(off)}
        </section>
      )}
      {done.length > 0 && (
        <Section id={`${day} done`} name={t("next.asked.group_done")} count={done.length} folds={done.length > DONE_SHOWN && list.open > 0} forced={aimed(done)} bare={over && off.length === 0}>
          <ul className="nx-asks">
            {done.map((row) => (
              <Done key={key(row)} row={row} ran={ran.get(row.id)} day={day} focused={row.id === focus?.id} />
            ))}
          </ul>
          {(shared || crossed) && <p className="nx-asks-how">{[shared && t(stored ? "next.asked.shared_autonomy" : "next.asked.shared"), crossed && t("next.asked.crossed")].filter(Boolean).join(" ")}</p>}
        </Section>
      )}
      {cancelled.length > 0 && (
        <Section id={`${day} cancelled`} name={t("next.asked.group_cancelled")} count={cancelled.length} folds={cancelled.length > CANCELLED_SHOWN && cancelled.length < list.rows.length} forced={aimed(cancelled)}>
          <ul className="nx-asks-ended">
            {cancelled.map((row) => (
              <Cancelled key={key(row)} row={row} day={day} focused={row.id === focus?.id} />
            ))}
          </ul>
        </Section>
      )}
      {told}
    </div>
  );
}

function Done({ focused, ...props }: { row: DayRequest; ran: Ran | undefined; day: string; focused: boolean }) {
  const box = useBrought(focused);
  return <DoneCard {...props} file={props.row.file ?? undefined} focused={focused} box={box} />;
}

/** La demande visée depuis la frise ou « À venir » est amenée sous les yeux. */
function useBrought(focused: boolean) {
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);
  return box;
}

/** ``pending`` : pas encore calculée, ou placée par un calcul que la liste n'a pas encore relu. */
function Card({ row, day, plan, focus, framed, pending }: { row: DayRequest; day: string; plan: DayView | undefined; focus: RequestsFocus | null; framed: boolean; pending: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const minute = useNowMinute();
  const { requests } = useRequests();
  const box = useBrought(focus !== null);
  const { reading, name } = row;
  const where = { cycle: row.cycle, uid: row.uid, day, today, minute, plan, current, requests, off: row.off };
  const facts = factsOf(reading, where, language, t);
  const missing = !pending && isMissing(reading, current);
  return (
    <li ref={box} data-focus={focus !== null || framed || undefined}>
      <DeviceGlyph kind={row.kind} size={26} />
      <div>
        <b>{name}</b>
        <span data-tone={missing ? "missing" : toneOf(reading.step)}>
          {missing && <Glyph name="alert" size={15} />}
          {capitalized(reading.step === "unplaced" && pending && reading.request?.start_min == null ? t("next.asked.to_come") : stepText(reading, where, language, t, true))}
        </span>
        {facts && <small>{facts}</small>}
      </div>
      <CycleActs where={where} reading={reading} label={name} file={row.file} times={focus?.times} card />
    </li>
  );
}

/** Annulée, elle n'a pas de cycle : dépliée, elle dit ce qui était demandé. */
function Cancelled({ row, day, focused }: { row: DayRequest; day: string; focused: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const { open, go } = usePanel();
  const minute = useNowMinute();
  const [shown, setShown] = useState(false);
  const box = useBrought(focused);
  const { reading, file } = row;
  const { request } = reading;
  const moment = (iso: string) => ({ date: new Date(iso).toLocaleDateString(language, zoned({ day: "numeric", month: "long" })), time: timeOf(iso, language) });
  return (
    <li ref={box} data-focus={focused || undefined}>
      <Plain aria-expanded={shown} onClick={() => setShown(!shown)}>
        <DeviceGlyph kind={row.kind} size={20} />
        <b>{row.name}</b>
        <span>{capitalized(stepText(reading, { day, today, minute, current }, language, t, true))}</span>
        <Glyph name="chevron-right" size={16} />
      </Plain>
      {shown && (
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
  const { language, t } = useI18n();
  const { day, focus = null, cycle, times } = panel;
  const { report, view } = useDay(day);
  const plan = view.data?.day === day ? view.data : undefined;
  const list = useDayRequests(day, plan);
  // Passée à un autre jour entre-temps, la demande visée se lit seule.
  if (focus && !list.loading && !view.loading && !focus.startsWith(PREFIX) && !list.has(focus)) return <CyclePanel cycle={cycle ?? focus} day={day} request={focus} times={times} />;
  return (
    <div className="nx-summary">
      <header className="nx-pane-head">
        <h2>{t("next.tab.requests")}</h2>
        <small>{capitalized(longDate(day, language))}</small>
      </header>
      <DayRequests day={day} plan={plan} report={report.data} list={list} focus={focus ? { id: focus, times: times ?? false, at: 0 } : null} />
    </div>
  );
}
