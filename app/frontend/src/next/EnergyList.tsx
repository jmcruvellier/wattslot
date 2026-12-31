// Équipements d'une période, une ligne basse chacun : nom et barre à la même échelle, énergie,
// coût. La même liste dans Bilan et dans Appareils.

import { useState, type CSSProperties, type ReactNode } from "react";

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { sharePart, wholeHour } from "../plan/format";
import { solarText } from "./solarShare";
import { kindOf, settingsOf, useHouse } from "./home";
import { DeviceGlyph } from "./icons";
import { Unusual } from "./toCheck";
import { costOf } from "./model";
import { Plain } from "./ui";
import { energyText, shortDay } from "./units";
import type { Row } from "./unmetered";
import { branches, type Branch } from "./upstream";

/** Au-delà, les plus petits équipements d'un même groupe attendent d'être demandés. */
const MOST_CHILDREN = 6;

/** Traits qui relient un équipement à celui d'en amont. */
function Rails({ levels }: { levels: boolean[] }) {
  return levels.map((on, index) => {
    const own = index === levels.length - 1;
    return (on || own) && <s key={index} aria-hidden="true" data-own={own} data-on={on} style={{ "--level": index } as CSSProperties} />;
  });
}

/** Ce qu'une ligne dit de son énergie, sous elle : cycles, estimation, manques. ``guess`` : « ≈ »
 * devant ce qui n'est pas tout mesuré. ``every`` : tous les équipements, pour en nommer un autre. */
// eslint-disable-next-line react-refresh/only-export-components
export function useDetails(every: Row[]) {
  const { language, t } = useI18n();
  const house = useHouse();
  const nameOf = (key: string) => house.devices.find((item) => item.key === key)?.name ?? every.find((item) => item.key === key)?.name ?? key;
  // Équipement sans capteur : ce que son énergie estimée recouvre, à dire sous elle.
  const estimatedText = ({ estimate, measured_kwh: measured }: Row) => {
    if (!estimate) return [];
    const lacking = estimate.missing_hours ? t("next.unmetered.missing_hours", { count: estimate.missing_hours }) : null;
    if (estimate.energy_kwh <= 0) return [lacking];
    const about = `≈\u00a0${energyText(estimate.energy_kwh)}`;
    return [
      estimate.linked
        ? measured == null
          ? t("next.unmetered.estimated")
          : t("next.unmetered.mixed", { measured: energyText(measured), estimated: about })
        : estimate.days === 1
          ? t("next.unmetered.estimated_at", { hours: estimate.slots.map(([from, to]) => t("next.unattributed.slot", { from: wholeHour(from, language), to: wholeHour(to, language) })).join(", ") })
          : t("next.unmetered.estimated_days", { count: estimate.days }),
      estimate.devices.length > 1 && t("next.unmetered.unknown_split"),
      estimate.reduced && t("next.unmetered.reduced"),
      lacking,
    ];
  };
  return (item: Row, apart: string | null) => {
    // Sans sa mesure : ce que ses équipements ont consommé est un minimum, pas une mesure.
    const lacks = item.partial_kwh ?? 0; // un manque infime ne se dit pas, comme pour les coûts
    const least = lacks >= 0.05 && lacks >= 0.005 * (item.energy_kwh ?? 0) ? lacks : null;
    // Le compteur du jour compte aussi la veille de l'appareil ; la frise, ses seuls cycles.
    // Cycles connus en partie : le reste de l'énergie en contient peut-être d'autres.
    const outside = item.cycles && item.cycles_kwh != null && !item.cycles_since ? (item.energy_kwh ?? 0) - item.cycles_kwh : 0;
    // Deux décimales quand la ligne détaille son total : les arrondis s'y additionnent.
    const digits = item.cycles && outside >= 0.05 ? 2 : 1;
    const count = item.cycles_at_least ? `≥\u00a0${item.cycles}` : (item.cycles ?? 0);
    // Une part estimée suffit : le total n'est plus une mesure.
    const guess = (item.estimate?.energy_kwh ?? 0) > 0 ? "≈\u00a0" : "";
    const inside = item.estimate?.parent && item.energy_kwh === null ? nameOf(item.estimate.parent) : null;
    const texts = [
      ...estimatedText(item),
      least !== null && (item.energy_kwh === null ? t("next.upstream.partial") : t("next.upstream.incomplete", { energy: energyText(least) })),
      apart !== null && inside === null && t("next.upstream.included", { device: nameOf(apart) }),
      item.cycles && outside >= 0.05 && t(item.cycles === 1 ? "next.cycles_energy_one" : "next.cycles_energy_other", { count, energy: energyText(item.cycles_kwh ?? null, 2) }),
      outside >= 0.05 && t("next.outside_cycles", { energy: energyText(outside, 2) }),
      item.cycles && outside < 0.05 ? t(item.cycles === 1 ? "next.cycles_one" : "next.cycles_other", { count }) : null,
      item.cycles === 0 && t("next.cycles_none"),
      item.cycles_since && t("next.cycles_since", { date: shortDay(item.cycles_since, language) }),
      item.cycles === null && item.energy_kwh !== null && settingsOf(house, item.key)?.behavior === "CycleBehavior" && t("next.cycles_unknown"),
    ].filter((text): text is string => Boolean(text));
    return { guess, least, digits, inside, texts };
  };
}

