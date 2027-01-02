// « À venir » de Planning › Maintenant : ce qui reste aujourd'hui et, dès midi, la nuit suivante. Dans un cadre
// large, l'événement choisi avec ses actions et la liste des autres ; dans un cadre étroit, une
// carte par événement, à faire glisser. Chaque action porte la demande de sa carte. Rien d'autre
// dessous : départ confirmé et annulation se lisent et se défont dans la planification de l'appareil.

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { postJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { confirmStart, keyOfStart, type StartTarget, useSettled, useStarts } from "../plan/declared";
import { clock, power, wholeHour } from "../plan/format";
import { useFullChargeActions, useOptionTexts } from "../plan/fullCharge";
import { shortReason } from "../plan/shortReason";
import { capitalized } from "../plan/sky";
import type { DayView, NextAction } from "../plan/types";
import { useNowMinute } from "./data";
import { useDayRequests, type DayRequest } from "./DayRequests";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import type { DayRow } from "./model";
import { cyclePanel, usePanel } from "./panel";
import { useShell } from "./shell";
import { Btn, Plain } from "./ui";
import { applianceOf, followed, isLate, NO_CHOICE, optionWhen, priority, upcoming, type Upcoming, type When } from "./upcoming";

/** Largeur de l'encart à partir de laquelle la liste tient à côté du détail. */
const WIDE = 430;
const GONE_MS = 6_000;
const SCROLL_END_MS = 90;

type T = ReturnType<typeof useI18n>["t"];

const chargeState = (item: Upcoming & { kind: "charge" }, now: number) => (item.state !== "proposed" && item.at <= now ? "running" : item.state);

/** « 15h », « cette nuit à 2h », « demain à 7h ». */
function moment(minute: number, when: When, t: T, language: Parameters<typeof clock>[1]): string {
  const time = clock(minute % 1440, language);
  return when === "today" ? time : t(`next.upcoming.${when}_at`, { time });
}

export default function UpNext({ view, tomorrow, rows }: { view: DayView; tomorrow: DayView | undefined; rows: DayRow[] }) {
  const { t } = useI18n();
  const minute = useNowMinute();
  const items = upcoming(view, tomorrow, rows, minute);
  const { open } = usePanel();
  const { rows: asked } = useDayRequests(view.day, view);
  const rest: RestOf = {
    waiting: asked.filter((item) => item.reading.step === "unplaced"),
    open: () => open({ kind: "requests", day: view.day }),
  };
  const more = rest.waiting.length > 0;
  const nameOf = (item: Upcoming) => (item.kind === "charge" ? t("plan.full_charge.title") : item.device);
  const kindOf = (item: Upcoming) =>
    item.kind === "announced"
      ? item.icon
      : item.kind === "charge"
      ? "Battery"
      : (rows.find((row) => row.device === applianceOf(item.device))?.kind ?? tomorrow?.timeline.rows.find((row) => row.device === applianceOf(item.device))?.type ?? null);

  // Suivie pendant le rendu : l'écran ne montre jamais un événement disparu.
  const [choice, setChoice] = useState(NO_CHOICE);
  const listed = items.map((item) => ({ id: item.id, name: nameOf(item) }));
  const same = choice.order.length === listed.length && listed.every((item, index) => item.id === choice.order[index]);
  if (!same || (choice.id === null && items.length > 0)) setChoice(followed(choice, listed, priority(items)?.id ?? null));
  const select = useCallback((id: string) => setChoice((old) => ({ ...old, id, gone: null })), []);
  const turn = String(choice.turn);
  // Un événement arrivé à la place d'un autre ne reçoit pas le second clic.
  const settled = useSettled(turn);
  const [heard, setHeard] = useState("0"); // remplacement dont l'annonce est finie
  useEffect(() => {
    const timer = window.setTimeout(() => setHeard(turn), GONE_MS);
    return () => window.clearTimeout(timer);
  }, [turn]);

  const box = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const width = element.clientWidth;
      if (width > 0) setWide(width >= WIDE);
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const current = items.find((item) => item.id === choice.id) ?? items[0];
  const card = (item: Upcoming) =>
    item.kind === "launch" ? (
      <LaunchEvent item={item} view={view} rows={rows} kind={kindOf(item)} settled={settled} />
    ) : item.kind === "charge" ? (
      <ChargeEvent item={item} today={view.day} settled={settled} />
    ) : item.kind === "announced" ? (
      <AnnouncedEvent item={item} />
    ) : (
      <RuntimeEvent item={item} kind={kindOf(item)} />
    );
  const gone = choice.gone !== null && heard !== turn && current ? (
    <p className="nx-up-gone" role="status">
      {t("next.upcoming.gone", { name: choice.gone })}
    </p>
  ) : null;

  let body: ReactNode;
  if (!current) {
    body = (
      <>
        <Nothing rows={rows} />
        {more && <Rest {...rest} />}
      </>
    );
  } else if (wide || items.length === 1) {
    body = (
      <div className="nx-launch nx-up-frame" data-late={isLate(current)} data-many={items.length > 1 || (wide && more) || undefined} data-fresh={gone !== null || undefined}>
        <div className="nx-up-main" key={current.id}>
          {card(current)}
        </div>
        {(items.length > 1 || (wide && more)) && <EventList items={items} current={current.id} onSelect={select} nameOf={nameOf} kindOf={kindOf} now={minute} rest={rest} />}
      </div>
    );
    if (!wide && more) body = (<>{body}<Rest {...rest} /></>);
  } else {
    body = (
      <>
        <Carousel items={items} current={current.id} onSelect={select} nameOf={nameOf} gone={gone} card={card} />
        {more && <Rest {...rest} />}
      </>
    );
  }
  return (
    <section className="nx-up" ref={box} aria-label={t("next.upcoming.title")}>
      {(wide || items.length === 1) && gone}
      {body}
    </section>
  );
}

/** Rien à venir : une ligne. « Faire tourner » est dans la navigation, et là seulement. Sans aucun
 * appareil à placer, le seul geste utile est d'en ajouter un. */
function Nothing({ rows }: { rows: DayRow[] }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const house = useHouse();
  const none = house.ready && !rows.some((row) => row.type !== "battery") && !house.configuration?.devices.some((d) => d.planned && d.behavior === "CycleBehavior");
  return (
    <div className="nx-launch nx-launch-idle">
      {none ? (
        <>
          <div className="nx-launch-text">
            <h2>{t("today.next.no_appliance")}</h2>
            <p>{t("today.next.no_appliance_help")}</p>
          </div>
          <Btn primary onClick={() => go({ view: "settings", page: "add" })}>
            {t("today.next.add_appliance")}
          </Btn>
        </>
      ) : (
        <p>{t("next.upcoming.nothing")}</p>
      )}
    </div>
  );
}

interface Shown {
  items: Upcoming[];
  current: string;
  onSelect: (id: string) => void;
  nameOf: (item: Upcoming) => string;
}

/** Demandes à placer : sans heure, elles se gèrent dans les demandes du jour. Celles annulées n'ont
 * rien à faire ici : elles ne viennent pas. */
type RestOf = { waiting: DayRequest[]; open: () => void };

/** Cadre étroit : sur une ligne, sous les cartes. */
function Rest(rest: RestOf) {
  const { t } = useI18n();
  return (
    <p className="nx-up-rest">
      {rest.waiting.map((item) => (
        <Plain key={item.id} onClick={rest.open}>
          <DeviceGlyph kind={item.kind} size={16} />
          {item.name} <small>{t("next.asked.to_place")}</small>
        </Plain>
      ))}
    </p>
  );
}

function EventList({ items, current, onSelect, nameOf, kindOf, now, rest }: Shown & { kindOf: (item: Upcoming) => string | null; now: number; rest: RestOf }) {
  const { language, t } = useI18n();
  const list = useRef<HTMLUListElement>(null);
  // Le choisi reste en vue dans la liste, sans faire bouger la page.
  useLayoutEffect(() => {
    const box = list.current;
    const item = box?.querySelector<HTMLElement>("[aria-current]")?.parentElement;
    if (!box || !item) return;
    if (item.offsetTop < box.scrollTop) box.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = item.offsetTop + item.offsetHeight - box.clientHeight;
  }, [current]);
  // Sans barre de défilement : un chevron dit qu'il reste des lignes dessous.
  const [below, setBelow] = useState(false);
  const look = useCallback(() => {
    const box = list.current;
    if (box) setBelow(box.scrollHeight - box.clientHeight - box.scrollTop > 1);
  }, []);
  useLayoutEffect(look); // les lignes changent d'une lecture à l'autre
  useEffect(() => {
    window.addEventListener("resize", look);
    return () => window.removeEventListener("resize", look);
  }, [look]);
  return (
    <div className="nx-up-side" data-below={below || undefined}>
      <ul ref={list} className="nx-up-list" onScroll={look} aria-label={t("next.upcoming.title")}>
        {items.map((item, index) => {
          const late = isLate(item);
          const reminder = item.kind === "launch" && item.action?.reminder;
          const time = item.kind === "charge" && chargeState(item, now) === "running" ? t("next.upcoming.now") : clock(item.at % 1440, language);
          return (
            <Fragment key={item.id}>
            {item.when !== "today" && item.when !== items[index - 1]?.when && (
              <li className="nx-up-part" aria-hidden="true">
                {capitalized(t(`next.upcoming.${item.when}`))}
              </li>
            )}
            <li>
              <Plain aria-current={item.id === current || undefined} data-late={late || undefined} onClick={() => onSelect(item.id)}>
                <DeviceGlyph kind={kindOf(item)} size={18} className={item.kind === "announced" ? "nx-told-icon" : undefined} />
                <b>{nameOf(item)}</b>
                <small>
                  {late && <span className="nx-sr">{t("next.upcoming.late")} </span>}
                  {item.when !== "today" && <span className="nx-sr">{t(`next.upcoming.${item.when}`)} </span>}
                  {time}
                  {item.kind === "announced" && <span className="nx-sr">, {t("next.week_told")}</span>}
                  {reminder && <span className="nx-sr">, {t("next.reminder_set")}</span>}
                </small>
              </Plain>
            </li>
            </Fragment>
          );
        })}
        {rest.waiting.map((item) => (
          <li key={item.id}>
            <Plain onClick={rest.open}>
              <DeviceGlyph kind={item.kind} size={18} />
              <b>{item.name}</b>
              <small>{t("next.asked.to_place")}</small>
            </Plain>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Une carte par événement, à faire glisser ; rien ne défile seul. */
function Carousel({ items, current, onSelect, nameOf, gone, card }: Shown & { gone: ReactNode; card: (item: Upcoming) => ReactNode }) {
  const { t } = useI18n();
  const track = useRef<HTMLUListElement>(null);
  const place = Math.max(0, items.findIndex((item) => item.id === current));
  const order = items.map((item) => item.id).join("|");
  const before = useRef<string | null>(null);
  const spot = (index: number) => {
    const box = track.current;
    const item = box?.children[index] as HTMLElement | undefined;
    return box && item ? Math.max(0, Math.min(item.offsetLeft - (box.children[0] as HTMLElement).offsetLeft, box.scrollWidth - box.clientWidth)) : 0;
  };
  useLayoutEffect(() => {
    const box = track.current;
    if (!box) return;
    const left = spot(place);
    // Liste changée : la carte choisie reste sous les yeux, sans mouvement ; sinon l'utilisateur
    // vient d'en choisir une autre.
    const still = before.current !== order || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    before.current = order;
    if (Math.abs(box.scrollLeft - left) > 2) box.scrollTo?.({ left, behavior: still ? "instant" : "smooth" });
  }, [place, order]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onScroll = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const box = track.current;
      if (!box) return;
      const gaps = items.map((_, index) => Math.abs(spot(index) - box.scrollLeft));
      // La dernière carte partage parfois sa position avec l'avant-dernière : celle choisie d'abord.
      if (gaps[place] <= 2) return;
      onSelect(items[gaps.indexOf(Math.min(...gaps))].id);
    }, SCROLL_END_MS);
  };
  const late = items.find((item) => isLate(item) && item.id !== current);
  return (
    <div className="nx-up-carousel" role="group" aria-roledescription={t("next.upcoming.carousel")} aria-label={t("next.upcoming.title")}>
      <div className="nx-up-nav">
        <Plain aria-label={t("next.previous")} disabled={place === 0} onClick={() => onSelect(items[place - 1].id)}>
          <Glyph name="chevron-left" size={18} />
        </Plain>
        <span aria-live="polite" aria-label={t("next.upcoming.position", { index: place + 1, count: items.length })}>
          {place + 1} / {items.length}
        </span>
        <Plain aria-label={t("next.next")} disabled={place === items.length - 1} onClick={() => onSelect(items[place + 1].id)}>
          <Glyph name="chevron-right" size={18} />
        </Plain>
      </div>
      <div className="nx-up-deck">
      {gone}
      <ul ref={track} className="nx-up-track" onScroll={onScroll}>
        {items.map((item) => (
          <li key={item.id} className="nx-launch" data-late={isLate(item)} data-current={item.id === current || undefined} data-fresh={(gone !== null && item.id === current) || undefined} onClick={() => item.id !== current && onSelect(item.id)}>
            {/* Une carte à demi visible se choisit ; ses boutons n'agissent qu'une fois montrée. */}
            <div className="nx-up-main" inert={item.id !== current}>
              {card(item)}
            </div>
          </li>
        ))}
      </ul>
      {/* Une autre carte est sous les yeux : ce qui presse reste dit, sur le bord du cadre. */}
      {late && (
        <Plain className="nx-up-urgent" onClick={() => onSelect(late.id)}>
          <Glyph name="alert" size={16} />
          {t("next.upcoming.urgent", { name: nameOf(late) })}
        </Plain>
      )}
      </div>
    </div>
  );
}

function LaunchEvent({
  item,
  view,
  rows,
  kind,
  settled,
}: {
  item: Upcoming & { kind: "launch" };
  view: DayView;
  rows: DayRow[];
  kind: string | null;
  settled: boolean;
}) {
  const { language, t } = useI18n();
  const { reloadView } = useShell();
  const { open } = usePanel();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reminded, setReminded] = useState(false);
  const [asking, setAsking] = useState(false); // confirmation demandée : l'appareil d'avant n'a pas fini
  const starts = useStarts();
  const { action, late, device } = item;
  const target: StartTarget = { cycle: device, request: action?.request, name: device };
  const key = keyOfStart(target);
  const askedReady = useSettled(asking ? key : "");
  const time = moment(item.at, item.when, t, language);
  const other = (
    <Btn onClick={() => open(cyclePanel({ cycle: device, day: item.day, request: item.request, times: true }))}>{t("next.asked.other_time")}</Btn>
  );
  const explained = item.day === view.day ? view.explanations.find((one) => one.device === device)?.explanation : undefined;
  const reason = explained ? shortReason(explained, t) : null;
  const head = (
    <>
      <DeviceGlyph kind={kind} size={46} className="nx-launch-icon" />
      <div className="nx-launch-text">
        <h2>{device}</h2>
        <p className="nx-launch-time">{t(late ? "next.launch_late" : item.when === "today" ? "next.launch_at" : "next.upcoming.launch_when", { time })}</p>
        <Before action={action} rows={rows} device={device} />
        <Plain className="nx-launch-why" onClick={() => open(cyclePanel({ cycle: device, day: item.day, request: item.request, times: true }))}>
          {reason ? capitalized(reason) : t("next.why")} <Glyph name="down" size={15} />
        </Plain>
      </div>
    </>
  );
  // Dans le plan de demain : rien à confirmer avant minuit.
  if (!action) {
    return (
      <>
        {head}
        <div className="nx-launch-actions">{other}</div>
      </>
    );
  }
  // Le bouton attend la réponse, puis la relecture.
  const locked = busy || starts.busy !== null || starts.said === key || !settled;
  const reminder = action.reminder || reminded;
  const remind = async () => {
    setBusy(true);
    setError(null);
    try {
      await postJson("api/reminders", { device });
      setReminded(true);
      reloadView();
    } catch {
      setError(t("today.next.remind_failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {head}
      <div className="nx-launch-actions">
        <Btn primary aria-busy={starts.busy === key} disabled={locked || asking} onClick={() => (action.waits_for ? setAsking(true) : void confirmStart(target))}>
          {t(starts.busy === key ? "starts.sending" : "today.next.launched")}
        </Btn>
        {other}
        {action.can_remind && (
          <Btn aria-pressed={reminder} disabled={busy || reminder} onClick={() => void remind()}>
            {t(reminder ? "next.reminder_set" : "today.next.remind")}
          </Btn>
        )}
      </div>
      {asking && (
        <div className="nx-launch-ask" role="group" aria-label={t("today.next.launched")}>
          <p>{t("starts.waits", { before: action.waits_for ?? "", device })}</p>
          <Btn
            primary
            disabled={locked || !askedReady}
            onClick={() => {
              setAsking(false);
              void confirmStart(target);
            }}
          >
            {t("starts.waits_yes")}
          </Btn>
          <Btn onClick={() => setAsking(false)}>{t("starts.waits_no")}</Btn>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Before({ action, rows, device }: { action: NextAction | null; rows: DayRow[]; device: string }) {
  if (!action) return null;
  const own = rows.find((row) => row.device === applianceOf(device));
  const before = rows.find((row) => row.device === applianceOf(action.waits_for ?? own?.follows ?? ""));
  return before ? <Dependency row={before} waiting={Boolean(action.waits_for)} /> : null;
}

/** Durée déjà placée (filtration…) : rien à faire à son heure. */
function RuntimeEvent({ item, kind }: { item: Upcoming & { kind: "runtime" }; kind: string | null }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const house = useHouse();
  const key = house.devices.find((one) => one.name === item.device)?.key;
  return (
    <>
      <DeviceGlyph kind={kind} size={46} className="nx-launch-icon" />
      <div className="nx-launch-text">
        <h2>{item.device}</h2>
        <p className="nx-launch-time">{t("next.upcoming.planned_until", { time: moment(item.at, item.when, t, language), end: clock(item.end % 1440, language) })}</p>
      </div>
      {key && (
        <div className="nx-launch-actions">
          <Btn onClick={() => go({ view: "devices", device: key, tab: null })}>{t("next.open_file")}</Btn>
        </div>
      )}
    </>
  );
}

/** Équipement sans capteur que l'utilisateur a annoncé : son annonce, qui se modifie. */
function AnnouncedEvent({ item }: { item: Upcoming & { kind: "announced" } }) {
  const { language, t } = useI18n();
  const { open } = usePanel();
  const hours = t("next.unmetered.day.hours", { from: clock(item.at % 1440, language), to: item.end % 1440 === 0 ? wholeHour(24, language) : clock(item.end % 1440, language) });
  return (
    <>
      <DeviceGlyph kind={item.icon} size={46} className="nx-launch-icon nx-told-icon" />
      <div className="nx-launch-text">
        <h2>{item.device}</h2>
        <p className="nx-launch-time" data-optional>{[t("next.upcoming.announced", { hours }), item.when === "today" ? null : t(`next.upcoming.${item.when}`)].filter(Boolean).join(", ")}</p>
        <p className="nx-up-facts">{t("next.unmetered.no_sensor")}</p>
      </div>
      <div className="nx-launch-actions">
        <Btn onClick={() => open({ kind: "requests", day: item.day, focus: item.focus })}>{t("next.upcoming.edit_announced")}</Btn>
      </div>
    </>
  );
}

/** Charge complète : une proposition facultative et ses variantes, ou celle déjà retenue. */
function ChargeEvent({ item, today, settled }: { item: Upcoming & { kind: "charge" }; today: string; settled: boolean }) {
  const { language, t } = useI18n();
  const { reloadView } = useShell();
  const minute = useNowMinute();
  const texts = useOptionTexts();
  const { ready, busy, error, confirm, dismiss, cancel } = useFullChargeActions(reloadView);
  const [picked, setPicked] = useState<string | null>(null);
  const idOf = (option: (typeof item.options)[number]) => `${option.kind}-${option.day}-${option.from_hour}`;
  const option = item.options.find((one) => idOf(one) === picked) ?? item.options[0];
  const { cost } = texts(option);
  const state = chargeState(item, minute);
  const proposed = item.state === "proposed";
  const hours = { from: wholeHour(option.from_hour ?? 0, language), to: wholeHour(option.to_hour ?? 0, language) };
  const range = capitalized(t(option.kind === "grid" ? "plan.full_charge.range_grid" : "plan.full_charge.range", hours));
  const when = optionWhen(option, item, today);
  const facts = proposed
    ? [cost, option.full_hour != null ? t("plan.full_charge.panel.full_at", { time: wholeHour(option.full_hour, language) }) : null]
    : []; // confirmée : son état et sa plage suffisent ici, le reste est dans sa fiche
  return (
    <>
      <DeviceGlyph kind="Battery" size={46} className="nx-launch-icon" />
      <div className="nx-launch-text">
        <h2>{t("plan.full_charge.title")}</h2>
        <p className="nx-launch-time" data-optional={proposed || undefined}>
          {[t(`next.upcoming.charge.${state}`), when === "today" ? null : t(`next.upcoming.${when}`)].filter(Boolean).join(", ")}
        </p>
        {item.options.length === 1 && <p className="nx-up-facts">{range}</p>}
        {facts.some(Boolean) && <p className="nx-up-facts">{facts.filter(Boolean).join(" · ")}</p>}
      </div>
      {item.options.length > 1 && (
        <div className="nx-up-options" role="group" aria-label={t("next.upcoming.choose_one")}>
          {item.options.map((one) => (
            <Plain key={idOf(one)} aria-pressed={one === option} disabled={busy} onClick={() => setPicked(idOf(one))}>
              {t(`next.upcoming.option_${one.kind}`, { from: wholeHour(one.from_hour ?? 0, language), to: wholeHour(one.to_hour ?? 0, language) })}
            </Plain>
          ))}
        </div>
      )}
      {ready && (
        <div className="nx-launch-actions">
          {proposed ? (
            <>
              <Btn primary aria-busy={busy} disabled={busy || !settled} onClick={() => void confirm(option)}>
                {t(busy ? "plan.full_charge.panel.computing" : "plan.full_charge.panel.confirm")}
              </Btn>
              <Btn disabled={busy || !settled} onClick={() => void dismiss(option)}>
                {t("plan.full_charge.panel.dismiss")}
              </Btn>
            </>
          ) : (
            <Btn aria-busy={busy} disabled={busy || !settled} onClick={() => void cancel()}>
              {t(busy ? "plan.full_charge.panel.computing" : "plan.full_charge.panel.cancel")}
            </Btn>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}

/** Le cycle à finir avant celui-ci : vert seulement quand il est vraiment terminé. */
function Dependency({ row, waiting }: { row: DayRow; waiting: boolean }) {
  const { language, t } = useI18n();
  const done = row.state === "done" && !waiting;
  const end = row.end === null ? null : clock(row.end * 60, language);
  const text = done
    ? t("next.before.done", { device: row.name })
    : row.still != null
      ? t("starts.before_still", { device: row.name, power: power(row.still) })
    : row.state === "running" && end
      ? t("next.before.running", { device: row.name, time: end })
      : row.state === "running" || row.state === "waiting"
        ? t("next.labelled", { label: row.name, value: row.when })
      : row.state === "confirmed"
        ? t("next.before.confirmed", { device: row.name })
        : row.state === "planned" && end
        ? t("next.before.planned", { device: row.name, time: end })
        : t("next.before.waiting", { device: row.name });
  return (
    <p className="nx-before" data-done={done}>
      <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d={done ? "m7 12 3.5 3.5 7-7" : "M12 6v6l4 2"} />
      </svg>
      {text}
    </p>
  );
}

