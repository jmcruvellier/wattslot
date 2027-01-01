// Annulation d'une planification pour aujourd'hui (api/planning/cancelled) : le calcul suivant
// ne place plus l'équipement, sa tâche reste dans la liste de Home Assistant (le calcul de demain
// la reprendra). « Rétablir » le rend au calcul. Comme pour un départ choisi, le serveur lance
// aussitôt un nouveau calcul, attendu ici, et la vue se relit.

import { deleteRequest, postJson } from "../api";
import { planSettled } from "./recalculation";

/** ``request`` : uid de la demande que l'écran montrait, si le cycle en a une. */
export async function cancelTask(device: string, request?: string | null): Promise<void> {
  await postJson("api/planning/cancelled", request ? { device, request } : { device });
  await planSettled(); // nouveau plan sans cet équipement
}

export async function restoreTask(device: string, request?: string | null): Promise<void> {
  const uid = request ? `?uid=${encodeURIComponent(request)}` : "";
  await deleteRequest(`api/planning/cancelled/${encodeURIComponent(device)}${uid}`);
  await planSettled();
}
