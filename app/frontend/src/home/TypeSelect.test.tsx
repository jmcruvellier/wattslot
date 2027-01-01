import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { CardsContext } from "../ui/cards";
import { choiceOf, kindChoice } from "./draft";
import { FAMILIES, NATURES } from "./natures";
import { DEVICE_KINDS } from "./types";
import TypeSelect from "./TypeSelect";

const OWN = [{ key: "nas", name: "Serveur", parent: "OtherLoad" as const }];

function Sample({ loads = false }: { loads?: boolean }) {
  const [value, setValue] = useState("Freezer");
  return (
    <>
      <TypeSelect label="Type d'appareil" loads={loads} types={loads ? [] : OWN} value={value} onChange={setValue} />
      <output>{value}</output>
    </>
  );
}

const show = (cards = true, loads = false) =>
  render(
    <I18nProvider>
      <CardsContext.Provider value={cards}>
        <Sample loads={loads} />
      </CardsContext.Provider>
    </I18nProvider>,
  );

describe("type d'appareil", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ parents: [], types: [], library: [], words: { Refrigerator: ["frigo", "fridge"] } }), { status: 200, headers: { "content-type": "application/json" } })),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("range chaque type dans une seule famille", () => {
    const listed = FAMILIES.flatMap((family) => family.types as string[]);
    expect([...listed].sort()).toEqual([...DEVICE_KINDS, ...NATURES].sort());
  });

  it("montre les familles, coche le type en cours, cherche par un mot courant sans accent", async () => {
    show();
    const user = userEvent.setup();
    const field = screen.getByRole("combobox", { name: "Type d'appareil" });
    expect(field).toHaveTextContent("Congélateur");
    await user.click(field);
    expect(screen.getByText("Cuisine")).toBeInTheDocument();
    expect(screen.getByText("Vos types")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Congélateur" })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("congel");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.keyboard("{Control>}a{/Control}frigo{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("Refrigerator");
    expect(field).toHaveFocus();
  });

  it("sans capteur : seulement ce qui consomme sans être piloté", async () => {
    show(true, true);
    await userEvent.click(screen.getByRole("combobox", { name: "Type d'appareil" }));
    expect(screen.getAllByRole("option")).toHaveLength(NATURES.length + 1);
    expect(screen.queryByText("Énergie")).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Lave-linge" })).not.toBeInTheDocument();
  });

  it("sur un téléphone : Tab passe de la recherche à la croix", async () => {
    vi.stubGlobal("innerWidth", 390);
    show();
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "Type d'appareil" }));
    const search = screen.getByRole("combobox", { name: "Chercher un type : frigo, clim…" });
    expect(search).not.toHaveFocus(); // le clavier ne cache pas la liste
    await user.tab();
    expect(search).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Fermer" })).toHaveFocus();
  });

  it("ancien design : la liste du navigateur", async () => {
    show(false);
    const field = screen.getByLabelText("Type d'appareil");
    expect(field.tagName).toBe("SELECT");
    await userEvent.selectOptions(field, "Hob");
    expect(screen.getByRole("status")).toHaveTextContent("Hob");
  });

  it("un choix dit le type que lit le calcul, et se relit", () => {
    expect(kindChoice("Hob", OWN)).toEqual({ kind: "OtherLoad", customType: null, nature: "Hob" });
    expect(kindChoice("Dryer", OWN)).toEqual({ kind: "Dryer", customType: null, nature: null });
    expect(kindChoice("custom:nas", OWN)).toEqual({ kind: "OtherLoad", customType: "nas", nature: null });
    for (const value of ["Hob", "Dryer", "custom:nas"]) expect(choiceOf(kindChoice(value, OWN))).toBe(value);
  });
});
