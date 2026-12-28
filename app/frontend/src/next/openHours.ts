// Du mesuré au prévu, dans une heure pas encore close : la même règle pour toutes les courbes.
//
// Une heure entamée donne la moyenne de ce qui est mesuré, au milieu de ce qui est mesuré, puis
// celle du dernier quart d'heure au bout : sans ce point, la fin du trait plein penchait déjà vers
// la prévision. La suite est la prévision, au milieu de ce qui reste s'il reste assez de place.
// Le tracé et son lissage ne changent pas ; ``span`` dit où finit la mesure.

import { clock, wholeHour } from "../plan/format";
import type { DayReport, OpenHour, OpenLevel, OpenMean, ReportHour } from "./data";
import type { LinePoint } from "./plotMath";

type Mean = "production" | "consumption" | "bought" | "sold";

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
  if (Math.abs(bought.until - sold.until) > FULL) return undefined;
  return { ...bought, kwh: bought.kwh - sold.kwh, kw: bought.kw - sold.kw, last_kw: bought.last_kw - sold.last_kw };
}

type T = (key: string, values?: Record<string, string | number>) => string;

/** « Mesuré », « Prévu » ou « Mesuré jusqu'à 14h48 ». */
export function hourState(item: { measured: boolean }, open: OpenHour | undefined, language: Parameters<typeof clock>[1], t: T): string {
  const ends = [open?.production, open?.consumption, open?.soc].map((one) => one?.until).filter((end): end is number => end != null);
  if (!open || ends.length === 0) return t(item.measured ? "next.measured" : "next.planned");
  const until = Math.max(...ends);
  const time = until >= open.hour + 1 - FULL ? wholeHour(open.hour + 1, language) : clock(until * 60, language);
  return `${t("next.measured")} ${t("next.until", { time })}`;
}

/** Valeur d'une heure : dans l'heure entamée, ce qui est mesuré, puis ce que le plan y prévoit. */
export function hourValue(planned: number | null, open: { kwh?: number; percent?: number; until: number } | null | undefined, hour: number, inOpen: boolean, text: (value: number | null) => string, t: T): string {
  const said = () => `${t("next.planned")} ${text(planned)}`;
  if (!open) return inOpen && planned !== null ? said() : text(planned);
  const value = text(open.kwh ?? open.percent ?? null);
  return planned === null || open.until >= hour + 1 - FULL ? value : `${value} · ${said()}`;
}
