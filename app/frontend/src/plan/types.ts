// Vues du plan servies par l'API (lot 5.1, backend : views/day.py, views/week.py et leurs
// modules). Seuls les champs lus par l'interface sont décrits.

// J+2 à J+6 : jours de l'horizon après demain, affichés comme Demain (prévision seulement).
export type LaterKind = "d2" | "d3" | "d4" | "d5" | "d6";
export type DayKind = "yesterday" | "today" | "tomorrow" | LaterKind;
export type ViewKind = DayKind | "week";

export interface HourPoint {
  hour: number;
  off_peak: boolean;
  production_kwh: number;
  consumption_kwh: number;
  grid_import_kwh: number;
  grid_export_kwh: number;
  battery_charge_kwh: number;
  battery_discharge_kwh: number;
  soc_percent: number | null;
  production_actual_kwh: number | null;
  consumption_actual_kwh: number | null;
  grid_import_actual_kwh: number | null;
  grid_export_actual_kwh: number | null;
  soc_actual_percent: number | null;
}

export interface DaySummary {
  soc_end_kwh: number;
  soc_end_percent: number;
  soc_max_kwh: number;
  soc_max_percent: number;
  soc_max_hour: number;
  charge_kwh: number;
  discharge_kwh: number;
  grid_import_kwh: number;
  grid_export_kwh: number;
  production_kwh: number;
}

export interface Trend {
  direction: "none" | "stable" | "up" | "down" | "infinite";
  percent: number | null;
  favorable: boolean | null;
}

export type LineKey =
  | "soc"
  | "soc_max"
  | "charge"
  | "discharge"
  | "grid_import"
  | "grid_export"
  | "production"
  | "consumption";

export interface CardLine {
  key: LineKey;
  estimated_kwh: number | null;
  measured_kwh: number | null;
  estimated_hour: number | null;
  measured_hour: number | null;
  measured_percent: number | null;
  trend: Trend;
}

export interface ReadingWeather {
  mode: "reading" | "day" | "day_last" | "no_reading";
  estimated_kwh: number | null;
  measured_kwh: number | null;
  gap_percent: number | null;
  badge: "reliable" | "moderate" | "important" | "too_early" | null;
  initial_at: string | null;
}

export interface Cards {
  reference_hour: number;
  at_reading: CardLine[];
  day: CardLine[] | null;
  weather: ReadingWeather | null;
}

export interface FullCharge {
  days: number | null;
  history_days: number | null;
  priority: boolean;
}

export interface Departure {
  soc_kwh: number;
  soc_percent: number;
  source: "measured" | "plan" | "tonight" | "now" | "eve";
  expected_kwh: number | null;
  expected_percent: number | null;
  expected_at: string | null;
  gap_points: number | null;
  badge: "ok" | "medium" | "large" | "reliable" | "approximate" | null;
  full_charge: FullCharge | null;
}

export interface WeatherBanner {
  production_kwh: number;
  measured: boolean;
  quality: "sunny" | "mixed" | "cloudy" | null;
  share_percent: number | null;
  best_kwh: number | null;
  best_days: number | null;
  today_estimate_kwh: number | null;
  today_gap_percent: number | null;
  // Temps d'après l'entité météo de HA (issue 454) ; absent sans entité.
  sky?: SkyDay | null;
}

// Heure du temps de HA : heure repère (6h à 21h) ou heure en cours.
export interface SkyHour {
  hour: number;
  condition: string | null; // état de HA : « sunny », « rainy », « clear-night »…
  temperature: number | null;
  night?: boolean | null; // soleil couché ; absent sans la position de la maison
}

export interface SkyDay {
  condition: string | null;
  temperature_min: number | null;
  temperature_max: number | null;
  precipitation: number | null; // seulement s'il est donné
  temperature_unit: string; // celle de l'entité (°C, °F)
  precipitation_unit: string; // mm, in
  hours: SkyHour[];
  now: SkyHour | null;
}

export interface Notice {
  code: string;
  info: boolean;
  text: string;
  short?: string | null; // en une ligne, pour la liste de la semaine
}

