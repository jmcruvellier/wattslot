// Un réglage vient d'être enregistré : les résumés du menu des Réglages se relisent.

export const SETTINGS_EVENT = "wattslot:settings";

export function settingsChanged(): void {
  window.dispatchEvent(new Event(SETTINGS_EVENT));
}
