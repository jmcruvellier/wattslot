// La place des batteries sur la façade, en pixels de l'image de la maison : toutes de la même taille,
// quel que soit leur nombre, de part et d'autre de la porte.

import type { Box } from "./place";

/** La façade, de la baie au coin : tout ce qui suit y tient. */
export const WALL: Box = { x: 490, y: 330, width: 460, height: 270 };
/** Au-delà, l'angle « Batterie » dit combien il y en a et sa fiche les montre toutes. */
export const SHOWN = 4;

const SIZE = { width: 50, height: 84 };
const STEP = 88; // deux boîtiers l'un au-dessus de l'autre
// Milieu de chaque pan de mur ; celui de droite un peu plus haut, comme les lignes de la façade. Au-dessus des lavandes.
const LEFT = { x: 621, y: 465 };
const RIGHT = { x: 823, y: 458 };

/** Un boîtier par batterie : deux à gauche de la porte, les suivants à droite. */
export function boxesOf(count: number): Box[] {
  const shown = Math.min(count, SHOWN);
  const column = ({ x, y }: typeof LEFT, many: number): Box[] =>
    Array.from({ length: many }, (_, index) => ({ ...SIZE, x: x - SIZE.width / 2, y: y - SIZE.height / 2 + (index - (many - 1) / 2) * STEP }));
  return [...column(LEFT, Math.min(shown, 2)), ...column(RIGHT, Math.max(0, shown - 2))];
}

/** La fenêtre de la jauge dans son boîtier. */
export const gaugeOf = ({ x, y, width, height }: Box): Box => ({ x: x + 6, y: y + 7, width: width - 12, height: height - 14 });

/** La couleur d'une charge, aux seuils de Home Assistant : rouge jusqu'à 20 %, verte dès 70 %. Jugée sur
 * le nombre écrit : « 20 % » est toujours rouge. */
export function chargeOf(level: number): "low" | "medium" | "high" {
  const written = Math.round(level);
  return written >= 70 ? "high" : written > 20 ? "medium" : "low";
}

const LEAST = 5; // environ un pixel sur un petit téléphone : presque vide se distingue de vide

/** La hauteur dessinée d'une charge, dans une jauge de cette hauteur. */
export const fillOf = (level: number, height: number): number => (level <= 0 ? 0 : Math.max(LEAST, (height * Math.min(100, level)) / 100));

/** Ce qui se touche au doigt, plus grand que les boîtiers : 44 px même sur un petit téléphone. */
export function touchOf(count: number): Box {
  const right = count > 2 ? 940 : 741;
  return { x: 501, y: 335, width: right - 501, height: 260 };
}
