// Une valeur qui rejoint sa cible sans à-coup : au passage des nuages, la production change à chaque
// relevé et les jauges du toit sautaient.

import { useEffect, useRef, useState } from "react";

const STILL = "(prefers-reduced-motion: reduce)";
const PACE = 3; // par seconde : l'essentiel du chemin en une seconde et demie environ
const CLOSE = 0.001;

export interface Course {
  at: number;
  speed: number; // par seconde
}

/** Ressort amorti : départ et arrivée en douceur, jamais de dépassement depuis l'arrêt, et une cible qui
 * change en route n'arrête rien. */
export function glide({ at, speed }: Course, target: number, seconds: number): Course {
  const gap = at - target;
  const drive = speed + PACE * gap;
  const left = Math.exp(-PACE * seconds);
  const next = { at: target + (gap + drive * seconds) * left, speed: (speed - PACE * drive * seconds) * left };
  return Math.abs(next.at - target) < CLOSE && Math.abs(next.speed) < CLOSE * PACE ? { at: target, speed: 0 } : next;
}

/** La valeur à dessiner. La première, et celle qui suit une absence, s'affichent aussitôt ; toutes, si
 * l'appareil demande moins de mouvement. */
export function useGlide(target: number | null): number | null {
  const [shown, setShown] = useState(target);
  const course = useRef<Course | null>(target === null ? null : { at: target, speed: 0 });
  useEffect(() => {
    if (target === null) {
      course.current = null;
      return;
    }
    if (course.current?.at === target && course.current.speed === 0) return;
    const jump = course.current === null || window.matchMedia?.(STILL).matches;
    let before: number | null = null;
    let frame = requestAnimationFrame(function step(time) {
      const next = jump ? { at: target, speed: 0 } : glide(course.current!, target, before === null ? 0 : (time - before) / 1000);
      before = time;
      course.current = next;
      setShown(next.at);
      if (next.at !== target || next.speed !== 0) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return target === null ? null : (shown ?? target);
}
