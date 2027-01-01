// Panneau de droite : ce qu'on y ouvre depuis l'écran en cours, sans quitter cet écran. Sur
// téléphone, il prend toute la place et se referme par « Retour ».

import { createContext, useContext, useLayoutEffect, useState } from "react";

import type { DayReport } from "./data";
import type { DeviceTab, NextRoute } from "./routes";

export type Which = "sun" | "home" | "battery" | "grid";

/** ``focus`` : l'uid de la demande à montrer ; ``times`` : ses autres départs ouverts. */
export interface RequestsPanelOf {
  kind: "requests";
  day: string;
  focus?: string | null;
  cycle?: string; // son cycle, si elle n'est plus dans la liste de ce jour
  times?: boolean;
}

/** La demande mise en évidence dans la liste ; ``at`` distingue deux visées de suite. */
export interface RequestsFocus {
  id: string;
  times: boolean;
  at: number;
}

export type Panel =
  | { kind: "energy"; which: Which; tab?: DeviceTab }
  | { kind: "device"; device: string; tab?: DeviceTab | null } // la fiche d'une installation, à côté de l'écran
  | { kind: "run" } // demander un appareil
  | { kind: "edit"; request: number } // modifier une demande
  // Un cycle ou une demande : ``request``, l'uid qui la désigne ; ``times``, ses autres départs ouverts.
  | { kind: "start"; cycle: string; day: string; request?: string | null; times?: boolean }
  | { kind: "hour"; day: string; hour: number } // ce qui s'est passé dans une heure
  | { kind: "why"; day: string } // les raisons du plan d'un jour
  | { kind: "charge"; day: string } // charge complète proposée ou programmée ce jour-là
  | RequestsPanelOf // demandes d'un jour
  // Équipement sans capteur : le déclarer, le modifier, relier un capteur, le supprimer. ``pattern`` :
  // l'habitude proposée dont on part.
  | { kind: "unmetered"; act: "new" | "edit" | "link" | "delete"; id?: string; pattern?: { start: number; end: number; mean_w: number } }
  | { kind: "types"; manual?: true } // types proposés aux appareils ; ``manual`` : les choisir soi-même
  | { kind: "summary"; day: string }; // téléphone : bilan de la journée

export interface PanelState {
  panel: Panel | null;
  open: (panel: Panel | null) => void;
  go: (route: NextRoute) => void;
  navigate: (target: string) => void; // liens écrits pour l'ancien design
  leave: (run: () => void) => void; // après accord, si un formulaire est modifié
}

export const PanelContext = createContext<PanelState>({
  panel: null,
  open: () => undefined,
  go: () => undefined,
  navigate: () => undefined,
  leave: (run) => run(),
});

export const usePanel = (): PanelState => useContext(PanelContext);

/** Détail d'une heure, ouvert d'un clic sur un graphique du jour. */
export function useHourPick(report: DayReport | undefined) {
  const { panel, open } = usePanel();
  const day = report?.day ?? "";
  const known = report?.hours.some((item) => item.consumption_kwh !== null || item.production_kwh !== null) ?? false;
  return {
    onPick: known ? (x: number) => open({ kind: "hour", day, hour: Math.min(23, Math.floor(x)) }) : undefined,
    picked: panel?.kind === "hour" && panel.day === day ? panel.hour : null,
  };
}

/** Un cycle, ouvert de n'importe où : sa demande dans « Demandes » si elle en a une, sinon son détail. */
export function cyclePanel({ cycle, day, request, times }: { cycle: string; day: string; request?: string | null; times?: boolean }): Panel {
  return request ? { kind: "requests", day, focus: request, cycle, times } : { kind: "start", cycle, day, times };
}

const isPhone = () => window.matchMedia?.("(max-width: 899px)").matches ?? false;

/** Là où le volet de droite a déjà un onglet « Demandes » pour ce jour, le panneau s'y lit au lieu
 * de le remplacer : pas de niveau de plus. ``has`` : la demande visée est dans sa liste ; ``show``
 * choisit l'onglet ; ``forget``, quand on en choisit un autre : y revenir ne la vise plus. */
export function useRequestsTab(day: string, has: (id: string) => boolean, show: () => void): { within: boolean; focus: RequestsFocus | null; forget: () => void } {
  const { panel, open } = usePanel();
  const [focus, setFocus] = useState<(RequestsFocus & { day: string }) | null>(null);
  const asked = panel?.kind === "requests" && panel.day === day && !isPhone() && (!panel.focus || has(panel.focus)) ? panel : null;
  const [seen, setSeen] = useState<Panel | null>(null);
  if (asked && asked !== seen) {
    setSeen(asked);
    setFocus(asked.focus ? { id: asked.focus, times: asked.times ?? false, at: (focus?.at ?? 0) + 1, day } : null);
    show();
  }
  useLayoutEffect(() => {
    if (asked) open(null);
  }, [asked, open]);
  return { within: asked !== null, focus: focus?.day === day ? focus : null, forget: () => setFocus(null) };
}
