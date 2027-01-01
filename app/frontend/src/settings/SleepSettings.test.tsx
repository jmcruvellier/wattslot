import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { readHouseSleeps } from "./houseSleeps";
import type { NotificationSettings, SleepHours } from "./NotificationSettings";
import SettingsScreen, { type SettingsPage } from "./SettingsScreen";

const OFF = { enabled: false, service: null, quiet_hours: null, follows_sleep: false, own_hours: null };
const NIGHT = { start: "22:00:00", end: "07:00:00" };
const OWN = { start: "23:00:00", end: "06:00:00" };
const NOTIFICATIONS: NotificationSettings = {
  service: "notify.phone",
  language: "fr",
  recommendation: { ...OFF, enabled: true, cadence: "when_changed", daily_at: "07:00:00" },
  device_now: { ...OFF, enabled: true },
  plan_gap: { ...OFF, enabled: true, quiet_hours: OWN },
  battery_full: OFF,
  forecast_drop: OFF,
  unusual_cycle: { ...OFF, enabled: true },
  resources: { ...OFF, enabled: true },
  week: { ...OFF, weekdays: [6], at: "18:00:00" },
};
const NEVER: SleepHours = { ...NIGHT, enabled: false, configured: false };

let sleep: SleepHours;
let notifications: NotificationSettings;
let puts: { url: string; body: unknown }[];

function renderPage(page: SettingsPage = "sleep") {
  render(
    <I18nProvider>
      <SettingsScreen page={page} />
    </I18nProvider>,
  );
}

const isOn = (name: string) => screen.getByRole("switch", { name }).getAttribute("aria-checked") === "true";

describe("SleepSettings", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    sleep = NEVER;
    notifications = NOTIFICATIONS;
    puts = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        puts.push({ url, body });
        return Response.json(url === "api/settings/sleep" ? { ...body.sleep, configured: true } : body);
      }
      if (url === "api/settings/sleep") return Response.json(sleep);
      if (url === "api/settings/notifications") return Response.json(notifications);
      if (url === "api/settings/planning") return Response.json({ forecast_entities: [] });
      if (url === "api/settings/choices") return Response.json({ connected: true, todo_lists: [], notify_services: [], forecast_entities: [] });
      return new Response(null, { status: 404 });
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("propose des messages à la première activation, sans rien enregistrer", async () => {
    const user = userEvent.setup();
    renderPage();
    const main = await screen.findByRole("switch", { name: "Utiliser des heures de sommeil" });
    expect(screen.queryByText("Silence des notifications")).toBeNull();

    await user.click(main);
    expect(isOn("Recommandation du jour")).toBe(true);
    expect(isOn("Cycle inhabituel")).toBe(true);
    expect(isOn("« Lancez X à 14h00 »")).toBe(false);
    expect(isOn("Alertes des ressources")).toBe(false);
    expect(isOn("Écart au plan")).toBe(false); // a déjà ses heures
    expect(screen.getByText("Horaires personnalisés, de 23h à 6h")).toBeTruthy();
    expect(screen.getAllByText("Désactivée").length).toBeGreaterThan(0);
    expect(puts).toEqual([]);

    await user.click(screen.getByRole("switch", { name: "Écart au plan" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    expect(puts).toEqual([
      {
        url: "api/settings/sleep",
        body: { sleep: { ...NEVER, enabled: true }, follows: { recommendation: true, week: true, plan_gap: true, battery_full: true, forecast_drop: true, unusual_cycle: true } },
      },
    ]);
  });

  it("éteint la lumière de la maison par défaut ; refusée, sur cet appareil seulement et une fois enregistré", async () => {
    const user = userEvent.setup();
    sleep = { ...NIGHT, enabled: true, configured: true };
    renderPage();
    await user.click(await screen.findByRole("switch", { name: "Éteindre la lumière de la maison" }));
    expect(readHouseSleeps()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByText("Réglages enregistrés.")).toBeTruthy();
    expect(readHouseSleeps()).toBe(false);
    expect(JSON.stringify(puts[0]?.body)).not.toContain("dark"); // rien pour les autres appareils
  });

  it("ne propose plus rien ensuite : le choix enregistré reste", async () => {
    const user = userEvent.setup();
    sleep = { ...NEVER, configured: true };
    notifications = { ...NOTIFICATIONS, resources: { ...NOTIFICATIONS.resources, follows_sleep: true } };
    renderPage();
    await user.click(await screen.findByRole("switch", { name: "Utiliser des heures de sommeil" }));
    expect(isOn("Alertes des ressources")).toBe(true);
    expect(isOn("Recommandation du jour")).toBe(false);
  });

  it("refuse deux heures identiques", async () => {
    const user = userEvent.setup();
    sleep = { ...NIGHT, enabled: true, configured: true };
    renderPage();
    fireEvent.change(await screen.findByLabelText("de"), { target: { value: "07:00" } });
    expect(screen.getByRole("alert").textContent).toBe("Choisissez deux heures différentes.");
    expect((screen.getByRole("button", { name: "Enregistrer" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("switch", { name: "Utiliser des heures de sommeil" }));
    expect(screen.queryByRole("alert")).toBeNull();
    // Coupées : les dernières heures valables partent, pas celles que le serveur refuse.
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(puts[0]?.body).toMatchObject({ sleep: { ...NIGHT, enabled: false }, follows: {} });
  });

  it("coupées puis rallumées avant d'enregistrer : les choix restent, et rien ne part coupé", async () => {
    const user = userEvent.setup();
    renderPage();
    const main = await screen.findByRole("switch", { name: "Utiliser des heures de sommeil" });
    await user.click(main);
    await user.click(screen.getByRole("switch", { name: "Alertes des ressources" }));
    await user.click(main);
    expect(screen.queryByText("Modifications non enregistrées")).toBeNull();
    await user.click(main);
    expect(isOn("Alertes des ressources")).toBe(true);
  });

  it("se choisit aussi depuis une notification, qui garde ses propres heures", async () => {
    const user = userEvent.setup();
    sleep = { ...NIGHT, enabled: true, configured: true };
    renderPage("notifications");
    const gap = await screen.findByRole("group", { name: "Écart au plan" });
    const choice = within(gap).getByLabelText("Silence");
    await user.selectOptions(choice, "Heures de sommeil (22h – 7h)");
    expect(within(gap).getByText("L'appareil commun · heures de sommeil (22h – 7h)")).toBeTruthy();
    expect(within(gap).queryByLabelText("de")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(puts[0]?.body).toMatchObject({ plan_gap: { follows_sleep: true, own_hours: OWN } });

    await user.selectOptions(choice, "Horaires personnalisés");
    expect((within(gap).getByLabelText("de") as HTMLInputElement).value).toBe("23:00");
  });

  it("jamais activées, elles ne sont pas proposées dans une notification", async () => {
    renderPage("notifications");
    const gap = await screen.findByRole("group", { name: "Écart au plan" });
    expect(within(gap).queryByRole("option", { name: /Heures de sommeil/ })).toBeNull();
  });
});