export interface Freshness {
  code: "stale_today" | "stopped_yesterday";
  minutes: number | null;
  last_at: string | null;
}

export interface DeviceStatus {
  device: string;
  appliance?: string | null; // nom de l'équipement (sa ligne de la frise)
  status: "on_time" | "shifted" | "no_cycle" | "planned";
  planned_start_min: number;
  planned_end_min: number;
  planned_kwh: number;
  announced?: boolean; // faux : le créneau annoncé avant le lancement n'est plus connu
  actual_start_min: number | null;
  actual_kwh: number | null;
  running: boolean;
  waiting?: boolean; // il ne consomme plus, sa fin est à confirmer (``running`` reste vrai)
  actual_end_min?: number | null; // son arrêt mesuré, à confirmer ou établi
  energy_gap_percent: number | null;
  shift_min: number | null;
  // « Fait » : fin confirmée par l'utilisateur (minutes depuis minuit), et la puissance que
  // l'appareil consomme encore malgré elle — il est alors toujours en marche.
  ended_min?: number | null;
  still_w?: number | null;
  waits_for?: string | null; // équipement dont ce cycle, pas encore lancé, attend la fin
}

export interface Unplanned {
  device: string;
  start_min: number;
  energy_kwh: number;
}

/** Suite mesurée aujourd'hui d'un cycle commencé la veille : ni lancement ni hors planning. */
export interface CarriedOver {
  device: string;
  end_min: number;
  energy_kwh: number;
  running: boolean;
  waiting?: boolean;
  since_min?: number | null; // départ la veille, minutes depuis minuit de la veille
  whole_kwh?: number | null; // énergie du cycle entier, veille comprise
}

export interface Bar {
  start_hour: number;
  end_hour: number; // au-delà de 24 : cycle qui finit le lendemain (débordement après minuit)
  energy_kwh: number;
  hourly?: boolean; // cycle ancien reconstruit sur les heures : bornes à l'heure près
  action: "charge" | "discharge" | null;
  mode: string | null;
  speed?: number | null; // rang de cette vitesse parmi celles réglées, 0 pour la moins puissante
  running?: boolean; // barre mesurée d'un appareil encore en marche
  waiting?: boolean; // il ne consomme plus, sa fin est à confirmer
  carried?: boolean; // fin d'un cycle commencé la veille avant minuit : rien à lancer
  // Vue Aujourd'hui, barre mesurée de la suite d'un cycle commencé la veille : son départ la
  // veille (heure d'horloge) et l'énergie du cycle entier, pour l'infobulle.
  since_hour?: number | null;
  whole_kwh?: number | null;
  // Barre prévue d'un cycle : son identité, le nom de l'équipement ou, à partir de son deuxième
  // cycle de la journée, ce nom et son rang (« Lave-linge #2 ») ; c'est elle que prennent le
  // départ choisi et « Annuler ».
  cycle?: string | null;
  request?: string | null; // uid de la demande de ce cycle, s'il en a une
  // Barre prévue d'un cycle déjà lancé : le créneau annoncé avant son lancement, qui peut
  // être loin du réel ; ni à venir, ni à déplacer.
  launched?: boolean;
  // Interface seule : option de charge complète proposée sur la ligne de la batterie (issue
  // 462), charge réseau ou plage sans décharge, et son infobulle ; pas dans le plan.
  proposed?: "grid" | "hold";
  programmed?: boolean; // option programmée (lot 5) : appliquée par le script, pas proposée
  note?: string;
}

// Une batterie sous la ligne qui en réunit plusieurs : son mesuré seulement, le plan n'ayant de
// prévision que par groupe (backend : views.timeline.BatteryTrack).
export interface BatteryTrack {
  key: string;
  name: string;
  actual: Bar[];
}

// Courbe d'état de charge d'un groupe de batteries (plan calculé par phase) ou d'une seule
// batterie (backend : views.day.BatteryCurve). Valeurs en %, à la fin de chaque heure.
export interface BatteryCurve {
  phase: number | null; // groupe : 1, 2, 3, ou 0 pour le total ; null : une batterie
  key: string | null;
  name: string | null;
  planned: (number | null)[] | null; // un groupe seulement : pas de prévision par batterie
  actual: (number | null)[];
  midnight_percent: number | null;
}

