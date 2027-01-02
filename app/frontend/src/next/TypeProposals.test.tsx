import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HomeDevice } from "../home/types";
import { I18nProvider } from "../i18n/I18nProvider";
import { CardsContext } from "../ui/cards";
import { forgetReads } from "./data";
import { EMPTY_HOUSE, HouseContext, kindOf, type House } from "./home";
import { PanelContext, type Panel } from "./panel";
import { ShellContext, type Shell } from "./shell";
import { GenericLink, TypeBanner, TypesPanel, useTypesProposed } from "./TypeProposals";

const device = (key: string, name: string, nature: HomeDevice["nature"] = null): HomeDevice => ({ key, kind: "OtherLoad", name, nature, sensors: [], capacity_kwh: null });
const open = vi.fn<(panel: Panel | null) => void>();
const reload = vi.fn();

const FOUND = {
  proposals: [
    { key: "tv", nature: "Television" },
    { key: "fridge", nature: "Refrigerator" },
    { key: "freezer", nature: "Freezer" },
  ],
};
const HOUSE: House = {
  ...EMPTY_HOUSE,
  ready: true,
  reload,
  devices: [
    device("tv", "TV du salon"),
    device("fridge", "Frigo"),
    device("freezer", "Congélateur"),
    device("desk", "Bureau"),
    device("shop", "Atelier"),
    { ...device("own", "Robot"), custom_type: "robot" },
  ],
};
// Énergie sur 30 jours : celle du bureau n'est pas mesurée.
const SHELL = {
  devices: {
    data: [
      { key: "shop", energy_kwh: 18.4 },
      { key: "desk", energy_kwh: null },
    ],
  },
} as unknown as Shell;

function show(content: React.ReactNode, found: unknown = FOUND, status = 200) {
  const sent: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        sent.push({ url: String(input), body: JSON.parse(String(init.body)) });
        return Response.json({ proposals: [] }, { status });
      }
      return Response.json(found);
    }),
  );
  render(
    <I18nProvider>
      <CardsContext.Provider value>
        <ShellContext value={SHELL}>
          <HouseContext value={HOUSE}>
            <PanelContext value={{ panel: null, open, go: () => undefined, navigate: () => undefined, leave: (run) => run() }}>{content}</PanelContext>
          </HouseContext>
        </ShellContext>
      </CardsContext.Provider>
    </I18nProvider>,
  );
  return sent;
}

