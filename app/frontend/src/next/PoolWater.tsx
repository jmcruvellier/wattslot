// L'eau de la piscine et sa margelle, dessinées par la carte graphique dans le plan du sol : vue de
// biais, une eau en deux dimensions n'avancerait pas dans la longueur du bassin. Elle ne bouge que si
// la pompe tourne, s'il pleut ou s'il y a du vent, jamais page cachée, maison hors de l'écran, ou si l'appareil
// demande moins de mouvement.

import { useEffect, useRef } from "react";

import { GROUND, motionOf, POOL, POOL_BOX, type Motion, type Water } from "./basin";
import { useStill } from "./motion";
import { cancelFrame, fineOf, frameMs, LAST, nextFrame, paceNow, usePace } from "./pace";
import type { Point } from "./roof";
import { swayOf, toward } from "./wind";

const VERTEX = `#version 300 es
in vec2 corner; out vec2 pixel; uniform vec4 box;
void main() { pixel = box.xy + vec2(corner.x * .5 + .5, .5 - corner.y * .5) * box.zw; gl_Position = vec4(corner, 0, 1); }`;

// « along » : la longueur du bassin, de la maison (0) vers le bas de l'écran ; « across » : sa largeur.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 pixel; out vec4 colour;
uniform mat3 toGround;
uniform float wind, blown, time, clock, waves, jet, glint, rain, night;
uniform float alone; // 1 : l'eau sans sa margelle, dessinée à part
uniform vec3 skyLow, skyHigh;
uniform vec4 tone;
const vec2 SIZE = vec2(${GROUND.length.toFixed(1)}, ${GROUND.width.toFixed(1)});
const float RIM = .30, MIDDLE = SIZE.y * .52;

