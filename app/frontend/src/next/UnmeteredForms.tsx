// Équipement sans capteur : le déclarer, le modifier, y relier un capteur, le supprimer. Chaque
// écran montre ce que l'enregistrement changerait avant de l'enregistrer ; rien ne change au passé
// sans un choix explicite.

import { useEffect, useId, useState, type ReactNode } from "react";

import { ApiError, deleteRequest, postJson, putJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, hourOfDay, zoned } from "../i18n/homeTime";
import { power, wholeHour } from "../plan/format";
import Select from "../ui/Select";
import Unsaved from "../ui/UnsavedForm";
import { shiftDay, useApi, type EstimateIcon } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph } from "./icons";
import { usePanel, type Panel } from "./panel";
import { useShell } from "./shell";
import { Btn, Facts, Message, Plain } from "./ui";
import { about, DayBars, useSlotText } from "./UnmeteredViews";
import { energyText, shownGap } from "./units";
import { changed, ICONS, useUnmetered, withSlot, type DayValue, type Declared, type Habit, type Slot } from "./unmetered";

const KNOWN = ["name_missing", "name_used", "slot_missing", "slot_empty", "season_incomplete", "parent_unknown", "since_future", "sensor_used", "already_linked"];
const SHOWN_DAYS = 28;

function errorOf(error: unknown): string {
  const detail = error instanceof ApiError ? error.detail : null;
  const code = typeof detail === "string" ? detail : Array.isArray(detail) ? (detail[0] as { code?: string } | undefined)?.code : null;
  return code && KNOWN.includes(code) ? code : "failed";
}

interface Change {
  since: string;
  before_kwh: number;
  after_kwh: number;
  shared_before_kwh: number;
  shared_after_kwh: number;
  others_before_kwh: number;
  others_after_kwh: number;
  unattributed_before_kwh: number;
  unattributed_after_kwh: number;
}

interface Preview {
  days: DayValue[];
  seen_days: number;
  measured_days: number;
  energy_kwh: number;
  mean_w: number | null;
  change: Change | null;
}

/** Réponse à un envoi, refait quand ``body`` change : l'aperçu d'un formulaire en cours. */
function usePosted<T>(url: string | null, body: unknown): { data: T | undefined; error: string | null; waiting: boolean } {
  const wanted = url === null ? null : JSON.stringify([url, body]);
  const [state, setState] = useState<{ wanted: string; data?: T; error: string | null } | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    let live = true;
    const [to, sent] = JSON.parse(wanted) as [string, unknown];
    const timer = window.setTimeout(() => {
      postJson<T>(to, sent).then(
        (data) => live && setState({ wanted, data, error: null }),
        (error: unknown) => live && setState({ wanted, error: errorOf(error) }),
      );
    }, 350);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [wanted]);
  const own = state?.wanted === wanted;
  // Pendant la relecture, l'aperçu d'avant reste à l'écran, atténué.
  return { data: wanted === null ? undefined : state?.data, error: own ? (state?.error ?? null) : null, waiting: wanted !== null && !own };
}

function Field({ label, optional, help, children }: { label: string; optional?: boolean; help?: ReactNode; children: ReactNode }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="nx-field" role="group" aria-labelledby={id}>
      <span id={id}>
        {label} {optional && <small>{t("next.unmetered.form.optional")}</small>}
      </span>
      {children}
      {help && <small>{help}</small>}
    </div>
  );
}

function Choice<K extends string>({ value, options, onChange }: { value: K; options: { key: K; label: string }[]; onChange: (key: K) => void }) {
  return (
    <div className="nx-ask-modes" style={{ gridTemplateColumns: `repeat(${options.length}, 1fr)` }}>
      {options.map((item) => (
        <Plain key={item.key} aria-pressed={item.key === value} onClick={() => onChange(item.key)}>
          {item.label}
        </Plain>
      ))}
    </div>
  );
}

