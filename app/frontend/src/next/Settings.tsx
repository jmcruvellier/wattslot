// Réglages : la liste par familles à gauche, la page choisie à droite. Chaque page reprend
// l'éditeur de l'ancien design, donc tous ses réglages et ses enregistrements.

import { lazy, Suspense, useEffect, useState } from "react";

import Help from "../common/Help";
import { HomeAssistantStatus, UpdateBanner, UpdateNotice, type Health } from "../nav/about";
import { checkTitle, useMcpCheck } from "../assistant/mcp";
import Glossary from "../common/Glossary";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { formatNumber, LANGUAGE_NAMES } from "../i18n/translate";
import { typeOf } from "../home/natures";
import { tariffText } from "../home/summaryText";
import { problemsText, toLookAt } from "../nav/status";
import { useUpdateState } from "../nav/updates";
import { hourText, time as clockTime } from "../plan/format";
import { SETTINGS_EVENT } from "../settings/changed";
import InstallationCost from "./InstallationCost";
import { netPrice, type Installation } from "./followDays";
import type { NotificationSettings, SleepHours } from "../settings/NotificationSettings";
import type { PlanningSettings } from "../settings/SettingsScreen";
import StartScreen from "../start/StartScreen";
import { readTheme } from "../theme/theme";
import EngineSettings from "./assistant/EngineSettings";
import { useApi } from "./data";
import { AddEditor, DataEditor, EssentialEditor, ImportRules, SupplyEditor, TariffPage } from "./editors";
import { groups, kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph, type Glyph as GlyphName } from "./icons";
import { usePanel } from "./panel";
import type { SettingsPage } from "./routes";
import { useShell } from "./shell";
import { Message, Plain, Split, Tabs } from "./ui";

const BetaCards = lazy(() => import("../settings/BetaCards"));
const ConnectionScreen = lazy(() => import("../connection/ConnectionScreen"));
const DiagnosticScreen = lazy(() => import("../diagnostic/DiagnosticScreen"));
const ExchangeSection = lazy(() => import("../home/ExchangeSection"));
const HomeGraph = lazy(() => import("../home/HomeGraph"));
const LibraryScreen = lazy(() => import("../library/LibraryScreen"));
const NewsList = lazy(() => import("../news/NewsList"));
const SettingsScreen = lazy(() => import("../settings/SettingsScreen"));
const TemplateSection = lazy(() => import("../home/TemplateSection"));

// Deux colonnes de même longueur sur ordinateur (next.css) : la première prend Électricité,
// Préférences et Autres, la seconde Installation et Système.
const FAMILIES: { key: string; pages: SettingsPage[] }[] = [
  { key: "electricity", pages: ["tariff", "objective", "supply", "cost"] },
  { key: "installation", pages: ["home", "rules", "add"] },
  { key: "preferences", pages: ["notifications", "sleep", "assistant", "display"] },
  { key: "system", pages: ["status", "data", "calculation", "connection", "backup"] },
  { key: "other", pages: ["tools", "help"] },
];
// Pages ouvertes depuis « Votre maison » ou « Aide et soutien », sans ligne à elles dans la liste.
const PARENT: Partial<Record<SettingsPage, SettingsPage>> = { solar: "home", battery: "home", news: "help" };
const ICONS: Record<SettingsPage, GlyphName> = {
  tariff: "coins",
  objective: "target",
  supply: "grid",
  cost: "trend",
  home: "house",
  solar: "solar",
  battery: "battery",
  rules: "sliders",
  add: "plus",
  notifications: "bell",
  sleep: "moon",
  assistant: "sparkles",
  display: "screen",
  status: "pulse",
  data: "database",
  calculation: "clock",
  connection: "link",
  backup: "save",
  tools: "wrench",
  help: "info",
  news: "history",
};

/** Ce qu'une page demande de savoir avant d'y toucher, à la demande. */
const HELP: Partial<Record<SettingsPage, string>> = {
  notifications: "settings.notification.help",
  display: "settings.appearance.help",
  assistant: "assistant.intro",
};

const KINDS = ["recommendation", "week", "device_now", "plan_gap", "battery_full", "forecast_drop", "full_charge", "unusual_cycle", "resources"] as const;

