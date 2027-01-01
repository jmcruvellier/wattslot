// Annoncer pour un jour qu'un équipement sans capteur ne tournera pas, ou à quelles heures il
// tournera : le choix est gardé d'abord, puis le plan est recalculé.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import { forgetReads } from "./data";
import { DayUnmetered, useDayDevices, type DayDevice, type DayDevices } from "./DayUnmetered";
import { focusOf } from "./unmetered";
import { PanelContext, type Panel } from "./panel";
import { ShellContext, type Shell } from "./shell";

const DAY = "2026-12-31";
const device = (more: Partial<DayDevice> = {}): DayDevice => ({
  id: "four",
  name: "Four",
  icon: "Oven",
  usual: [[18, 20]],
  counted_kwh: 0,
  day_kwh: 2.1,
  length: 2,
  runs: null,
  told: [],
  told_kwh: 0,
  can_skip: false,
  can_run: true,
  can_move: true,
  can_cancel: false,
  shared_with: [],
  ...more,
});
const clim = (more: Partial<DayDevice> = {}) => device({ id: "clim", name: "Climatisation", icon: "AirConditioner", usual: [[4, 6]], counted_kwh: 3.1, day_kwh: 3.1, can_skip: true, ...more });

const open = vi.fn<(panel: Panel | null) => void>();
const text = () => document.body.textContent?.replace(/[\u00a0\u202f]/g, " ") ?? "";
const button = (name: string) => screen.queryByRole("button", { name });

function show(devices: DayDevice[], { day = DAY, first_hour = 0, run = 200, put = 200, focus = "" } = {}) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const [url, method] = [String(input), init?.method ?? "GET"];
      if (method !== "GET" || url === "api/planning/settled") sent.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
      const status = url === "api/planning/settled" ? run : method === "PUT" ? put : 200;
      return Response.json({ day, first_hour, devices } satisfies DayDevices, { status });
    }),
  );
  function Shown() {
    const data = useDayDevices(day);
    return data ? <DayUnmetered data={data} focus={focus ? { id: focus, times: false, at: 1 } : null} /> : <p>rien</p>;
  }
  render(
    <I18nProvider>
      <ShellContext.Provider value={{ today: "2026-12-30" } as unknown as Shell}>
        <PanelContext.Provider value={{ panel: null, open, go: () => undefined, navigate: () => undefined, leave: (act) => act() }}>
          <Shown />
        </PanelContext.Provider>
      </ShellContext.Provider>
    </I18nProvider>,
  );
  return sent;
}

beforeEach(() => {
  localStorage.setItem("wattslot.language", "fr");
  forgetReads();
  open.mockClear();
});

it("prévu d'habitude : ne tournera pas, gardé puis recalculé", async () => {
  const sent = show([clim()]);
  await screen.findByText("Climatisation");
  expect(text()).toContain("D'habitude de 4h à 6h");
  expect(text()).toContain("≈ 3,1 kWh comptés dans la prévision");
  expect(button("Tournera, Climatisation")).toBeVisible(); // les mêmes choix pour tous
  await userEvent.click(button("Ne tournera pas, Climatisation")!);
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent).toEqual([
    { method: "PUT", url: `api/unmetered/days/${DAY}/clim`, body: { runs: false } },
    { method: "GET", url: "api/planning/settled", body: null },
  ]);
});

it("rarement utilisé : tournera à ses heures, ou à d'autres, avec l'énergie de la durée choisie", async () => {
  const sent = show([device()]);
  await screen.findByText("Pas prévu ce jour-là");
  expect(text()).toContain("rarement utilisé récemment");
  await userEvent.click(button("Autre horaire, Four")!);
  expect(text()).toContain("≈ 2,1 kWh pour 2h");
  const [from, to] = screen.getAllByRole("combobox");
  expect([from, to].map((item) => (item as HTMLSelectElement).value)).toEqual(["18", "20"]);
  fireEvent.change(from, { target: { value: "12" } });
  expect((to as HTMLSelectElement).value).toBe("14"); // la durée est gardée
  fireEvent.change(to, { target: { value: "15" } });
  expect(text()).toMatch(/≈ 3,[12] kWh pour 3h/);
  await userEvent.click(button("Tournera de 12h à 15h")!);
  await waitFor(() => expect(sent[0]?.body).toEqual({ runs: true, start: 12, end: 15 }));
});

it("un second appui sur « Autre horaire » referme sans rien changer", async () => {
  const sent = show([device()]);
  const other = await screen.findByRole("button", { name: "Autre horaire, Four" });
  await userEvent.click(other);
  expect(other).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(other);
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(sent).toEqual([]);
});

it("aujourd'hui, une heure passée ne se propose plus", async () => {
  show([device({ usual: [[4, 6]] })], { day: "2026-12-30", first_hour: 21 });
  await userEvent.click(await screen.findByRole("button", { name: "Autre horaire, Four" }));
  const [from, to] = screen.getAllByRole("combobox");
  expect(within(from).getAllByRole("option")).toHaveLength(3); // 21h, 22h, 23h
  expect((from as HTMLSelectElement).value).toBe("21");
  fireEvent.change(from, { target: { value: "23" } });
  expect((to as HTMLSelectElement).value).toBe("24");
});

it("annoncé : le dit, et s'annule", async () => {
  const off = clim({ runs: false, told_kwh: 3.1, can_skip: false, can_run: false, can_move: false, can_cancel: true });
  const on = device({ runs: true, told: [[12, 15]], told_kwh: 3.2, can_run: false, can_cancel: true });
  const sent = show([off, on]);
  await screen.findByText("Ne tournera pas");
  expect(text()).toContain("≈ 3,1 kWh retirés de la prévision");
  expect(text()).toContain("Tournera de 12h à 15h≈ 3,2 kWh ajoutés, d'habitude de 18h à 20h");
  await userEvent.click(button("Annuler mon choix, Four")!);
  await waitFor(() => expect(sent[0]).toEqual({ method: "DELETE", url: `api/unmetered/days/${DAY}/four`, body: null }));
});

it("partage ou puissance inconnus : dit pourquoi, et où le préciser", async () => {
  const none = { can_skip: false, can_run: false, can_move: false };
  show([clim({ ...none, shared_with: ["Four"] }), device({ ...none, day_kwh: null })]);
  await screen.findByText(/leur répartition est inconnue/);
  expect(text()).toContain("Puissance inconnue");
  await userEvent.click(button("Modifier, Four")!);
  expect(open).toHaveBeenCalledWith({ kind: "unmetered", act: "edit", id: "four" });
});

it("calcul impossible : le choix est dit gardé ; refusé : l'échec est dit", async () => {
  show([clim()], { run: 503 });
  await userEvent.click(await screen.findByRole("button", { name: "Ne tournera pas, Climatisation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Votre choix est gardé");
});

it("choix refusé : rien n'est recalculé", async () => {
  const sent = show([clim()], { put: 409 });
  await userEvent.click(await screen.findByRole("button", { name: "Ne tournera pas, Climatisation" }));
  expect(await screen.findByRole("alert")).not.toHaveTextContent("gardé");
  expect(sent.map((one) => one.method)).toEqual(["PUT"]);
});

it("visé depuis la frise, son encart est mis en évidence", async () => {
  show([clim(), device()], { focus: focusOf("four") });
  await screen.findByText("Four");
  expect(document.querySelector("[data-focus]")).toHaveTextContent("Four");
});

it.each(["2026-12-29", "2027-01-06"])("%s : rien à annoncer", async (day) => {
  show([clim()], { day });
  expect(await screen.findByText("rien")).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});
