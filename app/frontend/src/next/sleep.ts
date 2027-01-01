// La lumière intérieure de la maison dessinée s'éteint pendant les heures de sommeil (note 44,
// 01/01/2027), dans la page comme en plein écran, au choix de chaque appareil. C'est un décor :
// WattSlot ne sait rien des vraies lampes de la maison.

import { useEffect, useState } from "react";

import type { QuietHours, SleepHours } from "../settings/NotificationSettings";
import { readHouseSleeps } from "../settings/houseSleeps";
import { useApi, useNowMinute } from "./data";

const REREAD_MS = 5 * 60_000;

const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** ``minute`` du jour dans [début, fin[, qui passe minuit si la fin précède le début. */
export function inHours({ start, end }: QuietHours, minute: number): boolean {
  const [from, to] = [minuteOf(start), minuteOf(end)];
  return from <= to ? from <= minute && minute < to : minute >= from || minute < to;
}

const KEY = "wattslot-sleep";

/** Les heures déjà connues de ce navigateur : la pièce ne s'affiche pas éclairée le temps de les relire. */
function remembered(): SleepHours | null {
  try {
    const found = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as SleepHours | null;
    return typeof found?.start === "string" && typeof found.end === "string" ? found : null;
  } catch {
    return null;
  }
}

/** La pièce est-elle éteinte ? ``null`` : les heures de sommeil ne sont pas encore connues. */
export function useLightsOut(): boolean | null {
  const chosen = readHouseSleeps();
  const minute = useNowMinute();
  const [known] = useState(remembered);
  // Serveur injoignable : les dernières heures lues valent encore.
  const { data, error } = useApi<SleepHours>(chosen ? "api/settings/sleep" : null, REREAD_MS);
  useEffect(() => {
    if (!data) return;
    try {
      window.localStorage.setItem(KEY, JSON.stringify(data));
    } catch {
      // Stockage refusé : les heures viendront du serveur.
    }
  }, [data]);
  if (!chosen) return false;
  const hours = data ?? known;
  if (!hours) return error === null ? null : false;
  return hours.enabled && inHours(hours, minute);
}
