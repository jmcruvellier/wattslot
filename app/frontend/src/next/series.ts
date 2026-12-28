// Séries masquées depuis la légende d'un graphique : un choix de lecture, oublié en le quittant.
// Les données, les totaux et les tableaux ne changent pas.

import { useState } from "react";

export interface Series {
  hidden: ReadonlySet<string>;
  toggle: (key: string) => void;
}

export function useSeries(): Series {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setHidden((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  return { hidden, toggle };
}
