// Interface choisie dans Réglages › Affichage et gardée sur cet appareil : « next » (refonte
// « Synthèse », par défaut depuis la 1.1.0) ou « classic » (celle de la 1.0.4, gardée pour un
// temps). Les deux lisent la même API et les mêmes réglages : passer de l'une à l'autre ne change
// aucune donnée. `?design=` dans l'adresse la choisit aussi, pour un lien de dépannage.
//
// Les deux choix sont écrits. Rien d'écrit : aucun choix fait, donc l'interface par défaut ; c'est
// le cas de tous les navigateurs de la 1.0.4.

export const DESIGNS = ["next", "classic"] as const;
export type Design = (typeof DESIGNS)[number];

export const DEFAULT_DESIGN: Design = "next";
export const DESIGN_STORAGE_KEY = "wattslot.design";

function isDesign(value: string | null): value is Design {
  return (DESIGNS as readonly (string | null)[]).includes(value);
}

export function readDesign(search: string = window.location.search): Design {
  const asked = new URLSearchParams(search).get("design");
  if (isDesign(asked)) {
    storeDesign(asked);
    return asked;
  }
  try {
    const stored = window.localStorage.getItem(DESIGN_STORAGE_KEY);
    return isDesign(stored) ? stored : DEFAULT_DESIGN;
  } catch {
    return DEFAULT_DESIGN;
  }
}

/** Faux si le navigateur refuse de garder le choix (navigation privée). */
export function storeDesign(design: Design): boolean {
  try {
    window.localStorage.setItem(DESIGN_STORAGE_KEY, design);
    return true;
  } catch {
    return false;
  }
}

/** Change d'interface : la page se recharge, sans le `?design=` qui imposerait l'ancien choix ;
 * il ne sert que si le navigateur ne garde rien. */
export function switchDesign(design: Design): void {
  const url = new URL(window.location.href);
  if (storeDesign(design)) url.searchParams.delete("design");
  else url.searchParams.set("design", design);
  window.history.replaceState(null, "", url);
  window.location.reload();
}
