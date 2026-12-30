// Écran Aujourd'hui (lot 6b.3) : répond à « que dois-je faire, et quand ? » et « que se
// passe-t-il maintenant ? ». En panneaux à petit titre (ui/Panel) : la prochaine action (son
// heure de départ, sa raison en quelques mots, ses boutons) et le moment (quatre tuiles, le dernier
// quart d'heure) côte à côte ; la frise du jour ; puis les indicateurs du plan à côté de la
// batterie et du soleil, en lignes « libellé, valeur ». Sur téléphone, les panneaux s'empilent
// dans cet ordre. Le détail (agenda, raisons, courbes) est dans Planning et Courbes. Vue relue
// toutes les minutes.

import { useEffect, useState } from "react";

import { ApiError, getJson, postJson } from "../api";
import { useI18n } from "../i18n/I18nProvider";
import { hourOfDay, minuteOfDay } from "../i18n/homeTime";
import { clock, kwh, percent, percentText, time } from "../plan/format";
import { RUN_EVENT } from "../plan/planView";
import { actions, FullChargeCard, tonight } from "../plan/fullCharge";
import { IndicatorsCard } from "../plan/InsightCards";
import { TrendMark } from "../plan/SummaryCards";
import { DEFAULT_LAYOUT } from "../plan/layout";
import TimelineCard from "../plan/TimelineCard";
import { startChoices } from "../plan/startChoices";
import { unplacedNotices } from "../plan/unplaced";
import { cancelTask } from "../plan/cancelled";
import { confirmStart, keyOfStart, useSettled, useStarts, withdrawStart } from "../plan/declared";
import OtherStarts from "../plan/OtherStarts";
import { BatteryList } from "../plan/BatteryList";
import DiscardedNote from "../plan/DiscardedNote";
import ProvisionalNote from "../plan/ProvisionalNote";
import { shortReason } from "../plan/shortReason";
import { capitalized, skyHourTemperature, skyIcon, skyLabel } from "../plan/sky";
import { useHomeFeatures } from "../home/features";
import type { DayView, LineKey, Now, Trend } from "../plan/types";
import Button from "../ui/Button";
import Icon from "../ui/Icon";
import Panel from "../ui/Panel";
import StateMessage from "../ui/StateMessage";

export const REFRESH_MS = 60_000;

type Load =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  // ``stale`` : le dernier rafraîchissement a échoué, la vue affichée est la précédente.
  | { status: "ready"; view: DayView; stale?: boolean };

function readingHour(view: DayView): number | null {
  if (!view.actual_updated_at) return null;
  return hourOfDay(new Date(view.actual_updated_at));
}

/** Watts → « 48 W » sous 1 kW (« 0,0 kW » ferait croire à une puissance nulle), « 1,8 kW » au-delà. */
function kw(watts: number): string {
  const value = Math.round(Math.abs(watts));
  return value < 1000 ? `${kwh(value, 0)} W` : `${kwh(value / 1000, 1)} kW`;
}

/** Tendance d'une ligne au relevé (mesuré contre estimé), en pilule en tête de carte. Sans
 * mesure à comparer (juste après minuit, avant le premier relevé), la pilule dit « trop tôt »
 * au lieu de disparaître : on ne se demande pas où elle est passée. */
function TrendBadge({ view, line }: { view: DayView; line: LineKey }) {
  const { t } = useI18n();
  const trend = view.cards?.at_reading.find((card) => card.key === line)?.trend;
  return <TrendPill trend={trend} label={t("today.trend")} />;
}

function TrendPill({ trend, label }: { trend: Trend | undefined; label: string }) {
  const { t } = useI18n();
  if (!trend || trend.direction === "none") {
    return (
      <span className="trend-pill trend-neutral" title={label}>
        {t("today.trend_early")}
      </span>
    );
  }
  return <TrendMark trend={trend} label={label} className="trend-pill" />;
}

