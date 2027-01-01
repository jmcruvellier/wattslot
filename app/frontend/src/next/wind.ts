// Le vent autour de la maison de « Maintenant » : ce que la vitesse du dernier relevé met en
// mouvement, les plantes, l'eau de la piscine, puis des feuilles. Sans vitesse, rien : « venteux » ne
// dit pas combien.

import type { DayWeather } from "./data";
import { mix } from "./decor";

/** La partie de l'image de la maison que couvrent les plantes, et ce qui est derrière elles. */
export const PLANTS = { x: 20, y: 336, width: 912, height: 320 };

const CALM_KMH = 5; // en dessous, rien ne bouge
const LEAVES_KMH = 20;
const MOST = 12; // feuilles

/** La vitesse du vent qui se voit, en km/h ; 0 : aucune, ou inconnue. */
export function windOf(now: DayWeather["now"] | undefined): number {
  const speed = now?.wind_kmh ?? 0;
  return speed >= CALM_KMH ? speed : 0;
}

/** La force du mouvement : 0 sans vent, environ 0,9 à 30 km/h, 1,6 au plus dès 60 km/h. */
export const swayOf = (kmh: number) => (kmh < CALM_KMH ? 0 : 0.18 + 1.42 * Math.min(1, (kmh - CALM_KMH) / 55) ** 0.85);

/** Deux feuilles dès 20 km/h, puis une de plus tous les 4 km/h. */
export const leavesOf = (kmh: number) => (kmh < LEAVES_KMH ? 0 : Math.min(MOST, Math.round(2 + (kmh - LEAVES_KMH) / 4)));

/** D'une force à l'autre, en deux secondes environ. */
export function toward(from: number, to: number, seconds: number): number {
  const next = mix(to, from, Math.exp(-seconds * 1.6));
  return Math.abs(next - to) < 0.004 ? to : next;
}

export interface Leaf {
  along: number; // de 0 (à gauche) à 1 (à droite)
  row: number; // de 0 à 3 : sa hauteur
  seen: number; // de 0 à 1 : elle apparaît et disparaît peu à peu
}

/** Les feuilles emportées. Chacune garde sa place quand la vitesse ou leur nombre change. */
export class Leaves {
  readonly all: Leaf[] = Array.from({ length: MOST }, (_, index) => ({ along: (index * 0.381) % 1, row: index % 4, seen: 0 }));
  private sway: number | null = null;

  /** Avance de ``seconds`` ; faux quand il n'y a plus rien à montrer. */
  step(seconds: number, kmh: number): boolean {
    this.sway = this.sway === null ? swayOf(kmh) : toward(this.sway, swayOf(kmh), seconds);
    const count = leavesOf(kmh);
    this.all.forEach((leaf, index) => {
      leaf.along = (leaf.along + seconds * (0.05 + this.sway! * 0.13) * (0.8 + 0.12 * leaf.row)) % 1;
      leaf.seen = Math.min(1, Math.max(0, leaf.seen + (index < count ? seconds : -seconds)));
    });
    return count > 0 || this.all.some((leaf) => leaf.seen > 0);
  }
}