function SlotField({ slot, onChange, onRemove }: { slot: Slot; onChange: (slot: Slot) => void; onRemove: (() => void) | null }) {
  const { language, t } = useI18n();
  const { month } = useSlotText();
  const seasonal = slot.first_month != null;
  const months = Array.from({ length: 12 }, (_, index) => (
    <option key={index} value={index + 1}>
      {month(index + 1)}
    </option>
  ));
  return (
    <div className="nx-slot">
      <div>
        <select aria-label={t("next.unmetered.form.from")} value={slot.start} onChange={(event) => onChange({ ...slot, start: Number(event.target.value) })}>
          {Array.from({ length: 24 }, (_, hour) => (
            <option key={hour} value={hour}>
              {wholeHour(hour, language)}
            </option>
          ))}
        </select>
        <span>{t("next.unmetered.form.to")}</span>
        <select aria-label={t("next.unmetered.form.until")} value={slot.end} onChange={(event) => onChange({ ...slot, end: Number(event.target.value) })}>
          {Array.from({ length: 24 }, (_, hour) => (
            <option key={hour + 1} value={hour + 1}>
              {wholeHour(hour + 1, language)}
            </option>
          ))}
        </select>
        {onRemove && (
          <Plain className="nx-ask-quiet" onClick={onRemove}>
            {t("next.unmetered.form.remove_slot")}
          </Plain>
        )}
      </div>
      <label className="nx-slot-season">
        <input type="checkbox" checked={seasonal} onChange={() => onChange(seasonal ? { start: slot.start, end: slot.end } : { ...slot, first_month: 11, last_month: 3 })} />
        {t("next.unmetered.form.season")}
      </label>
      {seasonal && (
        <div>
          <select aria-label={t("next.unmetered.form.first_month")} value={slot.first_month!} onChange={(event) => onChange({ ...slot, first_month: Number(event.target.value) })}>
            {months}
          </select>
          <span>{t("next.unmetered.form.to")}</span>
          <select aria-label={t("next.unmetered.form.last_month")} value={slot.last_month!} onChange={(event) => onChange({ ...slot, last_month: Number(event.target.value) })}>
            {months}
          </select>
        </div>
      )}
    </div>
  );
}

type UnmeteredPanelOf = Extract<Panel, { kind: "unmetered" }>;

export default function UnmeteredPanel({ act, id, pattern }: UnmeteredPanelOf) {
  const { t } = useI18n();
  const { open } = usePanel();
  const read = useUnmetered();
  if (act === "new") return <Editor pattern={pattern} />;
  if (!read.data) return <Message title={t(read.loading ? "next.loading" : "next.unavailable")} />;
  if (id === undefined) {
    // La consommation proposée, à rattacher à l'un des équipements déjà déclarés.
    const known = read.data.devices.filter((item) => !item.linked && !item.habit.parent);
    return (
      <div className="nx-unmetered-form">
        <h2>{t("next.unmetered.attach_title")}</h2>
        <p className="nx-note">{t("next.unmetered.attach_help")}</p>
        <div className="nx-ask-devices">
          {known.map((item) => (
            <Plain key={item.id} className="nx-ask-device" onClick={() => open({ kind: "unmetered", act: "edit", id: item.id, pattern })}>
              <DeviceGlyph kind={item.icon} size={28} />
              <span>{item.name}</span>
            </Plain>
          ))}
        </div>
      </div>
    );
  }
  const device = read.data.devices.find((item) => item.id === id);
  if (!device) return <Message title={t("next.unmetered.gone")}>{t("next.unmetered.gone_help")}</Message>;
  if (act === "edit") return <Editor device={device} pattern={pattern} />;
  if (act === "link") return <LinkForm device={device} />;
  return <DeleteForm device={device} />;
}

interface Sources {
  devices: [string, string][];
  sensors: { entity_id: string; name: string | null; unit: string | null }[];
}

type Start = "today" | "recent" | "custom";

