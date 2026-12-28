import type { CSSProperties, ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import type { Series } from "./series";
import { Plain } from "./ui";

/** Une série dans la légende : un clic la masque, un autre la remontre. Seule dans son graphique
 * (`alone`), elle ne se masque pas. « Mesuré » et « Prévu » n'en sont pas : ce sont deux états des
 * mêmes séries : une telle entrée (`state`) explique sans commander, et s'estompe avec sa série. */
export function SeriesKey({ id, name, series, alone = false, state = false, below, style, children }: { id: string; name: string; series: Series; alone?: boolean; state?: boolean; below?: boolean; style?: CSSProperties; children: ReactNode }) {
  const { t } = useI18n();
  const more = { style, "data-below": below || undefined };
  const shown = !series.hidden.has(id);
  if (alone || state) return <span {...more} data-off={!shown || undefined}>{children}</span>;
  return (
    <Plain {...more} className="nx-series" aria-pressed={shown} title={t(shown ? "next.series_hide" : "next.series_show", { name })} onClick={() => series.toggle(id)}>
      {children}
    </Plain>
  );
}
