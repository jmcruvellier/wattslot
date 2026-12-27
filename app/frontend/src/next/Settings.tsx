// Réglages : la liste par familles à gauche, la page choisie à droite. Chaque page reprend
// l'éditeur de l'ancien design, donc tous ses réglages et ses enregistrements.

import { lazy, Suspense, useState } from "react";

import { HomeAssistantStatus, UpdateBanner, UpdateNotice, type Health } from "../App";
import { checkTitle, useMcpCheck } from "../assistant/mcp";
import Glossary from "../common/Glossary";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { LANGUAGE_NAMES } from "../i18n/translate";
import { tariffText } from "../home/summaryText";
import { useUpdateState } from "../nav/updates";
import type { NotificationSettings } from "../settings/NotificationSettings";
import type { PlanningSettings } from "../settings/SettingsScreen";
import StartScreen from "../start/StartScreen";
import { readTheme } from "../theme/theme";
import { useApi } from "./data";
import { AddEditor, DataEditor, EssentialEditor, ImportRules, SupplyEditor } from "./editors";
import { groups, kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import type { SettingsPage } from "./routes";
import { useShell } from "./shell";
import { Message, Plain, Split, Tabs } from "./ui";

const AssistantScreen = lazy(() => import("../assistant/AssistantScreen"));
const BetaCards = lazy(() => import("../settings/BetaCards"));
const ConnectionScreen = lazy(() => import("../connection/ConnectionScreen"));
const DiagnosticScreen = lazy(() => import("../diagnostic/DiagnosticScreen"));
const ExchangeSection = lazy(() => import("../home/ExchangeSection"));
const HomeGraph = lazy(() => import("../home/HomeGraph"));
const LibraryScreen = lazy(() => import("../library/LibraryScreen"));
const SettingsScreen = lazy(() => import("../settings/SettingsScreen"));
const TemplateSection = lazy(() => import("../home/TemplateSection"));

const FAMILIES: { key: string; pages: SettingsPage[] }[] = [
  { key: "electricity", pages: ["tariff", "objective", "supply"] },
  { key: "devices", pages: ["home", "rules", "add"] },
  { key: "daily", pages: ["notifications", "assistant", "display"] },
  { key: "app", pages: ["status", "data", "calculation", "connection", "backup", "tools", "help"] },
];
// Pages ouvertes depuis « Votre maison », sans ligne à elles dans la liste.
const PARENT: Partial<Record<SettingsPage, SettingsPage>> = { solar: "home", battery: "home" };

const KINDS = ["recommendation", "week", "device_now", "plan_gap", "battery_full", "forecast_drop", "full_charge", "resources"] as const;

const plainText = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Résumé de chaque page : la valeur en cours, jamais une valeur supposée. */
function useSummaries(health: Health | undefined): Partial<Record<SettingsPage, string>> {
  const { language, t } = useI18n();
  const { code: currency } = useCurrency();
  const house = useHouse();
  const { status } = useShell();
  const update = useUpdateState();
  const [check] = useMcpCheck();
  const notifications = useApi<NotificationSettings>("api/settings/notifications", 0).data;
  const planning = useApi<PlanningSettings>("api/settings/planning", 0).data;
  const active = notifications ? KINDS.filter((kind) => notifications[kind]?.enabled).length : null;
  const connection = health?.connections.home_assistant.state;
  const configuration = house.configuration;
  const found: Partial<Record<SettingsPage, string>> = {
    home: house.ready ? t(house.solar ? (house.battery ? "next.set.with_both" : "next.set.with_solar") : house.battery ? "next.set.with_battery" : "next.set.with_none") : undefined,
    rules: t("next.set.rules_help"),
    add: t("next.set.add_help"),
    assistant: t(checkTitle(check)),
    display: `${LANGUAGE_NAMES[language]}, ${t(`settings.appearance.themes.${readTheme()}.name`)}`,
    data: t("next.set.data_help"),
    backup: t("next.set.backup_help"),
    tools: t("next.set.tools_help"),
    help: t("next.set.help_help"),
  };
  if (configuration) {
    const preset = configuration.objective?.preset;
    found.tariff = tariffText(configuration.tariff, t, language, currency);
    found.objective = capital(t(`objective.presets.${preset ?? "cost"}`));
    found.supply = t(house.supply === "ThreePhaseSupply" ? "next.set.three_phase" : "next.set.single_phase");
  }
  if (active !== null) found.notifications = active === 0 ? t("settings_home.notifications_none") : t(active === 1 ? "settings_home.notifications_count_one" : "settings_home.notifications_count_other", { count: active });
  if (planning) found.calculation = planning.scheduler_enabled ? t("settings_home.scheduler_on", { minute: planning.run_minute }) : t("settings_home.scheduler_off");
  if (status) found.status = update.status === "available" ? t("updates.row", { version: update.latest.version }) : t(`nav.status_${status}`);
  if (connection) found.connection = capital(t(`connection.${connection}`));
  return found;
}

export function SettingsScreenNext({ page, health, returned }: { page: SettingsPage | null; health: Health | undefined; returned: string | null }) {
  const { t } = useI18n();
  const { go } = usePanel();
  const summaries = useSummaries(health);
  const [query, setQuery] = useState("");
  const shown: SettingsPage = page ?? "tariff";
  const current = PARENT[shown] ?? shown;
  const [family, setFamily] = useState(() => FAMILIES.find((item) => item.pages.includes(current))?.key ?? FAMILIES[0].key);
  const wanted = plainText(query.trim());
  const matches = (item: SettingsPage) =>
    wanted === "" || plainText([t(`next.set.pages.${item}`), summaries[item] ?? "", t(`next.set.words.${item}`)].join(" ")).includes(wanted);
  const found = FAMILIES.map((item) => ({ ...item, pages: item.pages.filter(matches) })).filter((item) => item.pages.length > 0);
  return (
    <Split
      name="settings"
      detail={page !== null}
      onBack={() => go({ view: "settings", page: PARENT[shown] ?? null })}
      left={
        <div className="nx-settings" data-search={wanted !== ""}>
          <h1>{t("next.nav.settings")}</h1>
          <input className="nx-search" type="search" value={query} placeholder={t("next.set.search")} aria-label={t("next.set.search")} onChange={(event) => setQuery(event.target.value)} />
          <div className="nx-phone-only nx-families">
            <Tabs label={t("next.nav.settings")} value={family} onChange={setFamily} tabs={FAMILIES.map((item) => ({ key: item.key, label: t(`next.set.short.${item.key}`) }))} />
          </div>
          {found.length === 0 && <Message title={t("next.set.nothing")} />}
          <div className="nx-groups">
            {found.map((item) => (
              <section key={item.key} className="nx-group" data-on={item.key === family}>
                <h2>{t(`next.set.families.${item.key}`)}</h2>
                {item.pages.map((entry) => (
                  <Plain key={entry} className="nx-setting" aria-current={entry === current} onClick={() => go({ view: "settings", page: entry })}>
                    <span>
                      <b>{t(`next.set.pages.${entry}`)}</b>
                      {summaries[entry] && <small>{summaries[entry]}</small>}
                    </span>
                    <Glyph name="chevron-right" size={18} />
                  </Plain>
                ))}
              </section>
            ))}
          </div>
        </div>
      }
      right={
        <div className="nx-set-page" key={shown}>
          <header className="nx-pane-head nx-pane-head-stacked">
            <h2>{t(`next.set.pages.${shown}`)}</h2>
            <small>{t(`next.set.intro.${shown}`)}</small>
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
    case "objective":
    case "solar":
    case "battery":
      return <EssentialEditor kind={page} />;
    case "supply":
      return <SupplyEditor />;
    case "home":
      return <HomePage />;
    case "rules":
      return <RulesPage />;
    case "add":
      return <AddEditor />;
    case "data":
      return <DataEditor />;
    case "notifications":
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
      return (
        <div className="nx-former">
          <BetaCards />
          <Glossary />
        </div>
      );
  }
}

function LinkRow({ kind, name, help, onClick }: { kind?: string | null; name: string; help?: string; onClick: () => void }) {
  return (
    <li>
      <Plain onClick={onClick}>
        {kind !== undefined && <DeviceGlyph kind={kind} size={26} />}
        <span>
          <b>{name}</b>
          {help && <small>{help}</small>}
        </span>
        <Glyph name="chevron-right" size={18} />
      </Plain>
    </li>
  );
}

function HomePage() {
  const { t } = useI18n();
  const house = useHouse();
  const { go } = usePanel();
  if (!house.ready) return <Message title={t("next.loading")} />;
  return (
    <ul className="nx-list">
      {house.solar ? (
        <LinkRow kind="SolarInstallation" name={t("next.set.pages.solar")} help={t("next.set.intro.solar")} onClick={() => go({ view: "settings", page: "solar" })} />
      ) : (
        <LinkRow kind="SolarInstallation" name={t("next.set.add_solar")} help={t("next.set.add_solar_help")} onClick={() => go({ view: "settings", page: "add" })} />
      )}
      {house.battery ? (
        <LinkRow kind="Battery" name={t("next.set.pages.battery")} help={t("next.set.intro.battery")} onClick={() => go({ view: "settings", page: "battery" })} />
      ) : (
        <LinkRow kind="Battery" name={t("next.set.add_battery")} help={t("next.set.add_battery_help")} onClick={() => go({ view: "settings", page: "add" })} />
      )}
      <LinkRow kind="GridConnection" name={t("next.set.pages.supply")} help={t("next.set.intro.supply")} onClick={() => go({ view: "settings", page: "supply" })} />
    </ul>
  );
}

function RulesPage() {
  const { t } = useI18n();
  const house = useHouse();
  const { go } = usePanel();
  const found = groups(house);
  return (
    <>
      <ul className="nx-list">
        {[...found.placed, ...found.installation, ...found.followed].map((device) => (
          <LinkRow
            key={device.key}
            kind={kindOf(house, device.key)}
            name={device.name}
            help={t(found.placed.includes(device) ? "next.set.placed" : found.installation.includes(device) ? "next.installation" : "next.followed")}
            onClick={() => go({ view: "devices", device: device.key, tab: "settings" })}
          />
        ))}
      </ul>
      <ImportRules />
    </>
  );
}

function AssistantPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<"voice" | "chat">("voice");
  return (
    <>
      <Tabs
        label={t("next.set.pages.assistant")}
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "voice", label: t("next.nav.settings") },
          { key: "chat", label: t("next.set.ask") },
        ]}
      />
      <div className="nx-tab-body nx-former">{tab === "voice" ? <SettingsScreen page="voice" /> : <AssistantScreen />}</div>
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
  const [tab, setTab] = useState<"templates" | "graph" | "library">("templates");
  const [version, setVersion] = useState(0);
  return (
    <>
      <Tabs
        label={t("next.set.pages.tools")}
        value={tab}
        onChange={setTab}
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
