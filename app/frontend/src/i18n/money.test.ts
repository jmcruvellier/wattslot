import { describe, expect, it } from "vitest";

import { currencySymbol, formatMoney, formatPrice, shownAmount } from "./money";
import amounts from "./amounts.json";
import type { Language } from "./translate";

const normal = (text: string) => text.replace(/\s/g, " ");

describe("formatMoney", () => {
  it("écrit le montant dans la langue et la devise de la maison", () => {
    expect(normal(formatMoney("fr", "EUR", 1.734))).toBe("1,73 €");
    expect(formatMoney("en", "USD", 1.734)).toBe("$1.73");
    expect(normal(formatMoney("de", "CHF", 0.2, { signed: true }))).toBe("+0,20 CHF");
    expect(normal(formatMoney("fr", "JPY", 1234.5))).toBe("1 235 JPY");
    expect(normal(formatPrice("fr", "EUR", 0.25, 2, 3))).toBe("0,25 €");
    expect(normal(formatPrice("fr", "EUR", 0.138252, 2, 3))).toBe("0,138 €");
  });

  it.each([
    [0, "0,00 €"],
    [-0, "0,00 €"],
    [1e-15, "0,00 €"], // reste d'une soustraction
    [0.0004, "< 0,01 €"],
    [0.006, "< 0,01 €"],
    [0.01, "0,01 €"],
    [0.015, "0,02 €"], // comme le serveur
    [-0.004, "> −0,01 €"],
    [-0.2, "−0,20 €"],
  ])("%s s'écrit « %s »", (value, text) => expect(normal(formatMoney("fr", "EUR", value))).toBe(text));

  it("suit la langue et la plus petite unité de la devise", () => {
    expect(normal(formatMoney("en", "USD", 0.004))).toBe("< $0.01");
    expect(normal(formatMoney("fr", "HUF", 12.4))).toBe("12 HUF");
    expect(normal(formatMoney("fr", "HUF", 0.4))).toBe("< 1 HUF");
    expect(normal(formatMoney("fr", "EUR", 0, { signed: true }))).toBe("0,00 €");
    expect(normal(formatMoney("fr", "EUR", 0.004, { signed: true }))).toBe("< 0,01 €");
    expect([shownAmount(12.4, "HUF"), shownAmount(1.005)]).toEqual([12, 1.01]);
  });

  it("un prix n'est pas un montant", () => expect(normal(formatPrice("fr", "EUR", 0.0042, 4))).toBe("0,0042 €"));

  it("écrit les montants de la table partagée avec le serveur", () => {
    // Relue aussi par ``tests/test_amounts.py`` : les textes du serveur suivent l'écran.
    const table = amounts as [Language, string, number, boolean, string][];
    for (const [language, code, value, signed, text] of table) expect(formatMoney(language, code, value, { signed }), `${language} ${code} ${value}`).toBe(text);
  });

  it("donne le symbole de la devise", () => {
    expect(currencySymbol("fr", "EUR")).toBe("€");
    expect(currencySymbol("en", "GBP")).toBe("£");
  });
});
