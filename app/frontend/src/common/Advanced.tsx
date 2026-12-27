// Réglages progressifs (lot 4.7, point n° 6 de la phase 4) : l'essentiel visible, le reste replié
// sous « Réglages avancés ». Un réglage par défaut est un réglage valable : on peut ne jamais
// déplier. Le bloc s'ouvre de lui-même si un réglage avancé diffère du défaut, pour ne jamais
// cacher une valeur changée.

import { useState, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { useCards } from "../ui/cards";

export default function Advanced({
  modified,
  name,
  folded = false,
  children,
}: {
  modified: boolean;
  name?: string; // ce qu'il contient, dit par le nouveau design (next.advanced)
  folded?: boolean; // reste replié : « modifié » suffit, là où plusieurs blocs se suivent
  children: ReactNode;
}) {
  const { t } = useI18n();
  const cards = useCards();
  const [open, setOpen] = useState(modified && !folded);
  const title = cards && name ? t(`next.advanced.${name}`) + (modified ? ` · ${t("next.advanced.changed")}` : "") : t(modified ? "advanced.modified" : "advanced.title");
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{title}</summary>
      {children}
    </details>
  );
}

// Aide d'une phrase sous un réglage visible.
export function Hint({ text }: { text: string }) {
  return (
    <>
      <br />
      <small>{text}</small>
    </>
  );
}
