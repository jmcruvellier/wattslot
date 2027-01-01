// L'image de la maison, et par-dessus la même sans ses plantes quand le vent les fait bouger. L'originale
// ne se cache qu'une fois l'autre affichée : rien ne clignote.

import { useState, type CSSProperties } from "react";

import { HEIGHT, WIDTH } from "./roof";

/** ``as`` : « image » dans un dessin, « img » dans la page. */
export function Pictured({ as, source, bare, waiting, style }: { as: "image" | "img"; source: string; bare: string | null; waiting?: boolean; style?: CSSProperties }) {
  const [ready, setReady] = useState<string | null>(null);
  if (bare === null && ready !== null) setReady(null); // la prochaine sera à attendre de nouveau
  const hidden: CSSProperties | undefined = bare !== null && ready === bare ? { ...style, visibility: "hidden" } : style;
  const size = { width: WIDTH, height: HEIGHT };
  return as === "image" ? (
    <>
      <image href={source} {...size} style={hidden} />
      {bare && <image key={bare} href={bare} {...size} style={style} onLoad={() => setReady(bare)} />}
    </>
  ) : (
    <>
      <img src={source} {...size} alt="" data-waiting={waiting || undefined} style={hidden} />
      {bare && <img key={bare} src={bare} {...size} alt="" style={style} onLoad={() => setReady(bare)} />}
    </>
  );
}
