// Un jour tel que l'affichent Maintenant, Journée et Semaine : ses courbes heure par heure et une
// ligne par équipement, d'après le bilan du jour (house_history) et la vue du plan. Le mesuré et
// le prévu restent distincts, et une valeur inconnue reste nulle.

import { clock, duration, endClock, kwh, percent, percentText, power, shareText } from "../plan/format";
import type { Language } from "../i18n/translate";
import { rowLabel } from "../plan/batteryLabel";
import type { BatteryCurve, Bar, CardLine, ConfirmedStart, DayView, DeviceStatus, LineKey, Now, TimelineRow } from "../plan/types";
import { energyGap, energyNumber, shownGap } from "./units";
import { shiftDay, type Balance, type CycleRecord, type LatestCycle, type PowerPoint, type DayReport, type DaySum, type ReportHour, type Usual } from "./data";
import { pastBars } from "./doneCycles";
import { keyOf, kindOf, type House } from "./home";
import { levelPoints, meanPoints, openMean, openNet, openOf, readHour, type HourLine } from "./openHours";
import type { Line, LinePoint, Reading } from "./plotMath";

type T = (key: string, params?: Record<string, string | number>) => string;

export type SegState = "done" | "running" | "waiting" | "planned" | "confirmed" | "ended" | "missed" | "proposed" | "programmed" | "estimated" | "usual" | "told" | "skipped"; // ended : « Fait », sans cycle mesuré ; confirmed : « C'est lancé », pas encore détecté ; les deux suivants : charge complète ; les quatre derniers : équipement sans capteur, estimé, prévu d'habitude, annoncé, annoncé à l'arrêt

export interface Seg {
  start: number;
  end: number; // au-delà de 24 : la fin est le lendemain
  kwh: number;
  total: number | null; // en cours : l'énergie prévue du cycle entier
  state: SegState;
  sign: 1 | -1 | 0; // batterie : charge, décharge
  cycle: string | null; // identité du cycle, pour ses actions
  request?: string | null; // uid de sa demande
  carried: boolean; // suite d'un cycle commencé la veille
  since?: number | null; // départ la veille, en heure d'horloge
  whole?: number | null; // parti la veille : l'énergie du cycle entier
  due?: number | null; // en marche : sa fin prévue, si elle est connue, même dépassée
  text?: string; // à la place de l'énergie
  full?: boolean; // charge complète, sur la ligne de la batterie
  mode?: string | null; // vitesse d'une marche continue (filtration), telle que l'utilisateur l'a nommée
  shared?: boolean; // plusieurs équipements sans capteur, partage inconnu
  speed?: number | null; // son rang, 0 pour la moins puissante : sa couleur
}

export type RowState = "running" | "waiting" | "confirmed" | "planned" | "late" | "done" | "missed" | "none";

/** Heures où l'état d'une batterie est connu : mesurées, ou prévues par le plan. */
export interface Known {
  start: number;
  end: number;
  planned: boolean;
}

export interface DayRow {
  id: string;
  name: string;
  device: string;
  key: string | null; // équipement de la maison ; aucun pour l'ensemble des batteries
  kind: string | null;
  type: TimelineRow["kind"] | "unmetered";
  sub: boolean; // une batterie parmi plusieurs
  known?: Known[]; // batterie : heures où son état est connu, d'où ses repos
  behind?: Seg[]; // charge complète, derrière des blocs prévus aux mêmes heures
  full?: string[]; // charge complète du jour, à dire à côté du nom
  segs: Seg[];
  state: RowState;
  when: string; // « 10h à 13h », « en cours, jusqu'à 14h45 »
  start: number | null; // heure du départ retenu, pour l'ordre et les résumés
  over?: { due: number; minutes: number }; // en marche au-delà de sa fin prévue, qui n'est plus annoncée
  eve?: { start: number; kwh: number | null }; // cycle parti la veille : son départ, toute son énergie
  end: number | null;
  follows: string | null;
  cost?: number | null; // équipement sans capteur : son coût estimé
  still?: number | null; // dit « Fait » mais consomme encore : sa puissance (W)
}

const EPS = 1 / 120;
const OVER_MIN = 5; // en dessous, un cycle finit à l'heure

function seg(bar: Bar, state: SegState, extra: Partial<Seg> = {}): Seg {
  return {
    start: bar.start_hour,
    end: bar.end_hour,
    kwh: bar.energy_kwh,
    total: null,
    state,
    sign: bar.action === "charge" ? 1 : bar.action === "discharge" ? -1 : 0,
    cycle: bar.cycle ?? null,
    request: bar.request ?? null,
    carried: bar.carried ?? false,
    ...(bar.mode ? { mode: bar.mode, speed: bar.speed ?? null } : {}),
    ...extra,
  };
}

/** Couleur d'une vitesse : au-delà de la troisième, celle de la plus puissante. */
export const speedOf = (item: Seg): number | undefined => (item.speed == null ? undefined : Math.min(item.speed, 2));

export const speedColor = (speed: number | null | undefined): string | null => (speed == null ? null : `var(--nx-speed-${Math.min(speed, 2)})`);

/** Vitesses vues dans la journée, de la moins à la plus puissante. */
export function powerSpeeds(points: PowerPoint[]): PowerPoint[] {
  const seen = new Map(points.filter((point) => point.speed !== null).map((point) => [point.speed, point]));
  return [...seen.values()].sort((a, b) => (a.speed ?? 0) - (b.speed ?? 0));
}

/** La courbe du jour coupée à chaque changement de vitesse. Le trait qui relie deux
 * vitesses est à la plus puissante : un pic garde sa couleur des deux côtés. Rien ne les relie là où
 * les mesures manquent. */
export function powerRuns(points: PowerPoint[]): { from: number; point: PowerPoint; points: LinePoint[] }[] {
  const runs: { from: number; point: PowerPoint; points: LinePoint[] }[] = [];
  let last: PowerPoint | null = null;
  for (const point of points) {
    const at = { x: point.hour, y: point.watts, measured: true };
    const joined = last !== null && point.hour - last.hour < 0.125; // un pas de cinq minutes, le dernier compris
    const run = runs[runs.length - 1];
    if (last && joined && (last.speed === point.speed || point.watts < last.watts)) run.points.push(at);
    if (!last || !joined || last.speed !== point.speed) {
      const before = last !== null && joined && point.watts >= last.watts ? [{ x: last.hour, y: last.watts, measured: true }] : [];
      runs.push({ from: point.hour, point, points: [...before, at] });
    }
    last = point;
  }
  return runs;
}

