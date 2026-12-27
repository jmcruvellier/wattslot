// Quitter un formulaire modifié : enregistrer, quitter sans enregistrer ou rester. Une seule
// garde pour tout ce qui remplace le volet de droite : menu, liens, panneaux, retour du
// navigateur. Recharger ou fermer la page passe par l'avertissement du navigateur.

import { useCallback, useEffect, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import ConfirmDialog from "../ui/ConfirmDialog";
import { canSave, hasUnsaved, saveUnsaved } from "../ui/unsaved";
import { hashOf, type NextRoute } from "./routes";

/** La même page : le formulaire y reste ouvert (« Réglages » montre le contrat). */
export function samePage(a: NextRoute, b: NextRoute): boolean {
  if (a.view === "settings" && b.view === "settings") return (a.page ?? "tariff") === (b.page ?? "tariff");
  return hashOf(a) === hashOf(b);
}

export function useLeave() {
  const { t } = useI18n();
  const [wanted, setWanted] = useState<{ run: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const leave = useCallback((run: () => void) => {
    if (hasUnsaved()) setWanted({ run });
    else run();
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (hasUnsaved()) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const stay = () => setWanted(null);
  const go = () => {
    setWanted(null);
    wanted?.run();
  };
  const save = async () => {
    setBusy(true);
    const saved = await saveUnsaved();
    setBusy(false);
    // Refusé : on reste, l'erreur s'affiche dans le formulaire.
    if (saved) go();
    else stay();
  };
  const dialog = wanted && (
    <ConfirmDialog
      title={t("next.leave.title")}
      onCancel={stay}
      actions={[
        { label: t("next.leave.stay"), onClick: stay, disabled: busy },
        { label: t("next.leave.discard"), onClick: go, tone: "danger", disabled: busy },
        ...(canSave() ? [{ label: t("next.leave.save"), onClick: () => void save(), tone: "primary" as const, disabled: busy }] : []),
      ]}
    >
      <p>{t(canSave() ? "next.leave.text" : "next.leave.text_typed")}</p>
    </ConfirmDialog>
  );
  return { leave, dialog };
}
