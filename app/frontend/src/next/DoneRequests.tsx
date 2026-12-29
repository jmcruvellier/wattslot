// Demandes terminées d'un jour : un encart par cycle mesuré, et leur bilan quand plus rien n'est à
// lancer. Rien n'y est estimé : une valeur inconnue n'est pas montrée.

import type { ReactNode, RefObject } from "react";

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { clock, duration, kwh, percent, time as timeOf } from "../plan/format";
import type { DayRequest } from "./DayRequests";
import type { DayCycle } from "./data";
import { endText } from "./cycleStep";
import { pastMidnight, startsOn, totalOf, type Ran } from "./doneCycles";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { useShell } from "./shell";
import { Plain } from "./ui";
import { costText, energyText } from "./units";

const isCycle = (ran: Ran | undefined): ran is DayCycle => typeof ran === "object";

function useValues() {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const facts = ({ energy, solar, paid }: { energy: number; solar: number | null | undefined; paid: number | null | undefined }) => [
    { label: t("next.energy"), value: energyText(energy, 2) },
    ...(solar != null ? [{ label: t("next.asked.solar"), value: `${percent(solar)} %` }] : []),
    ...(paid != null ? [{ label: t("next.tab.cost"), value: costText(money, paid) }] : []),
  ];
  const length = (cycle: DayCycle) => (cycle.hourly ? t("next.about", { value: duration(cycle.minutes, language) }) : duration(cycle.minutes, language));
  return { facts, length };
}

/** Écart à l'habitude, sinon départ comparé au créneau annoncé avant le lancement, s'il est connu. */
function useNote(row: DayRequest, cycle: DayCycle | null): { text: string; odd: boolean } | null {
  const { language, t } = useI18n();
  if (cycle?.unusual) {
    const [value, usual] = cycle.unusual === "duration" ? [duration(cycle.minutes, language), duration(cycle.usual_minutes ?? 0, language)] : [`${kwh(cycle.mean_w, 0)} W`, `${kwh(cycle.usual_w, 0)} W`];
    return { text: t(`next.asked.odd.${cycle.unusual}`, { value, usual }), odd: true };
  }
  const { slot } = row.reading;
  if (!slot || slot.announced === false || slot.actual_start_min === null) return null;
  if (slot.status === "on_time") return { text: t("next.asked.on_time"), odd: false };
  if (slot.shift_min == null) return null;
  return { text: t(slot.shift_min > 0 ? "next.asked.after_slot" : "next.asked.before_slot", { time: clock(slot.planned_start_min, language), gap: duration(Math.abs(slot.shift_min), language) }), odd: false };
}

export function DoneCard({ row, ran, day, file, focused, box }: { row: DayRequest; ran: Ran | undefined; day: string; file: string | undefined; focused: boolean; box: RefObject<HTMLLIElement | null> }) {
  const { language, t } = useI18n();
  const { open, go } = usePanel();
  const { facts, length } = useValues();
  const cycle = isCycle(ran) ? ran : null;
  const bar = row.reading.measured; // mesuré aujourd'hui, pas encore dans l'historique
  const note = useNote(row, cycle);
  const { today } = useShell();
  const hour = (at: number) => endText(at, day === today, language, t);
  const closed = row.reading.request?.closed_at;
  // Les heures de la frise d'abord : elle arrondit à la minute, 11 h 00 min 43 s y est « 11h01 ».
  // Hier, elle s'arrête à minuit : la fin est alors celle du cycle.
  const whole = bar && (!cycle || !pastMidnight(cycle));
  const end = cycle && (pastMidnight(cycle) ? t("next.asked.next_day", { time: timeOf(cycle.end, language) }) : timeOf(cycle.end, language));
  const span = whole ? { start: hour(bar.start_hour), end: hour(bar.end_hour) } : cycle && { start: bar ? hour(bar.start_hour) : timeOf(cycle.start, language), end: end! };
  const values = cycle
    ? [{ label: t("next.duration"), value: length(cycle) }, ...facts({ energy: cycle.energy_kwh, solar: cycle.solar_percent, paid: cycle.cost_eur })]
    : bar
      ? [{ label: t("next.duration"), value: duration(Math.round((bar.end_hour - bar.start_hour) * 60), language) }, ...facts({ energy: bar.energy_kwh, solar: null, paid: null })]
      : [];
  const at = cycle ? startsOn(cycle) : bar && row.reading.from !== null ? { day, minute: row.reading.from } : undefined;
  const see = () => {
    open(null);
    // Sans cycle reconnu : la fiche, pas le cycle d'une autre demande.
    if (file) go({ view: "devices", device: file, tab: at ? "cycles" : null, at });
  };
  const declared = ran === "declared" && !bar;
  const content: ReactNode = (
    <>
      <DeviceGlyph kind={row.kind} size={26} />
      <span>
        <b>{row.name}</b>
        <span data-tone={declared ? "dim" : "ok"}>{span ? t("next.asked.done_span", span) : declared && closed ? t("next.asked.declared_at", { time: timeOf(closed, language) }) : t("next.row.done")}</span>
        {declared && <small>{t("next.asked.no_cycle")}</small>}
      </span>
      {file && <Glyph name="chevron-right" size={16} />}
      {values.length > 0 && (
        <span className="nx-ran">
          {values.map((item) => (
            <span key={item.label}>
              <b>{item.value}</b> <small>{item.label}</small>
            </span>
          ))}
        </span>
      )}
      {note && (
        <span className="nx-done-note" data-odd={note.odd || undefined}>
          <Glyph name={note.odd ? "alert" : "check"} size={15} /> {note.text}
        </span>
      )}
    </>
  );
  return (
    <li ref={box} className="nx-done" data-focus={focused || undefined}>
      {file ? <Plain onClick={see}>{content}</Plain> : <div>{content}</div>}
    </li>
  );
}

/** Plus rien à lancer ce jour-là : ce qui a été fait. Un seul cycle : son encart dit déjà tout. */
export function DoneSummary({ title, ran }: { title: string | null; ran: Ran[] }) {
  const { language, t } = useI18n();
  const { facts } = useValues();
  const cycles = ran.filter(isCycle);
  const declared = ran.filter((item) => item === "declared").length;
  const total = totalOf(cycles);
  const values = cycles.length > 1 ? [{ label: t("next.asked.cycles"), value: cycles.length.toLocaleString(language) }, ...facts({ energy: total.energy, solar: total.solar, paid: total.cost })] : [];
  if (!title && values.length === 0) return null;
  return (
    <div className="nx-asks-sum">
      {title && (
        <p>
          <Glyph name="check" size={20} />
          <b>{title}</b>
          {declared > 0 && cycles.length > 0 && <small>{t("next.asked.declared", { count: declared })}</small>}
        </p>
      )}
      {values.length > 0 && (
        <dl className="nx-ran">
          {values.map((item) => (
            <div key={item.label}>
              <dd>{item.value}</dd>
              <dt>{item.label}</dt>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