/** Partie d'un bloc prévu qui reste à venir après ``from``, son énergie au prorata. */
function remaining(bar: Bar, from: number): Bar | null {
  if (bar.end_hour <= from + EPS) return null;
  if (bar.start_hour >= from) return bar;
  const length = bar.end_hour - bar.start_hour;
  return { ...bar, start_hour: from, energy_kwh: (bar.energy_kwh * (bar.end_hour - from)) / length };
}

function cycleSegs(row: TimelineRow, statuses: DeviceStatus[], confirmed: ReadonlySet<string>, now: number | null): Seg[] {
  const segs: Seg[] = [];
  const used = new Set<Bar>();
  const planned = row.planned.filter((bar) => !bar.carried);
  for (const bar of planned) {
    const status = statuses.find((item) => item.device === (bar.cycle ?? row.device));
    const start = status?.actual_start_min ?? null;
    const actual =
      start === null ? undefined : row.actual.find((item) => Math.abs(item.start_hour * 60 - start) < 1);
    if (actual && status) {
      used.add(actual);
      const length = bar.end_hour - bar.start_hour;
      if (status.waiting && status.still_w == null) {
        segs.push(seg(actual, now === null ? "done" : "waiting", { cycle: bar.cycle ?? row.device, request: bar.request ?? null }));
        continue;
      }
      // En cours : la fin prévue est le départ réel et la durée annoncée.
      const due = status.running ? actual.start_hour + length : null;
      const end = Math.max(actual.end_hour, due ?? 0);
      segs.push(
        seg(actual, status.running ? "running" : "done", {
          end,
          due,
          total: status.running ? Math.max(bar.energy_kwh, actual.energy_kwh) : null,
          cycle: bar.cycle ?? row.device,
          request: bar.request ?? null,
        }),
      );
    } else if (!bar.launched) {
      const cycle = bar.cycle ?? row.device;
      const missed = now !== null && bar.end_hour <= now;
      segs.push(seg(bar, status?.ended_min != null ? "ended" : confirmed.has(cycle) ? "confirmed" : missed ? "missed" : "planned", { cycle }));
    }
  }
  for (const bar of row.actual) {
    // Réveils de veille : une activité sans énergie à écrire n'est pas un passage.
    // En marche sans avoir été prévu : sa fin n'est pas connue, elle n'est pas annoncée.
    const running = now !== null && Boolean(bar.running);
    if (used.has(bar) || (!running && bar.energy_kwh < 0.05)) continue;
    const state = running ? (bar.waiting ? "waiting" : "running") : "done";
    // Parti la veille : la fin prévue alors tient toujours.
    const carried = state === "running" && bar.start_hour < 0.1 ? row.planned.find((item) => item.carried) : undefined;
    const due = carried?.end_hour ?? null;
    segs.push(seg(bar, state, { end: Math.max(bar.end_hour, due ?? 0), cycle: null, since: bar.since_hour, whole: bar.whole_kwh, due }));
  }
  // Fin du cycle de la veille, tant que rien de mesuré ne la remplace.
  if (row.actual.length === 0) for (const bar of row.planned) if (bar.carried) segs.push(seg(bar, "planned"));
  return segs.sort((a, b) => a.start - b.start);
}

const SHOWN_KWH = 0.05;

const PAUSE = 5 / 60; // une coupure plus courte ne sépare pas deux marches
const follows = (end: number, start: number) => start - end <= PAUSE + EPS;

/** Mesuré d'une durée à placer (filtration…), un bloc par vitesse. Une marche se juge entière :
 * vingt minutes en silence, ou le démarrage en boost, ne font pas 0,05 kWh à elles seules, et une
 * filtration lancée à la main n'apparaissait qu'une fois en éco (29/12/2026). */
function runtimeSegs(row: TimelineRow, now: number | null): Seg[] {
  const runs: Bar[][] = [];
  for (const bar of [...row.actual].sort((a, b) => a.start_hour - b.start_hour)) {
    const run = runs[runs.length - 1];
    if (run && follows(run[run.length - 1].end_hour, bar.start_hour)) run.push(bar);
    else runs.push([bar]);
  }
  const running = (bar: Bar) => now !== null && Boolean(bar.running);
  // Sa fin prévue : celle des heures prévues qui se suivent depuis maintenant ; aucune sans elles.
  let due: number | null = null;
  for (const bar of [...row.planned].sort((a, b) => a.start_hour - b.start_hour)) {
    if (now !== null && bar.start_hour <= (due ?? now) + EPS && bar.end_hour > now + EPS) due = Math.max(due ?? 0, bar.end_hour);
  }
  return runs
    .filter((run) => run.some(running) || run.reduce((all, bar) => all + bar.energy_kwh, 0) >= SHOWN_KWH)
    .flatMap((run) => run.map((bar) => (running(bar) ? seg(bar, "running", { due }) : seg(bar, "done"))));
}

function flowSegs(row: TimelineRow, now: number | null): Seg[] {
  // Sous 0,05 kWh, l'étiquette dirait « 0,0 kWh ».
  const segs = row.kind === "runtime" ? runtimeSegs(row, now) : row.actual.filter((bar) => bar.energy_kwh >= SHOWN_KWH).map((bar) => seg(bar, "done"));
  if (now === null || row.actual.length === 0 || now > 0) {
    for (const bar of row.planned) {
      const left = now === null ? bar : remaining(bar, now);
      if (left && left.energy_kwh >= SHOWN_KWH) segs.push(seg(left, "planned"));
    }
  }
  return apart(segs).sort((a, b) => a.start - b.start);
}

/** Une décharge au milieu d'une longue charge (ou l'inverse) coupe le bloc qui la contient : les
 * deux se voient. Le serveur coupe déjà le mesuré, chaque morceau avec l'énergie de son compteur ;
 * reste un plan gardé d'avant : l'énergie y est partagée au prorata du temps, jamais répétée. */
function apart(segs: Seg[]): Seg[] {
  return segs.flatMap((outer) => {
    const holes = segs
      .filter((inner) => inner !== outer && inner.sign !== outer.sign && inner.start >= outer.start && inner.end <= outer.end && inner.end - inner.start < outer.end - outer.start)
      .sort((a, b) => a.start - b.start);
    if (holes.length === 0) return [outer];
    const pieces: Seg[] = [];
    let from = outer.start;
    for (const end of [...holes.map((hole) => hole.start), outer.end]) {
      const hole = holes[pieces.length === 0 ? 0 : holes.findIndex((item) => item.start === end)];
      if (end - from > EPS) pieces.push({ ...outer, start: from, end });
      if (hole && hole.start === end) from = hole.end;
    }
    const length = pieces.reduce((all, item) => all + item.end - item.start, 0);
    return pieces.map((item) => ({ ...item, kwh: (outer.kwh * (item.end - item.start)) / length }));
  });
}

