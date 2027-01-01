// Le détail d'un cycle sans demande connue, ouvert depuis la frise, « À venir » ou « Pourquoi ce
// plan ? ». Une demande, elle, se lit et se gère dans « Demandes » (``DayRequests``).

import { useI18n } from "../i18n/I18nProvider";
import { cycleLabels } from "../plan/cycleLabel";
import { capitalized } from "../plan/sky";
import { CycleActs, reasonOf } from "./CycleActs";
import { factsOf, readStep, stepText, toneOf } from "./cycleStep";
import { useDay, useNowMinute } from "./data";
import { kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { usePanel } from "./panel";
import { offOf, uidOf, useRequests } from "./requests";
import { useShell } from "./shell";
import { Message, Plain } from "./ui";

export default function CyclePanel({ cycle, day: opened, request: uid = null, times = false }: { cycle: string; day: string; request?: string | null; times?: boolean }) {
  const { language, t } = useI18n();
  const { today, view: current } = useShell();
  const { open, go } = usePanel();
  const house = useHouse();
  const minute = useNowMinute();
  const { requests } = useRequests();
  const asked = uid ? requests?.find((item) => uidOf(item) === uid) : undefined;
  const off = offOf(current).find((item) => (uid && item.request ? item.request === uid : item.device === cycle)) ?? null;
  const dropped = off !== null && (uid !== null || opened === today);
  const day = dropped ? today : asked?.status === "open" ? (asked.launched_on ?? asked.planned_day ?? opened) : opened;
  const { report, view } = useDay(day);

  const plan = view.data?.day === day ? view.data : undefined;
  const where = { cycle, uid, day, today, minute, plan, current, requests, off: dropped ? off : null };
  const reading = readStep(where);
  const { bars, request, known } = reading;
  const owned = house.devices.find((item) => (request ? item.key === request.device : item.name === cycle.replace(/ #\d+$/, "")));
  const label = cycleLabels([...bars.map((item) => item.id), ...offOf(day === today ? current : undefined).map((item) => item.device), ...(known ? [known] : [])]).get(known ?? "") ?? known ?? owned?.name ?? cycle;
  if (!requests || (!plan && !request) || (!plan && view.loading)) {
    return <Message title={t(!requests || report.loading || view.loading ? "next.loading" : "next.unavailable")} />;
  }
  const reason = reasonOf(where, reading);
  const facts = factsOf(reading, where, language, t);
  return (
    <div className="nx-start">
      <header className="nx-cycle-head">
        <DeviceGlyph kind={owned ? kindOf(house, owned.key) : null} size={34} />
        <div>
          <h2>{label}</h2>
          <p data-tone={toneOf(reading.step)}>{capitalized(stepText(reading, where, language, t))}</p>
        </div>
      </header>
      <CycleActs where={where} reading={reading} label={label} times={times} />
      {reason && <p>{reason}</p>}
      {facts && <p className="nx-cycle-facts">{facts}</p>}
      {owned && (
        <Plain
          className="nx-link"
          onClick={() => {
            open(null);
            go({ view: "devices", device: owned.key, tab: null });
          }}
        >
          {t("next.open_file")} <Glyph name="chevron-right" size={16} />
        </Plain>
      )}
    </div>
  );
}