export function EnergyList({
  devices,
  note,
  chosen,
  onOpen,
  marked,
  unchanged,
  every = devices,
}: {
  devices: Row[]; // déjà triés
  note?: string; // ce que couvrent les mesures
  chosen?: string | null;
  onOpen: (key: string) => void;
  marked?: (key: string) => string | null; // à regarder : ce qui ne va pas
  unchanged?: (key: string) => string | null; // jour depuis lequel son compteur n'avance plus
  every?: Row[]; // tous les équipements, quand la liste n'en montre qu'une partie
}) {
  const { language, t } = useI18n();
  const { money } = useCurrency();
  const house = useHouse();
  const most = Math.max(0.05, ...devices.map((item) => item.energy_kwh ?? 0));
  const [opened, setOpened] = useState<string[]>([]);
  const costs = devices.map(costOf);
  const priced = costs.some((item) => item.cost !== null);
  const partial = costs.some((item) => item.cost !== null && item.share < 1);
  const details = useDetails(every);
  const holds = (branch: Branch<Row>): boolean => branch.item.key === chosen || branch.children.some(holds);
  // Une ligne, puis celles des équipements branchés derrière elle. ``rails`` : les niveaux dont le
  // trait continue plus bas ; ``end`` : la dernière ligne de son groupe, qui en porte le filet.
  const rows = (list: Branch<Row>[], rails: boolean[] = [], end = true): ReactNode[] =>
    list.flatMap((branch, index) => {
      const { item, children } = branch;
      const depth = rails.length;
      const last = index === list.length - 1;
      const own = depth === 0 ? [] : [...rails.slice(0, -1), !last || rails[depth - 1]];
      const rest = children.slice(MOST_CHILDREN);
      const held = rest.some(holds);
      const open = held || opened.includes(item.key);
      const more = rest.length > 0 && !held;
      const closing = end && (last || depth === 0);
      return [
        row(branch, own, closing && children.length === 0),
        ...rows(open ? children : children.slice(0, MOST_CHILDREN), [...own, more], closing && !more),
        more && (
          <li key={`${item.key}/more`} className="nx-energy-more" data-inside="true" data-end={closing} style={{ "--depth": depth + 1 } as CSSProperties}>
            <Rails levels={[...own, false]} />
            <Plain className="nx-link" aria-expanded={open} onClick={() => setOpened((all) => (open ? all.filter((key) => key !== item.key) : [...all, item.key]))}>
              {t(open ? "next.upstream.less" : "next.upstream.more", { count: rest.length })}
            </Plain>
          </li>
        ),
      ];
    });
  const row = ({ item, apart }: Branch<Row>, rails: boolean[], end: boolean) => {
    const depth = rails.length;
    const { cost, share } = costOf(item);
    const still = item.energy_kwh === 0 ? unchanged?.(item.key) : null;
    const alert = marked?.(item.key);
    const { guess, least, digits, inside, texts } = details(item, apart);
    const almost = (said: string) => (said.startsWith("<") || said.startsWith(">") ? said : guess + said); // « < 0,01 € » dit déjà l'à-peu-près
    const more = [...texts, item.solar_percent !== null && house.solar && !still ? almost(solarText(item.solar_percent, house.battery, t)) : null].filter(Boolean);
    return (
      <li key={item.key} data-alert={alert ? true : undefined} data-inside={depth > 0} data-end={end} style={depth > 0 ? ({ "--depth": depth } as CSSProperties) : undefined}>
        <Rails levels={rails} />
        <Plain aria-current={chosen === undefined ? undefined : item.key === chosen} onClick={() => onOpen(item.key)}>
          <DeviceGlyph kind={kindOf(house, item.key) ?? item.kind} size={depth > 0 ? 20 : 24} />
          <span>
            <b title={item.name}>{item.name}</b>
            <i
              data-estimated={guess ? (item.measured_kwh ? "partly" : "all") : undefined}
              style={{ "--share": (item.energy_kwh ?? 0) / most, "--measured": (item.measured_kwh ?? 0) / (item.energy_kwh || 1) } as CSSProperties}
            />
            {item.exceeded && <small className="nx-to-check">{t("next.upstream.exceeded")}</small>}
            {alert && <Unusual text={alert} />}
          </span>
          <span className="nx-energy-kwh">
            {still ? (
              <small>{t("next.upstream.unchanged_since", { date: shortDay(still, language) })}</small>
            ) : item.energy_kwh !== null ? (
              <strong>{guess + energyText(item.energy_kwh, digits)}</strong>
            ) : least !== null ? (
              <strong>{`≥\u00a0${energyText(least)}`}</strong>
            ) : (
              <small>{inside === null ? t("next.no_measure_lower") : t("next.unmetered.inside", { device: inside })}</small>
            )}
            {more.length > 0 && <small>{more.join(" · ")}</small>}
          </span>
          {priced && (
            <span className="nx-energy-cost">
              {cost === null || still ? <small>{item.energy_kwh === null || still ? "—" : t("next.cost_unknown")}</small> : <strong>{almost(money(cost))}</strong>}
              {cost !== null && !still && share < 1 && <small>{t("next.cost_share", { percent: sharePart(share * 100) })}</small>}
            </span>
          )}
        </Plain>
      </li>
    );
  };
  return (
    <>
      <ul className="nx-list nx-energy-list" data-priced={priced}>
        {rows(branches(devices, every))}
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
