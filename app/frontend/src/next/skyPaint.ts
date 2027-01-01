// Le dessin du ciel de la maison, dans le repère de la maquette validée le 31/12/2026 (632 × 590,
// maison de 581 de large). Ses couleurs sont celles d'une image, comme la photo de la maison :
// elles ne viennent pas du thème, seul l'écart entre clair et sombre compte.

import plain from "./assets/house-plain.webp";
import plants from "./assets/house-plants.webp";
import { mix, type Light, type Moment, type Scene } from "./decor";
import { HEIGHT, WIDTH, type Point } from "./roof";
import { PLANTS, type Leaf } from "./wind";

const W = 632;
const H = 590;
export const HOUSE = { x: 25.3, y: 85.5, width: 581.4 };
const SCALE = HOUSE.width / WIDTH; // des pixels de l'image à ceux de la maquette

type Colour = [number, number, number];
type Shades = Record<Moment, Colour>;
const hex = (code: string): Colour => [1, 3, 5].map((at) => parseInt(code.slice(at, at + 2), 16)) as Colour;
const shades = (dawn: string, day: string, dusk: string, night: string): Shades => ({ dawn: hex(dawn), day: hex(day), dusk: hex(dusk), night: hex(night) });
const css = (colour: Colour, alpha = 1) => `rgb(${colour.map(Math.round).join(" ")} / ${alpha})`;

const CLEAR = [shades("#56699f", "#3f7fc4", "#3b3f74", "#0b1738"), shades("#f0a987", "#8fbfe6", "#ee8350", "#1d3462")];
const GREY = [shades("#5d6478", "#6d7c8d", "#454a5f", "#101827"), shades("#a99a99", "#a3afba", "#9b7a70", "#26324a")];
// En thème clair, un ciel de pluie plus soutenu : sinon il se confond avec la page.
const GREY_LIGHT = [{ ...GREY[0], day: hex("#5d7189") }, { ...GREY[1], day: hex("#8fa2b5") }];
const CLOUDS = shades("#ffd9c4", "#ffffff", "#ffb994", "#6b7fa8");
const GREY_CLOUDS = shades("#b9b3b8", "#e3e8ed", "#8d8088", "#46536c");
const FOG = shades("#e6e9ec", "#e6e9ec", "#e6e9ec", "#7c8aa3");
const SUN = shades("#ffdca8", "#fff3c4", "#ffc681", "#ffc681");
const LEAVES = shades("#8b9a55", "#8b9a55", "#8b9a55", "#53684a");

const WIND = [0.25, 1, 2.2];
const LOW = { full: 0.55, none: 1 }; // les nuages se perdent vers le bas
const HIGH = { full: 0.3, none: 0 }; // la brume, vers le haut

function random(seed: number): () => number {
  let value = seed;
  return () => (value = (value * 16807) % 2147483647) / 2147483647;
}

// Mêmes gouttes et mêmes étoiles d'un dessin à l'autre : rien ne saute quand la lumière change.
const DROPS = (() => {
  const next = random(11);
  return Array.from({ length: 520 }, () => [next(), next(), 0.5 + next() * 0.8, next() * 6]);
})();
const STARS = (() => {
  const next = random(5);
  return Array.from({ length: 46 }, () => [next() * W, next() * H * 0.45, 0.5 + next() * 0.9, next() * 6]);
})();

let noise: HTMLCanvasElement | null = null;

/** Les nuages : un bruit à six échelles, calculé une fois. */
function clouds(): HTMLCanvasElement {
  if (noise) return noise;
  const [width, height] = [512, 256];
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(width, height);
  const next = random(7);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const values = new Float32Array(width * height);
  for (let octave = 0, weight = 0.5; octave < 6; octave += 1, weight *= 0.52) {
    const size = 4 << octave;
    const grid = Array.from({ length: size * size }, next);
    for (let y = 0; y < height; y += 1) {
      const row = (y / height) * size;
      const [top, down] = [Math.floor(row), smooth(row % 1)];
      const [upper, lower] = [top * size, ((top + 1) % size) * size];
      for (let x = 0; x < width; x += 1) {
        const column = (x / width) * size;
        const [left, across] = [Math.floor(column), smooth(column % 1)];
        const right = (left + 1) % size;
        values[y * width + x] += weight * mix(mix(grid[upper + left], grid[upper + right], across), mix(grid[lower + left], grid[lower + right], across), down);
      }
    }
  }
  values.forEach((value, index) => {
    image.data.fill(255, index * 4, index * 4 + 3);
    image.data[index * 4 + 3] = 255 * Math.max(0, Math.min(1, (value - 0.46) * 4.2));
  });
  context.putImageData(image, 0, 0);
  return (noise = canvas);
}

