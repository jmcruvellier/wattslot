// « Pourquoi ce plan ? » : les raisons que le calcul a gardées, pour un jour, et rien de déduit
// après coup : l'objectif, la raison de chaque horaire, les avertissements. Les chiffres du jour et
// leur fiabilité sont dans l'onglet Prévu du bilan : ils ne sont pas redits ici.

import { useI18n } from "../i18n/I18nProvider";
import { longDate, time } from "../plan/format";
import { capitalized } from "../plan/sky";
import { useAssistantMaybe } from "./assistant/useAssistant";
import { useDay, useDayHour } from "./data";
import { DeviceGlyph, Glyph } from "./icons";
import { keyOf, kindOf, useHouse } from "./home";
import { cycleState, dayRows, explainedWhen, type DayRow } from "./model";
import { DayNotices } from "./notices";
import { cyclePanel, usePanel } from "./panel";
import { Btn, Message, Plain } from "./ui";

/** Départ que l'on peut encore changer : ni parti, ni fini, ni passé. */
const MOVABLE = ["planned", "late"];
/** Le plan n'a rien placé : une marche mesurée ce jour-là, lancée autrement, n'est pas son horaire
 * (« 12h45 à 14h17 » au-dessus d'« Aucune heure de marche prévue », 30/12/2026). */
const UNPLACED = ["runtime_off", "skipped_full_charge"];

export default function WhyPanel({ day }: { day: string }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { open } = usePanel();
  const assistant = useAssistantMaybe();
  const { hour, past } = useDayHour(day);
  const { report, view: read } = useDay(day);
  const view = read.data?.day === day ? read.data : undefined;
  if (!view) return <Message title={t(report.loading || read.loading ? "next.loading" : report.data?.when === "future" ? "next.no_plan_day" : "next.forecast_not_kept")} />;
  const when = report.data?.when;
  const now = when === "today" && !past ? hour : null;
  const rows = dayRows(report.data, view, house, now, language, t);
  const kind = (name: string) => {
    const key = keyOf(house, name.replace(/ #\d+$/, ""));
    return key ? kindOf(house, key) : view.timeline.rows.find((row) => row.device === name)?.kind === "battery" ? "Battery" : null;
  };
  const requestOf = (cycle: string) => view.timeline.rows.flatMap((row) => row.planned).find((bar) => bar.cycle === cycle)?.request ?? null;
  const startOf = (name: string, row: DayRow | undefined) => row?.segs.find((item) => item.cycle === name)?.start ?? row?.start ?? 24;
  const place = (row: DayRow | undefined) => (row ? rows.indexOf(row) : rows.length); // même heure : l'ordre de la frise
  // Dans l'ordre de la journée ; la batterie, qui sert toute la journée, en dernier.
  const explained = view.explanations
    .map((item) => {
      const row = rows.find((one) => !one.sub && one.device === item.device) ?? rows.find((one) => one.type === "cycle" && one.device === item.device.replace(/ #\d+$/, ""));
      const battery = kind(item.device) === "Battery";
      const placed = !item.explanation?.raisons?.some((reason) => UNPLACED.includes(reason.code));
      return { item, row, battery, placed, start: battery ? 48 : placed ? startOf(item.device, row) : 24 };
    })
    .sort((a, b) => a.start - b.start || place(a.row) - place(b.row));
  const movable = (name: string, row: DayRow | undefined) => when !== undefined && when !== "past" && row?.type === "cycle" && MOVABLE.includes(cycleState(rows, name) ?? "none");
  // Demain, calculé sans plan d'aujourd'hui : ses avertissements laissent ce départ à dire ici.
  const notices = view.departure?.badge === "approximate" ? [...view.notices, { code: "departure", info: true, text: `${t("plan.banner.departure_title")} · ${t("plan.banner.departure_badge.approximate")}` }] : view.notices;
  return (
    <div className="nx-why">
      <header className="nx-pane-head nx-pane-head-stacked">
        <h2>{t("next.why_plan")}</h2>
        <small>
          {[capitalized(longDate(day, language)), view.computed_at && t("next.why_computed", { time: time(view.computed_at, language) })].filter(Boolean).join(" · ")}
        </small>
      </header>
      <p>{t("next.why_goal", { goal: t(`objective.presets.${view.objective}`) })}</p>
      <section>
        {!explained.every((one) => one.battery) && <h3>{t("next.why_devices")}</h3>}
        {explained.length === 0 ? (
          <p>{t("next.why_none")}</p>
        ) : (
          <ul className="nx-why-devices">
            {explained.map(({ item, row, battery, placed }) => (
              <li key={item.device}>
                <DeviceGlyph kind={kind(item.device)} size={24} />
                <div>
                  <div className="nx-why-name">
                    <b>{battery && row ? row.name : item.device}</b>
                    {placed && row?.when && <small>{explainedWhen(row, item.device, view, now, language, t, when === "past")}</small>}
                  </div>
                  {(item.why ?? item.text) && <p>{(item.why ?? item.text).replace(/ %/g, "\u00a0%")}</p>}
                  {movable(item.device, row) && (
                    <Plain className="nx-link" onClick={() => open(cyclePanel({ cycle: item.device, day, request: requestOf(item.device), times: true }))}>
                      {t("next.other_starts")} <Glyph name="chevron-right" size={15} />
                    </Plain>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {notices.length > 0 && (
        <section>
          <h3>{t("next.why_watch")}</h3>
          <DayNotices notices={notices} />
        </section>
      )}
      {assistant && (
        <Btn
          className="nx-why-ask"
          onClick={() => {
            assistant.join(true);
            assistant.setDraft(t("next.why_ask_question"));
            assistant.setOpen(true);
          }}
        >
          <Glyph name="sparkles" size={18} /> {t("next.why_ask")}
        </Btn>
      )}
    </div>
  );
}
