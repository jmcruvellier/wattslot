// La maison de « Maintenant » en plein écran : un double clic ou un double tap pour y entrer, le même
// pour en sortir. Les barres du navigateur se cachent aussi quand il le permet ; sinon (certains
// téléphones, le panneau de Home Assistant), la maison remplit la fenêtre de l'application.

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

interface Shown extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
}

interface Root extends HTMLElement {
  webkitRequestFullscreen?: () => void;
}

const DOUBLE_MS = 350;
const NEAR_PX = 30;
const MARK = "nx-full-screen";

const shownFull = () => document.fullscreenElement ?? (document as Shown).webkitFullscreenElement ?? null;

/** Toute la page, et pas la maison seule : les fiches et les questions restent visibles au-dessus. */
async function hideBars(): Promise<boolean> {
  const root = document.documentElement as Root;
  try {
    if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: "hide" });
    else if (root.webkitRequestFullscreen) root.webkitRequestFullscreen();
    else return false;
    return true;
  } catch {
    return false;
  }
}

function showBars() {
  if (!shownFull()) return;
  if (document.exitFullscreen) void document.exitFullscreen().catch(() => undefined);
  else (document as Shown).webkitExitFullscreen?.();
}

const marked = () => (window.history.state as Record<string, unknown> | null)?.[MARK] === true;

/** ``closeSheet`` : ferme la fiche ouverte par-dessus, s'il y en a une ; « Échap » commence par elle. */
export function useFullScreen(closeSheet: (() => void) | null): { full: boolean; onClick: (event: MouseEvent) => void } {
  const [full, setFull] = useState(false);
  const last = useRef<{ at: number; x: number; y: number } | null>(null);
  const sheet = useRef(closeSheet);
  useEffect(() => {
    sheet.current = closeSheet;
  }, [closeSheet]);

  const toggle = useCallback(() => {
    if (!full) {
      // Demandé pendant le geste : après, le navigateur refuse.
      const asked = hideBars();
      setFull(true);
      void asked.then((hidden) => {
        // Sans plein écran du navigateur, « Retour » quitterait la page : il ramène à la taille normale.
        if (!hidden && !marked()) window.history.pushState({ [MARK]: true }, "");
      });
      return;
    }
    setFull(false);
    if (marked()) window.history.back();
  }, [full]);

  useEffect(() => {
    if (!full) return;
    let hidden = shownFull() !== null;
    const changed = () => {
      // Quitté par le navigateur : Échap, ou « Retour » du téléphone.
      if (hidden && !shownFull()) setFull(false);
      hidden = shownFull() !== null;
    };
    const back = () => {
      if (!marked()) setFull(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (sheet.current) sheet.current();
      else {
        setFull(false);
        if (marked()) window.history.back();
      }
    };
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("webkitfullscreenchange", changed);
    window.addEventListener("popstate", back);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("webkitfullscreenchange", changed);
      window.removeEventListener("popstate", back);
      window.removeEventListener("keydown", key);
      showBars(); // aussi quand une fiche mène à un autre écran
    };
  }, [full]);

  const onClick = useCallback(
    (event: MouseEvent) => {
      // Les mesures, les panneaux et la piscine gardent leur clic, sans attendre un second.
      if ((event.target as Element).closest("button, a, [role='button']")) {
        last.current = null;
        return;
      }
      const before = last.current;
      const now = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      // ``detail`` suit la vitesse de double clic choisie dans le système ; au doigt, il reste à 1.
      const near = before !== null && Math.hypot(now.x - before.x, now.y - before.y) <= NEAR_PX;
      const twice = near && (event.detail === 2 || now.at - before.at <= DOUBLE_MS);
      last.current = twice ? null : now;
      if (twice) toggle();
    },
    [toggle],
  );
  return { full, onClick };
}
