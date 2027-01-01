// L'olivier et les plantes devant la maison, penchés par le vent. Au calme, ils restent dans l'image de
// la maison ; dès qu'il y a du vent, ils en sont détachés : la même maison sans eux, et eux devant,
// dessinés par la carte graphique. Sans elle, ou si l'appareil demande moins de mouvement, l'image
// d'origine reste.

import { useEffect, useRef } from "react";

import behind from "./assets/house-behind.webp";
import plants from "./assets/house-plants.webp";
import { cancelFrame, fineOf, frameMs, nextFrame, paceNow } from "./pace";
import { useOnHouse } from "./place";
import { HEIGHT, WIDTH } from "./roof";
import { PLANTS, swayOf, toward } from "./wind";

const VERTEX = `#version 300 es
in vec2 corner; out vec2 pixel;
void main() { pixel = vec2(${PLANTS.x}, ${PLANTS.y}) + vec2(corner.x * .5 + .5, .5 - corner.y * .5) * vec2(${PLANTS.width}, ${PLANTS.height}); gl_Position = vec4(corner, 0, 1); }`;

// En pixels de l'image de la maison. Le pied ne bouge pas, ce qui est haut penche le plus.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 pixel; out vec4 colour;
uniform sampler2D image;
uniform float time, sway, gone; // « gone » : le chemin des rafales
uniform vec4 tone;

float chance(vec2 q) { q = fract(q * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q);
  f = f * f * (3. - 2. * f);
  return mix(mix(chance(i), chance(i + vec2(1, 0)), f.x), mix(chance(i + vec2(0, 1)), chance(i + 1.), f.x), f.y);
}

