// Question avant une action qui ferait perdre quelque chose. Fenêtre native : le focus y reste,
// Échap répond comme « Rester » ou « Annuler », puis le focus revient où il était.

import { useEffect, useId, useRef, type ReactNode } from "react";

export interface DialogAction {
  label: string;
  onClick: () => void;
  tone?: "primary" | "danger";
  disabled?: boolean;
}

export default function ConfirmDialog({ title, children, actions, onCancel }: { title: string; children: ReactNode; actions: DialogAction[]; onCancel: () => void }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const shown = dialog.current;
    if (!shown || shown.open) return;
    const opener = document.activeElement;
    if (typeof shown.showModal === "function") shown.showModal();
    else shown.setAttribute("open", "");
    return () => {
      if (typeof shown.close === "function") shown.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="confirm-dialog"
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id={id}>{title}</h2>
      <div>{children}</div>
      <div className="confirm-dialog-actions">
        {actions.map((action) => (
          <button key={action.label} type="button" data-tone={action.tone} disabled={action.disabled} onClick={action.onClick}>
            {action.label}
          </button>
        ))}
      </div>
    </dialog>
  );
}
