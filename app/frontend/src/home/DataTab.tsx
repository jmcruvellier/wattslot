// Onglet « Données » de Ma maison (qualité des données) : les valeurs des compteurs corrigées
// (automatiquement ou à la main), les trous des sept derniers jours, l'analyse d'une période,
// les corrections annulées. Chaque correction s'ouvre dans sa feuille, en phrases, avec les
// autres corrections possibles. Chargé à la demande : son propre fichier.

import { useEffect, useState } from "react";

import { ApiError, deleteRequest, getJson, postJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { homeDay, homeMidnight, nextDay, zoned } from "../i18n/homeTime";
import { formatNumber, type Language } from "../i18n/translate";
import { time as clockTime } from "../plan/format";
import { settingsChanged } from "../settings/changed";
import Button from "../ui/Button";
import { useCards } from "../ui/cards";
import Icon from "../ui/Icon";
import Sheet from "../ui/Sheet";
import SettingRow, { SettingList } from "../ui/SettingRow";
import { useShowMore } from "../ui/ShowMore";
import StateMessage from "../ui/StateMessage";
import type { HomeData } from "./HomeSummary";
import Select from "../ui/Select";

type Kind = "spike" | "negative" | "gap";
type Method = "discard" | "estimate" | "raw";

// API du serveur (quality.py, corrections.py).
export interface Correction {
  id: number;
  entity_id: string;
  period: string;
  start: string;
  kind: Kind;
  method: Method;
  original_kwh: number | null;
  corrected_kwh: number | null;
  automatic: boolean;
  created_at: string;
  undone_at: string | null;
}

interface Anomaly {
  entity_id: string;
  device: string;
  period: string;
  start: string;
  kind: Kind;
  energy_kwh: number | null;
  missing: number;
  correction: Correction | null;
}

interface QualityStatus {
  running: boolean;
  last_run_at: string | null;
}

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; corrections: Correction[]; undone: Correction[]; gaps: Anomaly[]; checked: string | null };

const HOUR = "PT1H";
const GAPS_DAYS = 7;
const METHODS: Method[] = ["raw", "estimate", "discard"];

function kwh(language: Language, value: number): string {
  return `${formatNumber(language, value, Math.abs(value) < 10 ? 2 : 0)} kWh`;
}

// « 20/10, 0:00 – 1:00 » à l'heure de la maison.
function periodText(language: Language, period: string, start: string): string {
  const from = new Date(start);
  const to = new Date(from.getTime() + (period === HOUR ? 60 : 15) * 60_000);
  const day = from.toLocaleDateString(language, zoned({ day: "2-digit", month: "2-digit" }));
  const time = (d: Date) => clockTime(d, language);
  return `${day}, ${time(from)} – ${time(to)}`;
}

// Correction d'une heure et celles de ses quarts d'heure : un saut touche les deux, une seule
// ligne les montre. Un quart d'heure corrigé sans son heure reste seul.
interface Group {
  main: Correction;
  related: Correction[];
}

const HOUR_MS = 3_600_000;

function groups(list: Correction[]): Group[] {
  const found: Group[] = list.filter((c) => c.period === HOUR).map((main) => ({ main, related: [] }));
  for (const quarter of list.filter((c) => c.period !== HOUR)) {
    const start = new Date(quarter.start).getTime();
    const hour = found.find(
      (g) =>
        g.main.entity_id === quarter.entity_id &&
        start >= new Date(g.main.start).getTime() &&
        start < new Date(g.main.start).getTime() + HOUR_MS,
    );
    if (hour) hour.related.push(quarter);
    else found.push({ main: quarter, related: [] });
  }
  return found.sort((a, b) => b.main.start.localeCompare(a.main.start));
}

// Nom d'un compteur : son appareil, et son rôle quand l'appareil en a plusieurs (son entité quand
// deux ont le même rôle : heures creuses et pleines d'un Linky).
function useSensorName(data: HomeData) {
  const { t } = useI18n();
  return (entityId: string) => {
    const device = data.devices.find((d) => d.sensors.some((s) => s.entity_id === entityId));
    if (!device) return entityId;
    const sensor = device.sensors.find((s) => s.entity_id === entityId)!;
    const counters = device.sensors.filter((s) => s.role.startsWith("Energy"));
    if (counters.length < 2) return device.name;
    const same = counters.filter((s) => s.role === sensor.role).length > 1;
    return `${device.name} · ${same ? entityId : t(`role.${sensor.role}`)}`;
  };
}

