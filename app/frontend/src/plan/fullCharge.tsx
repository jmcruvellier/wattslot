// Charge complète de la batterie (issue 462) : quand le plan ne l'atteint pas avant son échéance,
// les options qui l'atteignent, chacune avec son jour et son coût : pas de décharge le matin,
// charge depuis le réseau la nuit (si le réglage de la batterie le permet), ou attendre ; ou
// l'avertissement qu'elle est impossible d'ici là. WattSlot ne pilote pas la batterie : des
// recommandations, à régler dans l'application de la batterie, et l'utilisateur choisit. Avis en
// tête de la Semaine, ligne des jours concernés, et tuile « Batterie à minuit » de ces jours-là.

import { useCallback, useEffect, useState } from "react";

import { ApiError, deleteRequest, getJson, postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import Button from "../ui/Button";
import { useI18n } from "../i18n/I18nProvider";
import type { Language } from "../i18n/translate";
import { minuteOfDay } from "../i18n/homeTime";
import { BATTERY_DEVICE } from "./batteryLabel";
import { kwh, wholeHour } from "./format";
import { rememberTab } from "./planView";
import type { Bar, DayView, FullChargeAdvice, FullChargeOption, Timeline } from "./types";
import Icon from "../ui/Icon";
import Panel from "../ui/Panel";

/** Jour en long : « mardi 15 ». */
function longDay(iso: string, language: Language): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" });
}

/** Les options qui changent quelque chose à la batterie (pas « attendre »). */
// eslint-disable-next-line react-refresh/only-export-components
export function actions(advice: FullChargeAdvice | null | undefined): FullChargeOption[] {
  return (advice?.options ?? []).filter((option) => option.kind !== "wait");
}

/** Les textes d'une option, dans la langue et la devise de la maison. */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionTexts() {
  const { language, t } = useI18n();
  const { money, unit } = useCurrency();
  return (option: FullChargeOption) => {
    const hours =
      option.from_hour !== null && option.to_hour !== null
        ? { from: wholeHour(option.from_hour, language), to: wholeHour(option.to_hour, language) }
        : { from: "", to: "" };
    const range = t(option.kind === "grid" ? "plan.full_charge.range_grid" : "plan.full_charge.range", hours);
    // Écart du plan du jour : la charge de nuit peut coûter moins que les heures pleines
    // qu'elle évite (économie), ou autant (sans surcoût, seulement s'il est nul).
    // Inconnu : dit comme tel, pas « sans surcoût ».
    const delta = option.cost_eur ?? 0;
    const amount = money(Math.max(unit, Math.abs(delta)));
    const cost =
      option.cost_eur === null
        ? t("plan.full_charge.cost_unknown")
        : Math.abs(delta) < 0.0005 // le calcul compare des coûts au millième
          ? t("plan.full_charge.cost_none")
          : t(`plan.full_charge.${delta > 0 ? "cost_more" : "cost_saving"}${Math.abs(delta) < unit ? "_tiny" : ""}`, { amount });
    const day = option.day ? longDay(option.day, language) : "";
    let line = t("plan.full_charge.option", { day, range, cost });
    if (option.kind === "wait") {
      line = option.day ? t("plan.full_charge.wait_day", { day }) : t("plan.full_charge.wait_none");
    }
    return { range, cost, day, line };
  };
}

/** Avis en tête de la Semaine : une option en une phrase, plusieurs en liste au choix. */
export function FullChargeNotice({ advice }: { advice: FullChargeAdvice }) {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  const options = advice.options ?? [];
  const due = longDay(advice.due, language);
  const late = advice.late === true;
  if (advice.status === "variant" && options.length === 0) return null; // ancien format
  let body;
  if (advice.status !== "variant") {
    body = t(late ? "plan.full_charge.impossible_late" : "plan.full_charge.impossible", { due });
  } else if (options.length === 1) {
    const { range, cost, day } = texts(options[0]);
    const key = options[0].kind === "grid" ? "variant_grid" : "variant";
    body = t(`plan.full_charge.${key}${late ? "_late" : ""}`, { due, day, range, cost });
  } else {
    body = (
      <>
        {t(late ? "plan.full_charge.choice_late" : "plan.full_charge.choice", { due })}
        <ul>
          {options.map((option, index) => (
            <li key={`${option.kind}-${index}`}>{texts(option).line}</li>
          ))}
        </ul>
      </>
    );
  }
  const variant = advice.status === "variant";
  return (
    <ul className="notices" aria-label={t("plan.full_charge.title")}>
      <li className={variant ? "pill full-charge-notice" : "pill pill-warning"}>
        <Icon name={variant ? "battery" : "warning"} size={18} /> <span>{body}</span>
      </li>
    </ul>
  );
}

