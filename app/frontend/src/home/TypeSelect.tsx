// « Type d'appareil » : tous les types par famille, avec leur icône et une recherche qui connaît
// les mots courants (« frigo », « clim »). Dans l'ancien design, la liste du navigateur.

import { useEffect, useState, type ReactNode } from "react";

import { getJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { DeviceGlyph } from "../next/icons";
import { useCards } from "../ui/cards";
import { SearchSelect, type Item } from "../ui/Select";
import { FAMILIES, isNature } from "./natures";
import type { DeviceType, DeviceTypes } from "./types";

// Mots de chaque type dans les six langues : les mêmes pour toute la session.
let known: Record<string, string[]> | null = null;

function useWords(wanted: boolean): Record<string, string[]> {
  const [words, setWords] = useState(known ?? {});
  useEffect(() => {
    if (!wanted || known) return;
    let cancelled = false;
    getJson<DeviceTypes>("api/home/types")
      .then((found) => {
        known = found.words ?? null;
        if (!cancelled && known) setWords(known);
      })
      .catch(() => undefined); // sans eux, la recherche lit les libellés
    return () => {
      cancelled = true;
    };
  }, [wanted]);
  return words;
}

export default function TypeSelect({
  value,
  onChange,
  types = [],
  loads = false,
  label,
  face,
}: {
  value: string; // un type, ou « custom: » et la clé d'un type propre
  onChange: (value: string) => void;
  types?: DeviceType[]; // types propres à la maison
  loads?: boolean; // seulement les types précis et « Autre consommation »
  label?: string;
  face?: ReactNode; // à la place du champ : une ligne qui ouvre la liste
}) {
  const { t } = useI18n();
  const cards = useCards();
  const words = useWords(cards);
  const nameOf = (type: string) => t(type === "GridConnection" ? "home.types.grid" : `kind.${type}`);
  const families = FAMILIES.map((family) => ({
    label: t(`home.types.family.${family.key}`),
    items: family.types
      .filter((type) => !loads || isNature(type) || type === "OtherLoad")
      .map((type): Item => ({ value: type, label: nameOf(type), name: nameOf(type), id: "", words: words[type], fallback: type === "OtherLoad", mark: <DeviceGlyph kind={type} size={24} /> })),
  })).filter((family) => family.items.length > 0);
  if (types.length > 0) {
    families.push({
      label: t("home.types.family.own"),
      items: types.map((own) => ({
        value: `custom:${own.key}`,
        label: t("home.custom_kind", { name: own.name, parent: nameOf(own.parent) }),
        name: own.name,
        id: nameOf(own.parent),
        mark: <DeviceGlyph kind={own.parent} size={24} />,
      })),
    });
  }
  if (!cards) {
    return (
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        {families.map((family) => (
          <optgroup key={family.label} label={family.label}>
            {family.items.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    );
  }
  return (
    <SearchSelect
      items={families.flatMap((family) => family.items.map((item) => ({ ...item, group: family.label })))}
      value={value}
      aria-label={label}
      face={face}
      texts={{ title: t("home.types.label"), search: t("home.types.search"), none: t("home.types.none") }}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
