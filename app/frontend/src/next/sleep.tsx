// La maison en plein écran s'éteint pendant les heures de sommeil (note 44, 01/01/2027) : écran
// noir, plus rien de dessiné ni de relu. Un toucher ou une touche la rallume une minute. Au choix
// de chaque appareil : utile à un écran toujours allumé, pas à un ordinateur.

import { useCallback, useEffect, useRef, useState } from "react";

import { minuteOfDay } from "../i18n/homeTime";
import { useI18n } from "../i18n/I18nProvider";
import type { QuietHours, SleepHours } from "../settings/NotificationSettings";
import { readHouseSleeps } from "../settings/houseSleeps";
import { useApi } from "./data";
import { restProgress } from "../plan/recalculation";
import { restInstant } from "./instant";

const LIT_MS = 60_000; // allumée après le dernier geste
const CHECK_MS = 5_000;
const REREAD_MS = 5 * 60_000;
/** Une fois rallumée, le reste du geste (second toucher) n'atteint pas encore la maison. */
const SHIELD_MS = 600;
const GESTURES = ["pointerdown", "pointermove", "wheel", "keydown"] as const;

const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** ``minute`` du jour dans [début, fin[, qui passe minuit si la fin précède le début. */
export function inHours({ start, end }: QuietHours, minute: number): boolean {
  const [from, to] = [minuteOf(start), minuteOf(end)];
  return from <= to ? from <= minute && minute < to : minute >= from || minute < to;
}

export type Dark = "lit" | "asleep" | "waking";

/** ``full`` : en plein écran, seul cas où elle s'éteint. */
export function useHouseSleep(full: boolean): { dark: Dark; wake: () => void } {
  const [dark, setDark] = useState<Dark>("lit");
  const chosen = full && readHouseSleeps();
  // Serveur injoignable : les dernières heures lues valent encore.
  const { data: sleep } = useApi<SleepHours>(chosen ? "api/settings/sleep" : null, REREAD_MS);
  // Les heures et non la réponse : relue à l'identique, elle ne rallume pas la maison.
  const start = chosen && sleep?.enabled ? sleep.start : null;
  const end = sleep?.end ?? "";
  const touched = useRef(0);

  // Dès l'entrée en plein écran : elle vient d'un geste, comme ceux d'avant l'heure.
  useEffect(() => {
    if (!chosen) return;
    const note = () => {
      touched.current = Date.now();
    };
    note();
    for (const name of GESTURES) window.addEventListener(name, note, { capture: true, passive: true });
    return () => {
      for (const name of GESTURES) window.removeEventListener(name, note, { capture: true });
    };
  }, [chosen]);

  useEffect(() => {
    if (start === null) return;
    const check = () => {
      const night = inHours({ start, end }, minuteOfDay());
      // La souris qui frôle la table ne la rallume pas : seulement un toucher ou une touche.
      setDark((now) => (!night ? "lit" : now === "lit" && Date.now() - touched.current >= LIT_MS ? "asleep" : now));
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check); // tablette réveillée : sans attendre
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      setDark("lit"); // plein écran quitté, ou réglage changé
    };
  }, [start, end]);

  useEffect(() => {
    if (dark !== "waking") return;
    const timer = window.setTimeout(() => setDark((now) => (now === "waking" ? "lit" : now)), SHIELD_MS);
    return () => window.clearTimeout(timer);
  }, [dark]);

  const resting = dark === "asleep";
  useEffect(() => {
    if (!resting) return;
    restInstant(true);
    restProgress(true);
    return () => {
      restInstant(false);
      restProgress(false);
    };
  }, [resting]);

  const wake = useCallback(() => {
    touched.current = Date.now();
    setDark((now) => (now === "asleep" ? "waking" : now));
  }, []);
  return { dark, wake };
}

/** L'écran noir : au-dessus de tout, fiches et questions comprises, qu'on retrouve au réveil. */
export function DarkScreen({ dark, wake }: { dark: Exclude<Dark, "lit">; wake: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const shown = dialog.current;
    if (!shown) return;
    if (typeof shown.showModal === "function") shown.showModal();
    else shown.setAttribute("open", "");
    return () => shown.close?.();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="nx-dark"
      data-waking={dark === "waking" || undefined}
      onPointerUp={wake} // un appui long ou un glissé ne donnent pas de clic
      onClick={(event) => {
        event.stopPropagation();
        wake();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (["Enter", " ", "Escape"].includes(event.key)) event.preventDefault();
        wake();
      }}
      onCancel={(event) => {
        event.preventDefault();
        wake();
      }}
    >
      <button type="button" aria-label={t("next.wake_house")} />
    </dialog>
  );
}
