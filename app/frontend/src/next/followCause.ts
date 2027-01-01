// La cause d'un jour moyen ou faible, en une phrase : ce que les mesures disent des heures où le
// critère principal s'est le plus écarté (forecast_gaps.py). Jamais une supposition : sans fait
// connu, « Cause inconnue ». Le détail complet est dans la fenêtre de Bilan (Gaps.tsx).

import type { Language } from "../i18n/translate";
import { clock, wholeHour } from "../plan/format";
import type { AccuracyItem, GapRange, GapReason } from "./data";
import { energyText } from "./units";

type Say = (key: string, params?: Record<string, string | number>) => string;

const NOTHING = 0.05; // kWh : sous l'arrondi d'affichage
const CHARGE_SHARE = 0.5; // part du plus fort échange, pour qu'une charge réseau passe devant lui
const LONG = 34; // lettres : au-delà, le nom entier de l'appareil prend la place de la phrase

const strongest = (ranges: GapRange[]): GapRange | undefined => [...ranges].sort((a, b) => Math.abs(b.gap_kwh) - Math.abs(a.gap_kwh))[0];

/** « 4 kWh » plutôt que « 4,0 kWh » : la phrase tient sur deux lignes. */
const short = (value: number | null | undefined) => energyText(value).replace(/[.,]0(?=\s)/, "");

/** Ce qu'un fait explique de l'écart, face à la prévision. */
const own = ({ code, kwh, planned_kwh: planned }: GapReason) => (code.startsWith("announced") ? (kwh ?? 0) : Math.abs((kwh ?? 0) - (planned ?? 0)));

/** Le fait qui explique le plus. La part non attribuée ne prend que ce qui reste. Un appareil
 * seulement en marche, sans heures prévues, n'explique rien de sûr : en dernier recours. */
function main({ gap_kwh: gap, reasons }: GapRange): GapReason | undefined {
  const known = reasons.filter(({ code }) => code !== "unattributed" && code !== "running").sort((a, b) => own(b) - own(a));
  const rest = Math.abs(gap) - known.reduce((sum, reason) => sum + own(reason), 0);
  const unattributed = reasons.find(({ code }) => code === "unattributed");
  if (unattributed && (!known[0] || Math.min(unattributed.kwh ?? 0, rest) > own(known[0]))) return unattributed;
  return known[0] ?? [...reasons].sort((a, b) => own(b) - own(a))[0];
}

/** La plage dont parle la cause, et la charge réseau qui l'explique. */
function told(item: AccuracyItem): { range: GapRange; charge: GapReason | null } | null {
  const ranges = item.ranges ?? [];
  if (item.key !== "battery") {
    // Seulement des heures qui vont dans le sens de l'écart du jour : une autre le réduisait.
    const range = strongest(ranges.filter((one) => one.gap_kwh * item.gap > 0));
    return range ? { range, charge: null } : null;
  }
  const most = strongest(ranges);
  if (!most) return null;
  // Une charge réseau est le fait le mieux établi, mais une petite n'explique pas un grand écart.
  const charges = ranges.flatMap((range) => range.reasons.filter(({ code }) => code === "grid_charge").map((charge) => ({ range, charge })));
  return charges.sort((a, b) => own(b.charge) - own(a.charge)).find((one) => own(one.charge) >= CHARGE_SHARE * Math.abs(most.gap_kwh)) ?? { range: most, charge: null };
}

/** Les heures à marquer sur le graphique d'un critère : celles de sa cause. Le niveau de la batterie
 * garde son écart ensuite : ce sont les heures où il s'est creusé, entre deux niveaux connus.
 * ``gaps`` : l'écart de chaque heure ; ``written`` : la cause est écrite, jamais d'autres heures qu'elle. */
export function hoursOf(item: AccuracyItem | undefined, gaps: (number | null)[], written = true): { from: number; to: number } | null {
  const main = item && told(item)?.range;
  if (!item || !main) return null;
  const grows = ({ start_hour: start, end_hour: end }: GapRange) => {
    // Rien avant la première heure prévue : l'écart part de celui de cette heure.
    const [before, after] = [gaps.slice(0, start).some((gap) => gap !== null) ? gaps[start - 1] : gaps[start], gaps[end - 1]];
    return before != null && after != null && Math.abs(after) > Math.abs(before);
  };
  const range = item.key !== "battery" || grows(main) ? main : written ? undefined : strongest((item.ranges ?? []).filter(grows));
  return range ? { from: range.start_hour, to: range.end_hour } : null;
}

/** ``madeAt`` : minute du calcul de la première prévision. */
export function causeOf(item: AccuracyItem | undefined, madeAt: number | null, language: Language, t: Say): string {
  const unknown = t("next.follow.cause.unknown");
  const hours = (range: GapRange) => ({ start: wholeHour(range.start_hour, language), end: wholeHour(range.end_hour, language) });
  const found = item && told(item);
  if (!found) return unknown;
  const { range, charge } = found;
  if (item.key === "battery") {
    if (charge) {
      const params = { ...hours(range), kwh: short(charge.kwh), planned: short(charge.planned_kwh), time: clock(madeAt ?? 0, language) };
      if ((charge.planned_kwh ?? 0) >= NOTHING) return t("next.follow.cause.charge_more", params);
      const confirmed = charge.decision === "set" || charge.decision === "programmed";
      return t(`next.follow.cause.${confirmed ? "charge_confirmed" : "charge"}${madeAt === null ? "_first" : ""}`, params);
    }
    if (!range.sense) return unknown;
    const fact = t(`next.gaps.sense.${range.sense}`);
    return t("next.follow.cause.battery", { ...hours(range), fact: fact[0].toLocaleLowerCase(language) + fact.slice(1) });
  }
  if (item.key === "production") return t(`next.follow.cause.sun_${item.gap > 0 ? "more" : "less"}`, hours(range));
  const reason = main(range);
  if (!reason) return t("next.follow.cause.unknown_at", hours(range));
  const device = reason.device ?? "";
  if (device.length > LONG) return t("next.follow.cause.long", { ...hours(range), device });
  return t(`next.follow.cause.${reason.code}`, { ...hours(range), device });
}
