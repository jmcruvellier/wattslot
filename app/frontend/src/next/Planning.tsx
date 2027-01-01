// Planning : Maintenant (la maison en ce moment, l'appareil à lancer, la suite), Journée (un jour
// au choix, son fil et son bilan) et Semaine (sept jours, et le détail du jour choisi).

import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";

import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import type { Language } from "../i18n/translate";
import { sunWindow } from "../plan/agendaEntries";
import { clock, endClock, longDate, percent, percentText, power, time } from "../plan/format";
import { PlanFullChargePanel } from "../plan/fullCharge";
import { capitalized, skyIcon, skyLabel, temperature, temperatureRange, temperatureSpan } from "../plan/sky";
import type { DayView, Notice, SkyDay, WeekDay, WeekView } from "../plan/types";
import { unmeteredStarts, type UnmeteredStart } from "./unmetered";
import plain from "./assets/house-plain.webp";
import solar from "./assets/house-solar.webp";
import { planAlerts } from "./alerts";
import { shiftDay, useApi, useDay, useDayHour, useNowMinute, useWeekView, type DayReport } from "./data";
import { RequestsLink, useDayRequests } from "./DayRequests";
import { useFullScreen } from "./fullScreen";
import { useHouse } from "./home";
import { HouseBatteries } from "./HouseBatteries";
import { Pool } from "./Pool";
import { useStill } from "./motion";
import { reopenPace, usePace, widenPace } from "./pace";
import { Pictured } from "./Pictured";
import { RoofedHouse } from "./RoofedHouse";
import { windOf } from "./wind";
import { lightAt, rememberDaylight, rememberedDaylight, sceneOf, toneOf, type Daylight } from "./decor";
import { roofOf } from "./roof";
import { DeviceGlyph, Glyph } from "./icons";
import { ChargeForecast, DayNotices, optionsOf, SunText, useFullChargeOn, WeekCharge } from "./notices";
import { unread, wholeNow, type Source } from "./installation";
import { ageText, longText, ownPower, readingNote, useNow, watts, type LiveNow } from "./instant";
import { cycleState, dayRows, elapsed, type DayRow, type RowState } from "./model";
import { usePanel, useRequestsTab, type Which } from "./panel";
import { SHOWN } from "./wall";
import { DaySummary, type SummaryTab } from "./Report";
import { useShell } from "./shell";
import { DarkScreen, useHouseSleep } from "./sleep";
import Timeline from "./Timeline";
import UpNext from "./UpNext";
import { Btn, Message, Plain, Split, Tabs } from "./ui";
import { energyText } from "./units";
import { DayNav } from "./PeriodPicker";
import { dayName } from "./periods";
import { asReported, GoodSun, weekDays, WeekCurves, WeekTable } from "./WeekMore";

function Head({ tab, day, title }: { tab: "now" | "day" | "week"; day: string; title?: string }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const { today } = useShell();
  const last = shiftDay(today, 6);
  const open = (next: string) => go({ view: "day", date: next === today ? null : next });
  return (
    <>
      {title ? (
        <h1 className="nx-week-title">{title}</h1>
      ) : (
        <h1 className="nx-day-title">
          <DayNav label={dayName(day, today, language)} day={day} last={last} onChange={open} />
        </h1>
      )}
      <Tabs
        label={t("next.nav.planning")}
        value={tab}
        tabs={[
          { key: "now", label: t("next.tabs.now") },
          { key: "day", label: t("next.tabs.day") },
          { key: "week", label: t("next.tabs.week") },
        ]}
        onChange={(key) => go(key === "now" ? { view: "now" } : key === "day" ? { view: "day", date: null } : { view: "week" })}
      />
    </>
  );
}

// ---------------------------------------------------------------- Maintenant

export function NowScreen() {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const { view, today } = shell;
  const { hour, past } = useDayHour(today);
  const { report } = useDay(today);
  const rows = dayRows(report.data, view, house, hour, language, t);
  const lines = useFullChargeOn(rows, view, hour, true);
  // Lue pour les départs de la nuit ; elle ne change qu'avec un calcul, qui la fait relire.
  const tomorrow = useApi<DayView>(`api/views/tomorrow?lang=${language}`, 5 * 60_000);
  return (
    <Split
      name="now"
      left={
        <div className="nx-now">
          <Head tab="now" day={today} />
          <div className="nx-now-band">
            <InstantWeather report={report.data} />
            {view && past ? (
              // Rien à lancer d'une journée finie.
              <div className="nx-launch nx-launch-idle">
                <p role="status">{t("next.plan_of_day", { date: longDate(view.day, language) })}</p>
              </div>
            ) : view ? (
              <UpNext view={view} tomorrow={tomorrow.data} rows={rows} />
            ) : (
              <div className="nx-launch nx-launch-idle">
                <p>{t(shell.viewLoading ? "today.loading" : shell.viewError === 404 ? "today.no_plan" : "today.error")}</p>
                {!shell.viewLoading && shell.viewError !== 404 && <Btn onClick={shell.reloadView}>{t("next.retry")}</Btn>}
              </div>
            )}
            <DayCost cost={report.data?.balance.cost_eur ?? null} />
          </div>
          <Moment view={view} loading={shell.viewLoading} report={report.data} />
          <Later rows={rows} />
        </div>
      }
      right={
        <div className="nx-thread">
          <header className="nx-pane-head">
            <h2>{t("next.thread")}</h2>
          </header>
          {report.data || (view && !report.loading) ? (
            <Timeline report={report.data} view={view} rows={lines} now={hour} />
          ) : (
            <Message title={t(report.loading ? "next.loading" : "next.unavailable")} />
          )}
        </div>
      }
    />
  );
}

