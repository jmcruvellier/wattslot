// « Mes demandes » (lot 4.5) : les équipements qu'on a demandé de faire tourner, sans date ou au
// plus tard tel jour, sans créer de liste de tâches dans Home Assistant. Le calcul place la
// demande comme une tâche « à la demande » de HA ; elle devient « faite » le lendemain du
// lancement constaté, ou à la main. Ici, la liste seulement : pour chaque demande, l'appareil,
// à droite où elle en est (et son heure de fin souhaitée), et dessous ses boutons, toujours
// visibles. Sous un jour de Planning
// (`day`), seulement les demandes de ce jour : celles que le calcul y place ou qui y ont été
// lancées (`planned_day`, donné par le serveur) ; sous Aujourd'hui (`today`), aussi celles qu'il
// n'a encore placées nulle part. Sans `day` (Semaine), toutes, avec leur jour prévu. Sous un
// jour à venir (`future` : Demain, J+2…, Semaine), rien ne peut avoir été lancé ni fait : seul
// « Annuler » reste. Sous Aujourd'hui, une section « Plus tard » garde les demandes placées un
// jour suivant, avec ce jour et l'heure prévue demain : une demande du soir reportée au
// lendemain disparaissait de l'écran (constaté le 08/12/2026). Sous un jour, une demande faite un
// jour d'avant le dit (« demandé hier »). Une nouvelle demande passe par
// « Demander un appareil » (menu, ou `+` de la barre du haut) : la liste est relue quand une
// demande est déposée (`REQUESTS_EVENT`).

import { lazy, Suspense, useEffect, useState } from "react";

import { getJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { minuteOfDay } from "../i18n/homeTime";
import { cycleLabels } from "../plan/cycleLabel";
import { confirmEnd, confirmStart, endKey, useSettled, useStarts, withdrawStart } from "../plan/declared";
import { clock, hour, power } from "../plan/format";
import { computeNow } from "../plan/recalculation";
import Panel from "../ui/Panel";
import type { RequestDevice } from "./RequestForm";
import { REQUESTS_EVENT } from "./pendingLatest";

// La feuille « Demander un appareil », chargée au premier « Modifier ».
const RequestSheet = lazy(() => import("./RequestSheet"));

export interface UserRequest {
  id: number;
  device: string;
  created_at: string;
  latest: string | null;
  // Date « au plus tard » (vrai) ou « le » (faux, ce jour-là).
  flexible?: boolean;
  // Heure limite : cycle à terminer avant cette heure le jour où il tourne ; aucune : null.
  finish_hour?: number | null;
  status: "open" | "done" | "cancelled";
  launched_on: string | null;
  closed_at: string | null;
  // Demande placée dans le plan du jour : l'identité de son cycle (« Sèche-linge #2 »), et si
  // l'utilisateur l'a déjà déclaré lancé (« C'est lancé »).
  cycle?: string | null;
  declared?: boolean;
  declared_at?: string | null; // instant de cette confirmation
  // Départ de ce cycle dans le plan du jour, en minutes depuis minuit (prévu, ou constaté une
  // fois lancé) : l'ordre des demandes sous un jour ; placée demain, son départ prévu demain.
  start_min?: number | null;
  // Jour où la demande tourne (lancement constaté, sinon jour choisi par le calcul) ; aucun :
  // pas encore placée.
  planned_day?: string | null;
}

// Jour (AAAA-MM-JJ) décalé de `days` jours ; et jour local d'un instant.
function shift(iso: string, days: number): string {
  const day = new Date(`${iso.slice(0, 10)}T12:00:00`);
  day.setDate(day.getDate() + days);
  return localDay(day);
}

function localDay(moment: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())}`;
}

const NONE: Record<string, never> = {};

/** La question d'une ligne basse s'ouvrait sous le bord de l'écran. */
const intoView = (node: HTMLElement | null) => node?.scrollIntoView?.({ block: "nearest" });

type Load =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; devices: RequestDevice[]; requests: UserRequest[] };

export default function RequestsSection({
  future = false,
  day: shownDay,
  today = false,
  computedAt = null,
  started = [],
  running = [],
  unsure = [],
  still = NONE,
  waits = NONE,
}: {
  future?: boolean; // jour à venir ou semaine : ni « Fait » ni « C'est lancé »
  day?: string; // jour affiché (AAAA-MM-JJ) : ses demandes seulement ; aucun : toutes
  today?: boolean; // le jour affiché est aujourd'hui : les demandes pas encore placées aussi
  // Heure du calcul du plan affiché : une demande déposée après lui n'y est pas encore.
  computedAt?: string | null;
  // Cycles du jour déjà vus dans les mesures : leur demande est « lancée », même si le calcul
  // qui le note sur la demande n'a pas encore tourné (la tuile disait « lancé, en cours », la
  // demande « marqué comme lancé »).
  started?: string[];
  running?: string[]; // parmi eux, ceux qui tournent encore
  unsure?: string[]; // parmi eux, ceux qui ne consomment plus, leur fin à confirmer
  still?: Record<string, number>; // dits « Fait » mais qui consomment encore : leur puissance (W)
  waits?: Record<string, string>; // cycles qui attendent la fin d'un autre : confirmés après question
}) {
  const { language, t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<UserRequest | null>(null); // demande ouverte par « Modifier »

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      getJson<RequestDevice[]>("api/requests/devices", controller.signal),
      getJson<UserRequest[]>("api/requests", controller.signal),
    ])
      .then(([devices, requests]) => setLoad({ status: "ready", devices, requests }))
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ status: "error" });
      });
    return () => controller.abort();
  }, [version]);

  // Demande déposée depuis la feuille « Demander un appareil » : la liste est relue.
  useEffect(() => {
    const reload = () => setVersion((count) => count + 1);
    window.addEventListener(REQUESTS_EVENT, reload);
    return () => window.removeEventListener(REQUESTS_EVENT, reload);
  }, []);

  // Une ligne qui change remplace ses boutons sur place (« C'est lancé » par « Annuler le
  // départ ») : le second clic d'un double clic ne doit rien toucher.
  const starts = useStarts();
  const [asking, setAsking] = useState<number | null>(null); // demande dont le départ surprend
  const settled = useSettled(
    load.status === "ready" ? load.requests.map((r) => `${r.id}${r.status}${r.declared ?? ""}${r.launched_on ?? ""}`).join() + started.join() + (asking ?? "") : null,
  );
  const [busy, setBusy] = useState(false);
  const locked = busy || starts.busy !== null || !settled;

  if (load.status === "loading") return null;
  if (load.status === "error") return <p role="alert">{t("requests.error")}</p>;
  const { devices, requests } = load;
  if (devices.length === 0) return null; // aucun équipement qu'on lance : rien à demander
  const names = new Map(devices.map((d) => [d.key, d.name]));
  const everyOpen = requests.filter((r) => r.status === "open");
  const opened =
    shownDay === undefined
      ? everyOpen
      : everyOpen.filter(
          (r) => r.planned_day === shownDay || r.launched_on === shownDay || (today && r.planned_day == null),
        );
  // Sous Aujourd'hui : les demandes placées un jour suivant, dans l'ordre des jours.
  const later =
    today && shownDay !== undefined
      ? everyOpen
          .filter((r) => !r.launched_on && r.planned_day != null && r.planned_day > shownDay)
          .sort((a, b) => (a.planned_day ?? "").localeCompare(b.planned_day ?? "") || (a.start_min ?? Infinity) - (b.start_min ?? Infinity))
      : [];
  // Demandes closes : sous un jour, celles qui y ont été lancées (hier : la lessive faite), à la
  // suite des demandes en cours et sans bouton ; l'historique entier sous Semaine seulement. Une
  // demande dite « Fait » avant qu'un calcul ait vu son lancement compte pour le jour où elle a
  // été close : un lave-linge marqué fait disparaissait d'Aujourd'hui (13/12/2026).
  const everyClosed = requests.filter((r) => r.status !== "open");
  const closedOn = (r: UserRequest) =>
    r.launched_on ?? (r.status === "done" && r.closed_at ? localDay(new Date(r.closed_at)) : null);
  const closedThatDay = shownDay === undefined ? [] : everyClosed.filter((r) => closedOn(r) === shownDay);
  const closed = shownDay === undefined ? everyClosed : [];
  // Sous un jour : en cours et closes ensemble, dans l'ordre de la journée (le départ de leur
  // cycle), comme la tuile « Appareils » — la dernière demande faite venait en tête, les closes
  // à la suite (constaté le 29/11/2026). Celles qui ne sont pas encore placées viennent après,
  // dans l'ordre d'avant. Sous Semaine : les demandes en cours, comme avant.
  const listed =
    shownDay === undefined
      ? opened
      : [...opened, ...closedThatDay]
          .map((request, index) => ({ request, index }))
          .sort(
            (a, b) =>
              (a.request.start_min ?? Infinity) - (b.request.start_min ?? Infinity) || a.index - b.index,
          )
          .map(({ request }) => request);
  const day = (iso: string) =>
    new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(language, {
      weekday: "long",
      day: "numeric",
      month: "long",
    });

  const act = async (run: () => Promise<Response | unknown>) => {
    setFailed(false);
    setBusy(true);
    try {
      await run();
    } catch {
      setFailed(true);
    }
    setBusy(false);
    setVersion((count) => count + 1);
  };

  // « Fait » enregistré : la ligne le dit aussitôt. Relue seulement, elle restait « en marche »
  // tant que le nouveau calcul occupait le serveur (29/12/2026).
  const finish = async (request: UserRequest) => {
    if (!(await confirmEnd(request.id, targetOf(request)))) return;
    const done = { status: "done" as const, closed_at: new Date().toISOString() };
    setLoad((now) =>
      now.status === "ready" ? { ...now, requests: now.requests.map((r) => (r.id === request.id && r.status === "open" ? { ...r, ...done } : r)) } : now,
    );
  };

  const name = (request: UserRequest) => names.get(request.device) ?? request.device;
  // Demandes placées dans le plan du jour, en cours ou closes : le nom de leur cycle, numéroté
  // dès que l'équipement en a plusieurs — deux « Sèche-linge » sans numéro ne disaient pas
  // lequel marquer « Fait » (constaté le 28/11/2026), ni, une fois faites, laquelle l'était
  // (29/11/2026).
  const labels = cycleLabels(load.requests.flatMap((request) => (request.cycle ? [request.cycle] : [])));
  const cycleName = (request: UserRequest) => (request.cycle ? labels.get(request.cycle) : undefined) ?? name(request);

  const uidOf = (request: UserRequest) => `app-${request.id}`; // UID_PREFIX du serveur
  const targetOf = (request: UserRequest) => ({ cycle: request.cycle ?? "", request: uidOf(request), name: cycleName(request) });
  const waiting = (request: UserRequest) =>
    !future && Boolean(request.declared && request.cycle) && !request.launched_on && !started.includes(request.cycle ?? "");

  // Le vrai jour : celui affiché sous Aujourd'hui, sinon celui de l'appareil.
  const realToday = today && shownDay !== undefined ? shownDay : localDay(new Date());
  // Sous un jour, une demande faite un jour d'avant le dit, compté depuis le vrai jour : sous
  // Demain, le soir même, « demandé aujourd'hui » ; le lendemain, sous Aujourd'hui, « demandé
  // hier ». Pas sous Semaine, où le jour prévu suffit.
  const asked = (request: UserRequest) => {
    if (shownDay === undefined) return null;
    const on = localDay(new Date(request.created_at));
    if (on >= shownDay) return null;
    if (on === realToday) return t("requests.asked_today");
    if (on === shift(realToday, -1)) return t("requests.asked_yesterday");
    return t("requests.asked_on", { day: day(on) });
  };

  // Où en est une demande en cours : lancée, déclarée lancée, pas encore calculée ou placée ; sinon rien,
  // sauf l'heure de fin souhaitée si elle en a une. Sous un jour, sa date ne se redit pas (« au
  // plus tard lundi » sous lundi n'apprenait rien, et passait pour une échéance qu'on n'avait
  // pas donnée) ; sous Semaine, le jour où elle tourne.
  const state = (request: UserRequest) => {
    const week = shownDay === undefined;
    if (request.cycle && unsure.includes(request.cycle)) return t("next.row.waiting");
    if (request.cycle && running.includes(request.cycle)) return t("next.row.running");
    if (request.cycle && started.includes(request.cycle)) return t("next.row.done");
    if (request.launched_on) {
      return week ? `${t("plan.agenda.launched")} · ${day(request.launched_on)}` : t("plan.agenda.launched");
    }
    if (request.declared) {
      if (!request.declared_at) return t("requests.state_declared");
      return t("starts.state_at", { time: clock(minuteOfDay(new Date(request.declared_at)), language) });
    }
    // Déposée après le calcul du plan affiché : il ne la connaît pas encore (« La journée » ne
    // la montre pas) ; le prochain calcul, ou « Calculer », la placera. Sous Semaine, sa date
    // reste dite : un chauffe-eau demandé pour jeudi ne disait que « pas encore calculé »
    // (11/12/2026).
    const pending = computedAt != null && new Date(request.created_at) > new Date(computedAt);
    const dated =
      week && request.latest
        ? t(request.flexible ? "requests.by_day" : "requests.planned_on", { day: day(request.latest) })
        : null;
    const when = pending
      ? [t("requests.not_computed"), dated].filter(Boolean).join(" · ")
      : request.planned_day == null
        ? t("requests.not_placed")
        : week
          ? t("requests.planned_on", { day: day(request.planned_day) })
          : null;
    const finish =
      request.finish_hour == null ? null : t("requests.state_finish", { hour: hour(request.finish_hour, language) });
    return [asked(request), when, finish].filter(Boolean).join(" · ");
  };

  // Sous « Plus tard » : le jour où elle tourne (« demain » ou sa date), l'heure prévue demain si
  // le plan de demain la connaît, et l'heure limite.
  const laterState = (request: UserRequest) => {
    const planned = request.planned_day ?? "";
    const tomorrow = planned === shift(realToday, 1);
    const when = tomorrow ? t("requests.tomorrow") : day(planned);
    const around =
      tomorrow && request.start_min != null ? t("requests.around", { time: clock(request.start_min, language) }) : null;
    const finish =
      request.finish_hour == null ? null : t("requests.state_finish", { hour: hour(request.finish_hour, language) });
    return [[when, around].filter(Boolean).join(" "), finish].filter(Boolean).join(" · ");
  };

  return (
    <Panel title={t("requests.title")} className="plan-requests">
      {failed && <p role="alert">{t("requests.failed")}</p>}
      {editing && (
        <Suspense fallback={null}>
          <RequestSheet
            editing={{
              device: editing.device,
              latest: editing.latest,
              flexible: editing.flexible ?? false,
              finish_hour: editing.finish_hour,
            }}
            onClose={() => setEditing(null)}
          />
        </Suspense>
      )}
      {listed.length === 0 ? (
        <p className="dim">{t(shownDay === undefined ? "requests.none" : "requests.none_day")}</p>
      ) : (
        <ul className="requests-list" aria-label={t("requests.open_list")}>
          {listed.map((request) =>
            request.status !== "open" ? (
              <li key={request.id}>
                <span className="requests-name">{cycleName(request)}</span>
                <span className="requests-state">
                  {t(request.status === "done" ? "requests.state_done" : "requests.state_cancelled")}
                  {request.status === "done" && request.cycle && still[request.cycle] !== undefined &&
                    `, ${t("starts.still", { power: power(still[request.cycle]) })}`}
                </span>
              </li>
            ) : (
            <li key={request.id}>
              <span className="requests-name">{cycleName(request)}</span>
              <span className="requests-state">{state(request)}</span>
              <span className="requests-actions">
                  {!future && request.cycle && !request.launched_on && !request.declared && !started.includes(request.cycle) && (
                    <button type="button" disabled={locked} onClick={() => (waits[request.cycle ?? ""] ? setAsking(request.id) : void confirmStart(targetOf(request)))}>
                      {t(starts.busy === uidOf(request) ? "starts.sending" : "requests.mark_launched")}
                    </button>
                  )}
                  {/* La confirmation seule : la demande et son départ prévu restent. Plus proposé
                      une fois le cycle vu dans les mesures. */}
                  {waiting(request) && (
                    <button type="button" disabled={locked} onClick={() => void withdrawStart(targetOf(request))}>
                      {t("starts.withdraw")}
                    </button>
                  )}
                  {!future && (
                    <button type="button" disabled={locked} onClick={() => void finish(request)}>
                      {t(starts.busy === endKey(request.id) ? "starts.sending" : "requests.mark_done")}
                    </button>
                  )}
                  {/* Tant que le cycle n'est pas lancé : changer la date ou l'heure de fin, dans
                      la feuille de la demande déjà remplie (le formulaire n'est plus dans ce
                      panneau, et « Annuler » restait seul sous un jour à venir, 24/11/2026). */}
                  {!request.launched_on && !request.declared && !(request.cycle && started.includes(request.cycle)) && (
                    <button type="button" disabled={locked} onClick={() => setEditing(request)}>
                      {t("requests.edit")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() =>
                      void act(async () => {
                        const response = await fetch(`api/requests/${request.id}`, { method: "DELETE" });
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        computeNow();
                      })
                    }
                  >
                    {t(waiting(request) ? "starts.cancel_request" : "requests.cancel")}
                  </button>
              </span>
              {asking === request.id && request.cycle && waits[request.cycle] && !request.declared && (
                <div className="requests-ask" ref={intoView} role="group" aria-label={t("requests.mark_launched")}>
                  <p>{t("starts.waits", { before: waits[request.cycle], device: cycleName(request) })}</p>
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => {
                      setAsking(null);
                      void confirmStart(targetOf(request));
                    }}
                  >
                    {t("starts.waits_yes")}
                  </button>
                  <button type="button" onClick={() => setAsking(null)}>
                    {t("starts.waits_no")}
                  </button>
                </div>
              )}
            </li>
            ),
          )}
        </ul>
      )}
      {later.length > 0 && (
        <>
          <p className="requests-later dim">{t("requests.later")}</p>
          <ul className="requests-list" aria-label={t("requests.later_list")}>
            {later.map((request) => (
              <li key={request.id}>
                <span className="requests-name">{name(request)}</span>
                <span className="requests-state">{laterState(request)}</span>
                {/* Rien ne s'y lance encore : ni « Fait » ni « C'est lancé », comme sous Demain. */}
                <span className="requests-actions">
                  <button type="button" onClick={() => setEditing(request)}>
                    {t("requests.edit")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void act(async () => {
                        const response = await fetch(`api/requests/${request.id}`, { method: "DELETE" });
                        if (!response.ok) throw new Error(`HTTP ${response.status}`);
                        computeNow();
                      })
                    }
                  >
                    {t("requests.cancel")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {closed.length > 0 && (
        <details className="requests-recent">
          <summary>{t("requests.recent")}</summary>
          <ul>
            {closed.map((request) => (
              <li key={request.id}>
                {t(request.status === "done" ? "requests.done_item" : "requests.cancelled_item", { device: name(request) })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
