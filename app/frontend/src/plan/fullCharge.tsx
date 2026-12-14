// Charge complète de la batterie (issue 462) : quand le plan ne l'atteint pas avant son échéance,
// la plage sans décharge qui l'atteint, un jour donné, et son coût ; ou l'avertissement qu'elle est
// impossible d'ici là. WattSlot ne pilote pas la batterie : une recommandation, à régler dans
// l'application de la batterie. Avis en tête de la Semaine, ligne du jour concerné, et tuile
// « Batterie à minuit » de ce jour-là.

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import type { Language } from "../i18n/translate";
import { wholeHour } from "./format";
import type { FullChargeAdvice } from "./types";
import Icon from "../ui/Icon";

/** Jour en long : « mardi 15 ». */
function longDay(iso: string, language: Language): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" });
}

/** Les textes de la recommandation, dans la langue et la devise de la maison. */
// eslint-disable-next-line react-refresh/only-export-components
export function useFullChargeTexts(advice: FullChargeAdvice) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const range =
    advice.from_hour !== null && advice.to_hour !== null
      ? t("plan.full_charge.range", { from: wholeHour(advice.from_hour, language), to: wholeHour(advice.to_hour, language) })
      : "";
  const cost = money(Math.max(0, advice.cost_eur ?? 0), { digits: 2 });
  const due = longDay(advice.due, language);
  // En retard (échéance passée) : cherchée sur toute la semaine, sans date d'échéance à donner.
  const notice =
    advice.status === "variant" && advice.day
      ? t(advice.late ? "plan.full_charge.variant_late" : "plan.full_charge.variant", {
          due,
          day: longDay(advice.day, language),
          range,
          cost,
        })
      : t(advice.late ? "plan.full_charge.impossible_late" : "plan.full_charge.impossible", { due });
  return { range, cost, notice };
}

/** Avis en tête de la Semaine, à côté des avis du calcul. */
export function FullChargeNotice({ advice }: { advice: FullChargeAdvice }) {
  const { t } = useI18n();
  const { notice } = useFullChargeTexts(advice);
  const variant = advice.status === "variant";
  return (
    <ul className="notices" aria-label={t("plan.full_charge.title")}>
      <li className={variant ? "pill" : "pill pill-warning"}>
        <Icon name={variant ? "battery" : "warning"} size={18} /> {notice}
      </li>
    </ul>
  );
}