const plainText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Résumé de chaque page : la valeur en cours, jamais une valeur supposée. */
function useSummaries(health: Health | undefined): Partial<Record<SettingsPage, string>> {
  const { language, t } = useI18n();
  const { code: currency, money } = useCurrency();
  const [, refresh] = useState(0);
  const house = useHouse();
  const { status } = useShell();
  const update = useUpdateState();
  const [check] = useMcpCheck();
  const { data: notifications, reload: readNotifications } = useApi<NotificationSettings>("api/settings/notifications", 0);
  const { data: sleep, reload: readSleep } = useApi<SleepHours>("api/settings/sleep", 0);
  const { data: planning, reload: readPlanning } = useApi<PlanningSettings>("api/settings/planning", 0);
  const { data: quality, reload: readQuality } = useApi<{ last_run_at: string | null }>("api/quality/status", 0);
  const { data: installation, reload: readInstallation } = useApi<Installation>("api/settings/installation", 0);
  // Un réglage enregistré à droite se lit aussitôt à gauche.
  useEffect(() => {
    const read = () => {
      refresh((count) => count + 1); // thème : lu sur l'appareil
      readNotifications();
      readSleep();
      readPlanning();
      readQuality();
      readInstallation();
    };
    window.addEventListener(SETTINGS_EVENT, read);
    return () => window.removeEventListener(SETTINGS_EVENT, read);
  }, [readNotifications, readSleep, readPlanning, readQuality, readInstallation]);
  const active = notifications ? KINDS.filter((kind) => notifications[kind]?.enabled).length : null;
  const connection = health?.connections.home_assistant.state;
  const configuration = house.configuration;
  const found: Partial<Record<SettingsPage, string>> = {
    home: house.ready ? t(house.solar ? (house.battery ? "next.set.with_both" : "next.set.with_solar") : house.battery ? "next.set.with_battery" : "next.set.with_none") : undefined,
    add: t("next.set.add_help"),
    assistant: t(checkTitle(check)),
    display: `${LANGUAGE_NAMES[language]}, ${t(`settings.appearance.themes.${readTheme()}.name`)}`,
    data: quality ? (quality.last_run_at ? t("quality.summary.checked", { time: clockTime(quality.last_run_at, language) }) : t("quality.summary.not_checked")) : undefined,
    backup: t("next.set.backup_help"),
    tools: t("next.set.tools_help"),
    help: t("next.set.help_help"),
  };
  if (installation) found.cost = installation.purchases.length > 0 ? money(netPrice(installation.purchases, null)) : t("next.follow.cost.none");
  if (house.ready) {
    const { placed, followed } = groups(house);
    found.rules = t("next.set.rules_count", { placed: placed.length, followed: followed.length });
  }
  if (configuration) {
    const preset = configuration.objective?.preset;
    found.tariff = tariffText(configuration.tariff, t, language, currency);
    found.objective = capital(t(`objective.presets.${preset ?? "cost"}`));
    found.supply = t(house.supply === "ThreePhaseSupply" ? "next.set.three_phase" : "next.set.single_phase");
  }
  if (active !== null) found.notifications = active === 0 ? t("settings_home.notifications_none") : t(active === 1 ? "settings_home.notifications_count_one" : "settings_home.notifications_count_other", { count: active });
  if (sleep) {
    found.sleep = sleep.enabled
      ? t("settings.sleep.summary", { start: hourText(sleep.start, language), end: hourText(sleep.end, language) })
      : t("settings.sleep.summary_off");
  }
  if (planning) found.calculation = planning.scheduler_enabled ? t("settings_home.scheduler_on", { minute: planning.run_minute }) : t("settings_home.scheduler_off");
  if (status) found.status = update.status === "available" ? t("updates.row", { version: update.latest.version }) : problemsText(status.problems, t);
  if (connection) found.connection = capital(t(`connection.${connection}`));
  return found;
}

