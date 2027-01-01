import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setHomeTimeZone } from "../i18n/homeTime";
import { I18nProvider } from "../i18n/I18nProvider";
import { canSave, hasUnsaved } from "../ui/unsaved";
import type { NotificationSettings } from "./NotificationSettings";
import SettingsScreen, { type PlanningSettings, type SettingsChoices, type SettingsPage } from "./SettingsScreen";

const SETTINGS: PlanningSettings = {
  objective: "cost",
  todo_entity: null,
  forecast_entities: [],
  scheduler_enabled: true,
  run_minute: 59,
  actual_refresh_minutes: 15,
  notify_service: null,
  notify_language: "fr",
};

const OFF = { enabled: false, service: null, quiet_hours: null };
const NOTIFICATIONS: NotificationSettings = {
  service: null,
  language: "fr",
  recommendation: { ...OFF, cadence: "every_run", daily_at: "07:00:00" },
  device_now: { ...OFF, announced: false },
  plan_gap: OFF,
  battery_full: OFF,
  forecast_drop: OFF,
  full_charge: { ...OFF, at: "18:00:00" },
  unusual_cycle: { ...OFF, long: false },
  resources: OFF,
  week: { ...OFF, weekdays: [6], at: "18:00:00" },
};

const CHOICES: SettingsChoices = {
  connected: true,
  todo_lists: [{ id: "todo.courses", name: "Courses" }],
  notify_services: [{ id: "notify.mobile_app_phone", name: null }],
  forecast_entities: [{ id: "sensor.helios_forecast", name: "Prévision" }],
  weather_entities: [{ id: "weather.maison", name: "Maison" }],
};

type Calls = { url: string; method: string; body: unknown }[];

// Conservation lue par la sous-page du calcul ; sans elle (404), la section ne s'affiche pas.
let retention: { hour_days: number | null; mode: "addon" | "standalone" } | null = null;

function mockApi(notify: Response | null = null, nextRunAt: string | null = null): Calls {
  const calls: Calls = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "api/settings/planning" && method === "PUT") return Response.json(JSON.parse(String(init?.body)));
    if (url === "api/settings/planning") return Response.json(SETTINGS);
    if (url === "api/settings/choices") return Response.json(CHOICES);
    if (url === "api/planning/status") return Response.json({ enabled: true, next_run_at: nextRunAt });
    if (retention && url === "api/settings/retention" && method === "PUT") return Response.json(JSON.parse(String(init?.body)));
    if (retention && url === "api/settings/retention") {
      return Response.json({ raw_days: 3, quarter_days: 35, hour_days: retention.hour_days });
    }
    if (retention && url === "api/settings/maintenance" && method === "PUT") return Response.json(JSON.parse(String(init?.body)));
    if (retention && url === "api/settings/maintenance") return Response.json({ at: "03:30:00" });
    if (retention && url === "api/maintenance") return Response.json({ next_run_at: "2026-10-18T01:30:00Z" });
    if (retention && url === "api/health") {
      return Response.json({ version: "1.0.0", mode: retention.mode, connections: { home_assistant: { state: "connected" } } });
    }
    if (url === "api/settings/notifications" && method === "PUT") return Response.json(JSON.parse(String(init?.body)));
    if (url === "api/settings/notifications") return Response.json(NOTIFICATIONS);
    if (url.startsWith("api/notifications/")) return notify ?? Response.json({ detail: "no_plan" }, { status: 409 });
    return new Response(null, { status: 404 });
  });
  return calls;
}

// Chaque sous-page des Réglages (lot 6b.6) ; les notifications par défaut.
function renderScreen(page: SettingsPage = "notifications") {
  render(
    <I18nProvider>
      <SettingsScreen page={page} />
    </I18nProvider>,
  );
}

