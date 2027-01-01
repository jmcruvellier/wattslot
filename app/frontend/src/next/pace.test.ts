import { describe, expect, it } from "vitest";

import { fineOf, LAST, nextDue, Pace } from "./pace";

/** ``seconds`` d'images toutes les ``gap`` millisecondes. */
function play(pace: Pace, from: number, seconds: number, gap: number): number {
  let now = from;
  for (const end = from + seconds * 1000; now < end; now += gap) pace.beat(now);
  return now;
}

describe("cadence de la maison", () => {
  it("un appareil rapide garde tout, à 60 comme à 30 images par seconde", () => {
    const pace = new Pace();
    play(pace, play(pace, 0, 60, 16.7), 60, 33.3);
    expect(pace.level).toBe(0);
  });

  it("lent pour de bon : une étape après deux fenêtres", () => {
    const pace = new Pace();
    const now = play(pace, 0, 7, 55);
    expect(pace.level).toBe(0);
    play(pace, now, 3, 55);
    expect(pace.level).toBe(1);
  });

  it("quinze images régulières suffisent une fois allégé : rien ne s'arrête", () => {
    const pace = new Pace();
    play(pace, play(pace, 0, 9, 90), 300, 66.7);
    expect(pace.level).toBe(2);
  });

  it("sous quatorze, il allège encore, jusqu'à l'immobilité", () => {
    const pace = new Pace();
    play(pace, 0, 120, 90);
    expect(pace.level).toBe(LAST);
  });

  it("dès que la page suit, l'étape ne bouge plus", () => {
    const pace = new Pace();
    const now = play(pace, 0, 10, 55);
    play(pace, now, 900, 20);
    expect(pace.level).toBe(1);
  });

  it("une longue attente isolée, ou le chargement de la page, ne comptent pas", () => {
    const pace = new Pace();
    let now = play(pace, 0, 1.9, 300);
    for (let round = 0; round < 10; round += 1) now = play(pace, now, 3, 16.7) + 1500;
    expect(pace.level).toBe(0);
  });

  it("page cachée : le temps passé ne compte pas ; rouverte dix minutes après, une étape de mieux", () => {
    const pace = new Pace();
    const now = play(pace, 0, 10, 55);
    pace.pause();
    play(pace, now + 60_000, 5, 16.7);
    expect(pace.reopen(now + 65_000)).toBe(false);
    expect(pace.level).toBe(1);
    expect(pace.reopen(now + 700_000)).toBe(true);
    expect(pace.level).toBe(0);
  });

  it("un dessin en retard n'est pas rattrapé", () => {
    expect(nextDue(100, 125, 110)).toBe(225);
    expect(nextDue(100, 125, 400)).toBe(525);
  });

  it("le plein écran a son étape : quittée au retour, reprise la fois suivante", () => {
    const pace = new Pace();
    pace.widen(true, 0);
    play(pace, 0, 5, 200);
    expect(pace.level).toBe(1);
    pace.widen(false, 5000);
    expect(pace.level).toBe(0);
    pace.widen(true, 3_600_000);
    expect(pace.level).toBe(1);
    pace.widen(false, 3_700_000);
    pace.widen(true, 90_000_000); // un jour après : un nouvel essai
    expect(pace.level).toBe(0);
  });

  it("un réveil en plein écran n'y ramène pas la lenteur, sauf après un jour", () => {
    const pace = new Pace();
    pace.widen(true, 0);
    play(pace, 0, 5, 200);
    expect(pace.level).toBe(1);
    pace.reopen(700_000);
    expect(pace.level).toBe(1);
    pace.reopen(90_000_000);
    expect(pace.level).toBe(0);
  });

  it("un plein écran figé par une lenteur passagère retrouve son mouvement", () => {
    const pace = new Pace();
    pace.widen(true, 0);
    const now = play(pace, 0, 14, 200);
    const worst = pace.level;
    expect(worst).toBeGreaterThan(2);
    pace.widen(false, now);
    pace.widen(true, now + 60_000);
    expect(pace.level).toBe(worst);
    pace.widen(false, now + 70_000);
    pace.widen(true, now + 700_000);
    expect(pace.level).toBe(worst - 1);
  });

  it("finesse : entière à l'étape 0 et pour les petites toiles, réduite ensuite", () => {
    expect(fineOf("pool", 0, 679, 166)).toBe(1);
    expect(fineOf("pool", 1, 679, 166)).toBeCloseTo(1 / 2, 1);
    expect(fineOf("pool", 2, 679, 166)).toBeCloseTo(1 / 3, 1);
    expect(fineOf("plants", 1, 734, 257)).toBe(1);
    expect(fineOf("plants", LAST, 734, 257)).toBeCloseTo(1 / 2, 1);
    expect(fineOf("plants", 2, 250, 88)).toBe(1);
  });
});