function InstantWeather({ report }: { report: DayReport | undefined }) {
  const { language, t } = useI18n();
  const now = report?.weather?.now ?? null;
  // Le dernier relevé seulement, avec son heure : une prévision ne le remplace pas.
  const icon = now ? skyIcon(now.condition, now.night) : "cloud";
  return (
    <div className="nx-band-fact" data-missing={now ? undefined : ""}>
      <Glyph name={icon === "today" ? "sun" : icon} size={60} />
      <b>{now ? [capitalized(skyLabel(t, now.condition, now.night)), temperature(now.temperature, report?.weather?.temperature_unit ?? "°C").replace(" ", "\u00a0")].filter(Boolean).join("\u00a0· ") : "—"}</b>
      <small>{now ? t("next.weather_at", { time: time(now.at, language) }) : t(report ? "next.no_weather" : "next.loading")}</small>
    </div>
  );
}

/** Le coût du jour, jumeau de la météo, de l'autre côté de « À venir » : il ouvre le bilan. */
function DayCost({ cost }: { cost: number | null }) {
  const { t } = useI18n();
  const { money } = useCurrency();
  const { go } = usePanel();
  return (
    <Plain className="nx-band-fact" data-missing={cost === null ? "" : undefined} onClick={() => go({ view: "report", period: "day", start: null })}>
      <Glyph name="coins" size={60} />
      <b>{cost === null ? "—" : money(cost)}</b>
      <small>{t("next.cost_planned")}</small>
    </Plain>
  );
}

// Chargé à part : le ciel vient après la maison et ses mesures.
const HouseSky = lazy(() => import("./HouseSky"));
const Plants = lazy(() => import("./Plants"));

const ICONS: Record<Which, Glyph> = { sun: "sun", home: "house", battery: "battery", grid: "grid" };

/** L'âge commun des mesures, sous la maison : le dernier relevé, et ce que « ≈ » veut dire. */
function Age({ now }: { now: LiveNow | null }) {
  const { language, t } = useI18n();
  const text = ageText(now, language, t);
  return text && <small className="nx-age">{text}</small>;
}

const SHADE = "nx-shade-of-now";

/** La lumière du moment, posée sur l'image de la maison. */
function Shade({ tone: [red, green, blue, colour] }: { tone: [number, number, number, number] }) {
  return (
    <svg className="nx-shade" width={0} height={0} aria-hidden="true">
      <filter id={SHADE} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
        <feColorMatrix type="saturate" values={String(colour)} />
        <feComponentTransfer>
          <feFuncR type="linear" slope={red} />
          <feFuncG type="linear" slope={green} />
          <feFuncB type="linear" slope={blue} />
        </feComponentTransfer>
      </filter>
    </svg>
  );
}

/** Le lever et le coucher du soleil : ceux du jour, sinon les derniers connus de ce navigateur. */
function useDaylight(report: DayReport | undefined): Daylight | null {
  const [known] = useState(rememberedDaylight);
  const daylight = report?.daylight ?? null;
  useEffect(() => {
    if (daylight) rememberDaylight(daylight);
  }, [daylight]);
  return daylight ?? known;
}

interface MomentProps {
  view: DayView | undefined;
  loading: boolean;
  report: DayReport | undefined;
}

/** La place de la maison, dans la page ou en plein écran. Éteinte la nuit, rien n'est dessiné. */
function Moment(props: MomentProps) {
  const { panel, open } = usePanel();
  const frame = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const { full, onClick } = useFullScreen(panel ? () => open(null) : null);
  const { dark, wake } = useHouseSleep(full);
  return (
    <>
      {/* Sa place dans la page, gardée : au retour, rien n'a bougé. */}
      {full && <div className="nx-scene-place" style={{ height }} />}
      <div
        ref={frame}
        className="nx-scene"
        data-full={full || undefined}
        onClick={(event) => {
          if (!full) setHeight([...(frame.current?.children ?? [])].reduce((sum, child) => sum + child.getBoundingClientRect().height, 0));
          onClick(event);
        }}
      >
        {dark !== "asleep" && <House {...props} full={full} />}
      </div>
      {dark !== "lit" && <DarkScreen dark={dark} wake={wake} />}
    </>
  );
}