void main() {
  // L'olivier : tout ce qui est haut, à gauche, et son tronc entre les plantes basses.
  float trunk = smoothstep(122., 132., pixel.x) * (1. - smoothstep(192., 204., pixel.x));
  float tree = max(1. - smoothstep(528., 540., pixel.y), trunk) * (1. - step(400., pixel.x));
  float up = clamp((606. - pixel.y) / 250., 0., 1.);
  float low = clamp(((pixel.x > 600. ? 640. : 628.) - pixel.y) / 90., 0., 1.);
  // Une rafale passe de gauche à droite.
  float gust = noise(vec2(pixel.x * .0035 - gone, 3.));
  float lean = sway * (.35 + .95 * gust + .22 * sin(time * 1.6 - pixel.x * .012));
  vec2 moved = mix(pow(low, 1.5) * vec2(8., 1.4), pow(up, 1.6) * vec2(9., 1.6), tree) * lean;
  // Le feuillage frémit, chaque touffe pour elle-même.
  float leafy = mix(low * low, smoothstep(.36, .55, up), tree);
  vec2 tuft = pixel * .045;
  float quick = time * 3.4;
  moved += leafy * sway * vec2(noise(tuft + vec2(quick, 0)) - .5, noise(tuft + vec2(7., quick * .8)) - .5) * vec2(3.6, 2.6);
  vec2 at = (pixel - moved - vec2(${PLANTS.x}, ${PLANTS.y})) / vec2(${PLANTS.width}, ${PLANTS.height});
  vec4 seen = texture(image, at) * step(0., at.x) * step(at.x, 1.) * step(0., at.y) * step(at.y, 1.);
  vec3 c = seen.a > 0. ? seen.rgb / seen.a : vec3(0);
  c = mix(vec3(dot(c, vec3(.213, .715, .072))), c, tone.w) * tone.rgb;
  colour = vec4(c * seen.a, seen.a);
}`;

const pictures = new Map<string, Promise<HTMLImageElement | null>>();

/** Une image lue une fois ; ``null`` : illisible. */
function picture(source: string): Promise<HTMLImageElement | null> {
  let found = pictures.get(source);
  if (!found) {
    found = new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = source;
    });
    pictures.set(source, found);
  }
  return found;
}

const bares = new Map<string, Promise<string | null>>();

/** La même maison sans ses plantes, faite une fois par image. */
function bareOf(source: string): Promise<string | null> {
  let found = bares.get(source);
  if (!found) {
    found = Promise.all([picture(source), picture(behind)]).then(([house, wall]) => {
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [WIDTH, HEIGHT];
      const context = canvas.getContext("2d");
      if (!house || !wall || !context) return null;
      context.drawImage(house, 0, 0, WIDTH, HEIGHT);
      context.clearRect(PLANTS.x, PLANTS.y, PLANTS.width, PLANTS.height);
      context.drawImage(wall, PLANTS.x, PLANTS.y, PLANTS.width, PLANTS.height);
      return new Promise<string | null>((resolve) => canvas.toBlob((blob) => resolve(blob && URL.createObjectURL(blob))));
    });
    bares.set(source, found);
  }
  return found;
}

type Tone = [number, number, number, number];
type Paint = (time: number, gusts: number, sway: number, tone: Tone) => void;

/** ``null`` : pas de carte graphique utilisable, l'image d'origine reste. */
function painter(gl: WebGL2RenderingContext, image: HTMLImageElement): Paint | null {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const [time, gone, sway, tone] = ["time", "gone", "sway", "tone"].map((name) => gl.getUniformLocation(program, name));
  return (seconds, gusts, force, lit) => {
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(time, seconds);
    gl.uniform1f(gone, gusts);
    gl.uniform1f(sway, force);
    gl.uniform4fv(tone, lit);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

const LOOP_S = 3600; // au-delà, les nombres de la carte graphique perdraient en finesse

/** ``source`` : l'image de la maison affichée. ``onBare`` : celle à mettre à sa place, sans plantes ;
 * ``null`` : l'originale. */
export default function Plants({ wind, tone, source, roofed, onBare }: { wind: number; tone: Tone | null; source: string; roofed: boolean; onBare: (bare: string | null) => void }) {
  const [canvas, style] = useOnHouse<HTMLCanvasElement>(PLANTS, roofed);
  const aim = useRef({ wind, tone });
  const wake = useRef<() => void>(() => undefined);
  const wanted = JSON.stringify({ wind, tone });

  useEffect(() => {
    aim.current = JSON.parse(wanted) as { wind: number; tone: Tone | null };
    wake.current();
  }, [wanted]);

  useEffect(() => {
    const element = canvas.current;
    const gl = element?.getContext("webgl2", { alpha: true, antialias: false });
    if (!element || !gl) return;
    let paint: Paint | null = null;
    let image: HTMLImageElement | null = null;
    let bare: string | null = null;
    let gone = false;
    let shown = 0;
    let time = 20;
    let gusts = 7;
    let before = 0;
    let frame = 0;
    let seen = true;
    const rest = () => {
      delete element.dataset.shown;
      onBare(null);
    };
    let sized = -1;
    const fit = () => {
      const density = Math.min(window.devicePixelRatio || 1, 2);
      sized = paceNow();
      const fine = density * fineOf("plants", sized, element.clientWidth * density, element.clientHeight * density);
      const [width, height] = [element.clientWidth, element.clientHeight].map((side) => Math.max(1, Math.round(side * fine)));
      if (element.width !== width || element.height !== height) [element.width, element.height] = [width, height];
    };
    const step = (now: number) => {
      frame = 0;
      if (!paint) return;
      const level = paceNow();
      if (now - before < frameMs(level) && before > 0) {
        frame = nextFrame(step);
        return;
      }
      const seconds = before > 0 ? Math.min(0.1, (now - before) / 1000) : 0;
      const goal = swayOf(aim.current.wind);
      shown = toward(shown, goal, seconds);
      time = (time + seconds) % LOOP_S;
      gusts = (gusts + seconds * (0.35 + shown * 0.35)) % LOOP_S;
      const moving = shown > 0 || goal > 0;
      before = moving ? now : 0;
      if (!moving) return rest();
      if (sized !== level) fit();
      paint(time, gusts, shown, aim.current.tone ?? [1, 1, 1, 1]);
      if (element.dataset.shown === undefined) {
        // Dessinées d'abord par-dessus l'image, au repos : rien ne saute quand elle change.
        element.dataset.shown = "";
        onBare(bare);
      }
      if (seen && !document.hidden) frame = nextFrame(step);
    };
    const start = () => {
      if (!frame && paint) frame = nextFrame(step);
    };
    wake.current = start;
    void Promise.all([picture(plants), bareOf(source)]).then(([found, without]) => {
      if (gone || !found || !without) return;
      [image, bare] = [found, without];
      paint = painter(gl, found);
      start();
    });
    const resized = new ResizeObserver(() => {
      fit();
      start();
    });
    resized.observe(element);
    const view = new IntersectionObserver((entries) => {
      seen = entries[entries.length - 1].isIntersecting; // plusieurs états peuvent arriver ensemble
      if (seen) start();
    });
    view.observe(element);
    // La carte graphique peut être reprise à la page (veille, trop d'onglets) : l'image d'origine revient.
    const lost = (event: Event) => {
      event.preventDefault();
      paint = null;
      rest();
    };
    const back = () => {
      paint = image && painter(gl, image);
      start();
    };
    element.addEventListener("webglcontextlost", lost);
    element.addEventListener("webglcontextrestored", back);
    document.addEventListener("visibilitychange", start);
    return () => {
      gone = true;
      cancelFrame(frame);
      wake.current = () => undefined;
      resized.disconnect();
      view.disconnect();
      element.removeEventListener("webglcontextlost", lost);
      element.removeEventListener("webglcontextrestored", back);
      document.removeEventListener("visibilitychange", start);
      rest();
    };
  }, [canvas, source, onBare]);

  return <canvas ref={canvas} className="nx-plants" style={style} aria-hidden="true" />;
}
