// Du mesuré au prévu, dans une heure pas encore close : la même règle pour toutes les courbes.
//
// Une heure entamée donne la moyenne de ce qui est mesuré, au milieu de ce qui est mesuré, puis
// celle du dernier quart d'heure au bout : sans ce point, la fin du trait plein penchait déjà vers
// la prévision. La suite est la prévision, au milieu de ce qui reste s'il reste assez de place.
// Le tracé et son lissage ne changent pas ; ``span`` dit où finit la mesure.

import { clock, kwh, percent, percentText, wholeHour } from "../plan/format";
import type { DayReport, OpenHour, OpenLevel, OpenMean, ReportHour } from "./data";
import type { LinePoint, Reading } from "./plotMath";

type Mean = "production" | "consumption" | "bought" | "sold";

const APART = 0.05; // mesure arrêtée plus tôt que les autres, à trois minutes près
const FULL = 0.02; // heure mesurée jusqu'au bout, à une minute près
const CLOSE = 0.2; // valeur prévue trop près de la dernière mesurée pour en faire un point : une marche

/** Heure ouverte d'un jour. Celle du passage à l'heure d'hiver en réunit deux : elle reste au plan. */
export function openOf(report: DayReport | undefined, item: ReportHour | undefined): OpenHour | undefined {
  if (!report || !item || (item.span ?? 1) > 1 || (item.measured && item.consumption_kwh !== null)) return undefined;
  return report.open_hours?.find((one) => one.hour === item.hour);
}

/** Points d'une moyenne d'heure ; ``shift`` : début du jour sur l'axe (semaine). */
export function meanPoints(point: LinePoint, open: OpenMean | null | undefined, shift = 0): LinePoint[] {
  const [from, to] = point.span ?? [Math.floor(point.x), Math.floor(point.x) + 1];
  if (!open || (point.measured && point.y !== null)) return [point];
  const until = Math.min(to, shift + open.until);
  const measured: LinePoint = { x: shift + open.at, y: open.kw, measured: true, span: [from, until] };
  if (until >= to - FULL) return [measured];
  const edge: LinePoint = { ...measured, x: until, y: open.last_kw };
  const rest = (until + to) / 2;
  // Sans prévision, le trait s'arrête avec la mesure.
  if (point.y === null || point.measured) return [measured, edge, { ...point, x: to, y: null }];
  return rest - until < CLOSE ? [measured, edge] : [measured, edge, { ...point, x: rest, span: [until, to] }];
}

/** Points d'un niveau de fin d'heure : le dernier relevé, à son heure, puis celui prévu. */
export function levelPoints(point: LinePoint, open: OpenLevel | null | undefined, shift = 0): LinePoint[] {
  if (!open || (point.measured && point.y !== null)) return [point];
  const from = point.span?.[0] ?? point.x - 1;
  const until = Math.min(point.x, shift + open.until);
  if (until >= point.x - FULL) return [{ x: point.x, y: open.percent, measured: true, span: [from, point.x] }];
  const measured: LinePoint = { x: until, y: open.percent, measured: true, span: [from, until] };
  return point.y !== null && point.x - until < CLOSE ? [measured] : [measured, { ...point, measured: false }];
}

export const openMean = (open: OpenHour | undefined, key: Mean) => open?.[key] ?? undefined;

