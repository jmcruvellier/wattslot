// La cause d'un jour : les bonnes heures, le bon fait, et rien de supposé.

import { describe, expect, it } from "vitest";

import { translate, type Params } from "../i18n/translate";
import { causeOf, hoursOf } from "./followCause";
import type { AccuracyItem, GapRange, GapReason } from "./data";

const t = (key: string, params?: Params) => translate("fr", key, params);
const range = (start_hour: number, end_hour: number, gap_kwh: number, reasons: GapReason[] = [], sense: GapRange["sense"] = null): GapRange => ({ start_hour, end_hour, gap_kwh, sense, reasons });
const item = (key: AccuracyItem["key"], gap: number, ranges: GapRange[]): AccuracyItem => ({ key, forecast: 10, measured: 10 + gap, gap, percent: 30, level: "poor", ranges });
const said = (one: AccuracyItem | undefined, madeAt: number | null = 1) => causeOf(one, madeAt, "fr", t).replaceAll("\u00a0", " ").replaceAll("\u202f", " ");

describe("la cause d'un jour moyen ou faible", () => {
  it("maison : la plage la plus forte dans le sens du jour, pas la première ni une contraire", () => {
    const ranges = [range(1, 2, 0.4, [{ code: "more", device: "Four", kwh: 1, planned_kwh: 0.5 }]), range(8, 9, -3, [{ code: "absent", device: "Lave-linge", kwh: 0, planned_kwh: 3 }]), range(15, 17, 1.8, [{ code: "unplanned", device: "Lave-vaisselle", kwh: 1.2, planned_kwh: 0 }])];
    expect(said(item("consumption", 1.5, ranges))).toBe("De 15h à 17h, Lave-vaisselle a tourné sans que ce soit prévu.");
  });

  it("le fait qui explique le plus ; la part non attribuée ne prend que le reste", () => {
    const reasons: GapReason[] = [{ code: "more", device: "Four", kwh: 2, planned_kwh: 1.8 }, { code: "moved", device: "Lave-linge", kwh: 1.5, planned_kwh: 0 }, { code: "unattributed", kwh: 3, total_kwh: 6 }];
    expect(said(item("consumption", 2, [range(9, 11, 2, reasons)]))).toBe("De 9h à 11h, Lave-linge a tourné à une autre heure que prévu.");
    expect(said(item("consumption", 5, [range(9, 11, 5, reasons)]))).toContain("n'est attribuée à aucun appareil suivi");
  });

  it("un appareil seulement en marche n'est pas dit responsable, et un nom long garde sa place", () => {
    expect(said(item("consumption", 2, [range(9, 11, 2, [{ code: "running", device: "Four", kwh: 2 }])]))).toContain("Four était en marche ; son rôle est incertain.");
    expect(said(item("consumption", 1, [range(9, 11, 1, [{ code: "running", device: "Four", kwh: 2 }, { code: "unattributed", kwh: 3, total_kwh: 5 }])]))).toContain("n'est attribuée à aucun appareil suivi");
    const device = "Radiateur électrique de la chambre du fond";
    expect(said(item("consumption", 2, [range(9, 11, 2, [{ code: "unplanned", device, kwh: 2 }])]))).toBe(`9h – 11h : ${device}`);
  });

  it("soleil : les heures et le sens, sans parler du temps", () => {
    expect(said(item("production", -4, [range(9, 10, 1), range(11, 14, -3)]))).toBe("Moins de production que prévu, surtout de 11h à 14h.");
  });

  it("batterie : la charge réseau avant le reste, confirmée seulement si c'est gardé", () => {
    const charge = (more: Partial<GapReason> = {}) => item("battery", 34, [range(2, 6, 3.97, [{ code: "grid_charge", kwh: 3.97, planned_kwh: 0, ...more }], "charged"), range(13, 15, -5, [], "discharge_more")]);
    expect(said(charge())).toBe("Chargée depuis le réseau de 2h à 6h (4 kWh), absente de la prévision de 0h01.");
    expect(said(item("battery", 20, [range(2, 3, 0.6, [{ code: "grid_charge", kwh: 0.6, planned_kwh: 0 }], "charged"), range(13, 15, -5, [], "discharge_more")]))).toContain("De 13h à 15h");
    expect(said(item("battery", 20, [range(2, 4, 2, [{ code: "grid_charge", kwh: 0.4, planned_kwh: 0 }], "charged"), range(13, 15, -4, [], "discharge_more")]))).toContain("De 13h à 15h");
    expect(said(charge({ decision: "set" }))).toBe("Charge réseau confirmée de 2h à 6h (4 kWh), absente de la prévision de 0h01.");
    expect(said(charge(), null)).toContain("absente de la première prévision");
    expect(said(charge({ planned_kwh: 1, decision: "set" }))).toBe("Plus chargée depuis le réseau que prévu de 2h à 6h : 4 kWh au lieu de 1 kWh.");
    expect(said(item("battery", 20, [range(13, 15, -5, [], "discharge_more")]))).toBe("De 13h à 15h : elle s'est plus déchargée que prévu.");
  });

  it("les heures marquées : celles de la cause, et pour la batterie celles où son écart s'est creusé", () => {
    expect(hoursOf(item("consumption", 3, [range(0, 2, 1.5), range(4, 6, 2.9), range(20, 22, -4)]), [])).toEqual({ from: 4, to: 6 });
    const level = (values: Record<number, number | null>) => Array.from({ length: 24 }, (_, hour) => (hour in values ? values[hour] : 0));
    const ranges = [range(2, 6, 4), range(13, 15, -5)];
    // La plus forte a rapproché la batterie de ce qui était prévu : c'est l'autre qui a creusé l'écart.
    expect(hoursOf(item("battery", 20, ranges), level({ 5: 60, 12: 60, 14: 10 }), false)).toEqual({ from: 2, to: 6 });
    // Mais jamais d'autres heures que celles de la cause écrite.
    expect(hoursOf(item("battery", 20, ranges), level({ 5: 60, 12: 60, 14: 10 }))).toBeNull();
    // Un niveau inconnu ne vaut pas zéro ; à minuit, l'écart part de la première heure.
    expect(hoursOf(item("battery", 20, [range(13, 15, -5)]), level({ 12: null, 14: 10 }))).toBeNull();
    expect(hoursOf(item("battery", 20, [range(0, 3, 5)]), level({ 0: 15, 2: 8 }))).toBeNull();
    expect(hoursOf(item("battery", 20, [range(0, 3, 5)]), level({ 0: 5, 2: 18 }))).toEqual({ from: 0, to: 3 });
    expect(hoursOf(item("battery", 20, [range(13, 15, -5)]), level({ 12: 60, 14: 10 }))).toBeNull();
    expect(hoursOf(item("consumption", 2, []), [])).toBeNull();
    expect(hoursOf(undefined, [])).toBeNull();
  });

  it("sans fait connu, la cause est dite inconnue", () => {
    expect(said(undefined)).toBe("Cause inconnue.");
    expect(said(item("consumption", 2, [range(9, 11, -2)]))).toBe("Cause inconnue.");
    expect(said(item("consumption", 2, [range(9, 11, 2)]))).toBe("Surtout de 9h à 11h. Cause inconnue.");
  });
});
