// « Faire tourner » : l'appareil, puis quand, d'un toucher chacun. Déjà demandé, l'appareil prend
// d'abord un cycle de plus ; modifier vise une demande précise, choisie dans la liste. Suivre et
// annuler une demande se fait là où on la voit : Planning.

import { useEffect, useRef, useState } from "react";

import { deleteRequest, postJson, putJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { cycleLabels } from "../plan/cycleLabel";
import { planAgain } from "../plan/declared";
import { clock, hour } from "../plan/format";
import { shiftDay, useNowMinute } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { dayText, pending, uidOf, useRequests, type UserRequest, wish } from "./requests";
import { useShell } from "./shell";
import { Btn, Message, Plain } from "./ui";

type Mode = "asap" | "on" | "by";
interface Wanted {
  mode: Mode;
  day: string;
  finish: number | null;
}

const MODES: Mode[] = ["asap", "on", "by"];
const SHOWN_MS = 10_000;
const NOON = 12;
// « avant 24 h » ne limiterait rien.
const FINISH_HOURS = Array.from({ length: 23 }, (_, index) => index + 1);

/** Heures limites encore possibles : demandé pour aujourd'hui, une heure passée ne se tient plus. */
const boundToday = ({ mode, day }: Wanted, today: string) => mode !== "asap" && day === today;
const isOver = (finish: number, minute: number) => finish * 60 <= minute;
/** Midi, sinon la dernière heure du jour : jamais une heure déjà passée ; aucune après 23 h. */
const firstLimit = (minute: number): number | null => [NOON, FINISH_HOURS[FINISH_HOURS.length - 1]].find((h) => !isOver(h, minute)) ?? null;
/** L'heure limite est passée, le jour même : la demande ne peut plus la tenir. */
const tooLate = (wanted: Wanted, today: string, minute: number) => wanted.finish !== null && boundToday(wanted, today) && isOver(wanted.finish, minute);

const datesOf = ({ mode, day, finish }: Wanted) => ({
  latest: mode === "asap" ? null : day,
  flexible: mode === "by",
  finish_hour: finish,
});

export function RunPanel() {
  const { language, t } = useI18n();
  const { today, view } = useShell();
  const minute = useNowMinute();
  const { open } = usePanel();
  const house = useHouse();
  const { requests, devices, failed } = useRequests();
  const fresh: Wanted = { mode: "asap", day: today, finish: null };
  const [picked, setPicked] = useState<string | null>(null);
  const [wanted, setWanted] = useState(fresh);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [asked, setAsked] = useState<UserRequest | null>(null);
  useEffect(() => {
    if (!asked) return;
    const timer = window.setTimeout(() => setAsked(null), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [asked]);

  const title = <h2>{t("next.nav.run")}</h2>;
  if (!devices) return <div className="nx-ask-run">{title}<Message title={t(failed ? "requests.error" : "next.loading")} /></div>;
  if (devices.length === 0) return <div className="nx-ask-run">{title}<p>{t("requests.no_device")}</p></div>;

  const waiting = pending(requests ?? [], view);
  const chosen = devices.find((item) => item.key === picked) ?? (devices.length === 1 && !asked ? devices[0] : undefined);
  const own = waiting.filter((item) => item.device === chosen?.key).sort((a, b) => a.id - b.id);
  const unknown = chosen?.placeable === false;
  const pick = (key: string) => {
    setPicked(key);
    setWanted(fresh);
    setState("idle");
    setAsked(null);
  };
  const ask = async () => {
    if (!chosen) return;
    setState("busy");
    try {
      // Un cycle de plus n'en change jamais un autre, même demandé ailleurs entre-temps.
      const found = await postJson<UserRequest>("api/requests", { device: chosen.key, ...datesOf(wanted), another: own.length > 0 });
      setState("idle");
      setPicked(null);
      setWanted(fresh);
      setAsked(found);
      planAgain();
    } catch {
      setState("failed");
    }
  };
  const name = (key: string) => devices.find((item) => item.key === key)?.name ?? key;
  const labels = cycleLabels(own.flatMap((item) => (item.cycle ? [item.cycle] : [])));
  const placed = (item: UserRequest) =>
    item.planned_day && item.start_min != null
      ? t("next.asked.planned_at", { day: dayText(item.planned_day, today, language, t), time: clock(item.start_min, language) })
      : wish(item, today, language, t, "for");

  return (
    <div className="nx-ask-run">
      {asked && (
        <p className="nx-asked" role="status">
          <Glyph name="check" size={18} />
          <span>
            <b>{name(asked.device)}</b> {wish(asked, today, language, t)}
          </span>
          <Btn onClick={() => open({ kind: "start", cycle: name(asked.device), day: today, request: uidOf(asked) })}>{t("next.asked.see")}</Btn>
        </p>
      )}
      {title}
      <div className="nx-ask-devices" role="group" aria-label={t("requests.device")}>
        {devices.map((item) => {
          const count = waiting.filter((one) => one.device === item.key).length;
          return (
            <Plain key={item.key} className="nx-ask-device" aria-pressed={item === chosen} onClick={() => pick(item.key)}>
              <DeviceGlyph kind={house.devices.find((one) => one.key === item.key)?.kind ?? null} size={30} />
              <span>
                {item.name}
                {count > 0 && <small>{t("next.asked.waiting", { count })}</small>}
              </span>
            </Plain>
          );
        })}
      </div>
      {chosen && unknown && <p>{t("requests.unknown_cycle")}</p>}
      {chosen && !unknown && (
        <>
          <WhenFields value={wanted} today={today} minute={minute} onChange={setWanted} />
          {state === "failed" && <p role="alert">{t("requests.failed")}</p>}
          <div className="nx-ask-actions">
            <Btn primary disabled={state === "busy" || tooLate(wanted, today, minute)} aria-busy={state === "busy"} onClick={() => void ask()}>
              {t(own.length > 0 ? "requests.add_cycle" : "requests.ask")}
            </Btn>
          </div>
        </>
      )}
      {chosen && own.length > 0 && (
        <div className="nx-ask-pending">
          <p>{t("next.asked.or_edit")}</p>
          <ul>
            {own.map((item) => (
              <li key={item.id}>
                <Plain onClick={() => open({ kind: "edit", request: item.id })}>
                  <span>{(item.cycle && labels.get(item.cycle)) ?? chosen.name}</span>
                  <small>{placed(item)}</small>
                  <Glyph name="chevron-right" size={16} />
                </Plain>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Modifier une demande, celle-là seule. */
export function EditPanel({ request: id }: { request: number }) {
  const { t } = useI18n();
  const { requests, devices, failed } = useRequests();
  const found = requests?.find((item) => item.id === id);
  if (!requests || !devices) return <Message title={t(failed ? "requests.error" : "next.loading")} />;
  if (!found || found.status !== "open") return <Message title={t("next.asked.gone")} />;
  return <EditForm request={found} name={found.cycle ?? devices.find((item) => item.key === found.device)?.name ?? found.device} />;
}

function EditForm({ request, name }: { request: UserRequest; name: string }) {
  const { t } = useI18n();
  const { today } = useShell();
  const minute = useNowMinute();
  const { open } = usePanel();
  const house = useHouse();
  const latest = request.latest?.slice(0, 10);
  const [wanted, setWanted] = useState<Wanted>({
    mode: !latest ? "asap" : request.flexible ? "by" : "on",
    day: latest && latest > today ? latest : today,
    finish: request.finish_hour ?? null,
  });
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const [asking, setAsking] = useState(false);
  const back = () => open({ kind: "start", cycle: name, day: request.planned_day ?? today, request: uidOf(request) });
  const send = async (run: () => Promise<unknown>) => {
    setState("busy");
    try {
      await run();
      planAgain();
      back();
    } catch {
      setState("failed");
    }
  };
  const url = `api/requests/${request.id}`;
  return (
    <div className="nx-ask-run">
      <header className="nx-cycle-head">
        <DeviceGlyph kind={house.devices.find((item) => item.key === request.device)?.kind ?? null} size={34} />
        <div>
          <h2>{name}</h2>
          <p data-tone="dim">{t("requests.edit_title")}</p>
        </div>
      </header>
      <WhenFields value={wanted} today={today} minute={minute} onChange={setWanted} />
      {state === "failed" && <p role="alert">{t("requests.failed")}</p>}
      <div className="nx-ask-actions">
        <Btn disabled={state === "busy"} onClick={back}>
          {t("ui.close")}
        </Btn>
        <Btn primary disabled={state === "busy" || tooLate(wanted, today, minute)} aria-busy={state === "busy"} onClick={() => void send(() => putJson(url, datesOf(wanted)))}>
          {t("settings.save")}
        </Btn>
      </div>
      {asking ? (
        <div className="nx-cycle-ask" role="group" aria-label={t("starts.cancel_request")}>
          <p>{t("next.asked.cancel_sure")}</p>
          <div>
            <Btn primary disabled={state === "busy"} onClick={() => void send(() => deleteRequest(url))}>
              {t("starts.cancel_request")}
            </Btn>
            <Btn onClick={() => setAsking(false)}>{t("next.asked.keep")}</Btn>
          </div>
        </div>
      ) : (
        <Plain className="nx-ask-quiet" onClick={() => setAsking(true)}>
          {t("starts.cancel_request")}
        </Plain>
      )}
    </div>
  );
}

/** Quand : dès que possible, ce jour-là ou au plus tard ; les jours et l'heure limite à la demande. */
function WhenFields({ value, today, minute, onChange: change }: { value: Wanted; today: string; minute: number; onChange: (value: Wanted) => void }) {
  const { language, t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const days = Array.from({ length: 7 }, (_, index) => shiftDay(today, index));
  const far = !days.includes(value.day);
  const bound = boundToday(value, today);
  const over = value.finish !== null && isOver(value.finish, minute);
  // Ramenée à aujourd'hui, une demande n'emporte pas une heure limite déjà passée.
  const onChange = (next: Wanted) => change(next.finish !== null && !tooLate(value, today, minute) && tooLate(next, today, minute) ? { ...next, finish: firstLimit(minute) } : next);
  const hours = FINISH_HOURS.filter((h) => !bound || h === value.finish || !isOver(h, minute));
  const first = bound || value.mode === "asap" ? (firstLimit(minute) ?? (bound ? null : NOON)) : NOON;
  const at = (day: string) => new Date(`${day}T12:00:00`);
  const calendar = () => {
    try {
      input.current?.showPicker();
    } catch {
      input.current?.focus(); // navigateur sans showPicker : la date se saisit
    }
  };
  return (
    <>
      <div className="nx-ask-when">
        <div className="nx-ask-modes" role="group" aria-label={t("requests.date_mode")}>
          {MODES.map((mode) => (
            <Plain key={mode} aria-pressed={mode === value.mode} onClick={() => onChange({ ...value, mode })}>
              {t(`next.asked.mode_${mode}`)}
            </Plain>
          ))}
        </div>
        {value.mode !== "asap" && (
          <div className="nx-ask-days" role="group" aria-label={t("requests.latest")}>
            {days.map((day, index) => (
              <Plain
                key={day}
                aria-pressed={day === value.day}
                aria-label={at(day).toLocaleDateString(language, { weekday: "long", day: "numeric", month: "long" })}
                onClick={() => onChange({ ...value, day })}
              >
                <small>{index === 0 ? t("next.asked.today_short") : index === 1 ? t("plan.tabs.tomorrow") : at(day).toLocaleDateString(language, { weekday: "short" })}</small>
                <b>{at(day).getDate()}</b>
              </Plain>
            ))}
            <span className="nx-ask-other">
              <Plain aria-pressed={far} aria-label={t("next.asked.other_day")} onClick={calendar}>
                {far ? (
                  <>
                    <small>{at(value.day).toLocaleDateString(language, { month: "short" })}</small>
                    <b>{at(value.day).getDate()}</b>
                  </>
                ) : (
                  <>
                    <Glyph name="calendar" size={20} />
                    <small>{t("next.asked.other")}</small>
                  </>
                )}
              </Plain>
              <input
                ref={input}
                type="date"
                tabIndex={-1}
                aria-hidden="true"
                value={value.day}
                min={today}
                onChange={(event) => event.target.value >= today && onChange({ ...value, day: event.target.value })}
              />
            </span>
          </div>
        )}
      </div>
      {value.finish === null ? (
        first !== null && (
          <Plain className="nx-ask-quiet" onClick={() => onChange({ ...value, finish: first })}>
            {t("next.asked.add_limit")}
          </Plain>
        )
      ) : (
        <div className="nx-ask-limit">
          <label>
            <span>{t("requests.finish_before")}</span>
            <select value={value.finish} onChange={(event) => onChange({ ...value, finish: Number(event.target.value) })}>
              {hours.map((h) => (
                <option key={h} value={h}>
                  {hour(h, language)}
                </option>
              ))}
            </select>
          </label>
          <Plain className="nx-ask-quiet" onClick={() => onChange({ ...value, finish: null })}>
            {t("next.asked.remove_limit")}
          </Plain>
          {over && value.mode === "asap" && <small>{t("next.asked.limit_tomorrow")}</small>}
          {over && bound && <small role="alert">{t("next.asked.limit_over")}</small>}
        </div>
      )}
    </>
  );
}
