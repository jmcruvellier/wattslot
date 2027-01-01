// Appareils : ceux que WattSlot place d'un côté, ceux qu'il suit seulement de l'autre, et sous les
// deux la production, le stockage et le réseau. La fiche choisie s'ouvre à droite. La liste vient
// des équipements déclarés ; un appareil sans mesure le dit, ce n'est pas zéro.

import { useState } from "react";

import type { HomeDevice } from "../home/types";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { clock, duration, kwh, longDate, power, sharePart, wholeHour } from "../plan/format";
import { useDay, useDayHour, type DeviceEnergy } from "./data";
import { DeviceFile } from "./DeviceFile";
import { EnergyList } from "./EnergyList";
import { groups, kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph, type Glyph as GlyphName } from "./icons";
import { GenericLink, TypeBanner } from "./TypeProposals";
import { checkText, toCheck, Unusual } from "./toCheck";
import { ownPower, useNow } from "./instant";
import { groupKey, groupOf, partsOf, SOURCES, wholeNow, type Source } from "./installation";
import { costOf, dayRows, drawnEnds, joints, speedOf, type DayRow, type Seg } from "./model";
import { usePanel } from "./panel";
import { EnergyFile } from "./PanelView";
import type { DeviceTab } from "./routes";
import { useShell } from "./shell";
import { Btn, Message, Plain, Split, Tabs } from "./ui";
import { energyText, shortDay } from "./units";
import { UnmeteredFile, UnmeteredList } from "./UnmeteredViews";
import { PREFIX, useSuggested, useUnmetered } from "./unmetered";
import { ancestors, countedOnce, leastOf, parentsOf } from "./upstream";

type Side = "placed" | "followed" | "unmetered";
type Span = "today" | "month";
type Sort = "energy" | "cost" | "name";

/** À regarder, en marche ou à lancer d'abord ; ce qui n'a rien de prévu à la fin. */
const RANK: Record<DayRow["state"], number> = { running: 1, waiting: 2, late: 3, missed: 4, confirmed: 5, planned: 6, done: 7, none: 8 };

