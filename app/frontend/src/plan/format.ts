// Mise en forme des nombres et des heures des vues, avec les arrondis du dashboard de la v1 :
// 2 décimales pour les kWh, 0 pour les pourcentages ; séparateur décimal de la langue (lot 5.7).

import { formatNumber, type Language } from "../i18n/translate";
import { minuteOfDay } from "../i18n/homeTime";

// Langue des nombres (virgule décimale en français…), tenue par le fournisseur de la langue.
let numberLanguage: Language = "en";

export function setNumberLanguage(language: Language): void {
  numberLanguage = language;
}

/** Énergie sans son unité. Sous le centième, « < 0,01 » : « 0,00 » se lit comme rien. Une petite
 * valeur garde deux décimales, et zéro ne porte pas de signe. */
export function kwh(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined) return "—";
  const size = Math.abs(value);
  if (decimals === 1 || decimals === 2) {
    if (size >= NO_ENERGY && size < 0.005) return `< ${plain(0.01, 2)}`;
    if (size >= NO_ENERGY && size < 0.05) return plain(value, 2);
  }
  return plain(value, decimals);
}

/** En dessous, une énergie est nulle : le bruit d'un compteur au repos. */
const NO_ENERGY = 0.0001;

/** Nombre de la langue : milliers séparés comme ceux des montants, signe « − », pas de « −0 ». */
function plain(value: number, decimals: number): string {
  const text = new Intl.NumberFormat(numberLanguage, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Math.abs(value));
  return value < 0 && /[1-9]/.test(text) ? `−${text}` : text;
}

/** Pourcentage arrondi, sans son signe : un niveau, un écart. */
export function percent(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : plain(value, 0);
}

/** Part d'un tout, sans son signe : « < 1 » et « > 99 » quand l'arrondi dirait rien, ou tout. */
export function sharePart(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value > 0 && value < 0.5 ? "< 1" : value >= 99.5 && value < 100 - 1e-6 ? "> 99" : plain(value, 0);
}

/** « % » et son espace : « 92 % », ou « 92% » en anglais, néerlandais et italien. */
export const percentSign = (): string => (numberLanguage === "en" || numberLanguage === "nl" || numberLanguage === "it" ? "%" : " %");

export const percentText = (value: number | null | undefined): string => (value == null ? "—" : `${percent(value)}${percentSign()}`);

export const shareText = (value: number | null | undefined): string => (value == null ? "—" : `${sharePart(value)}${percentSign()}`);

/** Graduation d'un axe de graphique : « 0,75 kWh », « -0,3 kWh », « 50 % ». Espace insécable
 * avant l'unité : Recharts ne coupe pas la graduation sur deux lignes. */
export function axisTick(unit: string): (value: number) => string {
  return (value) => `${formatNumber(numberLanguage, value)}${unit === "%" ? percentSign().replace(" ", "\u00a0") : `\u00a0${unit}`}`;
}

/** Minutes depuis minuit : « 10h05 » / « 10:05 ». En français, l'heure pile s'écrit « 15h »,
 * comme la frise et les textes du serveur : « Départ à 15h00 » se lisait à côté de « 15h »
 * (constaté le 02/12/2026). */
export function clock(minutes: number, language: Language): string {
  // Arrondi à la minute d'abord : 14,999 h donne « 15h », pas « 14h60 ».
  const total = Math.round(minutes);
  const h = Math.floor(total / 60) % 24;
  const m = total % 60;
  const mm = String(m).padStart(2, "0");
  if (language === "fr") return m ? `${h}h${mm}` : `${h}h`;
  return `${h}:${mm}`;
}

/** Heure d'un réglage dans une phrase : « 22:00:00 » → « 22h ». */
export const hourText = (value: string, language: Language): string => clock(Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5)), language);

/** Fin d'une plage : « 22h – 24h ». À minuit pile, « 22h – 0h » se lisait à côté d'un axe fini par
 * « 24h » ; un moment, lui, reste « 0h ». */
export const endClock = (minutes: number, language: Language): string => (Math.round(minutes) === 1440 ? wholeHour(24, language) : clock(minutes, language));

/** Minute du jour d'une borne de bloc de la frise (heure fractionnaire, quatre décimales), comme
 * une horloge et comme le bilan du serveur : 3 min 36 s après minuit donne « 0h03 ». Arrondie au
 * plus proche, l'infobulle disait 0h04 d'un lave-vaisselle « lancé à 0h03 » (19/12/2026). */
export function barMinute(value: number): number {
  return Math.floor(value * 60 + 0.01); // marge : 10,0833 h est 10h05, pas 10h04
}

/** Heure fractionnaire : « 14h » pour une heure pile, « 14h35 » sinon. */
export function hour(value: number, language: Language): string {
  // Fin le lendemain (débordement après minuit) : « 1h », pas « 25h ».
  if (value % 1 === 0) return language === "fr" ? `${value % 24}h` : `${value % 24}:00`;
  return clock(value * 60, language);
}

/** Heure ronde d'un choix, d'un axe ou d'une phrase, de 0 à 24 : « 6h » en français, comme le
 * reste de l'écran (« 6 h » se lisait à côté de « 15h », constaté le 02/12/2026) ; « 6:00 »
 * ailleurs, où les listes d'heures de Ma maison gardaient « 6 h » dans un écran en « 6:00 ».
 * Pas de modulo : « 24h » et « 24:00 » finissent une plage ou un axe. */
export function wholeHour(value: number, language: Language): string {
  return language === "fr" ? `${value}h` : `${value}:00`;
}

/** Fin de la tranche d'une heure, pour une infobulle : « 15h » après 14 h, et « 24h » / « 24:00 »
 * après 23 h, comme la fin des axes ; « 23h–0h » se lisait sous un axe fini par « 24h »
 * (constaté le 07/12/2026). */
export function slotEnd(start: number, language: Language): string {
  return start + 1 >= 24 ? wholeHour(24, language) : hour(start + 1, language);
}

/** Durée en minutes : « 1h30 », « 50 min ». */
export function duration(minutes: number, language: Language): string {
  const h = Math.floor(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  if (language === "fr") return h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m} min`;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** Heure d'un instant, à l'heure de la maison, écrite comme la frise : « 13h59 » / « 13:59 ».
 * Le navigateur l'écrivait « 13:59 » en français, à côté de « 14h30 » (constaté le 02/12/2026). */
export function time(iso: string | number | Date, language: Language): string {
  return clock(minuteOfDay(new Date(iso)), language);
}

/** Âge d'un instant : « il y a 12 min », « il y a 3 h », « hier » ; pluriels de la langue. */
export function since(iso: string, language: Language, now: Date = new Date()): string {
  const minutes = Math.round((now.getTime() - new Date(iso).getTime()) / 60_000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 24 * 60) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / (24 * 60)), "day");
}

export function longDate(iso: string, language: Language): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long" });
}

/** Watts → « 48 W » sous 1 kW, « 1,8 kW » au-delà. */
export function power(watts: number): string {
  const value = Math.round(Math.abs(watts));
  return value < 1000 ? `${kwh(value, 0)} W` : `${kwh(value / 1000, 1)} kW`;
}