beforeEach(() => {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  window.sessionStorage.clear();
  open.mockClear();
  reload.mockClear();
  forgetReads();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("le bandeau", () => {
  it("dit combien d'appareils préciser, ouvre la revue, et se ferme jusqu'à la prochaine visite", async () => {
    function Menu() {
      return <output>{useTypesProposed().count}</output>;
    }
    show(
      <>
        <Menu />
        <TypeBanner />
        <GenericLink />
      </>,
    );
    expect(await screen.findByText("Types proposés pour 3 appareils")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Voir les propositions" }));
    expect(open).toHaveBeenCalledWith({ kind: "types" });
    expect(screen.queryByText(/appareils en « Autre/)).not.toBeInTheDocument(); // le bandeau y mène déjà
    await userEvent.click(screen.getByRole("button", { name: "Plus tard" }));
    expect(screen.queryByText("Types proposés pour 3 appareils")).not.toBeInTheDocument();
    expect(screen.getByText("0")).toBeInTheDocument(); // la pastille du menu part avec lui
    await userEvent.click(screen.getByRole("button", { name: "5 appareils en « Autre consommation »" }));
    expect(open).toHaveBeenLastCalledWith({ kind: "types", manual: true });
  });

  it("rien à proposer : pas de bandeau", async () => {
    show(<TypeBanner />, { proposals: [] });
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
  });
});

describe("la revue", () => {
  it("range par famille, ne répète pas un nom qui dit déjà le type, et n'enregistre rien d'elle-même", async () => {
    const sent = show(<TypesPanel />);
    const rows = (await screen.findAllByRole("listitem")).map((row) => row.textContent);
    expect(rows).toEqual(["FrigoRéfrigérateur", "Congélateur", "TV du salonTélévision"]);
    expect(screen.getByRole("button", { name: "Autres appareils (2)", expanded: false })).toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it("applique les choix cochés, avec une correction, et retient ceux laissés tels quels", async () => {
    const sent = show(<TypesPanel />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("checkbox", { name: "TV du salon : Télévision" }));
    await user.click(screen.getByRole("combobox", { name: "Frigo : Réfrigérateur. Changer le type" }));
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Cave à vin" }));
    await user.click(screen.getByRole("button", { name: "Appliquer les 2 choix" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(null));
    expect(sent).toEqual([{ url: "api/home/natures", body: { choices: { tv: null, fridge: "WineCooler", freezer: "Freezer" } } }]);
    expect(reload).toHaveBeenCalled();
  });

  it("tout décocher : tout laisser inchangé, et le retenir ; « Autre consommation » décoche", async () => {
    const sent = show(<TypesPanel />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Tout décocher" }));
    expect(screen.getByRole("button", { name: "Tout laisser inchangé" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Tout cocher" }));
    await user.click(screen.getByRole("combobox", { name: "Frigo : Réfrigérateur. Changer le type" }));
    await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Autre consommation" }));
    expect(screen.getByRole("button", { name: "Appliquer les 2 choix" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Tout décocher" }));
    await user.click(screen.getByRole("button", { name: "Tout laisser inchangé" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toEqual({ choices: { tv: null, fridge: null, freezer: null } });
  });

  it("ne plus proposer : après confirmation, le serveur le retient", async () => {
    const sent = show(<TypesPanel />);
    await userEvent.click(await screen.findByRole("button", { name: "Ne plus proposer de types" }));
    expect(sent).toEqual([]);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Ne plus proposer de types" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(null));
    expect(sent.map((item) => item.url)).toEqual(["api/home/natures/off"]);
  });

  it("un échec garde les choix et le dit", async () => {
    show(<TypesPanel />, FOUND, 500);
    await userEvent.click(await screen.findByRole("button", { name: "Appliquer les 3 choix" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Réessayez");
    expect(open).not.toHaveBeenCalled();
  });
});

it("revenir au type proposé n'est plus une modification", async () => {
  show(<TypesPanel />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("combobox", { name: "Frigo : Réfrigérateur. Changer le type" }));
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Cave à vin" }));
  expect(screen.getByRole("status")).toHaveTextContent("Modifications non enregistrées");
  await user.click(screen.getByRole("combobox", { name: "Frigo : Cave à vin. Changer le type" }));
  await user.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Réfrigérateur" }));
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});

it("pendant l'enregistrement, les choix sont figés", async () => {
  show(<TypesPanel />);
  const row = (await screen.findByRole("checkbox", { name: "TV du salon : Télévision" })).closest(".nx-types-body");
  expect(row).not.toHaveAttribute("inert");
  // Seul l'enregistrement attend : une lecture qui passerait avant lui ne prend pas sa place.
  const read = vi.mocked(fetch).getMockImplementation()!;
  let answer: (response: Response) => void = () => undefined;
  vi.mocked(fetch).mockImplementation((input, init) => (init?.method === "POST" ? new Promise((resolve) => (answer = resolve)) : read(input, init)));
  await userEvent.click(screen.getByRole("button", { name: "Appliquer les 3 choix" }));
  await waitFor(() => expect(row).toHaveAttribute("inert"));
  answer(Response.json({ proposals: [] }));
  await waitFor(() => expect(open).toHaveBeenCalledWith(null));
});

describe("les autres appareils", () => {
  const pick = async (device: string, type: string) => {
    await userEvent.click(screen.getByRole("combobox", { name: device }));
    await userEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: type }));
  };

  it("dans la revue : un choix s'ajoute aux autres, et la section repliée le rappelle", async () => {
    const sent = show(<TypesPanel />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Autres appareils (2)" }));
    expect(screen.getByText("18,4 kWh sur 30 jours")).toBeInTheDocument();
    expect(screen.getAllByText(/sur 30 jours/)).toHaveLength(1); // sans mesure : rien, pas zéro
    await pick("Bureau : choisir un type", "Ordinateur");
    await user.click(screen.getByRole("button", { name: "Autres appareils (2)" }));
    expect(screen.getByRole("button", { name: "Autres appareils (2) · 1 choisi" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Appliquer les 4 choix" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    // L'atelier, laissé tel quel, n'est pas envoyé : ce n'est pas un refus.
    expect(sent[0].body).toEqual({ choices: { tv: "Television", fridge: "Refrigerator", freezer: "Freezer", desk: "Computer" } });
  });

  it("depuis le lien : aucun choisi d'avance, et seuls les choix faits partent", async () => {
    const sent = show(<TypesPanel manual />);
    const rows = (await screen.findAllByRole("listitem")).map((row) => row.querySelector("b")?.textContent);
    expect(rows).toEqual(["Atelier", "Bureau", "Congélateur", "Frigo", "TV du salon"]); // sans le type propre
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ne plus proposer de types" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Appliquer" })).toBeDisabled();
    await pick("Bureau : choisir un type", "Ordinateur");
    await pick("Atelier : choisir un type", "Chauffage");
    await userEvent.click(screen.getByRole("checkbox", { name: "Atelier : Chauffage" })); // décocher : plus choisi
    expect(screen.getByRole("combobox", { name: "Atelier : choisir un type" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Appliquer ce choix" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith(null));
    expect(sent).toEqual([{ url: "api/home/natures", body: { choices: { desk: "Computer" } } }]);
  });

  it("le lien reste sans proposition, par exemple après « Ne plus proposer »", async () => {
    show(<GenericLink />, { proposals: [] });
    expect(await screen.findByRole("button", { name: /5 appareils en/ })).toBeInTheDocument();
  });
});

it("l'icône suit le type précis", () => {
  const house = { ...HOUSE, devices: [device("a", "Frigo", "Refrigerator"), device("b", "Bureau")] };
  expect(kindOf(house, "a")).toBe("Refrigerator");
  expect(kindOf(house, "b")).toBe("OtherLoad");
});
