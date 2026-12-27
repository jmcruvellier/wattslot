// Emplacement d'une feuille dans la page : le nouveau design ouvre les éditeurs dans son panneau
// de droite au lieu d'une fenêtre. Sans emplacement (ancien design), la feuille reste une fenêtre.

import { createContext } from "react";

export const SheetSlotContext = createContext<HTMLElement | null>(null);