export default function DataTab({ data }: { data: HomeData }) {
  const { language, t } = useI18n();
  const name = useSensorName(data);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0); // relecture après une correction ou une analyse
  const [open, setOpen] = useState<Group | null>(null);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    let active = true;
    const now = new Date();
    const since = new Date(now.getTime() - GAPS_DAYS * 86_400_000);
    Promise.all([
      getJson<Correction[]>("api/quality/corrections?undone=true"),
      getJson<QualityStatus>("api/quality/status"),
      // Trous des derniers jours, heure par heure (les sauts y sont aussi corrigés).
      postJson<{ anomalies: Anomaly[] }>("api/quality/scan", {
        start: since.toISOString(),
        end: now.toISOString(),
        periods: [HOUR],
      }),
    ])
      .then(([all, status, scan]) => {
        if (!active) return;
        setLoad({
          status: "ready",
          corrections: all.filter((c) => c.undone_at === null),
          undone: all.filter((c) => c.undone_at !== null),
          gaps: scan.anomalies.filter((a) => a.kind === "gap"),
          checked: status.last_run_at,
        });
      })
      .catch(() => active && setLoad({ status: "error" }));
    return () => {
      active = false;
    };
  }, [attempt]);

  const reload = () => {
    setAttempt((count) => count + 1);
    settingsChanged();
  };

  if (load.status === "loading") return <StateMessage kind="loading" title={t("quality.loading")} />;
  if (load.status === "error") {
    return <StateMessage kind="error" title={t("quality.error.load")} onRetry={reload} />;
  }

  const corrections = groups(load.corrections);
  const undone = groups(load.undone);
  const { checked } = load;

  // Trous regroupés par compteur : heures manquantes et première.
  const gaps = new Map<string, { missing: number; since: string }>();
  for (const gap of load.gaps) {
    const known = gaps.get(gap.entity_id);
    gaps.set(gap.entity_id, {
      missing: (known?.missing ?? 0) + gap.missing,
      since: known && known.since < gap.start ? known.since : gap.start,
    });
  }
  const day = (start: string) => new Date(start).toLocaleDateString(language, zoned({ day: "2-digit", month: "2-digit" }));
  const valueText = (c: Correction) =>
    `${c.original_kwh === null ? "—" : kwh(language, c.original_kwh)} → ${
      c.corrected_kwh === null ? t("quality.discarded") : kwh(language, c.corrected_kwh)
    }`;

  // Carte d'état, comme les sous-pages des Réglages : pastille verte si rien n'a été corrigé,
  // neutre sinon (une correction n'est pas une panne), et « Analyser une période ».
  return (
    <div className="settings-page quality-page">
      <div className="ui-card settings-state">
        <span className="status-dot" data-level={corrections.length > 0 ? "setup" : "ok"} aria-hidden="true" />
        <span className="settings-state-text">
          <span className="ui-row-label">
            {corrections.length > 0
              ? t(corrections.length === 1 ? "quality.summary.corrected_one" : "quality.summary.corrected_other", { count: corrections.length })
              : t("quality.summary.clean")}
          </span>
          <span className="ui-row-help">
            {checked
              ? t("quality.summary.checked", {
                  time: clockTime(checked, language),
                })
              : t("quality.summary.not_checked")}
          </span>
        </span>
        <Button variant="quiet" icon="target" onClick={() => setScanning(true)}>
          {t("quality.scan.open")}
        </Button>
      </div>

      {corrections.length > 0 && (
        <>
          <h3 className="home-summary-heading">{t("quality.corrected")}</h3>
          <CorrectionRows list={corrections} name={name} describe={valueText} onOpen={setOpen} />
        </>
      )}

      {gaps.size > 0 && (
        <>
          <h3 className="home-summary-heading">{t("quality.gaps")}</h3>
          <SettingList>
            {[...gaps].map(([entityId, gap]) => (
              <SettingRow
                key={entityId}
                label={name(entityId)}
                description={t("quality.gap", { count: gap.missing, date: day(gap.since) })}
              />
            ))}
          </SettingList>
          <p className="settings-note">{t("quality.gaps_help")}</p>
        </>
      )}

      {undone.length > 0 && (
        <>
          <h3 className="home-summary-heading">{t("nav.more")}</h3>
          <SettingList>
            <details className="ui-setting-row settings-details quality-undone">
              <summary>
                <span className="ui-row-label">{t("quality.undone", { count: undone.length })}</span>
                <Icon name="chevron-right" size={18} />
              </summary>
              {undone.map((group) => (
                <SettingRow
                  key={group.main.id}
                  label={name(group.main.entity_id)}
                  description={`${periodText(language, group.main.period, group.main.start)} · ${valueText(group.main)}`}
                  onOpen={() => setOpen(group)}
                />
              ))}
            </details>
          </SettingList>
        </>
      )}

      {open && (
        <CorrectionSheet
          correction={open.main}
          related={open.related}
          title={name(open.main.entity_id)}
          period={periodText(language, open.main.period, open.main.start)}
          onClose={() => setOpen(null)}
          onDone={() => {
            setOpen(null);
            reload();
          }}
        />
      )}
      {scanning && (
        <ScanSheet
          data={data}
          name={name}
          onClose={() => setScanning(false)}
          onScanned={reload}
        />
      )}
    </div>
  );
}

