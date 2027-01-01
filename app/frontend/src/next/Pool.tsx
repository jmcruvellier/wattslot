// La piscine devant la maison de « Maintenant », quand une filtration est déclarée : son eau avance
// selon la vitesse de la pompe, et le vent la ride en travers. Un clic ouvre à droite la fiche de la filtration.

import { lazy, Suspense, useState } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import type { Light, Scene } from "./decor";
import { useHouse } from "./home";
import { readingNote, useNow, watts } from "./instant";
import { unread } from "./installation";
import { usePanel } from "./panel";
import { useOnHouse } from "./place";
import { paceOf, POOL, POOL_BOX, waterOf, type Water } from "./basin";
import { press } from "./press";
import { path, type Point } from "./roof";

const PoolWater = lazy(() => import("./PoolWater"));

const TOUCH: Point[] = [POOL[0], POOL[1], [POOL[2][0] + 60, POOL_BOX.y + POOL_BOX.height + 60], [POOL[3][0] + 120, POOL_BOX.y + POOL_BOX.height + 60], POOL[3]];
/** Le bassin rentré vers son milieu : le bord de l'eau du dessin fixe. */
const WATER: Point[] = [[530, 767], [871, 783], [645, 890], [205, 862]];

/** ``roofed`` : la maison a changé d'image, sa place est à relire. */
export function Pool({ device, light, scene, wind, tone, shade, roofed }: { device: HomeDevice; light: Light | null; scene: Scene; wind: number; tone: Water["tone"] | null; shade?: string; roofed: boolean }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { now } = useNow();
  const { open } = usePanel();
  const [own, style] = useOnHouse<HTMLDivElement>(POOL_BOX, roofed);
  const [pointed, setPointed] = useState(false);

  const pace = paceOf(device, house, now);
  const reading = now?.instant?.devices?.[device.key]?.reading;
  const said =
    pace.watts === null
      ? unread(now, language, t)
      : [pace.level === 0 ? t("pool.off") : [watts(pace.watts, reading), pace.speed].filter(Boolean).join(", "), reading?.old && readingNote(reading, language, t)].filter(Boolean).join(", ");
  return (
    <div ref={own} className="nx-pool" style={style}>
      <svg viewBox={`${POOL_BOX.x} ${POOL_BOX.y} ${POOL_BOX.width} ${POOL_BOX.height}`} aria-hidden="true">
        {/* En attendant l'eau animée, ou sans elle. */}
        <g filter={shade}>
          <polygon className="nx-pool-edge" points={path(POOL.map(([x, y]) => [x, y + 15]))} />
          <polygon className="nx-pool-stone" points={path(POOL)} />
          <polygon className="nx-pool-still" points={path(WATER)} />
        </g>
      </svg>
      <Suspense fallback={null}>
        <PoolWater level={pace.level} water={waterOf(light, scene, tone)} wind={wind} />
      </Suspense>
      <svg viewBox={`${POOL_BOX.x} ${POOL_BOX.y} ${POOL_BOX.width} ${POOL_BOX.height}`}>
        <g
          className="nx-pool-open"
          aria-label={`${device.name} : ${said}`}
          onPointerEnter={() => setPointed(true)}
          onPointerLeave={() => setPointed(false)}
          onFocus={() => setPointed(true)}
          onBlur={() => setPointed(false)}
          {...press(() => open({ kind: "device", device: device.key }))}
        >
          <polygon className="nx-pool-touch" points={path(TOUCH)} />
          <polygon className="nx-pool-hit" points={path(POOL)} />
        </g>
      </svg>
      {pointed && (
        <div className="nx-reading nx-pool-reading" aria-hidden="true">
          <strong>{device.name}</strong>
          <span>{said}</span>
        </div>
      )}
    </div>
  );
}
