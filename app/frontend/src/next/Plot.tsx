// Graphique du nouveau design, dessiné à la taille réelle de son cadre : courbes (trait plein
// mesuré, pointillé prévu), colonnes empilées au-dessus et au-dessous de zéro, plage habituelle.
// Toujours un axe vertical avec son unité, et la valeur se lit au doigt, à la souris et au clavier.

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { kwh, percentSign } from "../plan/format";
import { countAxis, curve, envelope, nameMarks, niceStep, placeTip, useSize, type Line, type Reading } from "./plotMath";

export interface Column {
  from: number;
  to: number;
  parts: { key: string; color: string; value: number; outline?: boolean; apart?: boolean; doubt?: boolean; hatched?: boolean }[]; // ``hatched`` : part sans valeur, hachurée ; négative : sous zéro ; contour seul : reconstitué ; ``apart`` : détachée de l'axe ; ``doubt`` : à vérifier
  faded?: boolean; // prévu
  open?: boolean; // période en cours
  chosen?: boolean | "near"; // contour autour de la colonne, sa couleur inchangée ; « near » : liée à celle choisie
}

export interface PlotProps {
  label: string; // nom du graphique pour les lecteurs d'écran
  unit: string; // axe de gauche
  money?: (value: number, digits: number) => string; // graduations en montants, au centime
  domain: [number, number];
  lines?: Line[];
  columns?: Column[];
  hidden?: ReadonlySet<string>; // séries masquées depuis la légende : ni dessinées ni lues ; les échelles et la place restent celles de toutes
  band?: { x: number; low: number; high: number }[]; // plage habituelle, masquée par la série « usual »
  shades?: [number, number][]; // heures creuses
  shadeLabel?: string;
  gaps?: { from: number; to: number; partial: boolean }[]; // sans mesure, ou mesuré en partie
  marks?: { x: number; label: string; key?: string }[]; // repères verticaux nommés ; masqués avec leur série
  live?: { x: number; y: number; label: string; key: string }; // valeur du moment, au bout de la courbe ``key`` ; sans nom, le point seul
  bounds?: number[]; // limites de jours
  heads?: { x: number; title?: string; node: ReactNode }[]; // au-dessus de chaque tranche
  now?: number | null;
  ticks: { x: number; label: string; short?: string }[]; // axe horizontal ; le nom court quand la place manque
  hideTicks?: boolean; // l'axe est écrit par la frise au-dessus
  gutters?: [number, number]; // place des graduations de chaque côté, donnée par la frise
  overlay?: boolean; // l'heure courante est dessinée par la frise
  onPick?: (x: number) => void; // clic ou toucher bref : le détail de la tranche
  pickHint?: string; // ce que ce clic ouvre, dit aux lecteurs d'écran
  picked?: number | null; // tranche dont le détail est ouvert
  read: (x: number) => Reading | null;
  stops: number[]; // positions lues au doigt et au clavier
  min?: number; // plafond minimal de l'axe
  faint?: boolean; // un négatif infime n'ajoute pas de graduation sous zéro
  rules?: number[]; // graduations choisies, des seuils par exemple, à la place des rondes ; zéro s'y ajoute
  range?: [number, number]; // étendue minimale de l'axe, avec ``rules``
  edge?: number; // place des graduations de gauche, au moins : la même pour des graphiques l'un sous l'autre
  signed?: boolean; // « +10 » : des écarts
  flags?: number[]; // un petit triangle au-dessus de ces positions
  span?: { from: number; to: number; text: string; short: string; color: string } | null; // heures marquées d'un trait, dites à côté ; sans rien, sa place reste
  tight?: boolean; // l'axe s'arrête aux valeurs, sans aller à la graduation ronde suivante
  children?: ReactNode;
}

