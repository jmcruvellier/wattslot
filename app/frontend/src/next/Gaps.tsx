import { useI18n } from "../i18n/I18nProvider";
import { clock, percentText, time, wholeHour } from "../plan/format";
import { LevelMark, LevelSheet } from "../plan/QualityBadge";
import type { Accuracy, AccuracyItem, GapRange, GapReason } from "./data";
import { energyGap, energyNumber, energyText } from "./units";

const NOTHING = 0.05; // kWh : sous l'arrondi d'affichage
const TOLD = 0.1; // kWh : en dessous, ni la maison ni le soleil n'expliquent un écart de la batterie
const BOUGHT = 0.5; // kWh : achat au réseau assez différent pour être dit…
const BOUGHT_SHARE = 0.1; // … et de cette part de l'achat prévu
const PEAK_SHARE = 0.4; // part de l'écart du jour, pour dire qu'il s'est surtout creusé là
// Dites plus court ici qu'à côté du niveau dans Suivi, où rien ne rappelle la prévision.
const SHORT = new Set(["charged", "charge_more", "charge_less", "discharged", "discharge_more", "discharge_less", "both_more", "both_less", "cycled_more", "cycled_less"]);
const CLOSE = 5; // % de la batterie : fin de journée proche de la prévision

const signed = (value: number, said = energyText(Math.abs(value))) => {
  return said.startsWith("<") || !/[1-9]/.test(said) ? said : `${value < 0 ? "−" : "+"}${said}`;
};

const signedPercent = (value: number) => {
  const said = percentText(Math.abs(value));
  return /[1-9]/.test(said) ? `${value < 0 ? "−" : "+"}${said}` : said;
};

/** Un nombre et son unité restent sur la même ligne. */
const joined = (text: string) => text.replace(/(\d) (?=kWh|%)/g, "$1\u00a0");

/** Ce que les mesures disent d'une plage, en phrases ; aucune quand l'écart dit déjà tout. */
function useSaid(): (range: GapRange, key: AccuracyItem["key"]) => string[] {
  const { language, t } = useI18n();
  const reasonText = (reason: GapReason, gap: number): string[] => {
    const device = reason.device ?? "";
    const kwh = energyText(reason.kwh);
    const planned = energyText(reason.planned_kwh);
    switch (reason.code) {
      case "moved":
        return [t("next.gaps.reason.moved", { device, start: wholeHour(reason.start_hour ?? 0, language), end: wholeHour(reason.end_hour ?? 24, language) })];
      case "more":
      case "less":
        return [t(`next.gaps.reason.${reason.code}`, { device, kwh, planned })];
      case "announced":
      case "announced_off":
        return [t(`next.gaps.reason.${reason.code}`, { device, kwh })];
      case "unattributed":
        return [
          t("next.gaps.reason.unattributed", { kwh, total: energyText(reason.total_kwh) }),
          ...(reason.estimated_kwh && reason.estimated_for?.length ? [t("next.gaps.reason.estimated", { kwh: `≈\u00a0${energyText(reason.estimated_kwh)}`, devices: new Intl.ListFormat(language).format(reason.estimated_for) })] : []),
        ];
      case "grid_charge":
        return [t((reason.planned_kwh ?? 0) < NOTHING ? "next.gaps.reason.grid_charge_new" : "next.gaps.reason.grid_charge")];
      case "grid_charge_less":
        return [t("next.gaps.reason.grid_charge_less")];
      case "flows": {
        // Seulement ce qui va dans le sens de l'écart : une maison qui consomme plus vide la batterie.
        const home = reason.consumption_kwh ?? 0;
        const sun = reason.production_kwh ?? 0;
        return [
          Math.abs(home) >= TOLD && home * gap < 0 && t(home > 0 ? "next.gaps.reason.home_more" : "next.gaps.reason.home_less"),
          Math.abs(sun) >= TOLD && sun * gap > 0 && t(sun > 0 ? "next.gaps.reason.sun_more" : "next.gaps.reason.sun_less"),
        ].filter((said) => said !== false);
      }
      case "level":
        return [t("next.gaps.reason.level", { time: wholeHour(reason.start_hour ?? 0, language), measured: percentText(reason.level_percent), forecast: percentText(reason.planned_percent) })];
      default:
        return [t(`next.gaps.reason.${reason.code}`, { device })];
    }
  };
  return (range, key) => {
    // Sans leurs heures prévues, ces appareils sont dits en marche, pas à l'origine de l'écart.
    const running = range.reasons.filter((reason) => reason.code === "running").map((reason) => `${reason.device ?? ""} (${energyText(reason.kwh)})`);
    const said = range.reasons.filter((reason) => reason.code !== "running").map((reason) => {
      const words = reasonText(reason, range.gap_kwh);
      if (reason.decision) words.push(t(`next.gaps.decision.${reason.decision}`, { time: clock(reason.at_min ?? 0, language) }));
      return words.join(" ");
    });
    if (running.length > 0) said.unshift(t("next.gaps.reason.running", { devices: new Intl.ListFormat(language).format(running) }));
    // Batterie : ce qu'elle a fait, sauf si une charge depuis le réseau le dit déjà. Le contraire de
    // ce qui était prévu se dit toujours.
    if (range.sense && (!SHORT.has(range.sense) || !range.reasons.some((reason) => reason.code.startsWith("grid_charge")))) said.unshift(t(`next.gaps.${SHORT.has(range.sense) ? "sense_short" : "sense"}.${range.sense}`));
    const words = said.filter(Boolean);
    return words.length === 0 && key === "consumption" ? [t("next.follow.cause.unknown")] : words;
  };
}

