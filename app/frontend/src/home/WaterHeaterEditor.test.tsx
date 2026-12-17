import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../i18n/I18nProvider";
import type { WaterHeaterSettings } from "./configuration";
import WaterHeaterEditor from "./WaterHeaterEditor";

const SENSORS = [
  { entity_id: "sensor.outdoor", name: "Dehors", unit: "°C", roles: [], resets_daily: false },
  { entity_id: "sensor.garage", name: null, unit: "°C", roles: [], resets_daily: false },
];

const LEARNED = {
  available: true,
  reason: null,
  source: "sensor",
  cycles: 21,
  temperature_min: 4,
  temperature_max: 13,
  measured_slope: true,
  points: [
    { temperature: 0, minutes: 210, energy_kwh: 2.4 },
    { temperature: 15, minutes: 90, energy_kwh: 1.1 },
  ],
};

let learning: Record<string, unknown> = LEARNED;

function Harness({
  initial,
  saved = null,
  onSave,
}: {
  initial: WaterHeaterSettings | null;
  saved?: WaterHeaterSettings | null;
  onSave: (s: WaterHeaterSettings) => void;
}) {
  const [settings, setSettings] = useState(initial);
  return (
    <WaterHeaterEditor
      settings={settings}
      saved={saved}
      deviceKey="heater"
      name="Chauffe-eau"
      onChange={(next) => {
        setSettings(next);
        onSave(next);
      }}
    />
  );
}