function Editor({ device, pattern }: { device?: Declared; pattern?: { start: number; end: number; mean_w: number } }) {
  const { t } = useI18n();
  const { open } = usePanel();
  const { today, devices } = useShell();
  const text = useSlotText();
  const first: Habit = device?.habit ?? { slots: pattern ? [] : [{ start: 18, end: 20 }] };
  const from = pattern ? withSlot(first, pattern) : first;
  const [name, setName] = useState(device?.name ?? "");
  const [icon, setIcon] = useState<EstimateIcon>(device?.icon ?? "OtherLoad");
  const [slots, setSlots] = useState<Slot[]>(from.slots.length > 0 ? from.slots : [{ start: 18, end: 20 }]);
  const [watts, setWatts] = useState(from.power_w ? String(from.power_w) : "");
  const [measured, setMeasured] = useState(Boolean(from.parent));
  const [parent, setParent] = useState(from.parent ?? "");
  const [start, setStart] = useState<Start>("today");
  const [day, setDay] = useState(shiftDay(today, -SHOWN_DAYS));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const sources = useApi<Sources>("api/unmetered/sources", 0).data;
  const typed = Number(watts.replace(",", "."));
  // Une fois « Oui » choisi, heures et puissance ne comptent plus : elles ne bloquent rien.
  const wrong = !measured && watts.trim() !== "" && !(typed >= 1 && typed <= 50_000);
  const habit: Habit = measured ? { slots: [], power_w: null, parent: parent || null } : { slots, power_w: watts.trim() && !wrong ? Math.round(typed) : null, parent: null };
  const since = start === "today" ? null : start === "recent" ? shiftDay(today, -SHOWN_DAYS) : day;
  const missing = measured && !parent;
  const ready = !missing && !wrong && (start !== "custom" || Boolean(day)) && (measured || slots.every((slot) => slot.start !== slot.end));
  const body = { icon, habit, since };
  const preview = usePosted<Preview>(ready ? "api/unmetered/preview" : null, { ...body, id: device?.id ?? null });
  const parents = sources?.devices ?? [];
  const above = parents.find(([key]) => key === parent)?.[1] ?? devices.data?.find((item) => item.key === parent)?.name ?? "";
  const touch = <T,>(set: (value: T) => void) => (value: T) => {
    setTouched(true);
    setError(null);
    set(value);
  };
  const save = async (): Promise<boolean> => {
    if (saving) return false;
    if (!name.trim() || !ready) {
      setError(!name.trim() ? "name_missing" : missing ? "parent_unknown" : wrong ? "power_wrong" : slots.some((slot) => slot.start === slot.end) ? "slot_empty" : "failed");
      return false;
    }
    setSaving(true);
    try {
      const sent = { ...body, name: name.trim() };
      if (device) await putJson(`api/unmetered/${device.id}`, sent);
      else await postJson("api/unmetered", sent);
    } catch (reason) {
      setError(errorOf(reason));
      setSaving(false);
      return false;
    }
    setTouched(false);
    await changed();
    return true;
  };
  const submit = () => void save().then((done) => done && open(null));
  const said = name.trim() || t("next.unmetered.form.this_device");
  const slotOf = (index: number) => touch((slot: Slot) => setSlots(slots.map((one, at) => (at === index ? slot : one))));
  return (
    <form
      className="nx-unmetered-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h2>{device ? t("next.unmetered.form.edit", { device: device.name }) : t("next.unmetered.form.title")}</h2>
      {!measured && <p className="nx-note">{t(device && pattern ? "next.unmetered.form.attach_help" : "next.unmetered.form.help")}</p>}
      <label className="nx-field">
        <span>{t("next.unmetered.form.name")}</span>
        <input value={name} maxLength={60} autoComplete="off" onChange={(event) => touch(setName)(event.target.value)} />
      </label>
      <Field label={t("next.unmetered.form.icon")}>
        <div className="nx-icons">
          {ICONS.map((kind) => (
            <Plain key={kind} className="nx-ask-device" aria-pressed={kind === icon} aria-label={t(`next.unmetered.icon.${kind}`)} title={t(`next.unmetered.icon.${kind}`)} onClick={() => touch(setIcon)(kind)}>
              <DeviceGlyph kind={kind} size={24} />
            </Plain>
          ))}
        </div>
      </Field>
      {!measured && (
        <>
          <Field label={t("next.unmetered.form.hours")} help={device ? t("next.unmetered.form.so_far", { hours: text.habit(device.habit) || "—" }) : undefined}>
            {slots.map((slot, index) => (
              <SlotField key={index} slot={slot} onChange={slotOf(index)} onRemove={slots.length > 1 ? () => touch(setSlots)(slots.filter((_, at) => at !== index)) : null} />
            ))}
            {slots.length < 6 && (
              <Plain className="nx-ask-quiet" onClick={() => touch(setSlots)([...slots, { start: slots[slots.length - 1].end % 24, end: Math.min(24, (slots[slots.length - 1].end % 24) + 2) }])}>
                {t("next.unmetered.form.add_slot")}
              </Plain>
            )}
          </Field>
          <Field
            label={t("next.unmetered.form.power")}
            optional
            help={[preview.data?.mean_w ? t("next.unmetered.form.observed", { power: power(Math.round(preview.data.mean_w / 10) * 10 || preview.data.mean_w) }) : null, t("next.unmetered.form.power_help")].filter(Boolean).join(" ")}
          >
            <span className="nx-watts">
              <input inputMode="numeric" aria-label={t("next.unmetered.form.power")} aria-invalid={wrong} value={watts} onChange={(event) => touch(setWatts)(event.target.value)} /> W
            </span>
          </Field>
        </>
      )}
      <Field label={t("next.unmetered.form.measured")} help={measured ? undefined : t("next.unmetered.form.measured_help")}>
        <Choice
          value={measured ? "yes" : "no"}
          options={[
            { key: "no", label: t("next.unmetered.form.no") },
            { key: "yes", label: t("next.unmetered.form.yes") },
          ]}
          onChange={(value) => touch(setMeasured)(value === "yes")}
        />
      </Field>
      {measured && (
        <Field label={t("next.unmetered.form.which")}>
          <Select value={parent} aria-label={t("next.unmetered.form.which")} onChange={(event) => touch(setParent)(event.target.value)}>
            <option value="">{t("next.unmetered.form.choose")}</option>
            {parents.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label={t(device ? "next.unmetered.form.apply" : "next.unmetered.form.start")} help={start === "today" ? t(device ? "next.unmetered.form.today_edit" : "next.unmetered.form.today_new") : t("next.unmetered.form.past_help")}>
        <Choice
          value={device && start !== "today" ? "recent" : start}
          options={
            device
              ? [
                  { key: "today", label: t("next.unmetered.form.apply_today") },
                  { key: "recent", label: t("next.unmetered.form.apply_past") },
                ]
              : [
                  { key: "today", label: t("next.unmetered.form.start_today") },
                  { key: "recent", label: t("next.unmetered.form.start_recent") },
                  { key: "custom", label: t("next.unmetered.form.start_custom") },
                ]
          }
          onChange={touch((value: Start) => {
            setDay(shiftDay(today, -SHOWN_DAYS));
            setStart(device && value === "recent" ? "custom" : value);
          })}
        />
        {start === "custom" && (
          <label className="nx-since">
            <span>{t("next.unmetered.form.since")}</span>
            <input type="date" value={day} max={today} onChange={(event) => touch(setDay)(event.target.value)} />
          </label>
        )}
      </Field>
      {measured ? (
        parent && (
          <section className="nx-preview">
            <h3>{t("next.unmetered.form.preview_plain")}</h3>
            <p>{t("next.unmetered.parent_result", { device: above })}</p>
            <ul className="nx-parent-tree">
              <li>
                <DeviceGlyph kind={devices.data?.find((item) => item.key === parent)?.kind} size={22} />
                <span>{above}</span>
              </li>
              <li>
                <DeviceGlyph kind={icon} size={20} />
                <span>{said}</span>
                <small>{t("next.unmetered.inside", { device: above })}</small>
              </li>
            </ul>
            {pattern && (
              <p className="nx-note">
                {t("next.unmetered.found_plain", { slot: text.hours(pattern.start, pattern.end) })} {t("next.unmetered.stays")}
              </p>
            )}
            {preview.data?.change && <ChangeTable change={preview.data.change} name={said} />}
          </section>
        )
      ) : (
        <section className="nx-preview" data-waiting={preview.waiting} aria-live="polite">
          <h3>{t("next.unmetered.form.preview", { count: SHOWN_DAYS })}</h3>
          {preview.data ? (
            <>
              <DayBars days={preview.data.days} label={t("next.unmetered.form.preview", { count: SHOWN_DAYS })} />
              <p>
                {preview.data.seen_days === 0
                  ? t("next.unmetered.form.nothing", { total: preview.data.measured_days })
                  : [
                      t(preview.data.seen_days === 1 ? "next.unmetered.form.total_one" : "next.unmetered.form.total", { energy: about(preview.data.energy_kwh), days: preview.data.seen_days }),
                      preview.data.measured_days > preview.data.seen_days && t("next.unmetered.form.other_days", { count: preview.data.measured_days - preview.data.seen_days }),
                    ]
                      .filter(Boolean)
                      .join(" ")}
              </p>
              {start === "today" ? <p className="nx-note">{t(device ? "next.unmetered.form.only_shown_edit" : "next.unmetered.form.only_shown")}</p> : preview.data.change && <ChangeTable change={preview.data.change} name={said} />}
              {start !== "today" && <p className="nx-note">{t("next.unmetered.form.not_sure", { device: said })}</p>}
            </>
          ) : (
            <p className="nx-note">{preview.error ? t(`next.unmetered.error.${preview.error}`) : t("next.loading")}</p>
          )}
          <p className="nx-note">{t("next.unmetered.form.refining")}</p>
        </section>
      )}
      {error && <p role="alert">{t(`next.unmetered.error.${error}`)}</p>}
      <div className="nx-ask-actions">
        <Unsaved quiet dirty={touched} save={save} />
        <Btn onClick={() => open(null)}>{t("next.unmetered.form.cancel")}</Btn>
        <Btn primary type="submit" disabled={saving}>
          {t("next.unmetered.form.save")}
        </Btn>
      </div>
    </form>
  );
}

/** Avant et après, depuis le premier jour touché. */
function ChangeTable({ change, name }: { change: Change; name: string }) {
  const { language, t } = useI18n();
  const estimated = (value: number) => (value > 0 ? about(value) : "—");
  const rows: [string, string, string][] = [[name, estimated(change.before_kwh), estimated(change.after_kwh)]];
  if (change.shared_before_kwh > 0 || change.shared_after_kwh > 0) rows.push([t("next.unmetered.shared_with"), estimated(change.shared_before_kwh), estimated(change.shared_after_kwh)]);
  if (Math.abs(change.others_before_kwh - change.others_after_kwh) >= 0.05) rows.push([t("next.unmetered.others"), estimated(change.others_before_kwh), estimated(change.others_after_kwh)]);
  // Les énergies écrites s'additionnent au même total avant et après : l'arrondi ne le change pas.
  const gained = shownGap(change.before_kwh, change.after_kwh) + shownGap(change.shared_before_kwh, change.shared_after_kwh) + shownGap(change.others_before_kwh, change.others_after_kwh);
  rows.push([t("next.unattributed.name"), energyText(change.unattributed_before_kwh), energyText(Math.max(0, shownGap(change.unattributed_before_kwh, -gained)))]);
  return (
    <>
      <h3>{t("next.unmetered.form.change", { date: new Date(`${change.since}T12:00:00`).toLocaleDateString(language, { day: "numeric", month: "long", year: "numeric" }) })}</h3>
      <table className="nx-table nx-change">
        <thead>
          <tr>
            <td />
            <th scope="col">{t("next.unmetered.form.before")}</th>
            <th scope="col">{t("next.unmetered.form.after")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, before, after]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{before}</td>
              <td>{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="nx-note">{t("next.unmetered.house_same")}</p>
    </>
  );
}

interface LinkPreview {
  measured_from: string | null;
  stopped_from: string | null; // fin de l'estimation : ce capteur, ou un autre relié avant
  days: DayValue[];
  estimated_kwh: number;
  replaced_kwh: number;
  measured_kwh: number | null;
}

function LinkForm({ device }: { device: Declared }) {
  const { language, t } = useI18n();
  const { open, go } = usePanel();
  const house = useHouse();
  const sources = useApi<Sources>("api/unmetered/sources", 0);
  const [picked, setPicked] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const tracked = picked.startsWith("d:");
  const body = tracked ? { device: picked.slice(2) } : { entity_id: picked.slice(2) };
  const preview = usePosted<LinkPreview>(picked ? `api/unmetered/${device.id}/link/preview` : null, body);
  const target = sources.data?.devices.find(([key]) => `d:${key}` === picked)?.[1];
  const from = preview.data?.stopped_from ? new Date(preview.data.stopped_from) : null;
  const first = preview.data?.measured_from ? new Date(preview.data.measured_from) : null;
  const said = (moment: Date) => t("next.unmetered.link_form.moment", { date: moment.toLocaleDateString(language, zoned({ day: "numeric", month: "long" })), time: wholeHour(hourOfDay(moment), language) });
  const when = from && said(from);
  // Mesuré depuis plus longtemps que les jours montrés : l'énergie ne porte que sur eux.
  const shown = preview.data?.days[0]?.day;
  const older = from !== null && shown !== undefined && homeDay(from) < shown;
  const save = async () => {
    setSaving(true);
    try {
      await postJson(`api/unmetered/${device.id}/link`, body);
    } catch (reason) {
      setError(errorOf(reason));
      setSaving(false);
      return;
    }
    house.reload();
    await changed();
    open(null);
    go({ view: "devices", device: tracked ? picked.slice(2) : `unmetered-${device.id}`, tab: null });
  };
  return (
    <div className="nx-unmetered-form">
      <h2>{t("next.unmetered.link_form.title", { device: device.name })}</h2>
      {!sources.data ? (
        <Message title={t(sources.loading ? "next.loading" : "next.unavailable")} />
      ) : (
        <Field label={t("next.unmetered.link_form.source")} help={t("next.unmetered.link_form.source_help")}>
          <Select value={picked} aria-label={t("next.unmetered.link_form.source")} onChange={(event) => (setError(null), setPicked(event.target.value))}>
            <option value="">{t("next.unmetered.form.choose")}</option>
            {sources.data.devices.map(([key, label]) => (
              <option key={key} value={`d:${key}`}>
                {t("next.unmetered.link_form.tracked", { device: label })}
              </option>
            ))}
            {sources.data.sensors.map((item) => (
              <option key={item.entity_id} value={`s:${item.entity_id}`}>
                {item.name && item.name !== item.entity_id ? `${item.name} (${item.entity_id})` : item.entity_id}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {picked && preview.error && <p role="alert">{t(`next.unmetered.error.${preview.error}`)}</p>}
      {picked && !preview.data && !preview.error && <p className="nx-note">{t("next.loading")}</p>}
      {picked && preview.data && !preview.error && (
        <section className="nx-preview" data-waiting={preview.waiting}>
          {(first || !from) && <p>{first ? t("next.unmetered.link_form.first", { when: said(first) }) : t("next.unmetered.link_form.no_first")}</p>}
          <h3>{t("next.unmetered.form.preview", { count: SHOWN_DAYS })}</h3>
          <DayBars days={preview.data.days} label={t("next.unmetered.form.preview", { count: SHOWN_DAYS })} />
          <Facts
            items={[
              (when === null || preview.data.estimated_kwh > 0) && { label: when ? t("next.unmetered.link_form.before", { when }) : t("next.unmetered.link_form.until_first"), value: preview.data.estimated_kwh > 0 ? about(preview.data.estimated_kwh) : "—", help: t("next.unmetered.link_form.stays") },
              when !== null && { label: older ? t("next.unmetered.last_days", { count: SHOWN_DAYS }) : t("next.unmetered.link_form.after", { when }), value: preview.data.measured_kwh === null ? "—" : energyText(preview.data.measured_kwh), help: t(preview.data.measured_kwh === null ? "next.gap_missing" : "next.unmetered.link_form.measured") },
              when !== null && preview.data.replaced_kwh > 0 && { label: t("next.unmetered.link_form.replaced"), value: about(preview.data.replaced_kwh), help: t("next.unmetered.link_form.replaced_help") },
            ]}
          />
          <p className="nx-note">{t("next.unmetered.link_form.gaps")}</p>
          <p className="nx-note">{target ? t("next.unmetered.link_form.joins", { device: device.name, target }) : t("next.unmetered.link_form.moves", { device: device.name })}</p>
        </section>
      )}
      {error && <p role="alert">{t(`next.unmetered.error.${error}`)}</p>}
      <div className="nx-ask-actions">
        <Btn onClick={() => open(null)}>{t("next.unmetered.form.cancel")}</Btn>
        <Btn primary disabled={!preview.data || preview.waiting || preview.error !== null || saving} onClick={() => void save()}>
          {t("next.unmetered.link_form.save")}
        </Btn>
      </div>
    </div>
  );
}

function DeleteForm({ device }: { device: Declared }) {
  const { t } = useI18n();
  const { open } = usePanel();
  const past = useApi<{ estimated_kwh: number; shared_kwh: number }>(`api/unmetered/${device.id}/past`, 0);
  // Déjà relié à un capteur : seules ses estimations peuvent partir, il reste suivi.
  const linked = device.linked !== null;
  const [withdraw, setWithdraw] = useState(linked);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await deleteRequest(`api/unmetered/${device.id}?withdraw=${withdraw}`);
    } catch (reason) {
      setError(errorOf(reason));
      setSaving(false);
      return;
    }
    await changed();
    open(null);
  };
  const energy = past.data && past.data.estimated_kwh > 0 ? about(past.data.estimated_kwh) : null;
  const option = (value: boolean, label: string, help: string) => (
    <label className="nx-option" data-on={withdraw === value}>
      <input type="radio" name="withdraw" checked={withdraw === value} onChange={() => setWithdraw(value)} />
      <span>
        <b>{label}</b>
        <small>{help}</small>
      </span>
    </label>
  );
  return (
    <div className="nx-unmetered-form">
      <h2>{t(linked ? "next.unmetered.delete_form.title_linked" : "next.unmetered.delete_form.title", { device: device.name })}</h2>
      <p>{t(linked ? "next.unmetered.delete_form.linked" : "next.unmetered.delete_form.stops", { device: device.name })}</p>
      {!past.data ? (
        <p className="nx-note">{t(past.loading ? "next.loading" : "next.unavailable")}</p>
      ) : (
        <>
          <p>{energy ? t("next.unmetered.delete_form.past", { energy }) : t("next.unmetered.delete_form.no_past")}</p>
          {energy && !linked && (
            <div className="nx-options" role="radiogroup" aria-label={t("next.unmetered.delete_form.past", { energy })}>
              {option(false, t("next.unmetered.delete_form.keep"), t("next.unmetered.delete_form.keep_help", { device: device.name }))}
              {option(true, t("next.unmetered.delete_form.remove"), t("next.unmetered.delete_form.remove_help"))}
            </div>
          )}
          {energy && linked && <p className="nx-note">{t("next.unmetered.delete_form.remove_help")}</p>}
          {past.data.shared_kwh > 0 && <p className="nx-note">{t("next.unmetered.delete_form.shared", { energy: about(past.data.shared_kwh) })}</p>}
          <p className="nx-note">{t("next.unmetered.delete_form.measures")}</p>
        </>
      )}
      {error && <p role="alert">{t(`next.unmetered.error.${error}`)}</p>}
      <div className="nx-ask-actions">
        <Btn onClick={() => open(null)}>{t("next.unmetered.form.cancel")}</Btn>
        <Btn primary disabled={saving || !past.data || (linked && !energy)} onClick={() => void save()}>
          {t(linked ? "next.unmetered.delete_form.withdraw" : "next.unmetered.delete")}
        </Btn>
      </div>
    </div>
  );
}