/** Autant de points que la fiche État, « à surveiller » compris. */
export function SettingsScreenNext({ page, health, returned }: { page: SettingsPage | null; health: Health | undefined; returned: string | null }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const summaries = useSummaries(health);
  const [query, setQuery] = useState("");
  const { status } = useShell();
  const problems = toLookAt(status);
  // Venu de la pastille : l'État d'abord, tant qu'il a quelque chose à dire à l'arrivée.
  const [first] = useState<SettingsPage>(() => (problems.length > 0 ? "status" : "tariff"));
  const shown: SettingsPage = page ?? first;
  const current = PARENT[shown] ?? shown;
  const titled = shown === "news" ? shown : current; // sa page à elle, pas une partie de la maison
  const worst = status && status.problems.length > 0 ? (status.level === "ok" ? "watch" : status.level) : undefined;
  const wanted = plainText(query.trim());
  const matches = (item: SettingsPage) =>
    wanted === "" || plainText([t(`next.set.pages.${item}`), summaries[item] ?? "", t(`next.set.words.${item}`)].join(" ")).includes(wanted);
  const found = FAMILIES.map((item) => ({ ...item, pages: item.pages.filter(matches) })).filter((item) => item.pages.length > 0);
  return (
    <Split
      name="settings"
      detail={page !== null}
      onBack={() => go({ view: "settings", page: null })}
      left={
        <div className="nx-settings">
          <h1>{t("next.nav.settings")}</h1>
          <input className="nx-search" type="search" value={query} placeholder={t("next.set.search")} aria-label={t("next.set.search")} onChange={(event) => setQuery(event.target.value)} />
          {problems.length > 0 && wanted === "" && (
            <Plain className="nx-set-problems" onClick={() => go({ view: "settings", page: "status" })}>
              <Glyph name="alert" size={20} />
              <b>{problemsText(problems, t)}</b>
              <Glyph name="chevron-right" size={18} />
            </Plain>
          )}
          {found.length === 0 && <Message title={t("next.set.nothing")} />}
          <div className="nx-groups" data-all={wanted === ""}>
            {found.map((item) => (
              <section key={item.key} className="nx-group" data-family={item.key}>
                <h2>{t(`next.set.families.${item.key}`)}</h2>
                {item.pages.map((entry) => (
                  <Plain key={entry} className="nx-setting" aria-current={entry === current} onClick={() => go({ view: "settings", page: entry })}>
                    <Glyph name={ICONS[entry]} size={20} />
                    <span>
                      <b>{t(`next.set.pages.${entry}`)}</b>
                      {summaries[entry] && <small data-level={entry === "status" ? worst : undefined}>{summaries[entry]}</small>}
                    </span>
                    <Glyph name="chevron-right" size={16} className="nx-phone-glyph" />
                  </Plain>
                ))}
              </section>
            ))}
          </div>
        </div>
      }
      right={
          <div className="nx-set-page" data-page={titled} key={titled}>
            <header className="nx-set-head">
              <Glyph name={ICONS[titled]} size={28} />
              <div>
                <h2>
                  {t(`next.set.pages.${titled}`)}
                  {HELP[titled] && <>{"\u00a0"}<Help text={t(HELP[titled])} about={t(`next.set.pages.${titled}`)} /></>}
                </h2>
              </div>
            </header>
            <Suspense fallback={<Message title={t("next.loading")} />}>
              <Page page={shown} health={health} returned={returned} />
            </Suspense>
          </div>
      }
    />
  );
}

function Page({ page, health, returned }: { page: SettingsPage; health: Health | undefined; returned: string | null }) {
  switch (page) {
    case "tariff":
      return <TariffPage />;
    case "objective":
      return <EssentialEditor kind="objective" />;
    case "supply":
      return <SupplyEditor />;
    case "cost":
      return <InstallationCost />;
    case "home":
    case "solar":
    case "battery":
      return <HomePage part={page === "home" ? null : page} />;
    case "rules":
      return <RulesPage />;
    case "add":
      return <AddEditor />;
    case "data":
      return <DataEditor />;
    case "notifications":
    case "sleep":
    case "calculation":
    case "display":
      return (
        <div className="nx-former">
          <SettingsScreen page={page} />
        </div>
      );
    case "assistant":
      return <AssistantPage />;
    case "status":
      return <StatusPage health={health} />;
    case "connection":
      return (
        <div className="nx-former">
          <ConnectionScreen returned={returned} />
        </div>
      );
    case "backup":
      return <BackupPage />;
    case "tools":
      return <ToolsPage />;
    case "help":
      return <HelpPage health={health} />;
    case "news":
      return <NewsPage health={health} />;
  }
}

