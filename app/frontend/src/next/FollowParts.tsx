// Titre et légende des graphiques de Suivi.

import { useI18n } from "../i18n/I18nProvider";
import { LEVEL_COLOR } from "./criteriaOf";
import { LEVELS } from "./followDays";

export function ChartHead({ title, span }: { title: string; span: string }) {
  return (
    <header className="nx-follow-head">
      <h3>{title}</h3>
      <small>{span}</small>
    </header>
  );
}

export function LevelKeys() {
  const { t } = useI18n();
  return (
    <div className="nx-keys">
      {LEVELS.map((level) => (
        <span key={level}>
          <i style={{ background: LEVEL_COLOR[level] }} />
          {t(`next.precision_level.${level}`)}
        </span>
      ))}
      <span className="nx-key-gap">
        <i />
        {t("next.follow.unjudged")}
      </span>
    </div>
  );
}
