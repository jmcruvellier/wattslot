// Le ciel derrière la maison, et la pluie, la neige, le brouillard ou les feuilles devant elle :
// deux toiles, fondues avant les quatre mesures (dessin dans skyPaint.ts). Rien ne bouge si
// l'appareil demande moins de mouvement, si la maison est hors de l'écran, ou si la page est cachée.

import { useEffect, useRef, useState } from "react";

import type { Light, Scene } from "./decor";
import { useStill } from "./motion";
import { houseIn, placeOf } from "./place";
import { PICTURED, WIDTH, type Point } from "./roof";
import { HOUSE, painter, warmBay, type Bounds, type Look } from "./skyPaint";
import { Leaves, leavesOf } from "./wind";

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

const LEAVES_FPS = 30;

/** ``wind`` : sa vitesse, en km/h. ``panels`` : les jauges du toit ; ``null`` : le toit de l'image, sans jauge. */
export default function HouseSky({ light, scene, wind, panels }: { light: Light; scene: Scene; wind: number; panels: Point[][] | null }) {
  const behind = useRef<HTMLCanvasElement>(null);
  const ahead = useRef<HTMLCanvasElement>(null);
  const dark = useDark(behind);
  const [warm, setWarm] = useState<HTMLCanvasElement | null>(null);
  const still = useStill();
  // Les feuilles gardent leur place quand le temps ou la lumière change, et finissent de s'effacer.
  const [leaves] = useState(() => new Leaves());
  const speed = useRef(wind);
  const [flying, setFlying] = useState(false);
  const blown = leavesOf(wind) > 0;
  if (blown && !flying) setFlying(true);
  const roofed = panels !== null;

  useEffect(() => {
    let gone = false;
    void warmBay().then((image) => !gone && setWarm(image));
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    speed.current = wind;
  }, [wind]);

  // Relu à chaque minute sans être changé : le dessin ne repart que si ce qu'il montre change.
  const look = JSON.stringify({ light, scene, panels: scene.fog ? (panels ?? PICTURED) : [] });
  useEffect(() => {
    const layers = [behind.current, ahead.current];
    const frame = behind.current?.parentElement;
    const house = frame && houseIn(frame);
    const contexts = layers.map((canvas) => canvas?.getContext("2d") ?? null);
    if (dark === null || !frame || !house || contexts.includes(null)) return;
    const { back, front, backRate, frontRate } = painter({ ...(JSON.parse(look) as Pick<Look, "light" | "scene" | "panels">), dark }, warm);
    let bounds: Bounds | null = null;
    let unit = 1;
    let before: number | null = null;
    const leafy = flying && !still;
    const paint = (index: number) => {
      const context = contexts[index]!;
      if (!bounds) return;
      context.clearRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
      const now = performance.now() / 1000;
      if (index === 0) return back(context, bounds, now + 20, unit);
      if (leafy && !leaves.step(before === null ? 0 : Math.min(0.1, now - before), speed.current)) setFlying(false);
      before = now;
      front(context, bounds, now + 20, unit, leafy ? leaves.all : []);
    };
    const measure = () => {
      const around = frame.getBoundingClientRect();
      const place = placeOf(frame, house);
      if (!place) return;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const zoom = (place.zoom * WIDTH) / HOUSE.width;
      const left = place.left - HOUSE.x * zoom;
      const top = place.top - HOUSE.y * zoom;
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
    const timers = [backRate, leafy ? LEAVES_FPS : frontRate].map((rate, index) => {
      if (still || rate === 0) return 0;
      return window.setInterval(() => {
        if (seen && !document.hidden) requestAnimationFrame(() => paint(index));
      }, 1000 / rate);
    });
    const view = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1].isIntersecting; // plusieurs états peuvent arriver ensemble
    });
    view.observe(frame);
    return () => {
      timers.forEach((timer) => window.clearInterval(timer));
      resized.disconnect();
      view.disconnect();
    };
  }, [look, dark, warm, still, roofed, flying, leaves]);

  return (
    <>
      <canvas ref={behind} className="nx-decor" data-layer="back" aria-hidden="true" />
      <canvas ref={ahead} className="nx-decor" aria-hidden="true" />
    </>
  );
}
