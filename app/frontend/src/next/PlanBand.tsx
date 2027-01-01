// Ce que deviennent les demandes qu'on vient de faire, en tête de « Faire tourner » et de
// « Demandes » : enregistrées et pas encore calculées, puis leurs heures, ou un calcul qui a échoué.

import { useI18n } from "../i18n/I18nProvider";
import { clock } from "../plan/format";
import { computeNow, useProgress } from "../plan/recalculation";
import { dayOfRequest } from "./cycleStep";
import { Glyph } from "./icons";
import { usePanel } from "./panel";
import { dayText, uidOf, useRequests, type UserRequest } from "./requests";
import { useShell } from "./shell";
import { Btn, Plain } from "./ui";

/** Les demandes à annoncer : d'abord sans créneau, puis dans l'ordre où elles tourneront. */
export function inOrder(found: UserRequest[], unplaced: number[], today: string): UserRequest[] {
  const at = (item: UserRequest) => `${unplaced.includes(item.id) ? 0 : 1} ${dayOfRequest(item, today)} ${String(item.start_min ?? 1440).padStart(4, "0")}`;
  return [...found].sort((a, b) => at(a).localeCompare(at(b)));
}

/** ``day`` : la liste de ce jour est juste dessous ; seul ce qu'elle ne montre pas est dit. */
export function PlanBand({ day }: { day?: string }) {
  const { language, t } = useI18n();
  const { today } = useShell();
  const { open } = usePanel();
  const { state, asked, here, missing } = useProgress();
  const { requests, devices } = useRequests();
  const of = (ids: number[]) => ids.flatMap((id) => requests?.find((item) => item.id === id && item.status === "open") ?? []);
  const name = (item: UserRequest) => devices?.find((one) => one.key === item.device)?.name ?? item.device;
  const computing = state === "waiting" || state === "running";
  const see = (item: UserRequest) => open({ kind: "requests", day: dayOfRequest(item, today), focus: uidOf(item) });

  if (state === "failed") {
    return (
      <div className="nx-asked" role="alert" data-level="alert">
        <Glyph name="alert" size={18} />
        <span>
          <b>{asked.length > 0 ? t(asked.length === 1 ? "next.asked.saved_one" : "next.asked.saved_other", { count: asked.length }) : t("next.asked.saved_changes")}</b>
          <small>{t("next.asked.compute_failed")}</small>
        </span>
        <Btn onClick={computeNow}>{t("next.asked.retry")}</Btn>
      </div>
    );
  }
  if (state === "planned" || (computing && asked.length > 0)) {
    const names = [...new Set(of(asked).map(name))].join(", ");
    return (
      <div className="nx-asked" role="status" data-stacked>
        <Glyph name={computing ? "refresh" : "check"} size={18} />
        <span>
          <b>{asked.length > 0 ? t(asked.length === 1 ? "next.asked.saved_one" : "next.asked.saved_other", { count: asked.length }) : t("next.asked.saved_changes")}</b>
          <small>{computing ? t("next.sync.computing") : day ? t("next.asked.when_computed") : names}</small>
        </span>
        <div>
          <Btn disabled={computing} onClick={computeNow}>
            {t("next.asked.compute")}
          </Btn>
          {!day && (
            <Plain className="nx-link" onClick={() => open({ kind: "requests", day: today })}>
              {t("next.asked.see_all")}
            </Plain>
          )}
        </div>
      </div>
    );
  }
  const told = of(here).filter((item) => !day || dayOfRequest(item, today) !== day);
  const found = inOrder(told, missing, today);
  // Le résultat arrive avant les heures : rien n'est dit d'ici là.
  const without = (item: UserRequest) => missing.includes(item.id);
  if (found.length === 0 || found.some((item) => !without(item) && !item.planned_day)) return null;
  const alert = found.some(without);
  return (
    <div className="nx-asked" role="status" data-level={alert ? "alert" : undefined}>
      <Glyph name={alert ? "alert" : "check"} size={18} />
      <span>
        {found.map((item) => (
          <span key={item.id}>
            <b>{name(item)}</b>{" "}
            {without(item)
              ? t("next.asked.set_none")
              : item.start_min == null
                ? t("next.asked.set_day", { day: dayText(item.planned_day!, today, language, t) })
                : t("next.asked.set_at", { day: dayText(item.planned_day!, today, language, t), time: clock(item.start_min, language) })}
          </span>
        ))}
      </span>
      <Btn onClick={() => see(found[0])}>{t("next.asked.see")}</Btn>
    </div>
  );
}
