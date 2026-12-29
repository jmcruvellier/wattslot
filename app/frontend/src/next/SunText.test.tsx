import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { TODAY, TOMORROW } from "../plan/testViews";
import type { DayView } from "../plan/types";
import { SunText } from "./notices";

const text = (weather: Partial<DayView["weather"]>, view: DayView = TOMORROW) =>
  render(
    <I18nProvider>
      <SunText view={{ ...view, weather: { ...view.weather, ...weather } }} />
    </I18nProvider>,
  ).container.textContent;

beforeEach(() => localStorage.setItem("wattslot.language", "fr"));

describe("ligne du soleil d'un jour", () => {
  it("nomme la production une seule fois quand ses heures favorables sont dites", () => {
    expect(text({ quality: "sunny", today_gap_percent: -44 })).toMatch(/^Production solaire favorable de \S+ à \S+ · 44 % de moins qu'aujourd'hui$/);
  });

  it("garde le sujet quand l'écart est seul", () => {
    expect(text({ quality: "cloudy", today_gap_percent: -44 })).toBe("44 % de soleil de moins qu'aujourd'hui");
    expect(text({ quality: "cloudy", today_gap_percent: 12 })).toBe("12 % de soleil de plus qu'aujourd'hui");
    expect(text({ quality: "cloudy", today_gap_percent: 0 }, TODAY)).toBe("Autant de soleil qu'aujourd'hui");
  });
});
