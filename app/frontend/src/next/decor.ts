// Le décor de la maison de « Maintenant » (note 3) : la lumière du moment, d'après le lever et le
// coucher du soleil, et le temps du dernier relevé météo. Ici, ce qu'il faut montrer ; le dessin
// est dans HouseSky.tsx et skyPaint.ts, chargés à part. Sans la position de la maison, aucun
// décor ; sans météo, la lumière seule : ni soleil, ni étoiles, ni nuages, qui diraient un temps
// que personne n'a donné.

import type { DayWeather } from "./data";

export interface Daylight {
  sunrise: string | null; // heure de la maison, avec son décalage
  sunset: string | null;
  up: boolean; // sans lever ni coucher : le soleil est-il resté levé ?
}

export type Moment = "dawn" | "day" | "dusk" | "night";

export interface Light {
  from: Moment;
  to: Moment;
  part: number; // de 0 (``from``) à 1 (``to``)
  course: number | null; // place du soleil entre son lever (0) et son coucher (1) ; couché : null
}

export interface Scene {
  sky: "clear" | "broken" | "covered" | null; // null : pas de météo
  fall: "rain" | "snow" | null;
  heavy: boolean;
  fog: boolean;
  storm: boolean;
  wind: 0 | 1 | 2;
}

const clock = (at: string) => Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
const always = (moment: Moment): Light => ({ from: moment, to: moment, part: 0, course: null });

/** La lumière à une minute du jour ; elle passe d'un moment à l'autre peu à peu. */
export function lightAt(daylight: Daylight, minute: number): Light {
  if (!daylight.sunrise || !daylight.sunset) return always(daylight.up ? "day" : "night");
  const rise = clock(daylight.sunrise);
  let set = clock(daylight.sunset);
  let now = minute;
  // En été, très au nord, le soleil se couche après minuit.
  if (set < rise) {
    if (now < (set + rise) / 2) now += 1440;
    set += 1440;
  }
  const middle = (rise + set) / 2;
  const steps: [number, Moment][] = [
    [rise - 40, "night"],
    [rise - 5, "dawn"],
    [Math.min(rise + 25, middle), "dawn"],
    [Math.min(rise + 70, middle), "day"],
    [Math.max(set - 70, middle), "day"],
    [Math.max(set - 25, middle), "dusk"],
    [set + 5, "dusk"],
    [set + 40, "night"],
  ];
  const next = steps.findIndex(([at]) => now < at);
  if (next <= 0) return always("night");
  const [[start, from], [end, to]] = [steps[next - 1], steps[next]];
  const course = (now - rise) / (set - rise);
  return { from, to, part: from === to ? 0 : (now - start) / (end - start), course: course < 0 || course > 1 ? null : course };
}

const WINDY_KMH = 20;
const STRONG_KMH = 40;
// Pluie forte dès 4 mm par heure ; la neige, plus légère, dès 2 mm d'eau.
const HEAVY_MM_H = { rain: 4, snow: 2 };

const SKIES: Record<string, Partial<Scene>> = {
  sunny: { sky: "clear" },
  "clear-night": { sky: "clear" },
  partlycloudy: { sky: "broken" },
  cloudy: { sky: "covered" },
  fog: { sky: "covered", fog: true },
  rainy: { sky: "covered", fall: "rain" },
  pouring: { sky: "covered", fall: "rain", heavy: true },
  hail: { sky: "covered", fall: "rain", heavy: true },
  snowy: { sky: "covered", fall: "snow" },
  "snowy-rainy": { sky: "covered", fall: "snow" },
  lightning: { sky: "covered", storm: true },
  "lightning-rainy": { sky: "covered", fall: "rain", heavy: true, storm: true },
  windy: { sky: "clear", wind: 1 },
  "windy-variant": { sky: "covered", wind: 1 },
};

/** Ce que le dernier relevé donne à voir. La force de la pluie est celle prévue pour l'heure. */
export function sceneOf(now: DayWeather["now"] | undefined): Scene {
  const base: Scene = { sky: null, fall: null, heavy: false, fog: false, storm: false, wind: 0 };
  const known = now?.condition ? SKIES[now.condition] : undefined;
  const scene = { ...base, ...known };
  const speed = now?.wind_kmh ?? 0;
  const blown = speed >= STRONG_KMH ? 2 : speed >= WINDY_KMH ? 1 : 0;
  scene.wind = Math.max(scene.wind, blown) as Scene["wind"];
  if (scene.fall && (now?.rate_mm_h ?? 0) >= HEAVY_MM_H[scene.fall]) scene.heavy = true;
  return scene;
}

export const mix = (from: number, to: number, part: number) => from + (to - from) * part;

/** Lumière sur la maison : rouge, vert, bleu, puis saturation. */
export type Tone = [number, number, number, number];
const TONES: Record<Moment, Tone> = {
  day: [1, 1, 1, 1],
  dawn: [0.93, 0.89, 0.86, 0.95],
  dusk: [0.86, 0.79, 0.72, 0.95],
  night: [0.31, 0.353, 0.475, 0.6],
};

/** Ce que la lumière fait à l'image de la maison ; ``null`` : rien, en plein jour. */
export function toneOf(light: Light, scene: Scene): Tone | null {
  const grey = scene.sky === "covered";
  const dim = !grey ? 1 : scene.heavy || scene.storm ? 0.8 : 0.9;
  const [red, green, blue, colour] = TONES[light.from].map((value, index) => mix(value, TONES[light.to][index], light.part));
  const tone: Tone = [red * dim, green * dim, blue * dim, colour * (grey ? 0.78 : 1)];
  return tone.every((value) => value === 1) ? null : tone;
}

/** La chaleur de la pièce derrière la baie, le soir et la nuit. */
export function glowOf(light: Light): number {
  const share = (moment: Moment) => mix(light.from === moment ? 1 : 0, light.to === moment ? 1 : 0, light.part);
  return Math.max(share("night") * 0.5, share("dusk") * 0.25);
}

const KEY = "wattslot-daylight";

/** Le lever et le coucher déjà connus de ce navigateur : la nuit, la maison ne s'affiche pas en
 * plein jour le temps de lire la journée. D'un jour au suivant, ils ne changent que de minutes. */
export function rememberedDaylight(): Daylight | null {
  try {
    const found = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Daylight | null;
    return found && typeof found.up === "boolean" ? found : null;
  } catch {
    return null;
  }
}

export function rememberDaylight(daylight: Daylight): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(daylight));
  } catch {
    // Stockage refusé : la lumière viendra avec la journée.
  }
}
