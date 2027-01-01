// La pièce derrière la baie vitrée de la maison : chaude le soir et la nuit, éteinte pendant les
// heures de sommeil (sleep.ts). L'image de la maison la montre éclairée : éteinte, elle est
// redessinée plus sombre, puis reçoit la lumière du moment comme le reste. Sous les plantes, que le
// vent peut faire bouger ; rien n'est animé, hors le passage de l'une à l'autre.

import { useEffect, useRef } from "react";

import { useOnHouse } from "./place";
import { BAY, paintUnlit, paintWarm, roomPictures } from "./roomPaint";

/** ``out`` : éteinte. ``glow`` : chaleur du soir, de 0 à 1. ``windy`` : les plantes bougent devant,
 * elles ne sont plus dans l'image. Gardée en place même invisible : le passage se fait en douceur. */
export default function HouseRoom({ out, glow, windy, shade, roofed }: { out: boolean; glow: number; windy: boolean; shade?: string; roofed: boolean }) {
  const [own, style] = useOnHouse<HTMLDivElement>(BAY, roofed);
  const warm = useRef<HTMLCanvasElement>(null);
  const dark = useRef<HTMLCanvasElement>(null);

  // ``out`` aussi : une image manquée est redemandée au passage suivant.
  useEffect(() => {
    let gone = false;
    void roomPictures(windy).then((pictures) => {
      if (gone || !pictures) return;
      paintWarm(warm.current, pictures);
      paintUnlit(dark.current, pictures);
      if (own.current) own.current.dataset.shown = "";
    });
    return () => {
      gone = true;
    };
  }, [windy, out, own]);

  return (
    <div ref={own} className="nx-room" style={style} aria-hidden="true">
      <canvas ref={warm} width={BAY.width} height={BAY.height} style={{ opacity: out ? 0 : glow }} />
      <canvas ref={dark} width={BAY.width} height={BAY.height} style={{ opacity: out ? 1 : 0, filter: shade }} />
    </div>
  );
}
