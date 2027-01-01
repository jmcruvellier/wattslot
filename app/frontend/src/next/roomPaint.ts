// Le dessin de la pièce derrière la baie vitrée (HouseRoom.tsx), dans le repère de l'image de la
// maison. Comme celles du ciel, ses couleurs sont celles d'une image : elles ne viennent pas du thème.

import behind from "./assets/house-behind.webp";
import plants from "./assets/house-plants.webp";
import { PLANTS } from "./wind";

export const BAY = { x: 318, y: 372, width: 268, height: 224 };
const PANES = "M322 378L446 377V586L322 588zM458 376H580V586L458 588z";

/** Un point de la pièce, lumière éteinte : sombre, peu coloré, à peine bleui par la vitre. */
export function unlit(red: number, green: number, blue: number): [number, number, number] {
  const grey = 0.213 * red + 0.715 * green + 0.072 * blue;
  const dim = (value: number, glass: number) => Math.round((grey + (value - grey) * 0.4) * 0.38 + glass);
  return [dim(red, 37), dim(green, 50), dim(blue, 64)];
}

const pictures = new Map<string, Promise<HTMLImageElement | null>>();

/** Une image lue une fois ; manquée, elle sera redemandée à la prochaine occasion. */
function picture(source: string): Promise<HTMLImageElement | null> {
  let found = pictures.get(source);
  if (!found) {
    found = new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => {
        pictures.delete(source);
        resolve(null);
      };
      image.src = source;
    });
    pictures.set(source, found);
  }
  return found;
}

export interface RoomPictures {
  room: HTMLImageElement;
  before: HTMLImageElement | null; // les plantes de l'image ; null : elles bougent, dessinées à part
}

/** ``null`` : une image manque, celle de la maison reste telle quelle. */
export async function roomPictures(windy: boolean): Promise<RoomPictures | null> {
  const [room, before] = await Promise.all([picture(behind), windy ? null : picture(plants)]);
  return room && (windy || before) ? { room, before } : null;
}

const put = (context: CanvasRenderingContext2D, image: HTMLImageElement) => context.drawImage(image, PLANTS.x, PLANTS.y, PLANTS.width, PLANTS.height);
const fill = (context: CanvasRenderingContext2D, colour: string | CanvasGradient) => {
  context.fillStyle = colour;
  context.fillRect(BAY.x, BAY.y, BAY.width, BAY.height);
};

function onBay(canvas: HTMLCanvasElement | null, draw: (context: CanvasRenderingContext2D) => void) {
  const context = canvas?.getContext("2d");
  if (!context) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, BAY.width, BAY.height);
  context.translate(-BAY.x, -BAY.y);
  context.save();
  context.clip(new Path2D(PANES));
  draw(context);
  context.restore();
}

/** Ce que la lumière du soir ajoute à la pièce. */
export function paintWarm(canvas: HTMLCanvasElement | null, { room, before }: RoomPictures): void {
  onBay(canvas, (context) => {
    put(context, room);
    context.globalCompositeOperation = "multiply";
    fill(context, "#ffd08a");
    context.globalCompositeOperation = "lighter";
    fill(context, "rgb(40 22 4)");
    if (!before) return;
    context.globalCompositeOperation = "destination-out";
    put(context, before);
    // Entre les brins de lavande, la lumière faisait des taches : elle y faiblit peu à peu.
    const low = context.createRadialGradient(345, 596, 30, 345, 596, 72);
    low.addColorStop(0, "rgb(0 0 0)");
    low.addColorStop(1, "rgb(0 0 0 / 0)");
    fill(context, low);
  });
}

/** La pièce éteinte, à la place de celle de l'image. */
export function paintUnlit(canvas: HTMLCanvasElement | null, { room, before }: RoomPictures): void {
  onBay(canvas, (context) => {
    put(context, room);
    const seen = context.getImageData(0, 0, BAY.width, BAY.height);
    for (let at = 0; at < seen.data.length; at += 4) seen.data.set(unlit(seen.data[at], seen.data[at + 1], seen.data[at + 2]), at);
    context.putImageData(seen, 0, 0);
    // Un reflet du ciel en travers des vitres : sans lui, elles paraissent peintes.
    const shine = context.createLinearGradient(BAY.x, BAY.y, BAY.x + BAY.width, BAY.y + BAY.height);
    for (const [stop, alpha] of [[0, 0.27], [0.35, 0.05], [0.5, 0.15], [0.62, 0]]) shine.addColorStop(stop, `rgb(225 240 255 / ${alpha})`);
    fill(context, shine);
    if (before) put(context, before);
  });
}
