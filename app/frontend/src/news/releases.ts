// Nouveautés écrites pour les utilisateurs, version par version, la plus récente en tête : la
// fenêtre « Quoi de neuf ? » et la page Nouveautés les lisent. Les textes sont dans les catalogues,
// sous `news.releases.<key>`. Les notes techniques restent celles de GitHub.
//
// Nouvelle version : ajouter une ligne ici et ses textes. `announce` ouvre la fenêtre au premier
// lancement ; sans lui (corrections mineures), la version n'apparaît que dans la page. Une version
// sans rien pour l'utilisateur n'a pas de ligne.

import { isNewer } from "../nav/updates";
import type { Glyph } from "../next/icons";

export interface NewsRelease {
  version: string;
  key: string;
  date: string | null; // jour de publication ; null tant qu'elle n'est pas publiée
  announce: boolean;
  items: { key: string; icon: Glyph }[]; // `<key>.title` et `<key>.text` ; vide : `summary` seul
  notes: string[]; // lignes rassurantes ou utiles, sous les nouveautés
  action?: string; // texte du bouton principal, sinon « Continuer »
  design?: "next"; // le bouton principal mène à cette interface
}

export const NEWS: readonly NewsRelease[] = [
  { version: "1.1.1", key: "v1_1_1", date: null, announce: false, items: [], notes: [] },
  {
    version: "1.1.0",
    key: "v1_1_0",
    date: "2026-12-29",
    announce: true,
    items: [
      { key: "interface", icon: "screen" },
      { key: "energy", icon: "report" },
      { key: "devices", icon: "washer" },
      { key: "assistant", icon: "sparkles" },
    ],
    notes: ["kept", "former"],
    action: "action",
    design: "next",
  },
  { version: "1.0.4", key: "v1_0_4", date: "2026-12-18", announce: false, items: [], notes: [] },
  { version: "1.0.3", key: "v1_0_3", date: "2026-12-13", announce: false, items: [], notes: [] },
  { version: "1.0.2", key: "v1_0_2", date: "2026-12-11", announce: false, items: [], notes: [] },
  { version: "1.0.1", key: "v1_0_1", date: "2026-12-09", announce: false, items: [], notes: [] },
  { version: "1.0.0", key: "v1_0_0", date: "2026-12-05", announce: false, items: [], notes: [] },
];

export const NEWS_STORAGE_KEY = "wattslot.news";

/** Plus récente version dont les nouveautés ont été montrées dans ce navigateur. */
export function readSeen(): string | null {
  try {
    return window.localStorage.getItem(NEWS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Faux si le navigateur refuse de s'en souvenir. */
export function markSeen(version: string): boolean {
  try {
    window.localStorage.setItem(NEWS_STORAGE_KEY, version);
    return true;
  } catch {
    return false;
  }
}

/** Versions à annoncer : celles venues depuis la dernière montrée ou, dans un navigateur qui n'a
 * rien vu, depuis l'installation. Des versions sautées sont annoncées ensemble. */
export function unseen(current: string, seen: string | null, first: string | null | undefined, all: readonly NewsRelease[] = NEWS): NewsRelease[] {
  const from = seen ?? first ?? null;
  return all.filter((item) => item.announce && !isNewer(item.version, current) && (from === null || isNewer(item.version, from)));
}

/** Versions de la page Nouveautés : jamais une version plus récente que celle qui tourne. */
export function published(current: string | null, all: readonly NewsRelease[] = NEWS): NewsRelease[] {
  return current === null ? [] : all.filter((item) => !isNewer(item.version, current));
}