export interface TimelineRow {
  device: string;
  kind: "battery" | "cycle" | "runtime";
  planned: Bar[];
  actual: Bar[];
  // Batteries d'une même phase (calcul par phase) : 1, 2 ou 3 ; 0 : celles qui compensent le
  // total ; absent ou null : la batterie de la maison, ou un autre équipement.
  phase?: number | null;
  batteries?: BatteryTrack[]; // ligne qui réunit plusieurs batteries : le mesuré de chacune
  // Type de l'équipement dans la maison (« WashingMachine », « Dryer »…), pour son icône ;
  // absent ou null : une batterie, ou un équipement que la maison n'a plus.
  type?: string | null;
  // Équipement que celui-ci suit (« démarre après la fin de »), quand il a aussi sa ligne : la
  // ligne vient juste après la sienne.
  follows?: string | null;
}

// Liaison entre deux cycles de la journée : celui de la ligne `target` vient après celui de la
// ligne `source`. De la fin du cycle suivi (`from_hour`) au début de celui qui le suit
// (`to_hour`) ; `started` : ce dernier est lancé ou fini (trait plein), sinon pointillé.
export interface TimelineLink {
  source: string;
  target: string;
  from_hour: number;
  to_hour: number;
  started: boolean;
}

export interface Timeline {
  rows: TimelineRow[];
  empty: "no_surplus" | "nothing" | null;
  production_kwh: number;
  consumption_kwh: number;
  statuses: DeviceStatus[];
  unplanned: Unplanned[];
  badge: "on_time" | "shifted" | null;
  cancelled?: string[]; // planifications annulées pour aujourd'hui (vue Aujourd'hui seule)
  cancellations?: { device: string; request?: string | null }[]; // les mêmes, avec leur demande
  links?: TimelineLink[]; // liaisons entre les cycles d'équipements qui se suivent
  carried_over?: CarriedOver[]; // suites mesurées des cycles de la veille
}

export type ObjectivePreset = "cost" | "autonomy" | "self_consumption" | "co2" | "custom";

export interface Indicators {
  cost_eur: number; // abonnement compris
  subscription_eur?: number; // part de l'abonnement du jour (lot 7.3)
  import_kwh: number;
  export_kwh: number;
  self_consumption_percent: number | null;
  end_soc_percent: number | null;
  battery_throughput_kwh: number;
  co2_kg: number | null;
}

// Autre départ d'un cycle (clés de la v1 gardées par le plan typé).
export interface PlanAlternative {
  debut_min: number;
  ecart_cout_eur: number;
  ecart_soutirage_kwh: number;
}

export interface DeviceExplanation {
  device: string;
  text: string;
  why?: string; // la même sans l'objectif, déjà dit pour tout le plan ; vide sans autre raison
  // Explication structurée : autres départs proposés, départ choisi par l'utilisateur.
  // ``raisons`` : codes des raisons du créneau (« solar_share », « cheap_hours »…) et leurs
  // paramètres, pour la raison en quelques mots (shortReason).
  explanation?: {
    raisons?: { code: string; params?: Record<string, unknown> }[];
    alternatives?: PlanAlternative[];
    choisi?: boolean;
    apres_min?: number | null; // fin du cycle à suivre : aucun départ proposé avant
  };
}

// Aujourd'hui (lot 6b.3) : puissances moyennes du dernier quart d'heure clos, en watts.
// Une batterie de la maison, à son dernier relevé (backend : views.now.BatteryNow).
export interface BatteryNow {
  key: string;
  name: string;
  capacity_kwh: number | null;
  phase?: string | null; // maison en triphasé : PhaseL1, PhaseL2, PhaseL3 ou ThreePhases
  soc_percent: number | null;
  stored_kwh: number | null;
  power_w: number | null; // positive en charge, négative en décharge
}

// Plan demandé phase par phase mais calculé sur le total (backend : views.now.PhaseGap).
export interface PhaseGap {
  code: "meters" | "devices" | "history";
  params: Record<string, string>;
}