export function DevicesScreen({ device, tab, at }: { device: string | null; tab: DeviceTab | null; at?: { day: string; minute: number } }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const { go } = usePanel();
  const { hour, past } = useDayHour(shell.today);
  const [span, setSpan] = useState<Span>("today");
  const [picked, setPicked] = useState<{ side: Side; device: string | null } | null>(null);
  const { report } = useDay(shell.today);
  const rows = dayRows(report.data, shell.view, house, hour, language, t);
  const summaries = shell.devices.data;
  const found = groups(house);
  const checked = (key: string) => summaries?.some((item) => item.key === key && toCheck(item)) ?? false;
  const alertOf = (key: string) => (checked(key) ? t("next.unusual_power") : null);
  const count = (list: HomeDevice[]) => {
    const value = list.filter((item) => checked(item.key)).length;
    return { value, title: checkText(value, t), level: "alert" as const };
  };
  const unchanged = (key: string) => summaries?.find((item) => item.key === key)?.unchanged_since ?? null;
  const parentOf = (key: string) => {
    const above = summaries?.find((item) => item.key === key)?.parent;
    return house.devices.find((item) => item.key === above)?.name ?? null;
  };
  const rowOf = (key: string) => rows.find((row) => row.key === key);
  const rank = (key: string) => (alertOf(key) ? 0 : RANK[rowOf(key)?.state ?? "none"]);
  const placed = [...found.placed].sort((a, b) => rank(a.key) - rank(b.key) || (rowOf(a.key)?.start ?? 99) - (rowOf(b.key)?.start ?? 99) || a.name.localeCompare(b.name, language));
  // Une fiche ouverte par son adresse montre l'onglet où se trouve l'appareil ; un onglet choisi
  // reste, tant qu'on n'ouvre pas un appareil de l'autre.
  const unmetered = useUnmetered().data;
  const declared = unmetered?.devices.filter((item) => !item.linked) ?? [];
  // Arrivé par la pastille de la navigation : l'onglet qu'elle compte s'ouvre, et reste ouvert une
  // fois la réponse donnée. Un appareil à vérifier passe avant la suggestion.
  const suggested = useSuggested();
  const [first] = useState<Side>(
    [found.placed, found.followed].some((list) => count(list).value > 0) ? (count(found.placed).value > 0 ? "placed" : "followed") : suggested ? "unmetered" : "placed",
  );
  const home: Side | null = device?.startsWith(PREFIX) ? "unmetered" : found.followed.some((item) => item.key === device) ? "followed" : found.placed.some((item) => item.key === device) ? "placed" : null;
  const side = picked && (picked.device === device || home === null) ? picked.side : (home ?? first);
  const open = (key: string) => go({ view: "devices", device: key, tab: alertOf(key) ? "check" : null });
  // Ni la journée ni le plan ne sont lus : rien ne dit encore qu'aucun départ n'est prévu.
  const unknown = !report.data && !shell.view && report.loading;
  const idle = t(unknown ? "next.loading" : "next.nothing_today");
  const source = span === "today" ? report.data?.devices : summaries;
  // Pas encore lu ou illisible : ce n'est pas « pas de mesure ».
  const read = span === "today" ? report : shell.devices;
  const waiting = source ? null : (
    <Message title={t(read.loading ? "next.loading" : "next.unavailable")}>{!read.loading && <Btn onClick={read.reload}>{t("next.retry")}</Btn>}</Message>
  );
  const energies = (list: HomeDevice[], from: DeviceEnergy[] | undefined = source): DeviceEnergy[] =>
    list.map((item) => {
      const known = from?.find((one) => one.key === item.key);
      const kind = kindOf(house, item.key) ?? item.kind;
      return known ? { ...known, name: item.name, kind } : { key: item.key, name: item.name, kind, energy_kwh: null, cost_eur: null, solar_percent: null, cycles: null };
    });
  // La fiche suit l'onglet : un appareil de l'autre onglet laisse la place au premier de celui-ci.
  // La production, le stockage et le réseau se voient sous les deux. Le premier des suivis est
  // celui du jour : changer la période de la liste ne change pas la fiche.
  const kept = device !== null && (home === null || home === side) ? device : null;
  const chosen = kept ?? (side === "unmetered" ? (declared[0] ? PREFIX + declared[0].id : undefined) : (side === "placed" ? placed[0] : raised(sorted(energies(found.followed, report.data?.devices), "energy", language), checked, summaries ?? [])[0])?.key) ?? found.installation[0]?.key ?? null;
  const group = groupOf(chosen);
  const energy = energies(house.devices).find((item) => item.key === chosen)?.energy_kwh ?? null;
  return (
    <Split
      name="devices"
      detail={device !== null}
      onBack={() => go({ view: "devices", device: null, tab: null })}
      left={
        <div className="nx-devices">
          <Tabs
            label={t("next.nav.devices")}
            value={side}
            onChange={(next) => setPicked({ side: next, device })}
            tabs={[
              { key: "placed", label: t("next.tab.placed"), count: count(placed) },
              { key: "followed", label: t("next.tab.followed"), count: count(found.followed) },
              { key: "unmetered", label: t("next.tab.unmetered"), count: { value: unmetered?.suggestion ? 1 : 0, title: t("next.unmetered.waiting") } },
            ]}
          />
          {past && shell.view && <p className="nx-note">{t("next.plan_of_day", { date: longDate(shell.today, language) })}</p>}
          {side !== "unmetered" && <div className="nx-devices-bar">
            <Tabs
              compact
              label={t("next.choose_period")}
              value={span}
              onChange={setSpan}
              tabs={[
                { key: "today", label: t("plan.tabs.today") },
                { key: "month", label: t("next.days30") },
              ]}
            />
            <Btn onClick={() => go({ view: "settings", page: "add" })}>
              <Glyph name="plus" size={16} /> {t("next.add_device")}
            </Btn>
          </div>}
          {side !== "unmetered" && house.ready && <TypeBanner />}
          {side === "followed" && house.ready && <GenericLink />}
          {!house.ready ? (
            <Message title={t("next.loading")} />
          ) : side === "unmetered" ? (
            <UnmeteredList chosen={chosen} onOpen={(key) => go({ view: "devices", device: key, tab: null })} />
          ) : side === "followed" ? (
            found.followed.length === 0 ? (
              <Message title={t("next.no_followed")} />
            ) : (
              waiting ?? <Followed devices={energies(found.followed)} every={source ?? []} chosen={chosen} onOpen={open} marked={alertOf} unchanged={unchanged} />
            )
          ) : placed.length === 0 ? (
            <Message title={t("next.no_placed")} />
          ) : span === "month" ? (
            waiting ?? <div className="nx-devices-pane">
              <Total devices={energies(placed)} every={source ?? []} />
              <EnergyList devices={raised(sorted(energies(placed), "energy", language), checked, source ?? [])} every={source ?? []} chosen={chosen} onOpen={open} marked={alertOf} unchanged={unchanged} />
            </div>
          ) : (
            <div className="nx-cards" data-many={placed.length > 6}>
              {placed.map((item) => (
                <Card
                  key={item.key}
                  device={item}
                  row={rowOf(item.key)}
                  idle={idle}
                  past={past}
                  current={item.key === chosen}
                  alert={alertOf(item.key)}
                  parent={parentOf(item.key)}
                  // Jusqu'au dernier relevé, comme son cycle en cours ; sinon les heures closes.
                  energy={report.data ? (report.data.devices_now?.[item.key] ?? energies([item])[0].energy_kwh ?? null) : undefined}
                  onOpen={open}
                />
              ))}
            </div>
          )}
          {found.installation.length > 0 && (
            <section className="nx-installation" aria-label={t("next.installation")}>
              <h2>{t("next.installation")}</h2>
              <div>
                {SOURCES.filter((which) => partsOf(house, which).length > 0).map((which) => (
                  <SourceEntry key={which} which={which} chosen={chosen} />
                ))}
              </div>
            </section>
          )}
        </div>
      }
      right={
        group ? (
          <EnergyFile key={group} which={group} tab={tab} onTab={(next) => go({ view: "devices", device: groupKey(group), tab: next })} />
        ) : chosen?.startsWith(PREFIX) ? (
          <UnmeteredFile id={chosen.slice(PREFIX.length)} />
        ) : chosen ? (
          <DeviceFile
            key={chosen}
            device={chosen}
            tab={device === chosen ? tab : null}
            at={device === chosen ? at : undefined}
            row={rowOf(chosen)}
            state={
              found.placed.some((item) => item.key === chosen)
                ? idle
                : span === "today" && energy !== null
                  ? unchanged(chosen) !== null && energy === 0
                    ? t("next.upstream.unchanged_since", { date: shortDay(unchanged(chosen)!, language) })
                    : t("next.measured_today", { kwh: kwh(energy) })
                  : t("next.followed")
            }
          />
        ) : (
          <Message title={t(house.ready ? "next.no_device" : "next.loading")} />
        )
      }
    />
  );
}

