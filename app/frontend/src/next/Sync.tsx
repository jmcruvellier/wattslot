// « Données à jour », ou ce qui ne l'est pas ; derrière, deux groupes, chacun avec son action : les
// données (rafraîchir, sans calcul) et le planning (recalculer). L'avancement et la réussite se lisent
// dans le bouton : seul ce qu'il faut expliquer, un échec par exemple, agrandit la fenêtre.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { problemsText, refreshStatus } from "../nav/status";
import { time } from "../plan/format";
import { RUN_EVENT } from "../plan/planView";
import { awaited, useComputing } from "../plan/recalculation";
import { freshnessKey } from "./freshness";
import { Glyph } from "./icons";
import { agoText } from "./instant";
import { usePanel } from "./panel";
import { useShell } from "./shell";
import { Btn, Plain } from "./ui";

type Action = "compute" | "refresh";
const DONE_MS = 4_000; // la coche d'une réussite, puis le bouton redevient lui-même
const URLS: Record<Action, string> = { compute: "api/planning/run", refresh: "api/planning/actual" };

export default function Sync({ phone = false }: { phone?: boolean }) {
  const { language, t } = useI18n();
  const { freshness, status, readOnly } = useShell();
  const { go } = usePanel();
  const [open, setOpen] = useState(false);
  const [asked, setRunning] = useState<Action | null>(null);
  const computing = useComputing(); // d'où qu'il vienne : action, heure, autre appareil
  const running = asked ?? (computing ? "compute" : null);
  const [result, setResult] = useState<{ action: Action; ok: boolean; key: string } | null>(null);
  const id = useId();
  const busy = useRef(false); // deux clics avant le premier rendu
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!result?.ok) return;
    const timer = setTimeout(() => setResult(null), DONE_MS);
    return () => clearTimeout(timer);
  }, [result]);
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
    if (busy.current || running !== null) return;
    busy.current = true;
    setRunning(action);
    setResult(null);
    try {
      const response = await awaited(() => fetch(URLS[action], { method: "POST" }));
      if (response.ok) {
        const partial = action === "compute" && (((await response.json().catch(() => null)) as { errors?: string[] } | null)?.errors?.length ?? 0) > 0;
        setResult({ action, ok: !partial, key: partial ? "computed_partly" : action === "compute" ? "computed" : "refreshed" });
      } else {
        const failed = action === "compute" ? "compute_failed" : "refresh_failed";
        setResult({ action, ok: false, key: response.status === 503 ? "no_ha" : response.status === 409 ? "no_forecast" : failed });
      }
    } catch {
      setResult({ action, ok: false, key: "no_answer" });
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
  const rows = [
    { key: "instant", value: data?.instant.at ? agoText(data.moment, data.instant.at, language, t) : "—", late: data?.instant.late },
    { key: "history", value: at(data?.history.at), late: data?.history.late },
    { key: "weather", value: data && !data.weather.configured ? t("next.sync.no_weather") : at(data?.weather.at), late: data?.weather.late },
  ];
  // Fenêtre ouverte, l'avancement se lit dans son bouton : l'en-tête ne le répète pas.
  const told = open ? null : running;
  const old = result?.key === "refreshed" && data?.instant.late; // relu, mais rien de récent
  const said = result ? t(`next.sync.${old ? "refreshed_old" : result.key}`) : "";
  const group = (action: Action, title: string, lines: ReactNode) => {
    const mine = result?.action === action ? result : null;
    const done = mine?.ok && !old;
    const busyHere = running === action;
    const label = t(`next.sync.${action}_${busyHere ? "running" : done ? "done" : "short"}`);
    return (
      <section aria-labelledby={`${id}-${action}`}>
        <header>
          <h3 id={`${id}-${action}`}>{title}</h3>
          <Btn
            className="nx-sync-act"
            // Grisé sans être désactivé : le clavier garde sa place pendant l'action.
            aria-disabled={running !== null}
            aria-label={busyHere || done ? undefined : t(`next.sync.${action}`)}
            data-state={busyHere ? "running" : done ? "done" : undefined}
            onClick={() => void run(action)}
          >
            <Glyph name={done ? "check" : "refresh"} size={14} /> {label}
          </Btn>
        </header>
        <dl>{lines}</dl>
        {mine && !done && (
          <p className="nx-sync-result" role={mine.ok ? "status" : "alert"} data-ok={mine.ok}>
            {said}
          </p>
        )}
      </section>
    );
  };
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
        <i data-running={told !== null}>
          <Glyph name={told ? "refresh" : late ? "alert" : "check"} size={15} />
        </i>
        {told ? t(`next.sync.${told === "compute" ? "computing" : "running"}`) : t(state)}
      </Plain>
      {open && (
        <div className="nx-sync-menu">
          {stale && !unreachable && <p className="nx-note">{t("today.stale")}</p>}
          {group(
            "refresh",
            t("next.sync.data"),
            rows.map((row) => (
              <Line key={row.key} name={t(`next.sync.${row.key}`)} note={row.late && !unreachable ? t("next.sync.late") : null}>
                {row.value}
              </Line>
            )),
          )}
          {group(
            "compute",
            t("next.sync.planning"),
            <Line name={t(`next.sync.${!data?.plan.at ? "last_computed" : data.plan.manual ? "computed_manual" : "computed_auto"}`)} note={data?.plan.failed ? t("next.sync.last_failed") : data?.plan.late && !unreachable ? t("next.sync.late") : null}>
              {data && !data.plan.at ? t("plan.header.never") : at(data?.plan.at)}
            </Line>,
          )}
          <p className="nx-sr" role="status">
            {result?.ok && !old ? said : ""}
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

/** Une heure ; dessous, en toutes lettres, ce qui ne va pas : la couleur seule ne le dit pas à tous. */
function Line({ name, note, children }: { name: string; note: string | null; children: ReactNode }) {
  return (
    <div data-late={note ? "" : undefined}>
      <dt>{name}</dt>
      <dd>
        {children}
        {note && <em>{note}</em>}
      </dd>
    </div>
  );
}