/** Achat moins vente de ce qui est mesuré, si les deux le sont jusqu'au même moment. */
export function openNet(open: OpenHour | undefined): OpenMean | undefined {
  const [bought, sold] = [open?.bought, open?.sold];
  if (!bought || !sold) return bought ?? (sold ? { ...sold, kwh: -sold.kwh, kw: -sold.kw, last_kw: -sold.last_kw } : undefined);
  // Rien de vendu (ou d'acheté) au moins jusque-là : l'autre dit tout, même arrêté plus tôt, le temps
  // que son compteur avance. Le réseau restait sans mesure à côté de la maison (31/12/2026).
  const none = (one: OpenMean, other: OpenMean) => one.kwh === 0 && one.kw === 0 && one.last_kw === 0 && one.until >= other.until - FULL;
  if (none(sold, bought)) return bought;
  if (none(bought, sold)) return { ...sold, kwh: -sold.kwh, kw: -sold.kw, last_kw: -sold.last_kw };
  if (Math.abs(bought.until - sold.until) > FULL) return undefined;
  return { ...bought, kwh: bought.kwh - sold.kwh, kw: bought.kw - sold.kw, last_kw: bought.last_kw - sold.last_kw };
}

type Language = Parameters<typeof clock>[1];
type T = (key: string, values?: Record<string, string | number>) => string;

/** Fin de ce qui est mesuré dans l'heure entamée ; ``null`` : rien encore. */
function endOf(open: OpenHour | undefined): number | null {
  const ends = [open?.production, open?.consumption, open?.soc].map((one) => one?.until).filter((end): end is number => end != null);
  return open && ends.length > 0 ? Math.min(open.hour + 1, Math.max(...ends)) : null;
}

const timeOf = (until: number, hour: number, language: Language) => (until >= hour + 1 - FULL ? wholeHour(hour + 1, language) : clock(until * 60, language));

/** « Mesuré », « Prévu » ou « Mesuré jusqu'à 14h48 ». */
export function hourState(item: { measured: boolean }, open: OpenHour | undefined, language: Language, t: T): string {
  const until = endOf(open);
  if (!open || until === null) return t(item.measured ? "next.measured" : "next.planned");
  return `${t("next.measured")} ${t("next.until", { time: timeOf(until, open.hour, language) })}`;
}

/** « jusqu'à 14h05 », pour une mesure arrêtée avant les autres : l'heure du titre n'est pas la sienne. */
export function ownEnd(own: { until: number } | null | undefined, open: OpenHour, language: Language, t: T): string | undefined {
  return own && (endOf(open) ?? 0) - own.until > APART ? t("next.until", { time: clock(own.until * 60, language) }) : undefined;
}

/** Prévision d'une heure ramenée à ce qui en est mesuré, répartie également : « ≈ ». Une énergie de
 * neuf minutes à côté de celle d'une heure se lisait comme un retard (29/12/2026). */
export function sameSpan(planned: number | null, own: { until: number } | null | undefined, open: OpenHour, text: (value: number) => string): string {
  const until = own?.until ?? endOf(open);
  if (planned === null || until === null) return "—";
  const share = Math.min(1, Math.max(0, until - open.hour));
  return share >= 1 - FULL ? text(planned) : `≈ ${text(planned * share)}`;
}

/** Niveau prévu : celui de la fin de l'heure, et il le dit. */
export const levelAt = (planned: number | null, hour: number, language: Language, t: T): string =>
  planned === null ? "—" : t("next.level_at", { percent: percent(planned), time: wholeHour(hour + 1, language) });

/** Puissance tracée : celle d'une heure entière est son énergie. */
const powerText = (value: number | null) => (value === null ? "—" : `${kwh(value, 2)} kW`);

/** Valeur du bout du trait plein, si elle se lit autrement que la moyenne. */
function lastPower(own: OpenMean): string | undefined {
  const text = powerText(own.last_kw);
  return text === powerText(own.kw) ? undefined : text;
}

/** Première prévision face à l'heure entamée : les puissances que trace la courbe, puis l'énergie
 * déjà comptée. L'énergie de 24 minutes, 0,42 kWh, se lisait à côté de points placés à 1,05 et
 * 1,3 (01/01/2027). Le niveau prévu est celui de la fin de l'heure : aucun écart à donner.
 * ``counted`` : nom de cette énergie. */
