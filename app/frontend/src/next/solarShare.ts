// Part d'une énergie venue du soleil. Avec une batterie, elle s'appelle « autonomie », comme au
// bilan, et se partage entre le soleil direct et celui que la batterie a gardé.

import type { useI18n } from "../i18n/I18nProvider";
import { sharePart, shareText } from "../plan/format";

const TRACE = 0.1; // « < 1 % » : une part réelle ne s'écrit pas « 0 % »

type Translate = ReturnType<typeof useI18n>["t"];

/** Les deux parts, prêtes à lire ; ``null`` : rien à en dire. Les entiers affichés font le total. */
export function sourcesOf(solar?: number | null, battery?: number | null): { direct: string | null; stored: string | null } {
  if (solar == null || battery == null) return { direct: null, stored: null };
  const direct = Math.max(0, solar - battery);
  const whole = direct >= 0.5 && battery >= 0.5 && solar < 99.5;
  return {
    direct: direct > 0.05 ? shareText(whole ? Math.round(solar) - Math.round(battery) || TRACE : direct) : null,
    stored: battery > 0.05 ? shareText(battery) : null,
  };
}

/** Sur une ligne, le total seul : « 83 % d'autonomie », ou « 83 % solaire » sans batterie. */
export const solarText = (solar: number | null, battery: boolean, t: Translate) => t(battery ? "next.autonomy_share" : "next.solar_share", { percent: sharePart(solar) });
