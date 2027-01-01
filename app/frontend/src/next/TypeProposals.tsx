// « Types d'appareils » : d'après leur nom, ce que sont les appareils restés en « Autre
// consommation ». Un bandeau dans Appareils, puis une revue à droite ; les autres s'y choisissent à
// la main, et plus tard depuis un lien dans Suivis. Rien n'est enregistré avant « Appliquer ».

import { useState, useSyncExternalStore } from "react";

import { postJson } from "../api";
import { isGeneric, rankOf, type Nature } from "../home/natures";
import TypeSelect from "../home/TypeSelect";
import { useI18n } from "../i18n/I18nProvider";
import { reread } from "../plan/planView";
import ConfirmDialog from "../ui/ConfirmDialog";
import Unsaved from "../ui/UnsavedForm";
import { useApi } from "./data";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { useShell } from "./shell";
import { Btn, Message, Plain } from "./ui";
import { energyText } from "./units";

interface Proposals {
  proposals: { key: string; nature: Nature }[];
}

const URL = "api/home/natures";
const CLOSED = "wattslot.types.later"; // bandeau fermé jusqu'à la prochaine visite

// Le menu et le bandeau suivent la même croix : l'un ne signale pas ce que l'autre cache.
let closed: boolean | null = null; // ``null`` : pas encore relu
const listeners = new Set<() => void>();

function wasClosed(): boolean {
  if (closed === null) {
    try {
      closed = window.sessionStorage.getItem(CLOSED) !== null;
    } catch {
      closed = false;
    }
  }
  return closed;
}

