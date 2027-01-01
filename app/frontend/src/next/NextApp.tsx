// Nouveau design (« Synthèse ») : mêmes API et mêmes réglages que l'ancien (App.tsx), choisi dans
// Réglages › Affichage. Barre du haut sur ordinateur, barre du bas sur téléphone, deux volets.

import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";

import "./next.css";

import type { Health } from "../nav/about";
import { returnedFromHomeAssistant } from "../connection/address";
import { reveal } from "../common/reveal";
import { useI18n } from "../i18n/I18nProvider";
import type { Configuration } from "../home/configuration";
import type { HomeModel } from "../home/types";
import News from "../news/News";
import { problemsText, toLookAt, useStatus } from "../nav/status";
import { UpdateContext, useUpdate } from "../nav/updates";
import { CardsContext } from "../ui/cards";
import StartNotice from "../plan/StartNotice";
import StartScreen, { type Setup } from "../start/StartScreen";
import { FocusContext, screenOf, type Focus } from "./assistant/context";
import { AssistantProvider, useAssistantState } from "./assistant/useAssistant";
import { useApi, useTodayView, type DeviceSummary } from "./data";
import { DevicesScreen } from "./Devices";
import { FollowScreen } from "./Follow";
import { useFreshness } from "./freshness";
import { HouseContext, type House } from "./home";
import { BrandMark, Glyph, Opening, type Glyph as GlyphName } from "./icons";
import { samePage, useLeave } from "./leave";
import { PanelContext, type Panel, type PanelState } from "./panel";
import { DayScreen, NowScreen, WeekScreen } from "./Planning";
import { ReportScreen } from "./Report";
import { dayOfRoute, hashOf, resolveNext, useNextRoute, type NextRoute } from "./routes";
import { SettingsScreenNext } from "./Settings";
import { ShellContext, type Shell } from "./shell";
import Sync from "./Sync";
import { checkText, toCheck } from "./toCheck";
import { useTypesProposed } from "./TypeProposals";
import { Count, Plain } from "./ui";
import { useSuggested } from "./unmetered";

const AssistantPanel = lazy(() => import("./assistant/AssistantPanel"));

type Section = "planning" | "report" | "devices" | "follow" | "settings";

const SECTION: Record<NextRoute["view"], Section> = {
  now: "planning",
  day: "planning",
  week: "planning",
  report: "report",
  devices: "devices",
  follow: "follow",
  settings: "settings",
};

function useHouseReads(): House {
  const home = useApi<HomeModel>("api/home", 0);
  const configuration = useApi<Configuration>("api/configuration", 0);
  const [reloadHome, reloadConfiguration] = [home.reload, configuration.reload];
  const reload = useCallback(() => {
    reloadHome();
    reloadConfiguration();
  }, [reloadHome, reloadConfiguration]);
  return useMemo(() => {
    const devices = home.data?.devices ?? [];
    const ready = home.data !== undefined && configuration.data !== undefined;
    return {
      ready,
      devices,
      configuration: configuration.data ?? null,
      supply: home.data?.supply,
      meterSumsPhases: home.data?.meter_sums_phases,
      solar: !ready || devices.some((device) => device.kind === "SolarInstallation"),
      battery: !ready || devices.some((device) => device.kind === "Battery"),
      reload,
    };
  }, [home.data, configuration.data, reload]);
}

/** Les réglages d'une installation solaire sont avec ceux de la maison, d'où qu'on les demande. */
const placed = (route: NextRoute, house: House): NextRoute =>
  route.view === "devices" && route.tab === "settings" && house.devices.some((item) => item.key === route.device && item.kind === "SolarInstallation")
    ? { view: "settings", page: "solar" }
    : route;

