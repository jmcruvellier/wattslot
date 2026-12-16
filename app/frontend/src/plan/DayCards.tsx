// Cartes d'une vue de jour : celles que l'installation et le plan justifient (lot 5.3,
// `availableDayCards`), dans l'ordre et sans les cartes masquées de la disposition (lot 5.5).

import { Fragment, type ReactNode, Suspense } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { hourOfDay } from "../i18n/homeTime";
import { batteryLabel } from "./batteryLabel";
import { ExplanationsCard, IndicatorsCard } from "./InsightCards";
import { availableDayCards, type DayCardId, type IndicatorLayout, shownCards, type ViewLayout } from "./layout";
import { EnergyChart, GridChart, SocChart } from "./lazyCharts";
import SummaryCards from "./SummaryCards";
import TimelineCard from "./TimelineCard";
import { actions } from "./fullCharge";
import { startChoices, type StartChoice } from "./startChoices";
import type { DayView } from "./types";
import Icon from "../ui/Icon";
import type { IconName } from "../ui/iconPaths";



function readingHour(view: DayView): number | null {
  if (!view.actual_updated_at || view.kind !== "today") return null;
  return hourOfDay(new Date(view.actual_updated_at));
}

function ChartCard({ label, icon, wide, children }: { label: string; icon: IconName; wide?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <article className={wide ? "card card-wide" : "card"} aria-label={label}>
      <h3>
        <Icon name={icon} size={20} /> {label}
      </h3>
      <Suspense fallback={<p>{t("plan.loading")}</p>}>{children}</Suspense>
    </article>
  );
}

function useRenderers(
  indicators: IndicatorLayout,
  timelineChoices?: Record<string, StartChoice>,
  onTimelineChanged?: () => void,
  timelineDay?: string, // jour d'un plan à venir ; aucun : aujourd'hui
): Record<DayCardId, (view: DayView) => ReactNode> {
  const { t } = useI18n();
  return {
    summary: (view) => <SummaryCards view={view} />,
    timeline: (view) => (
      <TimelineCard
        timeline={view.timeline}
        readingHour={readingHour(view)}
        choices={timelineChoices}
        onChanged={onTimelineChanged}
        day={timelineDay}
        proposals={actions(view.full_charge).filter((option) => option.day === view.day)}
        programmed={view.full_charge_programmed?.day === view.day ? view.full_charge_programmed : null}
        byHand={view.full_charge_by_hand === true}
      />
    ),
    soc: (view) => (
      <ChartCard label={t("plan.cards.soc")} icon="battery">
        <SocChart hours={view.hours} readingHour={readingHour(view)} floor={view.battery_floor_percent} midnight={view.departure?.soc_percent ?? null} />
        {/* Plusieurs batteries : une petite courbe par groupe (prévu et mesuré), puis par batterie
         * (mesuré seulement), sous celle de la maison. */}
        {(view.battery_curves ?? []).length > 0 && (
          <div className="battery-curves">
            {(view.battery_curves ?? []).map((curve) => {
              const title =
                curve.phase !== null
                  ? batteryLabel(curve.phase, t)
                  : t("plan.timeline.battery_measured", { name: curve.name ?? "" });
              const hours = view.hours.map((h) => ({
                ...h,
                soc_percent: curve.planned?.[h.hour] ?? null,
                soc_actual_percent: curve.actual[h.hour] ?? null,
              }));
              return (
                <figure key={curve.key ?? `phase-${curve.phase}`} aria-label={title}>
                  <figcaption>{title}</figcaption>
                  <SocChart small hours={hours} readingHour={readingHour(view)} floor={null} midnight={curve.midnight_percent} />
                </figure>
              );
            })}
          </div>
        )}
      </ChartCard>
    ),
    grid: (view) => (
      <ChartCard label={t("plan.cards.grid")} icon="plug">
        <GridChart hours={view.hours} readingHour={readingHour(view)} />
      </ChartCard>
    ),
    energy: (view) => (
      <ChartCard label={t("plan.cards.energy")} icon="today" wide>
        <EnergyChart hours={view.hours} readingHour={readingHour(view)} />
      </ChartCard>
    ),
    indicators: (view) => <IndicatorsCard view={view} layout={indicators} />,
    explanations: (view) => <ExplanationsCard view={view} />,
  };
}

export default function DayCards({
  view,
  layout,
  indicators,
  available = availableDayCards(view),
  onChanged,
}: {
  view: DayView;
  layout: ViewLayout;
  indicators: IndicatorLayout;
  available?: DayCardId[]; // par défaut, toutes celles que le plan justifie
  onChanged?: () => void; // départ changé depuis la frise du jour : la vue se relit
}) {
  const render = useRenderers(
    indicators,
    // La frise d'aujourd'hui, de demain et des jours suivants propose les autres départs des
    // blocs pas encore lancés : le choix (api/planning/choices) vaut pour le jour affiché.
    view.kind !== "yesterday" && onChanged !== undefined ? startChoices(view) : undefined,
    onChanged,
    view.kind === "today" ? undefined : view.day,
  );
  // Le résumé est un groupe de cartes à lui seul : les autres cartes se rangent dans des grilles
  // avant ou après lui.
  const segments: DayCardId[][] = [];
  for (const id of shownCards(layout, available)) {
    const last = segments[segments.length - 1];
    if (id !== "summary" && last && last[0] !== "summary") last.push(id);
    else segments.push([id]);
  }
  return (
    <div className="card-stack">
      {segments.map((segment) =>
        segment[0] === "summary" ? (
          <Fragment key="summary">{render.summary(view)}</Fragment>
        ) : (
          <div key={segment[0]} className="cards cards-fill">
            {segment.map((id) => (
              <Fragment key={id}>{render[id](view)}</Fragment>
            ))}
          </div>
        ),
      )}
    </div>
  );
}
