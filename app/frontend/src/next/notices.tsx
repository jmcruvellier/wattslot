// Ce qui distingue un jour du plan : son temps et son soleil en une ligne, ses avertissements
// repliés derrière le premier, et les options de charge complète de sa batterie.

import { useI18n } from "../i18n/I18nProvider";
import { percent, wholeHour } from "../plan/format";
import { sunWindow } from "../plan/agendaEntries";
import { actions, useOptionTexts } from "../plan/fullCharge";
import type { DayView, FullChargeOption } from "../plan/types";
import type { PlanAlert } from "./alerts";
import type { DayReport } from "./data";
import { Glyph } from "./icons";
import { dayTotals, type DayRow } from "./model";
import { usePanel } from "./panel";
import { Plain } from "./ui";

/** Avertissements d'un jour : le premier en entier, les autres au clic. */
export function DayNotices({ notices }: { notices: PlanAlert[] }) {
  const { t } = useI18n();
  const { go } = usePanel();
  if (notices.length === 0) return null;
  const ordered = [...notices].sort((a, b) => Number(a.info) - Number(b.info));
  const link = ({ route }: PlanAlert) =>
    route?.view === "settings" && route.page && (
      <Plain className="nx-link" onClick={() => go(route)}>
        {t(`next.set.pages.${route.page}`)} <Glyph name="chevron-right" size={16} />
      </Plain>
    );
  const line = (notice: PlanAlert) => (
    <>
      <Glyph name={notice.info ? "info" : "alert"} size={18} />
      <span>{notice.text}</span>
    </>
  );
  if (ordered.length === 1) {
    return (
      <p className="nx-day-notice" data-tone={ordered[0].info ? "info" : "warning"}>
        {line(ordered[0])}
        {link(ordered[0])}
      </p>
    );
  }
  return (
    <details className="nx-day-notices" aria-label={t("next.notices")}>
      <summary className="nx-day-notice" data-tone={ordered[0].info ? "info" : "warning"}>
        {line(ordered[0])}
        <b>{t("next.notice_more", { count: ordered.length - 1 })}</b>
        <Glyph name="down" size={16} />
      </summary>
      <ul>
        {ordered[0].route && <li className="nx-day-notice">{link(ordered[0])}</li>}
        {ordered.slice(1).map((notice, index) => (
          <li key={`${notice.code}-${index}`} className="nx-day-notice" data-tone={notice.info ? "info" : "warning"}>
            {line(notice)}
            {link(notice)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Les heures où le soleil produit le plus, et le soleil de demain face à celui d'aujourd'hui.
 * Rien pour un jour couvert : aucune heure n'y est « de plein soleil ». */
export function SunText({ view }: { view: DayView | undefined }) {
  const { language, t } = useI18n();
  if (!view || view.solar === false || view.kind === "yesterday") return null;
  const { quality, today_gap_percent: gap } = view.weather;
  const best = quality === "sunny" || quality === "mixed" ? sunWindow(view) : null;
  const texts = [
    best && t("next.full_sun", { start: wholeHour(best[0], language), end: wholeHour(best[1], language) }),
    gap !== null && t(Math.abs(gap) < 1 ? "next.sun_same" : gap > 0 ? "next.sun_more" : "next.sun_less", { percent: percent(Math.abs(gap)) }),
  ].filter(Boolean);
  return texts.length > 0 ? <span className="nx-sun-text">{texts.join(" · ")}</span> : null;
}

/** Option d'un jour : programmée ou réglée à la main, sinon celles que le calcul propose. */
export function optionsOf(day: string, advice: DayView["full_charge"], programmed: FullChargeOption | null | undefined): { option: FullChargeOption; programmed: boolean }[] {
  if (programmed) return programmed.day === day ? [{ option: programmed, programmed: true }] : [];
  return actions(advice)
    .filter((option) => option.day === day)
    .map((option) => ({ option, programmed: false }));
}

/** La batterie du jour sans la charge proposée, comme le plan et les courbes la montrent, puis avec
 * elle : deux prévisions distinctes, tant que la charge n'est pas confirmée. */
export function ChargeForecast({ view, report }: { view: DayView; report: DayReport }) {
  const { t } = useI18n();
  const texts = useOptionTexts();
  const proposed = optionsOf(view.day, view.full_charge, view.full_charge_programmed).filter((item) => !item.programmed);
  if (proposed.length === 0) return null;
  const level = (value: number | null | undefined) => (value == null ? "—" : `${percent(value)} %`);
  const { soc, soc_max } = dayTotals(report);
  return (
    <div className="nx-charge-forecast">
      <table className="nx-table">
        <thead>
          <tr>
            <th scope="col">{t("next.charge.forecast")}</th>
            <th scope="col">{t("next.charge.at_most")}</th>
            <th scope="col">{t("next.charge.at_end")}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t("next.charge.without")}</th>
            <td>{level(soc_max)}</td>
            <td>{level(soc)}</td>
          </tr>
          {proposed.map(({ option }) => (
            <tr key={option.kind} data-proposed>
              <th scope="row">
                {t("next.charge.with")}
                {proposed.length > 1 && <small> {texts(option).range}</small>}
              </th>
              <td>{level(option.max_percent)}</td>
              <td>{level(option.end_percent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <small>{t("next.charge.once_confirmed")}</small>
    </div>
  );
}

/** Lignes de la frise pour la charge complète : à part de la batterie du plan, qui ne la compte
 * que programmée. Proposée, programmée et mesurée ne se confondent jamais. */
export function useChargeRows(view: DayView | undefined): DayRow[] {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  if (!view || view.kind === "yesterday") return [];
  return optionsOf(view.day, view.full_charge, view.full_charge_programmed).flatMap(({ option, programmed }) => {
    const { from_hour: from, to_hour: to } = option;
    if (from === null || to === null) return [];
    const state = programmed ? "programmed" : "proposed";
    const range = `${wholeHour(from, language)} – ${wholeHour(to, language)}`;
    const how = t(`next.charge.${programmed && view.full_charge_by_hand ? "by_hand" : state}`, { range });
    return [
      {
        id: `charge-${option.kind}`,
        name: t("next.charge.row"),
        device: "",
        key: null,
        kind: "Battery",
        type: "battery" as const,
        sub: true,
        charge: true,
        segs: [
          {
            start: from,
            end: to,
            kwh: option.energy_kwh ?? 0,
            total: null,
            state,
            sign: option.kind === "grid" ? (1 as const) : (0 as const),
            cycle: null,
            carried: false,
            text: option.kind === "hold" ? t("plan.timeline.proposed_hold") : undefined,
          },
        ],
        state: "planned" as const,
        when: programmed ? how : `${how}, ${texts(option).cost}`,
        start: from,
        end: to,
        follows: null,
      },
    ];
  });
}
