import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { glide, useGlide, type Course } from "./glide";

describe("glide", () => {
  it("rejoint la cible sans la dépasser, puis s'arrête dessus", () => {
    let course: Course = { at: 0.8, speed: 0 };
    for (let frame = 0; frame < 300; frame += 1) {
      const next = glide(course, 0.2, 1 / 60);
      expect(next.at).toBeLessThanOrEqual(course.at);
      expect(next.at).toBeGreaterThanOrEqual(0.2);
      course = next;
    }
    expect(course).toEqual({ at: 0.2, speed: 0 });
  });

  it("une page restée cachée longtemps retrouve aussitôt la bonne valeur", () => {
    expect(glide({ at: 0.8, speed: -1 }, 0.2, 3600)).toEqual({ at: 0.2, speed: 0 });
  });

  it("une cible qui change en route garde l'élan", () => {
    const course = glide({ at: 0, speed: 0 }, 1, 0.3);
    expect(course.speed).toBeGreaterThan(0);
    expect(glide(course, 0, 1 / 60).at).toBeGreaterThan(course.at);
  });
});

describe("useGlide", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const start = (first: number | null) => renderHook(({ value }) => useGlide(value), { initialProps: { value: first } });

  it("la première valeur s'affiche aussitôt, la suivante peu à peu", () => {
    const { result, rerender } = start(0.2);
    expect(result.current).toBe(0.2);
    rerender({ value: 0.8 });
    act(() => vi.advanceTimersByTime(400));
    expect(result.current).toBeGreaterThan(0.2);
    expect(result.current).toBeLessThan(0.8);
    act(() => vi.advanceTimersByTime(5000));
    expect(result.current).toBe(0.8);
  });

  it("sans relevé, rien ; au retour, la valeur sans détour", () => {
    const { result, rerender } = start(0.2);
    rerender({ value: null });
    expect(result.current).toBeNull();
    rerender({ value: 0.8 });
    act(() => vi.advanceTimersByTime(20));
    expect(result.current).toBe(0.8);
  });

  it("saute si l'appareil demande moins de mouvement", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { result, rerender } = start(0.2);
    rerender({ value: 0.8 });
    act(() => vi.advanceTimersByTime(20));
    expect(result.current).toBe(0.8);
  });
});
