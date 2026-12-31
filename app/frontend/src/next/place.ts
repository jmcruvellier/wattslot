// Où l'image de la maison est vraiment dessinée dans le cadre de « Maintenant ». Le ciel et la piscine
// s'y calent.

import { HEIGHT, WIDTH } from "./roof";

export interface Place {
  left: number;
  top: number;
  zoom: number; // pixels de l'écran pour un pixel de l'image
}

export const houseIn = (frame: Element): Element | null => frame.querySelector(":scope > :is(img, .nx-roofed)");

/** L'image est contenue dans sa place, sans la remplir, et posée en bas ; ``null`` : rien d'affiché. */
export function placeOf(frame: Element, house: Element): Place | null {
  const [around, box] = [frame.getBoundingClientRect(), house.getBoundingClientRect()];
  if (!around.width || !box.width) return null;
  const width = Math.min(box.width, (box.height * WIDTH) / HEIGHT);
  return {
    left: box.left - around.left + (box.width - width) / 2,
    top: box.top - around.top + box.height - (width * HEIGHT) / WIDTH,
    zoom: width / WIDTH,
  };
}
