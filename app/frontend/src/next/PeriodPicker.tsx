// Choix d'un mois, d'une année ou d'un jour (``periods.ts``), et ce que les mesures en couvrent.

import { minuteOfDay, zoned } from "../i18n/homeTime";
import { useI18n } from "../i18n/I18nProvider";
import type { Language } from "../i18n/translate";
import { clock, wholeHour } from "../plan/format";
import { shiftDay, type PeriodReport } from "./data";
import { type Period, periodName, periodsOf, periodStart, shiftPeriod, useFirstDay } from "./periods";
import { useShell } from "./shell";
import { PeriodNav } from "./ui";

export function PeriodPicker({ period, shown, first, today, onChange }: { period: Period; shown: string; first: string; today: string; onChange: (start: string) => void }) {
  const { language } = useI18n();
  const current = periodStart(period, today);
  return (
    <PeriodNav
      label={periodName(period, shown, language)}
      previous={shown > first ? () => onChange(shiftPeriod(period, shown, -1)) : null}
      next={shown < current ? () => onChange(shiftPeriod(period, shown, 1)) : null}
      options={{
        value: shown,
        items: periodsOf(period, first, shown, current).map((value) => ({ value, label: periodName(period, value, language) })),
        onChange,
      }}
    />
  );
}

/** Ce que les mesures couvrent de la période : les heures absentes se disent. */
/** Fin de la dernière heure mesurée : son jour et son heure, à l'heure de la maison. */
export function lastMeasure(start: string, language: Language): { date: string; time: string } {
  const end = new Date(Date.parse(start) + 3_600_000);
  const minute = minuteOfDay(end);
  // Minuit appartient au jour qui finit.
  const day = minute === 0 ? new Date(end.getTime() - 60_000) : end;
  return { date: day.toLocaleDateString(language, zoned({ day: "numeric", month: "long" })), time: minute === 0 ? wholeHour(24, language) : clock(minute, language) };
}

export function CoverageNote({ report }: { report: PeriodReport }) {
  const { language, t } = useI18n();
  const longDay = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long" });
  const { today } = useShell();
  const missing = report.balance.hours_missing;
  const open = report.end >= today && report.measured_to;
  return (
    <p className="nx-coverage" data-gaps={missing > 0 || !report.measured_from}>
      {report.measured_from && report.measured_to
        ? t(missing > 0 ? "next.covered_gaps" : "next.covered", { start: longDay(report.measured_from), end: longDay(report.measured_to), count: missing })
        : t("next.covered_none")}
      {open && ` ${t("next.open.period", lastMeasure(open, language))}`}
    </p>
  );
}

/** Jours : du premier dont des heures sont gardées à ``last``. */
export function DayNav({ label, day, last, onChange }: { label: string; day: string; last: string; onChange: (day: string) => void }) {
  const first = useFirstDay();
  return (
    <PeriodNav
      label={label}
      previous={!first || day > first ? () => onChange(shiftDay(day, -1)) : null}
      next={day < last ? () => onChange(shiftDay(day, 1)) : null}
      date={{ value: day, min: first ?? undefined, max: last, onChange }}
    />
  );
}
