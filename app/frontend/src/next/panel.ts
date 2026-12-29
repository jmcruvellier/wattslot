// Panneau de droite : ce qu'on y ouvre depuis l'écran en cours, sans quitter cet écran. Sur
// téléphone, il prend toute la place et se referme par « Retour ».

import { createContext, useContext } from "react";

import type { DayReport } from "./data";
import type { NextRoute } from "./routes";

export type Which = "sun" | "home" | "battery" | "grid";

export type Panel =
  | { kind: "energy"; which: Which }
  | { kind: "run" } // demander un appareil
  | { kind: "edit"; request: number } // modifier une demande
  // Un cycle ou une demande : ``request``, l'uid qui la désigne ; ``times``, ses autres départs ouverts ;
  // ``back``, le panneau où « Retour » ramène.
  | { kind: "start"; cycle: string; day: string; request?: string | null; times?: boolean; back?: Panel }
  | { kind: "hour"; day: string; hour: number } // ce qui s'est passé dans une heure
  | { kind: "why"; day: string } // les raisons du plan d'un jour
  | { kind: "charge"; day: string } // charge complète proposée ou programmée ce jour-là
  | { kind: "requests"; day: string } // demandes d'un jour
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
