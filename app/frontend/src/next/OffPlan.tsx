// Sous la frise d'un jour : les demandes sans bloc, puis, discrètes, celles annulées pour
// aujourd'hui. Chacune s'ouvre comme un bloc de la frise, avec ses actions.

import { useI18n } from "../i18n/I18nProvider";
import type { DayView } from "../plan/types";
import { useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { notComputed, offOf, uidOf, unplaced, useRequests } from "./requests";
import { useShell } from "./shell";
import { Plain } from "./ui";

export interface OffPlanItem {
  id: string;
  name: string;
  kind: string | null;
  open: () => void;
  computed: boolean;
}

/** Ce que la frise du jour ne montre pas. */
export function useOffPlan(view: DayView | undefined): { waiting: OffPlanItem[]; off: OffPlanItem[] } {
  const { today } = useShell();
  const { open } = usePanel();
  const house = useHouse();
  const { requests } = useRequests();
  if (!view || view.kind === "yesterday") return { waiting: [], off: [] };
  const kind = (name: string) => house.devices.find((item) => item.name === name.replace(/ #\d+$/, ""))?.kind ?? null;
  const item = (id: string, name: string, request: string | null, computed = true): OffPlanItem => ({
    id,
    name,
    kind: kind(name),
    computed,
    open: () => open({ kind: "start", cycle: name, day: view.day, request }),
  });
  const nameOf = (key: string) => house.devices.find((one) => one.key === key)?.name ?? key;
  return {
    waiting: unplaced(requests ?? [], view, today).map((one) => item(uidOf(one), nameOf(one.device), uidOf(one), !notComputed(one, view))),
    off: view.day === today ? offOf(view).map((one) => item(one.request ?? one.device, one.device, one.request)) : [],
  };
}

export default function OffPlan({ view }: { view: DayView | undefined }) {
  const { t } = useI18n();
  const { waiting, off } = useOffPlan(view);
  if (waiting.length === 0 && off.length === 0) return null;
  return (
    <ul className="nx-offplan">
      {waiting.map((item) => (
        <li key={item.id}>
          <Plain onClick={item.open}>
            <DeviceGlyph kind={item.kind} size={20} />
            <b>{item.name}</b>
            <small>{t(item.computed ? "next.asked.unplaced" : "requests.not_computed")}</small>
            <Glyph name="chevron-right" size={16} />
          </Plain>
        </li>
      ))}
      {off.map((item) => (
        <li key={item.id} data-dim>
          <Plain onClick={item.open}>
            <DeviceGlyph kind={item.kind} size={20} />
            <span>{item.name}</span>
            <small>{t("next.asked.off_today")}</small>
            <Glyph name="chevron-right" size={16} />
          </Plain>
        </li>
      ))}
    </ul>
  );
}