/** La maison et ses quatre mesures du moment ; chacune ouvre son détail. */
function House({ view, loading: reading, report, full }: MomentProps & { full: boolean }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { open } = usePanel();
  const { now, loading: waiting } = useNow();
  const loading = reading || waiting;
  const hasSun = view ? view.solar !== false : house.solar;
  const hasBattery = view ? view.battery_capacity_kwh !== null : house.battery;
  const roof = hasSun ? roofOf(house) : null;
  // Sa place se prend sur la maison, plus petite : seulement une fois les équipements connus.
  const pool = house.ready ? house.devices.find((device) => device.kind === "PoolPump") : undefined;
  const batteries = house.ready ? house.devices.filter((device) => device.kind === "Battery") : [];
  const minute = useNowMinute();
  const daylight = useDaylight(report);
  const scene = sceneOf(report?.weather?.now);
  const wind = windOf(report?.weather?.now);
  const still = useStill();
  const pace = usePace();
  const sway = pace < 4 ? wind : 0; // celui des plantes, qui reviennent au repos sans saut
  useEffect(reopenPace, []);
  useEffect(() => {
    if (!full) return;
    widenPace(true);
    return () => widenPace(false);
  }, [full]);
  const picture = roof || !hasSun ? plain : solar;
  const [bare, setBare] = useState<string | null>(null);
  const light = daylight && lightAt(daylight, minute);
  const tone = light && toneOf(light, scene);
  const shade = tone ? `url("#${SHADE}")` : undefined;
  const items: { which: Which; name: string; value: string; state: string; off?: boolean }[] = [];
  // Tant que la vue du jour n'est pas lue, rien ne dit qu'un relevé manque.
  const none = loading ? t("next.loading") : unread(now, language, t);
  // Les mêmes mots que sous Appareils : une mesure absente n'y est pas un repos.
  const read = (which: Source) => {
    const found = wholeNow(which, now, language, t);
    return { value: found.value ?? "—", state: found.value === null ? none : found.state };
  };
  items.push(
    hasSun
      ? {
          which: "sun",
          name: t("next.sun"),
          ...read("sun"),
        }
      : { which: "sun", name: t("next.sun"), value: "—", state: t("next.state.not_installed"), off: true },
  );
  // Une consommation de 0 W ne veut rien dire sans mesure du réseau, ni quand la maison envoie du
  // courant sans panneaux ni batterie connus : il manque alors une mesure.
  const plausible = now !== null && now.grid_w !== null && (now.grid_w >= 0 || hasSun || hasBattery);
  const known = now !== null && now.consumption_w !== null && (now.consumption_w > 0 || plausible);
  const own = now?.instant?.readings?.home;
  items.push({
    which: "home",
    name: t("next.house"),
    value: known ? watts(now.consumption_w ?? 0, own) : "—",
    state: known ? ((own?.old && readingNote(own, language, t)) || t("next.state.consuming")) : now?.instant?.unsettled ? t("next.instant.unsettled") : none,
  });
  const count = now?.batteries?.length ?? 1;
  items.push(
    hasBattery
      ? {
          which: "battery",
          // La façade n'en montre que quatre : au-delà, leur nombre est dit ici.
          name: count > SHOWN ? t("next.count_batteries", { count }) : t(count > 1 ? "next.batteries" : "next.battery"),
          ...read("battery"),
        }
      : { which: "battery", name: t("next.battery"), value: "—", state: t("next.state.not_installed_f"), off: true },
  );
  items.push({
    which: "grid",
    name: t("next.grid"),
    ...read("grid"),
  });
  return (
    <>
    <div className="nx-moment" role="group" aria-label={t("next.moment")} data-long={full ? undefined : longText(now)} data-pool={pool !== undefined || undefined} data-pace={pace || undefined}>
      {tone && <Shade tone={tone} />}
      {roof ? <RoofedHouse groups={roof} bare={bare} shade={shade} /> : (
        // Tant que la maison n'est pas lue, son toit n'est pas connu : pas de panneaux qui changent sous les yeux.
        <Pictured as="img" source={picture} bare={bare} waiting={!house.ready} style={{ filter: shade }} />
      )}
      {house.ready && !still && (sway > 0 || bare !== null) && (
        <Suspense fallback={null}>
          <Plants wind={sway} tone={tone} source={picture} roofed={roof !== null} onBare={setBare} />
        </Suspense>
      )}
      {batteries.length > 0 && <HouseBatteries devices={batteries} tone={tone} shade={shade} roofed={roof !== null} />}
      {pool && <Pool device={pool} light={light} scene={scene} wind={wind} tone={tone} shade={shade} roofed={roof !== null} />}
      {light && house.ready && (
        <Suspense fallback={null}>
          <HouseSky light={light} scene={scene} wind={wind} panels={roof && roof.flatMap((group) => group.panels.map((panel) => panel.corners))} />
        </Suspense>
      )}
      {items.map((item) => (
        <Plain
          key={item.which}
          className="nx-metric"
          data-which={item.which}
          disabled={item.off}
          onClick={() => open({ kind: "energy", which: item.which })}
        >
          <span>
            <Glyph name={ICONS[item.which]} size={26} />
            {item.name}
          </span>
          <b>{item.value}</b>
          <small>{item.state}</small>
        </Plain>
      ))}
    </div>
    <Age now={now} />
    </>
  );
}

