// L'heure de chaque sorte de données (backend : freshness.py) et ce que l'en-tête en dit.

import { useApi } from "./data";

interface Source {
  at: string | null;
  late: boolean; // en retard sur son rythme normal, jugé par le serveur
}

export interface Freshness {
  moment: string;
  connected: boolean;
  instant: Source;
  history: Source;
  weather: Source & { configured: boolean };
  plan: Source & { manual: boolean; failed: boolean };
}

export interface FreshnessRead {
  data: Freshness | undefined;
  unreachable: boolean; // WattSlot ne répond pas : ce qui est à l'écran date d'avant
  stale?: boolean; // il répond, mais le plan affiché n'a pas pu être relu
}

export function useFreshness(stale: boolean): FreshnessRead {
  const { data, error } = useApi<Freshness>("api/freshness", 30_000);
  return { data, unreachable: error !== null, stale };
}

/** Ce qui manque le plus passe devant : sans mesures, le reste ne vaut plus grand-chose. */
export function freshnessKey({ data, unreachable, stale }: FreshnessRead): string {
  if (unreachable) return "next.sync.unreachable";
  if (stale) return "next.sync.stale";
  if (!data) return "next.loading";
  if (data.instant.late) return data.connected ? "next.sync.old_measures" : "next.sync.disconnected";
  if (data.plan.at === null) return "next.sync.never";
  if (data.plan.failed) return "next.sync.not_computed";
  if (data.plan.late) return "next.sync.old_plan";
  if (data.history.late) return "next.sync.old_history";
  if (data.weather.late) return "next.sync.old_weather";
  return "next.sync.fresh";
}
