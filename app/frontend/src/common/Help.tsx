// Explication secondaire, hors de l'écran tant qu'on ne la demande pas : au survol, au clavier ou
// d'un toucher sur le « i ». Un second toucher, Échap ou un clic ailleurs la referme.
// Avec un contenu (une valeur du tableau), c'est lui le bouton, et la bulle attend un clic : au survol,
// elle cacherait la valeur du dessous à chaque passage.

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useI18n } from "../i18n/I18nProvider";

const EDGE = 8; // px gardés entre la bulle et le bord de l'écran

type HelpProps = { text: string; label?: string } & ({ about: string; children?: undefined } | { about?: undefined; children: ReactNode });

export default function Help({ text, about, label, children }: HelpProps) {
  const { t } = useI18n();
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const [pinned, setPinned] = useState(false); // ouverte d'un clic ou d'un toucher
  const [over, setOver] = useState(false);
  const open = pinned || over;

  // La bulle reste dans l'écran, sous le bouton ou au-dessus quand la place manque.
  useLayoutEffect(() => {
    const [element, from] = [bubble.current, box.current?.getBoundingClientRect()];
    if (!open || !element || !from) return;
    const { width, height } = element.getBoundingClientRect();
    const [wide, high] = [document.documentElement.clientWidth, window.innerHeight];
    const left = Math.max(EDGE, Math.min(from.left, wide - width - EDGE));
    element.style.left = `${left - from.left}px`;
    if (from.bottom + height + EDGE > high && from.top - height > EDGE) element.dataset.above = "";
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setPinned(false);
      setOver(false);
    };
    const away = (event: PointerEvent) => !box.current?.contains(event.target as Node) && close();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation(); // la bulle seule, pas le volet qui la contient
      close();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return (
    <span
      ref={box}
      className="nx-help"
      onPointerEnter={(event) => event.pointerType === "mouse" && about !== undefined && setOver(true)}
      onPointerLeave={(event) => event.pointerType === "mouse" && setOver(false)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setPinned(false)}
    >
      <button
        type="button"
        className="nx-b"
        aria-label={about === undefined ? undefined : t("next.help_about", { what: about })}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned(!pinned)}
      >
        {label && <span>{label}</span>}
        {children ?? (
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.500" />
            <path d="M8 7.300v3.700M8 4.900v.2" />
          </svg>
        )}
      </button>
      {open && (
        <span ref={bubble} id={id} role="tooltip" className="nx-help-text">
          {text}
        </span>
      )}
    </span>
  );
}