export default function NextApp() {
  const { language, t } = useI18n();
  // Retour de Home Assistant après « Se connecter avec Home Assistant » : la page de connexion.
  const [returned] = useState(() => returnedFromHomeAssistant());
  const { leave, dialog } = useLeave();
  const [asked, setRoute] = useNextRoute(returned ? { view: "settings", page: "connection" } : { view: "now" }, leave, samePage);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const house = useHouseReads();
  const route = placed(asked, house);
  const health = useApi<Health>("api/health", 60_000).data;
  const setup = useApi<Setup>("api/setup", 60_000);
  const update = useUpdate(health?.version ?? null);
  const status = useStatus();
  const { today, ...view } = useTodayView();
  // Vue gardée d'une lecture d'avant : l'en-tête ne la dit pas à jour.
  const freshness = useFreshness(view.data !== undefined && view.error !== null);
  const devices = useApi<DeviceSummary[]>("api/history/devices?days=30", 5 * 60_000);

  // Une adresse changée (lien, retour du navigateur) referme le panneau ouvert sur l'écran d'avant.
  const place = hashOf(route);
  const [shownPlace, setShownPlace] = useState(place);
  if (shownPlace !== place) {
    setShownPlace(place);
    setPanel(null);
  }

  const go = useCallback(
    (next: NextRoute) => {
      if (hashOf(next) === window.location.hash) setPanel(null);
      setRoute(next);
    },
    [setRoute],
  );
  // Un panneau prend la place du volet de droite, et de son formulaire. Le refermer ne perd rien.
  const open = useCallback((next: Panel | null) => (next ? leave(() => setPanel(next)) : setPanel(null)), [leave]);
  const navigate = useCallback(
    (target: string) => {
      const found = resolveNext(target);
      if (!found) return;
      go(found.route);
      setAnchor(found.anchor);
    },
    [go],
  );
  // La section visée n'existe qu'une fois ses données lues : quelques essais, comme App.tsx.
  useEffect(() => {
    if (!anchor) return;
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      if (reveal(anchor) || tries > 20) {
        window.clearInterval(timer);
        setAnchor(null);
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [anchor]);

  const panelState = useMemo<PanelState>(() => ({ panel, open, go, navigate, leave }), [panel, open, go, navigate, leave]);
  const shell: Shell = {
    today,
    shownDay: dayOfRoute(route),
    view: view.data,
    viewError: view.error,
    viewLoading: view.loading,
    reloadView: view.reload,
    devices,
    freshness,
    status,
    readOnly: health?.read_only ?? false,
  };
  const [focus, setFocus] = useState<Focus | null>(null); // cycle affiché dans une fiche
  const assistant = useAssistantState(screenOf(route, panel, focus, today, house, language, t), shell.readOnly);
  // Changer d'écran depuis le plein écran ramène l'Assistant au volet : l'écran demandé se voit, et
  // la conversation reste ouverte à côté.
  const { large, setLarge } = assistant;
  const [largePlace, setLargePlace] = useState(place);
  if (largePlace !== place) {
    setLargePlace(place);
    if (large) setLarge(false);
  }
  const section = SECTION[route.view];
  const starting = setup.data?.ready === false && section !== "settings" && section !== "devices";
  useEffect(() => {
    document.title = `${t(`next.nav.${section}`)} · ${t("app.title")}`;
  }, [section, t]);

  const problems = toLookAt(status);
  // La somme des pastilles des onglets d'Appareils, dans la couleur de la plus grave.
  const unusual = devices.data?.filter(toCheck).length ?? 0;
  const suggested = useSuggested();
  // Les types proposés n'attendent rien : un appareil à vérifier passe devant, seul.
  const types = useTypesProposed();
  const typed = unusual > 0 ? 0 : types.count;
  const waiting = [unusual > 0 && checkText(unusual, t), suggested && t("next.unmetered.waiting"), typed > 0 && types.text].filter(Boolean).join(", ");
  const links: { section: Section; icon: GlyphName; route: NextRoute }[] = [
    { section: "planning", icon: "calendar", route: { view: "now" } },
    { section: "report", icon: "report", route: { view: "report", period: "day", start: null } },
    { section: "devices", icon: "devices", route: { view: "devices", device: null, tab: null } },
    { section: "follow", icon: "trend", route: { view: "follow", period: "day", start: null } },
    { section: "settings", icon: "sliders", route: { view: "settings", page: null } },
  ];
  const running = panel?.kind === "run";

  return (
    <UpdateContext.Provider value={update}>
      <HouseContext.Provider value={house}>
        <ShellContext.Provider value={shell}>
          <PanelContext.Provider value={panelState}>
            <CardsContext.Provider value={true}>
            <AssistantProvider value={assistant}>
            <FocusContext.Provider value={setFocus}>
            <div className="nx">
              <header className="nx-top">
                <span className="nx-brand">
                  <BrandMark />
                  {t("app.title")}
                </span>
                <nav aria-label={t("nav.main")}>
                  {links.map((link) => (
                    <a
                      key={link.section}
                      data-section={link.section}
                      href={hashOf(link.route)}
                      aria-current={section === link.section && !running ? "page" : undefined}
                      onClick={() => setPanel(null)}
                    >
                      <Glyph name={link.icon} size={22} />
                      <NavName section={link.section} />
                      {link.section === "devices" && <Count value={unusual + (suggested ? 1 : 0) + typed} title={waiting} level={unusual > 0 ? "alert" : undefined} />}
                      {link.section === "settings" && problems.length > 0 && (
                        <b data-level={status?.level} title={problemsText(problems, t)}>{problems.length}</b>
                      )}
                    </a>
                  ))}
                  <Plain className="nx-run-button" aria-pressed={running} onClick={() => open(running ? null : { kind: "run" })}>
                    <Glyph name="run" size={20} />
                    <span>{t("next.nav.run")}</span>
                  </Plain>
                  <Plain className="nx-ask-button" aria-expanded={assistant.open} onClick={() => assistant.setOpen(!assistant.open)}>
                    <Glyph name="sparkles" size={22} />
                    <span>{t("next.ask.name")}</span>
                  </Plain>
                </nav>
                <Sync />
              </header>
              <main className="nx-main">
                {!starting && (
                  <div className="nx-phone-bar">
                    <Sync phone />
                    <Plain className="nx-phone-ask" aria-expanded={assistant.open} onClick={() => assistant.setOpen(true)}>
                      <Glyph name="sparkles" size={20} />
                      {t("next.ask.name")}
                    </Plain>
                  </div>
                )}
                {starting ? (
                  <div className="nx-start-screen nx-former">
                    <StartScreen onNavigate={navigate} />
                  </div>
                ) : setup.data === undefined && setup.loading ? (
                  <Opening>{t("next.loading")}</Opening>
                ) : (
                  <Screen route={route} health={health} returned={returned} />
                )}
              </main>
              {assistant.open && (
                <Suspense fallback={null}>
                  <AssistantPanel />
                </Suspense>
              )}
              {health && <News health={health} onAll={() => navigate("#/settings/news")} />}
              <StartNotice />
              {dialog}
            </div>
            </FocusContext.Provider>
            </AssistantProvider>
            </CardsContext.Provider>
          </PanelContext.Provider>
        </ShellContext.Provider>
      </HouseContext.Provider>
    </UpdateContext.Provider>
  );
}

/** Nom d'un bouton ; son nom court sur téléphone, dans les langues où six noms ne tiennent pas. */
function NavName({ section }: { section: Section }) {
  const { t } = useI18n();
  const name = t(`next.nav.${section}`);
  const short = section === "planning" ? t("next.nav.planning_short") : name;
  if (short === name) return <span>{name}</span>;
  return (
    <span>
      <span className="nx-nav-long">{name}</span>
      <span className="nx-nav-short" aria-hidden="true">
        {short}
      </span>
    </span>
  );
}

function Screen({ route, health, returned }: { route: NextRoute; health: Health | undefined; returned: string | null }) {
  switch (route.view) {
    case "now":
      return <NowScreen />;
    case "day":
      return <DayScreen date={route.date} />;
    case "week":
      return <WeekScreen />;
    case "report":
      return <ReportScreen period={route.period} start={route.start} />;
    case "follow":
      return <FollowScreen key={route.period} period={route.period} start={route.start} />;
    case "devices":
      return <DevicesScreen device={route.device} tab={route.tab} at={route.at} />;
    case "settings":
      return <SettingsScreenNext page={route.page} health={health} returned={returned} />;
  }
}
