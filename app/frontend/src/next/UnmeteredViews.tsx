// Équipements sans capteur : leur liste et leur fiche dans Appareils, et la consommation qui
// revient proposée dans Bilan. Une énergie estimée est toujours précédée de « ≈ » et hachurée.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { postJson } from "../api";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay } from "../i18n/homeTime";
import { wholeHour } from "../plan/format";
import { capitalized } from "../plan/sky";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { Tip } from "./Plot";
import type { Reading } from "./plotMath";
import { useShell } from "./shell";
import { shiftDay } from "./data";
import { Btn, Facts, Message, Plain } from "./ui";
import { energyText, shortDay } from "./units";
import { changed, PREFIX, useUnmetered, type DayValue, type Declared, type Habit, type Pattern, type Slot } from "./unmetered";

export const about = (kwh: number) => `≈\u00a0${energyText(kwh)}`;

/** « 4h à 6h, de novembre à mars ». */
export function useSlotText() {
  const { language, t } = useI18n();
  const month = (value: number) => new Date(2026, value - 1, 15).toLocaleDateString(language, { month: "long" });
  const hours = (start: number, end: number) => t("next.unattributed.slot", { from: wholeHour(start, language), to: wholeHour(end, language) });
  const slot = (one: Slot) =>
    one.first_month == null || one.last_month == null ? hours(one.start, one.end) : t("next.unmetered.slot_season", { slot: hours(one.start, one.end), from: month(one.first_month), to: month(one.last_month) });
  return { month, hours, habit: (habit: Habit) => habit.slots.map(slot).join(" · ") };
}

/** Place libre au-dessus, dans ce qui défile ou dans l'écran. */
function roomAbove(node: HTMLElement): number {
  let pane = node.parentElement;
  while (pane && !/auto|scroll/.test(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
  return node.getBoundingClientRect().top - Math.max(0, pane?.getBoundingClientRect().top ?? 0);
}

/** Jour lu dans les barres : à la souris, au doigt (un toucher ailleurs ferme la bulle) ou au clavier. */
function useDayRead(count: number) {
  const frame = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ index: number; x: number; width: number; height: number; above: number; touch: boolean } | null>(null);
  const show = (wanted: number, touch = false) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box || count === 0) return;
    const index = Math.max(0, Math.min(count - 1, wanted));
    setAt({ index, x: ((index + 0.5) * box.width) / count, width: box.width, height: box.height, above: roomAbove(frame.current!), touch });
  };
  const point = (event: PointerEvent) => {
    const box = frame.current!.getBoundingClientRect();
    show(Math.floor(((event.clientX - box.left) / (box.width || 1)) * count), event.pointerType !== "mouse");
  };
  const close = () => setAt(null);
  const shown = at !== null;
  useEffect(() => {
    if (!shown) return;
    const resized = () => setAt(null); // téléphone tourné : la place lue n'est plus la bonne
    window.addEventListener("resize", resized);
    return () => window.removeEventListener("resize", resized);
  }, [shown]);
  const touched = at?.touch === true;
  useEffect(() => {
    if (!touched) return;
    const away = (event: globalThis.PointerEvent) => !frame.current?.contains(event.target as Node) && setAt(null);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [touched]);
  return {
    at: at && at.index < count ? at : null,
    frame: {
      ref: frame,
      tabIndex: 0,
      onPointerDown: point,
      onPointerMove: (event: PointerEvent) => (event.pointerType === "mouse" || event.buttons > 0) && point(event),
      onPointerLeave: (event: PointerEvent) => event.pointerType === "mouse" && close(),
      onPointerCancel: close,
      onBlur: close,
      onKeyDown: (event: KeyboardEvent) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (step) show(at ? at.index + step : count - 1); // d'abord le dernier jour
        else if (event.key === "Escape" && at) close();
        else return;
        event.preventDefault();
      },
    },
  };
}