float chance(vec2 q) { q = fract(mod(q, 289.) * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float noise(vec2 q) {
  vec2 i = floor(q), f = fract(q);
  f = f * f * (3. - 2. * f);
  return mix(mix(chance(i), chance(i + vec2(1, 0)), f.x), mix(chance(i + vec2(0, 1)), chance(i + 1.), f.x), f.y);
}
vec2 ground(vec2 q) { vec3 r = toGround * vec3(q, 1); return r.xy / r.z; }
float inside(vec2 g, float margin, vec2 soft) {
  vec2 a = smoothstep(vec2(margin) - soft, vec2(margin) + soft, g) * smoothstep(vec2(margin) - soft, vec2(margin) + soft, SIZE - g);
  return a.x * a.y;
}

// Le refoulement : il part du bord côté maison, s'élargit et s'éteint.
float plume(vec2 g) {
  if (jet <= 0.) return 0.;
  float far = max(0., g.x - RIM), off = (g.y - MIDDLE) / (.16 + .2 * far);
  return exp(-off * off - far * .42) * smoothstep(0., .25, far + .06);
}

// Gouttes de pluie : des ronds qui s'élargissent.
float drops(vec2 g) {
  if (rain <= 0.) return 0.;
  vec2 c = g * 3.2, i = floor(c);
  float all = 0.;
  for (int a = -1; a < 2; a++) for (int b = -1; b < 2; b++) {
    vec2 cell = i + vec2(a, b);
    float beat = clock * .55 + chance(cell + 3.), age = fract(beat), turn = floor(beat);
    float d = length(c - cell - vec2(chance(cell + turn), chance(cell + turn + 7.))) - age * .9;
    all += sin(d * 22.) * exp(-d * d * 60.) * (1. - age);
  }
  return all;
}

// Rides du vent : courtes, par plaques, poussées en travers du bassin, de gauche à droite.
float ripples(vec2 g) {
  if (wind <= 0.) return 0.;
  float gust = smoothstep(.3, .74, noise(vec2(g.y * .9 - blown * .55, g.x * .8 + 4.)) * .7 + noise(vec2(g.y * 2.3 - blown * 1.1, g.x * 1.9)) * .3);
  float bend = noise(g * vec2(1.6, 2.2) - vec2(0, blown * .6)) * 5.;
  float run = .5 * sin(g.y * 18. + g.x * 2.6 + bend - blown * 5.4) + .34 * sin(g.y * 29. - g.x * 4.4 + bend * 1.4 - blown * 7.8 + 1.3)
    + .5 * (noise(vec2(g.x * 5., g.y * 20. - blown * 6.4)) * 2. - 1.);
  return min(wind * 2.5, .35 + wind * .6) * (.12 + .88 * gust) * run * .0062;
}

// Tout avance selon « along », donc dans la longueur.
float height(vec2 g, float ripple) {
  float bend = noise(g * vec2(.5, 1.1)) * 2.4;
  float swell = .50 * sin(g.x * 3.6 + g.y * .7 + bend - time * 2.2)
    + .36 * sin(g.x * 5.1 - g.y * 1.1 + bend * 1.3 - time * 3.1 + 1.7)
    + .26 * sin(g.x * 7.4 + g.y * 1.6 - bend - time * 4.4 + .6)
    + .34 * (noise(g * 3.1 - vec2(time * 1.9, 0)) * 2. - 1.)
    + .20 * (noise(g * 7. - vec2(time * 4.2, -3)) * 2. - 1.);
  float stir = plume(g) * (noise(vec2(g.x * 5. - time * 4.6, g.y * 7.)) + .6 * noise(vec2(g.x * 11. - time * 10., g.y * 13.)) - .8);
  return waves * swell * .05 + jet * stir * .16 + drops(g) * rain * .03 + ripple;
}

// Lumière que les vagues concentrent au fond.
float caustics(vec2 g) {
  vec2 q = (g - vec2(time * .45, 0)) * 2.3;
  float all = 0.;
  for (float k = 1.; k < 4.; k++) {
    q += vec2(sin(q.y * 1.7 + time * .42 * k + k), cos(q.x * 1.5 - time * .3 * k + k * 2.));
    all += 1. / (.35 + abs(sin(q.x) + cos(q.y)) * 2.2);
  }
  return pow(all / 6., 2.);
}

vec3 water(vec2 g, vec2 below, float grain) {
  float step_ = .02, calm = ripples(g), side = ripples(g + vec2(0, step_)), here = height(g, calm);
  vec2 slope = vec2(height(g + vec2(0, step_), side) - here, height(g + vec2(step_, 0), ripples(g + vec2(step_, 0))) - here) / step_; // travers, puis vers nous
  float facing = slope.x * .6 - slope.y * .9;
  vec2 floor_ = below + slope.yx * vec2(.55, .45);
  float deep = 1. - clamp((floor_.x - RIM) / (SIZE.x - 2. * RIM), 0., 1.);
  vec3 bottom = mix(vec3(.45, .83, .86), vec3(.10, .50, .66), .25 + .6 * deep);
  bottom *= .9 + .1 * smoothstep(.02, .05, min(abs(fract(floor_.x * 2.5) - .5), abs(fract(floor_.y * 2.5) - .5)));
  float life = clamp(waves * .9 + jet * .25, 0., 1.2);
  bottom += vec3(.75, .95, .9) * caustics(floor_ + slope.yx * .5) * (.10 + .24 * life) * glint;
  vec3 seen = mix(vec3(.47, .76, .80), bottom, inside(floor_, RIM, vec2(.05)));
  vec3 sky = mix(skyLow, skyHigh, clamp(.35 + slope.y * 1.6 + (SIZE.x - g.x) * .06, 0., 1.));
  vec3 top = mix(seen, sky, clamp(.20 + slope.y * .75 - slope.x * .35, .04, .8));
  top += vec3(1, .97, .88) * smoothstep(.36, .62, facing + .12 * noise(g * 17. - vec2(time * 10., 0))) * .65 * glint * min(1., waves + jet * .4);
  // Le vent accroche la lumière en petits éclats fins, sans écume.
  float lift = (side - calm) / step_;
  top += mix(vec3(1, .98, .92), vec3(.62, .78, 1), night) * smoothstep(.035, .19, lift) * min(.4 + wind * .5, 1.) * mix(1., .62, smoothstep(.85, 1.5, wind)) * (.2 + .22 * night) * max(glint, .35);
  float foam = plume(g) * jet * smoothstep(.62, .9, noise(vec2(g.x * 13. - time * 7.5, g.y * 17.)) * .6 + noise(vec2(g.x * 27. - time * 15.6, g.y * 31.)) * .5);
  top = mix(top, vec3(.93, .98, 1), clamp(foam * .8, 0., .75));
  // Le départ du refoulement : un petit remous près du bord.
  vec2 near = vec2((g.x - RIM - .24) / .30, (g.y - MIDDLE) / .24);
  float start = exp(-dot(near, near)) * min(jet, 1.2) * (.35 + .65 * noise(vec2(g.x * 9. - time * 6., g.y * 9.) + 3. * noise(g * 4. - vec2(time * 2., 0))));
  top = mix(top, mix(vec3(.90, .97, 1), vec3(.62, .78, 1), night), clamp(start * .75, 0., .6));
  // La nuit, des reflets de lune sur les remous : sans eux, une pompe en marche ne se verrait pas.
  top += vec3(.62, .78, 1) * night * (smoothstep(.12, .5, facing) * .55 * min(1., waves)
    + plume(g) * jet * smoothstep(.45, .85, noise(vec2(g.x * 9. - time * 6., g.y * 12.))) * .6);
  return top * (1. - .22 * (1. - smoothstep(RIM, RIM + .22, g.y)));
}

void main() {
  vec2 g = ground(pixel), soft = fwidth(g) * .75 + 1e-4;
  float depth = clamp((pixel.y - 700.) / 120., 0., 1.);
  float basin = inside(g, RIM, soft);
  // L'eau, un peu plus bas que la margelle. Sa finesse se lit avant toute sortie, pour chaque point.
  float low = mix(5., 8., depth);
  vec2 e = ground(pixel - vec2(0, low)), fine = fwidth(e) * .75 + 1e-4;
  if (alone > 0. && basin <= 0.) { colour = vec4(0); return; }
  float slab = inside(g, 0., soft), thick = mix(13., 17., depth), body = slab;
  if (slab < 1.) for (float k = 1.; k < 17.; k++) body = max(body, inside(ground(pixel - vec2(0, thick * k / 16.)), 0., soft));
  float grain = noise(pixel * .9) * .5 + noise(pixel * .33) * .5;
  // Dalles de la margelle, sur le ton de la terrasse, puis leur chant.
  vec2 joint = abs(fract(g / vec2(.625, .6)) - .5) * 2.;
  float sides = step(RIM, g.y) * step(g.y, SIZE.y - RIM);
  float line = mix(smoothstep(1. - soft.x * 3.2, 1., joint.x), smoothstep(1. - soft.y * 3.2, 1., joint.y), sides);
  vec3 stone = vec3(.835, .775, .700) * (.93 + .12 * grain) * (1. - .16 * line);
  vec3 c = mix(vec3(.660, .590, .515) * (.9 + .16 * grain), stone, slab);
  vec3 wall = vec3(.74, .82, .83) * (.86 + .05 * grain);
  float wet = inside(e, RIM, fine);
  if (basin > 0.) c = mix(c, wet > 0. ? mix(wall, water(e, ground(pixel - vec2(0, low + 17.)), grain), wet) : wall, basin);
  c = mix(vec3(dot(c, vec3(.213, .715, .072))), c, tone.w) * tone.rgb;
  if (alone > 0.) { colour = vec4(min(c, 1.), 1) * basin * wet; return; }
  float shade = 0.;
  if (body < 1.) for (float k = 0.; k < 6.; k++) shade += inside(ground(pixel - vec2(-2, thick + 2. + k * 2.6)), 0., vec2(.05));
  colour = vec4(min(c, 1.) * body, body + shade / 6. * .34 * (1. - body));
}`;

/** De l'image de la maison au sol, en colonnes pour la carte graphique. */
function groundOf(corners: readonly Point[]): number[] {
  const { length, width } = GROUND;
  const targets = [[0, 0], [0, width], [length, width], [length, 0]];
  const rows = corners.flatMap(([x, y], index) => {
    const [u, v] = targets[index];
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  for (let column = 0; column < 8; column += 1) {
    let best = column;
    for (let row = column; row < 8; row += 1) if (Math.abs(rows[row][column]) > Math.abs(rows[best][column])) best = row;
    [rows[column], rows[best]] = [rows[best], rows[column]];
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue;
      const share = rows[row][column] / rows[column][column];
      for (let at = column; at < 9; at += 1) rows[row][at] -= share * rows[column][at];
    }
  }
  const [a, b, c, d, e, f, g, h] = rows.map((row, index) => row[8] / row[index]);
  return [a, d, g, b, e, h, c, f, 1];
}

type Paint = (time: number, clock: number, motion: Motion, water: Water, wind: number, blown: number, alone: boolean) => void;

/** ``null`` : pas de carte graphique utilisable, le dessin fixe reste. */
function painter(gl: WebGL2RenderingContext): Paint | null {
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
  const at = (name: string) => gl.getUniformLocation(program, name);
  gl.uniformMatrix3fv(at("toGround"), false, groundOf(POOL));
  gl.uniform4f(at("box"), POOL_BOX.x, POOL_BOX.y, POOL_BOX.width, POOL_BOX.height);
  const [only, wind, blown, time, clock, waves, jet, glint, rain, night, low, high, tone] = ["alone", "wind", "blown", "time", "clock", "waves", "jet", "glint", "rain", "night", "skyLow", "skyHigh", "tone"].map(at);
  return (moved, seconds, motion, water, force, drift, alone) => {
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.uniform1f(only, alone ? 1 : 0);
    gl.uniform1f(wind, force);
    gl.uniform1f(blown, drift);
    gl.uniform1f(time, moved);
    gl.uniform1f(clock, seconds);
    gl.uniform1f(waves, motion.waves);
    gl.uniform1f(jet, motion.jet);
    gl.uniform1f(glint, water.glint);
    gl.uniform1f(rain, water.rain ? 1 : 0);
    gl.uniform1f(night, water.night);
    gl.uniform3fv(low, water.low);
    gl.uniform3fv(high, water.high);
    gl.uniform4fv(tone, water.tone);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

const FOLLOW = 1.4; // par seconde : une vitesse passe à l'autre en deux secondes environ
const LOOP_S = 3600; // au-delà, les nombres de la carte graphique perdraient en finesse

export default function PoolWater({ level, water, wind }: { level: number; water: Water; wind: number }) {
  const calm = useStill();
  const still = usePace() === LAST || calm;
  const canvas = useRef<HTMLCanvasElement>(null);
  const rim = useRef<HTMLCanvasElement>(null);
  const aim = useRef({ level, water, wind });
  const wake = useRef<() => void>(() => undefined);
  const wanted = JSON.stringify({ level, water, wind: still ? 0 : wind });

  useEffect(() => {
    aim.current = JSON.parse(wanted) as { level: number; water: Water; wind: number };
    wake.current();
  }, [wanted]);

  useEffect(() => {
    const element = canvas.current;
    const gl = element?.getContext("webgl2", { alpha: true, antialias: false });
    if (!element || !gl) return;
    let paint = painter(gl);
    let shown = aim.current.level;
    let time = 20;
    let force = 0;
    let blown = 7;
    let before = 0;
    let frame = 0;
    let seen = true;
    let sized = -1;
    let alone = false; // l'eau est moins fine que l'écran : la margelle, nette, est sur sa propre toile
    let laid = "";
    const size = (fine: number) => {
      const [width, height] = [element.clientWidth, element.clientHeight].map((side) => Math.max(1, Math.round(side * fine)));
      if (element.width !== width || element.height !== height) [element.width, element.height] = [width, height];
    };
    const fit = () => {
      const density = Math.min(window.devicePixelRatio || 1, 2);
      sized = paceNow();
      const fine = fineOf("pool", sized, element.clientWidth * density, element.clientHeight * density);
      alone = fine < 1;
      if (!alone && rim.current) delete rim.current.dataset.shown;
      size(density * fine);
    };
    /** La margelle, dessinée une fois en pleine finesse, puis seulement quand la lumière ou la taille change. */
    const lay = (draw: () => void) => {
      const below = rim.current;
      if (!below) return;
      const density = Math.min(window.devicePixelRatio || 1, 2);
      const { tone, night } = aim.current.water;
      const wanted = JSON.stringify([element.clientWidth, element.clientHeight, density, tone, night]);
      below.dataset.shown = "";
      if (laid === wanted) return;
      laid = wanted;
      const [width, height] = [element.width, element.height];
      size(density);
      draw();
      [below.width, below.height] = [element.width, element.height];
      below.getContext("2d")?.drawImage(element, 0, 0);
      [element.width, element.height] = [width, height];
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
      const goal = aim.current;
      const gap = goal.level - shown;
      shown = still || Math.abs(gap) < 0.01 ? goal.level : shown + gap * (1 - Math.exp(-seconds * FOLLOW));
      const motion = motionOf(shown);
      time = (time + seconds * motion.pace) % LOOP_S;
      const gust = swayOf(goal.wind);
      force = still ? 0 : toward(force, gust, seconds);
      blown = (blown + seconds * (0.35 + force * 0.75)) % LOOP_S;
      if (sized !== level) fit();
      const draw = (water: boolean) => paint?.(time, (now / 1000) % LOOP_S, motion, goal.water, force, blown, water);
      if (alone) lay(() => draw(false));
      draw(alone);
      element.dataset.shown = "";
      const moving = !still && (shown > 0 || goal.level > 0 || goal.water.rain || force > 0 || gust > 0);
      before = moving ? now : 0;
      if (moving && seen && !document.hidden) frame = nextFrame(step);
    };
    const start = () => {
      if (!frame) frame = nextFrame(step);
    };
    wake.current = start;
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
    // La carte graphique peut être reprise à la page (veille, trop d'onglets) : le dessin fixe revient.
    const lost = (event: Event) => {
      event.preventDefault();
      paint = null;
      laid = "";
      delete element.dataset.shown;
      if (rim.current) delete rim.current.dataset.shown;
    };
    const back = () => {
      paint = painter(gl);
      start();
    };
    element.addEventListener("webglcontextlost", lost);
    element.addEventListener("webglcontextrestored", back);
    document.addEventListener("visibilitychange", start);
    return () => {
      cancelFrame(frame);
      wake.current = () => undefined;
      resized.disconnect();
      view.disconnect();
      element.removeEventListener("webglcontextlost", lost);
      element.removeEventListener("webglcontextrestored", back);
      document.removeEventListener("visibilitychange", start);
    };
  }, [still]);

  return (
    <>
      <canvas ref={rim} className="nx-pool-water" aria-hidden="true" />
      <canvas ref={canvas} className="nx-pool-water" aria-hidden="true" />
    </>
  );
}
