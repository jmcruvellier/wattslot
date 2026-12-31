// Bilan, onglet Appareils d'une maison avec panneaux ou batterie : ce que chacun a coûté au réseau
// et ce que le soleil et la batterie lui ont évité, puis le compte jusqu'à l'économie de la maison.

import { useState, type CSSProperties, type ReactNode } from "react";

import Help from "../common/Help";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { sharePart } from "../plan/format";
import { shownSaving } from "./cost";
import { useDetails } from "./EnergyList";
import { kindOf, useHouse } from "./home";
import { DeviceGlyph, Glyph } from "./icons";
import { costOf } from "./model";
import { amountsOf, savedOf, together, whole, type Amounts, type SavingRow, type Savings } from "./savings";
import { Facts, Plain } from "./ui";
import { energyText } from "./units";
import { fileOf, namesOf, type Row } from "./unmetered";

const PARTS = [
  ["paid", "var(--nx-grid)"],
  ["solar", "var(--nx-stack-solar)"],
  ["battery", "var(--nx-stack-battery)"],
] as const;

export default function DeviceSavings({ savings, every, note, onOpen }: { savings: Savings; every: Row[]; note?: string; onOpen: (key: string) => void }) {
  const { t } = useI18n();
  const { code, money } = useCurrency();
  const house = useHouse();
  const details = useDetails(every);
  const [open, setOpen] = useState(false);
  const { rows, others, rest } = savings;
  const small = together(others);
  const parts = PARTS.filter(([key]) => key === "paid" || house[key]);
  const most = Math.max(0.01, whole(rest.amounts), ...(others.length > 0 && !open ? [whole(small.amounts)] : []), ...rows.map((one) => (one.amounts ? whole(one.amounts) : 0)));
  const line = ({ glyph, name, kwh, amounts, guess = "", below }: { glyph: ReactNode; name: string; kwh: string | null; amounts: Amounts | null; guess?: string; below?: ReactNode }) => (
    <>
      <span className="nx-saving-head">
        {glyph}
        <b title={name}>{name}</b>
        {kwh && <small>{kwh}</small>}
        <strong>{amounts ? guess + money(savedOf(amounts)) : "—"}</strong>
      </span>
      {amounts && (
        <>
          <span className="nx-saving-bar" aria-hidden="true" style={{ "--share": Math.max(0, whole(amounts)) / most } as CSSProperties}>
            {parts.map(([key, color]) => amounts[key] > 0 && <i key={key} style={{ flexGrow: amounts[key], background: color }} />)}
          </span>
          <span className="nx-saving-parts">
            {parts.map(([key]) => (
              <span key={key}>
                {t(`next.savings.${key}`)} <b>{guess + money(amounts[key])}</b>
              </span>
            ))}
          </span>
        </>
      )}
      {below}
    </>
  );
  const row = ({ row: item, amounts, inside }: SavingRow) => {
    const { guess, texts } = details(item, null);
    const share = costOf(item).share;
    const more = [...texts, amounts === null && t("next.cost_unknown"), amounts !== null && share < 1 && t("next.cost_share", { percent: sharePart(share * 100) })].filter(Boolean);
    return (
      <li key={item.key}>
        <Plain onClick={() => onOpen(item.key)}>
          {line({
            glyph: <DeviceGlyph kind={kindOf(house, item.key) ?? item.kind} size={24} />,
            name: item.name,
            kwh: item.energy_kwh === null ? null : guess + energyText(item.energy_kwh),
            amounts,
            guess,
            below: (
              <>
                {more.length > 0 && <small>{more.join(" · ")}</small>}
                {item.exceeded && <small className="nx-to-check">{t("next.upstream.exceeded")}</small>}
              </>
            ),
          })}
        </Plain>
        {inside.map((one) => {
          const own = amountsOf(one);
          const { guess: about } = details(one, null);
          return (
            <Plain key={one.key} className="nx-saving-inside" onClick={() => onOpen(one.key)}>
              <DeviceGlyph kind={kindOf(house, one.key) ?? one.kind} size={18} />
              <span>
                {t("next.savings.of_which", { device: one.name })}
                {one.energy_kwh !== null && ` : ${about}${energyText(one.energy_kwh)}`}
                {own && `, ${t("next.savings.amount", { amount: about + money(savedOf(own)) })}`}
              </span>
            </Plain>
          );
        })}
      </li>
    );
  };
  return (
    <div className="nx-savings">
      <div className="nx-keys">
        {parts.map(([key, color]) => (
          <span key={key}>
            <i style={{ background: color }} />
            {t(`next.savings.key.${key}`)}
          </span>
        ))}
      </div>
      <p className="nx-note">{t("next.savings.bar")}</p>
      <p className="nx-saving-titles">
        <span>{t("next.savings.device")}</span>
        <span>{t("next.savings.saved")}</span>
      </p>
      <ul className="nx-saving-list">
        {rows.map(row)}
        {others.length > 0 && (
          <li>
            <Plain aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? (
                <span className="nx-saving-head">
                  <Glyph name="up" size={18} />
                  {t("next.upstream.less")}
                </span>
              ) : (
                line({ glyph: <Glyph name="down" size={24} />, name: t("next.savings.others", { count: others.length }), kwh: energyText(small.kwh), amounts: small.amounts })
              )}
            </Plain>
          </li>
        )}
        {open && others.map(row)}
        <li>
          <div>
            {line({
              glyph: <Glyph name="house" size={24} />,
              name: t("next.savings.rest"),
              kwh: energyText(Math.max(0, rest.kwh)),
              amounts: rest.amounts,
              below: <small>{t("next.savings.rest_help")}</small>,
            })}
          </div>
          {rest.inside.map((one) => {
            const own = amountsOf(one);
            return (
              <Plain key={one.key} className="nx-saving-inside" onClick={() => onOpen(fileOf(one.key))}>
                <DeviceGlyph kind={one.icon} size={18} />
                <span>
                  {t("next.savings.estimated", { device: namesOf(one.names) })} : ≈&nbsp;{energyText(one.energy_kwh)}
                  {own && `, ${t("next.savings.amount", { amount: `≈\u00a0${money(savedOf(own))}` })}`}
                </span>
              </Plain>
            );
          })}
        </li>
      </ul>
      <div className="nx-saving-total">
        <Facts
          items={[
            { label: t("next.savings.devices"), value: money(savedOf(savings.devices)) },
            { label: t("next.savings.rest"), value: money(savedOf(rest.amounts)) },
            savings.sold > 0 && { label: t("next.savings.sold"), value: money(savings.sold) },
            savings.recharge >= 0.005 && { label: t("next.savings.recharge"), value: money(-savings.recharge) },
            { label: t("next.savings.house"), value: money(shownSaving(savings.cost, savings.reference, code).amount) },
          ]}
        />
        <p className="nx-note">
          {note} <Help label={t("next.savings.how")} about={t("next.savings.house")} text={t("next.savings.how_text")} />
        </p>
      </div>
    </div>
  );
}
