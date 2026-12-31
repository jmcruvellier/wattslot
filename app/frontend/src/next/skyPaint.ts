// Le dessin du ciel de la maison, dans le repère de la maquette validée le 31/12/2026 (632 × 590,
// maison de 581 de large). Ses couleurs sont celles d'une image, comme la photo de la maison :
// elles ne viennent pas du thème, seul l'écart entre clair et sombre compte.

import plain from "./assets/house-plain.webp";
import { mix, type Light, type Moment, type Scene } from "./decor";
import { HEIGHT, WIDTH, type Point } from "./roof";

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

function random(seed: number): () => number {
  let value = seed;
  return () => (value = (value * 16807) % 2147483647) / 2147483647;
}

// Mêmes gouttes et mêmes étoiles d'un dessin à l'autre : rien ne saute quand la lumière change.
const DROPS = (() => {
  const next = random(11);
  return Array.from({ length: 520 }, () => [next() * W * 1.4, next() * H, 0.5 + next() * 0.8, next() * 6]);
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

function tinted(colour: Colour): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 256;
  const context = canvas.getContext("2d")!;
  context.drawImage(clouds(), 0, 0);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = css(colour);
  context.fillRect(0, 0, 512, 256);
  return canvas;
}

let bay: Promise<HTMLCanvasElement | null> | null = null;

/** La baie vitrée à peine réchauffée, pour la nuit. Pas une lampe allumée : WattSlot ne sait rien
 * des lumières de la maison. */
export function warmBay(): Promise<HTMLCanvasElement | null> {
  return (bay ??= new Promise((resolve) => {
    const image = new Image();
    image.onerror = () => resolve(null);
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      const context = canvas.getContext("2d");
      if (!context) return resolve(null);
      context.clip(new Path2D("M322 378L446 377V540H404L372 556 322 548zM458 376H580V587H494L458 592z"));
      context.drawImage(image, 0, 0, WIDTH, HEIGHT);
      context.globalCompositeOperation = "multiply";
      context.fillStyle = "#ffd08a";
      context.fillRect(0, 0, WIDTH, HEIGHT);
      context.globalCompositeOperation = "lighter";
      context.fillStyle = "rgb(40 22 4)";
      context.fillRect(0, 0, WIDTH, HEIGHT);
      resolve(canvas);
    };
    image.src = plain;
  }));
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Efface peu à peu ce qui sort d'une ellipse, tenue dans la toile. */
function fade(context: CanvasRenderingContext2D, bounds: Bounds, top: number, bottom: number, core: number) {
  const [high, low] = [Math.max(top, bounds.top), Math.min(bottom, bounds.bottom)];
  const across = Math.min(W / 2, W / 2 - bounds.left, bounds.right - W / 2);
  context.save();
  context.globalCompositeOperation = "destination-in";
  context.translate(W / 2, (high + low) / 2);
  context.scale(across, (low - high) / 2);
  const gradient = context.createRadialGradient(0, 0, core, 0, 0, 1);
  for (let step = 0; step <= 10; step += 1) {
    const kept = 1 - step / 10;
    gradient.addColorStop(step / 10, `rgb(0 0 0 / ${kept * kept * (3 - 2 * kept)})`);
  }
  context.fillStyle = gradient;
  context.fillRect(-9, -9, 18, 18);
  context.restore();
}

export interface Look {
  light: Light;
  scene: Scene;
  dark: boolean; // thème sombre
  panels: Point[][]; // jauges, que le brouillard laisse nettes
}

/** Prépare un décor ; rend le dessin du ciel et celui de devant, à un instant en secondes. */
export function painter({ light, scene, dark, panels }: Look, warm: HTMLCanvasElement | null) {
  const of = (colours: Shades) => colours[light.from].map((value, index) => mix(value, colours[light.to][index], light.part)) as Colour;
  const night = mix(light.from === "night" ? 1 : 0, light.to === "night" ? 1 : 0, light.part);
  const dusk = mix(light.from === "dusk" ? 1 : 0, light.to === "dusk" ? 1 : 0, light.part);
  const covered = scene.sky === "covered";
  const open = scene.sky === "clear" || scene.sky === "broken";
  const [high, low] = (covered ? (dark ? GREY : GREY_LIGHT) : CLEAR).map(of);
  const cloudy = scene.sky === "broken" || covered ? tinted(of(covered ? GREY_CLOUDS : CLOUDS)) : null;
  const veil = scene.sky === "clear" && scene.wind > 0 ? tinted(of(CLOUDS)) : null;
  const mist = scene.fog ? tinted(of(FOG)) : null;
  const wind = WIND[scene.wind];
  const sun = of(SUN);
  const leaf = css(of(LEAVES));

  const drift = (context: CanvasRenderingContext2D, image: HTMLCanvasElement, offset: number, y: number, width: number, height: number) => {
    const at = offset % width;
    context.drawImage(image, at, y, width, height);
    context.drawImage(image, at - width, y, width, height);
  };

  const back = (context: CanvasRenderingContext2D, bounds: Bounds, time: number, unit: number) => {
    const gradient = context.createLinearGradient(0, 0, 0, H * 0.72);
    gradient.addColorStop(0, css(high));
    gradient.addColorStop(1, css(low));
    context.globalAlpha = dark ? 0.72 : 0.85;
    context.fillStyle = gradient;
    context.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top);
    if (open && night > 0) {
      context.fillStyle = "#fff";
      for (const [x, y, radius, phase] of STARS) {
        context.globalAlpha = night * (0.45 + 0.4 * Math.sin(time * 0.8 + phase));
        context.beginPath();
        context.arc(x, y, radius, 0, 7);
        context.fill();
      }
      context.globalAlpha = night;
      context.fillStyle = context.shadowColor = "#f3edd6";
      context.shadowBlur = 26 * unit;
      context.beginPath();
      context.arc(262, 88, 13, 0, 7);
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
    if (cloudy) {
      const moved = time * 7 * (wind + 0.15);
      context.globalAlpha = covered ? 0.8 : 0.75;
      drift(context, cloudy, moved, -30, 900, 340);
      if (covered) drift(context, cloudy, moved * 0.6, 20, 900, 380);
    }
    if (veil) {
      context.globalAlpha = 0.35;
      drift(context, veil, time * 24 * wind, 0, 900, 150);
    }
    context.globalAlpha = 1;
    fade(context, bounds, 18, 454, 0.38);
    // Un bord moins régulier qu'une ellipse.
    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = mix(0.25, 0.42, night);
    drift(context, clouds(), time * 3, 0, W, H * 0.8);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
  };

  const front = (context: CanvasRenderingContext2D, bounds: Bounds, time: number, unit: number) => {
    const wide = W * 1.4;
    const across = (x: number) => (((x % wide) + wide) % wide) - W * 0.2;
    if (scene.fall === "rain") {
      const [slope, speed, length] = [0.08 + wind * 0.2, scene.heavy ? 760 : 520, scene.heavy ? 20 : 13];
      context.strokeStyle = night > 0.5 ? "rgb(180 204 240 / 0.6)" : dark ? "rgb(215 230 250 / 0.7)" : "rgb(38 66 108 / 0.85)";
      context.lineWidth = (scene.heavy ? 1.3 : 1) * (dark ? 1 : 1.25);
      context.beginPath();
      for (const [x, y, size] of scene.heavy ? DROPS : DROPS.slice(0, 230)) {
        const fallen = time * speed * size;
        const [left, top] = [across(x + fallen * slope), (y + fallen) % H];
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
        const top = (y + time * (scene.heavy ? 75 : 38) * size) % H;
        const left = across(x + time * (12 + wind * 60) * size + Math.sin(time + phase) * 8);
        context.beginPath();
        context.arc(left, top, size * (scene.heavy ? 2.5 : 1.9), 0, 7);
        context.fill();
        if (!dark) context.stroke();
      }
    }
    if (mist) {
      const moved = time * 9 * (wind + 0.3);
      context.globalAlpha = 0.42;
      drift(context, mist, moved, 120, 1000, 480);
      drift(context, mist, 1000 - ((moved * 0.6) % 1000), 60, 1000, 560);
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
    if (scene.wind > 0) {
      const count = scene.wind === 2 ? 9 : 4;
      context.fillStyle = leaf;
      for (let index = 0; index < count; index += 1) {
        const along = (time * 0.11 * wind + index / count + 0.13 * (index % 3)) % 1;
        context.beginPath();
        context.ellipse(along * W * 1.1 - 20, H * (0.5 + 0.1 * (index % 4)) + Math.sin(time * 2 + index * 2) * 18, 4.5, 1.8, time * 3 + index, 0, 7);
        context.fill();
      }
    }
    fade(context, bounds, 29, 525, 0.3);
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
  return { back, front, backRate: slow, frontRate: scene.fall || scene.wind > 0 ? 30 : mist ? 12 : 0 };
}