/** Option à préparer aujourd'hui : celle de demain (une charge réseau se fait cette nuit), la
 * moins chère ; aucune sinon. Les options viennent triées par coût. */
// eslint-disable-next-line react-refresh/only-export-components
export function tonight(
  advice: FullChargeAdvice | null | undefined,
  day: string,
  minute: number = minuteOfDay(),
): FullChargeOption | null {
  // D'abord celle d'aujourd'hui tant qu'elle n'est pas finie : passé minuit, la charge réseau
  // de la nuit en cours est encore à faire (constaté le 16/12/2026).
  const current = actions(advice).find(
    (option) => option.day === day && option.to_hour != null && option.to_hour * 60 > minute,
  );
  if (current) return current;
  const tomorrow = new Date(`${day}T12:00:00`);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const next = tomorrow.toLocaleDateString("sv"); // AAAA-MM-JJ
  return actions(advice).find((option) => option.day === next) ?? null;
}

/** Pilotage par un script de HA (issue 462, lot 5) : le script choisi, et l'option programmée
 * en attente ou en cours. */
interface Programmed {
  option: FullChargeOption;
  script: string | null; // aucun : réglée à la main (« C'est réglé »)
  state: "scheduled" | "started";
}

interface Control {
  script: string | null;
  auto?: boolean; // programmée sans attendre « Programmer »
  programmed: Programmed | null;
}

function useControl(): [Control | null, () => void] {
  const [control, setControl] = useState<Control | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getJson<Control>("api/battery-control", controller.signal)
      .then(setControl)
      .catch(() => setControl(null)); // sans réponse : la carte recommande seulement
    return () => controller.abort();
  }, [attempt]);
  return [control, useCallback(() => setAttempt((count) => count + 1), [])];
}

const NOON_MIN = 12 * 60;

const same = (a: FullChargeOption, b: FullChargeOption) => a.kind === b.kind && a.day === b.day;

/** Carte d'Aujourd'hui : l'option de demain à régler dès ce soir, avec son coût et l'heure où la
 * batterie serait pleine ; « Voir les options » ouvre Planning › Semaine. Avec un script de la
 * batterie, « Programmer » la fait appliquer par WattSlot, puis « Annuler ». */
