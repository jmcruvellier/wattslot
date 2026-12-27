// Modifications d'un tarif en cours de saisie, partagées par les deux présentations de l'éditeur.

import { ANNOUNCED_PRESETS, TARIFF_TEMPLATES, type AnnouncedPreset, type Tariff, type TariffKind } from "./configuration";

// Remplace les sortes de jours par celles d'un jour annoncé connu (prix indicatifs).
export function withPreset(tariff: Tariff, preset: AnnouncedPreset): Tariff {
  const { colors, color_day_start_hour } = ANNOUNCED_PRESETS[preset];
  return { ...tariff, kind: "DayColorTariff", colors, color_day_start_hour, base_eur_kwh: colors[0].base_eur_kwh };
}

/** Autre type de tarif : ses prix de départ, le reste du contrat gardé. */
export function withKind(tariff: Tariff, kind: TariffKind): Tariff {
  return {
    ...TARIFF_TEMPLATES[kind],
    export_eur_kwh: tariff.export_eur_kwh,
    export_entity: tariff.export_entity,
    subscription_eur_month: tariff.subscription_eur_month,
    contract_kva: tariff.contract_kva,
    holidays: tariff.holidays,
  };
}

// Le tarif lit-il des prix fixes dans HA ? (l'unité des entités s'affiche alors)
export function readsFixedPrices(tariff: Tariff): boolean {
  const owners = [tariff, ...tariff.colors];
  return owners.some((owner) => Boolean(owner.base_eur_kwh_entity) || owner.bands.some((band) => Boolean(band.eur_kwh_entity)));
}