/** Valeur estimée au relevé d'une ligne, quand un écart avec la mesure est affiché. */
function comparedEstimate(view: DayView, line: LineKey): number | null {
  const card = view.cards?.at_reading.find((found) => found.key === line);
  if (!card || card.trend.direction === "none") return null;
  return card.estimated_kwh;
}

export default function TodayView({ onNavigate }: { onNavigate?: (target: string) => void }) {
  const { language, t } = useI18n();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0); // « Réessayer »

  useEffect(() => {
    const controller = new AbortController();
    const read = () =>
      getJson<DayView>(`api/views/today?lang=${language}`, controller.signal)
        .then((view) => setLoad({ status: "ready", view }))
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 404) {
            setLoad({ status: "missing" });
            return;
          }
          // Réseau pas encore revenu (téléphone qui se réveille…) : la vue reste, avec un mot ;
          // l'écran d'erreur seulement si rien n'a encore pu être lu.
          setLoad((current) => (current.status === "ready" ? { ...current, stale: true } : { status: "error" }));
        });
    void read();
    const timer = window.setInterval(() => void read(), REFRESH_MS);
    // « Calculer » ou « Rafraîchir » réussi dans la barre de titre : relecture immédiate.
    const onRun = () => void read();
    window.addEventListener(RUN_EVENT, onRun);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener(RUN_EVENT, onRun);
    };
  }, [language, attempt]);

  const retry = () => {
    setLoad({ status: "loading" });
    setAttempt((count) => count + 1);
  };
  if (load.status === "loading") return <StateMessage kind="loading" title={t("today.loading")} />;
  if (load.status === "missing") return <StateMessage kind="empty" title={t("today.no_plan")} />;
  if (load.status === "error") return <StateMessage kind="error" title={t("today.error")} onRetry={retry} />;
  const { view } = load;
  const produced = view.hours.reduce((total, h) => total + (h.production_actual_kwh ?? 0), 0);
  const measuredHours = view.hours.some((h) => h.production_actual_kwh !== null);
  // Total attendu : le mesuré puis le prévu, comme le bandeau météo de Planning. La somme des
  // prévisions seules pouvait être inférieure à ce qui est déjà produit (« 1,2 kWh prévus »
  // à côté de « 1,5 kWh déjà produits »).
  const expected = view.weather?.production_kwh ?? view.summary.production_kwh;
  // Ce que le badge compare à la mesure : sans cette ligne, « −11 % » restait sans explication
  // entre « Prévu 7,3 kWh » et « Déjà produit 7,3 kWh » (constaté le 23/11/2026).
  // Soleil : la première prévision du jour contre la journée telle qu'elle se présente (le
  // mesuré, puis ce qui reste prévu). L'estimation « au relevé » additionne la dernière prévision
  // faite avant chaque heure : 8,3 kWh annoncés pour 7,3 produits, jugés aberrants le 23/11/2026.
  const sunDay = measuredHours ? view.cards?.day?.find((card) => card.key === "production") : undefined;
  const firstSun = sunDay?.estimated_kwh ?? null;
  // Consommation de la maison, comme le soleil : le déjà consommé, la journée estimée maintenant
  // (le mesuré, puis ce qui reste prévu) et la première prévision du jour, gardée par le serveur
  // depuis le 27/11/2026 (absente des plans d'avant : la pastille dit « trop tôt »).
  const consumed = view.hours.reduce((total, h) => total + (h.consumption_actual_kwh ?? 0), 0);
  const measuredConsumption = view.hours.some((h) => h.consumption_actual_kwh !== null);
  const consumptionDay = measuredConsumption
    ? view.cards?.day?.find((card) => card.key === "consumption")
    : undefined;
  const consumptionExpected =
    consumptionDay?.measured_kwh ??
    view.hours.reduce((total, h) => total + (h.consumption_actual_kwh ?? h.consumption_kwh), 0);
  const firstConsumption = consumptionDay?.estimated_kwh ?? null;
  const expectedSocKwh = comparedEstimate(view, "soc");
  const capacity = view.battery_capacity_kwh ?? null;
  const expectedSoc = expectedSocKwh !== null && capacity ? (expectedSocKwh / capacity) * 100 : null;

  const unplaced = unplacedNotices(view.notices);
  const hasBattery = view.battery_capacity_kwh !== null;
  const hasSun = view.solar !== false;
  const skyNow = view.weather.sky?.now ?? null; // temps de l'heure en cours (issue 454)
  const hasNow = hasNowTiles(view.now ?? null);
  // Option programmée (lot 5), en attente ou en cours : sa carte reste, même quand le calcul,
  // qui la compte comme réglée, ne propose plus rien ; sinon l'option à régler ce soir.
  const charge = view.full_charge_programmed ?? tonight(view.full_charge, view.day);

  return (
    <div className="today">
      {load.stale && (
        <p className="card discarded-note" role="status">
          {t("today.stale")}
        </p>
      )}
      {/* Mesures impossibles du jour seulement : celles d'hier ne sont plus d'actualité ici. */}
      <DiscardedNote hours={view.discarded_hours ?? []} />
      <ProvisionalNote view={view} />
      {/* Côte à côte quand la largeur le permet ; sans mesures du moment, la prochaine action
          prend toute la largeur. */}
      <div className={charge && hasNow ? "today-row today-row-three" : charge || hasNow ? "today-row today-row-split" : "today-row"}>
        <NextActionCard view={view} onChanged={() => setAttempt((count) => count + 1)} onNavigate={onNavigate} />
        <NowCard now={view.now ?? null} />
        {/* Charge complète à préparer ce soir (issue 462) : troisième carte de la rangée. */}
        {charge && <FullChargeCard
            advice={view.full_charge ?? null}
            option={charge}
            onNavigate={onNavigate}
            today={view.day}
            onChanged={() => setAttempt((count) => count + 1)}
          />}
      </div>
      {/* Appareils demandés que le calcul n'a pas placés : sans bloc ni prochaine action. */}
      {unplaced.length > 0 && (
        <ul className="notices" aria-label={t("today.unplaced")}>
          {unplaced.map((notice, index) => (
            <li key={`${notice.code}-${index}`} className="pill pill-warning">
              <Icon name="warning" size={18} /> {notice.text}
            </li>
          ))}
        </ul>
      )}
      {/* La frise reprend les autres départs des blocs pas encore lancés (feuille au clic). */}
      <TimelineCard
        timeline={view.timeline}
        readingHour={readingHour(view)}
        choices={startChoices(view)}
        onChanged={() => setAttempt((count) => count + 1)}
        hours={view.hours}
        declared={view.declared_launches ?? []}
        programmed={view.full_charge_programmed?.day === view.day ? view.full_charge_programmed : null}
        byHand={view.full_charge_by_hand === true}
        // Option de charge complète du jour pas encore finie (la charge réseau de la nuit, passé
        // minuit) : sur la ligne de la batterie, comme dans Courbes.
        proposals={actions(view.full_charge).filter(
          (option) => option.day === view.day && option.to_hour != null && option.to_hour * 60 > minuteOfDay(),
        )}
      />
      <div className={hasBattery || hasSun ? "today-row today-row-split" : "today-row"}>
        {/* Les indicateurs à leur hauteur, la consommation de la maison dessous : deux blocs de
            chaque côté (27/11/2026). */}
        <div className="today-stack">
          <IndicatorsCard view={view} layout={DEFAULT_LAYOUT.indicators} compact />
          <Panel icon="home" title={t("today.consumption.eyebrow")}>
            <div className="indicators">
              <dl className="indicators">
                <div className="indicator">
                  <dt>{t("today.consumption.done_label")}</dt>
                  <dd>{measuredConsumption ? `${kwh(consumed, 1)} kWh` : "—"}</dd>
                </div>
              </dl>
              <dl className="indicators indicator-compared">
                <div className="indicator">
                  <dt>{t("today.consumption.forecast_label")}</dt>
                  <dd>
                    <TrendPill trend={consumptionDay?.trend} label={t("today.consumption.trend")} />
                    <strong>{kwh(consumptionExpected, 1)} kWh</strong>
                  </dd>
                </div>
                {firstConsumption !== null && (
                  <div className="indicator indicator-reference">
                    <dt>{t("today.consumption.first_label")}</dt>
                    <dd>{kwh(firstConsumption, 1)} kWh</dd>
                  </div>
                )}
              </dl>
            </div>
          </Panel>
        </div>
        {(hasBattery || hasSun) && (
          <div className="today-stack">
            {hasBattery && (
              <Panel icon="battery" title={t("today.battery.eyebrow")}>
                {/* L'écart sur la ligne mesurée, sa référence juste dessous, dans leur propre liste :
                    on lit ce que la pastille compare sans explication (constaté le 27/11/2026). */}
                <div className="indicators">
                  <dl className="indicators indicator-compared">
                    <div className="indicator">
                      <dt>{t("today.battery.now_label")}</dt>
                      <dd>
                        <TrendBadge view={view} line="soc" />
                        <strong>{t("today.battery.end_value", { pct: percent(view.now?.soc_percent ?? null) })}</strong>
                      </dd>
                    </div>
                    {expectedSoc !== null && (
                      <div className="indicator indicator-reference">
                        <dt>{t("today.expected_label")}</dt>
                        <dd>{t("today.battery.end_value", { pct: percent(expectedSoc) })}</dd>
                      </div>
                    )}
                  </dl>
                  <dl className="indicators">
                    <div className="indicator">
                      <dt>{t("today.battery.end_label")}</dt>
                      <dd>{t("today.battery.end_value", { pct: percent(view.summary.soc_end_percent) })}</dd>
                    </div>
                  </dl>
                </div>
                {/* Plusieurs batteries : l'état de charge de chacune, sous celui de la maison. */}
                {(view.now?.batteries?.length ?? 0) > 1 && <BatteryList batteries={view.now?.batteries ?? []} />}
              </Panel>
            )}
            {hasSun && (
              <Panel icon="today" title={t("today.sun.eyebrow")}>
                <div className="indicators">
                  <dl className="indicators">
                    {/* Temps de l'heure en cours, d'après l'entité météo de HA (issue 454). */}
                    {skyNow && (
                      <div className="indicator">
                        <dt>{t("plan.banner.weather_title")}</dt>
                        <dd className="sky-text">
                          <Icon name={skyIcon(skyNow.condition, skyNow.night)} size={16} />
                          {[
                            capitalized(skyLabel(t, skyNow.condition, skyNow.night)),
                            skyHourTemperature(skyNow, view.weather.sky?.temperature_unit ?? "°C"),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </dd>
                      </div>
                    )}
                    <div className="indicator">
                      <dt>{t("today.sun.done_label")}</dt>
                      <dd>{measuredHours ? `${kwh(produced, 1)} kWh` : "—"}</dd>
                    </div>
                  </dl>
                  <dl className="indicators indicator-compared">
                    <div className="indicator">
                      <dt>{t("today.sun.forecast_label")}</dt>
                      <dd>
                        <TrendPill trend={sunDay?.trend} label={t("today.sun.trend")} />
                        <strong>{kwh(expected, 1)} kWh</strong>
                      </dd>
                    </div>
                    {firstSun !== null && (
                      <div className="indicator indicator-reference">
                        <dt>{t("today.sun.first_label")}</dt>
                        <dd>{kwh(firstSun, 1)} kWh</dd>
                      </div>
                    )}
                  </dl>
                </div>
              </Panel>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** La maison n'a une puissance à montrer que si elle a pu être calculée : sans mesure du
 * réseau, « 0 W » serait faux. */
function homeMeasured(now: Now): boolean {
  return now.consumption_w !== null && (now.consumption_w > 0 || now.grid_w !== null);
}

/** Y a-t-il au moins une tuile du moment à montrer ? Le serveur ne rédige pas toujours de phrase
 * (un capteur du réseau en retard d'un quart d'heure, par exemple) : le panneau ne doit pas
 * disparaître pour autant, il reste au moins le niveau de la batterie (constaté le 23/11/2026). */
function hasNowTiles(now: Now | null): boolean {
  if (now === null) return false;
  return now.production_w !== null || homeMeasured(now) || now.battery_w !== null || now.soc_percent !== null || now.grid_w !== null;
}

/** Le moment en tuiles (moyenne du dernier quart d'heure ; la plage est en infobulle, la phrase
 * du serveur, quand il en rédige une, pour les lecteurs d'écran). Sans aucune mesure du moment,
 * pas de panneau. */
function NowCard({ now }: { now: Now | null }) {
  const { language, t } = useI18n();
  if (now === null || !hasNowTiles(now)) return null;
  const tiles: { key: string; label: string; value: string; sub?: string }[] = [];
  if (now.production_w !== null) tiles.push({ key: "sun", label: t("today.now.panels"), value: kw(now.production_w) });
  if (homeMeasured(now)) tiles.push({ key: "home", label: t("today.now.home"), value: kw(now.consumption_w ?? 0) });
  if (now.battery_w !== null || now.soc_percent !== null) {
    // Le niveau en grand, le mouvement dessous : sur une ligne, « 13 % · fournit 360 W » se
    // coupait en trois dans une tuile étroite.
    const level = now.soc_percent !== null ? `${percentText(now.soc_percent)}` : null;
    const flow = now.battery_w
      ? t(now.battery_w > 0 ? "today.now.charging" : "today.now.discharging", { kw: kw(now.battery_w) })
      : undefined;
    tiles.push({ key: "battery", label: t("today.now.battery"), value: level ?? flow ?? "", sub: level ? flow : undefined });
  }
  if (now.grid_w !== null) {
    // Le libellé dit le sens (« Achat », « Surplus »), la valeur la puissance.
    const label = now.grid_w > 0 ? "today.now.grid_buying" : now.grid_w < 0 ? "today.now.grid_selling" : "today.now.grid";
    tiles.push({ key: "grid", label: t(label), value: now.grid_w === 0 ? t("today.now.idle") : kw(now.grid_w) });
  }
  const measured =
    now.since && now.until
      ? t("today.now.measured", {
          start: time(now.since, language),
          end: time(now.until, language),
        })
      : undefined;
  return (
    <Panel icon="plug" title={t("today.now.eyebrow")}>
      {now.sentence && <p className="visually-hidden">{now.sentence}</p>}
      {tiles.length > 0 && (
        <dl className="now-tiles" title={measured}>
          {tiles.map((tile) => (
            <div key={tile.key} className="now-tile">
              <dt>{tile.label}</dt>
              <dd>
                {tile.value}
                {tile.sub && <small className="now-tile-sub">{tile.sub}</small>}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </Panel>
  );
}

/** Appareils marqués « C'est lancé » dont le cycle n'est pas encore reconnu dans les mesures :
 * un clic par erreur se reprend, l'appareil redevient la prochaine action. */
function DeclaredLaunches({ view }: { view: DayView }) {
  const { language, t } = useI18n();
  const starts = useStarts();
  const list = view.confirmed_starts ?? [];
  const settled = useSettled(list.map((item) => item.device).join("|"));
  if (list.length === 0) return null;
  return (
    <div className="declared-launches">
      {list.map((item) => (
        <p key={item.device} className="other-starts-buttons">
          {item.device} : {t("starts.state_at", { time: clock(item.at_min, language) })}{" "}
          <Button
            icon="refresh"
            disabled={!settled || starts.busy !== null}
            onClick={() => void withdrawStart({ cycle: item.device, request: item.request })}
          >
            {t("starts.withdraw")}
          </Button>
        </p>
      ))}
    </div>
  );
}

function NextActionCard({
  view,
  onChanged,
  onNavigate,
}: {
  view: DayView;
  onChanged: () => void;
  onNavigate?: (target: string) => void;
}) {
  const { language, t } = useI18n();
  const features = useHomeFeatures();
  const action = view.next_action ?? null;
  const declared = <DeclaredLaunches view={view} />;
  const starts = useStarts();
  const key = action ? keyOfStart({ cycle: action.device, request: action.request }) : "";
  const settled = useSettled(key);
  const [asked, setAsked] = useState<string | null>(null); // l'appareil d'avant n'a pas fini : redemander
  const asking = asked === key;
  const askedReady = useSettled(asking ? key : "");
  // Appareil dont le rappel vient d'être posé ici : le bloc peut passer à un autre appareil
  // sans rechargement, et son rappel à lui n'est pas posé.
  const [reminded, setReminded] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelFailed, setCancelFailed] = useState(false);
  // Autres départs (ceux du plan et l'heure libre) : dépliés à la demande.
  const [otherTime, setOtherTime] = useState(false);

  if (action === null) {
    // Aucun appareil placé par le calcul (tableau Énergie sans appareil) : rien ne sera jamais à
    // lancer tant qu'on n'en ajoute pas un.
    const noAppliance = features.appliances === 0;
    // Pourquoi rien n'est à lancer, d'après le serveur : tout est lancé, planification
    // annulée, ou aucun appareil prévu aujourd'hui ; sinon l'heure prévue est passée.
    const reason = noAppliance ? "no_appliance" : (view.idle_reason ?? "none");
    const devices = (view.timeline.cancelled ?? []).join(", ");
    return (
      <Panel icon="play" title={t("today.next.eyebrow")} className="next-action">
        <h3 className="next-action-title">{t(`today.next.${reason}`)}</h3>
        <p className="next-action-line">{t(`today.next.${reason}_help`, { devices })}</p>
        {noAppliance && onNavigate && (
          <Button variant="primary" icon="plus" onClick={() => onNavigate("devices#add-device")}>
            {t("today.next.add_appliance")}
          </Button>
        )}
        {declared}
      </Panel>
    );
  }

  const remind = async () => {
    setFailed(false);
    try {
      await postJson("api/reminders", { device: action.device });
      setReminded(action.device);
    } catch {
      setFailed(true);
    }
  };

  // « Annuler » : l'équipement n'est plus placé aujourd'hui (feuille de la frise aussi) ; la
  // tâche reste dans la liste de Home Assistant, le calcul de demain la reprendra.
  const cancel = async () => {
    setCancelFailed(false);
    setCancelling(true);
    try {
      await cancelTask(action.device);
      onChanged();
    } catch {
      setCancelling(false);
      setCancelFailed(true);
    }
  };

  const reminder = action.reminder || reminded === action.device;
  const start = clock(action.start_min, language);
  // Heure prévue dépassée, cycle pas encore vu : on ne dit plus « à 13:00 » comme si c'était
  // à venir, ni une heure de fin qui ne vaut plus.
  const late = action.late ?? false;
  const chosen = action.chosen ?? false;
  // La raison en quelques mots (« 100 % solaire »), à côté de l'heure de départ ; la phrase
  // complète du serveur est sous « Autre heure ».
  const reason = shortReason(view.explanations.find((item) => item.device === action.device)?.explanation, t);
  return (
    <section className="ui-card ui-panel next-action" aria-labelledby="next-action-title">
      <div className="ui-panel-head">
        <p className="ui-panel-title">
          <Icon name="play" size={16} />
          {t("today.next.eyebrow")}
          {late && ` · ${t("today.next.now")}`}
        </p>
      </div>
      <h3 id="next-action-title" className="next-action-title">
        {t("today.next.title", { device: action.device })}
      </h3>
      <p className="next-action-line">
        {late ? (
          // En retard, la raison dit quoi faire maintenant : elle reste sous les yeux.
          <>
            {t("today.next.slot_late", { start })}
            {action.explanation && <> {action.explanation}</>}
          </>
        ) : (
          // L'heure de départ, pas celle de fin : on n'a pas demandé qu'il finisse avant une heure.
          [t("today.next.start", { start }), reason].filter(Boolean).join(" · ")
        )}
      </p>
      {action.waits_for && <p className="dim">{t("today.next.waits_for", { device: action.waits_for })}</p>}
      <div className="next-action-buttons">
        {/* Proposé aussi pour un cycle qui attend la fin d'un autre (« À lancer après… »), comme
            dans « Mes demandes » : l'autre est vu en marche jusqu'à 30 minutes après son arrêt
            réel (pause en plein cycle), et le bouton caché empêchait de déclarer le sèche-linge
            qu'on venait de lancer (constaté le 05/12/2026). Il avait été caché le 21/11 contre un
            second appui involontaire ; le vrai défaut était ailleurs (déclaration attachée à
            l'appareil, PR 303). */}
        <Button variant="primary" icon="check" disabled={starts.busy !== null || starts.said === key || !settled || asking}
          onClick={() => (action.waits_for ? setAsked(key) : void confirmStart({ cycle: action.device, request: action.request }))}
        >
          {t(starts.busy === key ? "starts.sending" : "today.next.launched")}
        </Button>
        {action.can_remind && (
          <Button icon="bell" disabled={reminder} onClick={() => void remind()}>
            {t(reminder ? "today.next.reminder_set" : "today.next.remind")}
          </Button>
        )}
        <Button aria-expanded={otherTime || chosen} disabled={chosen} onClick={() => setOtherTime(!otherTime)}>
          {t("today.next.other_time")}
        </Button>
      </div>
      {failed && <p role="alert">{t("today.next.remind_failed")}</p>}
      {cancelFailed && <p role="alert">{t("today.next.cancel_failed")}</p>}
      {/* « Autre heure » : la raison complète, les autres départs et l'heure libre, l'annulation
          pour aujourd'hui. Un départ choisi garde le bloc ouvert : « Revenir au choix du calcul »
          reste visible. */}
      {(otherTime || chosen) && (
        <div className="next-action-more">
          {!late && action.explanation && <p className="dim">{action.explanation}</p>}
          <OtherStarts
            device={action.device}
            alternatives={action.alternatives ?? []}
            chosen={chosen}
            onChanged={onChanged}
            freeFrom={minuteOfDay()} // heure libre, comme la frise
            after={action.after_min}
          />
          {/* Annule la planification de l'équipement pour aujourd'hui, sans quitter l'écran. */}
          <Button icon="close" disabled={cancelling} onClick={() => void cancel()}>
            {t("today.next.cancel")}
          </Button>
        </div>
      )}
      {asking && (
        <p className="other-starts-buttons">
          {t("starts.waits", { before: action.waits_for ?? "", device: action.device })}{" "}
          <Button
            disabled={starts.busy !== null || !settled || !askedReady}
            onClick={() => {
              setAsked(null);
              void confirmStart({ cycle: action.device, request: action.request });
            }}
          >
            {t("starts.waits_yes")}
          </Button>
          <Button onClick={() => setAsked(null)}>{t("starts.waits_no")}</Button>
        </p>
      )}
      {/* Départs confirmés, pas encore détectés : toujours visibles (28/12/2026). */}
      {declared}
    </section>
  );
}
