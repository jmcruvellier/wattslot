// Ce qui n'est pas mesuré, ou seulement en partie, sur les graphiques d'une période.

import { useI18n } from "../i18n/I18nProvider";
import type { Coverage } from "./model";

export function GapKeys({ states }: { states: Set<Coverage> }) {
  const { t } = useI18n();
  return (
    <>
      {states.has("missing") && (
        <span className="nx-key-gap">
          <i />
          {t("next.gap_missing")}
        </span>
      )}
      {states.has("partial") && (
        <span className="nx-key-gap" data-partial>
          <i />
          {t("next.gap_partial")}
        </span>
      )}
    </>
  );
}
