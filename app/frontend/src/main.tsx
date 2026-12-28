import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/manrope";
import "./theme/themes.css";
import "./styles.css";

import { CurrencyProvider } from "./i18n/currency";
import { loadHomeTimeZone } from "./i18n/homeTime";
import { I18nProvider } from "./i18n/I18nProvider";
import { readDesign } from "./next/design";
import { detectLanguage, FALLBACK_LANGUAGE, loadCatalog, readStoredLanguage } from "./i18n/translate";

const root = document.getElementById("root");
if (root === null) throw new Error("Élément #root introuvable");

// Textes de la langue de l'interface lus avant le premier affichage ; l'anglais, langue de
// secours, à côté. Un échec n'empêche pas d'afficher (l'anglais, sinon les clés). Le fuseau de
// la maison en même temps : les heures du plan sont les siennes, pas celles du navigateur.
const language = detectLanguage(window.location.search, readStoredLanguage(), navigator.languages ?? []);
void loadCatalog(FALLBACK_LANGUAGE).catch(() => undefined);
await Promise.all([
  loadCatalog(language).catch(() => loadCatalog(FALLBACK_LANGUAGE).catch(() => undefined)),
  loadHomeTimeZone(),
]);

// Seule l'interface choisie est chargée (src/next/design.ts).
const design = readDesign();
document.documentElement.dataset.design = design;
const NextApp = lazy(() => import("./next/NextApp"));
const App = lazy(() => import("./App"));

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <CurrencyProvider>
        {/* Les styles arrivent avec l'interface : le logo se centre ici sans eux. */}
        <Suspense
          fallback={<img src="favicon.svg" alt="WattSlot" width={72} height={72} style={{ position: "fixed", inset: 0, margin: "auto" }} />}
        >
          {design === "next" ? <NextApp /> : <App />}
        </Suspense>
      </CurrencyProvider>
    </I18nProvider>
  </StrictMode>,
);
