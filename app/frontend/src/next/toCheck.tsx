// Appareil à vérifier : la puissance d'un cycle récent sort de l'habitude, et personne ne l'a encore
// jugée. Compté par la navigation et les onglets, mis en tête et en évidence dans les listes.

import type { DeviceSummary } from "./data";
import { Glyph } from "./icons";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Un écart semblable à un cas déjà jugé normal ne se dit que dans la fiche. */
export const toCheck = (device: Pick<DeviceSummary, "alert">) => Boolean(device.alert && !device.alert.known);

export const checkText = (count: number, t: Translate) => t(count === 1 ? "next.check_count_one" : "next.check_count_other", { count });

export function Unusual({ text }: { text: string }) {
  return (
    <small className="nx-unusual">
      <Glyph name="alert" size={15} />
      {text}
    </small>
  );
}
