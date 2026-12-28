// « Données à jour », ou ce qui ne l'est pas ; derrière, l'heure de chaque sorte de données et les
// deux actions : rafraîchir (sans calcul) et recalculer le planning.

import { useEffect, useRef, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { problemsText, refreshStatus } from "../nav/status";
import { time } from "../plan/format";
import { RUN_EVENT } from "../plan/planView";
import { freshnessKey, type Freshness } from "./freshness";
import { Glyph } from "./icons";
import { agoText } from "./instant";
import { usePanel } from "./panel";
import { useShell } from "./shell";
import { Btn, Plain } from "./ui";

type Action = "compute" | "refresh";
const URLS: Record<Action, string> = { compute: "api/planning/run", refresh: "api/planning/actual" };

export default function Sync({ phone = false }: { phone?: boolean }) {
  const { language, t } = useI18n();
  const { freshness, status, readOnly } = useShell();
  const { go } = usePanel();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState<Action | null>(null);
  const [result, setResult] = useState<{ ok: boolean; key: string } | null>(null);
  const busy = useRef(false); // deux clics avant le premier rendu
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

  const run = async (action: Action) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(action);
    setResult(null);
    try {
      const response = await fetch(URLS[action], { method: "POST" });
      if (response.ok) {
        const partial = action === "compute" && (((await response.json().catch(() => null)) as { errors?: string[] } | null)?.errors?.length ?? 0) > 0;
        setResult({ ok: !partial, key: partial ? "computed_partly" : action === "compute" ? "computed" : "refreshed" });
      } else {
        const failed = action === "compute" ? "compute_failed" : "refresh_failed";
        setResult({ ok: false, key: response.status === 503 ? "no_ha" : response.status === 409 ? "no_forecast" : failed });
      }
    } catch {
      setResult({ ok: false, key: "no_answer" });
    }
    // Même après un échec, l'écran se relit : ce qui n'avait pas pu l'être est réessayé.
    window.dispatchEvent(new Event(RUN_EVENT));
    refreshStatus();
    busy.current = false;
    setRunning(null);
  };

  const { data, unreachable, stale } = freshness;
  const state = freshnessKey(freshness);
  const late = unreachable || stale || (data !== undefined && state !== "next.sync.fresh");
  const at = (value: string | null | undefined) => (value ? time(value, language) : "—");
  const rows: { key: string; value: string; late?: boolean }[] = [
    { key: "instant", value: data?.instant.at ? agoText(data.moment, data.instant.at, language, t) : "—", late: data?.instant.late },
    { key: "history", value: at(data?.history.at), late: data?.history.late },
    { key: "weather", value: data && !data.weather.configured ? t("next.sync.no_weather") : at(data?.weather.at), late: data?.weather.late },
    { key: "plan", value: planText(data, at, t), late: data?.plan.late },
  ];
  return (
    <div ref={box} className={phone ? "nx-sync nx-sync-phone" : "nx-sync"}>
      <Plain
        className="nx-sync-button"
        aria-expanded={open}
        data-problem={late}
        onClick={() => {
          setResult(null);
          setOpen(!open);
        }}
      >
        <i data-running={running !== null}>
          <Glyph name={running ? "refresh" : late ? "alert" : "check"} size={15} />
        </i>
        {running ? t(`next.sync.${running === "compute" ? "computing" : "running"}`) : t(state)}
      </Plain>
      {open && (
        <div className="nx-sync-menu">
          {stale && !unreachable && <p className="nx-note">{t("today.stale")}</p>}
          <dl>
            {rows.map((row) => (
              <div key={row.key} data-late={row.late && !unreachable ? "" : undefined}>
                <dt>{t(`next.sync.${row.key}`)}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
          <div className="nx-sync-actions">
            <Btn disabled={running !== null} onClick={() => void run("refresh")}>
              {t("next.sync.refresh")}
            </Btn>
            <Btn disabled={running !== null} onClick={() => void run("compute")}>
              {t("next.sync.compute")}
            </Btn>
          </div>
          <p className="nx-sync-result" role={result && !result.ok ? "alert" : "status"} data-ok={result?.ok}>
            {running ? t(`next.sync.${running === "compute" ? "computing" : "running"}`) : result ? t(`next.sync.${result.key === "refreshed" && data?.instant.late ? "refreshed_old" : result.key}`) : ""}
          </p>
          {readOnly && <p className="nx-note">{t("next.sync.read_only")}</p>}
          <Plain
            className="nx-sync-status"
            onClick={() => {
              setOpen(false);
              go({ view: "settings", page: "status" });
            }}
          >
            {status && !(late && status.level === "ok" && !status.problems.length) ? (status.level === "ok" ? problemsText(status.problems, t) : t(`nav.status_${status.level}`)) : t("nav.status")} <Glyph name="chevron-right" size={16} />
          </Plain>
        </div>
      )}
    </div>
  );
}

function planText(data: Freshness | undefined, at: (value: string | null) => string, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (!data) return "—";
  if (!data.plan.at) return t("plan.header.never");
  return `${at(data.plan.at)}, ${t(data.plan.failed ? "next.sync.last_failed" : data.plan.manual ? "plan.header.manual" : "plan.header.auto")}`;
}
