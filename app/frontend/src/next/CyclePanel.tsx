// Un cycle ou une demande, ouvert depuis la frise, « À venir » ou « Faire tourner » : où il en est,
// les gestes de cet état, et le reste sous « … ». Une demande est suivie par son identifiant : le
// calcul peut la changer de jour, d'heure ou de numéro pendant que le panneau est ouvert.

import { useEffect, useRef, useState } from "react";

import { deleteRequest } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { cancelTask, restoreTask } from "../plan/cancelled";
import { cycleLabels } from "../plan/cycleLabel";
import { confirmEnd, confirmStart, endKey, keyOfStart, planAgain, refresh, useSettled, useStarts, waitingFor, withdrawStart } from "../plan/declared";
import { clock, power } from "../plan/format";
import OtherStarts from "../plan/OtherStarts";
import { capitalized } from "../plan/sky";
import { startChoices } from "../plan/startChoices";
import { useDay, useNowMinute } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { dayText, notComputed, offOf, uidOf, useRequests, wish } from "./requests";
import { useShell } from "./shell";
import { Btn, Message, Plain } from "./ui";
import { energyText } from "./units";

type Step = "planned" | "late" | "confirmed" | "running" | "waiting" | "done" | "off" | "unplaced" | "later" | "dated" | "closed" | "gone";
type Act = "launch" | "other" | "finished" | "withdraw" | "edit" | "not_today" | "cancel" | "remove" | "restore";

/** Gestes de chaque état : ceux en boutons, puis ceux sous « … ». */
const ACTS: Record<Step, [Act[], Act[]]> = {
  planned: [["launch", "other"], ["finished", "edit", "not_today", "cancel"]],
  late: [["launch", "other"], ["finished", "edit", "not_today", "cancel"]],
  confirmed: [["finished", "withdraw"], ["cancel"]],
  running: [["finished"], ["remove"]],
  waiting: [["finished"], ["remove"]],
  done: [[], []],
  off: [["restore"], ["cancel"]],
  unplaced: [["edit"], ["finished", "cancel"]],
  later: [["other", "edit"], ["cancel"]],
  dated: [["edit"], ["cancel"]],
  closed: [[], []],
  gone: [[], []],
};
const OF_REQUEST: Act[] = ["finished", "edit", "cancel", "remove"]; // sans demande, rien à clore ni à modifier
const PRIMARY: Act[] = ["launch", "finished", "restore"];
const DAY_END_MIN = 23 * 60;

