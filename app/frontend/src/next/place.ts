// Où l'image de la maison est vraiment dessinée dans le cadre de « Maintenant ». Le ciel, les plantes
// et la piscine s'y calent.

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

import { HEIGHT, WIDTH } from "./roof";

export interface Place {
  left: number;
  top: number;
  zoom: number; // pixels de l'écran pour un pixel de l'image
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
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

/** Pose un élément sur une partie de l'image. ``roofed`` : la maison a changé d'image, sa place est à relire. */
export function useOnHouse<T extends Element>({ x, y, width, height }: Box, roofed: boolean): [RefObject<T | null>, CSSProperties] {
  const own = useRef<T>(null);
  const [style, setStyle] = useState<CSSProperties | null>(null);
  useEffect(() => {
    const frame = own.current?.parentElement;
    const image = frame && houseIn(frame);
    if (!frame || !image || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const place = placeOf(frame, image);
      if (!place) return;
      const { left, top, zoom } = place;
      setStyle({ left: left + x * zoom, top: top + y * zoom, width: width * zoom, height: height * zoom });
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(frame);
    resized.observe(image);
    return () => resized.disconnect();
  }, [roofed, x, y, width, height]);
  return [own, style ?? { visibility: "hidden" }];
}
