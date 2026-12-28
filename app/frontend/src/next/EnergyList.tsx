// Équipements d'une période, une ligne basse chacun : nom et barre à la même échelle, énergie,
// coût. La même liste dans Bilan et dans Appareils.

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { percent } from "../plan/format";
import type { DeviceEnergy } from "./data";
import { kindOf, settingsOf, useHouse } from "./home";
import { DeviceGlyph } from "./icons";
import { costOf } from "./model";
import { Plain } from "./ui";
import { energyText, shortDay } from "./units";

export function EnergyList({
  devices,
  note,
  chosen,
  onOpen,
  marked,
}: {
  devices: DeviceEnergy[]; // déjà triés
  note?: string; // ce que couvrent les mesures
  chosen?: string | null;
  onOpen: (key: string) => void;
  marked?: (key: string) => string | null; // à regarder : ce qui ne va pas
}) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const most = Math.max(0.05, ...devices.map((item) => item.energy_kwh ?? 0));
  const costs = devices.map(costOf);
  const priced = costs.some((item) => item.cost !== null);
  const partial = costs.some((item) => item.cost !== null && item.share < 1);
  return (
    <>
      <ul className="nx-list nx-energy-list" data-priced={priced}>
        {devices.map((item, index) => {
          const { cost, share } = costs[index];
          const alert = marked?.(item.key);
          // Le compteur du jour compte aussi la veille de l'appareil ; la frise, ses seuls cycles.
          // Cycles connus en partie : le reste de l'énergie en contient peut-être d'autres.
          const outside = item.cycles && item.cycles_kwh != null && !item.cycles_since ? (item.energy_kwh ?? 0) - item.cycles_kwh : 0;
          // Deux décimales quand la ligne détaille son total : les arrondis s'y additionnent.
          const digits = item.cycles && outside >= 0.05 ? 2 : 1;
          const count = item.cycles_at_least ? `≥\u00a0${item.cycles}` : (item.cycles ?? 0);
          const more = [
            item.cycles && outside >= 0.05 && t(item.cycles === 1 ? "next.cycles_energy_one" : "next.cycles_energy_other", { count, energy: energyText(item.cycles_kwh ?? null, 2) }),
            outside >= 0.05 && t("next.outside_cycles", { energy: energyText(outside, 2) }),
            item.cycles && outside < 0.05 ? t(item.cycles === 1 ? "next.cycles_one" : "next.cycles_other", { count }) : null,
            item.cycles === 0 && t("next.cycles_none"),
            item.cycles_since && t("next.cycles_since", { date: shortDay(item.cycles_since, language) }),
            item.cycles === null && item.energy_kwh !== null && settingsOf(house, item.key)?.behavior === "CycleBehavior" && t("next.cycles_unknown"),
            item.solar_percent !== null && house.solar ? t("next.solar_share", { percent: percent(item.solar_percent) }) : null,
          ].filter(Boolean);
          return (
            <li key={item.key}>
              <Plain aria-current={chosen === undefined ? undefined : item.key === chosen} onClick={() => onOpen(item.key)}>
                <DeviceGlyph kind={kindOf(house, item.key) ?? item.kind} size={24} />
                <span>
                  <b title={item.name}>{item.name}</b>
                  <i style={{ width: `${((item.energy_kwh ?? 0) / most) * 100}%` }} />
                  {alert && <small className="nx-to-check">{alert}</small>}
                </span>
                <span className="nx-energy-kwh">
                  {item.energy_kwh === null ? <small>{t("next.no_measure_lower")}</small> : <strong>{energyText(item.energy_kwh, digits)}</strong>}
                  {more.length > 0 && <small>{more.join(" · ")}</small>}
                </span>
                {priced && (
                  <span className="nx-energy-cost">
                    {cost === null ? <small>{item.energy_kwh === null ? "—" : t("next.cost_unknown")}</small> : <strong>{money(cost, { digits: 2 })}</strong>}
                    {cost !== null && share < 1 && <small>{t("next.cost_share", { percent: percent(Math.floor(share * 100)) })}</small>}
                  </span>
                )}
              </Plain>
            </li>
          );
        })}
      </ul>
      {devices.length > 0 && (
        <p className="nx-note">
          {note}
          {note && " "}
          {priced ? <Help label={t("next.tab.cost")} about={t("next.tab.cost")} text={[t("next.devices_cost"), partial && t("next.cost_partial")].filter(Boolean).join(" ")} /> : t("next.cost_none")}
        </p>
      )}
    </>
  );
}
