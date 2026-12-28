// État de l'application pour la pastille (lot 6b.2) : le problème le plus grave du diagnostic
// (/api/diagnostic/problems, lot 4.8), relu toutes les 5 minutes, à chaque changement d'écran et
// après un calcul (`refreshStatus`). « À surveiller » ne change pas la pastille de
// l'ancienne interface (le nouveau design compte ces problèmes sur Réglages) ; sans réponse du
// serveur, elle ne s'affiche pas. Avant le premier plan, les étapes de la mise en route ne
// bloquent rien : « Mise en route », sans rouge.

import { useEffect, useState } from "react";

import { getJson } from "../api";
import type { Problem } from "../diagnostic/ProblemsSection";

export type StatusLevel = "ok" | "setup" | "degraded" | "blocking";

export const STATUS_REFRESH_MS = 5 * 60 * 1000;
const STATUS_EVENT = "wattslot:status";

/** Relit la pastille tout de suite (après un calcul, par exemple). */
export function refreshStatus() {
  window.dispatchEvent(new Event(STATUS_EVENT));
}

export function statusLevel(problems: Problem[]): StatusLevel {
  const blocking = problems.filter((problem) => problem.severity === "blocking");
  if (blocking.length > 0) return blocking.every((problem) => problem.setup) ? "setup" : "blocking";
  if (problems.some((problem) => problem.severity === "degraded")) return "degraded";
  return "ok";
}

export interface StatusRead {
  level: StatusLevel;
  problems: Problem[]; // tous, « à surveiller » compris : le menu en dit autant que la fiche
}

/** Problèmes à compter sur l'entrée Réglages du nouveau design : tous, « à surveiller » compris
 * (un disque qui se remplit se dit avant de bloquer) ; les étapes de la mise en route n'en sont pas. */
export function toLookAt(status: StatusRead | null): Problem[] {
  return status?.problems.filter((problem) => !problem.setup) ?? [];
}

/** « Tout fonctionne », ou le nombre de problèmes. */
export function problemsText(problems: Problem[], t: (key: string, params?: Record<string, string | number>) => string): string {
  if (problems.length === 0) return t("nav.status_ok");
  return t(problems.length === 1 ? "problems.count_one" : "problems.count_other", { count: problems.length });
}

export function useStatusLevel(): StatusLevel | null {
  return useStatus()?.level ?? null;
}

export function useStatus(): StatusRead | null {
  const [found, setFound] = useState<StatusRead | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    // Lectures numérotées : en navigation rapide, une réponse ancienne arrivée après une plus
    // récente ne remplace pas la pastille.
    let latest = 0;
    const read = () => {
      const mine = ++latest;
      return getJson<Problem[]>("api/diagnostic/problems", controller.signal)
        .then((problems) => {
          if (mine === latest) setFound({ level: statusLevel(problems), problems });
        })
        .catch(() => {
          if (!controller.signal.aborted && mine === latest) setFound(null);
        });
    };
    void read();
    const timer = window.setInterval(() => void read(), STATUS_REFRESH_MS);
    const now = () => void read();
    window.addEventListener("hashchange", now);
    window.addEventListener(STATUS_EVENT, now);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("hashchange", now);
      window.removeEventListener(STATUS_EVENT, now);
    };
  }, []);
  return found;
}
