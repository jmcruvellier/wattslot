// Les batteries sur la façade de la maison de « Maintenant » : un coffret mural par batterie, sa jauge, dont la
// couleur suit la charge, et au-dessus ce qu'elle fait. Derrière lui, une lumière monte pendant la charge, descend
// pendant la décharge et l'entoure au repos ; la jauge, elle, ne bouge pas. Elles ouvrent la fiche « Batterie ».

import { useId, useState } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import { percentText } from "../plan/format";
import type { Tone } from "./decor";
import { activityOf, flowState, unread } from "./installation";
import { allOld, readingNote, useNow } from "./instant";
import { usePanel } from "./panel";
import { useOnHouse } from "./place";
import { press } from "./press";
import { boxesOf, chargeOf, fillOf, GAUGE, SCREEN, SIGN, touchOf, WALL } from "./wall";

/** Le niveau reste lisible la nuit : il s'assombrit moins que la maison, sans briller. */
const dimmed = (tone: Tone | null) => (tone ? 1 - 0.3 * (1 - tone[1]) : 1);

const ROUND = 1.5;
const FOOT = GAUGE.y + GAUGE.height;
const SIDE = GAUGE.x + GAUGE.width;

const SHADES: { name: string; x2: number; y2: number; stops: number[] }[] = [
  { name: "face", x2: 1, y2: 0.35, stops: [0, 0.55, 1] },
  { name: "side", x2: 1, y2: 0, stops: [0, 1] },
  { name: "glass", x2: 1, y2: 1, stops: [0, 0.5, 1] },
  { name: "gloss", x2: 1, y2: 0, stops: [0, 0.35, 1] },
];

/** Les dégradés du coffret et de son écran, les mêmes pour toutes les batteries ; leurs couleurs sont dans next.css. */
function Paints({ id }: { id: string }) {
  return (
    <defs>
      {SHADES.map(({ name, x2, y2, stops }) => (
        <linearGradient key={name} id={`${id}-${name}`} className={`nx-battery-${name}`} x1="0" y1="0" x2={x2} y2={y2}>
          {stops.map((at) => (
            <stop key={at} offset={at} />
          ))}
        </linearGradient>
      ))}
      <radialGradient id={`${id}-halo`} className="nx-battery-glow">
        {[0, 0.68, 1].map((at) => (
          <stop key={at} offset={at} />
        ))}
      </radialGradient>
      <pattern id={`${id}-old`} patternUnits="userSpaceOnUse" x={GAUGE.x} y={GAUGE.y} width={GAUGE.width} height={10.5}>
        <path className="nx-battery-hatch" d={`M0 8.25L${GAUGE.width} 2.25`} />
      </pattern>
    </defs>
  );
}

/** Le coffret : sa face, son flanc droit, son capot du bas. ``lit`` : avec son écran. */
function Case({ id, lit }: { id: string; lit: boolean }) {
  return (
    <>
      <rect className="nx-battery-shadow" x={6} y={7} width={47} height={80} rx={6} />
      <path d="M44 2.5q2 0 3 1l2 2.2q1 1 1 2.6V78q0 1.6-1 2.6l-2 2q-1 1-3 1H6q-2 0-3-1l-1.5-1.6H44z" fill={`url(#${id}-side)`} />
      <rect className="nx-battery-box" x={0} y={1} width={46} height={81} rx={5} fill={`url(#${id}-face)`} />
      <path className="nx-battery-edge" d="M1 76V6q0-4 4-4h36" />
      <path className="nx-battery-seam" d="M.5 70.5h45" />
      <path className="nx-battery-seam" d="M.5 71.4h45" />
      {/* Pas encore lue : sans son écran, qui vide dirait 0 %. */}
      {lit && (
        <>
          <rect className="nx-battery-screen" {...SCREEN} rx={3.5} fill={`url(#${id}-glass)`} />
          <rect className="nx-battery-window" {...GAUGE} rx={ROUND} />
        </>
      )}
    </>
  );
}

/** La lumière posée sur le mur, derrière le coffret. Sa vitesse ne dit pas la puissance : on la prendrait pour
 * celle du remplissage. ``turn`` : chaque batterie un peu après la précédente, jamais toutes ensemble. */
function Halo({ id, activity, turn }: { id: string; activity: NonNullable<ReturnType<typeof activityOf>>; turn: number }) {
  return (
    <g className="nx-battery-halo" data-way={activity} style={{ animationDelay: `${-0.35 * turn}s` }}>
      {activity === "idle" ? <rect x={-7} y={-6} width={63} height={96} rx={12} /> : <ellipse cx={24} cy={42} rx={46} ry={34} fill={`url(#${id}-halo)`} />}
    </g>
  );
}

/** ``stale`` : plus rien de récent dans la maison ; le dernier niveau connu, sans sa couleur. */
function Level({ id, level, stale }: { id: string; level: number | null; stale: boolean }) {
  // Sans relevé, une jauge barrée : vide, elle dirait 0 %.
  if (level === null) return <path className="nx-battery-unread" d={`M${GAUGE.x + 2} ${FOOT - 3}L${SIDE - 2} ${GAUGE.y + 3}`} />;
  const full = fillOf(level, GAUGE.height);
  const own = { x: GAUGE.x, y: FOOT - full, width: GAUGE.width, height: full, rx: Math.min(ROUND, full / 2) };
  return (
    <>
      <rect className="nx-battery-level" data-charge={stale ? "old" : chargeOf(level)} {...own} />
      <rect {...own} fill={`url(#${id}-gloss)`} />
      {[25, 50, 75].map((mark) => (
        <path key={mark} className="nx-battery-tick" data-full={mark < level || undefined} d={`M${SIDE} ${FOOT - (GAUGE.height * mark) / 100}h-6`} />
      ))}
      {stale && <rect {...own} fill={`url(#${id}-old)`} />}
    </>
  );
}

