// « Sans capteur », dans les demandes d'un jour : dire qu'un équipement que rien ne mesure ne
// tournera pas ce jour-là, ou à quelles heures il tournera. La prévision et le plan en tiennent
// compte ; WattSlot ne commande pas ces équipements, et leurs habitudes ne changent pas.

import { useEffect, useRef, useState } from "react";

import { deleteRequest, postJson, putJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { refresh } from "../plan/declared";
import { duration, wholeHour } from "../plan/format";
import { capitalized } from "../plan/sky";
import Button from "../ui/Button";
import { shiftDay, useApi, type EstimateIcon } from "./data";
import { DeviceGlyph } from "./icons";
import { usePanel, type RequestsFocus } from "./panel";
import { useShell } from "./shell";
import { Btn } from "./ui";
import { energyText } from "./units";
import { PREFIX } from "./unmetered";

export const LAST_DAY = 6; // dernier jour du plan

type Span = [number, number];

export interface DayDevice {
  id: string;
  name: string;
  icon: EstimateIcon;
  usual: Span[];
  counted_kwh: number; // sa part dans la prévision, sans annonce
  day_kwh: number | null; // une journée où il tourne ; ``null`` : puissance inconnue
  length: number; // … et combien d'heures elle dure
  runs: boolean | null; // annoncé
  told: Span[];
  told_kwh: number;
  can_skip: boolean;
  can_run: boolean;
  can_move: boolean;
  can_cancel: boolean;
  shared_with: string[];
}

export interface DayDevices {
  day: string;
  first_hour: number; // une heure passée ne s'annonce plus
  devices: DayDevice[];
}

/** Équipements sans capteur de ``day`` ; aucun un jour passé, ou que le plan n'atteint pas. */
export function useDayDevices(day: string): DayDevices | undefined {
  const { today } = useShell();
  const near = day >= today && day <= shiftDay(today, LAST_DAY);
  const { data } = useApi<DayDevices>(near ? `api/unmetered/days/${day}` : null, 5 * 60_000);
  return near && data?.day === day && data.devices.length > 0 ? data : undefined;
}

/** Ce que ``focus`` d'un panneau désigne : un équipement sans capteur, pas une demande. */
export const focusOf = (device: string) => `${PREFIX}${device}`;

export function DayUnmetered({ data, focus = null }: { data: DayDevices; focus?: RequestsFocus | null }) {
  const { t } = useI18n();
  return (
    <section aria-label={t("next.unmetered.no_sensor")}>
      <h3>{t("next.unmetered.no_sensor")}</h3>
      <p className="nx-asks-how nx-asks-intro">{t("next.unmetered.day.help")}</p>
      <ul className="nx-asks nx-asks-told">
        {data.devices.map((device) => (
          <Card key={`${data.day} ${device.id}${focus?.id === focusOf(device.id) ? ` ${focus.at}` : ""}`} device={device} data={data} focused={focus?.id === focusOf(device.id)} />
        ))}
      </ul>
    </section>
  );
}

function Card({ device, data, focused }: { device: DayDevice; data: DayDevices; focused: boolean }) {
  const { language, t } = useI18n();
  const { open } = usePanel();
  const [other, setOther] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "failed" | "later">("idle");
  const box = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (focused) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);
  const list = new Intl.ListFormat(language);
  const hours = (spans: Span[]) => list.format(spans.map(([from, to]) => t("next.unmetered.day.hours", { from: wholeHour(from, language), to: wholeHour(to, language) })));
  const usual = { hours: hours(device.usual) };
  const energy = { energy: energyText(device.told_kwh) };
  const busy = state === "saving";

  /** Le choix d'abord, puis le nouveau plan : un calcul qui échoue ne perd pas le choix. */
  const save = async (change: () => Promise<unknown>) => {
    setState("saving");
    try {
      await change();
    } catch {
      setState("failed");
      return;
    }
    setOther(false);
    void refresh();
    try {
      await postJson("api/planning/run", {});
      await refresh();
      setState("idle");
    } catch {
      setState("later");
    }
  };
  const url = `api/unmetered/days/${data.day}/${device.id}`;
  const tell = (body: { runs: boolean; start?: number; end?: number }) => void save(() => putJson(url, body));

  const said = () => {
    if (device.runs === false) return [t("next.unmetered.day.off"), t("next.unmetered.day.removed", energy)];
    if (device.runs) {
      const moved = hours(device.told) !== usual.hours;
      return [
        t("next.unmetered.day.on", { hours: hours(device.told) }),
        [t(`next.unmetered.day.${device.counted_kwh > 0 ? "counted" : "added"}`, energy), moved && t("next.unmetered.day.also", usual)].filter(Boolean).join(", "),
      ];
    }
    if (device.counted_kwh <= 0) return [t("next.unmetered.day.none"), t("next.unmetered.day.rarely", usual)];
    const counted = t("next.unmetered.day.counted", { energy: energyText(device.counted_kwh) });
    const over = !device.can_skip && device.shared_with.length === 0;
    return [t("next.unmetered.day.usual", usual), over ? capitalized(t("next.unmetered.day.passed")) : counted];
  };
  const [status, detail] = said();
  const stuck = device.runs === null && (device.shared_with.length > 0 ? t(`next.unmetered.day.${device.can_skip ? "partly" : "shared"}`, { devices: list.format(device.shared_with) }) : device.day_kwh === null ? t("next.unmetered.day.no_power") : null);
  const about = (label: string) => `${label}, ${device.name}`;
  return (
    <li ref={box} data-focus={focused || undefined}>
      <DeviceGlyph kind={device.icon} size={26} />
      <div>
        <b>{device.name}</b>
        <span>{capitalized(status)}</span>
        <small>{detail}</small>
        {stuck && <small>{stuck}</small>}
      </div>
      <div className="nx-cycle-acts">
        {device.can_skip && (
          <Btn disabled={busy} aria-label={about(t("next.unmetered.day.off"))} onClick={() => tell({ runs: false })}>
            {t("next.unmetered.day.off")}
          </Btn>
        )}
        {device.can_run && (
          <Btn disabled={busy} aria-label={about(t("next.unmetered.day.run"))} onClick={() => tell({ runs: true })}>
            {t("next.unmetered.day.run")}
          </Btn>
        )}
        {device.can_move && (
          <Btn disabled={busy} aria-label={about(t("next.asked.other_time"))} aria-expanded={other} onClick={() => setOther(!other)}>
            {t("next.asked.other_time")}
          </Btn>
        )}
        {device.can_cancel && (
          <Btn disabled={busy} aria-label={about(t("next.unmetered.day.cancel"))} onClick={() => void save(() => deleteRequest(url))}>
            {t("next.unmetered.day.cancel")}
          </Btn>
        )}
        {stuck && (
          <Btn aria-label={about(t("next.unmetered.edit"))} onClick={() => open({ kind: "unmetered", act: "edit", id: device.id })}>
            {t("next.unmetered.edit")}
          </Btn>
        )}
      </div>
      {other && device.can_move && <OtherHours device={device} first={data.first_hour} busy={busy} onChoose={(start, end) => tell({ runs: true, start, end })} />}
      {busy && <p role="status">{t("next.asked.saving")}</p>}
      {state === "failed" && <p role="alert">{t("next.failed")}</p>}
      {state === "later" && <p role="alert">{t("next.unmetered.day.later")}</p>}
    </li>
  );
}

