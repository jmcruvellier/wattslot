// Éditeurs de la maison repris de l'ancien design (mêmes formulaires, mêmes enregistrements),
// ouverts dans le volet de droite. Après un enregistrement, la maison est relue partout.

import { lazy, Suspense, useEffect, useState } from "react";

import { ApiError, getJson, putJson } from "../api";
import type { Configuration, DeviceSettings, TaskRules } from "../home/configuration";
import NumberInput from "../common/NumberInput";
import DeviceSheet from "../home/DeviceSheet";
import { buildDraft, loadHome, type DraftDevice, type LoadResult } from "../home/draft";
import HomeEditor from "../home/HomeEditor";
import { AddSheet, HomeSheet } from "../home/HomeScreen";
import SettingsSheet from "../home/SettingsSheet";
import { useI18n } from "../i18n/I18nProvider";
import { homeData, settingsOf, useHouse, type House } from "./home";
import { partsOf } from "./installation";
import { PLACES } from "./roof";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import TariffForm, { type TariffTab } from "./TariffForm";
import { Btn, Inline, Message, Plain } from "./ui";

const SupplySheet = lazy(() => import("../home/SupplySheet"));
const DataTab = lazy(() => import("../home/DataTab"));

/** Propositions de Home Assistant (capteurs, appareils pas encore suivis), lues une fois. */
function useFound(): [LoadResult | null, () => Promise<void>] {
  const [found, setFound] = useState<LoadResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    void loadHome(false).then((result) => {
      if (!cancelled) setFound(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return [found, async () => setFound(await loadHome(true))];
}

function draftOf(house: House, found: LoadResult | null): DraftDevice[] {
  if (found?.ok) return found.draft;
  return buildDraft([], { devices: house.devices }).map((device) => ({ ...device, issues: [] }));
}

const namesOf = (house: House) => new Map(house.devices.map((device) => [device.key, device.name]));

function Saved({ shown }: { shown: boolean }) {
  const { t } = useI18n();
  return shown ? (
    <p role="status" className="nx-saved">
      <Glyph name="check" size={18} /> {t("configuration.saved")}
    </p>
  ) : null;
}

/** Réglages d'un appareil : ceux de sa fiche de l'ancien design, au complet. */
export function DeviceEditor({ device: key }: { device: string }) {
  const { t } = useI18n();
  const house = useHouse();
  const [found] = useFound();
  const [version, setVersion] = useState(0);
  const data = homeData(house);
  const draft = draftOf(house, found);
  const device = draft.find((item) => item.key === key);
  if (!data || found === null) return <Message title={t("next.loading")} />;
  if (!device) return <Message title={t("next.device_unknown")} />;
  return (
    <>
      <Saved shown={version > 0} />
      <Inline key={version}>
        <DeviceSheet
          // Une configuration relue remonte le formulaire avec ses valeurs enregistrées.
          key={JSON.stringify(data.configuration.devices.find((item) => item.key === key) ?? null)}
          device={device}
          home={draft}
          configuration={data.configuration}
          types={found.ok ? found.types : []}
          names={namesOf(house)}
          threePhase={data.supply === "ThreePhaseSupply"}
          onClose={() => undefined}
          onSaved={() => {
            setVersion((count) => count + 1);
            house.reload();
          }}
        />
      </Inline>
    </>
  );
}

/** Panneaux de toutes les installations solaires, d'un seul tenant : combien, et leur puissance. */
export function RoofPage() {
  const { t } = useI18n();
  const house = useHouse();
  const [version, setVersion] = useState(0);
  const data = homeData(house);
  if (!data) return <Message title={t("next.loading")} />;
  const suns = [...partsOf(house, "sun")].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return (
    <>
      <Saved shown={version > 0} />
      <Inline key={version}>
        <SettingsSheet
          key={JSON.stringify(data.configuration)}
          title={t("roof.title")}
          configuration={data.configuration}
          names={namesOf(house)}
          onClose={() => undefined}
          onSaved={() => {
            setVersion((count) => count + 1);
            house.reload();
          }}
        >
          {(draft, change) => {
            const of = (key: string) => draft.devices.find((item) => item.key === key) ?? settingsOf(house, key);
            const set = (key: string, update: Partial<DeviceSettings>) =>
              change({ ...draft, devices: draft.devices.map((item) => (item.key === key ? { ...item, ...update, default: false } : item)) });
            const counts = suns.map((device) => of(device.key)?.panel_count ?? 0);
            const total = counts.reduce((sum, count) => sum + count, 0);
            return (
              <div className="nx-roof-form">
                <h3>{t("roof.title")}</h3>
                <p>{t("roof.intro")}</p>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t("roof.installation")}</th>
                      <th scope="col">{t("roof.count")}</th>
                      <th scope="col">{t("roof.power")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {suns.map((device) => (
                      <tr key={device.key}>
                        <th scope="row">{device.name}</th>
                        <td>
                          <NumberInput nullable integer min={1} max={1000} aria-label={`${t("roof.count")}, ${device.name}`} value={of(device.key)?.panel_count ?? null} onChange={(panel_count) => set(device.key, { panel_count })} />
                        </td>
                        <td>
                          <span>
                            <NumberInput nullable min={1} max={1_000_000} step={10} aria-label={`${t("roof.power")}, ${device.name}`} value={of(device.key)?.max_power_w ?? null} onChange={(max_power_w) => set(device.key, { max_power_w })} /> W
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p>{t("roof.power_help")}</p>
                {total > 0 && counts.includes(0) && <p role="status">{t("roof.incomplete")}</p>}
                {total > PLACES && <p role="status">{t("roof.limit", { count: PLACES })}</p>}
              </div>
            );
          }}
        </SettingsSheet>
      </Inline>
    </>
  );
}

/** Contrat : ses trois sous-vues modifient la même copie, enregistrée d'un coup. */
export function TariffPage() {
  const { t } = useI18n();
  const house = useHouse();
  const [version, setVersion] = useState(0);
  const [tab, setTab] = useState<TariffTab>("price"); // gardé après un enregistrement
  const data = homeData(house);
  if (!data) return <Message title={t("next.loading")} />;
  return (
    <>
      <Saved shown={version > 0} />
      <Inline key={version}>
        <SettingsSheet
          key={JSON.stringify(data.configuration)}
          title={t("tariff.title")}
          configuration={data.configuration}
          names={namesOf(house)}
          onClose={() => undefined}
          onSaved={() => {
            setVersion((count) => count + 1);
            house.reload();
          }}
        >
          {(draft, change) => (
            <TariffForm tab={tab} onTab={setTab} tariff={draft.tariff ?? null} onChange={(tariff) => change({ ...draft, tariff })} />
          )}
        </SettingsSheet>
      </Inline>
    </>
  );
}

/** Priorité, panneaux ou batteries. */
export function EssentialEditor({ kind }: { kind: "objective" | "solar" | "battery" }) {
  const { t } = useI18n();
  const house = useHouse();
  const [version, setVersion] = useState(0);
  const data = homeData(house);
  if (!data) return <Message title={t("next.loading")} />;
  return (
    <>
      <Saved shown={version > 0} />
      <Inline key={version}>
        <HomeSheet
          key={JSON.stringify(data.configuration)}
          open={{ kind }}
          data={data}
          names={namesOf(house)}
          onClose={() => undefined}
          onSaved={() => {
            setVersion((count) => count + 1);
            house.reload();
          }}
        />
      </Inline>
    </>
  );
}

export function SupplyEditor() {
  const { t } = useI18n();
  const house = useHouse();
  const [found] = useFound();
  const [version, setVersion] = useState(0);
  const data = homeData(house);
  if (!data) return <Message title={t("next.loading")} />;
  return (
    <>
      <Saved shown={version > 0} />
      <Suspense fallback={<Message title={t("next.loading")} />}>
        <Inline key={version}>
          <SupplySheet
            data={data}
            detected={found?.ok === true && found.supply === "ThreePhaseSupply"}
            onClose={() => undefined}
            onSaved={() => {
              setVersion((count) => count + 1);
              house.reload();
            }}
          />
        </Inline>
      </Suspense>
    </>
  );
}

/** Ajouter un appareil : ceux que Home Assistant propose, puis un appareil absent de sa liste. */
export function AddEditor() {
  const { t } = useI18n();
  const house = useHouse();
  const { go, leave } = usePanel();
  const [found, refresh] = useFound();
  const [chosen, setChosen] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const data = homeData(house);
  const draft = draftOf(house, found);
  if (!house.ready || !data) return <Message title={t("next.loading")} />;
  const saved = () => {
    setVersion((count) => count + 1);
    setChosen(null);
    house.reload();
    void refresh();
  };
  if (house.devices.length === 0) {
    return (
      <div className="nx-former">
        <HomeEditor onSaved={saved} />
      </div>
    );
  }
  const proposed = draft.filter((device) => !device.included);
  const device = proposed.find((item) => item.key === chosen);
  if (device) {
    return (
      <>
        <Plain className="nx-back" onClick={() => leave(() => setChosen(null))}>
          <Glyph name="chevron-left" size={18} /> {t("next.add_device")}
        </Plain>
        <Inline key={device.key}>
          <DeviceSheet
            device={device}
            home={draft}
            configuration={data.configuration}
            types={found?.ok ? found.types : []}
            names={namesOf(house)}
            threePhase={data.supply === "ThreePhaseSupply"}
            onClose={() => setChosen(null)}
            onSaved={saved}
          />
        </Inline>
      </>
    );
  }
  return (
    <div className="nx-columns">
      <section>
      <Saved shown={version > 0} />
      <header className="nx-section-head">
        <h3>{t("home_summary.proposed")}</h3>
        <Btn
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void refresh().finally(() => setBusy(false));
          }}
        >
          {t("home.refresh")}
        </Btn>
      </header>
      {found === null ? (
        <p className="nx-note">{t("next.loading")}</p>
      ) : proposed.length === 0 ? (
        <p className="nx-note">{t(found.ok ? "next.none_proposed" : "next.ha_absent")}</p>
      ) : (
        <ul className="nx-list">
          {proposed.map((item) => (
            <li key={item.key}>
              <Plain onClick={() => leave(() => setChosen(item.key))}>
                <DeviceGlyph kind={item.kind} size={24} />
                <span>
                  <b>{item.name}</b>
                  <small>{t(`kind.${item.kind}`)}</small>
                </span>
                <Glyph name="chevron-right" size={18} />
              </Plain>
            </li>
          ))}
        </ul>
      )}
      </section>
      <section>
        <Inline key={version}>
          <AddSheet found={found} draft={draft} onClose={() => go({ view: "devices", device: null, tab: null })} onSaved={saved} />
        </Inline>
      </section>
    </div>
  );
}

export function DataEditor() {
  const { t } = useI18n();
  const data = homeData(useHouse());
  if (!data) return <Message title={t("next.loading")} />;
  return (
    <div className="nx-former">
      <Suspense fallback={<Message title={t("quality.loading")} />}>
        <DataTab data={data} />
      </Suspense>
    </div>
  );
}

type RulesState = "idle" | "loading" | "applied" | "none" | "not_connected" | "failed";

/** Reprise des règles écrites dans les tâches de Home Assistant, comme dans l'ancien design. */
export function ImportRules() {
  const { t } = useI18n();
  const house = useHouse();
  const [state, setState] = useState<RulesState>("idle");
  const configuration = house.configuration;
  if (!configuration) return null;
  const run = async () => {
    setState("loading");
    try {
      const proposals = new Map((await getJson<TaskRules[]>("api/configuration/task-rules-proposal")).map((item) => [item.key, item]));
      if (!configuration.devices.some((item) => proposals.has(item.key) && item.behavior === "CycleBehavior")) {
        setState("none");
        return;
      }
      await putJson<Configuration>("api/configuration", {
        ...configuration,
        devices: configuration.devices.map((settings) => {
          const proposed = proposals.get(settings.key);
          if (!proposed || settings.behavior !== "CycleBehavior") return settings;
          return { ...settings, recurrence: proposed.recurrence ?? settings.recurrence, after: proposed.after ?? settings.after, default: false };
        }),
      });
      setState("applied");
      house.reload();
    } catch (error) {
      setState(error instanceof ApiError && error.status === 503 ? "not_connected" : "failed");
    }
  };
  return (
    <p>
      <Btn disabled={state === "loading"} onClick={() => void run()}>
        {t("configuration.import_rules")}
      </Btn>
      {state !== "idle" && state !== "loading" && <span role="status"> {t(`configuration.rules.${state}`)}</span>}
    </p>
  );
}
