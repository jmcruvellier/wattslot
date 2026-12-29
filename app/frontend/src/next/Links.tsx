// Liaisons de la frise entre les cycles de deux équipements qui se suivent (le sèche-linge après
// le lave-linge), comme dans la 1.0.4. Les lignes n'ont pas toutes la même hauteur : leurs pistes
// sont mesurées.

import { useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "../i18n/I18nProvider";
import { linkShapes } from "../plan/timelineLinks";
import type { Timeline } from "../plan/types";
import { linkPath, type Track } from "./linkPath";
import type { DayRow } from "./model";

const NONE: Track = { top: 0, height: 0 };

export default function Links({ timeline, rows }: { timeline: Timeline; rows: DayRow[] }) {
  const { t } = useI18n();
  const ref = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState<{ width: number; tracks: Track[] }>({ width: 0, tracks: [] });
  const order = rows.map((row) => row.id).join("|");
  useLayoutEffect(() => {
    const body = ref.current?.parentElement;
    if (!body) return;
    const measure = () => {
      const tracks = [...body.querySelectorAll<HTMLElement>(".nx-rows > .nx-row > .nx-track")];
      setSize({
        width: tracks[0]?.clientWidth ?? 0,
        tracks: tracks.map((track) => ({ top: (track.parentElement?.offsetTop ?? 0) + track.offsetTop, height: track.offsetHeight })),
      });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [order]);

  const place = (device: string) => rows.findIndex((row) => row.device === device && !row.sub && !row.charge);
  const drawn = [...linkShapes(timeline)].flatMap(([target, shapes]) => {
    const source = timeline.rows.find((row) => row.device === target)?.follows;
    const [from, to] = [source ? place(source) : -1, place(target)];
    if (from < 0 || to < 0) return [];
    return shapes.map((shape) => ({ shape, from, to }));
  });
  if (drawn.length === 0) return null;
  const said = new Set(drawn.map(({ from, to }) => `${rows[to].name} ${t("plan.timeline.follows", { device: rows[from].name })}`));
  return (
    <svg ref={ref} className="nx-links" role="img" aria-label={[...said].join(", ")}>
      {drawn.map(({ shape, from, to }) => (
        <path
          key={`${to}-${shape.from}-${shape.to}`}
          data-planned={!shape.started}
          d={linkPath(shape, size.width, size.tracks[from] ?? NONE, size.tracks[to] ?? NONE)}
        />
      ))}
    </svg>
  );
}
