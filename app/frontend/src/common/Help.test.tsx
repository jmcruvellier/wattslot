// Aide contextuelle : au toucher, au clavier et au survol ; Échap ne ferme qu'elle.

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import Help from "./Help";

const shown = () => screen.queryByRole("tooltip");

it("ouvre l'explication d'un toucher, la décrit au bouton et la referme", () => {
  render(
    <I18nProvider>
      <Help text="Part couverte sans acheter." about="Autonomie" />
      <p>ailleurs</p>
    </I18nProvider>,
  );
  const button = screen.getByRole("button", { name: /Autonomie/ });
  expect(shown()).toBeNull();
  fireEvent.click(button);
  expect(shown()).toHaveTextContent("Part couverte sans acheter.");
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(button).toHaveAccessibleDescription("Part couverte sans acheter.");
  fireEvent.click(button);
  expect(shown()).toBeNull();
  fireEvent.click(button);
  fireEvent.pointerDown(screen.getByText("ailleurs"));
  expect(shown()).toBeNull();
});

it("Échap ferme la bulle sans atteindre le volet qui la contient", () => {
  const panel = vi.fn();
  document.addEventListener("keydown", panel);
  render(
    <I18nProvider>
      <Help text="Explication" about="Coût" label="Coût" />
    </I18nProvider>,
  );
  const button = screen.getByRole("button");
  fireEvent.click(button);
  fireEvent.keyDown(button, { key: "Escape" });
  expect(shown()).toBeNull();
  expect(panel).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: "Escape" });
  expect(panel).toHaveBeenCalledOnce();
  document.removeEventListener("keydown", panel);
});
