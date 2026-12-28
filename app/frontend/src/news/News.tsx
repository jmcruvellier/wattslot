// « Quoi de neuf ? » : au premier lancement après une mise à jour, une seule fois par version et
// par navigateur (WattSlot n'a pas de comptes). Notée vue dès qu'elle s'affiche : ni une page
// relue, ni un redémarrage ne la ramène. Pendant la première configuration, rien ne s'ouvre ni
// n'est noté. Tout est dans l'application : aucun accès à Internet.

import { lazy, Suspense, useEffect, useState } from "react";

import { getJson } from "../api";
import type { Health } from "../nav/about";
import { markSeen, readSeen, unseen, type NewsRelease } from "./releases";

const NewsDialog = lazy(() => import("./NewsDialog"));

export default function News({ health, onAll }: { health: Health; onAll: () => void }) {
  const { version, first_version: first } = health;
  const [shown, setShown] = useState<NewsRelease[]>([]);
  useEffect(() => {
    const found = unseen(version, readSeen(), first);
    if (found.length === 0) return;
    let active = true;
    getJson<{ ready: boolean }>("api/setup")
      .then((setup) => {
        // Un navigateur qui ne garde rien la montrerait à chaque page : il a la page Nouveautés.
        if (active && setup.ready && markSeen(version)) setShown(found);
      })
      .catch(() => undefined); // au prochain chargement
    return () => {
      active = false;
    };
  }, [version, first]);
  if (shown.length === 0) return null;
  return (
    <Suspense fallback={null}>
      <NewsDialog
        releases={shown}
        onClose={() => setShown([])}
        onAll={() => {
          setShown([]);
          onAll();
        }}
      />
    </Suspense>
  );
}
