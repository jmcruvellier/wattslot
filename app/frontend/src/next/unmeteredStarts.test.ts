import { describe, expect, it } from "vitest";

import { dayReport } from "./testData";
import { unmeteredStarts } from "./unmetered";

const run = (start_hour: number, end_hour: number, id = "a") => ({ id, device: id === "a" ? "Climatisation" : "Four", icon: "Heater", start_hour, end_hour });
const bar = (start_hour: number, end_hour: number, more = {}) => ({ start_hour, end_hour, energy_kwh: 2.9, planned: false, ...more });
const row = (bars: ReturnType<typeof bar>[], devices = ["a"], names = ["Climatisation"]) => ({ key: `unmetered:${devices.join("+")}`, devices, names, icon: "Heater" as const, bars, planned_hours: {}, cost_eur: null });

/** Bilan dont les heures sont mesurées jusqu'à ``until``. */
const report = (until: number, ...unmetered_rows: ReturnType<typeof row>[]) => {
  const found = dayReport({ when: "today", unmetered_rows });
  return { ...found, hours: Array.from({ length: 24 }, (_, hour) => ({ ...found.hours[0], hour, measured: hour < until })) };
};
const said = (...args: Parameters<typeof unmeteredStarts>) => unmeteredStarts(...args).map((item) => [item.name, item.start, item.state]);

describe("équipements sans capteur sur la ligne d'un jour", () => {
  it("annoncé, puis estimé à l'heure réelle, même en avance ou en retard", () => {
    expect(said([run(4, 6)], report(3), 200)).toEqual([["Climatisation", 4, "told"]]);
    const late = row([bar(4, 6, { start_min: 255, end_min: 360 })]);
    expect(said([run(4, 6)], report(13, late), 790)).toEqual([["Climatisation", 4.25, "estimated"]]);
    const early = row([bar(4, 6, { start_min: 210, end_min: 345 })]);
    expect(said([run(4, 6)], report(13, early), 790)).toEqual([["Climatisation", 3.5, "estimated"]]);
    // Sans quart d'heure mesuré, l'heure entière.
    expect(said([run(4, 6)], report(13, row([bar(4, 6)])), 790)).toEqual([["Climatisation", 4, "estimated"]]);
  });

  it("rien ne le montre : non confirmé, seulement si ses heures sont mesurées", () => {
    expect(said([run(4, 6)], report(13), 790)).toEqual([["Climatisation", 4, "unseen"]]);
    expect(said([run(4, 6)], report(5), 361)).toEqual([["Climatisation", 4, "told"]]);
    expect(said([run(4, 6)], undefined, 790)).toEqual([["Climatisation", 4, "told"]]);
    expect(said([run(4, 6)], report(24), null)).toEqual([["Climatisation", 4, "unseen"]]);
  });

  it("à chaque plage son état : le matin ne confirme pas le soir", () => {
    const day = report(23, row([bar(4, 6)]));
    expect(said([run(4, 6), run(19, 21)], day, 1390)).toEqual([["Climatisation", 19, "unseen"], ["Climatisation", 4, "estimated"]]);
    expect(said([run(4, 6), run(19, 21)], report(13, row([bar(4, 6)])), 790)).toEqual([["Climatisation", 19, "told"], ["Climatisation", 4, "estimated"]]);
  });

  it("en marche : l'annonce seule, pas deux fois", () => {
    expect(said([run(4, 6)], report(5, row([bar(4, 5), bar(5, 6, { planned: true })])), 310)).toEqual([["Climatisation", 4, "told"]]);
    expect(said([run(4, 6)], report(6, row([bar(4, 6)])), 360)).toEqual([["Climatisation", 4, "estimated"]]); // la minute de fin
  });

  it("deux annonces qui se suivent : la seconde ne cache pas la première", () => {
    const two = [run(4, 6), run(6, 8)];
    const wanted = [["Climatisation", 6, "told"], ["Climatisation", 4, "estimated"]];
    expect(said(two, report(6, row([bar(4, 6, { start_min: 240, end_min: 375 })])), 390)).toEqual(wanted);
    expect(said(two, report(7, row([bar(4, 7)])), 435)).toEqual(wanted);
  });

  it("une heure absente du bilan n'est pas une heure mesurée", () => {
    const day = report(13);
    expect(said([run(4, 6)], { ...day, hours: day.hours.filter((item) => item.hour !== 5) }, 790)).toEqual([["Climatisation", 4, "told"]]);
  });

  it("une habitude jamais annoncée, et plusieurs équipements d'une même barre", () => {
    expect(said([], report(24, row([bar(4, 6)])), null)).toEqual([["Climatisation", 4, "estimated"]]);
    const both = row([bar(19, 21)], ["a", "b"], ["Climatisation", "Four"]);
    expect(said([run(19, 21, "b")], report(24, both), null)).toEqual([["Climatisation + Four", 19, "estimated"]]);
  });
});
