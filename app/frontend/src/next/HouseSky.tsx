// Le ciel derrière la maison, et la pluie, la neige, le brouillard ou les feuilles devant elle :
// deux toiles, fondues avant les quatre mesures (dessin dans skyPaint.ts). Rien ne bouge si
// l'appareil demande moins de mouvement, si la maison est hors de l'écran, ou si la page est cachée.

import { useEffect, useRef, useState } from "react";

import type { Light, Scene } from "./decor";
import { HEIGHT, PICTURED, WIDTH, type Point } from "./roof";
import { HOUSE, painter, warmBay, type Bounds, type Look } from "./skyPaint";

const lighter = (element: Element) => {
  const [red, green, blue] = (getComputedStyle(element).color.match(/[\d.]+/g) ?? []).map(Number);
  return red * 0.3 + green * 0.59 + blue * 0.11 > 128; // texte clair : thème sombre
};

/** Vrai en thème sombre, d'après la couleur du texte : chaque thème n'a pas à être connu ici. */
function useDark(element: React.RefObject<Element | null>): boolean | null {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => {
    const read = () => element.current && setDark(lighter(element.current));
    read();
    const watch = new MutationObserver(read);
    watch.observe(document.documentElement, { attributes: true });
    const system = window.matchMedia?.("(prefers-color-scheme: dark)");
    system?.addEventListener("change", read);
    return () => {
      watch.disconnect();
      system?.removeEventListener("change", read);
    };
  }, [element]);
  return dark;
}

const STILL = "(prefers-reduced-motion: reduce)";

/** ``panels`` : les jauges du toit ; ``null`` : le toit de l'image, sans jauge. */
export default function HouseSky({ light, scene, panels }: { light: Light; scene: Scene; panels: Point[][] | null }) {
  const behind = useRef<HTMLCanvasElement>(null);
  const ahead = useRef<HTMLCanvasElement>(null);
  const dark = useDark(behind);
  const [warm, setWarm] = useState<HTMLCanvasElement | null>(null);
  const [still, setStill] = useState(() => window.matchMedia?.(STILL).matches ?? false);
  const roofed = panels !== null;

  useEffect(() => {
    let gone = false;
    void warmBay().then((image) => !gone && setWarm(image));
    const query = window.matchMedia?.(STILL);
    const change = () => setStill(query.matches);
    query?.addEventListener("change", change);
    return () => {
      gone = true;
      query?.removeEventListener("change", change);
    };
  }, []);

  // Relu à chaque minute sans être changé : le dessin ne repart que si ce qu'il montre change.
  const look = JSON.stringify({ light, scene, panels: scene.fog ? (panels ?? PICTURED) : [] });
  useEffect(() => {
    const layers = [behind.current, ahead.current];
    const frame = behind.current?.parentElement;
    const house = frame?.querySelector(":scope > :is(img, .nx-roofed)");
    const contexts = layers.map((canvas) => canvas?.getContext("2d") ?? null);
    if (dark === null || !frame || !house || contexts.includes(null)) return;
    const { back, front, backRate, frontRate } = painter({ ...(JSON.parse(look) as Pick<Look, "light" | "scene" | "panels">), dark }, warm);
    let bounds: Bounds | null = null;
    let unit = 1;
    const paint = (index: number) => {
      const context = contexts[index]!;
      if (!bounds) return;
      context.clearRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
      (index === 0 ? back : front)(context, bounds, performance.now() / 1000 + 20, unit);
    };
    const measure = () => {
      const [around, box] = [frame.getBoundingClientRect(), house.getBoundingClientRect()];
      if (!around.width || !box.width) return;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      // L'image est contenue dans son cadre, sans le remplir, et posée en bas.
      const width = Math.min(box.width, (box.height * WIDTH) / HEIGHT);
      const zoom = width / HOUSE.width;
      const left = box.left - around.left + (box.width - width) / 2 - HOUSE.x * zoom;
      const top = box.top - around.top + box.height - (width * HEIGHT) / WIDTH - HOUSE.y * zoom;
      unit = zoom * density;
      bounds = { left: -left / zoom, top: -top / zoom, right: (around.width - left) / zoom, bottom: (around.height - top) / zoom };
      // Les mesures, que le ciel contourne.
      const texts = [...frame.querySelectorAll(":scope > .nx-metric")].map((metric) => {
        const text = metric.getBoundingClientRect();
        return { x: (text.left - around.left + text.width / 2 - left) / zoom, y: (text.top - around.top + text.height / 2 - top) / zoom, width: text.width / zoom, height: text.height / zoom };
      });
      bounds.texts = texts;
      for (const context of contexts) {
        context!.canvas.width = Math.round(around.width * density);
        context!.canvas.height = Math.round(around.height * density);
        context!.setTransform(unit, 0, 0, unit, left * density, top * density);
      }
      paint(0);
      paint(1);
      for (const canvas of layers) canvas!.dataset.shown = "";
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(frame);
    resized.observe(house);
    let seen = true;
    const timers = [backRate, frontRate].map((rate, index) => {
      if (still || rate === 0) return 0;
      return window.setInterval(() => {
        if (seen && !document.hidden) requestAnimationFrame(() => paint(index));
      }, 1000 / rate);
    });
    const view = new IntersectionObserver(([entry]) => {
      seen = entry.isIntersecting;
    });
    view.observe(frame);
    return () => {
      timers.forEach((timer) => window.clearInterval(timer));
      resized.disconnect();
      view.disconnect();
    };
  }, [look, dark, warm, still, roofed]);

  return (
    <>
      <canvas ref={behind} className="nx-decor" data-layer="back" aria-hidden="true" />
      <canvas ref={ahead} className="nx-decor" aria-hidden="true" />
    </>
  );
}
