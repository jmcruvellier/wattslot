import { afterEach, describe, expect, it } from "vitest";

import { DESIGN_STORAGE_KEY, readDesign, storeDesign } from "./design";
import { hashOf, parseNext, resolveNext, SETTINGS_PAGES, type NextRoute } from "./routes";

describe("adresses du nouveau design", () => {
  const routes: NextRoute[] = [
    { view: "now" },
    { view: "day", date: null },
    { view: "day", date: "2026-06-10" },
    { view: "week" },
    { view: "report", period: "month", start: "2026-06-01" },
    { view: "devices", device: "a/b", tab: "cycles" },
    ...SETTINGS_PAGES.map((page): NextRoute => ({ view: "settings", page })),
  ];

  it.each(routes)("$view aller et retour", (route) => {
    expect(parseNext(hashOf(route))).toEqual(route);
  });

  it("les adresses de l'ancien design mènent à leur nouvelle place", () => {
    expect(parseNext("#/curves")).toEqual({ view: "day", date: null });
    expect(parseNext("#/assistant")).toEqual({ view: "settings", page: "assistant" });
    expect(parseNext("#/n-importe-quoi")).toBeNull();
    expect(resolveNext("home#tariff")?.route).toEqual({ view: "settings", page: "tariff" });
  });
});

describe("choix du design", () => {
  afterEach(() => window.localStorage.clear());

  it("l'ancien par défaut, le nouveau une fois choisi", () => {
    expect(readDesign("")).toBe("classic");
    storeDesign("next");
    expect(readDesign("")).toBe("next");
    storeDesign("classic");
    expect(window.localStorage.getItem(DESIGN_STORAGE_KEY)).toBeNull();
  });

  it("l'adresse choisit et le choix est gardé ; une valeur inconnue est ignorée", () => {
    expect(readDesign("?design=next")).toBe("next");
    expect(readDesign("?design=autre")).toBe("next");
  });
});
