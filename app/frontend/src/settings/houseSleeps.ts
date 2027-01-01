// « Éteindre la lumière de la maison » pendant les heures de sommeil, dans le dessin de la maison :
// gardé dans le navigateur, comme le thème ; oui par défaut.

const KEY = "wattslot.house_sleeps";

export function readHouseSleeps(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "false";
  } catch {
    return true;
  }
}

export function storeHouseSleeps(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, "false");
  } catch {
    // Stockage indisponible (navigation privée) : la lumière s'éteint.
  }
}
