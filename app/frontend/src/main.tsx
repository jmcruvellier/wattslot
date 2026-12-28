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

// Seule l'interface choisie est chargée (src/next/design.ts), pendant que les textes et le fuseau
// arrivent : l'un après l'autre, chaque fichier attendait le précédent.
const design = readDesign();
document.documentElement.dataset.design = design;
const loaded = design === "next" ? import("./next/NextApp") : import("./App");
loaded.catch(() => undefined); // l'échec est dit à l'affichage

// Textes de la langue de l'interface lus avant le premier affichage. Un échec n'empêche pas
// d'afficher (l'anglais, sinon les clés) ; sinon l'anglais n'est pas chargé : tous les catalogues
// ont les mêmes clés (translate.test.ts). Le fuseau de la maison en même temps : les heures du plan sont les siennes, pas celles du navigateur.
const language = detectLanguage(window.location.search, readStoredLanguage(), navigator.languages ?? []);
await Promise.all([
  loadCatalog(language).catch(() => loadCatalog(FALLBACK_LANGUAGE).catch(() => undefined)),
  loadHomeTimeZone(),
]);

const App = lazy(() => loaded);

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <CurrencyProvider>
        {/* Les styles arrivent avec l'interface : le logo se centre ici sans eux. */}
        <Suspense
          fallback={<img src="favicon.svg" alt="WattSlot" width={72} height={72} style={{ position: "fixed", inset: 0, margin: "auto" }} />}
        >
          <App />
        </Suspense>
      </CurrencyProvider>
    </I18nProvider>
  </StrictMode>,
);