const JOIN = 0.05; // trois minutes : à l'échelle d'un jour, deux blocs se touchent

/** Côtés où un bloc en touche un autre, ou le recouvre : ses coins y sont droits, seules les
 * extrémités d'une suite de blocs sont arrondies. */
export function joints(segs: Pick<Seg, "start" | "end">[]): ("start" | "end" | "both" | undefined)[] {
  return segs.map((item) => {
    const before = segs.some((other) => other.start < item.start && other.end >= item.start - JOIN);
    const after = segs.some((other) => other.end > item.end && other.start <= item.end + JOIN);
    return before && after ? "both" : before ? "start" : after ? "end" : undefined;
  });
}

/** Fin dessinée de chaque bloc : jusqu'au bloc suivant s'ils se touchent, sans fente d'une minute
 * entre deux relevés. Les heures écrites restent celles du bloc. */
export function drawnEnds(segs: Pick<Seg, "start" | "end">[]): number[] {
  return segs.map((item) => {
    const next = segs.map((other) => other.start).filter((start) => start > item.end && start <= item.end + JOIN);
    return next.length ? Math.min(...next) : item.end;
  });
}

/** Heures dont le niveau est relevé (l'heure ouverte, jusqu'à son dernier relevé), puis celles du
 * plan. Une heure sans relevé n'est ni l'un ni l'autre : elle ne se dira jamais « au repos ». */
function knownHours(report: DayReport | undefined, now: number | null, curve?: BatteryCurve): Known[] {
  const found: Known[] = [];
  const add = (start: number, end: number, planned: boolean) => {
    const last = found[found.length - 1];
    if (end - start <= EPS) return;
    if (last && last.planned === planned && start - last.end <= EPS) last.end = end;
    else found.push({ start, end, planned });
  };
  for (const item of report?.hours ?? []) {
    const { hour } = item;
    const measured = item.measured && (curve ? curve.actual[hour] : item.soc_percent) != null;
    const own = curve && report?.battery_levels?.find((one) => one.key === curve.key && one.phase === curve.phase)?.now;
    const level = curve ? own : openOf(report, item)?.soc;
    if (measured) add(hour, hour + 1, false);
    else if (level && level.until > hour) add(hour, Math.min(hour + 1, level.until), false);
    if (report?.when === "past" || item.measured || (curve ? curve.planned?.[hour] : item.soc_percent) == null) continue;
    add(Math.max(hour, now ?? 0), hour + 1, true);
  }
  return found;
}

/** Repos d'une batterie : ce qui reste des heures connues une fois ôtés ses blocs. Sous trois
 * minutes, les blocs voisins sont dessinés collés : rien à montrer. */
export function rests(row: Pick<DayRow, "known" | "segs" | "behind">): Known[] {
  const busy = [...row.segs, ...(row.behind ?? [])].sort((a, b) => a.start - b.start);
  return (row.known ?? []).flatMap((span) => {
    const free: Known[] = [];
    let from = span.start;
    for (const item of [...busy, { start: span.end, end: span.end }]) {
      const to = Math.min(item.start, span.end);
      if (to - from > JOIN) free.push({ ...span, start: from, end: to });
      from = Math.max(from, item.end);
    }
    return free;
  });
}

/** Place de l'énergie de chaque bloc : dedans, à droite, à gauche, ou nulle part si elle
 * recouvrait un autre bloc ou une autre étiquette. ``char`` : largeur moyenne d'un caractère ;
 * ``now`` : trait de l'heure courante, et ``links`` : fins d'où part une liaison, évités si
 * l'autre côté est libre. */
export function labelSides(segs: Seg[], width: number, t: T, char = 6.8, now: number | null = null, links: number[] = []): ("in" | "right" | "left" | null)[] {
  const x = (hour: number) => (Math.max(0, Math.min(24, hour)) / 24) * width;
  let busy = 0; // bord droit de ce qui est déjà écrit
  return segs.map((item, index) => {
    const [from, to] = [x(item.start), Math.max(x(item.end), x(item.start) + 2)];
    const previous = Math.max(busy, index > 0 ? x(segs[index - 1].end) : 0);
    busy = Math.max(busy, to);
    const size = segLabel(item, t).length * char;
    // Sur des hachures, l'énergie ne se lit pas : toujours à côté.
    if (to - from >= size + 6 && !isEstimate(item)) return "in";
    const limit = index + 1 < segs.length ? x(segs[index + 1].start) : width;
    const left = from - size - 12 >= previous;
    const crossed = now !== null && x(now) > to && x(now) < to + size + 12;
    const linked = links.some((hour) => Math.abs(hour - item.end) < 2 * EPS);
    if (to + size + 12 <= limit && !((crossed || linked) && left)) {
      busy = to + size + 12;
      return "right";
    }
    return left ? "left" : null;
  });
}

/** Horaire de ce qu'explique le plan, avec les mots de la frise. Un cycle parmi plusieurs du même
 * appareil a le sien ; une filtration en plusieurs plages les donne toutes, là où la frise n'écrit
 * que son premier départ et sa dernière fin. */
export function explainedWhen(row: DayRow, name: string, view: DayView, now: number | null, language: Language, t: T, past = false): string {
  if (row.type === "cycle") {
    const own = row.segs.filter((item) => item.cycle === name);
    if (own.length === 0 || own.length === row.segs.length) return row.when;
    return describe({ ...row, segs: own }, language, t, now, view.confirmed_starts ?? [], view.timeline.statuses, past).when;
  }
  if (row.type !== "runtime") return row.when;
  const spans: { start: number; end: number }[] = [];
  for (const item of row.segs) {
    const last = spans[spans.length - 1];
    if (last && follows(last.end, item.start)) last.end = Math.max(last.end, item.end);
    else spans.push({ start: item.start, end: item.end });
  }
  return spans.length > 1 ? new Intl.ListFormat(language).format(spans.map((item) => span(item.start, item.end, language, t, past))) : row.when;
}

