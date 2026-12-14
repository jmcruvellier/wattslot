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

function Harness({ initial, onSave }: { initial: WaterHeaterSettings | null; onSave: (s: WaterHeaterSettings) => void }) {
  const [settings, setSettings] = useState(initial);
  return (
    <WaterHeaterEditor
      settings={settings}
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
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input) === "api/home/temperature-sensors" ? Response.json(SENSORS) : new Response(null, { status: 404 }),
    );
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
    });
    await user.selectOptions(screen.getByLabelText("Appoint électrique"), "none");
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ backup_below: null }));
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
});
