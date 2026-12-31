// Ce qui distingue un jour du plan : son temps et son soleil en une ligne, ses avertissements
// repliés derrière le premier, et les options de charge complète de sa batterie.

import { useI18n } from "../i18n/I18nProvider";
import { kwh, percent, percentText, wholeHour } from "../plan/format";
import { sunWindow } from "../plan/agendaEntries";
import { actions, FullChargeNotice, useOptionTexts } from "../plan/fullCharge";
import type { DayView, FullChargeAdvice, FullChargeOption } from "../plan/types";
import type { PlanAlert } from "./alerts";
import { chargeDone, withFullCharge } from "./chargeLine";
import type { DayReport } from "./data";
import { Glyph } from "./icons";
import { dayTotals, type DayRow } from "./model";
import { capitalized } from "../plan/sky";
import { usePanel } from "./panel";
import { Plain } from "./ui";

/** Avertissements d'un jour : le premier en entier, les autres au clic. ``brief`` : le premier en
 * une ligne sur un écran large, en entier sur un téléphone. */
export function DayNotices({ notices, brief = false }: { notices: PlanAlert[]; brief?: boolean }) {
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
      {brief && notice.short ? (
        <>
          <span className="nx-on-wide" title={notice.text}>{notice.short}</span>
          <span className="nx-on-phone">{notice.text}</span>
        </>
      ) : (
        <span>{notice.text}</span>
      )}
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
 * Ces heures viennent de la production prévue, comparée au maximum du jour même : elles ne disent
 * pas que le ciel est dégagé. Rien pour un jour où les panneaux donneront peu. ``brief`` : les
 * heures seulement. */
export function SunText({ view, brief = false }: { view: DayView | undefined; brief?: boolean }) {
  const { language, t } = useI18n();
  if (!view || view.solar === false || view.kind === "yesterday") return null;
  const { quality, today_gap_percent: gap } = view.weather;
  const best = quality === "sunny" || quality === "mixed" ? sunWindow(view) : null;
  if (brief) return best && <span className="nx-sun-text">{t("next.week_sun", { start: wholeHour(best[0], language), end: wholeHour(best[1], language) })}</span>;
  // La production vient d'être nommée : « de moins qu'aujourd'hui » suffit à la suite.
  const than = best ? "next.sun_than" : "next.sun";
  const texts = [
    best && t("next.full_sun", { start: wholeHour(best[0], language), end: wholeHour(best[1], language) }),
    gap !== null && t(Math.abs(gap) < 1 ? `${than}_same` : gap > 0 ? `${than}_more` : `${than}_less`, { percent: percent(Math.abs(gap)) }),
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

/** Charge complète à choisir, en tête de la Semaine : son échéance, puis les options côte à côte,
 * chacune avec son jour, ses heures et son coût. Une seule option, ou aucune : une phrase. */
export function WeekCharge({ advice }: { advice: FullChargeAdvice }) {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  const options = advice.options ?? [];
  if (advice.status !== "variant" || options.length < 2) return <FullChargeNotice advice={advice} />;
  const due = new Date(`${advice.due}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" });
  return (
    <section className="nx-week-charge" aria-label={t("plan.full_charge.title")}>
      <p>
        <Glyph name="battery" size={18} />
        {t(advice.late === true ? "plan.full_charge.choice_late" : "plan.full_charge.choice", { due })}
      </p>
      <ul>
        {options.map((option, index) => {
          const { day, range, cost, line } = texts(option);
          return (
            <li key={`${option.kind}-${index}`}>
              {option.kind === "wait" ? (
                <span>{capitalized(line)}</span>
              ) : (
                <>
                  <b>{capitalized(day)}</b>
                  <span>{range}</span>
                  <span>{cost}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** La batterie du jour sans la charge proposée, comme le plan et les courbes la montrent, puis avec
 * elle : deux prévisions distinctes, tant que la charge n'est pas confirmée. */
export function ChargeForecast({ view, report }: { view: DayView; report: DayReport }) {
  const { t } = useI18n();
  const texts = useOptionTexts();
  const proposed = optionsOf(view.day, view.full_charge, view.full_charge_programmed).filter((item) => !item.programmed);
  if (proposed.length === 0) return null;
  const level = (value: number | null | undefined) => (value == null ? "—" : percentText(value));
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

/** Lignes de la frise, avec la charge complète du jour sur celle de la batterie. Proposée,
 * confirmée et mesurée ne se confondent jamais. ``brief`` : son état et ses heures seulement, le
 * reste est dans son panneau. */
export function useFullChargeOn(rows: DayRow[], view: DayView | undefined, now: number | null, brief = false): DayRow[] {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  if (!view || view.kind === "yesterday") return rows;
  const options = optionsOf(view.day, view.full_charge, view.full_charge_programmed)
    .filter(({ option }) => option.from_hour !== null && option.to_hour !== null)
    .map(({ option, programmed }) => {
      const range = `${wholeHour(option.from_hour ?? 0, language)} – ${wholeHour(option.to_hour ?? 0, language)}`;
      const how = t(`next.charge.${programmed ? (view.full_charge_by_hand ? "by_hand" : "programmed") : "proposed"}`, { range });
      const done = programmed ? chargeDone(rows, option, now) : null;
      const more = brief ? [] : [
        done !== null && option.energy_kwh != null && t("next.kwh_of", { done: kwh(done, 1), total: kwh(option.energy_kwh, 1) }),
        option.kind === "hold" && t("plan.timeline.proposed_hold"), !programmed && texts(option).cost,
      ].filter(Boolean);
      return { option, confirmed: programmed, text: [`${t("next.charge.row")} ${how}`, ...more].join(", ") };
    });
  return options.length === 0 ? rows : withFullCharge(rows, options, now, t("next.charge.row"));
}