describe("réglages du chauffe-eau (issue 455)", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    learning = LEARNED;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url === "api/home/temperature-sensors") return Response.json(SENSORS);
      if (url === "api/home/water-heater/heater/learning") return Response.json(learning);
      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("à résistance par défaut : seul le type se règle", () => {
    render(
      <I18nProvider>
        <Harness initial={null} onSave={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("Type")).toHaveValue("ResistiveWaterHeater");
    expect(screen.queryByLabelText("Air aspiré")).toBeNull();
    expect(screen.queryByLabelText("Sonde de cet air")).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled(); // pas de capteurs lus pour rien
  });

  it("thermodynamique : air aspiré, sonde de HA et appoint automatique", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <I18nProvider>
        <Harness initial={null} onSave={onSave} />
      </I18nProvider>,
    );

    await user.selectOptions(screen.getByLabelText("Type"), "HeatPumpWaterHeater");
    expect(screen.getByLabelText("Air aspiré")).toHaveValue("OutdoorAir");
    // Les capteurs de température de HA, nommés, après « aucune ».
    await screen.findByRole("option", { name: "Dehors (sensor.outdoor)" });
    expect(screen.getByRole("option", { name: "aucune : la prévision météo" })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Sonde de cet air"), "sensor.outdoor");
    await user.selectOptions(screen.getByLabelText("Appoint électrique"), "below");
    expect(screen.getByLabelText("Seuil de l'appoint (°C)")).toHaveValue("-5");

    expect(onSave).toHaveBeenLastCalledWith({
      type: "HeatPumpWaterHeater",
      air: "OutdoorAir",
      air_sensor: "sensor.outdoor",
      backup_below: -5,
      min_gap_hours: null,
    });
    await user.selectOptions(screen.getByLabelText("Appoint électrique"), "none");
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ backup_below: null }));
  });

  it("écart entre deux chauffes, quel que soit le type", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <I18nProvider>
        <Harness initial={null} onSave={onSave} />
      </I18nProvider>,
    );

    expect(screen.getByLabelText("Écart entre deux chauffes")).toHaveValue("none");
    expect(screen.queryByLabelText("Écart minimal (heures)")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Écart entre deux chauffes"), "min");
    expect(screen.getByLabelText("Écart minimal (heures)")).toHaveValue("12");
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ type: "ResistiveWaterHeater", min_gap_hours: 12 }));
    await user.selectOptions(screen.getByLabelText("Écart entre deux chauffes"), "none");
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ min_gap_hours: null }));
  });

  it("une sonde enregistrée que HA ne propose plus reste affichée", async () => {
    render(
      <I18nProvider>
        <Harness
          initial={{ type: "HeatPumpWaterHeater", air: "IndoorAir", air_sensor: "sensor.removed", backup_below: null }}
          onSave={vi.fn()}
        />
      </I18nProvider>,
    );

    await screen.findByRole("option", { name: "Dehors (sensor.outdoor)" });
    expect(screen.getByLabelText("Sonde de cet air")).toHaveValue("sensor.removed");
    expect(screen.getByLabelText("Air aspiré")).toHaveValue("IndoorAir");
  });

  it("montre la durée de chauffe apprise, d'après les réglages enregistrés (lot 2)", async () => {
    const saved: WaterHeaterSettings = {
      type: "HeatPumpWaterHeater",
      air: "OutdoorAir",
      air_sensor: "sensor.outdoor",
      backup_below: null,
    };
    render(
      <I18nProvider>
        <Harness initial={saved} saved={saved} onSave={vi.fn()} />
      </I18nProvider>,
    );

    expect(await screen.findByText("vers 0 °C : environ 3h30 (2,4 kWh)")).toBeInTheDocument();
    expect(screen.getByText("vers 15 °C : environ 1h30 (1,1 kWh)")).toBeInTheDocument();
    expect(screen.getByText(/D'après 21 cycles mesurés, entre 4 et 13 °C relevés par la sonde\./)).toBeInTheDocument();
    expect(screen.queryByText(/courbe habituelle/)).toBeNull();
  });

  it("dit comment la prévision est recalée sur la sonde (issue 464)", async () => {
    const saved: WaterHeaterSettings = { type: "HeatPumpWaterHeater", air: "OutdoorAir", air_sensor: "sensor.outdoor", backup_below: null };
    const shown = async (air_fit: Record<string, unknown>) => {
      learning = { ...LEARNED, air_fit };
      const view = render(
        <I18nProvider>
          <Harness initial={saved} saved={saved} onSave={vi.fn()} />
        </I18nProvider>,
      );
      await screen.findByText(/D'après 21 cycles mesurés/);
      const text = document.querySelector(".water-heater-learning small")?.textContent ?? "";
      view.unmount();
      return text;
    };

    // Une sonde dans un abri, qui suit l'extérieur : son écart.
    expect(await shown({ follows: true, gap: 3.3, at_0: 3.3, at_15: 18.3, days: 30 })).toContain(
      "La sonde lit en moyenne 3,3 °C de plus que dehors (Open-Meteo, 30 jours de relevés) : la prévision est recalée d'autant, heure par heure.",
    );
    expect(await shown({ follows: true, gap: -1.2, at_0: -1.2, at_15: 13.8, days: 12 })).toContain("1,2 °C de moins que dehors");
    // Une cave qui amortit l'extérieur : deux exemples.
    expect(await shown({ follows: false, gap: 4, at_0: 11, at_15: 14, days: 30 })).toContain(
      "La sonde varie moins que dehors (vers 11 °C quand il fait 0 °C, 14 °C à 15 °C) : la prévision est recalée d'après 30 jours de relevés.",
    );
  });

  it("dit quand l'aperçu attend un enregistrement, ou pourquoi il manque", async () => {
    const user = userEvent.setup();
    learning = { ...LEARNED, available: false, reason: "no_cycles", points: [] };
    const saved: WaterHeaterSettings = { type: "HeatPumpWaterHeater", air: "OutdoorAir", air_sensor: null, backup_below: null };
    render(
      <I18nProvider>
        <Harness initial={saved} saved={saved} onSave={vi.fn()} />
      </I18nProvider>,
    );

    expect(await screen.findByText("Pas encore de cycle mesuré pour ce chauffe-eau.")).toBeInTheDocument();
    // Une autre sonde choisie, pas encore enregistrée : l'aperçu attend.
    await user.selectOptions(await screen.findByLabelText("Sonde de cet air"), "sensor.outdoor");
    expect(screen.getByText("Enregistrez les réglages pour voir ce que WattSlot a appris.")).toBeInTheDocument();
  });
});
