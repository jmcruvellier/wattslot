// Choix d'un mois, d'une année ou d'un jour (``periods.ts``), et ce que les mesures en couvrent.

import { useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { shiftDay, type PeriodReport } from "./data";
import { type Period, periodName, periodsOf, periodStart, shiftPeriod } from "./periods";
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
export function CoverageNote({ report }: { report: PeriodReport }) {
  const { language, t } = useI18n();
  const longDay = (value: string) => new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long" });
  const missing = report.balance.hours_missing;
  return (
    <p className="nx-coverage" data-gaps={missing > 0 || !report.measured_from}>
      {report.measured_from && report.measured_to
        ? t(missing > 0 ? "next.covered_gaps" : "next.covered", { start: longDay(report.measured_from), end: longDay(report.measured_to), count: missing })
        : t("next.covered_none")}
    </p>
  );
}

/** Jours : du premier dont des heures sont gardées à ``last``. */
export function DayNav({ label, day, since, last, onChange }: { label: string; day: string; since: string | null | undefined; last: string; onChange: (day: string) => void }) {
  const [known, setKnown] = useState<string | null>(null);
  if (since && since !== known) setKnown(since);
  const first = since ?? known;
  return (
    <PeriodNav
      label={label}
      previous={!first || day > first ? () => onChange(shiftDay(day, -1)) : null}
      next={day < last ? () => onChange(shiftDay(day, 1)) : null}
      date={{ value: day, min: first ?? undefined, max: last, onChange }}
    />
  );
}