/** « En fin de journée » ou « À 14h ». */
function useWhen(): (hour: number) => string {
  const { language, t } = useI18n();
  return (hour) => (hour >= 24 ? t("next.gaps.at_end") : t("next.gaps.at", { time: wholeHour(hour, language) }));
}

/** La batterie finit-elle près du niveau prévu ? Son écart s'est alors creusé dans la journée. */
const ends = (item: AccuracyItem) => Math.abs(item.final_gap ?? 0) <= CLOSE;

const missed = (item: AccuracyItem) => item.level !== null && item.level !== "good";

/** Ce qui s'est écarté de la prévision, une phrase par grandeur. Des règles fixes, sur les seules
 * mesures. Chaque grandeur a ses chiffres et son niveau plus bas : ils ne sont pas redits ici. */
function useStory(): (accuracy: Accuracy, today: boolean) => string[] {
  const { language, t } = useI18n();
  const when = useWhen();
  const told = (item: AccuracyItem, until: number): string => {
    const ranges = item.ranges ?? [];
    const strongest = (found: GapRange[]) => [...found].sort((a, b) => Math.abs(b.gap_kwh) - Math.abs(a.gap_kwh))[0];
    const hours = (range: GapRange) => ({ start: wholeHour(range.start_hour, language), end: wholeHour(range.end_hour, language) });
    if (item.key !== "battery") {
      const way = item.gap > 0 ? "more" : "less";
      const most = strongest(ranges.filter((range) => range.gap_kwh * item.gap > 0));
      const peak = most && Math.abs(most.gap_kwh) >= PEAK_SHARE * Math.abs(item.gap) ? hours(most) : null;
      if (item.key === "production") return peak ? t(`next.gaps.summary.sun_peak_${way}`, peak) : t(`next.gaps.summary.sun_${way}`);
      return peak ? t("next.gaps.summary.peak", peak) : t(`next.gaps.summary.house_${way}`);
    }
    const charge = strongest(ranges.filter((range) => range.reasons.some((reason) => reason.code === "grid_charge" && (reason.planned_kwh ?? 0) < NOTHING)));
    if (charge) return t("next.gaps.summary.grid_charge", hours(charge));
    if (ends(item)) return t("next.gaps.summary.battery_day");
    return t(`next.gaps.summary.battery_${(item.final_gap ?? 0) > 0 ? "fuller" : "emptier"}`, { when: when(item.final_hour ?? until) });
  };
  return (accuracy, today) => {
    const until = accuracy.until ?? 24;
    const facts = accuracy.items.filter(missed).map((item) => told(item, until));
    if (facts.length === 0) return [t(today ? "next.gaps.summary.as_planned_so_far" : "next.gaps.summary.as_planned", { until: wholeHour(until, language) })];
    return facts;
  };
}

/** L'achat au réseau s'écarte-t-il assez de la prévision pour être montré ? */
function notable({ purchase }: Accuracy): boolean {
  return purchase != null && Math.abs(purchase.measured - purchase.forecast) >= Math.max(BOUGHT, BOUGHT_SHARE * purchase.forecast);
}

/** L'écart, ou l'heure du niveau, puis les deux valeurs comparées : les mots des graphiques. */
function Values({ children, measured, planned }: { children: string; measured: string; planned: string }) {
  const { t } = useI18n();
  return (
    <p className="nx-gap-values">
      <span>{joined(children)}</span>
      <span>
        <small>{t("next.measured")}</small> <b>{joined(measured)}</b> <small>{t("next.planned")}</small> <b>{joined(planned)}</b>
      </span>
    </p>
  );
}

/** Une énergie : l'unité n'est écrite qu'une fois pour les deux valeurs. */
function EnergyValues({ measured, forecast, percent }: { measured: number; forecast: number; percent?: number | null }) {
  const gap = energyGap(measured, forecast);
  return (
    <Values measured={energyNumber(measured)} planned={energyText(forecast)}>
      {`${signed(gap.value, gap.text)}${percent == null ? "" : ` (${signedPercent(percent)})`}`}
    </Values>
  );
}

