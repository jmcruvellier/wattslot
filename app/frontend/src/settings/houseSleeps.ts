// « Éteindre la maison en plein écran » pendant les heures de sommeil : gardé dans le navigateur,
// comme le thème ; non par défaut.

const KEY = "wattslot.house_sleeps";

export function readHouseSleeps(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
}

export function storeHouseSleeps(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(KEY, "true");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Stockage indisponible (navigation privée) : la maison reste allumée.
  }
}
