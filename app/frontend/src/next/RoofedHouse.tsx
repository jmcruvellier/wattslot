// La maison de « Maintenant » quand ses panneaux sont déclarés : le toit nu, les panneaux de
// l'image à leur place, et sur chacun la part de sa puissance maximale. Un clic sur un panneau ouvre
// la fiche de son installation ; sur téléphone, trop petits pour être visés, ils ouvrent ensemble la
// liste des installations.

import { useId, type KeyboardEvent } from "react";

import type { HomeDevice } from "../home/types";
import { useI18n } from "../i18n/I18nProvider";
import { shareText } from "../plan/format";
import plain from "./assets/house-plain.webp";
import solar from "./assets/house-solar.webp";
import { useHouse } from "./home";
import { groupKey, ownNow } from "./installation";
import { useNow } from "./instant";
import { usePanel } from "./panel";
import { gauge, HEIGHT, path, shareOf, WIDTH, type RoofGroup } from "./roof";
import { useShell } from "./shell";

const press = (run: () => void) => ({
  role: "button",
  tabIndex: 0,
  onClick: run,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    run();
  },
});

export function RoofedHouse({ groups }: { groups: RoofGroup[] }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { devices } = useShell();
  const { now } = useNow();
  const { go } = usePanel();
  const clip = useId();
  const panels = groups.flatMap((group) => group.panels);
  const owners = [...new Set(panels.map((panel) => panel.device))];
  const open = (device: HomeDevice) => go({ view: "devices", device: device.key, tab: null });
  const said = (device: HomeDevice, share: number | null) => {
    const { value, state } = ownNow(device, house, now, devices, language, t);
    return `${device.name} : ${[value ?? state, share !== null && shareText(share * 100)].filter(Boolean).join(", ")}`;
  };
  return (
    <svg className="nx-roofed" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH} height={HEIGHT} role="group" aria-label={t("roof.title")}>
      <image href={plain} width={WIDTH} height={HEIGHT} />
      {groups.map(({ location, shift: [x, y], outlines }, index) => (
        <g key={location}>
          <clipPath id={`${clip}${index}`}>
            {outlines.map((points) => (
              <polygon key={path(points)} points={path(points)} />
            ))}
          </clipPath>
          <image href={solar} x={x} y={y} width={WIDTH} height={HEIGHT} clipPath={`url("#${clip}${index}")`} />
        </g>
      ))}
      {owners.map((device) => {
        const share = shareOf(device, house, now, devices);
        const name = said(device, share);
        return (
          <g key={device.key} className="nx-roof-panel" aria-label={name} {...press(() => open(device))}>
            <title>{name}</title>
            {panels
              .filter((panel) => panel.device === device)
              .map(({ corners }) => {
                const { empty, line } = share === null ? { empty: null, line: null } : gauge(corners, share);
                return (
                  <g key={path(corners)}>
                    {empty && <polygon className="nx-roof-empty" points={path(empty)} />}
                    {line && <polyline className="nx-roof-level" points={path(line)} />}
                    <polygon className="nx-roof-hit" points={path(corners)} />
                  </g>
                );
              })}
          </g>
        );
      })}
      <g
        className="nx-roof-all"
        aria-label={t("roof.open")}
        {...press(() => (owners.length > 1 ? go({ view: "devices", device: groupKey("sun"), tab: "parts" }) : open(owners[0])))}
      >
        {groups.flatMap((group) => group.outlines).map((points) => (
          <polygon key={path(points)} className="nx-roof-hit" points={path(points)} />
        ))}
      </g>
    </svg>
  );
}
