// L'appareil demande-t-il moins de mouvement ?

import { useSyncExternalStore } from "react";

const query = () => window.matchMedia?.("(prefers-reduced-motion: reduce)");

function watch(change: () => void): () => void {
  const asked = query();
  asked?.addEventListener?.("change", change);
  return () => asked?.removeEventListener?.("change", change);
}

export const useStill = (): boolean => useSyncExternalStore(watch, () => query()?.matches ?? false);
