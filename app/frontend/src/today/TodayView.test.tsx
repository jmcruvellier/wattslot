// Écran Aujourd'hui (lot 6b.3) : le moment, la prochaine action et ses boutons, la batterie, le
// soleil ; sans mesures, la recommandation du jour.

import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { RUN_EVENT, TAB_KEY } from "../plan/planView";
import { TODAY } from "../plan/testViews";
import type { DayView, NextAction, Now } from "../plan/types";
import { forgetStarts } from "../plan/declared";
import StartNotice from "../plan/StartNotice";
import TodayView from "./TodayView";

const NOW: Now = {
  since: "2026-10-17T10:00:00Z",
  until: "2026-10-17T10:15:00Z",
  production_w: 1800,
  consumption_w: 2200,
  battery_w: -200,
  grid_w: 200,
  soc_percent: 64,
  off_peak: false,
  sentence: "Le soleil couvre 82 % de la maison",
};

const ACTION: NextAction = {
  device: "Lave-linge",
  start_min: 780,
  end_min: 900,
  explanation: "Au plus fort du soleil.",
  reminder: false,
  can_remind: true,
};

// Pilotage de la batterie (issue 462, lot 5) : sans script par défaut.
let control: { script: string | null; programmed: object | null } = { script: null, programmed: null };

function mockApi(view: DayView | null, features: object | null = null) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === "api/battery-control") return Response.json(control);
    if (url === "api/battery-control/program" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { kind: string; day: string };
      const option = view?.full_charge?.options?.find((found) => found.kind === body.kind && found.day === body.day);
      control = { ...control, programmed: { option, script: control.script, state: "scheduled" } };
      return Response.json(control.programmed, { status: 201 });
    }
    if (url === "api/battery-control/program" && init?.method === "DELETE") {
      control = { ...control, programmed: null };
      return new Response(null, { status: 204 });
    }
    if (url === "api/home/features" && features) return Response.json(features);
    if (url.startsWith("api/views/today")) {
      return view === null ? new Response(null, { status: 404 }) : Response.json(view);
    }
    if (url === "api/reminders" && init?.method === "POST") {
      return Response.json({ device: "Lave-linge", day: "2026-10-17" }, { status: 201 });
    }
    if (url === "api/planning/choices" && init?.method === "POST") {
      return Response.json(JSON.parse(String(init?.body)), { status: 201 });
    }
    if (url.startsWith("api/planning/choices/") && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url === "api/planning/cancelled" && init?.method === "POST") {
      return Response.json(JSON.parse(String(init?.body)), { status: 201 });
    }
    if (url.startsWith("api/planning/cancelled/") && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url === "api/planning/run" && init?.method === "POST") {
      return Response.json({}, { status: 200 });
    }
    return new Response(null, { status: 404 });
  });
}

function renderView() {
  return render(
    <I18nProvider>
      <StartNotice />
      <TodayView />
    </I18nProvider>,
  );
}