function HelpPage({ health }: { health: Health | undefined }) {
  const { t } = useI18n();
  const { go } = usePanel();
  return (
    <>
      <ul className="nx-list nx-list-wide">
        <LinkRow
          icon={ICONS.news}
          name={t("next.set.pages.news")}
          help={health ? t("health.version", { version: health.version }) : undefined}
          onClick={() => go({ view: "settings", page: "news" })}
        />
      </ul>
      <div className="nx-former">
        <BetaCards />
        <Glossary />
      </div>
    </>
  );
}

function NewsPage({ health }: { health: Health | undefined }) {
  const { t } = useI18n();
  const { go } = usePanel();
  return (
    <>
      <Plain className="nx-back nx-news-back" onClick={() => go({ view: "settings", page: "help" })}>
        <Glyph name="chevron-left" size={18} />
        {t("next.set.pages.help")}
      </Plain>
      <NewsList version={health?.version ?? null} />
    </>
  );
}

function LinkRow({ kind, icon, name, help, onClick }: { kind?: string | null; icon?: GlyphName; name: string; help?: string; onClick: () => void }) {
  return (
    <li>
      <Plain onClick={onClick}>
        {kind !== undefined && <DeviceGlyph kind={kind} size={26} />}
        {icon && <Glyph name={icon} size={26} />}
        <span>
          <b>{name}</b>
          {help && <small>{help}</small>}
        </span>
        <Glyph name="chevron-right" size={18} />
      </Plain>
    </li>
  );
}

/** La maison : ce qu'elle a vraiment, et les réglages de la partie choisie dessous. */
function HomePage({ part }: { part: "solar" | "battery" | null }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { go } = usePanel();
  if (!house.ready) return <Message title={t("next.loading")} />;
  // Une adresse gardée d'une ancienne maison n'ouvre pas l'éditeur de ce qu'elle n'a plus.
  const asked = part && house[part] ? part : null;
  const shown = asked ?? (house.solar ? "solar" : house.battery ? "battery" : null);
  const number = (value: number) => formatNumber(language, value, 1);
  const arrays = house.configuration?.devices.flatMap((item) => item.panels?.arrays ?? []) ?? [];
  const batteries = house.devices.filter((item) => item.kind === "Battery");
  const capacity = batteries.reduce((sum, item) => sum + (item.capacity_kwh ?? 0), 0);
  const parts: { key: string; icon: GlyphName; name: string; value: string; page: SettingsPage }[] = [
    house.solar
      ? {
          key: "solar",
          icon: "solar",
          name: t("next.set.pages.solar"),
          value: arrays.length ? `${number(arrays.reduce((sum, item) => sum + item.kwp, 0))} kWc` : t("home_summary.panels.undescribed"),
          page: "solar",
        }
      : { key: "add-solar", icon: "solar", name: t("next.set.add_solar"), value: t("next.set.add_solar_help"), page: "add" },
    house.battery
      ? {
          key: "battery",
          icon: "battery",
          name: t("next.set.pages.battery"),
          value: [batteries.length > 1 ? String(batteries.length) : "", capacity > 0 ? `${number(capacity)} kWh` : ""].filter(Boolean).join(" · ") || "—",
          page: "battery",
        }
      : { key: "add-battery", icon: "battery", name: t("next.set.add_battery"), value: t("next.set.add_battery_help"), page: "add" },
    {
      key: "supply",
      icon: "grid",
      name: t("next.set.pages.supply"),
      value: t(house.supply === "ThreePhaseSupply" ? "next.set.three_phase" : "next.set.single_phase"),
      page: "supply",
    },
  ];
  return (
    <>
      <div className="nx-home-parts">
        {parts.map((item) => (
          <Plain key={item.key} aria-current={item.key === shown} onClick={() => go({ view: "settings", page: item.page })}>
            <Glyph name={item.icon} size={26} />
            <span>
              <b>{item.name}</b>
              <small>{item.value}</small>
            </span>
            {item.key !== shown && <Glyph name="chevron-right" size={16} />}
          </Plain>
        ))}
      </div>
      {shown && <EssentialEditor key={shown} kind={shown} />}
    </>
  );
}

