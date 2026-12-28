import type { ReactNode } from "react";

import { useNow, type LiveNow } from "./instant";

/** Ce qui montre le moment, redessiné seul toutes les dix secondes : ni les graphiques ni les
 * listes autour. */
export function WithNow({ children }: { children: (now: LiveNow | null) => ReactNode }) {
  return children(useNow().now);
}
