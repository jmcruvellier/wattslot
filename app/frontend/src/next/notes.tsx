// Carnet d'un appareil : ses notes, et celles à montrer avec un cycle. Le serveur dit lesquelles
// (``with_notes``) ; rien n'est rapproché ici, et aucune n'est donnée pour une cause.

import { useId, useRef, useState } from "react";

import { deleteRequest, postJson, putJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, minuteOfDay, zoned } from "../i18n/homeTime";
import { longDate, time } from "../plan/format";
import { capitalized } from "../plan/sky";
import Unsaved from "../ui/UnsavedForm";
import type { CycleRecord, DeviceHistory, Note, NoteKind } from "./data";
import { useLeave } from "./leave";
import { usePanel } from "./panel";
import { Btn, Plain } from "./ui";

type T = ReturnType<typeof useI18n>["t"];
type Language = ReturnType<typeof useI18n>["language"];

/** Un écart jugé normal n'est plus signalé : ses mesures restent dites. */
export const stillOdd = (cycle: CycleRecord) => cycle.unusual !== null && cycle.verdict !== "normal";

/** À signaler : un écart pas jugé normal, ou un défaut dit par l'utilisateur, même sans écart. */
export const flagged = (cycle: CycleRecord) => stillOdd(cycle) || cycle.verdict === "fault";

const noon = (day: string) => new Date(`${day}T12:00:00`);

/** « 8 juin », ou « 7–9 juin » pour une période. */
function datesOf(note: Pick<Note, "day" | "until">, language: Language, year = false): string {
  const format = new Intl.DateTimeFormat(language, { day: "numeric", month: year ? "short" : "long", year: year ? "numeric" : undefined });
  return note.until ? format.formatRange(noon(note.day), noon(note.until)) : format.format(noon(note.day));
}

/** Ce que l'utilisateur a répondu d'un cycle : « Jugé normal le 10 juin : programme à 90 °C ». */
export function judgedText(history: DeviceHistory, cycle: CycleRecord, language: Language, t: T): string {
  const note = history.notes.find((item) => item.id === cycle.judgement);
  if (!note) return t(`next.notes.kinds.${cycle.verdict ?? "unknown"}`);
  const date = new Date(note.created_at).toLocaleDateString(language, zoned({ day: "numeric", month: "long" }));
  const label = note.kind === "normal" || note.kind === "fault" ? t(`next.judge.${note.kind}_on`, { date }) : t("next.notes.kinds.unknown");
  return note.text ? t("next.labelled", { label, value: note.text }) : label;
}

const SHOWN = 2;

/** Les notes d'un cycle : les siennes, celles de sa journée, puis celles d'une période finie la
 * veille. ``brief`` : sans titre, et rien s'il n'y en a pas. ``judged`` : sa réponse d'abord, quand
 * aucune autre ligne ne la dit. */
export function CycleNotes({ history, cycle, brief = false, judged = false }: { history: DeviceHistory; cycle: CycleRecord; brief?: boolean; judged?: boolean }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const start = new Date(cycle.start);
  const day = homeDay(start);
  const ids = [...(judged && cycle.judgement != null ? [cycle.judgement] : []), ...(cycle.notes ?? [])];
  const notes = ids.flatMap((id) => history.notes.find((note) => note.id === id) ?? []);
  if (brief && notes.length === 0) return null;
  const about = (note: Note) =>
    [
      note.kind !== "note" && t(`next.notes.kinds.${note.kind}`),
      note.cycle_start ? t("next.notes.on_cycle", { time: time(cycle.start, language) }) : note.until ? capitalized(datesOf(note, language)) : t("next.notes.on_day", { date: datesOf(note, language) }),
      note.until && note.until < day && t("next.notes.before"),
    ]
      .filter(Boolean)
      .join(" · ");
  const book = { view: "devices", device: history.key, tab: "notes" } as const;
  const add = (
    <Plain className="nx-link" onClick={() => go({ ...book, at: { day, minute: minuteOfDay(start) } })}>
      {t("next.notes.add_one")}
    </Plain>
  );
  return (
    <section className="nx-cycle-notes" data-brief={brief || undefined} aria-label={t("next.notes.title")}>
      {!brief && (
        <header>
          <h3>{t("next.notes.title")}</h3>
          {add}
        </header>
      )}
      {notes.length > 0 && (
        <ul>
          {notes.slice(0, SHOWN).map((note) => (
            <li key={note.id}>
              <small>{about(note)}</small>
              {note.text && <span>{note.text}</span>}
            </li>
          ))}
        </ul>
      )}
      {(brief || notes.length > SHOWN) && (
        <footer>
          {notes.length > SHOWN && (
            <Plain className="nx-link" onClick={() => go(book)}>
              {t("next.notes.all", { count: notes.length })}
            </Plain>
          )}
          {brief && add}
        </footer>
      )}
    </section>
  );
}