/** Valeurs corrigées : les premières seulement, les autres se déplient (« Afficher les N
 * autres ») ; une longue liste ne cache pas les trous ni l'analyse en dessous. */
function CorrectionRows({
  list,
  name,
  describe,
  onOpen,
}: {
  list: Group[];
  name: (entityId: string) => string;
  describe: (correction: Correction) => string;
  onOpen: (group: Group) => void;
}) {
  const { language, t } = useI18n();
  const { shown, toggle } = useShowMore(list);
  const cards = useCards();
  if (cards) {
    return (
      <ul className="corrections">
        {list.map((group) => {
          const { main } = group;
          return (
          <li key={main.id}>
            <button type="button" onClick={() => onOpen(group)}>
              <b>{name(main.entity_id)}</b>
              <small>{periodText(language, main.period, main.start)}</small>
              <span>
                <s>{main.original_kwh === null ? "—" : kwh(language, main.original_kwh)}</s>
                <Icon name="chevron-right" size={14} />
                <strong>{main.corrected_kwh === null ? t("quality.discarded") : kwh(language, main.corrected_kwh)}</strong>
              </span>
              <em>{t(main.automatic ? "quality.automatic" : "quality.manual")}</em>
            </button>
          </li>
          );
        })}
      </ul>
    );
  }
  return (
    <SettingList>
      {shown.map((group) => (
        <SettingRow
          key={group.main.id}
          label={name(group.main.entity_id)}
          description={`${periodText(language, group.main.period, group.main.start)} · ${describe(group.main)}`}
          onOpen={() => onOpen(group)}
        />
      ))}
      {toggle}
    </SettingList>
  );
}

