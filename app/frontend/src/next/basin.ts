// La piscine de « Maintenant » : le bassin devant la maison, dans la même perspective, et l'allure de
// son eau d'après la puissance de la pompe. Le dessin est dans PoolWater.tsx.

import type { HomeDevice } from "../home/types";
import { mix, type Light, type Moment, type Scene } from "./decor";
import { settingsOf, type House } from "./home";
import type { LiveNow } from "./instant";
import type { Point } from "./roof";

// Dans les pixels de l'image de la maison : fond gauche, fond droit, avant droit, avant gauche. Au sol,
// les côtés qui fuient vers la maison sont les plus longs : 5 pour 2,8.
export const POOL: [Point, Point, Point, Point] = [[510.7, 753], [934.5, 772.7], [664, 902.8], [124, 868]];
export const GROUND = { length: 5, width: 2.8 };
/** Ce que la toile couvre : le bassin, sa margelle et son ombre. */
export const POOL_BOX = { x: 108, y: 741, width: 843, height: 206 };

const ON_W = 20; // seuil de marche d'une pompe (backend : appliances.RULES)

export interface Pace {
  watts: number | null; // null : pas de mesure
  speed: string | null; // nom de la vitesse réglée
  level: number; // 0 à l'arrêt, de 1 (la plus lente) à 3 (la plus rapide)
}

/** La vitesse la plus haute dont le seuil est atteint, à mi-chemin de la précédente, comme le plan. */
export function paceOf(device: HomeDevice, house: House, now: LiveNow | null): Pace {
  const watts = now?.instant?.devices?.[device.key]?.power_w ?? null;
  if (watts === null || watts < ON_W) return { watts, speed: null, level: 0 };
  const speeds = [...(settingsOf(house, device.key)?.runtime?.speeds ?? [])].sort((a, b) => a.kw - b.kw);
  if (speeds.length < 2) return { watts, speed: null, level: 2 };
  const rank = speeds.reduce((found, { kw }, index) => (index > 0 && watts >= (speeds[index - 1].kw + kw) * 500 ? index : found), 0);
  return { watts, speed: speeds[rank].name, level: 1 + (2 * rank) / (speeds.length - 1) };
}

export interface Motion {
  waves: number; // hauteur des ondulations
  jet: number; // force du refoulement
  pace: number; // vitesse
}

const MOTIONS: Motion[] = [
  { waves: 0.05, jet: 0, pace: 0 },
  { waves: 0.5, jet: 0.4, pace: 0.6 },
  { waves: 0.8, jet: 0.85, pace: 0.95 },
  { waves: 1.15, jet: 1.5, pace: 1.45 },
];

export function motionOf(level: number): Motion {
  const from = Math.min(Math.floor(level), MOTIONS.length - 2);
  const [a, b] = [MOTIONS[from], MOTIONS[from + 1]];
  return { waves: mix(a.waves, b.waves, level - from), jet: mix(a.jet, b.jet, level - from), pace: mix(a.pace, b.pace, level - from) };
}

type Colour = [number, number, number];

// Ce que l'eau reflète : le ciel vers la maison, puis le ciel plus haut ; l'éclat du soleil ou de la lune.
const REFLECTED: Record<Moment, { low: Colour; high: Colour; glint: number }> = {
  day: { low: [0.8, 0.89, 0.95], high: [0.33, 0.58, 0.82], glint: 1 },
  dawn: { low: [0.96, 0.74, 0.62], high: [0.48, 0.52, 0.72], glint: 0.7 },
  dusk: { low: [0.96, 0.6, 0.42], high: [0.42, 0.38, 0.58], glint: 0.7 },
  night: { low: [0.52, 0.64, 0.9], high: [0.12, 0.21, 0.44], glint: 0.9 },
};

export interface Water {
  low: Colour;
  high: Colour;
  glint: number;
  night: number; // de 0 à 1
  rain: boolean;
  tone: [number, number, number, number]; // lumière du moment : rouge, vert, bleu, saturation
}

export function waterOf(light: Light | null, scene: Scene, tone: Water["tone"] | null): Water {
  const { from, to, part } = light ?? { from: "day" as const, to: "day" as const, part: 0 };
  const grey = scene.sky === "covered";
  const lit = tone ?? [1, 1, 1, 1];
  // La lumière du moment assombrit tout ensuite : les reflets, eux, gardent une part de leur éclat.
  const sky = (which: "low" | "high") =>
    REFLECTED[from][which].map((value, axis) => {
      const seen = mix(value, REFLECTED[to][which][axis], part);
      return Math.min(1.6, (grey ? seen * 0.35 + 0.42 : seen) / Math.max(lit[axis], 0.45));
    }) as Colour;
  const night = mix(Number(from === "night"), Number(to === "night"), part);
  const glint = mix(REFLECTED[from].glint, REFLECTED[to].glint, part);
  return { low: sky("low"), high: sky("high"), glint: grey ? mix(0.3, glint, night) : glint, night, rain: scene.fall === "rain", tone: lit };
}
