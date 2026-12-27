// « Mis à jour à 14h30 » : l'âge des données, et derrière lui les deux actions qui les relisent
// (recalculer, relire les mesures) et l'état de l'application.

import { useEffect, useRef, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { problemsText, refreshStatus } from "../nav/status";
import { clock, since, time } from "../plan/format";
import { minuteOfDay } from "../i18n/homeTime";
import { RUN_EVENT } from "../plan/planView";
import { useNowMinute } from "./data";
import { Glyph } from "./icons";
import { usePanel } from "./panel";
import { useShell } from "./shell";
import { Btn, Plain } from "./ui";

export default function Sync({ phone = false }: { phone?: boolean }) {
  const { language, t } = useI18n();
  const { last, status, readOnly } = useShell();
  const { go } = usePanel();
  useNowMinute(); // l'âge avance sans relire le serveur
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState<"compute" | "refresh" | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const run = async (action: "compute" | "refresh", url: string) => {
    setRunning(action);
    setFailed(false);
    try {
      const response = await fetch(url, { method: "POST" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      window.dispatchEvent(new Event(RUN_EVENT));
    } catch {
      setFailed(true);
    }
    setRunning(null);
    refreshStatus();
  };

  // Le plus récent des deux : un calcul relit aussi les mesures.
  const [computed, read] = [last?.computed_at ?? null, last?.actual_updated_at ?? null];
  const latest = [computed, read].filter((item): item is string => item !== null).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const problem = status?.level === "blocking" || status?.level === "degraded";
  const text = running
    ? t("next.sync.running")
    : latest
      ? phone
        ? t("next.sync.ago", { since: since(latest, language) })
        : t("next.sync.at", { time: clock(minuteOfDay(new Date(latest)), language) })
      : t(last === null ? "next.loading" : "next.sync.never");
  return (
    <div ref={box} className={phone ? "nx-sync nx-sync-phone" : "nx-sync"}>
      <Plain className="nx-sync-button" aria-expanded={open} data-problem={problem} onClick={() => setOpen(!open)}>
        <i data-running={running !== null}>
          <Glyph name={running || phone ? "refresh" : problem ? "alert" : "check"} size={15} />
        </i>
        {text}
      </Plain>
      {open && (
        <div className="nx-sync-menu">
          <p>
            <span>
              <b>{t("next.sync.plan")}</b>
              <small>{computed ? `${time(computed, language)}, ${t(last?.manual ? "plan.header.manual" : "plan.header.auto")}` : t("plan.header.never")}</small>
            </span>
            <Btn primary disabled={running !== null} onClick={() => void run("compute", "api/planning/run")}>
              {t("plan.header.compute")}
            </Btn>
          </p>
          <p>
            <span>
              <b>{t("next.sync.measures")}</b>
              <small>{read ? time(read, language) : "—"}</small>
            </span>
            <Btn disabled={running !== null} onClick={() => void run("refresh", "api/planning/actual")}>
              {t("plan.header.refresh_short")}
            </Btn>
          </p>
          {readOnly && <p className="nx-note">{t("next.sync.read_only")}</p>}
          {failed && <p role="alert">{t("plan.header.failed")}</p>}
          <Plain
            className="nx-sync-status"
            onClick={() => {
              setOpen(false);
              go({ view: "settings", page: "status" });
            }}
          >
            {status ? (status.level === "ok" ? problemsText(status.problems, t) : t(`nav.status_${status.level}`)) : t("nav.status")} <Glyph name="chevron-right" size={16} />
          </Plain>
        </div>
      )}
    </div>
  );
}
