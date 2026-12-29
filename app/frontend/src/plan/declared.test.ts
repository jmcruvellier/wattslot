import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmEnd, confirmStart, forgetStarts, withdrawStart } from "./declared";
import { REREAD_MS, rereading, RUN_EVENT } from "./planView";

function mockApi(status = 201): string[] {
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (status >= 400) return new Response(null, { status });
    return init?.method === "DELETE" ? new Response(null, { status: 204 }) : Response.json({}, { status });
  });
  return calls;
}

describe("« C'est lancé »", () => {
  afterEach(() => {
    forgetStarts();
    vi.restoreAllMocks();
  });

  it("relance le calcul pour un cycle qui n'est pas le premier de la journée", async () => {
    // 20/11/2026 : seconde charge de sèche-linge déclarée ; les blocs prévus restaient ceux du
    // calcul d'avant jusqu'à l'heure suivante.
    const calls = mockApi();
    await confirmStart({ cycle: "Sèche Linge #2" });
    await vi.waitFor(() => expect(calls).toEqual(["POST api/planning/launched", "POST api/planning/run"]));
  });

  it("ne relance pas le calcul pour le premier cycle : le plan n'en est pas changé", async () => {
    const calls = mockApi();
    await confirmStart({ cycle: "Sèche Linge" });
    await withdrawStart({ cycle: "Sèche Linge" });
    expect(calls).toEqual(["POST api/planning/launched", "DELETE api/planning/launched/S%C3%A8che%20Linge"]);
  });

  it("relance aussi le calcul au retour en arrière d'un cycle suivant", async () => {
    const calls = mockApi();
    await withdrawStart({ cycle: "Lave-linge #3", request: "app-4" });
    await vi.waitFor(() => expect(calls).toEqual(["DELETE api/planning/launched/Lave-linge%20%233?uid=app-4", "POST api/planning/run"]));
  });

  it("ne lance pas de calcul si la confirmation échoue", async () => {
    const calls = mockApi(500);
    await confirmStart({ cycle: "Sèche Linge #2" });
    expect(calls).toEqual(["POST api/planning/launched"]);
  });

  it("une confirmation à la fois : la seconde, partie avant la réponse, est ignorée", async () => {
    const calls = mockApi();
    await Promise.all([confirmStart({ cycle: "Lave-linge", request: "app-1" }), confirmStart({ cycle: "Sèche-linge", request: "app-2" })]);
    expect(calls).toEqual(["POST api/planning/launched"]);
  });
});

describe("« Fait »", () => {
  afterEach(() => {
    forgetStarts();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("ne lance le calcul qu'une fois les écrans relus, ou au bout de trois secondes", async () => {
    vi.useFakeTimers();
    const calls = mockApi();
    let read: () => void = () => undefined;
    const screen = (event: Event) => rereading(event, new Promise<void>((resolve) => (read = resolve)));
    window.addEventListener(RUN_EVENT, screen);
    try {
      expect(await confirmEnd(1, { cycle: "Sèche-linge" })).toBe(true);
      await vi.advanceTimersByTimeAsync(REREAD_MS / 2);
      expect(calls).toEqual(["POST api/requests/1/done"]);
      read();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(["POST api/requests/1/done", "POST api/planning/run"]);

      await confirmEnd(2, { cycle: "Lave-linge" });
      await vi.advanceTimersByTimeAsync(REREAD_MS);
      expect(calls.slice(2)).toEqual(["POST api/requests/2/done", "POST api/planning/run"]);
    } finally {
      window.removeEventListener(RUN_EVENT, screen);
    }
  });

  it("dit non quand le serveur refuse", async () => {
    mockApi(500);
    expect(await confirmEnd(1, { cycle: "Sèche-linge" })).toBe(false);
  });
});
