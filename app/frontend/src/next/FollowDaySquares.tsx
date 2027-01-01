// Suivi, en vue Jour : un carré par jour, coloré selon sa fiabilité. Le carré choisit le jour ; la bulle
// de l'application dit lequel est sous la souris, sous le doigt ou au clavier.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { LEVEL_COLOR } from "./criteriaOf";
import { useDates } from "./followDates";
import type { Group } from "./followDays";
import { Tip } from "./Plot";
import { roomAbove, useTipClosing } from "./tip";
import { Plain } from "./ui";

export default function DaySquares({ groups, chosen, label, onPick }: { groups: Group[]; chosen: number; label: string; onPick: (group: Group) => void }) {
  const { t } = useI18n();
  const dates = useDates("day");
  const frame = useRef<HTMLDivElement>(null);
  const pointer = useRef<string>("");
  const [read, setRead] = useState<{ index: number; by: "mouse" | "touch" | "keys" } | null>(null);
  const [place, setPlace] = useState<{ x: number; width: number; height: number; above: number } | null>(null);
  const index = read && read.index < groups.length ? read.index : null;
  const close = () => setRead(null);
  // La souris partie, la bulle revient au carré que le clavier tient encore.
  const leave = () => {
    const held = [...(frame.current?.querySelectorAll("button") ?? [])].findIndex((one) => one.matches(":focus-visible"));
    setRead(held < 0 ? null : { index: held, by: "keys" });
  };
  useTipClosing(frame, { open: index !== null, touch: read?.by === "touch" }, close);
  // Mesurée après le rendu : choisir un jour peut changer la hauteur du verdict, au-dessus.
  useLayoutEffect(() => {
    const [row, square] = [frame.current, index === null ? null : frame.current?.querySelectorAll("button")[index]];
    if (!row || !square) return setPlace(null);
    const [box, own] = [row.getBoundingClientRect(), square.getBoundingClientRect()];
    setPlace({ x: own.left + own.width / 2 - box.left, width: box.width, height: box.height, above: roomAbove(row) });
  }, [index, chosen]);
  // Au survol, le clavier est peut-être ailleurs : Échap s'écoute sur la page.
  useEffect(() => {
    if (index === null) return;
    const escape = (event: KeyboardEvent) => event.key === "Escape" && setRead(null);
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [index]);
  const said = groups.map((one) => {
    const level = one.days[0]?.level ?? null;
    return { level, name: dates.name(one.start), value: t(level ? `next.precision_level.${level}` : "next.follow.unjudged") };
  });
  return (
    <div ref={frame} className="nx-follow-days" role="group" aria-label={label} style={{ "--days": groups.length } as CSSProperties} onPointerLeave={() => read?.by === "mouse" && leave()}>
      {groups.map((one, at) => {
        const { level, name, value } = said[at];
        return (
          <Plain
            key={one.start}
            aria-pressed={at === chosen}
            aria-label={t("next.follow.pair", { name, value })}
            data-level={level ?? "none"}
            data-read={at === index || undefined}
            style={level ? { background: LEVEL_COLOR[level] } : undefined}
            onPointerEnter={(event) => event.pointerType === "mouse" && setRead({ index: at, by: "mouse" })}
            onPointerDown={(event) => (pointer.current = event.pointerType)}
            onFocus={(event) => event.target.matches(":focus-visible") && setRead({ index: at, by: "keys" })}
            onBlur={() => read?.by === "keys" && close()}
            onClick={(event) => {
              // Au doigt, la bulle vient avec le choix : un défilement n'ouvre rien.
              if (event.detail > 0 && pointer.current !== "mouse") setRead({ index: at, by: "touch" });
              onPick(one);
            }}
          />
        );
      })}
      {index !== null && place && (
        <Tip {...place} y={0} lift={0} avoid={[]} quiet reading={{ title: said[index].name, rows: [{ label: said[index].value, value: "", color: said[index].level ? LEVEL_COLOR[said[index].level] : "var(--level-none)" }] }} />
      )}
    </div>
  );
}
