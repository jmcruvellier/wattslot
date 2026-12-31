// Consommation non attribuée : à quelles heures elle tombe, puis ce qu'elle est d'après les
// habitudes de la maison (fond, récurrent, pics, petit reste). Une estimation du serveur
// (unattributed.py), qui ne nomme jamais un appareil.

import type { CSSProperties } from "react";

import Help from "../common/Help";
import { useI18n } from "../i18n/I18nProvider";
import { kwh as number, shareText, slotEnd, wholeHour } from "../plan/format";
import type { Unattributed, UnattributedKind, UnattributedPart } from "./data";
import Plot from "./Plot";
import type { Period } from "./routes";
import { energyText, roundedParts } from "./units";

/** Part déjà arrondie avec les autres (``roundedParts``) : écrite telle quelle, sans centième inventé. */
const rounded = (value: number, digits: number) => `${number(value, digits)} kWh`;

const KINDS: UnattributedKind[] = ["base", "recurring", "peak", "other", "unsplit"];
const color = (kind: UnattributedKind) => `var(--nx-rest-${kind})`;

/** Puissance arrondie : c'est une moyenne estimée. */
const about = (watts: number) => (watts >= 50 ? Math.round(watts / 10) * 10 : watts);

export function UnattributedSplit({ split, energy, period }: { split: Unattributed; energy: number; period: Period }) {
  const { language, t } = useI18n();
  const name = t("next.unattributed.name");
  if (split.parts.length === 0) return <p className="nx-note">{t("next.unattributed.short")}</p>;

  const slot = (from: number, to: number) => t("next.unattributed.slot", { from: wholeHour(from, language), to: wholeHour(to, language) });
  const days = (count: number) => t("next.unattributed.days", { count, total: split.days });
  const detail = (part: UnattributedPart): string => {
    if (part.kind === "base") return t("next.unattributed.power", { watts: about(part.mean_w ?? 0) });
    if (part.kind === "peak" && period !== "day") return days(part.days);
    if (part.kind === "other" || part.kind === "unsplit") return t(`next.unattributed.${part.kind}_help`);
    const said = part.slots.map((item) => (period === "day" ? slot(item.start, item.end) : `${slot(item.start, item.end)}, ${days(item.days)}`));
    // Une plage et ses jours par ligne ; un jour seul tient sur une.
    return [...said, part.more_slots && t("next.unattributed.more_slots")].flatMap((text) => (text ? [text.replaceAll(" ", "\u00a0")] : [])).join(period === "day" ? " · " : "\n");
  };
  // Les énergies écrites s'additionnent au total écrit, et les parts à 100.
  const shown = split.parts.map((part) => part.energy_kwh);
  const written = roundedParts(shown, energy, 1);
  const rows = split.parts.map((part, index) => ({ part, kwh: written[index] })).filter(({ kwh }) => kwh > 0);
  const shares = roundedParts(rows.map(({ part }) => part.energy_kwh), 100, 0);

  const month = (value: number) => new Date(2026, value - 1, 15).toLocaleDateString(language, { month: "long" });
  const by = period === "year" ? 1 : 0; // les mois commencent à 1
  const size = period === "year" ? 12 : 24;
  const bars = new Map(split.bars.map((bar) => [bar.start - by, bar.parts]));
  const [first, last] = [Math.min(...bars.keys()), Math.max(...bars.keys())];
  const caption = t(`next.unattributed.chart_${period === "week" ? "month" : period}`);
  return (
    <div className="nx-unattributed">
      <small className="nx-unattributed-title">{caption}</small>
      <Plot
        label={`${name}, ${caption}`}
        unit="kWh"
        domain={[0, size]}
        ticks={
          period === "year"
            ? Array.from({ length: 12 }, (_, index) => ({
                x: index + 0.5,
                label: new Date(2026, index, 15).toLocaleDateString(language, { month: "short" }),
                short: new Date(2026, index, 15).toLocaleDateString(language, { month: "narrow" }),
              }))
            : [0, 6, 12, 18, 24].map((hour) => ({ x: hour, label: wholeHour(hour, language) }))
        }
        // Toutes les cases, même sans mesure : janvier vide donnait sinon les chiffres de juin.
        stops={Array.from({ length: size }, (_, x) => x + 0.5)}
        min={0.1}
        tight
        gaps={Array.from({ length: size }, (_, x) => x)
          .filter((x) => x > first && x < last && !bars.has(x))
          .map((x) => ({ from: x, to: x + 1, partial: false }))}
        columns={[...bars].map(([x, parts]) => ({ from: x, to: x + 1, parts: KINDS.filter((kind) => parts[kind]).map((kind) => ({ key: kind, color: color(kind), value: Math.max(0, parts[kind] ?? 0) })) }))}
        read={(at) => {
          const x = Math.floor(at);
          const parts = bars.get(x);
          const title = period === "year" ? month(x + 1) : `${wholeHour(x, language)} – ${slotEnd(x, language)}`;
          if (!parts) return { title, rows: [{ label: t("next.unattributed.no_measure"), value: "" }] };
          const kinds = KINDS.filter((kind) => (parts[kind] ?? 0) >= 0.005);
          const total = Object.values(parts).reduce((sum, value) => sum + value, 0);
          const digits = period === "year" ? 1 : 2;
          const values = roundedParts(kinds.map((kind) => parts[kind] ?? 0), total, digits);
          return {
            title: period === "week" || period === "month" ? `${title} · ${t("next.unattributed.mean")}` : title,
            rows: [
              { label: t("next.unattributed.total"), value: energyText(total, digits) },
              ...kinds.map((kind, index) => ({ label: t(`next.unattributed.${kind}`), value: rounded(values[index], digits), color: color(kind) })),
            ],
          };
        }}
      />
      <ul>
        {rows.map(({ part, kwh }, index) => (
          <li key={part.kind}>
            <i style={{ background: color(part.kind) } as CSSProperties} />
            <span>
              {t(`next.unattributed.${part.kind}`)}
              <small>{detail(part)}</small>
            </span>
            <b>
              {rounded(kwh, 1)}
              <small>{shareText(shares[index])}</small>
            </b>
          </li>
        ))}
      </ul>
      <p className="nx-note">
        {t("next.unattributed.estimated")}
        {split.refining && ` ${t("next.unattributed.refining")}`}
        {"\u00a0"}
        <Help text={t("next.unattributed.how")} about={name} />
      </p>
    </div>
  );
}