// Feuille d'une correction : ce qui s'est passé, ce qui a été fait, les autres choix.
function CorrectionSheet({
  correction,
  related,
  title,
  period,
  onClose,
  onDone,
}: {
  correction: Correction;
  related: Correction[]; // quarts d'heure de cette heure, corrigés avec elle
  title: string;
  period: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { language, t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = correction.undone_at === null;
  const value = correction.original_kwh === null ? "—" : kwh(language, correction.original_kwh);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (failure) {
      const code = failure instanceof ApiError && typeof failure.detail === "string" ? failure.detail : "failed";
      setError(["no_raw", "no_neighbours"].includes(code) ? code : "failed");
      setBusy(false);
    }
  };

  // Une action vaut pour l'heure et ses quarts d'heure : l'heure d'abord (son refus arrête tout).
  const all = [correction, ...related];
  const apply = (method: Method) =>
    run(async () => {
      for (const c of all) {
        await postJson("api/quality/corrections", {
          entity_id: c.entity_id,
          period: c.period,
          start: c.start,
          method,
        });
      }
    });
  const valueOf = (c: Correction) =>
    `${c.original_kwh === null ? "—" : kwh(language, c.original_kwh)} → ${
      c.corrected_kwh === null ? t("quality.discarded") : kwh(language, c.corrected_kwh)
    }`;

  return (
    <Sheet open title={title} onClose={onClose}>
      <p>
        <strong>{period}</strong>
      </p>
      <p>{t(`quality.kind.${correction.kind}`, { value })}</p>
      <p className="dim">
        {active
          ? `${t(correction.automatic ? "quality.automatic" : "quality.manual")} ${t(`quality.method.${correction.method}`, {
              value: correction.corrected_kwh === null ? "" : kwh(language, correction.corrected_kwh),
            })}`
          : t("quality.was_undone")}
      </p>
      {related.map((quarter) => (
        <p key={quarter.id} className="dim">
          {t("quality.related", {
            period: periodText(language, quarter.period, quarter.start),
            value: valueOf(quarter),
          })}
        </p>
      ))}
      <h3 className="home-summary-heading">{t(active ? "quality.actions" : "quality.actions_again")}</h3>
      <p className="home-devices-actions">
        {METHODS.filter((method) => !active || method !== correction.method).map((method) => (
          <Button key={method} disabled={busy} onClick={() => void apply(method)}>
            {t(`quality.action.${method}`)}
          </Button>
        ))}
        {active && (
          <Button
            variant="quiet"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                for (const c of all.filter((item) => item.undone_at === null)) {
                  await deleteRequest(`api/quality/corrections/${c.id}`);
                }
              })
            }
          >
            {t("quality.action.undo")}
          </Button>
        )}
      </p>
      {error && <p role="alert">{t(`quality.error.${error}`)}</p>}
      <p className="dim">{t("quality.actions_help")}</p>
    </Sheet>
  );
}

// Analyse d'une période : un compteur ou tous, du … au … (jours entiers, heure du navigateur).
function ScanSheet({
  data,
  name,
  onClose,
  onScanned,
}: {
  data: HomeData;
  name: (entityId: string) => string;
  onClose: () => void;
  onScanned: () => void;
}) {
  const { t } = useI18n();
  // Jours à l'heure de la maison : le contrôle couvre ses journées, pas celles du navigateur.
  const today = new Date();
  const iso = (d: Date) => homeDay(d);
  const counters = data.devices.flatMap((d) => d.sensors.filter((s) => s.role.startsWith("Energy")).map((s) => s.entity_id));
  const [entity, setEntity] = useState("");
  const [from, setFrom] = useState(iso(new Date(today.getTime() - 7 * 86_400_000)));
  const [to, setTo] = useState(iso(today));
  const [result, setResult] = useState<{ count: number } | "failed" | "running" | null>(null);

  const onRun = async () => {
    setResult("running");
    const start = homeMidnight(from);
    const end = homeMidnight(nextDay(to)); // 23 ou 25 h un jour de changement d'heure
    try {
      const found = await postJson<{ anomalies: Anomaly[] }>("api/quality/scan", {
        start: start.toISOString(),
        end: end.toISOString(),
        entity_ids: entity ? [entity] : null,
      });
      setResult({ count: found.anomalies.filter((a) => a.kind !== "gap").length });
      onScanned();
    } catch {
      setResult("failed");
    }
  };

  return (
    <Sheet open title={t("quality.scan.title")} onClose={onClose}>
      <div className="expert-form">
        <label>
          {t("quality.scan.sensor")}{" "}
          <Select value={entity} onChange={(event) => setEntity(event.target.value)}>
            <option value="">{t("quality.scan.all")}</option>
            {counters.map((id) => (
              <option key={id} value={id}>
                {name(id)}
              </option>
            ))}
          </Select>
        </label>
        <label>
          {t("quality.scan.from")} <input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>
          {t("quality.scan.to")} <input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
        </label>
      </div>
      <div className="home-sheet-actions">
        {result === "failed" && <p role="alert">{t("quality.scan.failed")}</p>}
        {result !== null && typeof result === "object" && (
          <p role="status">
            {result.count === 0 ? t("quality.scan.none") : t("quality.scan.found", { count: result.count })}
          </p>
        )}
        <Button variant="primary" disabled={result === "running" || !from || !to} onClick={() => void onRun()}>
          {t("quality.scan.run")}
        </Button>
      </div>
    </Sheet>
  );
}
