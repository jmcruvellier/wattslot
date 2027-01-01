// Le ciel derrière la maison, et la pluie, la neige, le brouillard ou les feuilles devant elle :
// deux toiles, fondues avant les quatre mesures (dessin dans skyPaint.ts). Rien ne bouge si
// l'appareil demande moins de mouvement, si la maison est hors de l'écran, ou si la page est cachée.

import { useEffect, useRef, useState } from "react";

import type { Light, Scene } from "./decor";
import { useStill } from "./motion";
import { cancelFrame, nextDue, nextFrame, usePace } from "./pace";
import { houseIn, placeOf } from "./place";
import { PICTURED, WIDTH, type Point } from "./roof";
import { HOUSE, LEAF_REACH, leafBoxes, painter, warmBay, type Bounds, type Look } from "./skyPaint";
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
// Par étape d'allègement (pace.ts) : images par seconde au plus, et finesse de la toile du ciel.
const BACK_MOST = [12, 8, 0, 0, 0];
const AHEAD_MOST = [30, 20, 12, 0, 0];
const FINE = [1, 0.65, 0.65, 0.65, 0.65];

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
  const pace = usePace();
  const breeze = pace < 2 ? wind : 0; // celui des feuilles
  const blown = leavesOf(breeze) > 0;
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
    speed.current = breeze;
  }, [breeze]);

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
    const units = [1, 1];
    let boxes: Point[] = [];
    let before: number | null = null;
    const leafy = flying && !still && pace < 3;
    const paint = (index: number, whole = true) => {
      const context = contexts[index]!;
      if (!bounds) return;
      const unit = units[index];
      const now = performance.now() / 1000;
      const clear = ({ left, top, right, bottom }: Bounds) => context.clearRect(left, top, right - left, bottom - top);
      if (index === 0) {
        clear(bounds);
        return back(context, bounds, now + 20, unit);
      }
      if (leafy && !leaves.step(before === null ? 0 : Math.min(0.1, now - before), speed.current)) setFlying(false);
      before = now;
      // Seules les feuilles bougent : leur ancienne place et la nouvelle suffisent, calées sur les
      // points de l'écran pour ne laisser aucun bord.
      const shown = leafy ? leaves.all : [];
      const next = leafBoxes(shown, bounds, now + 20);
      context.save();
      if (!whole) {
        const frame = context.getTransform();
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.beginPath();
        for (const [x, y] of [...boxes, ...next]) {
          const [left, top, right, bottom] = [x - LEAF_REACH, y - LEAF_REACH, x + LEAF_REACH, y + LEAF_REACH].map((side, at) => {
            const own = side * unit + (at % 2 ? frame.f : frame.e);
            return at < 2 ? Math.floor(own) : Math.ceil(own);
          });
          context.rect(left, top, right - left, bottom - top);
        }
        context.clip();
        context.setTransform(frame);
      }
      clear(bounds);
      front(context, bounds, now + 20, unit, shown);
      context.restore();
      boxes = next;
    };
    const measure = () => {
      const around = frame.getBoundingClientRect();
      const place = placeOf(frame, house);
      if (!place) return;
      const densities = [FINE[pace], 1].map((fine) => fine * Math.min(window.devicePixelRatio || 1, 2));
      const zoom = (place.zoom * WIDTH) / HOUSE.width;
      const left = place.left - HOUSE.x * zoom;
      const top = place.top - HOUSE.y * zoom;
      bounds = { left: -left / zoom, top: -top / zoom, right: (around.width - left) / zoom, bottom: (around.height - top) / zoom };
      // Les mesures, que le ciel contourne.
      const texts = [...frame.querySelectorAll(":scope > .nx-metric")].map((metric) => {
        const text = metric.getBoundingClientRect();
        return { x: (text.left - around.left + text.width / 2 - left) / zoom, y: (text.top - around.top + text.height / 2 - top) / zoom, width: text.width / zoom, height: text.height / zoom };
      });
      bounds.texts = texts;
      contexts.forEach((context, index) => {
        const density = densities[index];
        units[index] = zoom * density;
        context!.canvas.width = Math.round(around.width * density);
        context!.canvas.height = Math.round(around.height * density);
        context!.setTransform(units[index], 0, 0, units[index], left * density, top * density);
      });
      paint(0);
      paint(1);
      for (const canvas of layers) canvas!.dataset.shown = "";
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(frame);
    resized.observe(house);
    // Un dessin par toile et par image affichée, au plus : ceux qu'un appareil lent n'a pas eu le
    // temps de faire sont perdus, pas empilés.
    const falling = frontRate > 0;
    const every = [Math.min(backRate, BACK_MOST[pace]), Math.min(leafy ? LEAVES_FPS : frontRate, AHEAD_MOST[pace])].map((rate) => (still || rate === 0 ? Infinity : 1000 / rate));
    const due = [0, 0];
    let frameId = 0;
    const step = (now: number) => {
      frameId = nextFrame(step);
      every.forEach((gap, index) => {
        if (gap === Infinity || now < due[index] - 2) return; // l'écran bat rarement juste
        due[index] = nextDue(due[index], gap, now);
        paint(index, falling);
      });
    };
    const view = new IntersectionObserver((entries) => {
      cancelFrame(frameId);
      const seen = entries[entries.length - 1].isIntersecting; // plusieurs états peuvent arriver ensemble
      if (seen && every.some((gap) => gap < Infinity)) frameId = nextFrame(step);
    });
    view.observe(frame);
    return () => {
      cancelFrame(frameId);
      resized.disconnect();
      view.disconnect();
    };
  }, [look, dark, warm, still, roofed, flying, leaves, pace]);

  return (
    <>
      <canvas ref={behind} className="nx-decor" data-layer="back" aria-hidden="true" />
      <canvas ref={ahead} className="nx-decor" aria-hidden="true" />
    </>
  );
}
