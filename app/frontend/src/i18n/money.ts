// Mise en forme des montants dans la devise de la maison (lot 7.3), par Intl.NumberFormat.

import type { Language } from "./translate";

export interface CurrencyState {
  code: string | null; // réglage ; null : suivre Home Assistant
  home_assistant: string | null;
  effective: string;
  choices: string[];
}

export const DEFAULT_CURRENCY = "EUR";

const WHOLE = new Set(["HUF", "JPY"]); // sans décimales, comme ``currency.py``

const digitsOf = (code: string): number => (WHOLE.has(code) ? 0 : 2);

/** Plus petite unité affichée : le centime, ou 1 pour une devise sans décimales. */
export const unitOf = (code: string = DEFAULT_CURRENCY): number => 10 ** -digitsOf(code);

/** Montant qui se lit « < 0,01 € » (ou « > −0,01 € ») : ni nul, ni chiffré. */
export const tinyAmount = (value: number, code: string = DEFAULT_CURRENCY): boolean => Math.abs(value) >= 1e-9 && Math.abs(value) < unitOf(code) - 1e-9;

/** Vrai signe moins dans toutes les langues : « -0,20 € » se lisait à côté de « − 0,20 € ». */
const typeset = (text: string): string => text.replace("-", "\u2212");

/** Montant dans la langue et la devise : « 1,73 € », « $1.73 », « 1,73 CHF ». La règle de tous les
 * écrans, et celle de ``currency.amount`` : zéro seulement si le montant est nul, « < 0,01 € » sous
 * la plus petite unité, sinon l'arrondi. Un montant inconnu ne passe pas par ici. */
export function formatMoney(language: Language, code: string, value: number, { signed = false }: { signed?: boolean } = {}): string {
  const digits = digitsOf(code);
  const exact = Math.abs(value) < 1e-9 ? 0 : value; // reste d'une soustraction, ou -0
  const tiny = tinyAmount(value, code);
  const text = new Intl.NumberFormat(language, {
    style: "currency",
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
    ...(signed && !tiny && { signDisplay: "exceptZero" }),
  }).format(tiny ? Math.sign(exact) * unitOf(code) : exact);
  return `${tiny ? (exact > 0 ? "<\u00a0" : ">\u00a0") : ""}${typeset(text)}`;
}

/** Prix du kWh : ``digits`` décimales, jusqu'à ``maxDigits``. Un prix n'est pas un montant : un
 * demi-centime par kWh se lit, il ne se dit pas « < 0,01 € ». */
export function formatPrice(language: Language, code: string, value: number, digits = 2, maxDigits = digits): string {
  return typeset(new Intl.NumberFormat(language, { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: maxDigits }).format(value));
}

const ROUND = [0, 2].map((digits) => new Intl.NumberFormat("en", { maximumFractionDigits: digits, useGrouping: false }));

/** Montant tel qu'il s'affiche : même arrondi que ``formatMoney``. */
export const shownAmount = (value: number, code: string = DEFAULT_CURRENCY): number => Number(ROUND[digitsOf(code) ? 1 : 0].format(value));

/** Symbole de la devise dans la langue : « € », « $ », « CHF ». */
export function currencySymbol(language: Language, code: string): string {
  const parts = new Intl.NumberFormat(language, { style: "currency", currency: code }).formatToParts(0);
  return parts.find((part) => part.type === "currency")?.value ?? code;
}
