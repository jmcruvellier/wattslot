// La maison de « Maintenant » quand ses panneaux sont déclarés : le toit nu, les panneaux de
// l'image à leur place, et sur chacun la part de sa puissance maximale. Un clic sur un panneau ouvre
// à droite la fiche de son installation ; sur téléphone, trop petits pour être visés, ils ouvrent ensemble la
// liste des installations.

import { useEffect, useId, useState } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import { shareText } from "../plan/format";
import plain from "./assets/house-plain.webp";
import solar from "./assets/house-solar.webp";
import { useGlide } from "./glide";
import { useHouse } from "./home";
import { ownNow } from "./installation";
import { useNow } from "./instant";
import { usePanel } from "./panel";
import { Pictured } from "./Pictured";
import { press } from "./press";
import { gauge, HEIGHT, path, shareOf, WIDTH, type RoofGroup, type RoofPanel } from "./roof";
import { useShell } from "./shell";

/** Vrai quand la maison nue et l'image des panneaux sont là toutes les deux : l'une sans l'autre
 * montrait des panneaux dans le vide (31/12/2026). Une image illisible n'attend pas. */
function usePictures(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let waiting = 2;
    let gone = false;
    const done = () => {
      waiting -= 1;
      if (waiting === 0 && !gone) setReady(true);
    };
    for (const source of [plain, solar]) {
      const image = new Image();
      image.onload = image.onerror = done;
      image.src = source;
    }
    return () => {
      gone = true;
    };
  }, []);
  return ready;
}

/** Les panneaux d'un groupe, pris dans l'image de la maison et posés à leur place, sur leur ombre et
 * leur tranche. */
function Laid({ group: { shadows, outlines, panels } }: { group: RoofGroup }) {
  const clip = useId();
  return (
    <>
      {shadows.map((points) => (
        <polygon key={path(points)} className="nx-roof-shadow" points={path(points)} />
      ))}
      {outlines.map((points) => (
        <polygon key={path(points)} className="nx-roof-edge" points={path(points)} />
      ))}
      {panels.map(({ corners, place }, index) => (
        <g key={path(corners)} clipPath={`url("#${clip}-${index}")`}>
          <clipPath id={`${clip}-${index}`}>
            <polygon points={path(corners)} />
          </clipPath>
          <image href={solar} width={WIDTH} height={HEIGHT} transform={place} />
        </g>
      ))}
    </>
  );
}

function Filled({ corners, share }: { corners: RoofPanel["corners"]; share: number | null }) {
  const level = useGlide(share);
  if (level === null) return null;
  const { empty, line } = gauge(corners, level);
  return (
    <>
      {empty && <polygon className="nx-roof-empty" points={path(empty)} />}
      {line && <polyline className="nx-roof-level" points={path(line)} />}
    </>
  );
}

/** Le toit seul, avec un groupe mis en avant : l'aperçu de sa place. ``ringed`` : l'installation ouverte. */
export function RoofPreview({ groups, shown, ringed, label }: { groups: RoofGroup[]; shown: number; ringed: string; label: string }) {
  const house = useHouse();
  const { devices } = useShell();
  const { now } = useNow();
  const ready = usePictures();
  return (
    <svg className="nx-roof-preview" data-ready={ready} viewBox="110 85 860 255" role="img" aria-label={label}>
      <image href={plain} width={WIDTH} height={HEIGHT} />
      {groups.map((group, index) => (
        <g key={group.location} data-dim={index !== shown}>
          <Laid group={group} />
          {group.panels.map(({ device, corners }) => (
            <g key={path(corners)}>
              <Filled corners={corners} share={shareOf(device, house, now, devices)} />
              {device.key === ringed && <polygon className="nx-roof-ring" points={path(corners)} />}
            </g>
          ))}
        </g>
      ))}
    </svg>
  );
}

/** ``bare`` : la maison sans ses plantes, quand elles bougent devant. ``shade`` : le filtre de la lumière du moment (``Shade``) ; ce qui se touche reste hors de lui. */
export function RoofedHouse({ groups, bare, shade }: { groups: RoofGroup[]; bare: string | null; shade?: string }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { devices } = useShell();
  const { now } = useNow();
  const { open: show } = usePanel();
  const ready = usePictures();
  const panels = groups.flatMap((group) => group.panels);
  const owners = [...new Set(panels.map((panel) => panel.device))];
  const open = (device: HomeDevice) => show({ kind: "device", device: device.key });
  const said = (device: HomeDevice, share: number | null) => {
    const { value, state } = ownNow(device, house, now, devices, language, t);
    return [value ?? state, share !== null && shareText(share * 100)].filter(Boolean).join(", ");
  };
  // La bulle des graphiques, sous les panneaux survolés ou choisis au clavier.
  const [pointed, setPointed] = useState<{ key: string; left: number; top: number } | null>(null);
  const point = (key: string, panel: SVGGElement) => {
    const frame = panel.ownerSVGElement?.parentElement?.getBoundingClientRect();
    const box = panel.getBoundingClientRect();
    if (frame) setPointed({ key, left: box.left + box.width / 2 - frame.left, top: box.bottom - frame.top });
  };
  const read = owners.find((device) => device.key === pointed?.key);
  return (
    <>
    <svg className="nx-roofed" data-ready={ready} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMax meet" width={WIDTH} height={HEIGHT} role="group" aria-label={t("roof.title")}>
      <g filter={shade}>
        <Pictured as="image" source={plain} bare={bare} />
        {groups.map((group) => (
          <Laid key={group.location} group={group} />
        ))}
      </g>
      {owners.map((device) => {
        const share = shareOf(device, house, now, devices);
        const name = `${device.name} : ${said(device, share)}`;
        return (
          <g
            key={device.key}
            className="nx-roof-panel"
            aria-label={name}
            onPointerEnter={(event) => point(device.key, event.currentTarget)}
            onPointerLeave={() => setPointed(null)}
            onFocus={(event) => point(device.key, event.currentTarget)}
            onBlur={() => setPointed(null)}
            {...press(() => open(device))}
          >
            {panels
              .filter((panel) => panel.device === device)
              .map(({ corners }) => (
                <g key={path(corners)}>
                  <Filled corners={corners} share={share} />
                  <polygon className="nx-roof-hit" points={path(corners)} />
                </g>
              ))}
          </g>
        );
      })}
      <g
        className="nx-roof-all"
        aria-label={t("roof.open")}
        {...press(() => (owners.length > 1 ? show({ kind: "energy", which: "sun", tab: "parts" }) : open(owners[0])))}
      >
        {groups.flatMap((group) => group.outlines).map((points) => (
          <polygon key={path(points)} className="nx-roof-hit" points={path(points)} />
        ))}
      </g>
    </svg>
    {read && pointed && (
      <div className="nx-reading nx-roof-reading" aria-hidden="true" style={{ left: pointed.left, top: pointed.top }}>
        <strong>{read.name}</strong>
        <span>{said(read, shareOf(read, house, now, devices))}</span>
      </div>
    )}
    </>
  );
}
