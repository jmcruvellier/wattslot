// Design de l'interface, choisi dans Réglages › Affichage et gardé sur cet appareil : « classic »
// (celui de la 1.0.4, par défaut) ou « next » (refonte « Synthèse »). Les deux lisent la même API
// et les mêmes réglages : passer de l'un à l'autre ne change aucune donnée.
// `?design=next` dans l'adresse le choisit aussi, pour un lien de test.

export const DESIGNS = ["classic", "next"] as const;
export type Design = (typeof DESIGNS)[number];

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
    return isDesign(stored) ? stored : "classic";
  } catch {
    return "classic";
  }
}

export function storeDesign(design: Design): void {
  try {
    if (design === "classic") window.localStorage.removeItem(DESIGN_STORAGE_KEY);
    else window.localStorage.setItem(DESIGN_STORAGE_KEY, design);
  } catch {
    // Stockage indisponible (navigation privée) : seul `?design=` permet alors de choisir.
  }
}

/** Change de design : la page se recharge, sans le `?design=` qui imposerait l'ancien choix. */
export function switchDesign(design: Design): void {
  storeDesign(design);
  const url = new URL(window.location.href);
  url.searchParams.delete("design");
  window.history.replaceState(null, "", url);
  window.location.reload();
}
