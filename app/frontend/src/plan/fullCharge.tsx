// Charge complète de la batterie (issue 462) : quand le plan ne l'atteint pas avant son échéance,
// les options qui l'atteignent, chacune avec son jour et son coût : pas de décharge le matin,
// charge depuis le réseau la nuit (si le réglage de la batterie le permet), ou attendre ; ou
// l'avertissement qu'elle est impossible d'ici là. WattSlot ne pilote pas la batterie : des
// recommandations, à régler dans l'application de la batterie, et l'utilisateur choisit. Avis en
// tête de la Semaine, ligne des jours concernés, et tuile « Batterie à minuit » de ces jours-là.

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import type { Language } from "../i18n/translate";
import { wholeHour } from "./format";
import type { FullChargeAdvice, FullChargeOption } from "./types";
import Icon from "../ui/Icon";

/** Jour en long : « mardi 15 ». */
function longDay(iso: string, language: Language): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" });
}

/** Les options qui changent quelque chose à la batterie (pas « attendre »). */
// eslint-disable-next-line react-refresh/only-export-components
export function actions(advice: FullChargeAdvice | null | undefined): FullChargeOption[] {
  return (advice?.options ?? []).filter((option) => option.kind !== "wait");
}

/** Les textes d'une option, dans la langue et la devise de la maison. */
// eslint-disable-next-line react-refresh/only-export-components
export function useOptionTexts() {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  return (option: FullChargeOption) => {
    const hours =
      option.from_hour !== null && option.to_hour !== null
        ? { from: wholeHour(option.from_hour, language), to: wholeHour(option.to_hour, language) }
        : { from: "", to: "" };
    const range = t(option.kind === "grid" ? "plan.full_charge.range_grid" : "plan.full_charge.range", hours);
    const cost = money(Math.max(0, option.cost_eur ?? 0), { digits: 2 });
    const day = option.day ? longDay(option.day, language) : "";
    let line = t("plan.full_charge.option", { day, range, cost });
    if (option.kind === "wait") {
      line = option.day ? t("plan.full_charge.wait_day", { day }) : t("plan.full_charge.wait_none");
    }
    return { range, cost, day, line };
  };
}

/** Avis en tête de la Semaine : une option en une phrase, plusieurs en liste au choix. */
export function FullChargeNotice({ advice }: { advice: FullChargeAdvice }) {
  const { language, t } = useI18n();
  const texts = useOptionTexts();
  const options = advice.options ?? [];
  const due = longDay(advice.due, language);
  const late = advice.late === true;
  if (advice.status === "variant" && options.length === 0) return null; // ancien format
  let body;
  if (advice.status !== "variant") {
    body = t(late ? "plan.full_charge.impossible_late" : "plan.full_charge.impossible", { due });
  } else if (options.length === 1) {
    const { range, cost, day } = texts(options[0]);
    const key = options[0].kind === "grid" ? "variant_grid" : "variant";
    body = t(`plan.full_charge.${key}${late ? "_late" : ""}`, { due, day, range, cost });
  } else {
    body = (
      <>
        {t(late ? "plan.full_charge.choice_late" : "plan.full_charge.choice", { due })}
        <ul>
          {options.map((option, index) => (
            <li key={`${option.kind}-${index}`}>{texts(option).line}</li>
          ))}
        </ul>
      </>
    );
  }
  const variant = advice.status === "variant";
  return (
    <ul className="notices" aria-label={t("plan.full_charge.title")}>
      <li className={variant ? "pill full-charge-notice" : "pill pill-warning"}>
        <Icon name={variant ? "battery" : "warning"} size={18} /> <span>{body}</span>
      </li>
    </ul>
  );
}