/** Les nuages d'une couleur. ``edge`` : le bord estompé, du plein au vide, en part de la hauteur ;
 * coupé net, il traçait une ligne droite dans le ciel. */
function tinted(colour: Colour, edge: { full: number; none: number }): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.drawImage(clouds(), 0, 0);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = css(colour);
  context.fillRect(0, 0, 512, 256);
  context.globalCompositeOperation = "destination-in";
  const kept = context.createLinearGradient(0, 256 * edge.full, 0, 256 * edge.none);
  for (let step = 0; step <= 10; step += 1) kept.addColorStop(step / 10, `rgb(0 0 0 / ${1 - (step / 10) ** 2 * (3 - step / 5)})`);
  context.fillStyle = kept;
  context.fillRect(0, 0, 512, 256);
  return canvas;
}

const strips = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();

/** L'image répétée ``times`` fois d'un seul tenant, avant sa mise à l'échelle : posées une à une
 * entre deux points de l'écran, les copies peuvent laisser voir le fond à leur jointure. Un trait fin
 * avançait avec les nuages sur un écran connecté de 2019 ; c'en est la cause probable. */
function strip(image: HTMLCanvasElement, times: number): HTMLCanvasElement {
  const known = strips.get(image);
  if (known?.width === image.width * times) return known;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [image.width * times, image.height];
  const context = canvas.getContext("2d")!;
  for (let at = 0; at < times; at += 1) context.drawImage(image, at * image.width, 0);
  strips.set(image, canvas);
  return canvas;
}

let bay: Promise<HTMLCanvasElement | null> | null = null;

/** La baie vitrée à peine réchauffée, pour la nuit. Pas une lampe allumée : WattSlot ne sait rien
 * des lumières de la maison. */
export function warmBay(): Promise<HTMLCanvasElement | null> {
  const read = (source: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = source;
    });
  return (bay ??= Promise.all([read(plain), read(plants)]).then(([house, before]) => {
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d");
    if (!house || !context) return null;
    context.clip(new Path2D("M322 378L446 377V540H404L372 556 322 548zM458 376H580V587H494L458 592z"));
    context.drawImage(house, 0, 0, WIDTH, HEIGHT);
    context.globalCompositeOperation = "multiply";
    context.fillStyle = "#ffd08a";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.globalCompositeOperation = "lighter";
    context.fillStyle = "rgb(40 22 4)";
    context.fillRect(0, 0, WIDTH, HEIGHT);
    // Pas sur les plantes, qui peuvent bouger devant.
    context.globalCompositeOperation = "destination-out";
    if (before) context.drawImage(before, PLANTS.x, PLANTS.y, PLANTS.width, PLANTS.height);
    return canvas;
  }));
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  texts?: { x: number; y: number; width: number; height: number }[]; // centre et taille des mesures
  over?: number; // en plein écran, le haut du fondu : au-delà du bord, pour que la lune reste claire
}

const soft = (gradient: CanvasGradient, alpha: number) => {
  for (let step = 0; step <= 10; step += 1) {
    const kept = 1 - step / 10;
    gradient.addColorStop(step / 10, `rgb(0 0 0 / ${alpha * kept * kept * (3 - 2 * kept)})`);
  }
  return gradient;
};

/** Efface peu à peu ce qui sort d'une ellipse aussi large que la toile, puis ce qui passe derrière
 * les mesures : elles se lisent sur le fond de la page. */