type RulesTab = "placed" | "followed" | "installation";

/** Un appareil, puis ses règles dans sa fiche ; trois familles, une seule à l'écran. */
function RulesPage() {
  const { t } = useI18n();
  const house = useHouse();
  const { navigate } = usePanel();
  const [tab, setTab] = useState<RulesTab>("placed");
  if (!house.ready) return <Message title={t("next.loading")} />;
  const found = groups(house);
  const devices = found[tab];
  return (
    <>
      <Tabs
        label={t("next.set.pages.rules")}
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "placed", label: t("next.placed_count", { count: found.placed.length }) },
          { key: "followed", label: t("next.followed_count", { count: found.followed.length }) },
          { key: "installation", label: `${t("next.installation")} (${found.installation.length})` },
        ]}
      />
      <div className="nx-tab-body">
        {devices.length === 0 ? (
          <Message title={t(tab === "placed" ? "next.no_placed" : tab === "followed" ? "next.no_followed" : "next.set.with_none")} />
        ) : (
          <ul className="nx-list nx-list-wide">
            {devices.map((device) => (
              <LinkRow
                key={device.key}
                kind={kindOf(house, device.key)}
                name={device.name}
                help={t(`kind.${typeOf(device)}`)}
                // « device-… » : une installation solaire s'ouvre sur sa carte, dans Votre maison.
                onClick={() => navigate(`home#device-${device.key}`)}
              />
            ))}
          </ul>
        )}
        {tab === "placed" && devices.length > 0 && <ImportRules />}
      </div>
    </>
  );
}

/** Qui répond, puis ce qui le relie à WattSlot. La conversation, elle, est dans son volet. */
function AssistantPage() {
  return (
    <>
      <EngineSettings />
      <div className="nx-former">
        <SettingsScreen page="voice" />
      </div>
    </>
  );
}

function StatusPage({ health }: { health: Health | undefined }) {
  const { t } = useI18n();
  const { navigate } = usePanel();
  const update = useUpdateState();
  return (
    <div className="nx-former">
      {update.status === "available" && health && <UpdateBanner latest={update.latest} mode={health.mode} />}
      <StartScreen onNavigate={navigate} stepsOnly />
      <DiagnosticScreen onNavigate={navigate}>
        {health ? (
          <>
            <div className="ui-setting-row">
              <span className="ui-row-label">{t("health.mode")}</span>
              <span className="settings-value">{t(`mode.${health.mode}`)}</span>
            </div>
            <HomeAssistantStatus status={health.connections.home_assistant} />
            <div className="ui-setting-row">
              <span>
                <span className="ui-row-label">{t("app.title")}</span>
                <UpdateNotice update={update} />
              </span>
              <span className="settings-value">{t("health.version", { version: health.version })}</span>
            </div>
          </>
        ) : (
          <p className="ui-setting-row">{t("health.loading")}</p>
        )}
      </DiagnosticScreen>
    </div>
  );
}

function BackupPage() {
  const house = useHouse();
  return (
    <div className="nx-former">
      <ExchangeSection onImported={house.reload} />
    </div>
  );
}

function ToolsPage() {
  const { t } = useI18n();
  const house = useHouse();
  const { leave } = usePanel();
  const [tab, setTab] = useState<"templates" | "graph" | "library">("templates");
  const [version, setVersion] = useState(0);
  return (
    <>
      <Tabs
        label={t("next.set.pages.tools")}
        value={tab}
        onChange={(next) => leave(() => setTab(next))}
        tabs={[
          { key: "templates", label: t("next.set.templates") },
          { key: "graph", label: t("next.set.graph") },
          { key: "library", label: t("next.set.library") },
        ]}
      />
      <div className="nx-tab-body nx-former">
        {tab === "templates" && (
          <TemplateSection
            version={version}
            onApplied={() => {
              setVersion((count) => count + 1);
              house.reload();
            }}
          />
        )}
        {tab === "graph" && <HomeGraph />}
        {tab === "library" && <LibraryScreen />}
      </div>
    </>
  );
}
