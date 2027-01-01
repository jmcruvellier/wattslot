import { describe, expect, it } from "vitest";

import { LAST, nextDue, Pace } from "./pace";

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

  it("lent pour de bon : une étape après deux fenêtres, jusqu'à l'immobilité", () => {
    const pace = new Pace();
    const now = play(pace, 0, 7, 55);
    expect(pace.level).toBe(0);
    const later = play(pace, now, 3, 55);
    expect(pace.level).toBe(1);
    play(pace, later, 60, 55);
    expect(pace.level).toBe(LAST);
  });

  it("très lent : le ciel s'arrête sans attendre", () => {
    const pace = new Pace();
    play(pace, 0, 7, 800);
    expect(pace.level).toBe(2);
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

  it("au retour du plein écran, l'étape d'avant revient, jamais une plus basse", () => {
    const pace = new Pace();
    play(pace, 0, 7, 800);
    expect(pace.restore(3)).toBe(false);
    expect(pace.restore(0)).toBe(true);
    expect(pace.level).toBe(0);
  });
});
