// Ce que partagent les bulles posées au-dessus d'une rangée basse : la place libre, et leur fermeture.

import { useEffect, useEffectEvent, type RefObject } from "react";

/** Place libre au-dessus, dans ce qui défile ou dans l'écran. */
export function roomAbove(node: HTMLElement): number {
  let pane = node.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  return node.getBoundingClientRect().top - Math.max(0, pane?.getBoundingClientRect().top ?? 0);
}

/** Ferme la bulle ouverte quand la fenêtre change de taille (téléphone tourné : la place lue n'est plus
 * la bonne) et, ouverte au doigt, à un toucher ailleurs. */
export function useTipClosing(frame: RefObject<HTMLElement | null>, { open, touch }: { open: boolean; touch: boolean }, onClose: () => void) {
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    const resized = () => close();
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, [open]);
  useEffect(() => {
    if (!open || !touch) return;
    const away = (event: PointerEvent) => !frame.current?.contains(event.target as Node) && close();
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, touch, frame]);
}