const AXIS = 38; // place des graduations hors du cadre, au moins
const FOOT = 24;
const TOP = 36; // en-tête de chaque tranche : son temps, au-dessus du cadre
const HEAD = 26; // au-dessus de la plus haute graduation : unités et heures creuses, jamais une courbe
const SHADE_CHAR = 6.6; // largeur d'un caractère, au plus grand des petits textes
const BADGE = 34; // demi-largeur de l'heure courante, écrite là par la frise

/** Infobulle de tous les graphiques : à côté du point lu, à la hauteur du pointeur, dans le cadre.
 * ``quiet`` : ce qu'elle lit a déjà son nom pour un lecteur d'écran. */
export function Tip({ reading, quiet, ...place }: { reading: Reading; quiet?: boolean; x: number; y: number; lift: number; width: number; height: number; avoid: number[]; above?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState<{ width: number; height: number; text: string } | null>(null);
  const text = reading.title + reading.rows.map((row) => row.label + (row.until ?? "") + row.value + (row.last ?? "") + (row.planned ?? "")).join();
  useLayoutEffect(() => {
    if (box.current) setOwn({ width: box.current.offsetWidth, height: box.current.offsetHeight, text });
  }, [text]);
  const colored = reading.rows.some((row) => row.color);
  // Mesurée au bord gauche, puis posée : à droite du doigt sans connaître sa largeur, elle dépassait
  // de l'écran, le téléphone rétrécissait la page un instant et celle-ci remontait (31/12/2026).
  const size = own?.text === text ? own : null;
  const { left, top } = size ? placeTip(place, size) : { left: 0, top: 0 };
  return (
    <div ref={box} className="nx-reading" role={quiet ? undefined : "status"} aria-hidden={quiet} data-pair={reading.columns?.length} style={{ left, top, visibility: size ? undefined : "hidden" }}>
      <strong>{reading.title}</strong>
      {reading.columns && (
        <span>
          <em />
          {reading.columns.map((name) => (
            <small key={name}>{name}</small>
          ))}
        </span>
      )}
      {reading.rows.map((row) =>
        reading.columns ? (
          <span key={row.label}>
            <em>
              {colored && <i style={{ background: row.color ?? "none" }} />}
              {row.label}
              {row.until && <small>{row.until}</small>}
            </em>{" "}
            <b>{row.value}</b> {row.last !== undefined && <small>{row.last}</small>} <small>{row.planned}</small>
          </span>
        ) : (
          <span key={row.label}>
            {colored && <i style={{ background: row.color ?? "none" }} />}
            {row.label} <b>{row.value}</b>
          </span>
        ),
      )}
    </div>
  );
}

const NONE: ReadonlySet<string> = new Set();

export default function Plot({
  label,
  unit,
  money,
  domain,
  lines: every = [],
  columns: all = [],
  hidden = NONE,
  band,
  shades = [],
  shadeLabel,
  gaps = [],
  marks: noted = [],
  live,
  bounds = [],
  heads = [],
  now = null,
  ticks,
  hideTicks = false,
  gutters,
  overlay = false,
  onPick,
  pickHint,
  picked = null,
  read,
  stops,
  min = 1,
  faint = false,
  tight = false,
  rules,
  range = [0, 0],
  edge = AXIS,
  signed = false,
  flags = [],
  span,
  children,
}: PlotProps) {
  const id = useId();
  const [size, ref] = useSize();
  const [at, setAt] = useState<number | null>(null);
  const [pointer, setPointer] = useState<{ y: number; touch: boolean } | null>(null);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const lines = every.filter((line) => !hidden.has(line.key));
  const columns = hidden.size === 0 ? all : all.map((column) => ({ ...column, parts: column.parts.filter((part) => !hidden.has(part.key)) }));
  const marks = noted.filter((mark) => mark.key === undefined || !hidden.has(mark.key));
  // Masquer ne change que le dessin : axes, graduations et place sont ceux de toutes les séries.
  // Sinon les autres courbes changeaient d'amplitude sans que leurs valeurs aient changé.
  const right = every.some((line) => line.right && !line.dots);
  const counted = every.find((line) => line.dots);
  const named = shadeLabel !== undefined && shades.length > 0;
  const { zoom } = size;
  const padT = ((gutters || named ? HEAD : noted.length > 0 || span !== undefined ? 24 : 14) + (heads.length > 0 ? TOP : 0)) * zoom;
  const padB = hideTicks ? 1 : FOOT * zoom;
  const height = Math.max(0, size.height - padT - padB);
  const left = every.filter((line) => !line.right).flatMap((line) => line.points.map((point) => point.y ?? 0));
  const above = (list: Column[]) => list.map((column) => column.parts.reduce((sum, part) => sum + Math.max(0, part.value), 0));
  const below = (list: Column[]) => list.map((column) => column.parts.reduce((sum, part) => sum + Math.min(0, part.value), 0));
  const [up, down] = [above(columns), below(columns)]; // hauteurs dessinées
  const high = Math.max(min, ...left, ...above(all), ...(band ?? []).map((item) => item.high));
  const low = Math.min(0, ...below(all), ...left);
  const most = Math.max(2, Math.min(tight ? 7 : 5, Math.floor(height / 42 / zoom)));
  // 0,004 kWh vendu ajoutait une graduation entière : −0,5 pour le réseau, rien pour la maison.
  const hint = faint && low < 0 && -low < niceStep(high, most) * 0.1;
  const step = niceStep(hint ? high : high - low, most, money ? 0.01 : 0);
  const top = rules ? Math.max(high, range[1]) : tight ? high * 1.04 : Math.ceil(high / step - 1e-6) * step;
  const bottom = rules ? Math.min(low, range[0]) : tight ? low * 1.04 : hint ? low : Math.floor(low / step + 1e-6) * step;
  // Un montant a ses centimes, ou aucune décimale : « 0,4 € » se lisait à côté de « 0,20 € ».
  const fine = rules ? (rules.some((value) => value % 1 !== 0) ? 1 : 0) : step % 1 === 0 ? 0 : (step * 10) % 1 === 0 ? 1 : Math.abs(step * 100 - Math.round(step * 100)) < 1e-6 ? 2 : 3;
  const digits = money && fine > 0 ? 2 : fine;
  // La dernière graduation porte l'unité, à la place qu'elle a dans la langue : « €0.40 ».
  const plus = (value: number) => (signed && value > 0 ? "+" : "");
  const topLabel = (value: number) => plus(value) + (money ? money(value, digits) : `${kwh(value, digits)}${unit === "%" ? percentSign() : ` ${unit}`}`);
  const longest = topLabel(Math.max(top, -bottom)).length;
  const rows = Math.max(1, Math.round((top - bottom) / step));
  const counts = counted && countAxis(Math.max(0, ...counted.points.map((point) => point.y ?? 0)), rows);
  const [padL, padR] = gutters ?? [Math.max(edge, longest * 6.8 + 8) * zoom, right ? 50 * zoom : counts ? (String(counts.top).length * 6.8 + 14) * zoom : 8];
  const width = Math.max(0, size.width - padL - padR);
  const sx = (x: number) => padL + ((x - domain[0]) / (domain[1] - domain[0] || 1)) * width;
  const sy = (y: number) => padT + (1 - (y - bottom) / (top - bottom || 1)) * height;
  const sp = (y: number) => padT + (1 - y / 100) * height; // axe de droite
  const sc = (y: number) => padT + (1 - y / (counts?.top ?? 1)) * height; // nombres entiers, à droite
  const scale = (line: Line) => (line.dots ? sc : line.right ? sp : sy);
  const zero = sy(0);
  const crowded = width / (ticks.length || 1) < (Math.max(0, ...ticks.map((tick) => tick.label.length)) * 6.6 + 6) * zoom;
  // Nom des heures creuses, dans chaque plage assez large et à côté de l'heure courante.
  const shadeNames = shades.flatMap(([from, to]) => {
    const [x0, x1, wide] = [sx(from) + 5, sx(to) - 3, (shadeLabel ?? "").length * SHADE_CHAR * zoom];
    const badge = overlay && now !== null ? sx(now) : null;
    const free = (left: number) => badge === null || left > badge + BADGE * zoom || left + wide < badge - BADGE * zoom;
    const left = x1 - x0 < wide ? undefined : [x0, x1 - wide].find(free);
    return named && left !== undefined ? [{ key: from, left }] : [];
  });
  const markNames = nameMarks(
    marks.map((mark) => ({ x: sx(mark.x), wide: mark.label.length * SHADE_CHAR * zoom })),
    [padL, size.width],
    10 * zoom,
  );
  // Texte du trait : à droite, à gauche, ou court quand la place manque des deux côtés.
  const spanned = span && { ...span, x0: sx(span.from) + 1, x1: sx(span.to) - 1 };
  const spanName = spanned && [spanned.text, spanned.short].flatMap((text) => {
    const wide = text.length * SHADE_CHAR * zoom + 8;
    return spanned.x1 + wide <= size.width ? [{ text, left: spanned.x1 + 7 * zoom, side: "after" }] : spanned.x0 - wide >= 0 ? [{ text, left: spanned.x0 - 7 * zoom, side: "before" }] : [];
  })[0];
  // Point du moment : sa valeur à droite. Au bord du cadre, à gauche, mais au-dessus de la courbe,
  // ou au-dessous si elle vient de plus haut : elle ne la cache pas.
  const lively = live && lines.find((line) => line.key === live.key);
  const beside = live && sx(live.x) + (live.label.length * 8 + 14) * zoom > padL + width ? "before" : "after";
  const drawn = lively?.points.at(-2)?.y ?? 0;
  const aside = !live || beside === "after" ? 0 : (drawn > live.y ? 20 : -20) * zoom;
  const levels: number[] = rules ? [...rules, 0].sort((a, b) => a - b) : [];
  if (!rules) for (let value = Math.ceil(bottom / step - 1e-6) * step; value <= top + step / 1000; value += step) levels.push(Math.abs(value) < 1e-9 ? 0 : value);

  const nearest = (x: number) => stops.reduce((best, stop) => (Math.abs(stop - x) < Math.abs(best - x) ? stop : best), stops[0]);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    if (stops.length === 0 || width === 0) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = domain[0] + ((event.clientX - box.left - padL) / width) * (domain[1] - domain[0]);
    setAt(nearest(x));
    setPointer({ y: event.clientY - box.top, touch: event.pointerType !== "mouse" });
  };
  const leave = () => {
    setAt(null);
    setPointer(null);
  };
  // Lue au doigt, la bulle se ferme d'un toucher ailleurs ou d'un défilement : après un glissement,
  // le graphique n'a pas le focus et rien ne la fermait.
  const frame = useRef<HTMLDivElement | null>(null);
  const touched = at !== null && pointer?.touch === true;
  useEffect(() => {
    if (!touched) return;
    const away = (event: globalThis.PointerEvent) => {
      if (frame.current?.contains(event.target as Node)) return;
      setAt(null);
      setPointer(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [touched]);
  const press = (event: PointerEvent<HTMLDivElement>) => {
    pressed.current = { x: event.clientX, y: event.clientY };
    frame.current = event.currentTarget;
    point(event);
  };
  // Glisser le doigt lit les valeurs ; un toucher bref, comme un clic, ouvre le détail.
  const lift = (event: PointerEvent<HTMLDivElement>) => {
    const start = pressed.current;
    pressed.current = null;
    if (!onPick || at === null || !start || event.button > 0 || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return;
    onPick(at);
    if (event.pointerType !== "mouse") leave();
  };
  const onKey = (event: KeyboardEvent) => {
    if (stops.length === 0) return;
    // La lecture part de ce qui est déjà choisi, sinon du début.
    const chosen = picked === null ? -1 : stops.indexOf(nearest(Math.floor(picked) + 0.5));
    const index = at === null ? chosen : stops.indexOf(at);
    setPointer(null);
    if (event.key === "ArrowRight") setAt(stops[Math.min(stops.length - 1, index + 1)]);
    else if (event.key === "ArrowLeft") setAt(stops[Math.max(0, index - 1)]);
    else if (event.key === "Escape" && at !== null) setAt(null);
    else if ((event.key === "Enter" || event.key === " ") && onPick && at !== null) onPick(at);
    else return;
    event.preventDefault();
  };
  const found = at === null ? null : read(at);
  const reading = found && { ...found, rows: found.rows.filter((row) => row.key === undefined || !hidden.has(row.key)) };
  // Hauteur des valeurs lues : l'infobulle ne se pose pas dessus.
  const heights = at === null ? [] : lines.flatMap((line) => {
    const near = line.points.reduce<Line["points"][number] | null>((best, item) => (item.y !== null && (!best || Math.abs(item.x - at) < Math.abs(best.x - at)) ? item : best), null);
    return near?.y == null ? [] : [scale(line)(near.y)];
  });

  return (
    <div
      ref={ref}
      className="nx-plot"
      role="group"
      aria-label={label}
      aria-description={onPick && pickHint}
      tabIndex={0}
      data-pick={onPick ? "" : undefined}
      onPointerDown={press}
      onPointerUp={lift}
      onPointerMove={(event) => (event.pointerType === "mouse" || event.buttons > 0) && point(event)}
      onPointerLeave={(event) => event.pointerType === "mouse" && leave()}
      onPointerCancel={leave}
      onKeyDown={onKey}
      onBlur={leave}
    >
      {width > 0 && height > 0 && (
        <svg width={size.width} height={size.height} aria-hidden="true">
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--nx-sun)" stopOpacity="0.5" />
              <stop offset="1" stopColor="var(--nx-sun)" stopOpacity="0.1" />
            </linearGradient>
            <pattern id={`${id}-gap`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line className="nx-gap-line" x1="0" x2="0" y1="0" y2="7" />
            </pattern>
          </defs>
          {shades.map(([from, to]) => (
            <rect key={from} className="nx-shade" x={sx(from)} y={named ? 0 : padT} width={sx(to) - sx(from)} height={height + (named ? padT : 0)} />
          ))}
          {onPick &&
            [picked, at].map((value, i) =>
              value === null ? null : <rect key={i} className="nx-slice" data-picked={i === 0} x={sx(Math.floor(value))} y={padT} width={sx(1) - sx(0)} height={height} />,
            )}
          {gaps.map((gap) => (
            <rect key={gap.from} x={sx(gap.from)} y={padT} width={sx(gap.to) - sx(gap.from)} height={height} fill={`url(#${id}-gap)`} opacity={gap.partial ? 0.45 : 1} />
          ))}
          {levels.map((value) => (
            <line key={value} className={value === 0 ? "nx-zero" : "nx-rule"} x1={padL} x2={padL + width} y1={sy(value)} y2={sy(value)} />
          ))}
          {bounds.map((x) => (
            <line key={x} className="nx-bound" x1={sx(x)} x2={sx(x)} y1={padT} y2={padT + height} />
          ))}
          {band && band.length > 1 && !hidden.has("usual") && <path className="nx-band" d={envelope(band, sx, sy)} />}
          {columns.map((column, index) => {
            let [above, below] = [0, 0];
            // Presque rien n'est pas rien : une colonne non nulle fait au moins 2,5 px.
            const least = (total: number) => (Math.abs(total) < 0.0001 ? 1 : Math.max(1, 2.5 / Math.abs(sy(0) - sy(total))));
            const [tall, deep] = [least(up[index]), least(down[index])];
            const gap = Math.min(3, (sx(column.to) - sx(column.from)) * 0.16);
            const crown = sy(up[index] * tall);
            return (
              <g key={column.from} opacity={column.faded ? 0.5 : 1}>
                {column.chosen && (
                  <rect className="nx-chosen" data-near={column.chosen === "near" || undefined} x={sx(column.from) + gap / 2 - 1} width={sx(column.to) - sx(column.from) - gap + 2} y={crown - 3} height={sy(down[index] * deep) - crown + 5} rx={3} />
                )}
                {column.open && (up[index] > 0 || down[index] < 0) && (
                  <rect className="nx-open" x={sx(column.from) + gap / 2} width={sx(column.to) - sx(column.from) - gap} y={crown - 4} height={sy(down[index] * deep) - crown + 5} rx={2} />
                )}
                {column.parts.map((part) => {
                  if (part.value === 0) return null;
                  const value = part.value * (part.value > 0 ? tall : deep);
                  const start = value > 0 ? above : below;
                  if (value > 0) above += value;
                  else below += value;
                  const [y0, y1] = [sy(start), sy(start + value)];
                  const tallness = Math.max(0.5, Math.abs(y1 - y0));
                  // L'envoi au réseau s'écarte de l'axe : petit, il soulignait la colonne du dessus.
                  const apart = part.apart ? 2 : 0;
                  return (
                    <rect
                      key={part.key}
                      x={sx(column.from) + gap}
                      width={Math.max(1, sx(column.to) - sx(column.from) - 2 * gap)}
                      y={Math.min(y0, y1) + apart}
                      height={apart ? Math.max(3, tallness - apart) : tallness}
                      {...(part.outline ? { fill: "none", stroke: part.color, strokeWidth: 1.4 } : part.hatched ? { fill: `url(#${id}-gap)` } : part.doubt ? { fill: part.color, fillOpacity: 0.5, stroke: part.color, strokeWidth: 1.4, strokeDasharray: "3 2" } : { fill: part.color })}
                    />
                  );
                })}
              </g>
            );
          })}
          {flags.map((x) => (
            <path key={x} className="nx-flag" d={`M${sx(x) - 4.5 * zoom} ${padT - 11 * zoom}h${9 * zoom}l${-4.5 * zoom} ${7 * zoom}z`} />
          ))}
          {spanned && <path className="nx-span" d={`M${spanned.x0} ${padT - 7 * zoom}v${-6 * zoom}H${spanned.x1}v${6 * zoom}`} stroke={spanned.color} />}
          {lines.map((line) => {
            const paths = curve(line.points, sx, scale(line), line.right ? padT + height : zero, line.dots);
            const dot = Math.max(2, Math.min(4 * zoom, (sx(1) - sx(0)) * 0.24));
            return (
              <g key={line.key} data-weight={line.weight}>
                {line.area && paths.areas.map((area, i) => <path key={i} d={area.d} fill={`url(#${id}-fill)`} opacity={area.measured ? 1 : 0.55} />)}
                {/* Un liseré du fond détache la courbe des colonnes qu'elle traverse. */}
                {line.dots && <path className="nx-line nx-line-halo" d={paths.solid + paths.dashed} />}
                <path className="nx-line" d={paths.solid} stroke={line.color} />
                <path className={`nx-line ${line.dots || line.dashes ? "nx-line-least" : "nx-line-planned"}`} d={paths.dashed} stroke={line.color} />
                {line.marked && line.points.map((item) => item.y !== null && <circle key={item.x} className="nx-dot" cx={sx(item.x)} cy={scale(line)(item.y)} r={3.5 * zoom} style={{ color: line.color }} />)}
                {line.dots &&
                  line.points.map((item) =>
                    item.y === null ? null : (
                      <circle key={item.x} className="nx-dot" data-least={!item.measured || undefined} cx={sx(item.x)} cy={scale(line)(item.y)} r={dot} style={{ color: line.color }} />
                    ),
                  )}
              </g>
            );
          })}
          {marks.map((mark) => (
            <line key={mark.x} className="nx-markline" x1={sx(mark.x)} x2={sx(mark.x)} y1={padT - 4} y2={padT + height} />
          ))}
          {live && lively && <circle className="nx-dot" cx={sx(live.x)} cy={scale(lively)(live.y)} r={5 * zoom} style={{ color: lively.color }} />}
          {now !== null && !overlay && <line className="nx-nowline" x1={sx(now)} x2={sx(now)} y1={padT} y2={padT + height} />}
          {at !== null && <line className="nx-readline" x1={sx(at)} x2={sx(at)} y1={padT} y2={padT + height} />}
        </svg>
      )}
      {width > 0 && height > 0 && (
        <div aria-hidden="true">
          {levels.map((value, i) => {
            const last = i === levels.length - 1;
            return (
              <span key={value} className="nx-axis" style={{ top: sy(value) - (gutters && value === bottom ? 6 * zoom : 0), right: size.width - padL + 6 }}>
                {last && !gutters ? topLabel(value) : plus(value) + kwh(value, digits)}
              </span>
            );
          })}
          {right &&
            [25, 50, 75, 100].map((value) => (
              <span key={value} className="nx-axis nx-axis-right" style={{ top: sp(value), left: padL + width + 6 }}>
                {value}
                {value === 100 && !gutters && percentSign()}
              </span>
            ))}
          {counts?.levels.map((value) => (
            <span key={value} className="nx-axis nx-axis-count" style={{ top: sc(value), left: padL + width + 6 }}>
              {value}
            </span>
          ))}
          {gutters && (
            <span className="nx-axis" style={{ top: 9 * zoom, right: size.width - padL + 6 }}>
              {unit}
            </span>
          )}
          {gutters && right && (
            <span className="nx-axis nx-axis-right" style={{ top: 9 * zoom, left: padL + width + 6 }}>
              %
            </span>
          )}
          {shadeNames.map((item) => (
            <span key={item.key} className="nx-axis" style={{ top: 11 * zoom, left: item.left }}>
              {shadeLabel}
            </span>
          ))}
          {marks.map((mark, i) => (
            <span key={mark.x} className="nx-axis nx-mark-label" data-side={markNames[i].side} style={{ top: 9 * zoom, left: markNames[i].left }}>
              {mark.label}
            </span>
          ))}
          {spanned && spanName && (
            <span className="nx-axis nx-mark-label nx-span-label" data-side={spanName.side} style={{ top: padT - 13 * zoom, left: spanName.left, color: spanned.color }}>
              {spanName.text}
            </span>
          )}
          {live && lively && live.label && (
            <span
              className="nx-axis nx-mark-label nx-live-label"
              data-side={beside}
              style={{ top: Math.max(padT + 9 * zoom, Math.min(padT + height - 9 * zoom, scale(lively)(live.y) + aside)), left: sx(live.x) + (beside === "after" ? 9 : -4) * zoom, color: lively.color }}
            >
              {live.label}
            </span>
          )}
          {heads.map((item) => (
            <span key={item.x} className="nx-axis nx-plot-head" title={item.title} style={{ top: 0, left: sx(item.x) }}>
              {item.node}
            </span>
          ))}
          {!hideTicks &&
            ticks.map((tick) => (
              <span key={tick.x} className="nx-axis nx-tick" style={{ top: padT + height + 13 * zoom, left: sx(tick.x) }}>
                {crowded ? (tick.short ?? tick.label) : tick.label}
              </span>
            ))}
        </div>
      )}
      {reading && at !== null && (
        <Tip x={sx(at)} y={pointer?.y ?? (heights.length > 0 ? Math.min(...heights) : height / 2)} lift={pointer?.touch ? 34 : 12} width={size.width} height={size.height} avoid={heights} reading={reading} />
      )}
      {children}
    </div>
  );
}
