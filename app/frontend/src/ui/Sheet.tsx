// Feuille (lot 6b.1) : monte du bas de l'écran sur téléphone, fenêtre centrée sur ordinateur
// (styles.css). Fenêtre modale : le focus y entre à l'ouverture, Tab y reste, Échap ou un clic à
// côté la ferment, et le focus revient à l'élément qui l'a ouverte.

import { useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useI18n } from "../i18n/I18nProvider";
import Icon from "./Icon";
import { SheetSlotContext } from "./sheetSlot";

interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean; // formulaire sur ordinateur : fenêtre plus large
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function Sheet({ open, title, onClose, children, wide = false }: SheetProps) {
  const { t } = useI18n();
  const id = useId();
  const slot = useContext(SheetSlotContext);
  const modal = slot === null;
  const panel = useRef<HTMLDivElement>(null);
  // Dernière fonction de fermeture, sans relancer l'effet (et voler le focus) à chaque rendu.
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    if (!open || !modal) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () => [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    // Premier champ ou bouton après celui de fermeture, sinon la fermeture.
    const [closeButton, first] = focusable();
    (first ?? closeButton)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const [head, tail] = [items[0], items[items.length - 1]];
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus();
    };
  }, [open, modal]);

  if (!open) return null;
  if (slot) {
    // Dans la page : pas de voile ni de focus retenu. Une feuille ouverte depuis celle-ci
    // (confirmation) redevient une fenêtre.
    return createPortal(
      <SheetSlotContext.Provider value={null}>
        <section className="ui-sheet-inline" aria-labelledby={id}>
          <h2 id={id}>{title}</h2>
          {children}
        </section>
      </SheetSlotContext.Provider>,
      slot,
    );
  }
  return createPortal(
    <div className="ui-sheet-backdrop" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={panel} className={wide ? "ui-sheet ui-sheet-wide" : "ui-sheet"} role="dialog" aria-modal="true" aria-labelledby={id}>
        <div className="ui-sheet-header">
          <h2 id={id}>{title}</h2>
          <button type="button" className="ui-icon-button" aria-label={t("ui.close")} onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
