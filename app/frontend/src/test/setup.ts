import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import { loadCatalog } from "../i18n/translate";
import { forgetPlanViews } from "../plan/planView";

// Catalogues chargés à la demande dans l'application : le français et l'anglais, langues des
// tests, prêts avant le premier rendu.
await Promise.all([loadCatalog("fr"), loadCatalog("en")]);

// jsdom 31.2 fournit window.matchMedia, pour une fenêtre de 1 024 px : tous les tests se seraient
// crus sur grand écran (sections du plan dépliées d'office, voir plan/wideScreen.ts). Les tests
// partent sans matchMedia, comme avant ; ceux qui en ont besoin la simulent (vi.stubGlobal).
Object.defineProperty(window, "matchMedia", { value: undefined, configurable: true, writable: true });

// Sans les globales de Vitest, Testing Library ne démonte pas les rendus entre deux tests.
afterEach(() => {
  cleanup();
  // Vues du plan gardées en mémoire (planView) : chaque test part sans.
  forgetPlanViews();
});