describe("SettingsScreen", () => {
  beforeEach(() => {
    retention = null;
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setHomeTimeZone(undefined);
  });

  it("prochain calcul à l'heure de la maison, pas du navigateur", async () => {
    setHomeTimeZone("Pacific/Auckland"); // UTC+13 en octobre
    mockApi(null, "2026-10-20T00:00:00Z");
    renderScreen("calculation");

    expect(await screen.findByText(/Prochain calcul : 20\/10\/2026 13:00:00/)).toBeTruthy();
  });

  it("calcul automatique : propose les choix de HA et n'enregistre que ses réglages", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("calculation");

    await user.selectOptions(await screen.findByLabelText("Liste de tâches"), "todo.courses");
    // Entité météo de HA (issue 454), dans sa propre section.
    expect(screen.getByRole("heading", { name: "Météo" })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Entité météo"), "weather.maison");
    await user.click(screen.getByRole("switch", { name: "Prévision" }));
    expect(screen.getByText(/1 sur 1 utilisé/)).toBeTruthy();
    expect(screen.getByLabelText("À la minute")).toHaveValue("59");
    await user.click(screen.getByRole("switch", { name: "Recalculer le plan chaque heure" }));
    expect(screen.queryByLabelText("À la minute")).toBeNull();
    expect(screen.queryByLabelText("Appareil commun")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const planning = calls.find((call) => call.method === "PUT" && call.url === "api/settings/planning");
    expect(planning?.body).toEqual({
      ...SETTINGS,
      todo_entity: "todo.courses",
      weather_entity: "weather.maison",
      forecast_entities: ["sensor.helios_forecast"],
      scheduler_enabled: false,
    });
    expect(calls.some((call) => call.method === "PUT" && call.url === "api/settings/notifications")).toBe(false);
  });

  it("historique par heure : l'allonger s'enregistre sans confirmation", async () => {
    retention = { hour_days: 456, mode: "standalone" };
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("calculation");

    const select = await screen.findByLabelText("Historique par heure");
    expect(select).toHaveValue("456");
    await user.selectOptions(select, "2 ans");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/retention");
    expect(put?.body).toEqual({ raw_days: 3, quarter_days: 35, hour_days: 730 });
  });

  it("historique par heure : le raccourcir demande une confirmation", async () => {
    retention = { hour_days: null, mode: "standalone" };
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("calculation");
    const puts = () => calls.filter((call) => call.method === "PUT");

    await user.selectOptions(await screen.findByLabelText("Historique par heure"), "6 mois");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const dialog = screen.getByRole("dialog", { name: "Garder 6 mois d'historique ?" });
    expect(within(dialog).getByText(/supprimé de WattSlot cette nuit/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(puts()).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await user.click(screen.getByRole("button", { name: "Garder 6 mois" }));
    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    expect(puts().map((call) => call.url)).toEqual(["api/settings/planning", "api/settings/retention"]);
    expect(puts()[1].body).toEqual({ raw_days: 3, quarter_days: 35, hour_days: 183 });

    // La durée enregistrée fait référence : enregistrer de nouveau ne redemande rien.
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("règle la relecture des mesures et l'heure de la maintenance de nuit", async () => {
    // 02/12/2026 : la relecture n'était réglable que par l'API, l'heure de la maintenance pas
    // du tout (3 h 30 dans le code).
    retention = { hour_days: 456, mode: "addon" }; // réglable aussi en extension
    setHomeTimeZone("Europe/Paris");
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("calculation");

    const refresh = await screen.findByLabelText("Relire les mesures");
    expect(refresh).toHaveValue("15");
    expect(screen.getByRole("option", { name: "seulement au calcul" })).toBeTruthy();
    await user.selectOptions(refresh, "toutes les 5 min");
    const time = screen.getByLabelText("Maintenance de nuit");
    expect(time).toHaveValue("03:30");
    expect(screen.getByText(/Prochaine : 18\/10\/2026 03:30:00\./)).toBeTruthy();
    fireEvent.change(time, { target: { value: "02:45" } }); // champ d'heure : saisie d'un bloc
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const planning = calls.find((call) => call.method === "PUT" && call.url === "api/settings/planning");
    expect(planning?.body).toMatchObject({ actual_refresh_minutes: 5 });
    const schedule = calls.find((call) => call.method === "PUT" && call.url === "api/settings/maintenance");
    expect(schedule?.body).toEqual({ at: "02:45:00" });
  });

  it("historique par heure : en extension, se lit sans se régler", async () => {
    retention = { hour_days: 200, mode: "addon" };
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("calculation");

    expect(await screen.findByText("Se règle dans les options de l'extension, dans Home Assistant.")).toBeTruthy();
    expect(screen.getByText("200 jours")).toBeTruthy(); // durée hors liste : en jours
    expect(screen.queryByLabelText("Historique par heure")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    expect(calls.some((call) => call.method === "PUT" && call.url === "api/settings/retention")).toBe(false);
  });

  it("notifications : un nom tapé sans « Utiliser » compte comme une saisie à garder", async () => {
    const user = userEvent.setup();
    mockApi();
    renderScreen("notifications");

    await screen.findByLabelText("Appareil commun");
    const field = screen.getByPlaceholderText("notify.mobile_app_…");
    expect(hasUnsaved()).toBe(false);
    await user.type(field, "notify.salon");
    expect(hasUnsaved()).toBe(true);
    expect(canSave()).toBe(false); // rester ou quitter : rien à enregistrer tel quel
    await user.clear(field);
    expect(hasUnsaved()).toBe(false);
  });

  it("notifications : n'enregistre que leurs réglages", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("notifications");

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    expect(screen.queryByLabelText("Liste de tâches")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const notifications = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((notifications?.body as NotificationSettings).service).toBe("notify.mobile_app_phone");
    expect(calls.some((call) => call.method === "PUT" && call.url === "api/settings/planning")).toBe(false);
  });

  it("alertes des ressources : se coupent et s'enregistrent", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen("notifications");

    const alerts = await screen.findByRole("switch", { name: "Alertes des ressources" });
    await user.click(alerts);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const saved = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((saved?.body as NotificationSettings).resources.enabled).toBe(true); // OFF au départ
  });

  it("envoie aussi, au choix, le plan de demain la veille au soir", async () => {
    // 15/12/2026 : la recommandation de 7 h arrivait après un départ de nuit.
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    const recommendation = await screen.findByRole("group", { name: "Recommandation du jour" });
    await user.click(within(recommendation).getByLabelText("Recommandation du jour"));
    await user.click(within(recommendation).getByLabelText("Plan de demain la veille au soir"));
    const at = within(recommendation).getByLabelText("Heure du plan de demain") as HTMLInputElement;
    expect(at.value).toBe("21:00");
    expect(within(recommendation).getByText(/plan de demain à partir de 21:00/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).recommendation).toMatchObject({ enabled: true, evening_at: "21:00" });
  });

  it("règle chaque notification : activation, rythme, appareil, heures de silence", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    const recommendation = await screen.findByRole("group", { name: "Recommandation du jour" });
    await user.click(within(recommendation).getByLabelText("Recommandation du jour"));
    await user.selectOptions(within(recommendation).getByLabelText("Rythme"), "seulement quand le plan change");
    const gap = screen.getByRole("group", { name: "Écart au plan" });
    await user.click(within(gap).getByLabelText("Écart au plan"));
    await user.selectOptions(within(gap).getByLabelText("Appareil"), "notify.mobile_app_phone");
    await user.selectOptions(within(gap).getByLabelText("Silence"), "Horaires personnalisés");
    expect((within(gap).getByLabelText("de") as HTMLInputElement).value).toBe("22:00");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    const body = put?.body as NotificationSettings;
    expect(body.recommendation).toMatchObject({ enabled: true, cadence: "when_changed" });
    expect(body.plan_gap).toEqual({
      enabled: true,
      service: "notify.mobile_app_phone",
      quiet_hours: { start: "22:00", end: "07:00" },
      follows_sleep: false,
      own_hours: null,
    });
    expect(body.device_now.enabled).toBe(false); // rien d'activé sans le demander
  });

  it("résume les options d'une notification activée", async () => {
    const user = userEvent.setup();
    mockApi();
    renderScreen();

    const gap = await screen.findByRole("group", { name: "Écart au plan" });
    await user.click(within(gap).getByLabelText("Écart au plan"));
    expect(within(gap).getByText("L'appareil commun")).toBeTruthy();
    await user.selectOptions(within(gap).getByLabelText("Silence"), "Horaires personnalisés");
    expect(within(gap).getByText("L'appareil commun · silence de 22h à 7h")).toBeTruthy();
  });

  it("une fois par jour : l'heure se règle", async () => {
    const user = userEvent.setup();
    mockApi();
    renderScreen();

    const recommendation = await screen.findByRole("group", { name: "Recommandation du jour" });
    // Options d'une notification seulement une fois activée.
    expect(within(recommendation).queryByLabelText("Rythme")).toBeNull();
    await user.click(within(recommendation).getByLabelText("Recommandation du jour"));
    expect(within(recommendation).queryByLabelText("à partir de")).toBeNull();
    await user.selectOptions(within(recommendation).getByLabelText("Rythme"), "une fois par jour");
    expect((within(recommendation).getByLabelText("à partir de") as HTMLInputElement).value).toBe("07:00");
  });

  it("planning de la semaine : jours d'envoi, heure, résumé et essai sans plan", async () => {
    const user = userEvent.setup();
    const calls = mockApi(Response.json({ detail: "no_week" }, { status: 409 }));
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const week = screen.getByRole("group", { name: "Planning de la semaine" });
    await user.click(within(week).getByLabelText("Planning de la semaine"));
    expect(within(week).getByText("Dim. à partir de 18:00 · l'appareil commun")).toBeTruthy();
    // Au moins un jour : le seul coché ne se décoche pas.
    expect((within(week).getByLabelText("dim.") as HTMLInputElement).disabled).toBe(true);
    await user.click(within(week).getByLabelText("lun."));
    expect((within(week).getByLabelText("dim.") as HTMLInputElement).disabled).toBe(false);
    const at = within(week).getByLabelText("à partir de");
    fireEvent.change(at, { target: { value: "07:30" } });
    expect(within(week).getByText("Lun., dim. à partir de 07:30 · l'appareil commun")).toBeTruthy();

    await user.click(within(week).getByRole("button", { name: "Envoyer un essai : Planning de la semaine" }));
    expect(await within(week).findByText(/Pas encore de plan de la semaine/)).toBeTruthy();
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).week).toMatchObject({ enabled: true, weekdays: [0, 6], at: "07:30" });
    expect(calls.some((call) => call.url === "api/notifications/week/test")).toBe(true);
  });

  it("cycle inhabituel : les cycles trop longs seulement sur demande", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const cycle = screen.getByRole("group", { name: "Cycle inhabituel" });
    await user.click(within(cycle).getByLabelText("Cycle inhabituel"));
    const long = within(cycle).getByLabelText("Prévenir aussi des cycles trop longs");
    expect(long.getAttribute("aria-checked")).toBe("false");
    expect(within(cycle).queryByText(/ou a tourné trop longtemps/)).toBeNull();
    await user.click(long);
    expect(within(cycle).getByText(/ou a tourné trop longtemps/)).toBeTruthy();
    expect(within(cycle).getByText("Puissance et cycles trop longs · l'appareil commun")).toBeTruthy();

    await user.click(within(cycle).getByRole("button", { name: "Envoyer un essai : Cycle inhabituel" }));
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).unusual_cycle).toMatchObject({ enabled: true, long: true });
  });

  it("« Lancez X » : les appareils sans capteur seulement sur demande", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const launch = screen.getByRole("group", { name: "« Lancez X à 14h00 »" });
    await user.click(within(launch).getByLabelText("« Lancez X à 14h00 »"));
    const option = within(launch).getByLabelText("Prévenir aussi pour les appareils sans capteur");
    expect(option.getAttribute("aria-checked")).toBe("false");
    expect(within(launch).queryByText(/· avec les appareils sans capteur/)).toBeNull();
    await user.click(option);
    expect(within(launch).getByText(/· avec les appareils sans capteur · l'appareil commun/)).toBeTruthy();

    await user.click(within(launch).getByRole("button", { name: "Envoyer un essai : « Lancez X à 14h00 »" }));
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).device_now).toMatchObject({ enabled: true, announced: true });
  });

  it("charge complète de la batterie : heure d'envoi la veille et résumé (issue 462)", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const charge = screen.getByRole("group", { name: "Charge complète de la batterie" });
    await user.click(within(charge).getByLabelText("Charge complète de la batterie"));
    expect(within(charge).getByText("À partir de 18:00 · l'appareil commun")).toBeTruthy();
    fireEvent.change(within(charge).getByLabelText("à partir de"), { target: { value: "20:00" } });
    expect(within(charge).getByText("À partir de 20:00 · l'appareil commun")).toBeTruthy();

    await user.click(within(charge).getByRole("button", { name: "Envoyer un essai : Charge complète de la batterie" }));
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).full_charge).toMatchObject({ enabled: true, at: "20:00" });
    expect(calls.some((call) => call.url === "api/notifications/full_charge/test")).toBe(true);
  });

  it("accepte un service saisi à la main et dit pourquoi l'essai échoue", async () => {
    const user = userEvent.setup();
    const calls = mockApi();
    renderScreen();

    const recommendation = await screen.findByRole("group", { name: "Recommandation du jour" });
    await user.click(within(recommendation).getByLabelText("Recommandation du jour"));
    const test = screen.getByRole("button", { name: "Envoyer un essai : Recommandation du jour" });
    expect((test as HTMLButtonElement).disabled).toBe(true);
    const other = screen.getByLabelText("Autre service de notification ou script");
    // Ni service notify ni script : refusé.
    await user.type(other, "light.salon");
    expect((screen.getByRole("button", { name: "Utiliser" }) as HTMLButtonElement).disabled).toBe(true);
    await user.clear(other);
    await user.type(other, "notify.tablette");
    await user.click(screen.getByRole("button", { name: "Utiliser" }));
    expect((screen.getByLabelText("Appareil commun") as HTMLSelectElement).value).toBe("notify.tablette");

    await user.click(test);

    expect(await screen.findByText(/Pas encore de plan du jour/)).toBeTruthy();
    const put = calls.find((call) => call.method === "PUT" && call.url === "api/settings/notifications");
    expect((put?.body as NotificationSettings).service).toBe("notify.tablette");
    expect(calls.some((call) => call.url === "api/notifications/recommendation/test")).toBe(true);
  });

  it("accepte un script de Home Assistant saisi à la main", async () => {
    // Issue 444 : notifications centralisées dans un script.
    const user = userEvent.setup();
    mockApi();
    renderScreen();

    await user.type(await screen.findByLabelText("Autre service de notification ou script"), "script.notifier");
    await user.click(screen.getByRole("button", { name: "Utiliser" }));

    expect((screen.getByLabelText("Appareil commun") as HTMLSelectElement).value).toBe("script.notifier");
  });

  it("montre le message envoyé en essai, pour chaque notification", async () => {
    const user = userEvent.setup();
    const calls = mockApi(Response.json({ service: "notify.mobile_app_phone", message: "[Essai] Lancez Lave-linge maintenant." }));
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const deviceNow = screen.getByRole("group", { name: "« Lancez X à 14h00 »" });
    await user.click(within(deviceNow).getByLabelText("« Lancez X à 14h00 »"));
    await user.click(screen.getByRole("button", { name: "Envoyer un essai : « Lancez X à 14h00 »" }));

    expect(await screen.findByText("Essai envoyé : « [Essai] Lancez Lave-linge maintenant. »")).toBeTruthy();
    expect(calls.some((call) => call.url === "api/notifications/device_now/test")).toBe(true);
  });

  it("règle l'avance de « Lancez X » et un rappel plus fréquent qu'elle (18/12/2026)", async () => {
    const user = userEvent.setup();
    mockApi();
    renderScreen();

    await user.selectOptions(await screen.findByLabelText("Appareil commun"), "notify.mobile_app_phone");
    const deviceNow = screen.getByRole("group", { name: "« Lancez X à 14h00 »" });
    await user.click(within(deviceNow).getByLabelText("« Lancez X à 14h00 »"));
    const lead = screen.getByLabelText("Prévenir") as HTMLSelectElement;
    expect(lead.value).toBe("15"); // par défaut
    expect(screen.getByText(/15 min avant · l'appareil commun/)).toBeTruthy();

    await user.selectOptions(lead, "30");
    const repeat = screen.getByLabelText("Rappeler") as HTMLSelectElement;
    // Seuls les rappels plus fréquents que l'avance : 5, 10, 15 et 20 min.
    expect([...repeat.options].map((option) => option.textContent)).toEqual([
      "jamais",
      "toutes les 5 min",
      "toutes les 10 min",
      "toutes les 15 min",
      "toutes les 20 min",
    ]);
    await user.selectOptions(repeat, "20");
    expect(screen.getByText(/30 min avant · rappel toutes les 20 min/)).toBeTruthy();
    // Une avance plus courte que le rappel le retire.
    await user.selectOptions(lead, "15");
    expect((screen.getByLabelText("Rappeler") as HTMLSelectElement).value).toBe("");
    // À l'heure du départ : rien à rappeler.
    await user.selectOptions(lead, "0");
    expect(screen.queryByLabelText("Rappeler")).toBeNull();
  });
});
