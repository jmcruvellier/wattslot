// Présentation du nouveau design pour les éditeurs partagés : les choix en cartes au lieu de
// listes, les aperçus et les barres. Fausse par défaut : l'ancien design ne change pas.

import { createContext, useContext } from "react";

export const CardsContext = createContext(false);
export const useCards = (): boolean => useContext(CardsContext);