function Quantity({ item, until, today, note }: { item: AccuracyItem; until: number; today: boolean; note: string | null }) {
  const { language, t } = useI18n();
  const said = useSaid();
  const when = useWhen();
  const battery = item.key === "battery";
  const ranges = item.ranges ?? [];
  // Un écart de la maison ne doit pas se lire comme la consommation de l'appareil cité dessous.
  const gapText = (gap: number) => (battery ? t("next.gaps.gap.battery", { gap: signed(gap) }) : item.key === "consumption" ? t("next.gaps.gap.house", { gap: signed(gap) }) : signed(gap));
  return (
    <section>
      <h4>
        <span>{t(battery ? "next.battery" : `next.line.${item.key}`)}</span>
        {item.level && (
          <span className="nx-gap-level">
            <LevelMark level={item.level} /> {t(`next.precision_level.${item.level}`)}
          </span>
        )}
      </h4>
      {battery ? (
        <Values measured={percentText(item.measured)} planned={percentText(item.forecast)}>
          {when(item.final_hour ?? until)}
        </Values>
      ) : (
        <EnergyValues {...item} />
      )}
      {battery && missed(item) && ends(item) && <p>{t("next.gaps.drifted")}</p>}
      {item.offset && <p>{t("next.gaps.offset")}</p>}
      {ranges.length > 0 && (
        <ul>
          {ranges.map((range) => {
            const words = said(range, item.key);
            return (
              <li key={range.start_hour} data-alone={words.length === 0 ? "" : undefined}>
                <div>
                  <b>{`${wholeHour(range.start_hour, language)} – ${wholeHour(range.end_hour, language)}`}</b>
                  <i>{joined(gapText(range.gap_kwh))}</i>
                </div>
                {words.length > 0 && <span>{joined(words.join(" "))}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {item.others != null && Math.abs(item.others) >= NOTHING && (
        <p>{joined(t("next.gaps.others", { when: t(today ? "next.gaps.rest_so_far" : "next.gaps.rest"), gap: signed(item.others) }))}</p>
      )}
      {note && <p>{note}</p>}
    </section>
  );
}

/** Décisions de la maison, pas d'un calcul, prises après la prévision : elle ne pouvait pas les
 * connaître. Une charge confirmée n'en est pas : son heure de confirmation n'est pas gardée. */
const DECIDED: GapReason["decision"][] = ["chosen", "asked", "cancelled"];

/** Pourquoi la première prévision s'écarte des mesures : ce qui s'est passé, ce que cela a changé,
 * puis chaque grandeur, la plus mal prévue d'abord (ordre du serveur). */
function Gaps({ accuracy, today }: { accuracy: Accuracy; today: boolean }) {
  const { t } = useI18n();
  const story = useStory();
  const reasons = accuracy.items.flatMap((item) => (item.ranges ?? []).flatMap((range) => range.reasons));
  const unknown = accuracy.by_device === false && reasons.some((reason) => reason.code === "running");
  const purchase = notable(accuracy) ? accuracy.purchase : null;
  return (
    <>
      <p className="nx-gap-story">{joined(story(accuracy, today).join(" "))}</p>
      {reasons.some((reason) => reason.code.startsWith("announced") || (reason.decision && DECIDED.includes(reason.decision))) && <p>{t("next.gaps.decided")}</p>}
      <div className="nx-gaps">
        {purchase && (
          <section>
            <h4>{t("next.gaps.purchase")}</h4>
            <EnergyValues {...purchase} />
          </section>
        )}
        {accuracy.items.map((item) => (
          <Quantity key={item.key} item={item} until={accuracy.until ?? 24} today={today} note={unknown && item.key === "consumption" ? t("next.gaps.no_devices") : null} />
        ))}
      </div>
    </>
  );
}

/** La fenêtre d'un jour jugé : son niveau, ce qui est comparé, puis les causes. */
export function usePrecision(accuracy: Accuracy, today: boolean) {
  const { language, t } = useI18n();
  const missing = accuracy.missing ?? [];
  const partial = today || (accuracy.until ?? 24) < 24;
  const until = wholeHour(accuracy.until ?? 24, language);
  const compared = accuracy.made_at
    ? t(!partial ? "next.gaps.compared" : accuracy.hours < (accuracy.until ?? 24) ? "next.gaps.compared_part" : "next.gaps.compared_so_far", { hours: accuracy.hours, time: time(accuracy.made_at, language), until })
    : t(partial ? "next.precision_so_far" : "next.precision_day", { hours: accuracy.hours, time: until });
  const said = [
    accuracy.recalibrated_points !== null && t("next.recalibrated", { points: percentText(Math.abs(accuracy.recalibrated_points)), time: wholeHour(accuracy.recalibrated_hour ?? 0, language) }),
    missing.length > 0 && t("next.precision_missing", { items: missing.map((key) => t(key === "battery" ? "next.battery" : `next.line.${key}`)).join(", ") }),
  ];
  return {
    level: accuracy.level!,
    badge: t(`next.precision_level.${accuracy.level}`),
    title: t(accuracy.level !== "good" ? "next.gaps.title" : partial ? "next.gaps.title_good_so_far" : "next.gaps.title_good", { until }),
    aside: <small>{compared}</small>,
    children: (
      <>
        <Gaps accuracy={accuracy} today={partial} />
        {said.filter(Boolean).map((line) => (
          <p key={String(line)}>{line}</p>
        ))}
      </>
    ),
  };
}

export function PrecisionSheet({ accuracy, today, ...own }: { accuracy: Accuracy; today: boolean; open: boolean; onClose: () => void }) {
  return <LevelSheet {...usePrecision(accuracy, today)} {...own} />;
}
