// Les batteries sur la façade de la maison de « Maintenant » : un boîtier et une jauge par batterie,
// dont la couleur suit la charge, sans mouvement. La charge et la décharge se lisent dans l'angle « Batterie », dont elles ouvrent la fiche.

import { useState } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import { percentText } from "../plan/format";
import type { Tone } from "./decor";
import { unread } from "./installation";
import { readingNote, useNow } from "./instant";
import { usePanel } from "./panel";
import { useOnHouse } from "./place";
import { press } from "./press";
import { boxesOf, chargeOf, fillOf, gaugeOf, touchOf, WALL } from "./wall";

/** Le niveau reste lisible la nuit : il s'assombrit moins que la maison, sans briller. */
const dimmed = (tone: Tone | null) => (tone ? 1 - 0.3 * (1 - tone[1]) : 1);

/** ``roofed`` : la maison a changé d'image, sa place est à relire. */
export function HouseBatteries({ devices, tone, shade, roofed }: { devices: HomeDevice[]; tone: Tone | null; shade?: string; roofed: boolean }) {
  const { language, t } = useI18n();
  const { now, loading } = useNow();
  const { open } = usePanel();
  const [own, style] = useOnHouse<HTMLDivElement>(WALL, roofed);
  const [pointed, setPointed] = useState(false);

  const instant = now?.instant;
  const read = devices.map((device) => {
    const level = now?.batteries?.find((item) => item.key === device.key)?.soc_percent ?? null;
    // Ancien, le sien ou celui de toutes : la liaison perdue vieillit l'ensemble.
    const old = [instant?.batteries?.find((item) => item.key === device.key)?.reading, instant?.readings?.battery].find((item) => item?.old);
    return { device, level, said: level !== null ? [percentText(level), readingNote(old, language, t)].filter(Boolean).join(", ") : loading ? t("next.loading") : unread(now, language, t) };
  });
  const boxes = boxesOf(devices.length);
  return (
    <div ref={own} className="nx-batteries" style={style}>
      <svg viewBox={`${WALL.x} ${WALL.y} ${WALL.width} ${WALL.height}`}>
        <g filter={shade}>
          {boxes.map((box) => (
            <g key={`${box.x} ${box.y}`}>
              <rect className="nx-battery-shadow" {...box} x={box.x + 3} y={box.y + 4} rx={5} />
              <rect className="nx-battery-side" {...box} x={box.x + 2} y={box.y + 1} rx={4} />
              <rect className="nx-battery-box" {...box} rx={4} />
              {/* Pas encore lue : sans sa fenêtre, qui vide dirait 0 %. */}
              {!loading && <rect className="nx-battery-window" {...gaugeOf(box)} rx={2} />}
            </g>
          ))}
        </g>
        <g opacity={dimmed(tone)}>
          {boxes.map((box, index) => {
            const { x, y, width, height } = gaugeOf(box);
            const { device, level } = read[index];
            const full = fillOf(level ?? 0, height - 2);
            if (level !== null) return <rect key={device.key} className="nx-battery-level" data-charge={chargeOf(level)} x={x + 1} y={y + height - 1 - full} width={width - 2} height={full} rx={Math.min(2, full / 2)} />;
            // Sans relevé, une jauge barrée : vide, elle dirait 0 %.
            return loading ? null : <path key={device.key} className="nx-battery-unread" d={`M${x + 4} ${y + height - 5}L${x + width - 4} ${y + 5}`} />;
          })}
        </g>
        <g
          className="nx-batteries-open"
          aria-label={read.map(({ device, said }) => `${device.name} : ${said}`).join(", ")}
          onPointerEnter={() => setPointed(true)}
          onPointerLeave={() => setPointed(false)}
          onFocus={() => setPointed(true)}
          onBlur={() => setPointed(false)}
          {...press(() => open({ kind: "energy", which: "battery" }))}
        >
          <rect className="nx-battery-touch" {...touchOf(devices.length)} />
          {boxes.map((box) => (
            <rect key={`${box.x} ${box.y}`} className="nx-battery-hit" {...box} rx={4} />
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
