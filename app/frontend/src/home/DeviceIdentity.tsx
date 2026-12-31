// Ce qu'est un appareil dans Home Assistant : sa phase en triphasé, puis, repliés, son nom, son type,
// ses capteurs et son retrait de la maison. Posé dans sa fiche, ou dans la carte de son installation
// solaire (« Votre maison ») ; c'est l'écran qui l'enregistre.

import { useEffect, useState } from "react";

import { getJson } from "../api";
import { Hint } from "../common/Advanced";
import NumberInput from "../common/NumberInput";
import { useI18n } from "../i18n/I18nProvider";
import Button from "../ui/Button";
import Select from "../ui/Select";
import { kindChoice, type DraftDevice, type DraftSensor } from "./draft";
import { DEVICE_KINDS, PHASES, type DeviceKind, type DeviceType, type EntityChoice, type Phase, type Role } from "./types";

// Phases que mesure un capteur du réseau (pas « les trois phases » : c'est le total).
const LINES = PHASES.filter((phase) => phase !== "ThreePhases");

/** Capteurs de HA qu'on peut lier, lus une fois ; ``null`` sans HA connecté : le capteur actuel
 * reste écrit. */
export function useEntityChoices(wanted = true): EntityChoice[] | null {
  const [choices, setChoices] = useState<EntityChoice[] | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    getJson<EntityChoice[]>("api/home/entities")
      .then((list) => !cancelled && setChoices(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return choices;
}

export default function DeviceIdentity({
  device,
  draft,
  edit,
  onKind,
  home,
  types,
  choices,
  threePhase,
  removing,
  onRemove,
}: {
  device: DraftDevice; // enregistré
  draft: DraftDevice; // en cours de modification
  edit: (change: Partial<DraftDevice>) => void;
  onKind: (kind: DeviceKind) => void; // ses réglages suivent son nouveau type
  home: DraftDevice[];
  types: DeviceType[];
  choices: EntityChoice[] | null;
  threePhase: boolean;
  removing: boolean; // retrait demandé, à confirmer
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const included = device.included;
  const sensorIssues = draft.sensors.some((sensor) => sensor.issues.length > 0);
  // Réseau en triphasé : chaque capteur mesure le total ou une seule phase.
  const byPhase = threePhase && draft.kind === "GridConnection";
  // Sa fiche s'ouvre sur ses capteurs tant qu'aucun ne mesure une phase : la mise en route y mène
  // pour les ajouter. Jugé à l'ouverture, pour ne pas la replier pendant la saisie.
  const [phaseMeters] = useState(byPhase && !device.sensors.some((sensor) => sensor.phase));
  const setSensor = (index: number, change: Partial<DraftSensor>) =>
    edit({ sensors: draft.sensors.map((s, i) => (i === index ? { ...s, ...change } : s)) });
  // Capteur par phase à ajouter : la première entité de HA qui convient et n'est pas déjà liée.
  const addPhaseSensor = (role: "EnergyImported" | "EnergyExported") => {
    const used = new Set(draft.sensors.filter((s) => s.role === role).map((s) => s.entity_id));
    const entity = (choices ?? []).find((e) => e.roles.includes(role) && !used.has(e.entity_id));
    if (!entity) return;
    const measured = new Set(draft.sensors.filter((s) => s.role === role).map((s) => s.phase));
    addSensor(entity, role, LINES.find((line) => !measured.has(line)) ?? "PhaseL1");
  };
  const addSensor = (entity: EntityChoice, role: Role, phase: Phase | null) =>
    edit({
      sensors: [
        ...draft.sensors,
        {
          entity_id: entity.entity_id,
          role,
          name: entity.name,
          unit: entity.unit,
          resets_daily: entity.resets_daily,
          excluded: false,
          issues: [],
          included: true,
          phase,
        },
      ],
    });
  // Maison à panneaux dont le réseau n'a aucun capteur d'injection, même décoché : la fiche le
  // demande (le diagnostic y mène), sans en choisir un à la place de l'utilisateur.
  const needsExport = (sensors: DraftSensor[]) =>
    draft.kind === "GridConnection" &&
    home.some((d) => d.included && d.kind === "SolarInstallation") &&
    !sensors.some((sensor) => sensor.role === "EnergyExported");
  const [exportMissing] = useState(needsExport(device.sensors));
  const linked = new Set(draft.sensors.map((sensor) => sensor.entity_id));
  const exportChoices = (choices ?? []).filter((e) => e.roles.includes("EnergyExported") && !linked.has(e.entity_id));

  return (
    <>
      {/* Maison en triphasé : la phase est demandée en clair, hors de la section repliée (la mise
          en route mène ici pour la régler). */}
      {threePhase && draft.kind !== "GridConnection" && (
        <div className="expert-form">
          <label>
            {t("home.phase")}{" "}
            <select
              value={draft.phase ?? ""}
              onChange={(event) => edit({ phase: (event.target.value || null) as Phase | null })}
            >
              <option value="">{t("home.phases.unknown")}</option>
              {PHASES.map((phase) => (
                <option key={phase} value={phase}>
                  {t(`home.phases.${phase}`)}
                </option>
              ))}
            </select>
          </label>
          <Hint text={t("home.phase_hint")} />
        </div>
      )}
      <details className="expert-form home-fiche-details" open={!included || sensorIssues || phaseMeters || exportMissing}>
        <summary>{t("home.fiche.details")}</summary>
        <label>
          {t("home.name")} <input value={draft.name} onChange={(event) => edit({ name: event.target.value })} />
        </label>
        <label>
          {t("home.kind")}{" "}
          <select
            value={draft.customType ? `custom:${draft.customType}` : draft.kind}
            onChange={(event) => {
              const choice = kindChoice(event.target.value, types);
              edit(choice);
              onKind(choice.kind);
            }}
          >
            {DEVICE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`kind.${kind}`)}
              </option>
            ))}
            {types.map((own) => (
              <option key={own.key} value={`custom:${own.key}`}>
                {t("home.custom_kind", { name: own.name, parent: t(`kind.${own.parent}`) })}
              </option>
            ))}
          </select>
        </label>
        <Hint text={t("home.kind_hint")} />
        {draft.kind === "Battery" && (
          <label>
            {t("home.capacity")}{" "}
            <NumberInput
              nullable
              min={0}
              step={0.01}
              value={draft.capacityKwh}
              onChange={(capacityKwh) => edit({ capacityKwh })}
            />
            {draft.capacitySource && <> {t("home.capacity_source", { entity: draft.capacitySource })}</>}
          </label>
        )}
        <ul>
          {draft.sensors.map((sensor, index) => {
            const candidates = (choices ?? []).filter((entity) => entity.roles.includes(sensor.role));
            return (
              <li key={`${sensor.role}-${sensor.entity_id}`}>
                <input
                  type="checkbox"
                  aria-label={t("home.keep_sensor", { entity: sensor.entity_id })}
                  checked={sensor.included}
                  onChange={(event) =>
                    edit({
                      sensors: draft.sensors.map((s, i) => (i === index ? { ...s, included: event.target.checked } : s)),
                    })
                  }
                />{" "}
                {t(`role.${sensor.role}`)} :{" "}
                <span className="home-fiche-sensor">
                  {choices ? (
                    <Select
                      value={sensor.entity_id}
                      title={sensor.entity_id}
                      aria-label={t("home.change_sensor", { role: t(`role.${sensor.role}`) })}
                      onChange={(event) => {
                        const entity = choices.find((e) => e.entity_id === event.target.value);
                        if (!entity) return;
                        edit({
                          sensors: draft.sensors.map((s, i) =>
                            i === index
                              ? {
                                  ...s,
                                  entity_id: entity.entity_id,
                                  name: entity.name,
                                  unit: entity.unit,
                                  resets_daily: entity.resets_daily,
                                  excluded: false,
                                  issues: [],
                                }
                              : s,
                          ),
                        });
                      }}
                    >
                      {!candidates.some((entity) => entity.entity_id === sensor.entity_id) && (
                        <option value={sensor.entity_id}>{sensor.entity_id}</option>
                      )}
                      {candidates.map((entity) => (
                        <option key={entity.entity_id} value={entity.entity_id}>
                          {entity.name ? `${entity.name} (${entity.entity_id})` : entity.entity_id}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <code>{sensor.entity_id}</code>
                  )}
                  {sensor.unit && <span className="dim">({sensor.unit})</span>}
                </span>
                {byPhase && (sensor.role === "EnergyImported" || sensor.role === "EnergyExported") && (
                  <>
                    {" "}
                    <select
                      value={sensor.phase ?? ""}
                      aria-label={t("home.sensor_phase", { entity: sensor.entity_id })}
                      onChange={(event) => setSensor(index, { phase: (event.target.value || null) as Phase | null })}
                    >
                      <option value="">{t("home.sensor_phase_total")}</option>
                      {LINES.map((line) => (
                        <option key={line} value={line}>
                          {t(`home.phases.${line}`)}
                        </option>
                      ))}
                    </select>
                  </>
                )}
                {sensor.resets_daily && ` — ${t("home.resets_daily")}`}
              </li>
            );
          })}
        </ul>
        {!byPhase && needsExport(draft.sensors) && exportChoices.length > 0 && (
          <>
            <label>
              {t("home.add_export")}{" "}
              <Select
                value=""
                onChange={(event) => {
                  const entity = exportChoices.find((e) => e.entity_id === event.target.value);
                  if (entity) addSensor(entity, "EnergyExported", null);
                }}
              >
                <option value="">{t("home.add_export_choose")}</option>
                {exportChoices.map((entity) => (
                  <option key={entity.entity_id} value={entity.entity_id}>
                    {entity.name ? `${entity.name} (${entity.entity_id})` : entity.entity_id}
                  </option>
                ))}
              </Select>
            </label>
            <Hint text={t("home.add_export_hint")} />
          </>
        )}
        {byPhase && choices && (
          <p>
            <Button variant="quiet" onClick={() => addPhaseSensor("EnergyImported")}>
              {t("home.add_phase_import")}
            </Button>{" "}
            <Button variant="quiet" onClick={() => addPhaseSensor("EnergyExported")}>
              {t("home.add_phase_export")}
            </Button>
            <Hint text={t("home.sensor_phase_hint")} />
          </p>
        )}
        {included && (
          <p>
            <Button
              variant="quiet"
              onClick={onRemove}
            >
              {t(removing ? "home.fiche.remove_confirm" : "home.fiche.remove")}
            </Button>
            {removing && <small>{t("home.fiche.remove_hint")}</small>}
          </p>
        )}
      </details>
    </>
  );
}