/** Ce que fait la batterie ; rien quand personne ne le mesure. */
function Sign({ activity, old }: { activity: ReturnType<typeof activityOf>; old: boolean }) {
  const { x, y } = SIGN;
  if (old) return <path className="nx-battery-clock" d={`M${x - 4} ${y}a4 4 0 1 1 8 0a4 4 0 1 1-8 0M${x} ${y - 2.2}V${y}h2`} />;
  if (activity === null) return null;
  if (activity === "idle") return <rect className="nx-battery-idle" x={x - 6} y={y - 1} width={12} height={2} rx={1} />;
  const tip = activity === "charging" ? -1.75 : 1.75;
  return (
    <>
      <rect className="nx-battery-lamp" x={x - 10.5} y={y - 4} width={21} height={8} rx={2.5} />
      <path className="nx-battery-way" data-way={activity} d={`M${x - 5} ${y - tip}L${x} ${y + tip}L${x + 5} ${y - tip}`} />
      {/* À la place de la plaque quand le coffret est tout petit. */}
      <path className="nx-battery-short" d={`M${x - 9} ${y - 2.6 * tip}L${x} ${y + 2.6 * tip}L${x + 9} ${y - 2.6 * tip}Z`} />
    </>
  );
}

/** ``roofed`` : la maison a changé d'image, sa place est à relire. */
export function HouseBatteries({ devices, tone, shade, roofed }: { devices: HomeDevice[]; tone: Tone | null; shade?: string; roofed: boolean }) {
  const { language, t } = useI18n();
  const { now, loading } = useNow();
  const { open } = usePanel();
  const [own, style] = useOnHouse<HTMLDivElement>(WALL, roofed);
  const [pointed, setPointed] = useState(false);
  const id = useId();

  const instant = now?.instant;
  const stale = allOld(now);
  const read = devices.map((device) => {
    const found = now?.batteries?.find((item) => item.key === device.key);
    const level = found?.soc_percent ?? null;
    const flow = found?.power_w ?? null;
    const reading = instant?.batteries?.find((item) => item.key === device.key)?.reading;
    // Tout est ancien : l'heure de son relevé ou de celui de l'ensemble, jamais ce qu'elle faisait alors.
    const state = stale ? (readingNote(reading ?? instant?.readings?.battery, language, t) ?? unread(now, language, t)) : flowState(flow, level, now, reading, language, t);
    const said = level !== null ? `${percentText(level)}, ${state}` : flow !== null ? state : loading ? t("next.loading") : unread(now, language, t);
    return { device, level, said, activity: activityOf(flow), old: stale || reading?.old === true };
  });
  const boxes = boxesOf(devices.length);
  const touch = touchOf(devices.length);
  return (
    <div ref={own} className="nx-batteries" style={style}>
      <svg viewBox={`${WALL.x} ${WALL.y} ${WALL.width} ${WALL.height}`} data-dark={(tone !== null && tone[1] < 0.7) || undefined}>
        <Paints id={id} />
        {!loading && (
          <g>
            {boxes.map(({ x, y }, index) => {
              const { device, activity, old } = read[index];
              // Ce qu'elle faisait n'est pas ce qu'elle fait : sans relevé récent, pas de lumière.
              return (
                activity !== null && !old && (
                  <g key={device.key} transform={`translate(${x} ${y})`}>
                    <Halo key={activity} id={id} activity={activity} turn={index} />
                  </g>
                )
              );
            })}
          </g>
        )}
        <g filter={shade}>
          {/* Donne au filtre de la nuit de quoi garder les ombres entières. */}
          <rect {...touch} fill="none" />
          {boxes.map(({ x, y }) => (
            <g key={`${x} ${y}`} transform={`translate(${x} ${y})`}>
              <Case id={id} lit={!loading} />
            </g>
          ))}
        </g>
        {!loading && (
          <g opacity={dimmed(tone)}>
            {boxes.map(({ x, y }, index) => {
              const { device, level, activity, old } = read[index];
              return (
                <g key={device.key} transform={`translate(${x} ${y})`}>
                  <Level id={id} level={level} stale={stale} />
                  {(level !== null || activity !== null) && <Sign activity={activity} old={old} />}
                </g>
              );
            })}
          </g>
        )}
        <g
          className="nx-batteries-open"
          aria-label={read.map(({ device, said }) => `${device.name} : ${said}`).join(", ")}
          onPointerEnter={() => setPointed(true)}
          onPointerLeave={() => setPointed(false)}
          onFocus={() => setPointed(true)}
          onBlur={() => setPointed(false)}
          {...press(() => open({ kind: "energy", which: "battery" }))}
        >
          <rect className="nx-battery-touch" {...touch} />
          {boxes.map((box) => (
            <rect key={`${box.x} ${box.y}`} className="nx-battery-hit" {...box} rx={5} />
          ))}
        </g>
      </svg>
      {pointed && (
        <div className="nx-reading nx-batteries-reading" data-both={devices.length > 2 || undefined} aria-hidden="true">
          {read.map(({ device, said }) => (
            <span key={device.key}>
              <strong>{device.name}</strong>
              <b>{said}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