function fade(context: CanvasRenderingContext2D, bounds: Bounds, bottom: number, core: number) {
  const low = Math.min(bottom, bounds.bottom);
  const high = Math.min(bounds.top, bounds.over ?? bounds.top);
  const across = Math.min(W / 2 - bounds.left, bounds.right - W / 2);
  context.save();
  context.globalCompositeOperation = "destination-in";
  context.translate(W / 2, (high + low) / 2);
  context.scale(across, (low - high) / 2);
  context.fillStyle = soft(context.createRadialGradient(0, 0, core, 0, 0, 1), 1);
  context.fillRect(-9, -9, 18, 18);
  context.restore();
  for (const { x, y, width, height } of bounds.texts ?? []) {
    context.save();
    context.globalCompositeOperation = "destination-out";
    context.translate(x, y);
    context.scale(width * 0.95, height * 0.95);
    context.fillStyle = soft(context.createRadialGradient(0, 0, 0.35, 0, 0, 1), 0.85);
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  }
}

/** Une toile en mémoire de la taille et au repère de ``like``, dessinée une fois. */
function kept(like: CanvasRenderingContext2D, draw: (context: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [like.canvas.width, like.canvas.height];
  const context = canvas.getContext("2d")!;
  context.setTransform(like.getTransform());
  draw(context);
  return canvas;
}

/** Pose une toile gardée, point pour point. */
function lay(context: CanvasRenderingContext2D, image: HTMLCanvasElement) {
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(image, 0, 0);
  context.restore();
}

/** Ne garde du dessin que ce que laisse ``mask``. */
function through(context: CanvasRenderingContext2D, mask: HTMLCanvasElement) {
  context.globalCompositeOperation = "destination-in";
  lay(context, mask);
  context.globalCompositeOperation = "source-over";
}

const MOON = { x: 262, y: 88, radius: 13 };

const leafAt = ({ along, row }: Leaf, index: number, bounds: Bounds, time: number): Point => [
  mix(bounds.left - 10, bounds.right + 10, along),
  H * (0.42 + 0.13 * row) + Math.sin(time * 1.6 + index * 2) * 20,
];

/** Autour de chaque feuille visible, le carré à redessiner. */
export const leafBoxes = (leaves: readonly Leaf[], bounds: Bounds, time: number): Point[] =>
  leaves.flatMap((leaf, index) => (leaf.seen > 0 ? [leafAt(leaf, index, bounds, time)] : []));
export const LEAF_REACH = 6; // du milieu d'une feuille au bord de son carré

export interface Look {
  light: Light;
  scene: Scene;
  dark: boolean; // thème sombre
  panels: Point[][]; // jauges, que le brouillard laisse nettes
}

/** Prépare un décor ; rend le dessin du ciel et celui de devant, à un instant en secondes. Ce qui ne
 * bouge pas (fond, astre, bords fondus) n'est calculé qu'une fois par taille de toile. */
export function painter({ light, scene, dark, panels }: Look, warm: HTMLCanvasElement | null) {
  const of = (colours: Shades) => colours[light.from].map((value, index) => mix(value, colours[light.to][index], light.part)) as Colour;
  const night = mix(light.from === "night" ? 1 : 0, light.to === "night" ? 1 : 0, light.part);
  const dusk = mix(light.from === "dusk" ? 1 : 0, light.to === "dusk" ? 1 : 0, light.part);
  const covered = scene.sky === "covered";
  const open = scene.sky === "clear" || scene.sky === "broken";
  const [high, low] = (covered ? (dark ? GREY : GREY_LIGHT) : CLEAR).map(of);
  const cloudy = scene.sky === "broken" || covered ? tinted(of(covered ? GREY_CLOUDS : CLOUDS), LOW) : null;
  const veil = scene.sky === "clear" && scene.wind > 0 ? tinted(of(CLOUDS), LOW) : null;
  const mist = scene.fog ? tinted(of(FOG), HIGH) : null;
  const wind = WIND[scene.wind];
  const sun = of(SUN);
  const leaf = css(of(LEAVES));

  /** Une image répétée sur toute la largeur de la toile, et qui avance. */
  const spread = (context: CanvasRenderingContext2D, image: HTMLCanvasElement, offset: number, bounds: Bounds, y: number, height: number, width = 900) => {
    const times = Math.ceil((bounds.right - bounds.left) / width) + 1;
    context.drawImage(strip(image, times), bounds.left + (offset % width) - width, y, width * times, height);
  };

  let sized: Bounds | null = null;
  let base: HTMLCanvasElement;
  let backMask: HTMLCanvasElement;
  let frontSized: Bounds | null = null;
  let frontMask: HTMLCanvasElement;

  /** Le fond du ciel et son astre. */
  const ground = (context: CanvasRenderingContext2D, bounds: Bounds, unit: number) => {
    const gradient = context.createLinearGradient(0, bounds.top, 0, H * 0.72);
    gradient.addColorStop(0, css(high));
    gradient.addColorStop(1, css(low));
    context.globalAlpha = dark ? 0.85 : 0.9;
    context.fillStyle = gradient;
    context.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    if (open && night > 0) {
      context.globalAlpha = night;
      context.fillStyle = context.shadowColor = "#f3edd6";
      context.shadowBlur = 26 * unit;
      context.beginPath();
      context.arc(MOON.x, MOON.y, MOON.radius, 0, 7);
      context.fill();
      context.shadowBlur = 0;
    }
    if (open && light.course !== null) {
      // De gauche à droite, au plus haut à mi-chemin, au-dessus du toit.
      const [x, y] = [mix(112, 548, light.course), 160 - 72 * Math.sin(Math.PI * light.course)];
      context.globalAlpha = 1 - night;
      const halo = context.createRadialGradient(x, y, 0, x, y, 150);
      halo.addColorStop(0, css(sun));
      halo.addColorStop(0.13, css(sun, 0.69));
      halo.addColorStop(1, css(sun, 0));
      context.fillStyle = halo;
      context.fillRect(x - 150, y - 150, 300, 300);
      context.fillStyle = css(sun);
      context.beginPath();
      context.arc(x, y, 18, 0, 7);
      context.fill();
    }
  };

  /** Ce que le ciel garde : il s'efface vers les bords, derrière les mesures et sous l'horizon. */
  const backEdges = (context: CanvasRenderingContext2D, bounds: Bounds) => {
    context.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    fade(context, bounds, 560, 0.55);
    // Le ciel s'arrête à l'horizon : sous la terrasse, la maison flotterait.
    const horizon = context.createLinearGradient(0, 330, 0, 440);
    for (let step = 0; step <= 10; step += 1) horizon.addColorStop(step / 10, `rgb(0 0 0 / ${(step / 10) ** 2 * (3 - step / 5)})`);
    context.globalCompositeOperation = "destination-out";
    context.fillStyle = horizon;
    context.fillRect(bounds.left, 330, bounds.right - bounds.left, bounds.bottom);
  };

  const back = (context: CanvasRenderingContext2D, bounds: Bounds, time: number, unit: number) => {
    if (sized !== bounds) {
      sized = bounds;
      base = kept(context, (own) => ground(own, bounds, unit));
      backMask = kept(context, (own) => backEdges(own, bounds));
    }
    lay(context, base);
    if (open && night > 0) {
      context.fillStyle = "#fff";
      for (const [x, y, radius, phase] of STARS) {
        const [left, top] = [mix(bounds.left, bounds.right, x / W), mix(bounds.top, H * 0.45, y / (H * 0.45))];
        if (Math.hypot(left - MOON.x, top - MOON.y) < MOON.radius + radius) continue; // derrière la lune
        context.globalAlpha = night * (0.45 + 0.4 * Math.sin(time * 0.8 + phase));
        context.beginPath();
        context.arc(left, top, radius, 0, 7);
        context.fill();
      }
    }
    if (cloudy) {
      const moved = time * 7 * (wind + 0.15);
      context.globalAlpha = covered ? 0.8 : 0.75;
      spread(context, cloudy, moved, bounds, bounds.top - 20, 400);
      // Commencée hors de la toile, comme la première : son haut net y traçait une ligne.
      if (covered) spread(context, cloudy, moved * 0.6, bounds, bounds.top - 20, 520);
    }
    if (veil) {
      context.globalAlpha = 0.35;
      spread(context, veil, time * 24 * wind, bounds, bounds.top, 190);
    }
    context.globalAlpha = 1;
    through(context, backMask);
    // Un bord moins régulier qu'une ellipse.
    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = mix(0.15, 0.3, night);
    spread(context, clouds(), time * 3, bounds, bounds.top, H - bounds.top);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
  };

  const front = (context: CanvasRenderingContext2D, bounds: Bounds, time: number, unit: number, leaves: readonly Leaf[]) => {
    // Ce qui tombe occupe toute la toile, avec une marge pour la pente.
    const [wide, tall] = [bounds.right - bounds.left + 120, bounds.bottom - bounds.top + 20];
    const across = (x: number) => (((x % wide) + wide) % wide) + bounds.left - 60;
    const down = (y: number) => (y % tall) + bounds.top;
    if (scene.fall === "rain") {
      const [slope, speed, length] = [0.08 + wind * 0.2, scene.heavy ? 760 : 520, scene.heavy ? 20 : 13];
      context.strokeStyle = night > 0.5 ? "rgb(180 204 240 / 0.6)" : dark ? "rgb(215 230 250 / 0.7)" : "rgb(38 66 108 / 0.85)";
      context.lineWidth = (scene.heavy ? 1.3 : 1) * (dark ? 1 : 1.25);
      context.beginPath();
      for (const [x, y, size] of scene.heavy ? DROPS : DROPS.slice(0, 230)) {
        const fallen = time * speed * size;
        const [left, top] = [across(x * wide + fallen * slope), down(y * tall + fallen)];
        context.moveTo(left, top);
        context.lineTo(left - length * size * slope, top - length * size);
      }
      context.stroke();
    }
    if (scene.fall === "snow") {
      context.fillStyle = dark ? "rgb(240 246 255 / 0.9)" : "#fbfdff";
      context.strokeStyle = "rgb(92 122 160 / 0.75)";
      context.lineWidth = 0.9;
      for (const [x, y, size, phase] of DROPS.slice(0, scene.heavy ? 460 : 170)) {
        const top = down(y * tall + time * (scene.heavy ? 75 : 38) * size);
        const left = across(x * wide + time * (12 + wind * 60) * size + Math.sin(time + phase) * 8);
        context.beginPath();
        context.arc(left, top, size * (scene.heavy ? 2.5 : 1.9), 0, 7);
        context.fill();
        if (!dark) context.stroke();
      }
    }
    if (mist) {
      const moved = time * 9 * (wind + 0.3);
      context.globalAlpha = 0.42;
      spread(context, mist, moved, bounds, 120, 480, 1000);
      spread(context, mist, 1000 - ((moved * 0.6) % 1000), bounds, 60, 560, 1000);
      context.globalAlpha = 1;
      context.save();
      context.globalCompositeOperation = "destination-out";
      context.shadowColor = "#000";
      context.shadowBlur = 10 * unit;
      context.translate(HOUSE.x, HOUSE.y);
      context.scale(SCALE, SCALE);
      for (const corners of panels) {
        context.beginPath();
        for (const [x, y] of corners) context.lineTo(x, y);
        context.closePath();
        context.fill();
      }
      context.restore();
    }
    context.fillStyle = leaf;
    leaves.forEach((flown, index) => {
      const { along, seen } = flown;
      if (seen === 0) return;
      context.globalAlpha = seen * Math.min(1, along * 8, (1 - along) * 8);
      context.beginPath();
      context.ellipse(...leafAt(flown, index, bounds, time), 4.6, 1.8, time * 2.4 + index, 0, 7);
      context.fill();
    });
    context.globalAlpha = 1;
    if (frontSized !== bounds) {
      frontSized = bounds;
      frontMask = kept(context, (own) => {
        own.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
        fade(own, bounds, 590, 0.5);
      });
    }
    through(context, frontMask);
    const glow = Math.max(night * 0.5, dusk * 0.25);
    if (warm && glow > 0) {
      // Derrière la pluie et la neige, déjà dessinées.
      context.globalCompositeOperation = "destination-over";
      context.globalAlpha = glow;
      context.drawImage(warm, HOUSE.x, HOUSE.y, HOUSE.width, HEIGHT * SCALE);
      context.globalCompositeOperation = "source-over";
      context.globalAlpha = 1;
    }
  };

  // Images par seconde : rien pour un ciel vide et calme, peu pour des nuages, plus pour ce qui tombe.
  const slow = cloudy || veil || mist || (open && night > 0) ? 12 : 0;
  return { back, front, backRate: slow, frontRate: scene.fall ? 30 : mist ? 12 : 0 };
}
