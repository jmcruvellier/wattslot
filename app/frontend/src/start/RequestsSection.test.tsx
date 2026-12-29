import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { forgetStarts } from "../plan/declared";
import StartNotice from "../plan/StartNotice";
import RequestsSection, { type UserRequest } from "./RequestsSection";
import { REQUESTS_EVENT } from "./pendingLatest";

const DEVICES: { key: string; name: string; placeable?: boolean }[] = [
  { key: "washer", name: "Lave-linge" },
  { key: "dishwasher", name: "Lave-vaisselle" },
];

const OPEN: UserRequest = {
  id: 1,
  device: "dishwasher",
  created_at: "2026-10-17T08:00:00Z",
  latest: "2026-10-18",
  status: "open",
  launched_on: null,
  closed_at: null,
  planned_day: "2026-10-18",
};

type Call = { url: string; method: string; body: unknown };

function mockApi(devices = DEVICES, requests: UserRequest[] = [OPEN]): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === "api/requests/devices") return Response.json(devices);
    if (url === "api/requests" && method === "GET") return Response.json(requests);
    return Response.json(OPEN);
  });
  return calls;
}

function renderSection() {
  render(
    <I18nProvider>
      <RequestsSection />
    </I18nProvider>,
  );
}

describe("RequestsSection", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  afterEach(() => {
    forgetStarts();
    vi.restoreAllMocks();
  });

  it("liste les demandes en cours : l'appareil, son échéance, et ses boutons toujours visibles", async () => {
    // Ni formulaire ni texte d'introduction ici : une demande passe par « Demander un appareil ».
    const calls = mockApi();
    renderSection();

    const list = await screen.findByRole("list", { name: "Demandes en cours" });
    const row = within(list).getByText("Lave-vaisselle").closest("li") as HTMLElement;
    // Sans jour affiché (Semaine) : le jour où elle tourne, pas « au plus tard ».
    expect(row).toHaveTextContent("prévu dimanche 18 octobre");
    expect(row).not.toHaveTextContent("au plus tard");
    // Pas de dépliant : « Fait » et « Annuler » sont sous les yeux.
    expect(row.querySelector("details")).toBeNull();
    expect(within(row).getByRole("button", { name: "Fait" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "Annuler" })).toBeVisible();
    expect(screen.queryByLabelText("Jour")).toBeNull();
    expect(screen.queryByText(/Demandez qu'un appareil tourne/)).toBeNull();

    // Une demande déposée ailleurs (feuille du menu) : la liste est relue.
    const reads = () => calls.filter((call) => call.url === "api/requests" && call.method === "GET").length;
    const before = reads();
    window.dispatchEvent(new Event(REQUESTS_EVENT));
    await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it("dit l'heure limite d'une demande en cours", async () => {
    mockApi(DEVICES, [{ ...OPEN, device: "washer", finish_hour: 12 }]);
    renderSection();

    expect(await screen.findByText("prévu dimanche 18 octobre · terminé avant 12h")).toBeInTheDocument();
    expect(screen.getByText("Lave-linge")).toBeInTheDocument();
  });

  function answersDone(done: () => Promise<Response>): string[] {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "api/requests/devices") return Response.json(DEVICES);
      if (url === "api/requests") return Response.json([{ ...OPEN, cycle: "Lave-vaisselle" }]);
      return url.endsWith("/done") ? done() : Response.json({});
    });
    render(
      <I18nProvider>
        <RequestsSection />
        <StartNotice />
      </I18nProvider>,
    );
    return calls;
  }

  it("« Fait » : un double clic n'envoie qu'une fin, dite, puis le plan est recalculé", async () => {
    const calls = answersDone(() => new Promise((resolve) => setTimeout(() => resolve(Response.json({ ...OPEN, status: "done", still_w: null })), 30)));
    const button = await screen.findByRole("button", { name: "Fait" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: "Confirmation…" })).toBeDisabled();
    await waitFor(() => expect(document.querySelector(".start-notice")).toHaveTextContent("Terminé : Lave-vaisselle"));
    await waitFor(() => expect(calls.filter((call) => call.startsWith("POST"))).toEqual(["POST api/requests/1/done", "POST api/planning/run"]));
    expect(within(document.querySelector(".start-notice") as HTMLElement).queryByRole("button", { name: "Annuler" })).toBeNull();
  });

  it("« Fait » : la ligne passe à « terminé » sans attendre que la liste soit relue", async () => {
    // 29/12/2026 : « Terminé : Sèche Linge » affiché, sa ligne encore « en marche » pendant le calcul.
    let reads = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "api/requests/devices") return Response.json(DEVICES);
      if (url === "api/requests") {
        reads += 1;
        return reads === 1 ? Response.json([{ ...OPEN, cycle: "Lave-vaisselle" }]) : new Promise(() => undefined);
      }
      return url.endsWith("/done") ? Response.json({ ...OPEN, status: "done", still_w: null }) : new Promise(() => undefined);
    });
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today running={["Lave-vaisselle"]} started={["Lave-vaisselle"]} />
      </I18nProvider>,
    );
    vi.spyOn(Date.prototype, "toISOString").mockReturnValue("2026-10-18T12:00:00.000Z");
    expect(await screen.findByText("en marche")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fait" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Fait" })).toBeNull());
    expect(screen.getByText("Lave-vaisselle").closest("li")).toHaveTextContent("terminé");
    expect(screen.queryByText("en marche")).toBeNull();
    expect(reads).toBe(2); // la relecture est partie, sans réponse
  });

  it("« C'est lancé » avant la fin de l'appareil qu'il suit : la question d'abord, rien d'envoyé", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(input)}`);
      if (String(input) === "api/requests/devices") return Response.json(DEVICES);
      return Response.json(String(input) === "api/requests" ? [{ ...OPEN, cycle: "Sèche-linge" }] : {});
    });
    const posts = () => calls.filter((call) => call.startsWith("POST"));
    render(
      <I18nProvider>
        <RequestsSection waits={{ "Sèche-linge": "Lave-linge" }} />
      </I18nProvider>,
    );
    const launch = await screen.findByRole("button", { name: "C'est lancé" });
    fireEvent.click(launch);
    fireEvent.click(launch);
    expect(screen.getByText(/^Lave-linge n'est pas terminé\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Oui, c'est lancé" })).toBeDisabled(); // le second clic ne répond pas
    fireEvent.click(screen.getByRole("button", { name: "Non" }));
    expect(screen.queryByText(/n'est pas terminé/)).toBeNull();
    expect(posts()).toEqual([]);

    await waitFor(() => expect(launch).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(launch);
    await waitFor(() => expect(screen.getByRole("button", { name: "Oui, c'est lancé" })).toBeEnabled(), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: "Oui, c'est lancé" }));
    await waitFor(() => expect(posts()).toEqual(["POST api/planning/launched"]));
  });

  it("« Fait » alors que l'appareil consomme encore : la demande est faite, et l'écart est dit", async () => {
    answersDone(async () => Response.json({ ...OPEN, status: "done", still_w: 412 }));
    fireEvent.click(await screen.findByRole("button", { name: "Fait" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("consomme encore 412 W");
    expect(alert).toHaveTextContent("il reste affiché en marche");
  });

  it.each([
    ["refusé par le serveur", async () => new Response(null, { status: 500 })],
    ["d'une demande annulée ailleurs", async () => Response.json({ ...OPEN, status: "cancelled" })],
  ])("« Fait » %s ne dit pas l'appareil terminé", async (_, answer) => {
    const calls = answersDone(answer);
    fireEvent.click(await screen.findByRole("button", { name: "Fait" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("« Fait » n'a pas pu être enregistré");
    expect(calls).not.toContain("POST api/planning/run");
  });

  it("marque une demande faite ou l'annule", async () => {
    const user = userEvent.setup();
    const calls = mockApi(DEVICES, [OPEN, { ...OPEN, id: 2, device: "washer", status: "done", closed_at: "2026-10-16T20:00:00Z" }]);
    renderSection();

    await user.click(await screen.findByRole("button", { name: "Fait" }));
    await user.click(await screen.findByRole("button", { name: "Annuler" }));

    expect(calls.some((call) => call.url === "api/requests/1/done" && call.method === "POST")).toBe(true);
    expect(calls.some((call) => call.url === "api/requests/1" && call.method === "DELETE")).toBe(true);
    expect(screen.getByText("Lave-linge : terminé").closest("details")?.open).toBe(false);
  });

  it("numérote les demandes en cours d'un équipement qui a plusieurs cycles dans le plan du jour", async () => {
    // 28/11/2026 : deux « Lave-linge » sans numéro, « Fait » cliqué sur la mauvaise.
    mockApi(DEVICES, [
      { ...OPEN, id: 2, device: "washer", cycle: "Lave-linge #2" },
      { ...OPEN, id: 1, device: "washer", cycle: "Lave-linge", declared: true },
      { ...OPEN, id: 3, cycle: "Lave-vaisselle" }, // un seul cycle : pas de numéro
      { ...OPEN, id: 4, device: "washer" }, // pas dans le plan du jour : son nom seul
    ]);
    renderSection();

    const names = (await screen.findAllByRole("listitem")).map((item) => item.querySelector(".requests-name")?.textContent);
    expect(names).toEqual(["Lave-linge #2", "Lave-linge #1", "Lave-vaisselle", "Lave-linge"]);
  });

  it("sous un jour, numérote aussi les demandes faites ce jour-là", async () => {
    // 29/11/2026 : deux lessives faites le même jour se lisaient toutes deux « Lave-linge ».
    const done = { ...OPEN, device: "washer", status: "done" as const, launched_on: "2026-10-18", closed_at: "2026-10-18T12:00:00Z" };
    mockApi(DEVICES, [
      { ...OPEN, id: 3, device: "washer", cycle: "Lave-linge #3" },
      { ...done, id: 2, cycle: "Lave-linge #2" },
      { ...done, id: 1, cycle: "Lave-linge" },
    ]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    const names = (await screen.findAllByRole("listitem")).map((item) => item.querySelector(".requests-name")?.textContent);
    expect(names).toEqual(["Lave-linge #3", "Lave-linge #2", "Lave-linge #1"]);
  });

  it("sous un jour, garde une demande dite « Fait » avant que son lancement soit vu", async () => {
    // 13/12/2026 : lave-linge marqué « Fait », disparu d'Aujourd'hui ; le chauffe-eau, reconnu
    // lancé par un calcul, restait « fait ».
    const made = { ...OPEN, id: 1, device: "washer", status: "done" as const, closed_at: "2026-10-18T10:30:00" };
    const cancelled = { ...made, id: 2, device: "dishwasher", status: "cancelled" as const };
    const yesterday = { ...made, id: 3, device: "dryer", closed_at: "2026-10-17T21:00:00" };
    mockApi([...DEVICES, { key: "dryer", name: "Sèche-linge" }], [made, cancelled, yesterday]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    const row = (await screen.findByText("Lave-linge")).closest("li") as HTMLElement;
    expect(row.querySelector(".requests-state")).toHaveTextContent("terminé");
    // Une annulation n'est pas une demande faite ; une demande close la veille reste à la veille.
    expect(screen.queryByText("Lave-vaisselle")).toBeNull();
    expect(screen.queryByText("Sèche-linge")).toBeNull();
  });

  it("sous un jour, liste les demandes dans l'ordre de la journée, en cours et faites ensemble", async () => {
    // 29/11/2026 : la dernière demande venait en tête, et les demandes faites après celles en
    // cours ; la tuile « Appareils », elle, suit l'heure des cycles.
    const done = { ...OPEN, status: "done" as const, launched_on: "2026-10-18", closed_at: "2026-10-18T12:00:00Z" };
    mockApi(DEVICES, [
      { ...OPEN, id: 5 }, // pas encore placée : à la fin
      { ...OPEN, id: 4, device: "washer", cycle: "Lave-linge #2", start_min: 780 },
      { ...done, id: 3, cycle: "Lave-vaisselle", start_min: 904 },
      { ...done, id: 2, device: "washer", cycle: "Lave-linge", start_min: 600 },
    ]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    const rows = (await screen.findAllByRole("listitem")).map((item) => [
      item.querySelector(".requests-name")?.textContent,
      within(item).queryAllByRole("button").length > 0,
    ]);
    expect(rows).toEqual([
      ["Lave-linge #1", false], // faite à 10 h
      ["Lave-linge #2", true], // en cours, 13 h : ses boutons
      ["Lave-vaisselle", false], // faite, 15 h 04
      ["Lave-vaisselle", true], // pas encore placée
    ]);
  });

  it("déclare lancé le cycle d'une demande placée dans le plan du jour", async () => {
    const user = userEvent.setup();
    const placed = { ...OPEN, cycle: "Lave-vaisselle #2" };
    const calls = mockApi(DEVICES, [
      placed,
      { ...OPEN, id: 2, device: "washer" }, // pas dans le plan du jour : rien à déclarer
      { ...placed, id: 3, declared: true },
    ]);
    renderSection();

    // Un seul bouton : ni pour la demande hors du plan du jour, ni pour celle déjà déclarée.
    await user.click(await screen.findByRole("button", { name: "C'est lancé" }));

    const call = calls.find((c) => c.url === "api/planning/launched");
    expect(call).toMatchObject({ method: "POST", body: { device: "Lave-vaisselle #2", request: "app-1" } });
    // Un cycle après le premier : sa déclaration change le plan, le calcul est relancé.
    expect(calls.some((c) => c.url === "api/planning/run" && c.method === "POST")).toBe(true);
    expect(screen.getByText("départ confirmé")).toBeInTheDocument();
  });

  it("annule la confirmation seule, sans toucher à la demande", async () => {
    const user = userEvent.setup();
    const calls = mockApi(DEVICES, [
      { ...OPEN, id: 7, cycle: "Lave-vaisselle", declared: true, declared_at: "2026-10-18T08:02:00Z" },
    ]);
    renderSection();
    const row = (await screen.findByText("Lave-vaisselle")).closest("li") as HTMLElement;
    expect(row).toHaveTextContent(/départ confirmé à \d+h02, pas encore détecté/);
    expect(within(row).getByRole("button", { name: "Annuler la demande" })).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByRole("button", { name: "Annuler le départ" })).toBeEnabled(), { timeout: 3000 });
    await user.click(within(row).getByRole("button", { name: "Annuler le départ" }));
    const sent = calls.filter((c) => c.method !== "GET");
    expect(sent.map((c) => `${c.method} ${c.url}`)).toEqual(["DELETE api/planning/launched/Lave-vaisselle?uid=app-7"]);
  });

  it("après « C'est lancé », le bouton venu sous le doigt ne répond pas au second clic", async () => {
    const user = userEvent.setup();
    let declared = false;
    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method !== "GET") sent.push(`${method} ${url}`);
      if (url === "api/planning/launched") declared = true;
      if (url.startsWith("api/requests/devices")) return Response.json(DEVICES);
      return Response.json(url.startsWith("api/requests") ? [{ ...OPEN, id: 7, cycle: "Lave-vaisselle", declared }] : {});
    });
    renderSection();
    await user.click(await screen.findByRole("button", { name: "C'est lancé" }));
    const row = (await screen.findByRole("button", { name: "Annuler le départ" })).closest("li") as HTMLElement;
    for (const button of within(row).getAllByRole("button")) {
      expect(button).toBeDisabled();
      await user.click(button);
    }
    expect(sent).toEqual(["POST api/planning/launched"]);
  });

  it("sous un jour à venir : une demande s'annule, mais ne peut pas avoir été faite ni lancée", async () => {
    // Onglets Demain et suivants de Planning (22/11/2026 : « Fait » proposé pour demain).
    mockApi(DEVICES, [{ ...OPEN, cycle: "Lave-vaisselle" }]);
    render(
      <I18nProvider>
        <RequestsSection future />
      </I18nProvider>,
    );

    expect(await screen.findByRole("button", { name: "Annuler" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Fait" })).toBeNull();
    expect(screen.queryByRole("button", { name: "C'est lancé" })).toBeNull();
  });

  it("sous un jour : les demandes de ce jour seulement ; sous Aujourd'hui, celles pas encore placées aussi", async () => {
    // 22/11/2026 : la même liste sous tous les onglets, alors qu'on attend les demandes du jour.
    const monday = { ...OPEN, id: 1, device: "dishwasher", latest: "2026-10-19", planned_day: "2026-10-19" };
    const chosen = { ...OPEN, id: 2, device: "washer", latest: null, planned_day: "2026-10-18" };
    const waiting = { ...OPEN, id: 3, device: "dryer", latest: null, planned_day: null };
    const devices = [...DEVICES, { key: "dryer", name: "Sèche-linge" }];
    const show = (props: Parameters<typeof RequestsSection>[0]) => {
      mockApi(devices, [monday, chosen, waiting]);
      return render(
        <I18nProvider>
          <RequestsSection {...props} />
        </I18nProvider>,
      );
    };
    const names = async () => {
      const list = await screen.findByRole("list", { name: "Demandes en cours" });
      return within(list)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".requests-name")?.textContent);
    };

    // Un jour à venir : la demande que le calcul y place, rien d'autre.
    const tomorrow = show({ day: "2026-10-18", future: true });
    expect(await names()).toEqual(["Lave-linge"]);
    expect(screen.queryByText("Dernières demandes")).toBeNull();
    tomorrow.unmount();

    // Aujourd'hui : rien n'y est placé, mais la demande pas encore placée s'y montre.
    const today = show({ day: "2026-10-17", today: true });
    expect(await names()).toEqual(["Sèche-linge"]);
    expect(screen.getByText("pas encore placée")).toBeInTheDocument();
    today.unmount();

    // Semaine : toutes, avec le jour choisi par le calcul pour une demande sans date.
    show({ future: true });
    expect(await names()).toEqual(["Lave-vaisselle", "Lave-linge", "Sèche-linge"]);
    expect(screen.getByText("prévu dimanche 18 octobre")).toBeInTheDocument();
    expect(screen.getByText("prévu lundi 19 octobre")).toBeInTheDocument();
  });

  it("sous Hier : la demande lancée hier, même close, sans bouton", async () => {
    const done = { ...OPEN, id: 5, device: "washer", status: "done" as const, launched_on: "2026-10-16", planned_day: null };
    mockApi(DEVICES, [OPEN, done]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-16" />
      </I18nProvider>,
    );

    const row = (await screen.findByText("Lave-linge")).closest("li") as HTMLElement;
    expect(row).toHaveTextContent("Lave-lingeterminé");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Lave-vaisselle")).toBeNull(); // demande d'un autre jour
  });

  it("sous un jour : pas de date redite, seulement l'heure de fin souhaitée s'il y en a une", async () => {
    // 22/11/2026 : « au plus tard lundi 23 novembre » sous lundi, pour deux appareils demandés
    // ce jour-là sans échéance voulue.
    const plain = { ...OPEN, id: 1, device: "dishwasher", latest: "2026-10-19", planned_day: "2026-10-19" };
    const timed = { ...OPEN, id: 2, device: "washer", latest: "2026-10-19", planned_day: "2026-10-19", finish_hour: 12 };
    mockApi(DEVICES, [plain, timed]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-19" future />
      </I18nProvider>,
    );

    const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    await screen.findByText("Lave-vaisselle");
    // Demandée un jour d'avant : seulement ce jour-là (08/12/2026), pas son échéance.
    expect(row("Lave-vaisselle").querySelector(".requests-state")?.textContent).toBe("demandé samedi 17 octobre");
    expect(row("Lave-linge").querySelector(".requests-state")?.textContent).toBe(
      "demandé samedi 17 octobre · terminé avant 12h",
    );
    expect(screen.queryByText(/au plus tard/)).toBeNull();
  });

  it("dit qu'une demande déposée après le calcul du plan n'est pas encore calculée", async () => {
    // 22/11/2026 : lave-vaisselle demandé pour demain après le calcul de 22:59, absent de
    // « La journée » sans que rien ne le dise.
    const before = { ...OPEN, id: 1, device: "dishwasher", created_at: "2026-10-17T08:00:00Z" };
    const after = { ...OPEN, id: 2, device: "washer", created_at: "2026-10-17T21:30:00Z" };
    mockApi(DEVICES, [before, after]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" future computedAt="2026-10-17T20:59:00Z" />
      </I18nProvider>,
    );

    const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    await screen.findByText("Lave-linge");
    expect(row("Lave-linge").querySelector(".requests-state")?.textContent).toBe(
      "demandé samedi 17 octobre · pas encore calculé",
    );
    expect(row("Lave-vaisselle").querySelector(".requests-state")?.textContent).toBe("demandé samedi 17 octobre");
  });

  it("sous Semaine, une demande pas encore calculée garde sa date", async () => {
    // 11/12/2026 : chauffe-eau demandé pour le jeudi 17, dit seulement « pas encore calculé ».
    const on = { ...OPEN, id: 1, device: "dishwasher", created_at: "2026-10-17T21:30:00Z", latest: "2026-10-22" };
    const by = { ...on, id: 2, device: "washer", flexible: true };
    const asap = { ...on, id: 3, device: "dryer", latest: null };
    mockApi([...DEVICES, { key: "dryer", name: "Sèche-linge" }], [on, by, asap]);
    render(
      <I18nProvider>
        <RequestsSection computedAt="2026-10-17T20:59:00Z" />
      </I18nProvider>,
    );

    const state = (name: string) =>
      (screen.getByText(name).closest("li") as HTMLElement).querySelector(".requests-state")?.textContent;
    await screen.findByText("Lave-linge");
    expect(state("Lave-vaisselle")).toBe("pas encore calculé · prévu jeudi 22 octobre");
    expect(state("Lave-linge")).toBe("pas encore calculé · au plus tard jeudi 22 octobre");
    expect(state("Sèche-linge")).toBe("pas encore calculé");
  });

  it("dit quand aucune demande ne concerne le jour affiché", async () => {
    mockApi(DEVICES, [{ ...OPEN, planned_day: "2026-10-18" }]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-20" future />
      </I18nProvider>,
    );

    expect(await screen.findByText("Aucune demande ce jour-là.")).toBeInTheDocument();
  });

  it("dit « terminé » dès que les mesures voient le cycle, sans attendre le calcul", async () => {
    // 23/11/2026 : la tuile disait « lancé à 0h02, en cours », la demande « marqué comme lancé ».
    mockApi(DEVICES, [{ ...OPEN, cycle: "Lave-vaisselle", declared: true }]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today started={["Lave-vaisselle"]} />
      </I18nProvider>,
    );

    const row = (await screen.findByText("Lave-vaisselle")).closest("li") as HTMLElement;
    expect(row.querySelector(".requests-state")).toHaveTextContent("terminé");
    expect(within(row).queryByRole("button", { name: "Annuler le départ" })).toBeNull();
    expect(within(row).queryByRole("button", { name: "C'est lancé" })).toBeNull();
  });

  it("« Modifier » ouvre la feuille de la demande, déjà remplie, et change sa date et son heure", async () => {
    // 24/11/2026 : sous un jour à venir il ne restait qu'« Annuler » ; le formulaire, sorti du
    // panneau, se retrouve derrière « Modifier ».
    const user = userEvent.setup();
    const calls = mockApi(DEVICES, [{ ...OPEN, finish_hour: 6, flexible: true }]);
    render(
      <I18nProvider>
        <RequestsSection future day="2026-10-18" />
      </I18nProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "Modifier" }));
    const sheet = await screen.findByRole("dialog", { name: "Modifier la demande" });
    expect(await within(sheet).findByLabelText("Appareil")).toHaveValue("dishwasher");
    expect(within(sheet).getByLabelText("Jour")).toHaveValue("2026-10-18");
    expect(within(sheet).getByLabelText("Date")).toHaveValue("by"); // « au plus tard », gardé
    expect(within(sheet).getByLabelText(/Terminé avant/)).toHaveValue("6");

    await user.selectOptions(within(sheet).getByLabelText(/Terminé avant/), "12");
    await user.click(within(sheet).getByRole("button", { name: "Changer la date" }));
    const sent = calls.find((call) => call.url === "api/requests" && call.method === "POST");
    expect(sent?.body).toEqual({ device: "dishwasher", latest: "2026-10-18", flexible: true, finish_hour: 12 });
  });

  it("pas de « Modifier » pour une demande dont le cycle est lancé", async () => {
    mockApi(DEVICES, [{ ...OPEN, launched_on: "2026-10-18" }]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    expect(await screen.findByText("Lave-vaisselle")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Modifier" })).toBeNull();
  });

  it("sous Aujourd'hui, garde « Plus tard » les demandes placées un jour suivant", async () => {
    // 08/12/2026 : une vaisselle du soir reportée au lendemain disparaissait de la liste.
    mockApi(DEVICES, [
      { ...OPEN, id: 1, created_at: "2026-10-18T19:10:00Z", planned_day: "2026-10-19", start_min: 720, finish_hour: 19 },
      { ...OPEN, id: 2, device: "washer", created_at: "2026-10-18T08:00:00Z", latest: null, planned_day: "2026-10-22" },
      { ...OPEN, id: 3, device: "washer", created_at: "2026-10-18T07:00:00Z", latest: null, planned_day: "2026-10-18" },
    ]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    const later = await screen.findByRole("list", { name: "Demandes des jours suivants" });
    expect(screen.getByText("Plus tard")).toBeInTheDocument();
    const rows = within(later).getAllByRole("listitem");
    expect(rows.map((row) => row.querySelector(".requests-state")?.textContent)).toEqual([
      "demain vers 12h · terminé avant 19h",
      "jeudi 22 octobre",
    ]);
    // Rien ne s'y lance encore : « Modifier » et « Annuler » seulement.
    expect(within(rows[0]).getAllByRole("button").map((b) => b.textContent)).toEqual(["Modifier", "Annuler"]);
    // La demande du jour reste dans la liste du jour, seule.
    const today = screen.getByRole("list", { name: "Demandes en cours" });
    expect(within(today).getAllByRole("listitem")).toHaveLength(1);
  });

  it("pas de « Plus tard » sous un autre jour que celui d'aujourd'hui", async () => {
    mockApi(DEVICES, [{ ...OPEN, planned_day: "2026-10-20" }]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-19" future />
      </I18nProvider>,
    );

    expect(await screen.findByText("Aucune demande ce jour-là.")).toBeInTheDocument();
    expect(screen.queryByText("Plus tard")).toBeNull();
  });

  it("sous un jour, dit qu'une demande a été faite un jour d'avant, compté depuis le vrai jour", async () => {
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-10-18T20:00:00"));
    try {
      const requests = [
        { ...OPEN, id: 1, created_at: "2026-10-18T19:10:00", planned_day: "2026-10-19" },
        { ...OPEN, id: 2, device: "washer", created_at: "2026-10-17T19:10:00", planned_day: "2026-10-19" },
        { ...OPEN, id: 3, device: "washer", created_at: "2026-10-15T19:10:00", planned_day: "2026-10-19", finish_hour: 12 },
      ];
      mockApi(DEVICES, requests);
      // Sous Demain, le soir même : « demandé aujourd'hui », puis « hier », puis sa date.
      render(
        <I18nProvider>
          <RequestsSection day="2026-10-19" future />
        </I18nProvider>,
      );
      const list = await screen.findByRole("list", { name: "Demandes en cours" });
      expect(within(list).getAllByRole("listitem").map((row) => row.querySelector(".requests-state")?.textContent)).toEqual([
        "demandé aujourd'hui",
        "demandé hier",
        "demandé jeudi 15 octobre · terminé avant 12h",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne dit pas le jour de la demande faite le jour même", async () => {
    mockApi(DEVICES, [{ ...OPEN, created_at: "2026-10-18T07:00:00" }]);
    render(
      <I18nProvider>
        <RequestsSection day="2026-10-18" today />
      </I18nProvider>,
    );

    const row = (await screen.findByText("Lave-vaisselle")).closest("li") as HTMLElement;
    expect(row).not.toHaveTextContent("demandé");
  });

  it("ne montre rien sans appareil à lancer", async () => {
    const calls = mockApi([], []);
    renderSection();

    await vi.waitFor(() => expect(calls.length).toBe(2));
    expect(screen.queryByText("Mes demandes")).not.toBeInTheDocument();
  });
});
