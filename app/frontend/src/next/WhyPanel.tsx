// « Pourquoi ce plan ? » : tout ce que le calcul a gardé de ses raisons, réuni pour un jour. Rien
// n'y est déduit après coup : l'objectif, les résultats attendus, la raison de chaque départ, les
// données sur lesquelles il s'appuie et ses avertissements viennent du plan.

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { longDate, percentText, sharePart, shareText, time } from "../plan/format";
import { QualityBadge } from "../plan/QualityBadge";
import { capitalized } from "../plan/sky";
import { useAssistantMaybe } from "./assistant/useAssistant";
import { co2Text } from "./co2";
import { useDay } from "./data";
import { DeviceGlyph, Glyph } from "./icons";
import { keyOf, kindOf, useHouse } from "./home";
import { DayNotices } from "./notices";
import { cyclePanel, usePanel } from "./panel";
import { Btn, Facts, Message, Plain } from "./ui";
import { energyText } from "./units";

export default function WhyPanel({ day }: { day: string }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const { open } = usePanel();
  const assistant = useAssistantMaybe();
  const { report, view: read } = useDay(day);
  const view = read.data?.day === day ? read.data : undefined;
  if (!view) return <Message title={t(report.loading || read.loading ? "next.loading" : report.data?.when === "future" ? "next.no_plan_day" : "next.forecast_not_kept")} />;
  // Mêmes chiffres que le Bilan : mesurés, puis prévus. Le plan, lui, garde ceux de son calcul.
  const { balance, hours } = report.data ?? {};
  const indicators = view.indicators && {
    ...view.indicators,
    cost_eur: balance?.cost_eur ?? view.indicators.cost_eur,
    import_kwh: balance?.import_kwh ?? view.indicators.import_kwh,
    export_kwh: balance?.export_kwh ?? view.indicators.export_kwh,
    self_consumption_percent: balance?.self_consumption_percent ?? view.indicators.self_consumption_percent,
    end_soc_percent: hours?.at(-1)?.soc_percent ?? view.indicators.end_soc_percent,
  };
  const { departure, weather, forecast_quality: quality } = view;
  const kind = (name: string) => {
    const key = keyOf(house, name.replace(/ #\d+$/, ""));
    return key ? kindOf(house, key) : view.timeline.rows.find((row) => row.device === name)?.kind === "battery" ? "Battery" : null;
  };
  const requestOf = (cycle: string) => view.timeline.rows.flatMap((row) => row.planned).find((bar) => bar.cycle === cycle)?.request ?? null;
  const placed = new Set(view.timeline.rows.filter((row) => row.kind === "cycle").flatMap((row) => [row.device, ...row.planned.map((bar) => bar.cycle)]));
  return (
    <div className="nx-why">
      <header className="nx-pane-head nx-pane-head-stacked">
        <h2>{t("next.why_plan")}</h2>
        <small>
          {[capitalized(longDate(day, language)), view.computed_at && t("next.why_computed", { time: time(view.computed_at, language) })].filter(Boolean).join(" · ")}
        </small>
      </header>
      <section>
        <h3>{t("next.why_goal")}</h3>
        <p>{t("plan.indicators.goal", { goal: t(`objective.presets.${view.objective}`) })}</p>
      </section>
      {indicators && (
        <section>
          <h3>{t("next.why_result")}</h3>
          <Facts
            items={[
              { label: t("plan.indicators.cost_eur"), value: money(indicators.cost_eur) },
              { label: t("next.line.grid_import"), value: energyText(indicators.import_kwh) },
              view.solar !== false && { label: t("next.line.grid_export"), value: energyText(indicators.export_kwh) },
              view.solar !== false && indicators.self_consumption_percent !== null && { label: t("next.self_consumption"), value: shareText(indicators.self_consumption_percent) },
              view.battery_capacity_kwh !== null && indicators.end_soc_percent !== null && { label: t("next.line.soc"), value: percentText(indicators.end_soc_percent) },
              indicators.co2_kg !== null && { label: t("next.co2.label"), value: co2Text(indicators.co2_kg) },
            ]}
          />
        </section>
      )}
      <section>
        <h3>{t("next.why_devices")}</h3>
        {view.explanations.length === 0 ? (
          <p>{t("next.why_none")}</p>
        ) : (
          <ul className="nx-why-devices">
            {view.explanations.map((item) => (
              <li key={item.device}>
                <DeviceGlyph kind={kind(item.device)} size={24} />
                <div>
                  <b>{item.device}</b>
                  <p>{item.text}</p>
                  {view.kind !== "yesterday" && placed.has(item.device) && (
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
      <section>
        <h3>{t("next.why_data")}</h3>
        <Facts
          items={[
            view.solar !== false && {
              label: t("next.line.production"),
              value: energyText(weather.production_kwh),
              help: weather.best_kwh && weather.share_percent !== null ? t("next.share_of_best", { percent: sharePart(weather.share_percent), days: weather.best_days ?? 0 }) : undefined,
            },
            departure !== null && { label: t("next.soc_midnight"), value: percentText(departure.soc_percent) },
            quality ? { label: t("next.confidence"), value: <QualityBadge quality={quality} confidence /> } : null,
          ]}
        />
      </section>
      {view.notices.length > 0 && (
        <section>
          <h3>{t("next.why_watch")}</h3>
          <DayNotices notices={view.notices} />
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