export function FullChargeCard({
  advice,
  option,
  onNavigate,
  today,
  onChanged,
}: {
  advice: FullChargeAdvice | null; // aucun : option programmée que le calcul compte déjà
  option: FullChargeOption;
  onNavigate?: (target: string) => void;
  today?: string; // jour de la vue : une option de ce jour-là se dit « aujourd'hui »
  onChanged?: () => void; // relit la vue après un nouveau calcul
}) {
  const { language, t } = useI18n();
  const { range, cost } = useOptionTexts()(option);
  const sameDay = today !== undefined && option.day === today;
  const [control, reload] = useControl();
  const [error, setError] = useState<string | null>(null);
  const programmed = control?.programmed && same(control.programmed.option, option) ? control.programmed : null;
  // Charge réseau du lendemain vue avant midi (après minuit) : c'est la nuit prochaine, pas
  // « cette nuit » (constaté le 16/12/2026) ; le soir, et pour celle du jour, « cette nuit ».
  const nextNight = option.kind === "grid" && today !== undefined && !sameDay && minuteOfDay() < NOON_MIN;
  const titleKey =
    option.kind === "grid"
      ? nextNight
        ? "today.full_charge.grid_next"
        : "today.full_charge.grid"
      : sameDay
        ? "today.full_charge.hold_today"
        : "today.full_charge.hold";
  const byHand = programmed !== null && programmed.script === null;
  const title = programmed
    ? t(byHand ? "today.full_charge.by_hand" : control?.auto ? "today.full_charge.programmed_auto" : "today.full_charge.programmed", {
        range,
      })
    : t(titleKey, { range });
  const full =
    option.full_hour != null
      ? t(sameDay ? "today.full_charge.full_at_today" : "today.full_charge.full_at", { time: wholeHour(option.full_hour, language) })
      : null;
  const hours =
    option.from_hour != null && option.to_hour != null
      ? { start: wholeHour(option.from_hour, language), end: wholeHour(option.to_hour, language) }
      : null;
  // Réglée à la main ou annulée : nouveau calcul aussitôt, qui la compte (ou plus), puis la vue
  // relue ; sans cela, le plan ne changeait qu'au calcul de l'heure suivante.
  const act = async (run: () => Promise<unknown>, recompute = false) => {
    setError(null);
    try {
      await run();
      if (recompute) {
        await postJson("api/planning/run", {});
        onChanged?.();
      }
    } catch (failure) {
      const detail = failure instanceof ApiError && typeof failure.detail === "string" ? failure.detail : "failed";
      setError(t(`today.full_charge.error.${["no_script", "no_option", "passed", "not_connected"].includes(detail) ? detail : "failed"}`));
    }
    reload();
  };
  return (
    <section className="ui-card ui-panel full-charge-card" aria-labelledby="full-charge-title">
      <div className="ui-panel-head">
        <p className="ui-panel-title">
          <Icon name="battery" size={16} />
          {t(advice?.late ? "today.full_charge.eyebrow_late" : "today.full_charge.eyebrow")}
        </p>
      </div>
      <h3 id="full-charge-title" className="next-action-title">
        {title}
      </h3>
      {programmed && hours ? (
        <p className="next-action-line">
          {[
            byHand
              ? t("today.full_charge.counted")
              : t(programmed.state === "started" ? "today.full_charge.running" : "today.full_charge.calls", hours),
            full,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : (
        <>
          <p className="next-action-line">{[cost, full].filter(Boolean).join(" · ")}</p>
          {!control?.script && <p className="next-action-line">{t("today.full_charge.set")}</p>}
        </>
      )}
      {error && (
        <p className="next-action-line" role="alert">
          {error}
        </p>
      )}
      <div className="next-action-buttons">
        {control?.script && !programmed && (
          <Button
            variant="primary"
            onClick={() => void act(() => postJson("api/battery-control/program", { kind: option.kind, day: option.day }))}
          >
            {t("today.full_charge.program")}
          </Button>
        )}
        {/* Sans script : l'utilisateur dit l'avoir réglée dans l'application de la batterie ;
            le calcul la compte alors (16/12/2026). */}
        {control && !control.script && !programmed && (
          <Button
            variant="primary"
            onClick={() =>
              void act(
                () => postJson("api/battery-control/program", { kind: option.kind, day: option.day, manual: true }),
                true,
              )
            }
          >
            {t("today.full_charge.set_done")}
          </Button>
        )}
        {programmed && (
          <Button onClick={() => void act(() => deleteRequest("api/battery-control/program"), byHand)}>
            {t("today.full_charge.cancel")}
          </Button>
        )}
        {onNavigate && !programmed && (
          <Button
            onClick={() => {
              rememberTab("week");
              onNavigate("#/planning");
            }}
          >
            {t("today.full_charge.options")}
          </Button>
        )}
      </div>
    </section>
  );
}

/** Confirmer, ignorer ou annuler une option de charge complète. Rien n'est envoyé à la batterie sans
 * un script choisi par l'utilisateur : sans lui, l'option est notée, à régler dans l'application de
 * la batterie. Confirmer ou annuler change le plan : nouveau calcul ; ignorer ne change que l'avis. */
// eslint-disable-next-line react-refresh/only-export-components
export function useFullChargeActions(onChanged: () => void) {
  const { t } = useI18n();
  const [control, reload] = useControl();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (run: () => Promise<unknown>, recompute = true) => {
    setError(null);
    setBusy(true);
    try {
      await run();
      if (recompute) await postJson("api/planning/run", {});
      onChanged();
    } catch (failure) {
      const detail = failure instanceof ApiError && typeof failure.detail === "string" ? failure.detail : "failed";
      setError(t(`today.full_charge.error.${["no_option", "passed", "not_connected"].includes(detail) ? detail : "failed"}`));
    }
    setBusy(false);
    reload();
  };
  return {
    ready: control !== null, // sans réponse du serveur : la carte recommande seulement
    busy,
    error,
    confirm: (option: FullChargeOption) =>
      act(() => postJson("api/battery-control/program", { kind: option.kind, day: option.day, ...(control?.script ? {} : { manual: true }) })),
    dismiss: (option: FullChargeOption) => act(() => postJson("api/battery-control/dismiss", { kind: option.kind, day: option.day }), false),
    cancel: () => act(() => deleteRequest("api/battery-control/program")),
  };
}

/** Carte « Charge complète » de Planning (17/12/2026) : l'option proposée pour le jour affiché,
 * à confirmer (le calcul la compte alors, ce jour-là et les suivants), puis à annuler ; comme
 * « Mes demandes ». Avec un script de la batterie, confirmer la programme ; sans, elle est notée
 * à régler dans l'application de la batterie. Un nouveau calcul suit, puis la vue est relue. */
export function PlanFullChargePanel({ view, onChanged }: { view: DayView; onChanged: () => void }) {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  const { ready, busy, error, confirm, dismiss, cancel } = useFullChargeActions(onChanged);
  const programmed = view.full_charge_programmed?.day === view.day ? view.full_charge_programmed : null;
  const options = programmed
    ? [programmed]
    : actions(view.full_charge).filter((one) => one.day === view.day && one.from_hour != null && one.to_hour != null);
  if (options.length === 0) return null;
  const byHand = view.full_charge_by_hand === true;
  return (
    <Panel title={t("plan.full_charge.title")} className="plan-full-charge">
      <ul className="requests-list">
        {options.map((option) => {
          const { range, cost } = texts(option);
          const state = programmed ? (byHand ? "confirmed" : "programmed") : "proposed";
          const facts = programmed
            ? [t(byHand ? "plan.full_charge.panel.counted_by_hand" : "plan.full_charge.panel.counted_script")]
            : [
                option.kind === "grid" && option.energy_kwh != null ? `${kwh(option.energy_kwh, 1)} kWh` : null,
                cost,
                option.full_hour != null ? t("plan.full_charge.panel.full_at", { time: wholeHour(option.full_hour, language) }) : null,
              ].filter(Boolean);
          return (
            <li key={`${option.kind}-${option.day}`} className="plan-full-charge-item">
              <span className="requests-name">{range.charAt(0).toUpperCase() + range.slice(1)}</span>
              <span className={`badge ${state === "proposed" ? "badge-medium" : "badge-ok"}`}>
                {t(`plan.full_charge.panel.${state}`)}
              </span>
              <span className="requests-state">{facts.join(" · ")}</span>
              <span className="requests-actions">
                {programmed ? (
                  <button type="button" disabled={busy} onClick={() => void cancel()}>
                    {t("plan.full_charge.panel.cancel")}
                  </button>
                ) : (
                  ready && (
                    <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void dismiss(option)}
                    >
                      {t("plan.full_charge.panel.dismiss")}
                    </button>
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => void confirm(option)}
                    >
                      {t("plan.full_charge.panel.confirm")}
                    </Button>
                    </>
                  )
                )}
              </span>
            </li>
          );
        })}
      </ul>
      {busy && <p className="dim">{t("plan.full_charge.panel.computing")}</p>}
      {error && <p role="alert">{error}</p>}
    </Panel>
  );
}

/** Une décharge prévue, sans la partie qui tombe dans [from, to[ : rien, un ou deux morceaux,
 * l'énergie au prorata. */
function outside(bar: Bar, from: number, to: number): Bar[] {
  if (bar.action !== "discharge" || bar.end_hour <= from || bar.start_hour >= to) return [bar];
  const length = bar.end_hour - bar.start_hour;
  const piece = (start: number, end: number): Bar => ({
    ...bar,
    start_hour: start,
    end_hour: end,
    energy_kwh: length > 0 ? (bar.energy_kwh * (end - start)) / length : 0,
  });
  return [
    ...(bar.start_hour < from ? [piece(bar.start_hour, from)] : []),
    ...(bar.end_hour > to ? [piece(to, bar.end_hour)] : []),
  ];
}

/** La frise avec les options de charge complète de ce jour-là sur la ligne de la batterie (la
 * première, celle de toutes ou d'une phase) : la charge réseau proposée à la place de toute
 * décharge prévue, ou la plage sans décharge à la place de la décharge sur ces heures. */
// eslint-disable-next-line react-refresh/only-export-components
export function useProposals(
  timeline: Timeline,
  proposals: FullChargeOption[],
  programmed: FullChargeOption | null = null,
  byHand = false,
): Timeline {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  if (proposals.length === 0 && programmed === null) return timeline;
  // Sans mouvement de la batterie prévu ni mesuré ce jour-là, la frise n'a pas de ligne pour
  // elle : la proposition disparaissait avec (constaté le 16/12/2026, batterie au plancher toute
  // la journée). La ligne est alors ajoutée, en tête comme d'habitude.
  const found = timeline.rows.findIndex((row) => row.kind === "battery");
  const source =
    found >= 0 ? timeline : { ...timeline, rows: [{ device: BATTERY_DEVICE, kind: "battery" as const, planned: [], actual: [] }, ...timeline.rows] };
  const index = found >= 0 ? found : 0;
  const row = source.rows[index];
  let planned = row.planned.filter((bar) => !bar.proposed);
  // Programmée : elle remplace les propositions (l'avis gardé peut les donner encore jusqu'au
  // calcul suivant, qui la compte comme réglée).
  for (const option of programmed === null ? proposals : []) {
    if (option.from_hour == null || option.to_hour == null) continue;
    const { from_hour: from, to_hour: to } = option;
    planned = option.kind === "grid" ? planned.filter((bar) => bar.action !== "discharge") : planned.flatMap((bar) => outside(bar, from, to));
    const { range, cost } = texts(option);
    const full = option.full_hour != null ? t("plan.timeline.proposed_full", { time: wholeHour(option.full_hour, language) }) : null;
    planned.push({
      start_hour: from,
      end_hour: to,
      energy_kwh: option.energy_kwh ?? 0,
      action: option.kind === "grid" ? "charge" : null,
      mode: null,
      proposed: option.kind === "grid" ? "grid" : "hold",
      note: [t("plan.timeline.proposed_tip", { range, cost }), full, t("plan.full_charge.set_short")].filter(Boolean).join(" · "),
    });
  }
  // Programmée (lot 5) : le plan l'a déjà comptée (la batterie part plus haut, ou ne décharge
  // pas) ; la frise montre seulement le bloc de la charge, plein et non hachuré.
  if (programmed !== null && programmed.from_hour != null && programmed.to_hour != null) {
    const { range } = texts(programmed);
    planned.push({
      start_hour: programmed.from_hour,
      end_hour: programmed.to_hour,
      energy_kwh: programmed.energy_kwh ?? 0,
      action: programmed.kind === "grid" ? "charge" : null,
      mode: null,
      proposed: programmed.kind === "grid" ? "grid" : "hold",
      programmed: true,
      note: byHand
        ? t("plan.timeline.by_hand_tip", { range })
        : t("plan.timeline.programmed_tip", {
            range,
            start: wholeHour(programmed.from_hour, language),
            end: wholeHour(programmed.to_hour, language),
          }),
    });
  }
  planned.sort((a, b) => a.start_hour - b.start_hour);
  const rows = source.rows.map((one, i) => (i === index ? { ...one, planned } : one));
  return { ...timeline, rows };
}