/** Un jour par barre : estimé hachuré, mesuré plein ; un jour sans mesure de la maison est pointé. */
export function DayBars({ days, label }: { days: DayValue[]; label: string }) {
  const { language, t } = useI18n();
  const most = Math.max(0.05, ...days.map((day) => (day.kwh ?? 0) + day.shared_kwh + (day.measured_kwh ?? 0)));
  const [first, last] = [days[0], days[days.length - 1]];
  const measured = days.some((day) => day.measured_kwh !== null);
  const missing = days.some((day) => day.kwh === null && day.measured_kwh === null);
  const shared = days.some((day) => day.shared_kwh > 0);
  const estimated = days.some((day) => (day.kwh ?? 0) > 0);
  const { at, frame } = useDayRead(days.length);
  const row = (kind: "estimated" | "shared" | "measured", value: string) => ({ label: capitalized(t(`next.unmetered.key_${kind}`)), value, color: `var(--day-${kind})` });
  // Un zéro mesuré se dit ; un jour sans barre dit pourquoi.
  const said = (day: DayValue): Reading => {
    const rows: Reading["rows"] = [];
    if ((day.kwh ?? 0) > 0) rows.push(row("estimated", about(day.kwh!)));
    if (day.shared_kwh > 0) rows.push(row("shared", about(day.shared_kwh)));
    if (day.measured_kwh !== null) rows.push(row("measured", energyText(day.measured_kwh)));
    if (rows.length === 0) rows.push({ label: capitalized(t(day.kwh === null ? "next.unmetered.key_missing" : "next.unmetered.not_visible")), value: "" });
    return { title: shortDay(day.day, language), rows };
  };
  if (!first) return null;
  return (
    <figure className="nx-day-bars">
      <div role="group" aria-label={label} {...frame}>
        {days.map((day, index) => (
          <span key={day.day} data-read={index === at?.index || undefined} data-missing={day.kwh === null && day.measured_kwh === null}>
            {(day.measured_kwh ?? 0) > 0 && <i data-kind="measured" style={{ height: `${(100 * day.measured_kwh!) / most}%` }} />}
            {day.shared_kwh > 0 && <i data-kind="shared" style={{ height: `${(100 * day.shared_kwh) / most}%` }} />}
            {(day.kwh ?? 0) > 0 && <i data-kind="estimated" style={{ height: `${(100 * day.kwh!) / most}%` }} />}
          </span>
        ))}
        {at && <Tip {...at} y={0} lift={0} avoid={[]} reading={said(days[at.index])} />}
      </div>
      <small>
        <span>{shortDay(first.day, language)}</span>
        <span>{shortDay(last.day, language)}</span>
      </small>
      {(measured || shared || missing) && (
        <figcaption>
          {estimated && (
            <span>
              <i data-kind="estimated" /> {t("next.unmetered.key_estimated")}
            </span>
          )}
          {shared && (
            <span>
              <i data-kind="shared" /> {t("next.unmetered.key_shared")}
            </span>
          )}
          {measured && (
            <span>
              <i data-kind="measured" /> {t("next.unmetered.key_measured")}
            </span>
          )}
          {missing && (
            <span>
              <i data-kind="missing" /> {t("next.unmetered.key_missing")}
            </span>
          )}
        </figcaption>
      )}
    </figure>
  );
}

const restorePattern = (pattern: Pattern) => postJson("api/unmetered/dismissed/restore", pattern).then(() => changed());

/** Une consommation qui revient, une seule à la fois. Elle dit ce que WattSlot voit, jamais de quel
 * équipement il s'agit. */
export function Suggestion({ listed = false }: { listed?: boolean }) {
  const { t } = useI18n();
  const { open } = usePanel();
  const { hours } = useSlotText();
  const { data } = useUnmetered();
  const [failed, setFailed] = useState(false);
  const [ignored, setIgnored] = useState<Pattern | null>(null);
  const found = data?.suggestion;
  if (!data) return null;
  const restore = (pattern: Pattern) => {
    setFailed(false);
    return restorePattern(pattern).catch(() => setFailed(true));
  };
  const alert = failed && <p role="alert">{t("next.unmetered.error.failed")}</p>;
  // `listed` : les ignorées sont déjà sous les yeux, dans le même onglet.
  const told = !listed && ignored && data.dismissed.some((item) => item.start === ignored.start && item.end === ignored.end) && (
    <p className="nx-ignored" role="status">
      <span>{t("next.unmetered.ignored", { slot: hours(ignored.start, ignored.end) })}</span>
      <Btn onClick={() => void restore(ignored)}>{t("next.unmetered.restore")}</Btn>
    </p>
  );
  if (!found) {
    return told ? (
      <section className="nx-suggestion">
        {told}
        {alert}
      </section>
    ) : null;
  }
  const known = data.devices.filter((item) => !item.linked && !item.habit.parent);
  const ignore = () => {
    setFailed(false);
    return postJson("api/unmetered/dismissed", found).then(
      () => {
        setIgnored(found);
        return changed();
      },
      () => setFailed(true),
    );
  };
  return (
    <section className="nx-suggestion" aria-label={t("next.unmetered.suggestion")}>
      {told}
      <p>
        <b>{t("next.unmetered.found", { slot: hours(found.start, found.end) })}</b> {t("next.unmetered.found_more", { energy: energyText(found.energy_kwh), days: found.days, total: found.measured_days })}
      </p>
      <div className="nx-ask-actions">
        <Btn onClick={() => void ignore()}>{t("next.unmetered.ignore")}</Btn>
        {known.length > 0 && <Btn onClick={() => open({ kind: "unmetered", act: "edit", pattern: found, id: known.length === 1 ? known[0].id : undefined })}>{t("next.unmetered.attach")}</Btn>}
        <Btn primary onClick={() => open({ kind: "unmetered", act: "new", pattern: found })}>
          {t(known.length > 0 ? "next.unmetered.new" : "next.unmetered.identify")}
        </Btn>
      </div>
      {alert}
    </section>
  );
}

