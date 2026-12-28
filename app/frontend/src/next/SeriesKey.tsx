import type { CSSProperties, ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import type { Series } from "./series";
import { Plain } from "./ui";

/** Une série dans la légende : un clic la masque, un autre la remontre. Seule dans son graphique
 * (`alone`), elle ne se masque pas. « Mesuré » et « Prévu » n'en sont pas : ce sont deux états des
 * mêmes séries. */
export function SeriesKey({ id, name, series, alone = false, below, style, children }: { id: string; name: string; series: Series; alone?: boolean; below?: boolean; style?: CSSProperties; children: ReactNode }) {
  const { t } = useI18n();
  const more = { style, "data-below": below || undefined };
  if (alone) return <span {...more}>{children}</span>;
  const shown = !series.hidden.has(id);
  return (
    <Plain {...more} className="nx-series" aria-pressed={shown} title={t(shown ? "next.series_hide" : "next.series_show", { name })} onClick={() => series.toggle(id)}>
      {children}
    </Plain>
  );
}
