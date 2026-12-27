// Le formulaire où il est posé a-t-il des modifications non enregistrées ? (voir unsaved.ts)

import { useEffect, useRef } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { useCards } from "./cards";
import { register, type SaveForm } from "./unsaved";

/** À poser dans la zone d'enregistrement : déclare le formulaire tant qu'il est modifié, et le dit
 * (nouveau design). `save` nul : une saisie incomplète, seulement à garder ou à quitter. */
export default function Unsaved({ dirty, save, quiet = false }: { dirty: boolean; save: SaveForm | null; quiet?: boolean }) {
  const { t } = useI18n();
  const cards = useCards();
  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    if (!dirty) return;
    return register({
      get save() {
        return latest.current;
      },
    });
  }, [dirty]);
  return cards && dirty && !quiet ? (
    <span className="home-sheet-unsaved" role="status">
      {t("configuration.unsaved")}
    </span>
  ) : null;
}