function close() {
  closed = true;
  try {
    window.sessionStorage.setItem(CLOSED, "1");
  } catch {
    // stockage refusé : fermé pour cet affichage seulement
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Appareils dont un type est proposé, et ce que dit le bandeau ; 0 une fois celui-ci fermé. */
export function useTypesProposed(): { count: number; text: string } {
  const { t } = useI18n();
  const hidden = useSyncExternalStore(subscribe, wasClosed);
  const found = useApi<Proposals>(URL, 0).data?.proposals?.length ?? 0;
  const count = hidden ? 0 : found;
  return { count, text: count === 1 ? t("home.types.banner_one") : t("home.types.banner", { count }) };
}

export function TypeBanner() {
  const { t } = useI18n();
  const { panel, open } = usePanel();
  const { count, text } = useTypesProposed();
  if (count === 0) return null;
  return (
    <section className="nx-types-banner" aria-label={t("home.types.title")}>
      <Glyph name="devices" size={22} />
      <p>
        <b>{text}</b>
        <span>{t("home.types.banner_text")}</span>
      </p>
      <Btn className="nx-types-open" aria-expanded={panel?.kind === "types"} onClick={() => open({ kind: "types" })}>
        {t("home.types.see")}
      </Btn>
      <Plain
        className="nx-types-close"
        aria-label={t("home.types.later")}
        title={t("home.types.later")}
        onClick={() => {
          close();
          if (panel?.kind === "types") open(null);
        }}
      >
        <Glyph name="close" size={18} />
      </Plain>
    </section>
  );
}

/** Accès durable aux appareils sans type précis, refusés compris ; le bandeau, tant qu'il est là,
 * y mène déjà. */
export function GenericLink() {
  const { t } = useI18n();
  const house = useHouse();
  const { panel, open } = usePanel();
  const proposed = useTypesProposed().count;
  const count = house.devices.filter(isGeneric).length;
  if (count === 0 || proposed > 0) return null;
  return (
    <Plain className="nx-types-link nx-types-generic" aria-expanded={panel?.kind === "types"} onClick={() => open({ kind: "types", manual: true })}>
      {count === 1 ? t("home.types.generic_one") : t("home.types.generic", { count })}
    </Plain>
  );
}

/** ``manual`` : tous les appareils sans type précis, aucun choisi d'avance. */
export function TypesPanel({ manual = false }: { manual?: boolean }) {
  const { language, t } = useI18n();
  const house = useHouse();
  const { open } = usePanel();
  const { data, error, loading, reload } = useApi<Proposals>(URL, 0);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set()); // décochés
  const [fixed, setFixed] = useState<Record<string, string>>({}); // types corrigés
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const typeOf = (row: { key: string; nature: Nature }) => fixed[row.key] ?? row.nature;
  const rows = (manual ? [] : (data?.proposals ?? []))
    .map((row) => ({ ...row, name: house.devices.find((item) => item.key === row.key)?.name ?? row.key }))
    // Rangés d'après la proposition : une ligne corrigée ne change pas de place.
    .sort((a, b) => rankOf(a.nature) - rankOf(b.nature) || a.name.localeCompare(b.name, language, { numeric: true }));
  const kept = rows.filter((row) => !off.has(row.key));
  const rest = house.devices
    .filter((item) => isGeneric(item) && !rows.some((row) => row.key === item.key))
    .sort((a, b) => a.name.localeCompare(b.name, language, { numeric: true }));
  const chosen = rest.filter((item) => item.key in fixed);
  const count = kept.length + chosen.length;
  const [unfolded, setUnfolded] = useState(false);
  const month = useShell().devices.data; // 30 jours
  const send = async (url: string, body: unknown): Promise<boolean> => {
    setState("saving");
    try {
      await postJson(url, body);
    } catch {
      setState("failed");
      return false;
    }
    setOff(new Set());
    setFixed({});
    house.reload();
    await reread();
    setState("idle"); // à la fin : pas de second envoi entre-temps
    return true;
  };
  const choices = () =>
    Object.fromEntries([
      ...rows.map((row) => [row.key, off.has(row.key) ? null : typeOf(row)]),
      // Laissé tel quel, un autre appareil n'est pas envoyé : ce n'est pas un refus.
      ...chosen.map((item) => [item.key, fixed[item.key]]),
    ]);
  const apply = () => send(URL, { choices: choices() });
  const [stopping, setStopping] = useState(false); // « Ne plus proposer » à confirmer
  const same = (a: string, b: string) => a.localeCompare(b, language, { sensitivity: "base" }) === 0;
  const forget = (key: string) => setFixed(Object.fromEntries(Object.entries(fixed).filter(([other]) => other !== key)));
  const restList = (
    <ul>
      {rest.map((item) => {
        const value = fixed[item.key];
        const type = t(`kind.${value ?? "OtherLoad"}`);
        const energy = month?.find((one) => one.key === item.key)?.energy_kwh ?? null;
        return (
          <li key={item.key}>
            {value && (
              <label>
                <input
                  type="checkbox"
                  aria-label={`${item.name} : ${type}`}
                  checked
                  onChange={(event) => {
                    // La case part avec le choix : le clavier reste sur la ligne.
                    event.currentTarget.closest("li")?.querySelector("button")?.focus();
                    forget(item.key);
                  }}
                />
              </label>
            )}
            <TypeSelect
              loads
              label={value ? t("home.types.change", { device: item.name, type }) : t("home.types.pick_for", { device: item.name })}
              value={value ?? "OtherLoad"}
              onChange={(next) => (next === "OtherLoad" ? forget(item.key) : setFixed({ ...fixed, [item.key]: next }))}
              face={
                <>
                  <DeviceGlyph kind={value ?? "OtherLoad"} size={24} />
                  <span>
                    <b>{item.name}</b>
                    {value ? !same(item.name, type) && <small>{type}</small> : energy !== null && <small>{t("home.types.month", { energy: energyText(energy) })}</small>}
                  </span>
                  {!value && <em>{t("home.types.pick")}</em>}
                  <Glyph name="chevron-right" size={18} />
                </>
              }
            />
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="nx-types">
      <header>
        <h2>{t("home.types.title")}</h2>
        <Plain className="nx-types-close" aria-label={t("ui.close")} onClick={() => open(null)}>
          <Glyph name="close" size={22} />
        </Plain>
      </header>
      {!data && !manual ? (
        <Message title={t(loading ? "next.loading" : "next.unavailable")}>{error !== null && <Btn onClick={reload}>{t("next.retry")}</Btn>}</Message>
      ) : rows.length + rest.length === 0 ? (
        <Message title={t("home.types.empty")} />
      ) : (
        <>
          <p>{t(rows.length === 0 ? "home.types.manual" : "home.types.intro")}</p>
          {/* Figé pendant l'enregistrement : un choix fait entre-temps serait perdu. */}
          <div className="nx-types-body" inert={state === "saving"}>
            {rows.length > 0 && (
              <>
                <div className="nx-types-head">
                  <h3>{t("home.types.proposed", { count: rows.length })}</h3>
                  <Plain className="nx-types-link" onClick={() => setOff(kept.length > 0 ? new Set(rows.map((row) => row.key)) : new Set())}>
                    {t(kept.length > 0 ? "home.types.none_checked" : "home.types.all_checked")}
                  </Plain>
                </div>
                <ul>
                  {rows.map((row) => {
                    const type = t(`kind.${typeOf(row)}`);
                    return (
                      <li key={row.key} data-off={off.has(row.key) || undefined}>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`${row.name} : ${type}`}
                            checked={!off.has(row.key)}
                            onChange={() => {
                              const next = new Set(off);
                              if (!next.delete(row.key)) next.add(row.key);
                              setOff(next);
                            }}
                          />
                        </label>
                        <TypeSelect
                          loads
                          label={t("home.types.change", { device: row.name, type })}
                          value={typeOf(row)}
                          onChange={(value) => {
                            const next = new Set([...off].filter((key) => key !== row.key)); // corriger, c'est choisir
                            // « Autre consommation » : le laisser tel quel.
                            if (value === "OtherLoad") next.add(row.key);
                            else if (value === row.nature) forget(row.key);
                            else setFixed({ ...fixed, [row.key]: value });
                            setOff(next);
                          }}
                          face={
                            <>
                              <DeviceGlyph kind={typeOf(row)} size={24} />
                              <span>
                                <b>{row.name}</b>
                                {!same(row.name, type) && <small>{type}</small>}
                              </span>
                              <Glyph name="chevron-right" size={18} />
                            </>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {rows.length === 0 ? (
              <section className="nx-types-rest">{restList}</section>
            ) : (
              rest.length > 0 && (
                <section className="nx-types-rest" data-below>
                  <h3>
                    <Plain aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}>
                      <span>
                        {t("home.types.rest", { count: rest.length })}
                        {!unfolded && chosen.length > 0 && " "}
                        {!unfolded && chosen.length > 0 && <small>· {chosen.length === 1 ? t("home.types.chosen_one") : t("home.types.chosen", { count: chosen.length })}</small>}
                      </span>
                      <Glyph name="chevron-right" size={18} />
                    </Plain>
                  </h3>
                  {unfolded && (
                    <>
                      <p>{t("home.types.rest_text")}</p>
                      {restList}
                    </>
                  )}
                </section>
              )
            )}
          </div>
          <footer>
            <Unsaved dirty={off.size > 0 || Object.keys(fixed).length > 0} save={apply} />
            {state === "failed" && <p role="alert">{t("home.types.failed")}</p>}
            {rows.length > 0 && (
              <Plain className="nx-types-link" disabled={state === "saving"} onClick={() => setStopping(true)}>
                {t("home.types.off")}
              </Plain>
            )}
            <Btn primary disabled={state === "saving" || (rows.length === 0 && count === 0)} onClick={() => void apply().then((done) => done && open(null))}>
              {count === 0 ? t(rows.length === 0 ? "home.types.apply_idle" : "home.types.apply_none") : count === 1 ? t("home.types.apply_one") : t("home.types.apply", { count })}
            </Btn>
          </footer>
          {stopping && (
            <ConfirmDialog
              title={t("home.types.off_title")}
              onCancel={() => setStopping(false)}
              actions={[
                { label: t("home.add.cancel"), onClick: () => setStopping(false) },
                {
                  label: t("home.types.off"),
                  tone: "primary",
                  onClick: () => {
                    setStopping(false);
                    void send(`${URL}/off`, {}).then((done) => done && open(null));
                  },
                },
              ]}
            >
              <p>{t("home.types.off_text")}</p>
            </ConfirmDialog>
          )}
        </>
      )}
    </div>
  );
}