/** Ce que l'appareil fait aujourd'hui. Rien de prévu ne veut pas dire rien consommé. */
function Card({ device, row, idle, alert, parent, energy, past, current, onOpen }: { past: boolean; parent: string | null; device: HomeDevice; row: DayRow | undefined; idle: string; alert: string | null; energy: number | null | undefined; current: boolean; onOpen: (key: string) => void }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { hour } = useDayHour(useShell().today);
  const state = row && row.start !== null ? row.state : "none";
  const live = ownPower(useNow().now, device.key);
  const at = (hour: number | null) => clock((hour ?? 0) * 60, language);
  const big = state === "none" ? null : state === "waiting" ? at(row?.end ?? null) : state === "running" ? (row?.still != null ? t("starts.still", { power: power(live ?? row.still) }) : row?.end == null ? at(row?.start ?? null) : t("next.ends_big", { time: at(row.end) })) : at(row?.start ?? null);
  // En marche ou en attente de confirmation : sa puissance du moment, si son capteur la donne.
  const drawing = live !== null && row?.still == null && (state === "running" || state === "waiting") ? power(live) : null;
  // Parti la veille : l'énergie du cycle entier. Celle du jour seule disait « 0,09 kWh » après deux
  // heures de marche (29/12/2026).
  // Son heure de départ, sauf si elle est déjà écrite en grand au-dessus.
  const eve = row?.eve?.kwh == null ? null : big === at(row.eve.start) ? t("next.measured_since_yesterday", { kwh: kwh(row.eve.kwh) }) : t("next.measured_since_eve", { kwh: kwh(row.eve.kwh), time: at(row.eve.start) });
  const measured = eve ?? (energy === undefined ? null : energy === null ? t("next.no_measure_lower") : past ? `${kwh(energy)} kWh` : t("next.measured_today", { kwh: kwh(energy) }));
  return (
    <Plain className="nx-card" aria-current={current} data-state={state} data-alert={alert !== null || undefined} onClick={() => onOpen(device.key)}>
      <DeviceGlyph kind={kindOf(house, device.key)} size={34} />
      <span>
        <b>{device.name}</b>
        {big ? (
          <span className="nx-card-when">
            <strong>{big}</strong> <small data-tone={state}>{[t(`next.row.${state}`), row?.over && t("next.over_short", { length: duration(row.over.minutes, language) })].filter(Boolean).join(" · ")}</small>
          </span>
        ) : (
          <span className="nx-card-idle">{idle}</span>
        )}
        <span className="nx-card-more">
          {alert && <Unusual text={alert} />}
          <small>{[drawing, measured, parent && t("next.upstream.included", { device: parent })].filter(Boolean).join(" · ") || "\u00a0"}</small>
        </span>
      </span>
      {/* Rien de prévu ni de fait : pas de frise vide. */}
      {row && row.segs.length > 0 && <Day segs={row.segs} hour={past ? null : hour} due={row.over?.due ?? null} />}
    </Plain>
  );
}

