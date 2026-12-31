// Fiche d'un appareil de « Ma maison » : ses réglages du calcul, puis, repliés, ses capteurs, son
// nom et son type, et le retrait de la maison. Un appareil proposé par Home Assistant mais pas
// encore suivi s'y ajoute. Chaque capteur se remplace par une liste des entités de HA dont
// l'unité convient à son rôle. Un seul « Enregistrer » : la maison (/api/home) si son nom, son
// type ou ses capteurs changent, puis ses réglages (/api/configuration).

import { useState } from "react";

import { ApiError, putJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import Button from "../ui/Button";
import Sheet from "../ui/Sheet";
import Unsaved from "../ui/UnsavedForm";
import { automationFor, BEHAVIORS, type Configuration, type ConfigurationIssue, type DeviceSettings as Settings } from "./configuration";
import DeviceIdentity, { useEntityChoices } from "./DeviceIdentity";
import DeviceSettings from "./DeviceSettings";
import { locationsOf } from "./PanelsEditor";
import { toModel, type DraftDevice } from "./draft";
import { ConfigurationIssues } from "./SettingsSheet";
import type { DeviceKind, DeviceType, Issue } from "./types";

type SaveState =
  | { status: "idle" | "saving" | "failed" | "confirm_remove" }
  | { status: "invalid"; issues: ConfigurationIssue[] };

// Réglages ramenés au premier comportement du nouveau type quand l'ancien n'y est plus permis.
export function forKind(settings: Settings, kind: DeviceKind): Settings {
  if (BEHAVIORS[kind].includes(settings.behavior)) return settings;
  const behavior = BEHAVIORS[kind][0];
  return {
    key: settings.key,
    behavior,
    automation: automationFor(behavior),
    planned: true,
    default: false,
  };
}

export default function DeviceSheet({
  device,
  home,
  configuration,
  types,
  names,
  threePhase = false,
  onClose,
  onSaved,
}: {
  device: DraftDevice;
  home: DraftDevice[]; // toute la maison, pour l'enregistrer avec cet appareil modifié
  configuration: Configuration;
  types: DeviceType[];
  names: Map<string, string>;
  threePhase?: boolean; // maison en triphasé : la fiche demande la phase de l'appareil
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(device);
  const [settings, setSettings] = useState(() => configuration.devices.find((s) => s.key === device.key));
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const choices = useEntityChoices();
  const included = device.included;

  const edit = (change: Partial<DraftDevice>) => {
    setSave({ status: "idle" });
    setDraft((current) => ({ ...current, ...change }));
  };

  const write = async (next: DraftDevice) => {
    setSave({ status: "saving" });
    const before = JSON.stringify(toModel(home));
    const model = toModel(home.map((d) => (d.key === next.key ? next : d)));
    try {
      if (JSON.stringify(model) !== before) await putJson("api/home", model);
      const saved = configuration.devices.find((s) => s.key === next.key);
      if (next.included && settings && saved && JSON.stringify(settings) !== JSON.stringify(saved)) {
        await putJson<Configuration>("api/configuration", {
          ...configuration,
          devices: configuration.devices.map((s) => (s.key === next.key ? settings : s)),
        });
      }
      onSaved();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 422 && Array.isArray(error.detail)) {
        setSave({ status: "invalid", issues: error.detail as ConfigurationIssue[] });
      } else {
        setSave({ status: "failed" });
      }
      return false;
    }
  };
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(device) ||
    JSON.stringify(settings) !== JSON.stringify(configuration.devices.find((s) => s.key === device.key));

  const issues: Issue[] = [...draft.issues, ...draft.sensors.flatMap((sensor) => sensor.issues)];
  return (
    <Sheet open wide title={draft.name.trim() || device.name} onClose={onClose}>
      {issues.length > 0 && <IssueList issues={issues} />}
      {!included && <p>{t("home.fiche.proposed")}</p>}
      {included && settings && (
        <DeviceSettings
          settings={settings}
          savedWaterHeater={configuration.devices.find((s) => s.key === device.key)?.water_heater ?? null}
          kind={draft.kind}
          name={draft.name}
          others={configuration.devices
            .filter((other) => other.key !== device.key && other.behavior === "CycleBehavior")
            .map((other) => ({ key: other.key, name: names.get(other.key) ?? other.key }))}
          locations={locationsOf(configuration)}
          onChange={(update) => {
            setSave({ status: "idle" });
            setSettings({ ...settings, ...update, default: false });
          }}
        />
      )}
      <DeviceIdentity
        device={device}
        draft={draft}
        edit={edit}
        onKind={(kind) => settings && setSettings(forKind(settings, kind))}
        home={home}
        types={types}
        choices={choices}
        threePhase={threePhase}
        removing={save.status === "confirm_remove"}
        onRemove={() => (save.status === "confirm_remove" ? void write({ ...draft, included: false }) : setSave({ status: "confirm_remove" }))}
      />
      <div className="home-sheet-actions">
        {save.status === "failed" && <p role="alert">{t("home.save_failed")}</p>}
        {save.status === "invalid" && <ConfigurationIssues issues={save.issues} names={names} />}
        <Unsaved dirty={dirty} save={() => write({ ...draft, included: true })} />
        <Button
          variant="primary"
          onClick={() => void write({ ...draft, included: true })}
          disabled={save.status === "saving"}
        >
          {t(included ? "configuration.save" : "home.fiche.include")}
        </Button>
      </div>
    </Sheet>
  );
}

export function IssueList({ issues }: { issues: Issue[] }) {
  const { t } = useI18n();
  if (issues.length === 0) return null;
  return (
    <ul>
      {issues.map((issue, index) => (
        <li key={`${issue.code}-${index}`} className="issue">
          {t(`issue.${issue.code}`, issue.params)}
        </li>
      ))}
    </ul>
  );
}