export default function CyclePanel({ cycle, day: opened, request: uid = null, times = false }: { cycle: string; day: string; request?: string | null; times?: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const { open, go } = usePanel();
  const house = useHouse();
  const minute = useNowMinute();
  const starts = useStarts();
  const { requests } = useRequests();
  const asked = uid ? requests?.find((item) => uidOf(item) === uid) : undefined;
  const off = offOf(current).find((item) => (uid && item.request ? item.request === uid : item.device === cycle)) ?? null;
  const dropped = off !== null && (uid !== null || opened === today);
  const day = dropped ? today : asked?.status === "open" ? (asked.launched_on ?? asked.planned_day ?? opened) : opened;
  const { report, view } = useDay(day);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState<"launch" | "cancel" | "remove" | null>(null);
  const [other, setOther] = useState(times);

  const plan = view.data?.day === day ? view.data : undefined;
  const bars = plan?.timeline.rows.flatMap((row) => row.planned.filter((bar) => !bar.carried).map((bar) => ({ row, bar, id: bar.cycle ?? row.device }))) ?? [];
  // Le nom ne désigne le cycle que si aucune demande ne le dit : deux lessives portent le même.
  const placed = bars.find((item) => (uid ? item.bar.request === uid : item.id === cycle)) ?? (uid && !asked ? bars.find((item) => item.id === cycle && !item.bar.request) : undefined);
  const request = asked ?? (placed?.bar.request ? requests?.find((item) => uidOf(item) === placed.bar.request) : undefined);
  const owned = house.devices.find((item) => (request ? item.key === request.device : item.name === cycle.replace(/ #\d+$/, "")));
  const known = placed?.id ?? off?.device ?? request?.cycle ?? (request ? null : cycle); // aucun : pas encore placée
  const id = known ?? owned?.name ?? cycle;
  const label = cycleLabels([...bars.map((item) => item.id), ...offOf(day === today ? current : undefined).map((item) => item.device), ...(known ? [known] : [])]).get(known ?? "") ?? id;
  const status = day === today && known ? plan?.timeline.statuses.find((item) => item.device === known) : undefined;
  const said = plan?.confirmed_starts?.find((item) => (uid && item.request ? item.request === uid : item.device === known));
  const from = status?.actual_start_min ?? null;
  const measured = from === null ? undefined : placed?.row.actual.find((item) => Math.abs(item.start_hour * 60 - from) < 1);

  const step: Step =
    request && request.status !== "open"
      ? "closed"
      : dropped
        ? "off"
        : status && from !== null
          ? status.waiting && status.still_w == null
            ? "waiting"
            : status.running
              ? "running"
              : "done"
          : request?.launched_on || placed?.bar.launched
            ? "running"
            : said
              ? "confirmed"
              : placed
                ? day < today
                  ? "gone"
                  : day > today
                    ? "later"
                    : placed.bar.start_hour * 60 < minute
                      ? "late"
                      : "planned"
                : request
                  ? day > today
                    ? "dated"
                    : "unplaced"
                  : "gone";
  // Le bouton qui en remplace un autre ne reçoit pas le second clic d'un double clic.
  const settled = useSettled(`${uid ?? id} ${step} ${asking ?? ""}`);
  if (!requests || (!plan && !request) || (!plan && view.loading)) {
    return <Message title={t(!requests || report.loading || view.loading ? "next.loading" : "next.unavailable")} />;
  }

  const time = (at: number) => clock((at * 60) % 1440, language);
  const end = placed ? placed.bar.end_hour : null;
  const due = placed && from !== null ? from / 60 + placed.bar.end_hour - placed.bar.start_hour : null;
  const state = (): string => {
    switch (step) {
      case "planned":
        return t("next.asked.planned", { start: time(placed!.bar.start_hour), end: time(end!) });
      case "later":
        return t("next.asked.planned_day", { day: dayText(day, today, language, t), start: time(placed!.bar.start_hour), end: time(end!) });
      case "late":
        return t("next.asked.late", { time: time(placed!.bar.start_hour) });
      case "confirmed":
        return t("starts.state_at", { time: clock(said!.at_min, language) });
      case "running":
        return status?.still_w != null
          ? `${t("next.row.running")}, ${t("starts.still", { power: power(status.still_w) })}`
          : due !== null && due * 60 > minute
            ? t("next.asked.running_until", { time: time(due) })
            : t("next.row.running");
      case "waiting":
        return t("next.asked.end_unsure");
      case "done":
        return measured ? t("next.asked.done_span", { start: time(measured.start_hour), end: time(measured.end_hour) }) : t("next.row.done");
      case "off":
        return t("next.asked.off");
      case "dated":
        return t("requests.planned_on", { day: dayText(day, today, language, t) });
      case "unplaced":
        return t(request && notComputed(request, current) ? "requests.not_computed" : "next.asked.unplaced");
      case "closed":
        return t(request?.status === "done" ? "next.row.done" : "next.asked.cancelled");
      case "gone":
        return t("next.asked.gone");
    }
  };
  const tone = step === "late" ? "late" : ["off", "unplaced", "closed", "gone"].includes(step) ? "dim" : step === "done" ? "ok" : undefined;

  const run = async (action: () => Promise<unknown>, after: () => unknown) => {
    setBusy(true);
    setFailed(false);
    setAsking(null);
    try {
      await action();
      after();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const own = request ? uidOf(request) : (uid ?? placed?.bar.request ?? off?.request ?? said?.request ?? null);
  const target = { cycle: placed?.id ?? "", request: own, name: label };
  const before = plan ? waitingFor(plan)[id] : undefined;
  const choice = plan && placed ? startChoices(plan)[id] : undefined;
  const movable = Boolean(choice && (choice.alternatives.length > 0 || choice.chosen || day > today || minute < DAY_END_MIN));
  const locked = busy || starts.busy !== null || !settled;

  const does: Record<Act, () => void> = {
    launch: () => (before ? setAsking("launch") : void confirmStart(target)),
    other: () => setOther(!other),
    finished: () => request && void confirmEnd(request.id, target),
    withdraw: () => void withdrawStart(target),
    edit: () => request && open({ kind: "edit", request: request.id }),
    not_today: () => void run(() => cancelTask(id, own), refresh),
    restore: () => void run(() => restoreTask(off?.device ?? id, off?.request), refresh),
    cancel: () => setAsking("cancel"),
    remove: () => setAsking("remove"),
  };
  const words: Record<Act, string> = {
    launch: t(starts.busy === keyOfStart(target) && step !== "confirmed" ? "starts.sending" : "today.next.launched"),
    other: t("next.asked.other_time"),
    finished: t(request && starts.busy === endKey(request.id) ? "starts.sending" : "next.asked.finished"),
    withdraw: t("starts.withdraw"),
    edit: t("requests.edit_title"),
    not_today: t("next.asked.not_today"),
    restore: t("next.alert.restore"),
    cancel: t("starts.cancel_request"),
    remove: t("next.asked.remove"),
  };
  const possible = (act: Act) => (request ? true : !OF_REQUEST.includes(act)) && (act !== "other" || movable);
  const [buttons, more] = ACTS[step].map((acts) => acts.filter(possible));
  const reason = plan?.explanations.find((item) => item.device === id)?.text;
  const facts = [request && step !== "closed" ? capitalized(wish(request, today, language, t)) : null, placed && ["planned", "late", "later", "confirmed"].includes(step) ? energyText(placed.bar.energy_kwh) : null].filter(Boolean);
  return (
    <div className="nx-start">
      <header className="nx-cycle-head">
        <DeviceGlyph kind={owned?.kind ?? null} size={34} />
        <div>
          <h2>{label}</h2>
          <p data-tone={tone}>{capitalized(state())}</p>
        </div>
      </header>
      {buttons.length + more.length > 0 && (
        <div className="nx-cycle-acts">
          {buttons.map((act, index) => (
            <Btn key={act} primary={PRIMARY.includes(act) || (act === "edit" && index === 0)} disabled={locked && act !== "other"} aria-expanded={act === "other" ? other : undefined} onClick={does[act]}>
              {words[act]}
            </Btn>
          ))}
          {more.length > 0 && <More disabled={locked} items={more.map((act) => ({ key: act, label: words[act], run: does[act] }))} />}
        </div>
      )}
      {asking && (
        <div className="nx-cycle-ask" role="group" aria-label={t(asking === "launch" ? "today.next.launched" : asking === "remove" ? "next.asked.remove" : "starts.cancel_request")}>
          <p>
            {asking === "launch"
              ? t("starts.waits", { before: before ?? "", device: label })
              : t(asking === "remove" ? "next.asked.remove_sure" : "next.asked.cancel_sure", { device: label })}
          </p>
          <div>
            <Btn
              primary
              disabled={locked}
              onClick={() => {
                if (asking === "launch") {
                  setAsking(null);
                  void confirmStart(target);
                } else if (request) void run(() => deleteRequest(`api/requests/${request.id}`), planAgain);
              }}
            >
              {t(asking === "launch" ? "starts.waits_yes" : asking === "remove" ? "next.asked.remove_yes" : "starts.cancel_request")}
            </Btn>
            <Btn onClick={() => setAsking(null)}>{t(asking === "launch" ? "starts.waits_no" : "next.asked.keep")}</Btn>
          </div>
        </div>
      )}
      {other && choice && buttons.includes("other") && (
        <div className="nx-former">
          <OtherStarts
            device={id}
            request={own}
            alternatives={choice.alternatives}
            chosen={choice.chosen}
            onChanged={() => void refresh()}
            day={day === today ? undefined : day}
            freeFrom={day === today ? minute : -1}
            after={choice.after}
          />
        </div>
      )}
      {busy && <p role="status">{t("next.asked.saving")}</p>}
      {failed && <p role="alert">{t("next.failed")}</p>}
      {reason && ["planned", "late", "later", "confirmed"].includes(step) && <p>{reason}</p>}
      {facts.length > 0 && <p className="nx-cycle-facts">{facts.join(" · ")}</p>}
      {owned && (
        <Plain
          className="nx-link"
          onClick={() => {
            open(null);
            go({ view: "devices", device: owned.key, tab: null });
          }}
        >
          {t("next.open_file")} <Glyph name="chevron-right" size={16} />
        </Plain>
      )}
    </div>
  );
}

/** « … » : les gestes moins courants. */
function More({ items, disabled }: { items: { key: string; label: string; run: () => void }[]; disabled: boolean }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown) return;
    const outside = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setShown(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setShown(false);
      box.current?.querySelector("button")?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [shown]);
  return (
    <div ref={box} className="nx-more">
      <button type="button" className="nx-b" aria-label={t("next.asked.more")} aria-expanded={shown} disabled={disabled} onClick={() => setShown(!shown)}>
        <Glyph name="more" size={20} />
      </button>
      {shown && (
        <ul>
          {items.map((item) => (
            <li key={item.key}>
              <Plain
                onClick={() => {
                  setShown(false);
                  item.run();
                }}
              >
                {item.label}
              </Plain>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
