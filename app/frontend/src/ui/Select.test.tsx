import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { CardsContext } from "./cards";
import Select from "./Select";

function Sample({ count }: { count: number }) {
  const [value, setValue] = useState("");
  return (
    <>
      <Select aria-label="Capteur" value={value} onChange={(event) => setValue(event.target.value)}>
        <option value="">aucun</option>
        {Array.from({ length: count }, (_, i) => (
          <option key={i} value={`sensor.prise_${i}`}>
            {`Énergie de la prise ${i} (sensor.prise_${i})`}
          </option>
        ))}
      </Select>
      <output>{value}</output>
    </>
  );
}

const show = (count: number, cards = true) =>
  render(
    <I18nProvider>
      <CardsContext.Provider value={cards}>
        <Sample count={count} />
      </CardsContext.Provider>
    </I18nProvider>,
  );

describe("Select", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });
  afterEach(() => vi.restoreAllMocks());

  it("reste la liste du navigateur : ancien design, ou peu de choix", () => {
    const { unmount } = show(40, false);
    expect(screen.getByRole("combobox").tagName).toBe("SELECT");
    unmount();
    show(5);
    expect(screen.getByRole("combobox").tagName).toBe("SELECT");
  });

  it("longue liste : cherche sans accent, choisit au clavier, rend le focus", async () => {
    show(300);
    const user = userEvent.setup();
    const field = screen.getByRole("combobox", { name: "Capteur" });
    expect(field).toHaveTextContent("aucun");
    field.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")).toHaveLength(100);
    expect(screen.getByText(/301 résultats/)).toBeInTheDocument();
    await user.keyboard("energie 12");
    expect(screen.getAllByRole("option")[0]).toHaveTextContent("Énergie de la prise 12");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("sensor.prise_112");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).toHaveFocus();
  });

  it("longue liste : Échap ferme sans rien changer, et rien de trouvé se dit", async () => {
    show(40);
    const user = userEvent.setup();
    const field = screen.getByRole("combobox", { name: "Capteur" });
    await user.click(field);
    await user.keyboard("chaudière");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).toHaveTextContent("aucun");
    expect(field).toHaveFocus();
  });
});