/** État d'un cycle du jour (« Sèche-linge #2 » compris), sinon celui de son appareil. */
export function cycleState(rows: DayRow[], cycle: string): RowState | null {
  const row = rows.find((item) => item.device === cycle.replace(/ #\d+$/, ""));
  if (!row) return null;
  const found = row.segs.find((item) => item.cycle === cycle)?.state;
  return found === "running" || found === "waiting" || found === "confirmed" || found === "done" || found === "missed" ? found : found === "ended" ? "done" : row.segs.length > 1 && found ? "planned" : row.state;
}

/** Part écoulée d'un cycle en marche. Parti la veille, ou fini le lendemain, il passe minuit. */
export function elapsed(row: DayRow, now: number): number {
  if (row.start === null || row.end === null) return 0;
  const start = row.start > row.end ? row.start - 24 : row.start;
  const at = row.end > 24 && now + 24 < row.end ? now + 24 : now;
  return Math.max(0, Math.min(1, (at - start) / (row.end - start)));
}

/** « 10h à 13h » ; une fin après minuit dit « demain », ou « le lendemain » d'un jour passé, dont le
 * départ la veille ne se dit pas « hier ». */
export function span(start: number, end: number, language: Language, t: T, past = false, since?: number | null): string {
  if (past && end > 24 + EPS) return t("next.span", { start: clock(start * 60, language), end: t("next.asked.next_day", { time: clock(end * 60, language) }) });
  const params = { start: since == null ? clock(start * 60, language) : `${clock(since * 60, language)} (${t(past ? "next.day_before" : "next.eve")})`, end: endClock(end * 60, language) };
  return t(end > 24 + EPS ? "next.span_next_day" : "next.span", params);
}

/** Départ d'une marche continue : elle change de vitesse sans s'arrêter, il est celui du premier
 * de ses blocs. */
function runStart(segs: Seg[], last: Seg, start = last.start): number {
  for (const item of segs.slice(0, segs.indexOf(last)).reverse()) if (follows(item.end, start)) start = item.start;
  return start;
}

function describe(row: DayRow, language: Language, t: T, now: number | null, starts: readonly ConfirmedStart[] = [], statuses: readonly DeviceStatus[] = [], past = false): DayRow {
  const { segs } = row;
  if (segs.length === 0) return row;
  const running = segs.find((item) => item.state === "running");
  const active = running ?? segs.find((item) => item.state === "waiting");
  if (active?.since != null) row = { ...row, eve: { start: active.since, kwh: active.whole ?? null } };
  if (running) {
    const status = statuses.find((item) => item.device === running.cycle);
    if (status?.still_w != null)
      return {
        ...row,
        state: "running",
        start: running.start,
        end: running.end,
        still: status.still_w,
        when: t("starts.still_said", { time: clock(status.ended_min ?? 0, language), power: power(status.still_w) }),
      };
    const begun = running.since ?? running.start;
    const start = row.type === "runtime" ? runStart(segs, running, begun) : begun;
    const due = running.due ?? null;
    const minutes = due !== null && now !== null ? Math.round((now - due) * 60) : 0;
    if (due !== null && minutes < OVER_MIN)
      return { ...row, state: "running", start, end: due, when: t("next.running_until", { time: clock(due * 60, language) }) };
    const since = t(running.since != null ? "next.running_since_eve" : "next.running_since", { time: clock(start * 60, language) });
    if (due === null) return { ...row, state: "running", start, end: null, when: since };
    // Plus long que prévu : dit, sans alerte. Sans cela, la fin prévue disparaissait sans un mot, ou
    // reculait avec l'heure (29/12/2026).
    return { ...row, state: "running", start, end: null, over: { due, minutes }, when: t("next.running_over", { since, length: duration(minutes, language) }) };
  }
  // Il ne consomme plus, mais une reprise continuerait le même cycle : ni « en marche » ni « terminé ».
  const waiting = segs.find((item) => item.state === "waiting");
  if (waiting) return { ...row, state: "waiting", start: waiting.since ?? waiting.start, end: waiting.end, when: t("next.cycle_stopped", { time: clock(waiting.end * 60, language) }) };
  const said = segs.find((item) => item.state === "confirmed");
  if (said) {
    const at = starts.find((item) => item.device === said.cycle)?.at_min ?? 0;
    return { ...row, state: "confirmed", start: said.start, end: said.end, when: t("starts.state_at", { time: clock(at, language) }) };
  }
  const planned = segs.find((item) => item.state === "planned" && !item.carried);
  const over = segs.filter((item) => item.state === "done" || item.state === "ended").at(-1);
  if (!planned && over?.state === "ended") {
    // « Fait » sans mesure : fini pour l'utilisateur, et rien n'est inventé du cycle.
    const at = statuses.find((item) => item.device === over.cycle)?.ended_min ?? 0;
    return { ...row, state: "done", start: over.start, end: over.end, when: t("starts.ended_unseen", { time: clock(at, language) }) };
  }
  const chosen = planned ?? over ?? segs[segs.length - 1];
  const late = planned !== undefined && row.type === "cycle" && now !== null && planned.start + EPS < now;
  const state: RowState = late ? "late" : planned ? "planned" : chosen.state === "done" ? "done" : chosen.state === "missed" ? "missed" : "planned";
  const shown = row.type === "cycle" ? segs : [{ ...chosen, start: segs[0].start, end: Math.max(...segs.map((s) => s.end)) }];
  const texts = shown.slice(0, 2).map((item) => span(item.start, item.end, language, t, past, item.since));
  if (shown.length > 2) texts.push(t("next.more", { count: shown.length - 2 }));
  let when = texts.join(", ");
  if (state === "missed") when = t("next.not_started", { time: clock(chosen.start * 60, language) });
  if (state === "late") when = t("next.late_since", { time: clock(chosen.start * 60, language) });
  // Sa dernière vitesse seule disait « 13h12, terminé » d'une filtration partie à 12h45 (29/12/2026).
  const start = row.type === "runtime" && state === "done" ? runStart(segs, chosen) : chosen.start;
  return { ...row, state, when, start, end: chosen.end };
}

const STEADY_POINTS = 2; // une batterie au repos perd un ou deux points dans la journée

/** Niveau d'une batterie qui n'a presque pas bougé du jour ; ``null`` sinon, ou s'il en manque une
 * heure. Son maximum n'a alors pas d'heure : restée entre 11 et 13 %, elle était dite « au plus haut
 * 13 % à 11h15 » (17/11/2026). */
function steadyLevel(hours: (number | null)[], others: (number | null | undefined)[]): number | null {
  if (hours.length === 0 || hours.includes(null)) return null;
  const known = [...hours, ...others].filter((level) => level != null);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  return high - low <= STEADY_POINTS ? (low + high) / 2 : null;
}

/** Le même, pour toute la maison : départ et maximum relevé compris. */
export const steadyDay = (report: DayReport | undefined): number | null =>
  report ? steadyLevel(report.hours.map((item) => item.soc_percent), [report.soc_start_percent, report.soc_max_percent]) : null;

const steadyText = (level: number, t: T) => t("next.steady_at", { percent: percent(level) });

/** Quand la batterie est pleine, ou son niveau le plus haut du jour. */
export function batteryText(levels: (number | null)[], language: Language, t: T, midnight: number | null = null): string {
  const steady = steadyLevel(levels, [midnight]);
  if (steady !== null) return steadyText(steady, t);
  // Niveaux aux heures rondes, minuit d'abord : à égalité, le plus haut est celui du départ.
  const all = [midnight, ...levels];
  let top = -1;
  all.forEach((level, hour) => {
    if (level !== null && level > (all[top] ?? -1)) top = hour;
  });
  if (top < 0) return "";
  const time = endClock(top * 60, language);
  const level = all[top] ?? 0;
  return level >= 99.5 ? t("next.full_at", { time }) : t("next.highest_at", { percent: percent(level), time });
}

/** Niveau le plus haut de la maison ce jour-là : le maximum relevé, pas celui d'une fin d'heure. */
export function peakText(report: DayReport | undefined, language: Language, t: T): string {
  if (report?.soc_max_percent == null) return batteryText(report?.hours.map((item) => item.soc_percent) ?? [], language, t, report?.soc_start_percent);
  const steady = steadyDay(report);
  if (steady !== null) return steadyText(steady, t);
  const time = endClock((report.soc_max_hour ?? 0) * 60, language);
  return report.soc_max_percent >= 99.5 ? t("next.full_at", { time }) : t("next.highest_at", { percent: percent(report.soc_max_percent), time });
}

/** Le même texte pour un groupe de batteries (une phase) ou une seule : niveaux mesurés, puis prévus. */
function curveText(view: DayView, match: (curve: BatteryCurve) => boolean, language: Language, t: T): string {
  const found = (view.battery_curves ?? []).find(match);
  return found ? batteryText(found.actual.map((level, hour) => level ?? found.planned?.[hour] ?? null), language, t, found.midnight_percent) : "";
}

export function dayRows(
  report: DayReport | undefined,
  view: DayView | undefined,
  house: House,
  now: number | null, // heure courante, seulement pour aujourd'hui
  language: Language,
  t: T,
): DayRow[] {
  const past = report?.when === "past";
  const base = (id: string, name: string, device: string, type: TimelineRow["kind"], key: string | null, kind: string | null): DayRow => ({
    id,
    name,
    device,
    key,
    kind,
    type,
    sub: false,
    segs: [],
    state: "none",
    when: "",
    start: null,
    end: null,
    follows: null,
  });
  if (!view) {
    const kept = [...(report?.rows ?? [])].sort((a, b) => Number(a.kind === "battery") - Number(b.kind === "battery"));
    // Le niveau noté est celui de toute la maison : il ne dit rien d'une batterie parmi d'autres.
    const alone = kept.filter((row) => row.kind === "battery").length === 1;
    return kept.map((row) => {
      const found = base(row.key, row.device, row.device, row.kind, row.key, kindOf(house, row.key) ?? row.type);
      const measured = past && row.kind === "cycle" ? pastBars(row.actual, row.key, report?.cycles) : row.actual;
      const bars = measured.filter((bar) => bar.energy_kwh >= (SHOWN_KWH));
      const next = describe({ ...found, segs: apart(bars.map((bar) => seg(bar, "done", bar.since_hour == null ? {} : { since: bar.since_hour, whole: bar.whole_kwh }))).sort((a, b) => a.start - b.start) }, language, t, null, [], [], past);
      return row.kind === "battery" ? { ...next, when: alone ? peakText(report, language, t) : "", known: alone ? knownHours(report, null) : [] } : next;
    });
  }
  // Une journée finie dont le plan n'est pas encore refait n'a plus rien à venir : ses blocs prévus
  // recouvraient les mesurés, et leurs énergies s'écrivaient l'une sur l'autre.
  const limit = past || (report?.when === "today" && now === null) ? 24 : now;
  const statuses = past ? view.timeline.statuses.map((item) => ({ ...item, running: false, waiting: false })) : view.timeline.statuses;
  const starts = view.confirmed_starts ?? [];
  const confirmed = new Set(starts.map((item) => item.device));
  // Batteries en bas, comme dans la maquette : les appareils à lancer d'abord.
  // Une maison dont la batterie vient d'être retirée garde sa ligne dans le plan du jour.
  const ordered = view.timeline.rows
    .filter((row) => row.kind !== "battery" || house.battery)
    .sort((a, b) => Number(a.kind === "battery") - Number(b.kind === "battery"));
  return ordered.flatMap((given) => {
    const battery = given.kind === "battery";
    const key = battery ? null : keyOf(house, given.device);
    const row = past && given.kind === "cycle" ? { ...given, actual: pastBars(given.actual, key, report?.cycles) } : given;
    const found = base(
      battery ? `battery-${row.phase ?? "all"}` : row.device,
      rowLabel(row, t),
      row.device,
      row.kind,
      key,
      battery ? "Battery" : ((key && kindOf(house, key)) ?? row.type ?? null),
    );
    const segs = row.kind === "cycle" ? cycleSegs(row, statuses, confirmed, limit) : flowSegs(row, limit);
    const next = { ...describe({ ...found, segs }, language, t, past ? null : now, starts, statuses, past), follows: row.follows ?? null };
    if (!battery) return [next];
    next.when =
      row.phase == null ? peakText(report, language, t) : curveText(view, (curve) => curve.phase === row.phase && curve.key === null, language, t);
    const group = row.phase == null ? undefined : view.battery_curves?.find((curve) => curve.phase === row.phase && curve.key === null);
    next.known = row.phase != null && !group ? [] : knownHours(report, past ? null : now, group);
    const own = (key: string) => view.battery_curves?.find((curve) => curve.key === key);
    const tracks = (row.batteries ?? []).map((track) => ({
      ...describe(
        {
          ...base(track.key, track.name, track.name, "battery" as const, track.key, "Battery"),
          segs: track.actual.filter((bar) => bar.energy_kwh >= SHOWN_KWH).map((bar) => seg(bar, "done" as const)),
        },
        language,
        t,
        null,
      ),
      sub: true,
      known: own(track.key) ? knownHours(report, past ? null : now, own(track.key)) : [],
      when: curveText(view, (curve) => curve.key === track.key, language, t),
    }));
    return tracks.length > 1 ? [next, ...tracks] : [next];
  });
}

export const COLORS = {
  sun: "var(--nx-sun)",
  home: "var(--nx-home)",
  battery: "var(--nx-battery)",
  grid: "var(--nx-grid)",
};

/** Puissance moyenne d'une heure, au milieu de l'heure ; niveau de la batterie, à sa fin. */
export function dayLines(report: DayReport | undefined, house: { solar: boolean; battery: boolean }, t: T): Line[] {
  if (!report) return [];
  const mid = (key: "production" | "consumption", value: (hour: ReportHour) => number | null): LinePoint[] => {
    const points = report.hours.flatMap((item): LinePoint[] => {
      const kwh = value(item);
      const point: LinePoint = { x: item.hour + 0.5, y: kwh === null ? null : kwh / (item.span ?? 1), measured: item.measured, span: [item.hour, item.hour + 1] };
      return meanPoints(point, openMean(openOf(report, item), key));
    });
    // La courbe touche les bords du jour : la première et la dernière heure connues s'y prolongent.
    const [first, last] = [points[0], points[points.length - 1]];
    return first && last ? [...(first.x > 0 ? [{ ...first, x: 0 }] : []), ...points, { ...last, x: 24 }] : points;
  };
  const lines: Line[] = [];
  if (house.solar) lines.push({ key: "sun", label: t("next.solar_production"), color: COLORS.sun, unit: "kW", area: true, points: mid("production", (h) => h.production_kwh) });
  lines.push({ key: "home", label: t("next.consumption"), color: COLORS.home, unit: "kW", points: mid("consumption", (h) => h.consumption_kwh) });
  if (house.battery) {
    lines.push({
      key: "battery",
      label: t("next.battery_percent"),
      color: COLORS.battery,
      unit: "%",
      right: true,
      points: [
        { x: 0, y: report.soc_start_percent, measured: report.when !== "future" && report.soc_start_measured !== false },
        ...report.hours.flatMap((item) => levelPoints({ x: item.hour + 1, y: item.soc_percent, measured: item.measured, span: [item.hour, item.hour + 1] }, openOf(report, item)?.soc)),
      ],
    });
  }
  return lines.filter((line) => line.points.some((point) => point.y !== null));
}

/** Plages d'heures creuses, en heures. */
export function offPeak(hours: ReportHour[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const item of hours) {
    if (!item.off_peak) continue;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === item.hour) last[1] = item.hour + 1;
    else ranges.push([item.hour, item.hour + 1]);
  }
  // Tout le jour au même prix bas : rien à distinguer.
  return ranges.length === 1 && ranges[0][0] === 0 && ranges[0][1] === 24 ? [] : ranges;
}

/** Somme des valeurs connues ; inconnue si aucune ne l'est. */
export function sum(...values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  return known.length === 0 ? null : known.reduce((all, value) => all + value, 0);
}

/** Équipement sans capteur : son énergie n'est jamais une mesure. */
export const isEstimate = ({ state }: Pick<Seg, "state">) => state === "estimated" || state === "usual" || state === "told" || state === "skipped";

export function segLabel(item: Seg, t: T): string {
  if (item.text) return item.text;
  // Sous 1 kWh, un cycle au centième, comme sur sa fiche : 0,48 y devenait « 0,5 ».
  const digits = item.sign === 0 && item.kwh < 0.995 ? 2 : 1;
  const sign = item.sign > 0 ? "+" : item.sign < 0 ? "−" : "";
  if (item.state === "running" && item.total !== null) {
    return t("next.kwh_of", { done: kwh(item.kwh, digits), total: energyNumber(item.total) });
  }
  const energy = `${sign}${kwh(item.kwh, digits)} kWh`;
  if (!isEstimate(item)) return energy;
  return item.shared ? t("next.unmetered.in_all", { energy: `≈\u00a0${energy}` }) : `≈\u00a0${energy}`;
}

/** Cycle parti la veille : son bloc dit l'énergie du jour, comme les autres ; la bulle y ajoute celle
 * du cycle entier. */
export const eveTotal = (item: Seg, t: T, past = false): string | null =>
  item.since == null || item.whole == null ? null : t(past ? "next.measured_since_day_before" : "next.measured_since_yesterday", { kwh: kwh(item.whole) });

/** Valeurs d'une heure du jour, pour la lecture au doigt. */
export function hourReading(report: DayReport | undefined, x: number, lines: Line[], language: Parameters<typeof clock>[1], t: T): Reading | null {
  const hour = Math.min(23, Math.floor(x));
  const item = report?.hours.find((one) => one.hour === hour);
  if (!item) return null;
  const open = openOf(report, item);
  const energy = (value: number | null) => `${kwh(value, 2)} kWh`;
  const has = (key: string) => lines.find((line) => line.key === key);
  const [sun, home, battery] = [has("sun"), has("home"), has("battery")];
  const rows: HourLine[] = [
    ...(sun ? [{ key: "sun", label: t("next.sun"), planned: item.production_kwh, own: open?.production, color: sun.color }] : []),
    ...(home ? [{ key: "home", label: t("next.house"), planned: item.consumption_kwh, own: open?.consumption, color: home.color }] : []),
    ...(battery ? [{ key: "battery", label: t("next.battery"), planned: item.soc_percent, own: open?.soc, level: true, color: battery.color }] : []),
    { label: t("next.grid"), planned: net(item.import_kwh, item.export_kwh), own: openNet(open), color: "var(--nx-big-grid)" },
  ];
  return readHour(null, item, hour, open, rows, energy, language, t);
}

const net = (bought: number | null, sold: number | null) => (bought === null && sold === null ? null : (bought ?? 0) - (sold ?? 0));

export const STACK = {
  solar: "var(--nx-stack-solar)",
  battery: "var(--nx-stack-battery)",
  low: "var(--nx-stack-low)",
  high: "var(--nx-stack-high)",
  charge: "var(--nx-stack-charge)",
  sent: "var(--nx-stack-sent)",
};

interface Floor {
  key: string;
  label: string;
  value: number;
  color: string;
}

/** Étages de la maison, du soleil en haut aux heures pleines en bas. */
export function floors(balance: Balance, t: (key: string) => string): Floor[] {
  const split = (balance.grid_off_peak_kwh ?? 0) > 0.005;
  const items: [string, number | null, string, string][] = [
    ["solar", balance.solar_kwh, t("next.source.solar"), STACK.solar],
    ["battery", balance.battery_kwh, t("next.battery"), STACK.battery],
    ["low", balance.grid_off_peak_kwh, t("next.source.off_peak"), STACK.low],
    ["high", balance.grid_peak_kwh, t(split ? "next.source.peak" : "next.grid"), STACK.high],
    ["unpriced", balance.grid_unpriced_kwh, t("next.source.unpriced"), "var(--nx-line-strong)"],
  ];
  return items
    .filter((item) => (item[1] ?? 0) > 0.005)
    .map(([key, value, label, color]) => ({ key, value: value ?? 0, label, color }));
}

/** Part d'un étage, d'après les valeurs non arrondies. Rien n'est retouché pour faire 100. */
export function partText(value: number, total: number): string {
  return shareText(total > 0 ? (value / total) * 100 : 0);
}

/** Totaux d'une journée d'après son bilan : la seule source des chiffres mesurés, puis prévus, pour
 * que deux écrans n'écrivent jamais deux valeurs du même jour. Énergie en kWh ; niveaux de la
 * batterie en pour cent. */
export function dayTotals(report: DayReport): Record<LineKey, number | null> {
  const { balance } = report;
  return {
    production: balance.production_kwh,
    consumption: balance.consumption_kwh,
    grid_import: balance.import_kwh,
    grid_export: balance.export_kwh,
    charge: balance.charge_kwh,
    discharge: balance.discharge_kwh,
    soc: report.hours.at(-1)?.soc_percent ?? null,
    soc_max: report.soc_max_percent ?? null,
  };
}

/** Première prévision gardée d'un jour passé, face à ses mesures ; niveaux de batterie en %. Sa
 * charge et sa décharge se déduisent, heure par heure, du reste de la prévision. */
export function keptLines(report: DayReport): CardLine[] {
  const first = report.first_forecast;
  if (!first) return [];
  const { grid_import: bought, grid_export: sold } = first;
  const stored = bought && sold ? bought.map((kwh, h) => kwh - sold[h] - first.consumption[h] + first.production[h]) : null;
  const total = (values: number[] | null | undefined) => (values ? values.reduce((all, value) => all + value, 0) : null);
  const forecast: Partial<Record<LineKey, number | null>> = {
    ...(report.solar && { production: total(first.production) }),
    consumption: total(first.consumption),
    grid_import: total(bought),
    ...(report.solar && { grid_export: total(sold) }),
    ...(report.battery && {
      charge: total(stored?.map((kwh) => Math.max(0, kwh))),
      discharge: total(stored?.map((kwh) => Math.max(0, -kwh))),
      soc_max: Math.max(...first.soc_percent),
      soc: first.soc_percent[23],
    }),
  };
  const measured = dayTotals(report);
  return (Object.keys(forecast) as LineKey[]).map((key) => ({ key, estimated_kwh: forecast[key] ?? null, measured_kwh: measured[key] }) as CardLine);
}

/** Écart à la première prévision : le sens de la flèche dit la valeur, le ton si c'est favorable.
 * Une charge ou une décharge ne l'est ni l'une ni l'autre. Aucun écart se dit, « Égal » : un tiret
 * se lisait comme une valeur inconnue. Moins de 0,1 kWh, « Minime » : des centièmes de kWh
 * encombraient la colonne (31/12/2026). Au-dessus, un pourcentage, ou des kWh quand presque rien
 * n'était prévu (``percent`` : le serveur l'a déjà décidé). Niveaux de batterie : le sens seul, les
 * deux sont écrits à côté. */
export function trend(key: LineKey, forecast: number | null, measured: number | null, t: T, percent?: boolean): { text: string; tone: "good" | "bad" | "same" } | null {
  if (forecast === null || measured === null) return null;
  const level = key === "soc" || key === "soc_max";
  const relative = !level && (percent ?? Math.abs(forecast) >= 0.05);
  const energy = energyGap(measured, forecast);
  const gap = level ? shownGap(measured, forecast, 0) : energy.value;
  if (gap === 0) return { text: t("next.level_same"), tone: "same" };
  const percents = relative ? Math.round(Math.abs((measured - forecast) / forecast) * 100) : null;
  // Au millième près : 4,1 − 4,0 donne 0,0999…
  if (!level && (Math.round(Math.abs(measured - forecast) * 1000) < 100 || percents === 0)) return { text: t("next.gap_minor"), tone: "same" };
  const amount = percents === null ? energy.text : percentText(percents);
  const wished = key === "production" || level ? 1 : key === "consumption" || key === "grid_import" ? -1 : 0;
  const text = level ? `${gap > 0 ? "↑" : "↓"} ${t(gap > 0 ? "next.level_higher" : "next.level_lower")}` : `${gap > 0 ? "↑ +" : "↓ −"}${amount}`;
  return { text, tone: wished === 0 ? "same" : gap * wished > 0 ? "good" : "bad" };
}

/** Étages à dessiner : la part de chacun, les plus petits agrandis juste assez pour se voir et se
 * toucher. L'axe suit : ``level`` donne la hauteur (%) d'une valeur depuis le bas. */
export function floorShares(values: number[], least = 0.04): { shares: number[]; level: (value: number) => number } {
  const total = values.reduce((all, value) => all + value, 0) || 1;
  const small = values.filter((value) => value / total < least);
  const rest = total - small.reduce((all, value) => all + value, 0);
  const room = 1 - small.length * least;
  const shares = values.map((value) => (value / total < least ? least : (value / rest) * room));
  const level = (value: number) => {
    let [low, height] = [0, 0];
    for (let i = values.length - 1; i >= 0; i--) {
      if (value <= low + values[i] || i === 0) return (height + (shares[i] * Math.min(value - low, values[i])) / (values[i] || 1)) * 100;
      low += values[i];
      height += shares[i];
    }
    return 0;
  };
  return { shares, level };
}

export type Coverage = "full" | "partial" | "missing" | "future";

/** Un jour ou un mois est-il mesuré ? Un centième des heures manquantes suffit à le dire partiel.
 * ``from`` : jour où la maison commence à être mesurée ; ``today`` : après, rien n'est attendu. */
export function coverageOf(start: string, balance: Balance | undefined, today: string, from: string | null | undefined): Coverage {
  if (start > today) return "future";
  if (!balance || balance.consumption_kwh === null) return "missing";
  const all = balance.hours + balance.hours_missing;
  if (balance.hours_missing > all / 100) return "partial";
  return from && from.slice(0, 7) === start.slice(0, 7) && from.slice(0, 10) > start ? "partial" : "full";
}

/** Un tronçon d'axe sans mesure, ou mesuré en partie. */
export const gapsOf = (slots: { from: number; to: number; state: Coverage }[]) =>
  slots.filter((slot) => slot.state === "missing" || slot.state === "partial").map((slot) => ({ from: slot.from, to: slot.to, partial: slot.state === "partial" }));

/** Coût d'une énergie et la part qu'il couvre : le prix manque pour quelques heures, ou la maison
 * n'y était pas mesurée. Un manque infime ne se dit pas. */
export function costOf(item: { energy_kwh: number | null; cost_eur: number | null; priced_kwh?: number | null; priced_cost_eur?: number | null }): { cost: number | null; share: number } {
  if (item.cost_eur !== null) return { cost: item.cost_eur, share: 1 };
  const share = (item.priced_kwh ?? 0) / (item.energy_kwh || 1);
  return { cost: share > 0 ? (item.priced_cost_eur ?? null) : null, share: share >= 0.995 ? 1 : share };
}

/** État de charge de la maison. Plusieurs batteries : leur moyenne ne vaut que pondérée, donc
 * avec la capacité et le relevé de chacune. */
export function houseSoc(now: Now | null | undefined): number | null {
  const batteries = now?.batteries ?? [];
  if (batteries.length > 1 && batteries.some((item) => !item.capacity_kwh || item.soc_percent == null)) return null;
  return now?.soc_percent ?? null;
}

/** Jours ou mois d'un équipement, sans trou : une période absente est « sans mesure », pas zéro.
 * Des panneaux ne disent rien la nuit : leurs heures manquantes ne comptent pas. */
export function periodCells(sums: DaySum[], span: "days" | "months", today: string, nightly: boolean): { start: string; sum: DaySum | null; state: Coverage }[] {
  const known = new Map(sums.map((item) => [item.start, item]));
  const starts: string[] = [];
  if (span === "days") {
    for (let i = 30; i >= 0; i--) starts.push(shiftDay(today, -i));
  } else {
    const last = `${today.slice(0, 7)}-01`;
    for (let month = sums[0]?.start ?? last; month <= last; month = nextMonth(month)) starts.push(month);
  }
  return starts.map((start) => {
    const sum = known.get(start) ?? null;
    if (!sum || (sum.energy_kwh === null && sum.returned_kwh === null)) return { start, sum, state: "missing" as const };
    const end = span === "days" ? shiftDay(start, 1) : nextMonth(start);
    // Le jour en cours n'est pas fini : il ne se juge pas.
    const days = (Date.parse(end < today ? end : today) - Date.parse(start)) / 86_400_000;
    const partial = !nightly && sum.hours !== undefined && sum.energy_kwh !== null && sum.hours < days * 24 * 0.95;
    return { start, sum, state: partial ? ("partial" as const) : ("full" as const) };
  });
}

function nextMonth(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year, number, 1)).toISOString().slice(0, 10);
}

