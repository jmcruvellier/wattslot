// Temps au-dessus des courbes : l'heure en cours est mise en évidence, jamais pâlie.

import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { DayWeather } from "./data";
import { dayReport } from "./testData";
import Timeline, { DayCurves } from "./Timeline";

// 700 px : un repère toutes les 3 heures, comme sur ordinateur.
vi.mock("./plotMath", async (load) => ({ ...(await load<typeof import("./plotMath")>()), useSize: () => [{ width: 700, height: 300, zoom: 1 }, () => {}] }));

type Hour = DayWeather["hours"][number];

/** Relevés jusqu'à 14 h, prévision ensuite ; ``past`` : heures commencées. */
function weather(now: number, changes: Record<number, Partial<Hour>> = {}): DayWeather {
  const at = (hour: number): Hour => ({ hour, condition: "sunny", temperature: 20, source: hour <= 14 ? "observed" : "forecast", past: hour <= now, night: false, ...changes[hour] });
  return {
    condition: "sunny",
    temperature_min: 10,
    temperature_max: 24,
    temperature_unit: "°C",
    hours: Array.from({ length: 24 }, (_, hour) => at(hour)),
    midnight: { ...at(0), source: "forecast", past: false },
    now: null,
  };
}

function marks(now: number | null, sky = weather(now ?? 24)) {
  const { container } = render(
    <I18nProvider>
      <DayCurves report={dayReport({ weather: sky })} now={now} label="Heure par heure" />
    </I18nProvider>,
  );
  const all = [...container.querySelectorAll<HTMLElement>(".nx-weather > span")];
  const named = (found: HTMLElement[]) => found.map((item) => item.querySelector("em")?.textContent);
  return {
    current: named(all.filter((item) => item.getAttribute("aria-current") === "time")),
    pale: named(all.filter((item) => item.hasAttribute("data-old"))),
    title: (hour: string) => all.find((item) => item.querySelector("em")?.textContent === hour)?.title,
  };
}

describe("temps de l'heure en cours", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
  });

  it("met en évidence l'heure en cours sans relevé, et dit toujours que c'est une prévision", () => {
    const { current, pale, title } = marks(15.33);
    expect(current).toEqual(["15h"]);
    expect(pale).toEqual([]);
    expect(title("15h")).toBe("Ensoleillé, prévision, sans relevé");
  });

  it("met aussi en évidence une heure en cours déjà relevée", () => {
    expect(marks(12.5).current).toEqual(["12h"]);
  });

  it("ne met rien en évidence entre deux repères, et pâlit l'heure passée restée sans relevé", () => {
    const { current, pale } = marks(16);
    expect(current).toEqual([]);
    expect(pale).toEqual(["15h"]);
  });

  it("à minuit, choisit 0h et non la fin de la journée", () => {
    expect(marks(0).current).toEqual(["0h"]);
  });

  it("ne met rien en évidence un autre jour", () => {
    expect(marks(null).current).toEqual([]);
  });

  it("ne met pas un tiret en évidence", () => {
    expect(marks(15.33, weather(15.33, { 15: { temperature: null } })).current).toEqual([]);
  });

  it("suit la même règle au-dessus du fil du jour", () => {
    const { container } = render(
      <I18nProvider>
        <Timeline report={dayReport({ weather: weather(15.33) })} view={undefined} rows={[]} now={15.33} />
      </I18nProvider>,
    );
    expect(container.querySelector('.nx-weather [aria-current="time"] em')).toHaveTextContent("15h");
    expect(container.querySelector(".nx-weather [data-old]")).toBeNull();
  });
});