export interface Now {
  since: string | null;
  until: string | null;
  last_at?: string | null; // puissances absentes car trop anciennes : dernier relevé
  production_w: number | null;
  consumption_w: number | null;
  battery_w: number | null; // positive en charge, négative en décharge
  grid_w: number | null; // positive à l'achat, négative au surplus
  soc_percent: number | null; // plusieurs batteries : leur moyenne pondérée par la capacité
  batteries?: BatteryNow[]; // chaque batterie de la maison
  phase_gap?: PhaseGap | null; // ce qui empêche le plan d'être calculé phase par phase
  off_peak: boolean;
  sentence: string | null;
}

export interface ConfirmedStart {
  device: string; // identité du cycle
  request?: string | null;
  at_min: number; // heure de la confirmation, en minutes depuis minuit
}

export interface NextAction {
  request?: string | null; // uid de sa demande, renvoyé par « C'est lancé »
  // Équipement dont ce cycle attend la fin (« démarre après ») : « C'est lancé » le demande.
  waits_for?: string | null;
  device: string;
  start_min: number;
  end_min: number;
  explanation: string | null;
  late?: boolean; // heure de départ prévue dépassée, cycle pas encore vu
  reminder: boolean;
  can_remind: boolean;
  // Autres départs à venir, proposés par le plan, et départ choisi par l'utilisateur.
  alternatives?: { start_min: number; end_min: number; cost_eur_delta: number; import_kwh_delta: number }[];
  chosen?: boolean;
  after_min?: number | null; // fin du cycle à suivre : aucune heure de départ proposée avant
}

// Échanges d'une phase avec le réseau sur la journée (backend : views.day.PhaseDay).
export interface PhaseDay {
  phase: number; // 1, 2 ou 3
  import_kwh: number;
  export_kwh: number;
  import_actual_kwh?: number | null; // mesuré jusqu'ici par les capteurs de la phase
  export_actual_kwh?: number | null;
}

export interface DayView {
  night_end_hour?: number | null; // demain : heure où finit la nuit qui y mène
  announced?: AnnouncedRun[]; // équipements sans capteur annoncés pour ce jour
  phases?: PhaseDay[]; // triphasé, plan calculé par phase
  kind: DayKind;
  day: string;
  computed_at: string | null;
  manual: boolean;
  actual_updated_at: string | null;
  battery_capacity_kwh: number | null;
  battery_floor_percent: number | null;
  hours: HourPoint[];
  battery_curves?: BatteryCurve[]; // plusieurs batteries : chaque groupe, chaque batterie
  summary: DaySummary;
  initial_forecast: DaySummary | null;
  timeline: Timeline;
  departure: Departure | null;
  weather: WeatherBanner;
  full_charge?: FullChargeAdvice | null; // variante recommandée pour ce jour-là (issue 462)
  // Option programmée ce jour-là ou le lendemain (lot 5), appliquée par le script.
  full_charge_programmed?: FullChargeOption | null;
  full_charge_by_hand?: boolean; // réglée à la main (« C'est réglé »), sans script
  // Faux : maison sans installation solaire (lot 7.4), ni carte Soleil ni bandeau météo.
  solar?: boolean;
  // Plan calculé pendant la reprise de l'historique de HA : compteurs restants (plan provisoire).
  history_pending?: number | null;
  // Heures dont une mesure impossible a été écartée (qualité des données).
  discarded_hours?: number[];
  notices: Notice[];
  freshness: Freshness | null;
  indicators: Indicators | null;
  // Qualité des prévisions d'après les données du calcul ; absente : plan d'avant ce critère.
  forecast_quality?: ForecastQuality | null;
  objective: ObjectivePreset;
  explanations: DeviceExplanation[];
  recommendation: string | null;
  cards: Cards | null;
  now?: Now | null; // Aujourd'hui seulement
  next_action?: NextAction | null;
  upcoming?: NextAction[]; // tous ceux du jour encore à lancer, `next_action` en tête
  // Sans prochaine action : pourquoi (tout est lancé, annulé, rien de prévu aujourd'hui).
  idle_reason?: "all_started" | "cancelled" | "nothing_planned" | null;
  // Départs confirmés (« C'est lancé ») que les mesures ne montrent pas encore.
  confirmed_starts?: ConfirmedStart[];
  declared_launches?: string[]; // leurs cycles seulement
}