/** Dessin d'un cycle et de sa plage habituelle, du départ à l'arrêt (heures depuis le départ). Les
 * quarts d'heure mesurés gardent leur valeur. Au repos : la puissance relevée juste avant et juste
 * après ; sans relevé, un raccord en pointillé vers la veille connue, sinon zéro. */
/** Le cycle en cours, tel que le graphique et les tableaux montrent un cycle ; aucun sans départ connu. */
export function currentCycle(latest: LatestCycle | null | undefined): CycleRecord | null {
  if (!latest?.start || latest.minutes === null || latest.energy_kwh === null || !latest.watts?.length) return null;
  return {
    start: latest.start,
    end: latest.end ?? new Date(new Date(latest.start).getTime() + latest.minutes * 60_000).toISOString(),
    minutes: latest.minutes,
    energy_kwh: latest.energy_kwh,
    mean_w: latest.mean_w ?? 0,
    unusual: null,
    verdict: null,
    watts: latest.watts,
    before_w: latest.before_w ?? null,
    current: latest.state,
  };
}

export function cycleShape(cycle: CycleRecord, usual: Usual | null, live: number | null = null): { points: LinePoint[]; band: { x: number; low: number; high: number }[] | undefined } {
  const end = cycle.minutes / 60;
  const [before, after] = [cycle.before_w ?? null, cycle.after_w ?? null];
  const rest = before ?? after ?? 0;
  const running = cycle.current === "running";
  const points: LinePoint[] = [
    ...(before === null ? [] : [{ x: -0.25, y: before, measured: true }]),
    { x: 0, y: rest, measured: before !== null },
    // Dernier quart d'heure entamé : sa moyenne est au milieu de sa partie en marche. En marche, elle
    // change encore : pointillé depuis la fin du quart d'heure d'avant.
    ...cycle.watts.map((watts, i): LinePoint => {
      const x = Math.min((i + 0.5) / 4, (i / 4 + end) / 2);
      const open = running && i === cycle.watts.length - 1;
      return { x, y: watts, measured: !open, span: running ? [i / 4, open ? end : (i + 1) / 4] : undefined };
    }),
    // En marche : la courbe finit sur la puissance du moment (``live``), celle que dit l'en-tête ;
    // sans elle, sur la dernière moyenne. Elle ne retombe pas et ne se prolonge pas.
    running ? { x: end, y: live ?? cycle.watts.at(-1) ?? rest, measured: false } : { x: end, y: after ?? rest, measured: after !== null },
    ...(after === null ? [] : [{ x: end + 0.25, y: after, measured: true }]),
  ];
  const last = usual?.high_w.length ?? 0;
  if (!usual || last === 0) return { points, band: undefined };
  const edge = (x: number, low: number) => ({ x, low: Math.min(rest, low), high: Math.min(rest, low) });
  const band = usual.high_w.map((high, i) => ({ x: (i + 0.5) / 4, low: Math.max(0, Math.min(high, usual.low_w[i] ?? 0)), high }));
  return { points, band: [edge(0, band[0].low), ...band, edge(last / 4, band[last - 1].low)] };
}

export const NAME_LINES = 2.8; // hauteur d'un nom d'étage et de ses valeurs, en tailles de texte

/** Centres des noms, au plus près de ``wanted`` (en %), à ``least`` les uns des autres. */
export function namePlaces(wanted: number[], least: number): number[] {
  const room = Math.min(least, 100 / wanted.length);
  const places = wanted.map((value) => Math.max(room / 2, Math.min(100 - room / 2, value)));
  for (let i = 1; i < places.length; i++) places[i] = Math.max(places[i], places[i - 1] + room);
  let last = 100 - room / 2;
  for (let i = places.length - 1; i >= 0; i--) {
    places[i] = Math.min(places[i], last);
    last = places[i] - room;
  }
  return places;
}