/** Sa journée de 0h à 24h : fait, en cours, prévu. */
function Day({ segs, hour: now, due }: { segs: Seg[]; hour: number | null; due: number | null }) {
  const { language } = useI18n();
  const at = (hour: number) => `${(Math.max(0, Math.min(24, hour)) / 24) * 100}%`;
  const joined = joints(segs);
  const ends = drawnEnds(segs);
  return (
    <span className="nx-card-day" aria-hidden="true">
      <span>
        {segs.map((item, index) => (
          <i key={index} data-state={item.state} data-speed={speedOf(item)} data-join={joined[index]} style={{ left: at(item.start), right: `calc(100% - ${at(ends[index])})` }} />
        ))}
        {due !== null && <s className="nx-due" style={{ left: at(due) }} />}
        {now !== null && <u style={{ left: at(now) }} />}
      </span>
      {[0, 6, 12, 18, 24].map((hour) => (
        <small key={hour}>{wholeHour(hour, language)}</small>
      ))}
    </span>
  );
}

const GLYPHS: Record<Source, GlyphName> = { sun: "sun", battery: "battery", grid: "grid" };

/** Soleil, batterie ou réseau en une entrée, quel que soit le nombre d'installations. */
function SourceEntry({ which, chosen }: { which: Source; chosen: string | null }) {
  const { language, t } = useI18n();
  const { now } = useNow();
  const house = useHouse();
  const { go } = usePanel();
  const parts = partsOf(house, which);
  const many = parts.length > 1;
  const { value, state } = wholeNow(which, now, language, t);
  return (
    <Plain
      className="nx-source"
      aria-current={chosen === groupKey(which) || parts.some((item) => item.key === chosen)}
      onClick={() => go({ view: "devices", device: many ? groupKey(which) : parts[0].key, tab: null })}
    >
      <Glyph name={GLYPHS[which]} size={28} />
      <span>
        <b>{t(which === "battery" && many ? "next.batteries" : `next.${which}`)}</b>
        {value !== null && <strong>{value}</strong>}
        <small>{[many && t(which === "battery" ? "next.count_batteries" : "next.count_parts", { count: parts.length }), (!many || value === null) && state].filter(Boolean).join(", ")}</small>
      </span>
    </Plain>
  );
}

