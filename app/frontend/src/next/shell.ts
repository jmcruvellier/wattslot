// Ce que l'application sait déjà et que plusieurs écrans montrent : la vue d'aujourd'hui, les
// équipements avec leurs cycles inhabituels, et les points à voir.

import { createContext, useContext } from "react";

import type { DayView } from "../plan/types";
import type { FreshnessRead } from "./freshness";
import type { StatusRead } from "../nav/status";
import type { AlertItem } from "./alerts";
import type { DeviceSummary, Read } from "./data";

export interface Shell {
  today: string;
  view: DayView | undefined; // vue du plan d'aujourd'hui
  viewError: number | null;
  viewLoading: boolean;
  reloadView: () => void;
  devices: Read<DeviceSummary[]>;
  alerts: AlertItem[];
  freshness: FreshnessRead; // l'heure de chaque sorte de données
  status: StatusRead | null;
  readOnly: boolean; // version d'essai (WATTSLOT_READ_ONLY)
}

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (shell === null) throw new Error("ShellContext absent");
  return shell;
}
