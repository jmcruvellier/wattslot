// Les gestes d'un cycle ou d'une demande selon son état : les courants en boutons, le reste sous
// « … ». Ce qu'un geste demande encore (un horaire, une date, une confirmation) s'ouvre sur place,
// dans l'encart de « Demandes » comme dans le détail d'un cycle.

import { useEffect, useRef, useState } from "react";

import { deleteRequest } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { cancelTask, restoreTask } from "../plan/cancelled";
import { confirmEnd, confirmStart, endKey, keyOfStart, planAgain, refresh, useSettled, useStarts, waitingFor, withdrawStart } from "../plan/declared";
import OtherStarts from "../plan/OtherStarts";
import { startChoices } from "../plan/startChoices";
import type { Reading, Step, Where } from "./cycleStep";
import { Glyph } from "./icons";
import { usePanel } from "./panel";
import { uidOf } from "./requests";
import { RequestEdit } from "./RunPanel";
import { Btn, Plain } from "./ui";

type Act = "launch" | "other" | "finished" | "withdraw" | "edit" | "not_today" | "cancel" | "remove" | "restore" | "why" | "file";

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
const DAY_END_MIN = 23 * 60;

type Fold = "launch" | "cancel" | "remove" | "other" | "edit" | "why";
const TIMED: Step[] = ["planned", "late", "later", "confirmed"];

export const reasonOf = ({ plan, cycle }: Pick<Where, "plan" | "cycle">, { step, known }: Reading): string | undefined =>
  TIMED.includes(step) ? plan?.explanations.find((item) => item.device === (known ?? cycle))?.text : undefined;

/** ``card`` : dans un encart, où la raison et la fiche passent sous « … ». */
export function CycleActs({ where, reading, label, file = null, times = false, card = false }: { where: Where; reading: Reading; label: string; file?: string | null; times?: boolean; card?: boolean }) {
  const { t } = useI18n();
  const { open, go } = usePanel();
  const starts = useStarts();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fold, setFold] = useState<Fold | null>(times ? "other" : null);
  const { step, placed, request, known, said } = reading;
  const { plan, day, today, minute, off } = where;
  const id = known ?? where.cycle;
  // Le bouton qui en remplace un autre ne reçoit pas le second clic d'un double clic.
  const settled = useSettled(`${where.uid ?? id} ${step} ${fold ?? ""}`);
  const own = request ? uidOf(request) : (where.uid ?? placed?.bar.request ?? off?.request ?? said?.request ?? null);
  const target = { cycle: placed?.id ?? "", request: own, name: label };
  const before = plan ? waitingFor(plan)[id] : undefined;
  const choice = plan && placed ? startChoices(plan)[id] : undefined;
  const movable = Boolean(choice && (choice.alternatives.length > 0 || choice.chosen || day > today || minute < DAY_END_MIN));
  const locked = busy || starts.busy !== null || !settled;
  const reason = reasonOf(where, reading);

  const run = async (action: () => Promise<unknown>, after: () => unknown) => {
    setBusy(true);
    setFailed(false);
    setFold(null);
    try {
      await action();
      after();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const turn = (next: Fold) => setFold(fold === next ? null : next);
  const does: Record<Act, () => void> = {
    launch: () => (before ? setFold("launch") : void confirmStart(target)),
    other: () => turn("other"),
    finished: () => request && void confirmEnd(request.id, target),
    withdraw: () => void withdrawStart(target),
    edit: () => turn("edit"),
    not_today: () => void run(() => cancelTask(id, own), refresh),
    restore: () => void run(() => restoreTask(off?.device ?? id, off?.request), refresh),
    cancel: () => setFold("cancel"),
    remove: () => setFold("remove"),
    why: () => turn("why"),
    file: () => {
      if (!file) return;
      open(null);
      go({ view: "devices", device: file, tab: null });
    },
  };
  const words: Record<Act, string> = {
    launch: t(starts.busy === keyOfStart(target) && step !== "confirmed" ? "starts.sending" : "today.next.launched"),
    other: t("next.asked.other_time"),
    finished: t(request && starts.busy === endKey(request.id) ? "starts.sending" : "next.asked.finished"),
    withdraw: t("starts.withdraw"),
    edit: t("requests.edit_title"),
    not_today: t(request ? "next.asked.postpone" : "next.asked.not_today"),
    restore: t("next.asked.back_today"),
    cancel: t("starts.cancel_request"),
    remove: t("next.asked.remove"),
    why: t("next.why"),
    file: t("next.open_file"),
  };
  const possible = (act: Act) => (request ? true : !OF_REQUEST.includes(act)) && (act !== "other" || movable);
  const [buttons, others] = ACTS[step].map((acts) => acts.filter(possible));
  const more: Act[] = card ? [...others, ...(reason && !buttons.includes("other") ? ["why" as const] : []), ...(file ? ["file" as const] : [])] : others;
  const folds = (act: Act) => act === "other" || act === "edit";
  const asking = fold === "launch" || fold === "cancel" || fold === "remove" ? fold : null;
  const shown =
    fold === "other" && choice && buttons.includes("other") ? (
      <div className="nx-cycle-fold" data-wide>
        {card && reason && <p>{reason}</p>}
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
    ) : fold === "edit" && request && [...buttons, ...more].includes("edit") ? (
      <div className="nx-cycle-fold" data-wide>
        <RequestEdit request={request} onClose={() => setFold(null)} />
      </div>
    ) : (fold === "why" || (fold === "other" && times)) && reason ? (
      <div className="nx-cycle-fold">
        <p>{reason}</p>
      </div>
    ) : null;
  return (
    <>
      {buttons.length + more.length > 0 && (
        <div className="nx-cycle-acts">
          {buttons.map((act, index) => (
            <Btn
              key={act}
              // Un seul bouton plein : le geste qu'on attend maintenant.
              primary={index === 0 && (step === "late" || !card)}
              disabled={locked && !folds(act)}
              aria-label={card ? `${words[act]}, ${label}` : undefined}
              aria-expanded={folds(act) ? fold === act : undefined}
              onClick={does[act]}
            >
              {words[act]}
            </Btn>
          ))}
          {more.length > 0 && <More disabled={locked} label={card ? label : null} items={more.map((act) => ({ key: act, label: words[act], run: does[act] }))} />}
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
              primary={asking === "launch"}
              className={asking === "launch" ? undefined : "nx-btn-danger"}
              disabled={locked}
              onClick={() => {
                if (asking === "launch") {
                  setFold(null);
                  void confirmStart(target);
                } else if (request) void run(() => deleteRequest(`api/requests/${request.id}`), () => planAgain());
              }}
            >
              {t(asking === "launch" ? "starts.waits_yes" : asking === "remove" ? "next.asked.remove_yes" : "starts.cancel_request")}
            </Btn>
            <Btn onClick={() => setFold(null)}>{t(asking === "launch" ? "starts.waits_no" : "next.asked.keep")}</Btn>
          </div>
        </div>
      )}
      {shown}
      {busy && <p role="status">{t("next.asked.saving")}</p>}
      {failed && <p role="alert">{t("next.failed")}</p>}
    </>
  );
}

/** « … » : les gestes moins courants. */
function More({ items, disabled, label }: { label: string | null; items: { key: string; label: string; run: () => void }[]; disabled: boolean }) {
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
      <button type="button" className="nx-b" aria-label={label ? `${t("next.asked.more")}, ${label}` : t("next.asked.more")} aria-expanded={shown} disabled={disabled} onClick={() => setShown(!shown)}>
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