interface Draft {
  note: Note | null; // celle qu'on modifie
  kind: NoteKind;
  day: string;
  until: string | null;
  start: string | null; // cycle choisi
  text: string;
}

const JUDGED: readonly NoteKind[] = ["normal", "fault", "unknown"];

export function NotesTab({ history, language, at, onChanged }: { history: DeviceHistory; language: Language; at?: { day: string; minute: number }; onChanged: () => void }) {
  const { t } = useI18n();
  const { leave, dialog } = useLeave();
  const today = homeDay();
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const onDay = (day: string) => history.cycles.filter((cycle) => homeDay(new Date(cycle.start)) === day).reverse();
  const empty = (day: string, kind: NoteKind = "note"): Draft => ({ note: null, kind, day, until: null, start: null, text: "" });
  const [draft, setDraft] = useState<Draft>(() => {
    // Demandée depuis un cycle : il est déjà choisi.
    const cycle = at && onDay(at.day).find((item) => minuteOfDay(new Date(item.start)) === at.minute);
    return { ...empty(at && at.day <= today ? at.day : today), start: cycle?.start ?? null };
  });
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const { note, kind, day, until, start, text } = draft;
  const change = (values: Partial<Draft>) => setDraft((old) => ({ ...old, ...values }));
  const cycles = onDay(day);
  // Une réponse donnée à « Normal ? » garde son cycle et son sens : seul son texte se corrige.
  const answer = note?.cycle_start != null && JUDGED.includes(note.kind);
  const known = cycles.some((cycle) => cycle.start === start);
  // Un seul cycle ce jour-là : proposé seulement si la note en vient, pour pouvoir y revenir.
  const from = at?.day === day || (note?.cycle_start != null && note.day === day);
  const choosing = until === null && (cycles.length > 1 || start !== null || (from && cycles.length > 0));
  // Un cycle n'a qu'un jugement : dire lequel un défaut remplacerait.
  const judged = start !== null && kind === "fault" ? cycles.find((cycle) => cycle.start === start) : undefined;
  const replaced = judged?.judgement != null && judged.judgement !== note?.id ? judgedText(history, judged, language, t) : null;
  const url = `api/history/devices/${encodeURIComponent(history.key)}/notes`;
  const act = (run: () => Promise<unknown>, done?: () => void) => {
    setState("busy");
    return run().then(
      () => {
        setState("idle");
        done?.();
        onChanged();
        return true;
      },
      () => {
        setState("failed");
        return false;
      },
    );
  };
  const ready = (text.trim() !== "" || answer) && (until === null || until > day);
  const was = note && { kind: note.kind, day: note.day, until: note.until ?? null, text: note.text };
  const dirty = was ? was.kind !== kind || was.day !== day || was.until !== until || was.text !== text.trim() || start !== cycleStart(note) : text.trim() !== "";
  const save = () => {
    const code = start !== null && JUDGED.includes(kind) ? (note?.code ?? history.cycles.find((cycle) => cycle.start === start)?.unusual ?? null) : null;
    const body = { kind, text: text.trim(), day, until, cycle_start: start, code };
    return act(() => (note ? putJson(`${url}/${note.id}`, body) : postJson(url, body)), () => setDraft(empty(day, answer ? "note" : kind)));
  };
  /** Départ du cycle d'une note, tel que l'historique le connaît aujourd'hui. */
  function cycleStart(item: Note | null): string | null {
    if (!item?.cycle_start) return null;
    return history.cycles.find((cycle) => cycle.judgement === item.id || cycle.notes?.includes(item.id))?.start ?? item.cycle_start;
  }
  const edit = (item: Note) => {
    setDraft({ note: item, kind: item.kind, day: item.day, until: item.until ?? null, start: cycleStart(item), text: item.text });
    setState("idle");
    form.current?.scrollIntoView?.({ block: "nearest" });
    field.current?.focus();
  };
  const kinds: NoteKind[] = answer || !["note", "maintenance", "fault"].includes(kind) ? [kind] : ["note", "maintenance", "fault"];
  const groups = [...new Map(history.notes.map((item) => [`${item.day} ${item.until ?? ""}`, item])).values()];
  return (
    <div className="nx-notes">
      <form
        ref={form}
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void save();
        }}
      >
        <label>
          {t("next.notes.kind")}
          <select value={kind} disabled={kinds.length === 1} onChange={(event) => change({ kind: event.target.value as NoteKind })}>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {t(`next.notes.kinds.${value}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="nx-note-day" data-period={until !== null || undefined}>
          <div>
            <span>
              <label htmlFor={`${id}-day`}>{t(until === null ? "next.notes.day" : "next.notes.from")}</label>
              {until === null && !answer && (
                <Plain className="nx-link" onClick={() => change({ until: day < today ? shift(day, 1) : day, day: day < today ? day : shift(day, -1), start: null })}>
                  {t("next.notes.several")}
                </Plain>
              )}
            </span>
            {/* Un autre jour : le cycle choisi n'en est plus. */}
            <input id={`${id}-day`} type="date" value={day} max={today} disabled={answer} onChange={(event) => event.target.value && change({ day: event.target.value, start: null })} />
          </div>
          {until !== null && (
            <div>
              <span>
                <label htmlFor={`${id}-until`}>{t("next.notes.to")}</label>
                <Plain className="nx-link" onClick={() => change({ until: null })}>
                  {t("next.notes.single")}
                </Plain>
              </span>
              <input id={`${id}-until`} type="date" value={until} min={shift(day, 1)} max={today} onChange={(event) => event.target.value && change({ until: event.target.value })} />
            </div>
          )}
        </div>
        {choosing && (
          <label className="nx-note-cycle">
            {t("next.notes.cycle")}
            <select value={start ?? ""} disabled={answer} onChange={(event) => change({ start: event.target.value || null })}>
              <option value="">{t("next.notes.no_cycle")}</option>
              {start !== null && !known && <option value={start}>{time(start, language)}</option>}
              {cycles.map((cycle) => (
                <option key={cycle.start} value={cycle.start}>
                  {t("next.notes.span", { from: time(cycle.start, language), to: time(cycle.end, language) })}
                </option>
              ))}
            </select>
          </label>
        )}
        {/* Le bouton reste à côté du texte, quoi que prennent les champs du dessus. */}
        <div className="nx-note-entry">
          <label>
            {t("next.notes.text")}
            <input ref={field} value={text} maxLength={500} autoFocus={at !== undefined} placeholder={t("next.notes.example")} onChange={(event) => change({ text: event.target.value })} />
          </label>
          <div className="nx-note-actions">
            {note && <Btn onClick={() => setDraft(empty(day))}>{t("next.cancel")}</Btn>}
            <Btn type="submit" primary disabled={state === "busy" || !ready || (note !== null && !dirty)}>
              {t(note ? "next.judge.save" : "next.notes.add")}
            </Btn>
          </div>
        </div>
        {replaced && <p className="nx-note nx-wide">{t("next.notes.replaces", { value: replaced })}</p>}
        <Unsaved quiet dirty={dirty} save={ready ? save : null} />
      </form>
      {dialog}
      {state === "failed" && <p role="alert">{t("next.failed")}</p>}
      {history.notes.length === 0 && <p className="nx-note">{t("next.notes.none")}</p>}
      <ol className="nx-log">
        {groups.map((group) => (
          <li key={`${group.day} ${group.until ?? ""}`}>
            <time dateTime={group.day}>{capitalized(datesOf(group, language, true))}</time>
            <ul>
              {history.notes
                .filter((item) => item.day === group.day && (item.until ?? null) === (group.until ?? null))
                .map((item) => {
                  const date = longDate(item.day, language);
                  const on = cycleStart(item);
                  return (
                    <li key={item.id} data-kind={item.kind} data-editing={item.id === note?.id || undefined}>
                      <span>
                        <span>
                          <b>{t(`next.notes.kinds.${item.kind}`)}</b>
                          {on && <small> · {t("next.notes.on_cycle", { time: time(on, language) })}</small>}
                        </span>
                        {item.text && <span>{item.text}</span>}
                      </span>
                      <span className="nx-log-actions">
                        <Plain className="nx-link" aria-label={t("next.notes.change_label", { date })} disabled={state === "busy"} onClick={() => item.id !== note?.id && leave(() => edit(item))}>
                          {t("next.notes.change")}
                        </Plain>
                        <Plain
                          className="nx-link"
                          aria-label={t("next.notes.remove_label", { date })}
                          disabled={state === "busy"}
                          onClick={() => void act(() => deleteRequest(`${url}/${item.id}`), () => item.id === note?.id && setDraft(empty(day)))}
                        >
                          {t("next.notes.remove")}
                        </Plain>
                      </span>
                    </li>
                  );
                })}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  );
}

function shift(day: string, by: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + by);
  return date.toISOString().slice(0, 10);
}