export function compareOpen(
  open: OpenHour | undefined,
  own: OpenMean | OpenLevel | null | undefined,
  planned: number | null,
  text: (value: number) => string,
  gap: (before: number | null, after: number | null) => string,
  counted: string,
  language: Language,
  t: T,
): Reading | null {
  if (!open || !own) return null;
  const title = `${wholeHour(open.hour, language)} – ${timeOf(own.until, open.hour, language)}`;
  if ("percent" in own || own.until >= open.hour + 1 - FULL) {
    const level = "percent" in own;
    return {
      title,
      rows: [
        { label: t("next.first_forecast"), value: level ? levelAt(planned, open.hour, language, t) : sameSpan(planned, own, open, text) },
        { label: t("next.measured"), value: text(level ? own.percent : own.kwh) },
        { label: t("next.gap_column"), value: level ? "—" : gap(planned, own.kwh) },
      ],
    };
  }
  const last = lastPower(own);
  return {
    title,
    rows: [
      { label: t("next.first_forecast"), value: powerText(planned) },
      { label: t("next.measured"), value: powerText(own.kw) },
      ...(last ? [{ label: t("next.last_quarter"), value: last }] : []),
      { label: counted, value: text(Math.abs(own.kwh)) },
    ],
  };
}

export interface HourLine {
  key?: string;
  label: string;
  planned: number | null; // mesuré si l'heure est close
  own: OpenMean | OpenLevel | null | undefined; // ce qui est mesuré de l'heure entamée
  level?: boolean; // niveau de batterie : un état, pas une quantité
  color?: string;
}

/** Lecture d'une heure. Entamée, elle donne en colonnes les puissances que tracent les courbes : la
 * moyenne mesurée, celle du dernier quart d'heure si une ligne en a une autre, et la prévision.
 * Finie mais pas encore agrégée, ses énergies, comme les heures d'avant. */
export function readHour(day: string | null, item: { measured: boolean }, hour: number, open: OpenHour | undefined, lines: HourLine[], energy: (value: number | null) => string, language: Language, t: T): Reading {
  const until = endOf(open);
  const said = (end: string) => `${day === null ? "" : `${day}, `}${wholeHour(hour, language)} – ${end}`;
  const text = (line: HourLine, value: number | null) => (line.level ? percentText(value) : energy(value)).replace(/^-/, "−");
  const row = ({ key, label, color }: HourLine) => ({ key, label, color });
  if (!open || until === null) return { title: `${said(wholeHour(hour + 1, language))} · ${hourState(item, open, language, t)}`, rows: lines.map((line) => ({ ...row(line), value: text(line, line.planned) })) };
  const title = said(timeOf(until, hour, language));
  if (until < hour + 1 - FULL) {
    const ends = lines.map(({ own }) => (own && !("percent" in own) ? lastPower(own) : undefined));
    const some = ends.some(Boolean);
    return {
      title,
      columns: [t("next.measured"), ...(some ? [t("next.last_minutes")] : []), t("next.planned")],
      rows: lines.map((line, index) => ({
        ...row(line),
        until: ownEnd(line.own, open, language, t),
        value: !line.own ? "—" : "percent" in line.own ? percentText(line.own.percent) : powerText(line.own.kw),
        // La même valeur que la moyenne s'écrit aussi : une case vide se lirait comme un manque.
        last: !some ? undefined : !line.own || "percent" in line.own ? "" : (ends[index] ?? powerText(line.own.kw)),
        planned: line.level ? levelAt(line.planned, hour, language, t) : powerText(line.planned),
      })),
    };
  }
  return {
    title,
    columns: [t("next.measured"), t("next.planned")],
    rows: lines.map((line) => ({
      ...row(line),
      until: ownEnd(line.own, open, language, t),
      value: line.own ? text(line, "percent" in line.own ? line.own.percent : line.own.kwh) : "—",
      planned: line.level ? levelAt(line.planned, hour, language, t) : sameSpan(line.planned, line.own, open, (value) => text(line, value)),
    })),
  };
}