export type QualityLevel = "good" | "fair" | "poor";

export type QualityCode =
  | "consumption_history"
  | "consumption_regularity"
  | "solar_source"
  | "weather_horizon"
  | "cycle_profiles"
  | "history_import";

export interface QualityFactor {
  code: QualityCode;
  level: QualityLevel;
  params: Record<string, string | number | boolean>;
}

export interface ForecastQuality {
  level: QualityLevel;
  score: number | null; // 0 à 100 ; aucune : confiance initiale gardée sans son détail
  factors: QualityFactor[]; // les plus faibles d'abord
}

export interface PlannedDevice {
  device: string;
  start_min: number;
  end_min: number;
}

// Charge complète de la batterie (issue 462) : la plage sans décharge qui l'atteint un jour donné
// (variante), ou impossible avant l'échéance ; dans la Semaine, et dans le jour de la variante.
// Une option : pas de décharge (hold), charge depuis le réseau (grid) de from_hour à to_hour ce
// jour-là, ou attendre (wait) le jour qui l'atteint sans rien changer (aucun : pas cette semaine).
export interface FullChargeOption {
  kind: "hold" | "grid" | "wait";
  day: string | null;
  from_hour: number | null;
  to_hour: number | null; // exclue
  cost_eur: number | null; // en plus ce jour-là (négatif : économie), dans la devise de la maison
  max_percent: number | null;
  full_hour?: number | null; // fin de la première heure où la batterie serait pleine
  energy_kwh?: number | null; // charge réseau : énergie stockée
  end_percent?: number | null; // batterie en fin de journée avec l'option
}

export interface FullChargeAdvice {
  due: string;
  status: "reached" | "variant" | "impossible";
  day: string | null; // jour où le plan l'atteint
  late?: boolean; // échéance aujourd'hui ou passée : cherchée sur toute la semaine
  options?: FullChargeOption[]; // de la moins chère à la plus chère, attendre en dernier
}

/** Équipement sans capteur dont l'utilisateur a dit qu'il tournera ce jour-là. */
export interface AnnouncedRun {
  id?: string; // pour ouvrir son annonce
  device: string;
  icon: string;
  start_hour: number;
  end_hour: number;
}

export interface WeekDay {
  day: string;
  detail_view: "today" | "tomorrow" | LaterKind | null;
  production_kwh: number;
  weather: "sunny" | "mixed" | "cloudy" | null;
  sky?: SkyDay | null; // temps d'après l'entité météo de HA (issue 454)
  soc_start_percent: number | null;
  soc_end_percent: number | null;
  soc_max_percent: number | null;
  grid_import_kwh: number;
  grid_import_peak_kwh: number;
  grid_export_kwh: number;
  devices: PlannedDevice[];
  announced?: AnnouncedRun[];
  notices: Notice[];
}

export interface WeekPoint {
  day: string;
  hour: number;
  off_peak: boolean;
  soc_percent: number | null;
  soc_kwh: number | null;
  production_kwh: number;
  consumption_kwh: number;
}

export interface WeekView {
  computed_at: string | null;
  manual: boolean;
  seconds: number | null;
  days: WeekDay[];
  points: WeekPoint[];
  floor_percent: number;
  now_index: number | null;
  notices: Notice[];
  waiting_not_assigned: boolean;
  missing_days: string[]; // jours de l'horizon que le calcul n'a pas atteints (cause dans notices)
  // Heures du premier jour (aujourd'hui) dont une mesure impossible a été écartée ; rien si la
  // mesure est plus ancienne que la semaine affichée.
  discarded_hours?: number[];
  solar?: boolean; // faux : maison sans panneaux, ni météo ni production
  full_charge?: FullChargeAdvice | null;
  full_charge_programmed?: FullChargeOption | null; // option programmée (lot 5)
  full_charge_by_hand?: boolean; // réglée à la main (« C'est réglé »), sans script
}

export type Versions = Record<ViewKind, number | null>;