function sorted(devices: DeviceEnergy[], by: Sort, language: string): DeviceEnergy[] {
  const name = (a: DeviceEnergy, b: DeviceEnergy) => a.name.localeCompare(b.name, language, { numeric: true });
  const value = (item: DeviceEnergy) => (by === "cost" ? costOf(item).cost : leastOf(item)) ?? -Infinity;
  // Ce qui n'est pas mesuré passe après zéro.
  return [...devices].sort((a, b) => (by === "name" || value(a) === value(b) ? name(a, b) : value(b) - value(a)));
}

/** Les appareils à vérifier d'abord, avec celui derrière lequel ils sont branchés : la liste les
 * montre sous lui. */
function raised(devices: DeviceEnergy[], checked: (key: string) => boolean, every: DeviceEnergy[]): DeviceEnergy[] {
  const first = new Set(devices.filter((item) => checked(item.key)).flatMap((item) => [item.key, ...ancestors(item.key, parentsOf(every))]));
  return [...devices.filter((item) => first.has(item.key)), ...devices.filter((item) => !first.has(item.key))];
}

function Total({ devices, every }: { devices: DeviceEnergy[]; every: DeviceEnergy[] }) {
  const { t } = useI18n();
  const { money } = useCurrency();
  const count = devices.filter((item) => item.energy_kwh !== null).length;
  const known = countedOnce(devices, every).filter((item) => item.energy_kwh !== null);
  if (count === 0) return null;
  const all = known.reduce((sum, item) => sum + (item.energy_kwh ?? 0), 0);
  const costs = known.map((item) => ({ ...costOf(item), energy: item.energy_kwh ?? 0 })).filter((item) => item.cost !== null);
  const share = all > 0 ? costs.reduce((sum, item) => sum + item.energy * item.share, 0) / all : 1;
  return (
    <p className="nx-total">
      <span>{t(count === 1 ? "next.list_total_one" : "next.list_total_other", { count })}</span>
      <strong>{energyText(all)}</strong>
      {costs.length > 0 && (
        <strong>
          {money(costs.reduce((sum, item) => sum + (item.cost ?? 0), 0))}
          {share < 0.995 && <small> {t("next.cost_share", { percent: sharePart(share * 100) })}</small>}
        </strong>
      )}
    </p>
  );
}

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Appareils suivis : recherche, tri, et une liste qui défile seule. */
function Followed({ devices, every, chosen, onOpen, marked, unchanged }: { devices: DeviceEnergy[]; every: DeviceEnergy[]; unchanged: (key: string) => string | null; chosen: string | null; onOpen: (key: string) => void; marked: (key: string) => string | null }) {
  const { language, t } = useI18n();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("energy");
  const priced = devices.some((item) => costOf(item).cost !== null);
  const by = sort === "cost" && !priced ? "energy" : sort;
  const shown = raised(
    sorted(
      devices.filter((item) => plain(item.name).includes(plain(search.trim()))),
      by,
      language,
    ),
    (key) => marked(key) !== null,
    every,
  );
  return (
    <div className="nx-devices-pane">
      <div className="nx-find">
        <input type="search" value={search} placeholder={t("next.find_device")} aria-label={t("next.find_device")} onChange={(event) => setSearch(event.target.value)} />
        <select value={by} aria-label={t("next.sort.label")} onChange={(event) => setSort(event.target.value as Sort)}>
          <option value="energy">{t("next.sort.energy")}</option>
          {priced && <option value="cost">{t("next.sort.cost")}</option>}
          <option value="name">{t("next.sort.name")}</option>
        </select>
      </div>
      <Total devices={shown} every={every} />
      {shown.length === 0 ? <Message title={t("next.none_found", { text: search.trim() })} /> : <EnergyList devices={shown} every={every} chosen={chosen} onOpen={onOpen} marked={marked} unchanged={unchanged} />}
    </div>
  );
}
