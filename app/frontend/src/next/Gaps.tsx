import { useI18n } from "../i18n/I18nProvider";
import { clock, percent, wholeHour } from "../plan/format";
import { LevelMark } from "../plan/QualityBadge";
import type { Accuracy, AccuracyItem, GapRange, GapReason } from "./data";
import { useHouse } from "./home";
import { energyText } from "./units";

type T = ReturnType<typeof useI18n>["t"];

const NOTHING = 0.05; // kWh : sous l'arrondi d'affichage
const RANK = { poor: 0, fair: 1, good: 2 };

const signed = (value: number, text: (size: number) => string) => {
  const said = text(Math.abs(value));
  return Number(said.replace(/[^\d]/g, "")) === 0 ? said : `${value < 0 ? "−" : "+"}${said}`;
};
const energy = (value: number) => signed(value, (size) => energyText(size));
const points = (value: number, t: T) => t(Math.round(Math.abs(value)) === 1 ? "next.point_one" : "next.point_other", { count: percent(Math.abs(value)) });

/** Un nombre et son unité restent sur la même ligne. */
const joined = (text: string) => text.replace(/(\d) (?=kWh|%)/g, "$1\u00a0");

/** L'écart d'une grandeur, tel que son niveau le juge : en % de la prévision, en kWh pour une petite
 * énergie, en points pour la batterie. */
export function accuracyGap(item: AccuracyItem, t: T): string {
  if (item.key === "battery") return points(item.gap, t);
  return item.percent === null ? signed(item.gap, (size) => energyText(size, 2)) : signed(item.percent, (size) => `${percent(size)} %`);
}

function useReason(): (reason: GapReason) => string {
  const { language, t } = useI18n();
  const { solar } = useHouse();
  return (reason) => {
    const { code, device } = reason;
    const planned = energyText(reason.planned_kwh);
    const kwh = energyText(reason.kwh);
    const said = (() => {
      switch (code) {
        case "moved":
          return t("next.gaps.reason.moved", { device: device ?? "", kwh, start: wholeHour(reason.start_hour ?? 0, language), end: wholeHour(reason.end_hour ?? 24, language) });
        case "more":
        case "less":
          return t("next.gaps.reason.changed", { device: device ?? "", kwh, planned });
        case "absent":
        case "elsewhere":
          return t(`next.gaps.reason.${code}`, { device: device ?? "", planned });
        case "unplanned":
        case "running":
          return t(`next.gaps.reason.${code}`, { device: device ?? "", kwh });
        case "unattributed":
          return t("next.gaps.reason.unattributed", { kwh, total: energyText(reason.total_kwh) });
        case "grid_charge":
        case "grid_charge_less":
          return (reason.planned_kwh ?? 0) < NOTHING ? t("next.gaps.reason.grid_charge_new", { kwh }) : t("next.gaps.reason.grid_charge", { kwh, planned });
        case "flows": {
          const consumption = energy(reason.consumption_kwh ?? 0);
          return solar && Math.abs(reason.production_kwh ?? 0) >= NOTHING ? t("next.gaps.reason.flows", { consumption, production: energy(reason.production_kwh ?? 0) }) : t("next.gaps.reason.flows_home", { consumption });
        }
        case "level":
          return t("next.gaps.reason.level", { measured: `${percent(reason.level_percent)} %`, forecast: `${percent(reason.planned_percent)} %`, time: wholeHour(reason.start_hour ?? 0, language) });
      }
    })();
    if (!reason.decision) return joined(said);
    return joined(`${said} ${t(`next.gaps.decision.${reason.decision}`, { time: clock(reason.at_min ?? 0, language) })}`);
  };
}

function Range({ item, battery }: { item: GapRange; battery: boolean }) {
  const { language, t } = useI18n();
  const reason = useReason();
  const plain = `next.gaps.${battery ? "battery_" : ""}${item.gap_kwh > 0 ? "more" : "less"}` as const;
  return (
    <li>
      <span className="nx-gap-line">
        <span>{`${wholeHour(item.start_hour, language)} – ${wholeHour(item.end_hour, language)}`}</span>
        <b>{energy(item.gap_kwh)}</b>
      </span>
      {item.reasons.length === 0 && <span className="nx-gap-said">{t(plain)}</span>}
      {item.reasons.map((one) => (
        <span key={`${one.code}-${one.device ?? ""}`} className="nx-gap-said">
          {reason(one)}
        </span>
      ))}
    </li>
  );
}

function Quantity({ item, until }: { item: AccuracyItem; until: number }) {
  const { language, t } = useI18n();
  const battery = item.key === "battery";
  const ranges = item.ranges ?? [];
  const share = (value: number) => `${percent(value)} %`;
  return (
    <section>
      <h4>
        <LevelMark level={item.level} />
        <span>{t(battery ? "next.battery" : `next.line.${item.key}`)}</span>
        <b>{accuracyGap(item, t)}</b>
      </h4>
      {battery ? (
        <p>
          {item.final_gap != null && joined(t("next.gaps.level", { time: wholeHour(until, language), forecast: share(item.forecast), measured: share(item.measured), gap: signed(item.final_gap, (size) => points(size, t)) }))}{" "}
          {t("next.gaps.mean", { gap: points(item.gap, t) })}
        </p>
      ) : (
        <p>{joined(t("next.gaps.energy", { forecast: energyText(item.forecast), measured: energyText(item.measured), gap: energy(item.gap) }))}</p>
      )}
      {item.offset && <p>{t("next.gaps.offset")}</p>}
      {battery && ranges.length > 0 && <p>{t("next.gaps.flows")}</p>}
      {ranges.length > 0 && (
        <ul>
          {ranges.map((one) => (
            <Range key={one.start_hour} item={one} battery={battery} />
          ))}
          {item.others != null && Math.abs(item.others) >= NOTHING && (
            <li>
              <span className="nx-gap-line">
                <span>{t("next.gaps.others")}</span>
                <b>{energy(item.others)}</b>
              </span>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

/** Pourquoi la première prévision s'écarte des mesures : chaque grandeur, la plus mal prévue
 * d'abord, avec les heures où l'écart s'est creusé et ce que les mesures en disent. */
export function Gaps({ accuracy }: { accuracy: Accuracy }) {
  const { t } = useI18n();
  const items = [...accuracy.items].sort((a, b) => Number(b.key === accuracy.worst) - Number(a.key === accuracy.worst) || RANK[a.level ?? "good"] - RANK[b.level ?? "good"]);
  const named = items.some((item) => item.ranges?.some((range) => range.reasons.some((reason) => reason.code === "running")));
  return (
    <div className="nx-gaps">
      {items.map((item) => (
        <Quantity key={item.key} item={item} until={accuracy.until ?? 24} />
      ))}
      {accuracy.by_device === false && named && <p className="nx-note">{t("next.gaps.no_devices")}</p>}
    </div>
  );
}