/** Onglet « Sans capteur ». */
export function UnmeteredList({ chosen, onOpen }: { chosen: string | null; onOpen: (key: string) => void }) {
  const { t } = useI18n();
  const { open } = usePanel();
  const { today } = useShell();
  const text = useSlotText();
  const read = useUnmetered();
  const [failed, setFailed] = useState(false);
  const { data } = read;
  if (!data) return <Message title={t(read.loading ? "next.loading" : "next.unavailable")}>{!read.loading && <Btn onClick={read.reload}>{t("next.retry")}</Btn>}</Message>;
  const devices = data.devices.filter((item) => !item.linked);
  return (
    <div className="nx-unmetered">
      <div className="nx-devices-bar">
        <Btn onClick={() => open({ kind: "unmetered", act: "new" })}>
          <Glyph name="plus" size={16} /> {t("next.unmetered.add")}
        </Btn>
      </div>
      <Suggestion listed />
      {devices.length === 0 && <Message title={t("next.unmetered.none")}>{t("next.unmetered.none_help")}</Message>}
      {devices.length > 0 && (
        <div className="nx-cards" data-many={devices.length > 6}>
          {devices.map((item) => {
            const eve = item.days.find((day) => day.day === shiftDay(today, -1));
            return (
              <Plain key={item.id} className="nx-card" aria-current={PREFIX + item.id === chosen} data-state="none" onClick={() => onOpen(PREFIX + item.id)}>
                <DeviceGlyph kind={item.icon} size={34} />
                <span>
                  <b>{item.name}</b>
                  <span className="nx-card-idle">{item.habit.parent ? <Inside parent={item.habit.parent} /> : text.habit(item.habit)}</span>
                  <small>{item.habit.parent ? t("next.unmetered.no_detail") : <Eve value={eve} />}</small>
                </span>
              </Plain>
            );
          })}
        </div>
      )}
      {data.dismissed.length > 0 && (
        <section className="nx-dismissed">
          <h3>{t("next.unmetered.dismissed")}</h3>
          <ul className="nx-list">
            {data.dismissed.map((item) => {
              const faded = data.faded?.some((one) => one.start === item.start && one.end === item.end && one.energy_kwh === item.energy_kwh);
              return (
                <li key={`${item.start}-${item.end}-${item.energy_kwh}`}>
                  <span>
                    {text.hours(item.start, item.end)}
                    <small>{t("next.unmetered.dismissed_help", { energy: energyText(item.energy_kwh), days: item.days, total: item.measured_days })}</small>
                    {faded && <small>{t("next.unmetered.faded")}</small>}
                  </span>
                  <Btn onClick={() => void restorePattern(item).catch(() => setFailed(true))}>{t(faded ? "next.unmetered.unignore" : "next.unmetered.restore")}</Btn>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {failed && <p role="alert">{t("next.unmetered.error.failed")}</p>}
    </div>
  );
}

function Inside({ parent }: { parent: string }) {
  const { t } = useI18n();
  const name = useShell().devices.data?.find((item) => item.key === parent)?.name ?? parent;
  return <>{t("next.upstream.included", { device: name })}</>;
}

/** Hier : une énergie, rien de visible, ou aucune mesure de la maison. Jamais un zéro par défaut. */
function Eve({ value }: { value: DayValue | undefined }) {
  const { t } = useI18n();
  if (!value || value.kwh === null) return <>{t("next.unmetered.eve_missing")}</>;
  if (value.kwh > 0) return <>{t("next.unmetered.eve", { energy: about(value.kwh) })}</>;
  return <>{t(value.shared_kwh > 0 ? "next.unmetered.eve_shared" : "next.unmetered.eve_none", { energy: about(value.shared_kwh) })}</>;
}

/** Fiche d'un équipement sans capteur. ``id`` : il peut avoir été supprimé, ses estimations gardées. */
export function UnmeteredFile({ id }: { id: string }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const { open } = usePanel();
  const { today, devices } = useShell();
  const text = useSlotText();
  const read = useUnmetered();
  const item: Declared | undefined = read.data?.devices.find((one) => one.id === id);
  if (!read.data) return <Message title={t(read.loading ? "next.loading" : "next.unavailable")} />;
  if (!item) return <Message title={t("next.unmetered.gone")}>{t("next.unmetered.gone_help")}</Message>;
  const parent = item.habit.parent ? (devices.data?.find((one) => one.key === item.habit.parent)?.name ?? item.habit.parent) : null;
  const eve = item.days.find((day) => day.day === shiftDay(today, -1));
  const act = (kind: "edit" | "link" | "delete") => open({ kind: "unmetered", act: kind, id });
  return (
    <div className="nx-file nx-unmetered-file">
      <header className="nx-file-head">
        <DeviceGlyph kind={item.icon} size={36} />
        <div>
          <h2>{item.name}</h2>
          <small>{parent ? t("next.unmetered.file_parent", { device: parent }) : t("next.unmetered.file", { hours: text.habit(item.habit) })}</small>
        </div>
      </header>
      {parent && <p>{t("next.unmetered.parent_result", { device: parent })}</p>}
      {/* Mesuré en amont depuis peu : ses jours estimés avant restent lisibles. */}
      {(!parent || item.energy_kwh > 0 || item.shared_kwh > 0) && (
        <>
          <Facts
            items={[
              { label: t("next.unmetered.yesterday"), value: eve && eve.kwh !== null && eve.kwh > 0 ? about(eve.kwh) : "—", help: eve && eve.kwh !== null && eve.kwh > 0 ? undefined : <Eve value={eve} /> },
              {
                label: t("next.unmetered.last_days", { count: item.days.length }),
                value: item.energy_kwh > 0 ? about(item.energy_kwh) : "—",
                help: [item.energy_kwh > 0 && item.cost_eur !== null && `≈\u00a0${money(item.cost_eur)}`, t("next.unattributed.days", { count: item.seen_days, total: item.measured_days })].filter(Boolean).join(" · "),
              },
              item.shared_kwh > 0 && { label: t("next.unmetered.shared_with"), value: about(item.shared_kwh), help: t("next.unmetered.unknown_split") },
            ]}
          />
          <h3>{t("next.unmetered.day_by_day")}</h3>
          <DayBars days={item.days} label={t("next.unmetered.day_by_day")} />
          <p className="nx-note">{t("next.unmetered.no_bar")}</p>
        </>
      )}
      <div className="nx-unmetered-link">
        <p>
          <b>{t("next.unmetered.link_ask")}</b> {!parent && t("next.unmetered.link_help")}
        </p>
        <Btn onClick={() => act("link")}>{t("next.unmetered.link")}</Btn>
      </div>
      {item.versions.length > 1 && <p className="nx-note">{t("next.unmetered.version", { date: shortDay(item.versions[item.versions.length - 1].since, language) })}</p>}
      <div className="nx-ask-actions">
        <Btn onClick={() => act("delete")}>{t("next.unmetered.delete")}</Btn>
        <Btn onClick={() => act("edit")}>{t("next.unmetered.edit")}</Btn>
      </div>
    </div>
  );
}

/** Dans la fiche d'un appareil suivi : il a d'abord été estimé. */
export function PastEstimates({ device }: { device: string }) {
  const { language, t } = useI18n();
  const { open } = usePanel();
  const item = useUnmetered().data?.devices.find((one) => one.linked === device);
  if (!item) return null;
  return (
    <p className="nx-note nx-unchanged">
      {item.measured_from ? t("next.unmetered.estimated_before", { date: shortDay(homeDay(new Date(item.measured_from)), language) }) : t("next.unmetered.not_measured_yet")}{" "}
      <Plain className="nx-link" onClick={() => open({ kind: "unmetered", act: "delete", id: item.id })}>
        {t("next.unmetered.manage")}
      </Plain>
    </p>
  );
}