describe("TodayView", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    forgetStarts();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("résume le moment en quatre tuiles, la phrase pour les lecteurs d'écran", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: ACTION });
    renderView();
    const card = (await screen.findByRole("heading", { name: "En ce moment" })).closest("section");
    const now = within(card as HTMLElement);
    expect(now.getByText("1,8 kW")).toBeInTheDocument();
    expect(now.getByText("2,2 kW")).toBeInTheDocument();
    // Le niveau en grand, le mouvement dessous (une ligne se coupait dans une tuile étroite).
    expect(now.getByText("64 %")).toBeInTheDocument();
    expect(now.getByText("fournit 200 W")).toBeInTheDocument();
    // Le libellé dit le sens de l'échange avec le réseau, la valeur la puissance.
    expect(now.getByText("Achat").nextElementSibling).toHaveTextContent("200 W");
    expect(now.getByText("Le soleil couvre 82 % de la maison")).toHaveClass("visually-hidden");
  });

  it("affiche les puissances sous 1 kW en watts", async () => {
    mockApi({ ...TODAY, now: { ...NOW, production_w: 48, consumption_w: 0, battery_w: 288.4, grid_w: -999.6 }, next_action: ACTION });
    renderView();
    const card = (await screen.findByRole("heading", { name: "En ce moment" })).closest("section");
    const now = within(card as HTMLElement);
    expect(now.getByText("48 W")).toBeInTheDocument();
    expect(now.getByText("0 W")).toBeInTheDocument();
    expect(now.getByText("64 %")).toBeInTheDocument();
    expect(now.getByText("charge 288 W")).toBeInTheDocument();
    expect(now.getByText(/1,0 kW/)).toBeInTheDocument();
  });

  it("sans mesures du moment, pas de carte « En ce moment » ni de texte du plan", async () => {
    // Le texte entier du plan redisait la prochaine action, la frise et le bilan : il reste dans
    // Planning (« Pourquoi ce plan »).
    mockApi({ ...TODAY, now: null, next_action: ACTION, recommendation: "Lancez le lave-linge à 13 h." });
    renderView();
    expect(await screen.findByRole("heading", { name: "Lancez Lave-linge" })).toBeInTheDocument();
    expect(screen.queryByText("En ce moment")).not.toBeInTheDocument();
    expect(screen.queryByText("Lancez le lave-linge à 13 h.")).not.toBeInTheDocument();
  });

  it("sans phrase du serveur, « En ce moment » garde les tuiles mesurées", async () => {
    // 23/11/2026, 0 h 30 : le réseau pas encore mesuré sur le quart d'heure, donc ni phrase ni
    // puissance de la maison ; le panneau disparaissait, alors que la batterie est connue.
    const now = { ...NOW, sentence: null, production_w: 0, consumption_w: 0, grid_w: null, battery_w: null };
    mockApi({ ...TODAY, now, next_action: ACTION });
    renderView();
    const card = (await screen.findByRole("heading", { name: "En ce moment" })).closest("section") as HTMLElement;
    expect(within(card).getByText("Panneaux")).toBeInTheDocument();
    expect(within(card).getByText("Batterie").nextElementSibling).toHaveTextContent("64 %");
    expect(within(card).queryByText("Maison")).toBeNull(); // « 0 W » serait faux sans le réseau
  });

  it("dit l'heure de départ et la raison en quelques mots ; le reste sous « Autre heure »", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const alternatives = [{ start_min: 960, end_min: 1080, cost_eur_delta: 0.03, import_kwh_delta: 0.1 }];
    // Raisons structurées du plan : la part de surplus solaire donne « 100 % solaire ».
    const explanations = [
      {
        device: "Lave-linge",
        text: "Au plus fort du soleil.",
        explanation: { raisons: [{ code: "objective" }, { code: "solar_share", params: { percent: 100 } }] },
      },
    ];
    mockApi({ ...TODAY, explanations, now: NOW, next_action: { ...ACTION, alternatives } });
    const user = userEvent.setup();
    renderView();
    // Le départ, pas la fin : on n'a pas demandé que le cycle finisse avant une heure.
    expect(await screen.findByText("Départ à 13h · 100 % solaire")).toBeInTheDocument();
    expect(screen.queryByText(/Fin vers/)).not.toBeInTheDocument();
    expect(screen.queryByText("Au plus fort du soleil.")).not.toBeInTheDocument();
    expect(screen.queryByText("Autres départs possibles :")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
    const other = screen.getByRole("button", { name: "Autre heure" });
    expect(other).toHaveAttribute("aria-expanded", "false");
    await user.click(other);
    expect(other).toHaveAttribute("aria-expanded", "true");
    // Dépliés : la phrase complète, les autres départs, l'heure libre et l'annulation.
    expect(screen.getByText("Au plus fort du soleil.")).toBeInTheDocument();
    expect(screen.getByText("Autres départs possibles :")).toBeInTheDocument();
    expect(screen.getByLabelText("Autre heure de départ :")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Annuler" })).toBeInTheDocument();
  });

  it("un départ choisi laisse « Revenir au choix du calcul » sous les yeux", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    mockApi({ ...TODAY, now: NOW, next_action: { ...ACTION, chosen: true } });
    renderView();
    expect(await screen.findByRole("button", { name: "Revenir au choix du calcul" })).toBeInTheDocument();
  });

  it("« C'est lancé » est noté par le serveur, et l'appareil suivant prend la place", async () => {
    // Le serveur garde le lancement déclaré : la vue relue donne l'appareil suivant, puis plus rien.
    const NEXT: NextAction = { ...ACTION, device: "Lave-vaisselle", start_min: 1320, end_min: 1400 };
    const launched: string[] = [];
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("api/views/today")) {
        const next_action = [ACTION, NEXT].find((action) => !launched.includes(action.device)) ?? null;
        const confirmed_starts = launched.map((device) => ({ device, request: null, at_min: 602 }));
        return Response.json({ ...TODAY, now: NOW, next_action, confirmed_starts });
      }
      if (url.startsWith("api/planning/launched/") && init?.method === "DELETE") {
        launched.splice(launched.indexOf(decodeURIComponent(url.split("/").pop() ?? "")), 1);
        return new Response(null, { status: 204 });
      }
      if (url === "api/planning/launched" && init?.method === "POST") {
        launched.push(JSON.parse(String(init.body)).device);
        return Response.json(JSON.parse(String(init.body)), { status: 201 });
      }
      return new Response(null, { status: 404 });
    });
    renderView();
    expect(await screen.findByRole("heading", { name: "Lancez Lave-linge" })).toBeInTheDocument();
    expect(screen.getByText("Départ à 13h")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "C'est lancé" }));
    expect(await screen.findByRole("heading", { name: "Lancez Lave-vaisselle" })).toBeInTheDocument();
    expect(launched).toEqual(["Lave-linge"]);
    // Le départ confirmé reste écrit, sans attendre d'être détecté.
    expect(screen.getByText(/Lave-linge : départ confirmé à 10h02, pas encore détecté/)).toBeInTheDocument();
    // 28/12/2026 : le second clic d'un double clic tombait sur l'appareil suivant.
    expect(screen.getByRole("button", { name: "C'est lancé" })).toBeDisabled();

    await waitFor(() => expect(screen.getByRole("button", { name: "C'est lancé" })).toBeEnabled(), { timeout: 3000 });
    await userEvent.click(screen.getByRole("button", { name: "C'est lancé" }));
    expect(await screen.findByRole("heading", { name: "Rien à lancer d'ici ce soir" })).toBeInTheDocument();
    expect(launched).toEqual(["Lave-linge", "Lave-vaisselle"]);
    // Plus rien dans le navigateur : le lancement vaut aussi sur un autre appareil.
    expect(window.localStorage.length).toBe(0);
    expect(fetchMock).toHaveBeenCalled();

    // Clic par erreur : « Annuler le départ » rend l'appareil à la prochaine action.
    const undo = () => screen.getAllByRole("button", { name: "Annuler le départ" })[0];
    await waitFor(() => expect(undo()).toBeEnabled(), { timeout: 3000 });
    await userEvent.click(undo());
    expect(await screen.findByRole("heading", { name: "Lancez Lave-linge" })).toBeInTheDocument();
    expect(launched).toEqual(["Lave-vaisselle"]);
    expect(screen.getByText(/Lave-vaisselle : départ confirmé/)).toBeInTheDocument();
  });

  it("dit quand le retour en arrière n'a pas abouti", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: null, confirmed_starts: [{ device: "Lave-linge", at_min: 602 }] }); // DELETE : 404
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: "Annuler le départ" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("La confirmation n'a pas pu être annulée : Lave-linge.");
    expect(screen.getByText(/Lave-linge : départ confirmé/)).toBeInTheDocument();
  });

  it("propose « C'est lancé » pour un cycle qui attend la fin d'un autre, avec le rappel de l'ordre", async () => {
    // 05/12/2026 : lave-linge fini, encore vu en marche (pause de moins de 30 minutes) ; le
    // sèche-linge venait d'être lancé et ne pouvait pas être déclaré ici, mais l'était dans
    // « Mes demandes ».
    mockApi({ ...TODAY, now: NOW, next_action: { ...ACTION, device: "Sèche-linge", waits_for: "Lave-linge" } });
    renderView();
    expect(await screen.findByRole("heading", { name: "Lancez Sèche-linge" })).toBeInTheDocument();
    expect(screen.getByText("À lancer après la fin de Lave-linge.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "C'est lancé" }));
    expect(screen.getByText(/Lave-linge n'est pas terminé\. Sèche-linge est vraiment lancé \?/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Oui, c'est lancé" })).toBeDisabled(); // pas au double clic
  });

  it("dit quand « C'est lancé » n'a pas pu être enregistré, et garde l'action", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: ACTION }); // la route du lancement répond 404
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: "C'est lancé" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Le départ n'a pas pu être confirmé : Lave-linge.");
    expect(screen.getByRole("heading", { name: "Lancez Lave-linge" })).toBeInTheDocument();
  });

  it("dit pourquoi rien n'est à lancer", async () => {
    const idle = { ...TODAY, now: NOW, next_action: null };
    mockApi({ ...idle, idle_reason: "all_started" });
    const first = renderView();
    expect(await screen.findByRole("heading", { name: "Tout est lancé pour aujourd'hui" })).toBeInTheDocument();
    first.unmount();

    vi.restoreAllMocks();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    mockApi({ ...idle, idle_reason: "cancelled", timeline: { ...TODAY.timeline, cancelled: ["Lave-linge"] } });
    const second = renderView();
    expect(await screen.findByRole("heading", { name: "Rien à lancer : planification annulée" })).toBeInTheDocument();
    expect(screen.getByText(/Annulé pour aujourd'hui : Lave-linge\./)).toBeInTheDocument();
    second.unmount();

    vi.restoreAllMocks();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    mockApi({ ...idle, idle_reason: "nothing_planned" });
    renderView();
    expect(await screen.findByRole("heading", { name: "Aucun appareil prévu aujourd'hui" })).toBeInTheDocument();
  });

  it("propose une heure libre pour la prochaine action", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const fetchMock = mockApi({ ...TODAY, now: NOW, next_action: ACTION });
    const user = userEvent.setup();
    renderView();
    await user.click(await screen.findByRole("button", { name: "Autre heure" }));
    const hour = screen.getByLabelText("Autre heure de départ :");
    await user.selectOptions(hour, "16");
    await user.click(screen.getByRole("button", { name: "Démarrer à 16h" }));
    const post = fetchMock.mock.calls.find(([url]) => String(url) === "api/planning/choices");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ device: "Lave-linge", start_min: 960 });
    expect(fetchMock.mock.calls.some((call) => String(call[0]) === "api/planning/run")).toBe(true);
  });

  it("dit que l'heure prévue est passée, sans heure de fin", async () => {
    // Heure fixée : le choix « Autre heure de départ » propose les heures à venir de l'horloge
    // réelle. Chercher « 15h » dans toute la page faisait échouer le test de minuit à 15 h.
    vi.setSystemTime(new Date("2026-10-17T13:30:00"));
    mockApi({ ...TODAY, now: NOW, next_action: { ...ACTION, late: true } });
    renderView();
    expect(await screen.findByRole("heading", { name: "Lancez Lave-linge" })).toBeInTheDocument();
    expect(screen.getByText("Prochaine action · maintenant")).toBeInTheDocument();
    const sentence = screen.getByText(/Le départ prévu à 13h est passé : lancez-le dès que possible\. Au plus fort/);
    expect(sentence).not.toHaveTextContent("15h");
  });

  it("signale un appareil demandé que le calcul n'a pas placé", async () => {
    // 20/11/2026 : l'avertissement n'était que sur la page Planning.
    const unplaced = { code: "heures_insuffisantes_attente", info: false, text: "Sèche-linge n'est pas placé." };
    const other = { code: "prevision_open_meteo", info: false, text: "Prévision de repli." };
    const postponed = { code: "tache_reportee", info: true, text: "Lave-linge reporté à demain." };
    mockApi({ ...TODAY, now: NOW, next_action: null, notices: [unplaced, other, postponed] });
    renderView();
    const list = await screen.findByRole("list", { name: "Appareils non placés" });
    expect(list).toHaveTextContent("Sèche-linge n'est pas placé.");
    expect(list).not.toHaveTextContent("Prévision de repli.");
    expect(list).not.toHaveTextContent("reporté");
  });

  it("ne garde pas « Rappel prévu » pour l'appareil suivant", async () => {
    let device = "Lave-linge";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("api/views/today")) {
        return Response.json({ ...TODAY, now: NOW, next_action: { ...ACTION, device } });
      }
      if (url === "api/reminders" && init?.method === "POST") return Response.json({}, { status: 201 });
      if (url === "api/planning/launched" && init?.method === "POST") {
        device = "Lave-vaisselle";
        return Response.json({}, { status: 201 });
      }
      return new Response(null, { status: 404 });
    });
    renderView();
    await userEvent.click(await screen.findByRole("button", { name: "Me le rappeler" }));
    expect(screen.getByRole("button", { name: "Rappel prévu" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "C'est lancé" }));
    expect(await screen.findByRole("heading", { name: "Lancez Lave-vaisselle" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Me le rappeler" })).toBeEnabled();
  });

  it("pose un rappel, et n'en propose pas sans service de notification", async () => {
    const fetch = mockApi({ ...TODAY, now: NOW, next_action: ACTION });
    const { unmount } = renderView();
    await userEvent.click(await screen.findByRole("button", { name: "Me le rappeler" }));
    expect(screen.getByRole("button", { name: "Rappel prévu" })).toBeDisabled();
    const post = fetch.mock.calls.find(([url, init]) => url === "api/reminders" && init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ device: "Lave-linge" });
    unmount();

    vi.restoreAllMocks();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    mockApi({ ...TODAY, now: NOW, next_action: { ...ACTION, can_remind: false } });
    renderView();
    await screen.findByRole("heading", { name: "Lancez Lave-linge" });
    expect(screen.queryByRole("button", { name: /rappel/i })).not.toBeInTheDocument();
  });

  it("donne la batterie et le soleil du jour, avec leur tendance au relevé", async () => {
    // Total attendu : le mesuré puis le prévu (bandeau météo), jamais moins que le déjà produit ;
    // la somme des prévisions seules (10 kWh ici) donnait « 10 kWh prévus, 14 déjà produits ».
    mockApi({ ...TODAY, weather: { ...TODAY.weather, production_kwh: 16.5 }, now: NOW, next_action: null });
    renderView();
    const battery = within((await screen.findByRole("heading", { name: "Batterie" })).closest("section") as HTMLElement);
    expect(battery.getByText("Maintenant").closest("div")).toHaveTextContent("Maintenant▲ +25 %64 %");
    expect(battery.getByText("À minuit (prévu)").closest("div")).toHaveTextContent("À minuit (prévu)");
    const sun = within(screen.getByRole("heading", { name: "Soleil" }).closest("section") as HTMLElement);
    expect(sun.getByText("Journée estimée maintenant").closest("div")).toHaveTextContent(
      "Journée estimée maintenant▲ +25 %16,5 kWh",
    );
    expect(sun.getByText("Déjà produit").closest("div")).toHaveTextContent("Déjà produit14,0 kWh");
    // Tendances de TODAY, en pilule sur la ligne mesurée : SoC au relevé, soleil sur la journée.
    expect(screen.getAllByTitle("Écart avec la prévision au relevé")).toHaveLength(1);
    expect(battery.getByText("▲ +25 %")).toHaveClass("trend-pill");
    // Soleil : la tendance de la journée (9,0 → 9,5 kWh dans TODAY), pas celle au relevé (+8 %).
    expect(sun.getByText("▲ +25 %")).toHaveClass("trend-pill");
    expect(screen.queryByText("▲ +8 %")).toBeNull();
    // Ce que chaque tendance compare à la mesure (23/11/2026 : « −11 % » entre deux 7,3 kWh) : sa
    // référence juste sous la ligne mesurée, dans le même encadré (27/11/2026).
    const reference = battery.getByText("Prévu par le plan à cette heure").closest(".indicator-compared");
    expect(reference).toContainElement(battery.getByText("Maintenant"));
    expect(reference).not.toContainElement(battery.getByText("À minuit (prévu)"));
    // Soleil : la première prévision du jour (9,0 kWh dans TODAY), pas l'estimation au relevé.
    expect(sun.getByText("Première prévision du jour").closest("div")).toHaveTextContent("Première prévision du jour9,0 kWh");
    expect(sun.getByText("Première prévision du jour").closest(".indicator-compared")).not.toContainElement(
      sun.getByText("Déjà produit"),
    );
    expect(sun.queryByText("Prévu par le plan à cette heure")).toBeNull();
    expect(sun.getByTitle("Écart avec la première prévision du jour")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Rien à lancer d'ici ce soir" })).toBeInTheDocument();
  });

  it("avec l'entité météo de HA : le temps de l'heure en cours en tête de la tuile Soleil", async () => {
    const sky = {
      condition: "sunny",
      temperature_min: 5,
      temperature_max: 16,
      precipitation: null,
      temperature_unit: "°C",
      precipitation_unit: "mm",
      hours: [],
      now: { hour: 14, condition: "sunny", temperature: 14.2 },
    };
    mockApi({ ...TODAY, weather: { ...TODAY.weather, sky }, now: NOW, next_action: null });
    renderView();

    const sun = within((await screen.findByRole("heading", { name: "Soleil" })).closest("section") as HTMLElement);
    expect(sun.getByText("Météo").closest("div")).toHaveTextContent("MétéoEnsoleillé · 14 °C");
  });

  it("sans entité météo, pas de ligne Météo dans la tuile Soleil", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: null });
    renderView();

    const sun = within((await screen.findByRole("heading", { name: "Soleil" })).closest("section") as HTMLElement);
    expect(sun.queryByText("Météo")).toBeNull();
  });

  it("donne la consommation de la maison sous les indicateurs, comparée à la première prévision", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: null });
    renderView();
    const consumption = within(
      (await screen.findByRole("heading", { name: "Consommation" })).closest("section") as HTMLElement,
    );
    // TODAY : 0,5 kWh mesurés par heure jusqu'à 14 h ; journée 9,6 kWh, première prévision 9,0.
    expect(consumption.getByText("Déjà consommé").closest("div")).toHaveTextContent("Déjà consommé7,0 kWh");
    expect(consumption.getByText("Journée estimée maintenant").closest("div")).toHaveTextContent("▲ +25 %9,6 kWh");
    const reference = consumption.getByText("Première prévision du jour").closest(".indicator-compared");
    expect(reference).toHaveTextContent("Première prévision du jour9,0 kWh");
    expect(reference).not.toContainElement(consumption.getByText("Déjà consommé"));
    // Dans la colonne des indicateurs, sous eux.
    const column = screen.getByRole("heading", { name: "Indicateurs du plan" }).closest(".today-stack");
    expect(column).toContainElement(consumption.getByText("Déjà consommé"));
  });

  it("sans mesure au relevé : « trop tôt » à la place de la tendance", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: null, cards: null });
    renderView();
    expect(await screen.findByRole("heading", { name: "Batterie" })).toBeInTheDocument();
    const sun = within(screen.getByRole("heading", { name: "Soleil" }).closest("section") as HTMLElement);
    expect(sun.getByText("Journée estimée maintenant").closest("div")).toHaveTextContent("9,5 kWh");
    expect(screen.queryByText(/[▲▼]/)).not.toBeInTheDocument();
    expect(screen.queryByText("Prévu par le plan à cette heure")).not.toBeInTheDocument();
    // Juste après minuit, avant le premier relevé : la pastille ne disparaît pas.
    expect(screen.getAllByText("trop tôt")).toHaveLength(3); // batterie, soleil, consommation
    expect(screen.getAllByText("trop tôt")[0]).toHaveClass("trend-pill");
  });

  it("sans solaire : pas de carte Soleil", async () => {
    mockApi({ ...TODAY, solar: false, now: NOW, next_action: null });
    renderView();
    expect(await screen.findByRole("heading", { name: "Batterie" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Soleil" })).not.toBeInTheDocument();
    // Seule la consommation garde sa « journée estimée maintenant ».
    expect(screen.getAllByText("Journée estimée maintenant")).toHaveLength(1);
    expect(screen.getByRole("heading", { name: "Consommation" })).toBeInTheDocument();
  });

  it("sans appareil à placer : invite à en ajouter un", async () => {
    mockApi({ ...TODAY, now: NOW, next_action: null }, { solar: true, battery: false, appliances: 0 });
    const onNavigate = vi.fn();
    render(
      <I18nProvider>
        <TodayView onNavigate={onNavigate} />
      </I18nProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Aucun appareil à placer" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ajouter un appareil" }));
    expect(onNavigate).toHaveBeenCalledWith("devices#add-device");
  });

  it("dit qu'un plan calculé pendant la reprise de l'historique est provisoire", async () => {
    mockApi({ ...TODAY, now: NOW, history_pending: 3 });
    renderView();
    expect(await screen.findByRole("note")).toHaveTextContent("Plan provisoire");
    expect(screen.getByRole("note")).toHaveTextContent("3 compteur(s) restant(s)");
  });

  it("signale une mesure impossible écartée du jour, avec les données à corriger", async () => {
    mockApi({ ...TODAY, now: NOW, discarded_hours: [9] });
    renderView();
    const note = await screen.findByRole("note");
    expect(note).toHaveTextContent("Mesure impossible écartée à 9h : sans doute une coupure d'un capteur.");
    const link = screen.getByRole("link", { name: "Voir les données" });
    expect(link).toHaveAttribute("href", "#/home");
    await userEvent.click(link);
    expect(window.localStorage.getItem("home.tab")).toBe("data");
  });

  it("dit quand il n'y a pas encore de plan", async () => {
    mockApi(null);
    renderView();
    expect(await screen.findByText(/Pas encore de plan pour aujourd'hui/)).toBeInTheDocument();
  });

  it("change le créneau d'un équipement pas encore lancé depuis la frise", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const fetchMock = mockApi({
      ...TODAY,
      now: NOW,
      next_action: null,
      timeline: {
        ...TODAY.timeline,
        rows: [
          TODAY.timeline.rows[0],
          TODAY.timeline.rows[1],
          TODAY.timeline.rows[2],
          {
            device: "Sèche-linge",
            kind: "cycle",
            planned: [{ start_hour: 16, end_hour: 17, energy_kwh: 1, action: null, mode: null }],
            actual: [],
          },
        ],
      },
      explanations: [
        ...TODAY.explanations,
        {
          device: "Sèche-linge",
          text: "Placé à 16h.",
          explanation: {
            alternatives: [{ debut_min: 1140, ecart_cout_eur: -0.099, ecart_soutirage_kwh: -0.732 }],
            choisi: false,
          },
        },
      ],
    });
    const user = userEvent.setup();
    renderView();

    await user.click(await screen.findByRole("button", { name: "Prévu 16h → 17h : Sèche-linge, 1,00 kWh" }));
    const sheet = screen.getByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Départ de Sèche-linge" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: /Choisir le départ de 19h/ }));

    const posts = fetchMock.mock.calls.filter((call) => String(call[0]) === "api/planning/choices");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String((posts[0][1] as RequestInit).body))).toEqual({
      device: "Sèche-linge",
      start_min: 1140,
    });
    expect(fetchMock.mock.calls.some((call) => String(call[0]) === "api/planning/run")).toBe(true);
    // La feuille se ferme et la vue se relit (l'API du jour sert la même vue au test).
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("annule la planification de la prochaine action, sans quitter l'écran", async () => {
    vi.setSystemTime(new Date("2026-10-17T12:00:00"));
    const fetchMock = mockApi({ ...TODAY, now: NOW, next_action: ACTION });
    const user = userEvent.setup();
    renderView();

    // L'annulation pour aujourd'hui est sous « Autre heure », avec les autres départs.
    await user.click(await screen.findByRole("button", { name: "Autre heure" }));
    await user.click(screen.getByRole("button", { name: "Annuler" }));

    const posts = fetchMock.mock.calls.filter((call) => String(call[0]) === "api/planning/cancelled");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ device: "Lave-linge" });
    expect(fetchMock.mock.calls.some((call) => String(call[0]) === "api/planning/run")).toBe(true);
  });

  it("un rafraîchissement manqué garde la vue, avec un mot, jusqu'au suivant", async () => {
    let online = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).startsWith("api/views/today")) {
        return online ? Response.json({ ...TODAY, now: NOW }) : Response.json({}, { status: 502 });
      }
      return new Response(null, { status: 404 });
    });
    renderView();
    expect(await screen.findByText("Le soleil couvre 82 % de la maison")).toBeInTheDocument();

    online = false;
    act(() => {
      window.dispatchEvent(new Event(RUN_EVENT));
    });

    expect(await screen.findByText(/Rafraîchissement impossible/)).toBeInTheDocument();
    expect(screen.getByText("Le soleil couvre 82 % de la maison")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    online = true;
    act(() => {
      window.dispatchEvent(new Event(RUN_EVENT));
    });
    await waitFor(() => expect(screen.queryByText(/Rafraîchissement impossible/)).not.toBeInTheDocument());
  });

  it("prévient dès ce soir de la charge réseau proposée pour demain, et ouvre les options (issue 462)", async () => {
    vi.setSystemTime(new Date("2026-10-17T20:00:00")); // le soir : « cette nuit »
    mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: {
        due: "2026-10-15",
        status: "variant",
        day: null,
        late: true,
        options: [
          { kind: "grid", day: "2026-10-18", from_hour: 3, to_hour: 6, cost_eur: 0.35, max_percent: 100, full_hour: 14, energy_kwh: 3.1 },
          { kind: "wait", day: null, from_hour: null, to_hour: null, cost_eur: null, max_percent: null },
        ],
      },
    });
    const onNavigate = vi.fn();
    render(
      <I18nProvider>
        <TodayView onNavigate={onNavigate} />
      </I18nProvider>,
    );

    const card = await screen.findByRole("region", { name: "Cette nuit : charge réseau de 3h à 6h" });
    expect(card).toHaveTextContent("Charge complète, en retard");
    expect(card.textContent?.replace(/\s/g, " ")).toContain("environ 0,35 € de plus · pleine demain vers 14h");
    // Troisième carte de la rangée du haut, à côté de la prochaine action et des mesures.
    expect(card.parentElement).toHaveClass("today-row-three");
    await userEvent.click(within(card).getByRole("button", { name: "Voir les options" }));
    expect(onNavigate).toHaveBeenCalledWith("#/planning");
    expect(window.localStorage.getItem(TAB_KEY)).toBe("week");
  });

  it("après minuit, la charge réseau du lendemain est pour la nuit prochaine (16/12/2026)", async () => {
    vi.setSystemTime(new Date("2026-10-17T00:30:00"));
    const nextOption = { kind: "grid" as const, day: "2026-10-18", from_hour: 1, to_hour: 6, cost_eur: 0, max_percent: 100, full_hour: 6, energy_kwh: 4.5 };
    mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: { due: "2026-10-17", status: "variant", day: null, late: true, options: [nextOption] },
    });
    renderView();

    const card = await screen.findByRole("region", { name: "La nuit prochaine : charge réseau de 1h à 6h" });
    expect(card.textContent?.replace(/\s/g, " ")).toContain("pleine demain vers 6h");
  });

  it("passé minuit, la charge réseau de la nuit reste sur la carte et la frise (16/12/2026)", async () => {
    vi.setSystemTime(new Date("2026-10-17T00:30:00"));
    const tonightOption = { kind: "grid" as const, day: "2026-10-17", from_hour: 1, to_hour: 6, cost_eur: -0.07, max_percent: 100, full_hour: 6, energy_kwh: 4.5 };
    mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: { due: "2026-10-17", status: "variant", day: null, late: true, options: [tonightOption] },
    });
    renderView();

    const card = await screen.findByRole("region", { name: "Cette nuit : charge réseau de 1h à 6h" });
    expect(card.textContent?.replace(/\s/g, " ")).toContain("pleine vers 6h");
    expect(screen.getByRole("button", { name: /^Proposé : charge réseau de 1h à 6h/ })).toBeInTheDocument();
  });

  it("sans script : « Confirmer » fait compter la charge, puis « Annuler » (16/12/2026)", async () => {
    vi.setSystemTime(new Date("2026-10-17T20:00:00"));
    control = { script: null, programmed: null };
    const calls = mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: {
        due: "2026-10-15",
        status: "variant",
        day: null,
        late: true,
        options: [
          { kind: "grid", day: "2026-10-18", from_hour: 1, to_hour: 6, cost_eur: -0.07, max_percent: 100, full_hour: 6, energy_kwh: 4.5 },
        ],
      },
    });
    renderView();

    const card = await screen.findByRole("region", { name: "Cette nuit : charge réseau de 1h à 6h" });
    await userEvent.click(await within(card).findByRole("button", { name: "Confirmer" }));
    const set = await screen.findByRole("region", { name: "Confirmée : charge réseau de 1h à 6h" }, { timeout: 5000 });
    expect(set).toHaveTextContent("comptée dans le plan");
    const sent = calls.mock.calls.map(([input, init]) => [String(input), init?.method ?? "GET", init?.body ? String(init.body) : ""]);
    expect(sent).toContainEqual(["api/battery-control/program", "POST", JSON.stringify({ kind: "grid", day: "2026-10-18", manual: true })]);
    expect(sent.some(([url, method]) => url === "api/planning/run" && method === "POST")).toBe(true);
    await userEvent.click(within(set).getByRole("button", { name: "Annuler" }));
    expect(await within(card).findByRole("button", { name: "Confirmer" }, { timeout: 5000 })).toBeInTheDocument();
  });

  it("avec un script de la batterie : programmer l'option, puis l'annuler (issue 462, lot 5)", async () => {
    vi.setSystemTime(new Date("2026-10-17T20:00:00")); // le soir : « cette nuit »
    control = { script: "script.batterie_charge_complete", programmed: null };
    mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: {
        due: "2026-10-15",
        status: "variant",
        day: null,
        late: true,
        options: [
          { kind: "grid", day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: -0.08, max_percent: 100, full_hour: 6, energy_kwh: 4.5 },
        ],
      },
    });
    renderView();

    const card = await screen.findByRole("region", { name: "Cette nuit : charge réseau de 4h à 6h" });
    // Une fois l'état du pilotage lu (bouton « Programmer ») : plus rien à régler à la main.
    const program = await within(card).findByRole("button", { name: "Programmer" });
    expect(card).not.toHaveTextContent("À régler dans l'application de la batterie.");
    await userEvent.click(program);
    // Après le clic : nouvelle lecture de l'état ; marge pour une suite complète chargée.
    const programmed = await screen.findByRole("region", { name: "Programmée : charge réseau de 4h à 6h" }, { timeout: 5000 });
    expect(programmed).toHaveTextContent("script lancé à 4h, puis à 6h pour finir · pleine demain vers 6h");
    await userEvent.click(within(programmed).getByRole("button", { name: "Annuler" }));
    expect(await within(card).findByRole("button", { name: "Programmer" }, { timeout: 5000 })).toBeInTheDocument();
    control = { script: null, programmed: null };
  });

  it("programmée automatiquement, la carte reste quand le calcul ne propose plus rien (lot 5)", async () => {
    const option = { kind: "grid" as const, day: "2026-10-18", from_hour: 4, to_hour: 6, cost_eur: 0, max_percent: 100, full_hour: 6, energy_kwh: 4.5 };
    control = { script: "script.batterie_charge_complete", programmed: { option, script: "script.batterie_charge_complete", state: "scheduled" } };
    (control as { auto?: boolean }).auto = true;
    mockApi({ ...TODAY, now: NOW, next_action: ACTION, full_charge: null, full_charge_programmed: option });
    renderView();

    const card = await screen.findByRole("region", { name: "Programmée automatiquement : charge réseau de 4h à 6h" });
    expect(card).toHaveTextContent("script lancé à 4h, puis à 6h pour finir");
    expect(within(card).getByRole("button", { name: "Annuler" })).toBeInTheDocument();
    control = { script: null, programmed: null };
  });

  it("sans option pour demain, pas de carte de charge complète", async () => {
    mockApi({
      ...TODAY,
      now: NOW,
      next_action: ACTION,
      full_charge: {
        due: "2026-10-20",
        status: "variant",
        day: null,
        options: [{ kind: "hold", day: "2026-10-19", from_hour: 6, to_hour: 13, cost_eur: 0.4, max_percent: 100 }],
      },
    });
    renderView();

    await screen.findByText(/Lancez/);
    expect(screen.queryByRole("region", { name: /Cette nuit|Demain :/ })).toBeNull();
  });
});
