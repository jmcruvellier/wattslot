// Temps de l'entité météo de HA dans les vues (issue 454, lot 2) : icône et mot de l'état de HA,
// températures et pluie dans les unités de l'entité. Un état inconnu s'affiche tel que HA le
// donne ; une valeur absente (probabilité, pluie au-delà des premières heures…) ne s'affiche pas.

import type { IconName } from "../ui/iconPaths";
import { kwh } from "./format";
import type { SkyDay, SkyHour } from "./types";

// États de HA (``weather.get_forecasts``) ; « exceptional » et un état inconnu : un nuage.
export const SKY_ICONS: Record<string, IconName> = {
  sunny: "today",
  "clear-night": "moon",
  partlycloudy: "cloud-sun",
  cloudy: "cloud",
  fog: "fog",
  rainy: "cloud-rain",
  pouring: "cloud-rain",
  hail: "cloud-rain",
  snowy: "cloud-snow",
  "snowy-rainy": "cloud-snow",
  lightning: "cloud-storm",
  "lightning-rainy": "cloud-storm",
  windy: "wind",
  "windy-variant": "wind",
};

export const SKY_CONDITIONS = Object.keys(SKY_ICONS).concat("exceptional");

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** ``night`` : soleil couché, d'après le serveur ; absent sans la position de la maison. Le ciel
 * dégagé y a déjà son mot de jour ou de nuit ; les éclaircies y gagnent une lune. */
export function skyIcon(condition: string | null, night?: boolean | null): IconName {
  if (night && condition === "partlycloudy") return "cloud-moon";
  return (condition && SKY_ICONS[condition]) || "cloud";
}

/** Mot de l'état du temps (« pluie »), ou l'état de HA tel quel s'il est inconnu. */
export function skyLabel(t: Translate, condition: string | null, night?: boolean | null): string {
  if (!condition) return "";
  if (night && condition === "partlycloudy") return t("sky.condition.partlycloudy-night");
  return SKY_CONDITIONS.includes(condition) ? t(`sky.condition.${condition}`) : condition;
}

function degrees(value: number): string {
  return kwh(value, 0);
}

/** « 9 °C » ; vide sans température. */
export function temperature(value: number | null, unit: string): string {
  return value === null ? "" : `${degrees(value)} ${unit}`;
}

/** « 9 à 13 °C », ou la seule température connue. */
export function temperatureRange(t: Translate, sky: Pick<SkyDay, "temperature_min" | "temperature_max" | "temperature_unit">): string {
  const { temperature_min: low, temperature_max: high, temperature_unit: unit } = sky;
  if (low !== null && high !== null) return t("sky.range", { min: degrees(low), max: degrees(high), unit });
  return temperature(low ?? high, unit);
}

/** « 13–23 °C », où la place manque. Sous zéro, le tiret se lirait comme un signe : « -5 à 2 °C ».
 * ``bare`` : « 13–23° », sous un titre qui dit déjà la température. */
export function temperatureSpan(t: Translate, sky: Pick<SkyDay, "temperature_min" | "temperature_max" | "temperature_unit">, bare = false): string {
  const { temperature_min: low, temperature_max: high, temperature_unit } = sky;
  const unit = bare ? "°" : ` ${temperature_unit}`;
  if (low === null || high === null) return low === null && high === null ? "" : `${degrees((low ?? high)!)}${unit}`;
  if (low < 0) return bare ? `${degrees(low)}/${degrees(high)}°` : temperatureRange(t, sky);
  return `${degrees(low)}–${degrees(high)}${unit}`;
}

/** « 38,7 mm » ; vide sans pluie annoncée. */
export function precipitation(sky: SkyDay): string {
  return sky.precipitation ? `${kwh(sky.precipitation, 1)} ${sky.precipitation_unit}` : "";
}

/** Première lettre en capitale : « Pluie » en tête de ligne. */
export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** « Pluie, 38,7 mm · 9 à 13 °C » : la ligne Météo d'un jour. */
export function skyDayText(t: Translate, sky: SkyDay): string {
  const rain = precipitation(sky);
  const head = [capitalized(skyLabel(t, sky.condition)), rain].filter(Boolean).join(", ");
  return [head, temperatureRange(t, sky)].filter(Boolean).join(" · ");
}

/** « 14 °C » d'une heure, avec son unité. */
export function skyHourTemperature(hour: SkyHour, unit: string): string {
  return temperature(hour.temperature, unit);
}