/** Début et fin, avec l'énergie que cette durée donne à la puissance habituelle. */
function OtherHours({ device, first, busy, onChoose }: { device: DayDevice; first: number; busy: boolean; onChoose: (start: number, end: number) => void }) {
  const { language, t } = useI18n();
  const [begin, finish] = device.told[0] ?? [device.usual.find(([from]) => from >= first)?.[0] ?? first, null];
  const from = Math.max(first, begin);
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(Math.max(from + 1, Math.min(24, finish ?? from + device.length)));
  const range = (low: number, high: number) => Array.from({ length: high - low + 1 }, (_, index) => low + index);
  const hour = (value: number) => (
    <option key={value} value={value}>
      {wholeHour(value, language)}
    </option>
  );
  // Le début déplacé garde la durée.
  const move = (next: number) => {
    setStart(next);
    setEnd(Math.min(24, next + end - start));
  };
  const energy = energyText(((device.day_kwh ?? 0) / device.length) * (end - start));
  const chosen = t("next.unmetered.day.on", { hours: t("next.unmetered.day.hours", { from: wholeHour(start, language), to: wholeHour(end, language) }) });
  return (
    <div className="nx-cycle-fold" data-wide>
      <p>{t("next.unmetered.day.only", { energy, length: duration((end - start) * 60, language) })}</p>
      <div className="other-starts">
        <p className="other-starts-buttons">
          <label>
            {t("next.unmetered.day.from")}{" "}
            <select value={start} onChange={(event) => move(Number(event.target.value))}>
              {range(first, 23).map(hour)}
            </select>
          </label>{" "}
          <label>
            {t("next.unmetered.day.to")}{" "}
            <select value={end} onChange={(event) => setEnd(Number(event.target.value))}>
              {range(start + 1, 24).map(hour)}
            </select>
          </label>{" "}
          <Button disabled={busy} onClick={() => onChoose(start, end)}>
            {chosen}
          </Button>
        </p>
      </div>
    </div>
  );
}
