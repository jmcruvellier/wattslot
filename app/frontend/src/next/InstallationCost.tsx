// Réglages › Prix de l'installation : achats et aides datés, pour la jauge de Suivi. Rien n'est
// envoyé hors de la maison, et aucun calcul du planning ne s'en sert.

import { useState } from "react";

import { putJson } from "../api";
import NumberInput from "../common/NumberInput";
import { useCurrency } from "../i18n/currency";
import { useI18n } from "../i18n/I18nProvider";
import { reread } from "../plan/planView";
import { settingsChanged } from "../settings/changed";
import Unsaved from "../ui/UnsavedForm";
import { useApi } from "./data";
import { netPrice, type Installation, type Purchase } from "./followDays";
import { useShell } from "./shell";
import { Btn, Message, Plain } from "./ui";

type Draft = Omit<Purchase, "amount_eur"> & { amount_eur: number | null };

export default function InstallationCost() {
  const { t } = useI18n();
  const [version, setVersion] = useState(0);
  const { data, loading, reload } = useApi<Installation>("api/settings/installation", 0);
  if (!data) return <Message title={t(loading ? "next.loading" : "next.unavailable")} />;
  return (
    <Form
      key={version}
      saved={data.purchases}
      done={version > 0}
      onSaved={() => {
        reload();
        setVersion((count) => count + 1);
      }}
    />
  );
}

function Form({ saved, done, onSaved }: { saved: Purchase[]; done: boolean; onSaved: () => void }) {
  const { t } = useI18n();
  const { money, symbol } = useCurrency();
  const { today } = useShell();
  const [list, setList] = useState<Draft[]>(saved);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<"empty" | "failed" | null>(null);
  const [saving, setSaving] = useState(false);
  const change = (next: Draft[]) => {
    setList(next);
    setTouched(true);
    setError(null);
  };
  const edit = (index: number, more: Partial<Draft>) => change(list.map((one, at) => (at === index ? { ...one, ...more } : one)));
  const add = (aid: boolean) => change([...list, { day: today, amount_eur: null, label: "", aid }]);
  const full = list.filter((one): one is Purchase => one.amount_eur !== null && one.amount_eur > 0 && one.day !== "");
  const save = async (): Promise<boolean> => {
    if (saving) return false;
    if (full.length < list.length) {
      setError("empty");
      return false;
    }
    setSaving(true);
    try {
      await putJson<Installation>("api/settings/installation", { purchases: full.map((one) => ({ ...one, label: one.label.trim() })) });
    } catch {
      setError("failed");
      setSaving(false);
      return false;
    }
    setTouched(false);
    settingsChanged();
    await reread();
    onSaved();
    return true;
  };
  return (
    <form
      className="nx-unmetered-form nx-price-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p>{t("next.follow.cost.help")}</p>
      {list.length === 0 && <p className="nx-note">{t("next.follow.cost.none")}</p>}
      {list.map((one, index) => {
        const kind = t(one.aid ? "next.follow.cost.aid" : "next.follow.cost.purchase");
        return (
          <fieldset key={index} className="nx-price">
            <legend>{kind}</legend>
            <label className="nx-field">
              <span>{t("next.follow.cost.date")}</span>
              <input type="date" value={one.day} max={today} required onChange={(event) => edit(index, { day: event.target.value })} />
            </label>
            <label className="nx-field">
              <span>
                {t("next.follow.cost.amount")} ({symbol})
              </span>
              <NumberInput nullable min={0} max={1_000_000} value={one.amount_eur} aria-invalid={error === "empty" && !one.amount_eur} onChange={(value) => edit(index, { amount_eur: value })} />
            </label>
            <label className="nx-field nx-price-label">
              <span>
                {t("next.follow.cost.label")} <small>{t("next.unmetered.form.optional")}</small>
              </span>
              <input value={one.label} maxLength={80} autoComplete="off" placeholder={t(one.aid ? "next.follow.cost.aid_example" : "next.follow.cost.purchase_example")} onChange={(event) => edit(index, { label: event.target.value })} />
            </label>
            <Plain className="nx-ask-quiet" onClick={() => change(list.filter((_, at) => at !== index))}>
              {t("next.follow.cost.remove")}
            </Plain>
          </fieldset>
        );
      })}
      <div className="nx-price-add">
        <Btn onClick={() => add(false)}>{t("next.follow.cost.add_purchase")}</Btn>
        <Btn onClick={() => add(true)}>{t("next.follow.cost.add_aid")}</Btn>
      </div>
      {list.length > 0 && (
        <p className="nx-price-total">
          <span>{t("next.follow.cost.net")}</span>
          <b>{money(netPrice(full, null))}</b>
        </p>
      )}
      <p className="nx-note">{t("next.follow.cost.before")}</p>
      {error && <p role="alert">{t(`next.follow.cost.${error}`)}</p>}
      {done && !touched && <p role="status">{t("next.follow.cost.saved")}</p>}
      <div className="nx-ask-actions">
        <Unsaved quiet dirty={touched} save={save} />
        <Btn primary type="submit" disabled={saving || !touched}>
          {t("next.unmetered.form.save")}
        </Btn>
      </div>
    </form>
  );
}