const LATER = 3;

/** Ce qui tourne en ce moment, et le coût du jour ; ce qui vient ensuite est dans « À venir ». */
function Later({ rows }: { rows: DayRow[] }) {
  const { language, t } = useI18n();
  const { go } = usePanel();
  const minute = useNowMinute();
  const { now } = useNow();
  const waiting = rows
    .filter((row) => row.type !== "battery" && row.key !== null)
    .filter((row) => row.state === "running" || row.state === "waiting")
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  // Sans rien à lancer ni en cours, le haut de l'écran l'a déjà dit.
  if (waiting.length === 0) return null;
  return (
    <div className="nx-later">
      <h2>{t("next.later")}</h2>
      <div className="nx-later-row">
        {waiting.slice(0, LATER).map((row) => {
          const running = row.state === "running";
          const share = running ? elapsed(row, minute / 60) : 0;
          return (
            <Plain key={row.id} className="nx-later-item" onClick={() => row.key && go({ view: "devices", device: row.key, tab: null })}>
              <DeviceGlyph kind={row.kind} size={32} />
              <span>
                <b>{row.name}</b>
                <small>
                  {row.still != null
                    ? t("starts.still", { power: power(ownPower(now, row.key) ?? row.still) })
                    : running
                    ? row.end === null ? row.when : t("next.ends", { time: clock(row.end * 60, language) })
                    : row.state === "waiting"
                    ? row.when
                    : null}
                </small>
              </span>
              {running && row.end !== null && <i className="nx-ring" style={{ ["--share" as string]: `${Math.round(share * 100)}%` }} />}
            </Plain>
          );
        })}
        {waiting.length > LATER && (
          <Plain className="nx-later-more" onClick={() => go({ view: "day", date: null })}>
            {t("next.more", { count: waiting.length - LATER })}
          </Plain>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- Journée

export function DayScreen({ date }: { date: string | null }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const { open } = usePanel();
  const day = date ?? shell.today;
  const { hour, past } = useDayHour(day);
  const { report, view } = useDay(day);
  const now = report.data?.when === "today" || (!report.data && day === shell.today) ? (past ? null : hour) : null;
  // Le même jour qu'à l'écran seulement : une réponse d'hier ne s'affiche pas sous demain.
  const shown = view.data?.day === day ? view.data : undefined;
  const rows = dayRows(report.data, shown, house, now, language, t);
  const lines = useFullChargeOn(rows, shown, now);
  // Gardé ici : un détail ouvert à droite prend la place du bilan, « Retour » rend le même onglet.
  const [tab, setTab] = useState<SummaryTab>("cost");
  const asked = useDayRequests(day, shown);
  const { within, focus, forget } = useRequestsTab(day, (id) => asked.kept && asked.has(id), () => setTab("requests"));
  const empty = report.data !== undefined && report.data.hours.every((h) => h.consumption_kwh === null && h.production_kwh === null) && rows.length === 0;
  return (
    <Split
      name="day"
      within={within}
      left={
        <div className="nx-day">
          <Head tab="day" day={day} />
          {past && day === shell.view?.day && date === null && <p className="nx-note">{t("next.plan_of_day", { date: longDate(day, language) })}</p>}
          {report.loading && <Message title={t("next.loading")} />}
          {!report.data && report.error !== null && (
            <Message title={t("next.unavailable")}>
              <Btn onClick={report.reload}>{t("next.retry")}</Btn>
            </Message>
          )}
          {empty && <Message title={t(report.data?.when === "future" ? "next.no_plan_day" : "next.no_measure_day")} />}
          {report.data && !empty && <DayIntro day={day} report={report.data} view={shown} />}
          {report.data && !empty && <Timeline report={report.data} view={shown} rows={lines} now={now} />}
          {report.data && !empty && <PastCycles report={report.data} />}
          <RequestsLink day={day} list={asked} />
          {report.data && !empty && (
            <Plain className="nx-phone-link" onClick={() => open({ kind: "summary", day })}>
              {t("next.day_summary")} <Glyph name="chevron-right" size={18} />
            </Plain>
          )}
        </div>
      }
      right={
        <DaySummary
          day={day}
          heading={t("next.day_summary")}
          chosen={tab}
          focus={focus}
          onChoose={(next) => {
            forget();
            setTab(next);
          }}
        />
      }
    />
  );
}

/** Ce qu'il faut savoir du jour avant son fil : son temps, son soleil, ses avertissements, et la
 * raison de son plan. */
/** Un jour ancien : ce que la frise ne peut pas montrer, ou seulement à l'heure près. */
function PastCycles({ report }: { report: DayReport }) {
  const { language, t } = useI18n();
  const unknown = report.cycles_unknown ?? [];
  const hourly = report.rows.some((row) => row.kind === "cycle" && row.actual.some((bar) => bar.hourly));
  if (unknown.length === 0 && !hourly) return null;
  return (
    <p className="nx-note">
      {[hourly && t("next.day_hourly"), unknown.length > 0 && t("next.day_cycles_unknown", { devices: new Intl.ListFormat(language).format(unknown) })].filter(Boolean).join(" ")}
    </p>
  );
}

function DayIntro({ day, report, view }: { day: string; report: DayReport; view: DayView | undefined }) {
  const { language, t } = useI18n();
  const { open } = usePanel();
  return (
    <div className="nx-day-intro">
      <div className="nx-day-facts">
        <WeatherStrip report={report} />
        <SunText view={view} />
        {view && (
          <Plain className="nx-link" onClick={() => open({ kind: "why", day })}>
            {t("next.why_plan")} <Glyph name="chevron-right" size={16} />
          </Plain>
        )}
      </div>
      {view && <DayNotices notices={planAlerts(view, language, t)} />}
    </div>
  );
}

// ------------------------------------------------------------------- Semaine

type DaySky = Pick<SkyDay, "condition" | "temperature_min" | "temperature_max" | "temperature_unit">;

/** ``told`` : équipement sans capteur, annoncé ou estimé ; jamais un départ calculé. */
interface WeekStart {
  name: string;
  start: number;
  state: RowState | null;
  told?: UnmeteredStart;
}

const unmeteredStart = (told: UnmeteredStart): WeekStart => ({ name: told.name, start: told.start * 60, state: null, told });

type WeekShape = "days" | "curves" | "table";

/** Heures favorables d'un jour de la semaine, comme sa vue les dit ; rien pour un jour où les
 * panneaux donneront peu. */
function goodSun(week: WeekView, day: WeekDay, view: DayView | undefined): [number, number] | null {
  if (day.weather !== "sunny" && day.weather !== "mixed") return null;
  return sunWindow({ hours: view?.day === day.day ? view.hours : week.points.filter((point) => point.day === day.day) });
}

/** Départ d'aujourd'hui : l'état de son propre cycle, pas celui d'un autre du même appareil, et
 * l'heure confirmée tant que rien n'est mesuré. */
function todayStart(item: WeekDay["devices"][number], view: DayView | undefined, rows: DayRow[]): WeekStart {
  const own = view?.timeline.statuses.filter((status) => (status.appliance ?? status.device) === item.device) ?? [];
  const cycle = own.find((status) => status.actual_start_min === item.start_min || status.planned_start_min === item.start_min)?.device ?? item.device;
  const said = view?.confirmed_starts?.find((start) => start.device === cycle);
  return { name: item.device, start: said?.at_min ?? item.start_min, state: cycleState(rows, cycle) };
}

interface WeekLine {
  day: string;
  name: string;
  production: number | null;
  sky: DaySky | null;
  quality: WeekDay["weather"];
  good?: [number, number] | null; // heures où le soleil produit le plus
  soc: number | null;
  devices: WeekStart[] | null; // null : pas encore lus
  noPlan?: boolean; // le calcul n'a pas atteint ce jour : ni plan, ni départ à y chercher
  notices?: Notice[];
  charge?: "proposed" | "programmed" | null; // charge complète ce jour-là
  chargeTo?: number | null; // niveau atteint avec la charge proposée, que ``soc`` ne compte pas
}

export function WeekScreen() {
  const { language, t } = useI18n();
  const house = useHouse();
  const shell = useShell();
  const minute = useNowMinute();
  const week = useWeekView();
  const yesterday = shiftDay(shell.today, -1);
  const past = useDay(yesterday);
  const today = useDay(shell.today);
  const [chosen, setChosen] = useState<string | null>(null);
  const [shape, setShape] = useState<WeekShape>("days");
  const [phone, setPhone] = useState(false); // téléphone : le détail prend l'écran
  const hasSun = week.data?.solar !== false && house.solar;
  const name = (day: string) =>
    day === yesterday
      ? t("plan.tabs.yesterday")
      : day === shell.today
        ? t("plan.tabs.today")
        : day === shiftDay(shell.today, 1)
          ? t("plan.tabs.tomorrow")
          : capitalized(new Date(`${day}T12:00:00`).toLocaleDateString(language, { weekday: "short", day: "numeric" }));
  const lines: WeekLine[] = [];
  const waiting = past.report.loading || past.view.loading;
  if (past.report.data || past.report.loading) {
    const rows = dayRows(past.report.data, past.view.data, house, null, language, t);
    lines.push({
      day: yesterday,
      name: name(yesterday),
      production: past.report.data?.balance.production_kwh ?? null,
      sky: past.report.data?.weather ?? null,
      quality: past.view.data?.weather.quality ?? null,
      soc: past.report.data?.soc_max_percent ?? null,
      devices: waiting
        ? null
        : [
            ...rows
              .filter((row) => row.type !== "battery" && row.state === "done" && row.start !== null)
              .map((row) => ({ name: row.device, start: (row.start ?? 0) * 60, state: "done" as const })),
            ...unmeteredStarts(past.report.data?.announced ?? [], past.report.data, null).map(unmeteredStart),
          ].sort((a, b) => a.start - b.start),
    });
  }
  const todayRows = dayRows(today.report.data, today.view.data, house, minute / 60, language, t);
  for (const planned of week.data?.days ?? []) {
    const day = asReported(planned, today.report.data);
    const current = day.day === shell.today;
    const options = optionsOf(day.day, week.data?.full_charge, week.data?.full_charge_programmed);
    lines.push({
      day: day.day,
      name: name(day.day),
      production: day.production_kwh,
      // Aujourd'hui, le temps de son bilan : le même que dans Journée.
      sky: (current && today.report.data?.weather) || day.sky || null,
      quality: day.weather,
      good: hasSun && week.data ? goodSun(week.data, day, current ? today.view.data : undefined) : null,
      // Le niveau de minuit compte : une batterie pleine la veille au soir l'est encore à 0 h.
      soc: day.soc_max_percent === null ? null : Math.max(day.soc_max_percent, day.soc_start_percent ?? 0),
      devices: [
        ...day.devices.map((item) => (current ? todayStart(item, today.view.data, todayRows) : { name: item.device, start: item.start_min, state: null })),
        ...unmeteredStarts(day.announced ?? [], current ? today.report.data : undefined, minute).map(unmeteredStart),
      ].sort((a, b) => a.start - b.start),
      notices: day.notices,
      charge: options.length === 0 ? null : options[0].programmed ? "programmed" : "proposed",
      chargeTo: options[0]?.option.max_percent ?? null,
    });
  }
  for (const day of week.data?.missing_days ?? []) {
    lines.push({ day, name: name(day), production: null, sky: null, quality: null, soc: null, devices: [], noPlan: true });
  }
  lines.sort((a, b) => a.day.localeCompare(b.day));
  const selected = lines.find((line) => line.day === chosen) ?? lines.find((line) => line.day === shell.today) ?? null;
  const said = (state: UnmeteredStart["state"]) => lines.some((line) => line.devices?.some((item) => item.told?.state === state));
  const most = Math.max(1, ...lines.map((line) => line.production ?? 0));
  const coming = lines.filter((line) => line.day >= shell.today && !line.noPlan);
  const choose = (day: string) => {
    setChosen(day);
    setPhone(true);
  };
  const best = coming.reduce<WeekLine | null>((top, line) => ((line.production ?? 0) > (top?.production ?? 0) ? line : top), null);
  const title =
    hasSun && best && coming.length > 1
      ? t("next.week_best", { day: best.day === shell.today ? t("next.today_lower") : new Date(`${best.day}T12:00:00`).toLocaleDateString(language, { weekday: "long", day: "numeric" }) })
      : t("next.week_title");
  return (
    <Split
      name="week"
      detail={phone}
      onBack={() => setPhone(false)}
      left={
        <div className="nx-week">
          <Head tab="week" day={shell.today} title={title} />
          {week.data?.full_charge && !week.data.full_charge_programmed && <WeekCharge advice={week.data.full_charge} />}
          {(week.data?.notices ?? []).filter((notice) => !notice.info).map((notice, index) => (
            <p key={`${notice.code}-${index}`} className="nx-note">
              {notice.text}
            </p>
          ))}
          {week.loading && <Message title={t("next.loading")} />}
          {!week.data && !week.loading && (
            <Message title={t(week.error === 404 ? "today.no_plan" : "next.unavailable")}>
              <Btn onClick={week.reload}>{t("next.retry")}</Btn>
            </Message>
          )}
          {week.data && (
            <div className="nx-week-shapes">
              <Tabs
                compact
                label={t("next.week_views")}
                value={shape}
                onChange={setShape}
                tabs={[
                  { key: "days", label: t("next.week_days") },
                  { key: "curves", label: t("next.week_curves") },
                  { key: "table", label: t("next.week_table") },
                ]}
              />
              {shape === "days" && (said("told") || said("unseen") || said("estimated")) && (
                <span className="nx-week-key" aria-hidden="true">
                  {(said("told") || said("unseen")) && (
                    <span>
                      <i />
                      <span className="nx-on-wide">{t("next.week_told")}</span>
                      <span className="nx-on-phone">{t("next.week_told_short")}</span>
                    </span>
                  )}
                  {said("estimated") && <span>≈ {t("next.week_estimated")}</span>}
                </span>
              )}
            </div>
          )}
          {week.data && shape === "curves" && (
            <WeekCurves week={week.data} today={today.report.data} now={weekDays(week.data).includes(shell.today) ? minute / 60 : null} solar={hasSun} battery={house.battery} />
          )}
          {week.data && shape === "table" && (
            <WeekTable week={week.data} today={shell.today} report={today.report.data} solar={hasSun} battery={house.battery} good={(day) => lines.find((line) => line.day === day)?.good ?? null} chosen={selected?.day ?? null} onChoose={choose} />
          )}
          {week.data && shape === "days" && (
            <>
              <div className="nx-week-head" aria-hidden="true">
                <span>{hasSun ? t("next.sun") : t("next.week_day")}</span>
                <span>{t("next.starts")}</span>
                {house.battery && <span>{t("next.battery_max")}</span>}
              </div>
              <ul className="nx-week-rows" data-sun={hasSun} style={{ "--count": lines.length } as CSSProperties}>
                {lines.map((line) => (
                  <li key={line.day} data-empty={!line.devices?.length} data-no-plan={line.noPlan}>
                    <Plain
                      className="nx-week-row"
                      aria-pressed={selected?.day === line.day}
                      onClick={() => choose(line.day)}
                    >
                      <span className="nx-week-sun">
                        <b>
                          {line.name} <SkyMark sky={line.sky} quality={hasSun ? line.quality : null} />
                          {line.sky && <span className="nx-week-temp"> {temperatureSpan(t, line.sky)}</span>}
                          {line.good && <GoodSun hours={line.good} where="phone" />}
                        </b>
                        {hasSun && !line.noPlan && (
                          <span className="nx-week-made">
                            <small>
                              {energyText(line.production)}
                              {line.good && <GoodSun hours={line.good} where="wide" />}
                            </small>
                            <i style={{ width: `${((line.production ?? 0) / most) * 100}%` }} />
                          </span>
                        )}
                      </span>
                      <span className="nx-week-devices">
                        <span className="nx-week-starts">
                          {line.devices === null && <small>{t("next.loading")}</small>}
                          {line.noPlan && <small>{t("next.no_plan")}</small>}
                          {line.devices?.length === 0 && !line.noPlan && (
                            <small title={t("next.no_start")}>
                              <em className="nx-sr">{t("next.no_start")}</em>
                              <span aria-hidden="true">—</span>
                            </small>
                          )}
                          {line.devices?.map((item) => (
                            <span
                              key={`${item.name}-${item.start}`}
                              data-state={item.state ?? undefined}
                              data-told={item.told?.state}
                              title={item.told ? toldText(item.told, language, t) : item.state ? `${item.name}, ${t(`next.row.${item.state}`)}` : item.name}
                            >
                              {item.told && item.told.state !== "estimated" ? <i><DeviceGlyph kind={item.told.icon} size={22} /></i> : <DeviceGlyph kind={item.told?.icon ?? kindByName(house, item.name)} size={24} />}
                              <small>
                                <em className="nx-sr">
                                  {item.told ? `${toldText(item.told, language, t)} ` : <>{item.name} {item.state && `${t(`next.row.${item.state}`)} `}</>}
                                </em>
                                {item.told?.state === "estimated" && "≈\u00a0"}
                                {clock(item.start, language)}
                              </small>
                              {item.told?.state === "unseen" && <small aria-hidden="true">{t("next.week_unseen")}</small>}
                            </span>
                          ))}
                        </span>
                        <WeekMarks line={line} />
                      </span>
                      {house.battery && !line.noPlan && (
                        <span className="nx-week-battery">
                          <BatteryLevel value={line.soc} />
                          <small>
                            <span className="nx-on-phone">{t("next.week_max")}</span>
                            <span>{line.soc === null ? "—" : percentText(line.soc)}</span>
                          </small>
                        </span>
                      )}
                    </Plain>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      }
      right={selected ? <WeekDetail key={selected.day} day={selected.day} shape={shape} listed={selected.notices ?? []} /> : <Message title={t("next.loading")} />}
    />
  );
}

const toldText = ({ name, start, end, state }: UnmeteredStart, language: Language, t: ReturnType<typeof useI18n>["t"]) =>
  t(state === "estimated" ? "next.week_estimated_at" : state === "unseen" ? "next.week_unseen_at" : "next.week_told_at", { device: name, start: clock(start * 60, language), end: endClock(end * 60, language) });

/** Sur la ligne d'un jour : une charge complète, puis le premier avertissement ; le reste, et le
 * détail, dans le volet du jour. */
function WeekMarks({ line }: { line: WeekLine }) {
  const { t } = useI18n();
  const notices = [...(line.notices ?? [])].sort((a, b) => Number(a.info) - Number(b.info));
  if (!line.charge && notices.length === 0) return null;
  return (
    <span className="nx-week-marks">
      {line.charge && (
        <span className="nx-week-mark" data-charge={line.charge}>
          <Glyph name="battery" size={16} />
          {line.charge === "programmed"
            ? t("next.charge.mark_programmed")
            : line.chargeTo == null
              ? `${t("next.charge.row")} · ${t("plan.full_charge.panel.proposed")}`
              : t("next.charge.mark_proposed", { percent: percent(line.chargeTo) })}
        </span>
      )}
      {notices.length > 0 && (
        <span className="nx-week-mark" data-tone={notices[0].info ? "info" : "warning"} title={notices.map((notice) => notice.text).join("\n")}>
          <Glyph name={notices[0].info ? "info" : "alert"} size={16} />
          <em>{notices[0].short ?? notices[0].text}</em>
          {notices.length > 1 && <b>+{notices.length - 1}</b>}
        </span>
      )}
    </span>
  );
}

function kindByName(house: ReturnType<typeof useHouse>, name: string): string | null {
  const bare = name.replace(/ #\d+$/, "");
  const device = house.devices.find((item) => item.name === bare);
  if (!device) return null;
  const settings = house.configuration?.devices.find((item) => item.key === device.key);
  return device.kind === "OtherLoad" && settings?.behavior === "EnergyByDeadlineBehavior" ? "Vehicle" : device.kind;
}

export function SkyMark({ sky, quality }: { sky: { condition: string | null } | null | undefined; quality?: WeekDay["weather"] }) {
  const { t } = useI18n();
  if (sky?.condition) {
    const icon = skyIcon(sky.condition);
    return (
      <span title={skyLabel(t, sky.condition)} className="nx-sky">
        <Glyph name={icon === "today" ? "sun" : icon} size={17} />
      </span>
    );
  }
  if (!quality) return null;
  return (
    <span title={t(`next.quality.${quality}`)} className="nx-sky">
      <Glyph name={quality === "sunny" ? "sun" : quality === "mixed" ? "cloud-sun" : "cloud"} size={17} />
    </span>
  );
}

function BatteryLevel({ value }: { value: number | null }) {
  const height = 15 * Math.max(0, Math.min(1, (value ?? 0) / 100));
  return (
    <svg className="nx-level" viewBox="0 0 16 24" width="17" height="25" aria-hidden="true">
      <rect x="5" y="1" width="6" height="3" rx="1" />
      <rect x="1.8" y="3.8" width="12.4" height="19" rx="2.5" className="nx-level-frame" />
      {value !== null && <rect x="4" y={6 + 15 - height} width="8" height={height} rx="1" className="nx-level-fill" />}
    </svg>
  );
}

/** Temps d'un jour en une ligne : l'état et les températures ; les heures sont sur les courbes. */
export function WeatherStrip({ report }: { report: DayReport | undefined }) {
  const { t } = useI18n();
  const weather = report?.weather ?? null;
  if (!weather?.condition) return null;
  return (
    <p className="nx-strip">
      <SkyMark sky={weather} />
      <b>
        {capitalized(skyLabel(t, weather.condition))} {temperatureRange(t, weather)}
      </b>
    </p>
  );
}

/** Le jour choisi. Sur un écran large, ce que la liste dit déjà n'y est pas répété : son temps, ses
 * heures de soleil et, dans Jours, son seul avertissement. Un téléphone montre le détail seul : il
 * garde tout. */
function WeekDetail({ day, shape, listed }: { day: string; shape: WeekShape; listed: Notice[] }) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const { go } = usePanel();
  const { today, reloadView } = useShell();
  const minute = useNowMinute();
  const { report, view } = useDay(day);
  const shown = view.data?.day === day ? view.data : undefined;
  const now = day === today ? minute / 60 : null;
  const rows = dayRows(report.data, shown, house, now, language, t);
  // Proposée, son énergie et son coût sont écrits juste dessous, avec ses boutons.
  const lines = useFullChargeOn(rows, shown, now, !shown?.full_charge_programmed);
  const empty = report.data?.when === "future" && !report.loading && !view.loading && !shown;
  const alerts = planAlerts(shown, language, t);
  const said = shape === "days" && alerts.length === 1 && listed.some((notice) => notice.code === alerts[0].code);
  const costs = report.data?.planned_costs ?? {};
  const spent = new Map(report.data?.devices.map((item) => [item.key, item.cost_eur]));
  const cost = (row: DayRow) => {
    if (row.type === "battery") return null;
    if (row.type === "unmetered") return row.cost == null ? null : `≈\u00a0${money(row.cost)}`;
    const known = report.data?.when === "past" ? (row.key ? spent.get(row.key) : undefined) : (costs[row.device] ?? (row.key ? spent.get(row.key) : undefined));
    if (known == null) return null;
    // Un cycle qui passe minuit : ses heures d'après sont comptées au lendemain.
    const over = row.segs.some((item) => item.end > 24);
    return over ? t("next.before_midnight", { cost: money(known) }) : money(known);
  };
  return (
    <div className="nx-week-detail" data-shape={shape}>
      <header className="nx-pane-head">
        <h2>{capitalized(longDate(day, language))}</h2>
        <Plain className="nx-link" onClick={() => go({ view: "day", date: day === today ? null : day })}>
          {t("next.open_day")} <Glyph name="chevron-right" size={16} />
        </Plain>
      </header>
      <div className="nx-day-facts">
        <WeatherStrip report={report.data} />
        <SunText view={shown} brief />
      </div>
      {alerts.length > 0 && (
        <div className={said ? "nx-on-phone" : undefined}>
          <DayNotices notices={alerts} brief={shape !== "days"} />
        </div>
      )}
      {empty && <Message title={t("next.no_plan")} />}
      {report.loading && <Message title={t("next.loading")} />}
      {report.data && !empty && <Timeline report={report.data} view={shown} rows={lines} now={now} cost={cost} />}
      {shown && report.data && (
        <div className="nx-charge">
          <PlanFullChargePanel view={shown} onChanged={reloadView} />
          <ChargeForecast view={shown} report={report.data} />
        </div>
      )}
      {report.data && !empty && !view.loading && rows.length === 0 && <p className="nx-empty">{t("next.no_start")}</p>}
    </div>
  );
}
