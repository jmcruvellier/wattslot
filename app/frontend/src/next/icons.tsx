// Icônes au trait du nouveau design (24 × 24, trait de 1,6) : celles de la maquette pour les
// équipements et l'énergie, celles de l'application pour le temps et le reste.

import type { CSSProperties, ReactNode } from "react";

import { PATHS, type IconName } from "../ui/iconPaths";

const OWN = {
  solar: <path d="M5 4h14l3 13H2L5 4zm-1 6h16M8 4 7 17m9-13 1 13M12 17v4m-5 0h10" />,
  house: <path d="m2 11 10-8 10 8M5 10v11h14V10M10 21v-7h4v7" />,
  grid: <path d="M12 3L7 21M12 3l5 18M8 10h8M7 15h10M4 8h16" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.5 1.5M16.9 16.9l1.5 1.5M18.4 5.6l-1.5 1.5M7.1 16.9l-1.5 1.5" />
    </>
  ),
  water: (
    <>
      <rect x="7" y="3" width="10" height="17" rx="3" />
      <path d="M10 20v2m4-2v2M12 8c-3 4-2 6 0 6s3-2 0-6z" />
    </>
  ),
  washer: (
    <>
      <rect x="3" y="2" width="18" height="20" rx="3" />
      <path d="M3 7h18m-14-2h1m3 0h1" />
      <circle cx="12" cy="14" r="5" />
    </>
  ),
  dryer: (
    <>
      <rect x="3" y="2" width="18" height="20" rx="3" />
      <path d="M3 7h18M8 10c-3 3 3 5 0 8m4-8c-3 3 3 5 0 8m4-8c-3 3 3 5 0 8" />
    </>
  ),
  dishwasher: (
    <>
      <rect x="3" y="2" width="18" height="20" rx="3" />
      <path d="M3 7h18M6 17h12m-10 0v-4a2 2 0 0 1 4 0v4m0-4a2 2 0 0 1 4 0v4" />
    </>
  ),
  pool: <path d="M2 14q3-4 6 0t6 0t8 0M2 19q3-4 6 0t6 0t8 0M8 12V5a2 2 0 0 1 4 0v7m0-4h5" />,
  air: (
    <>
      <rect x="3" y="4" width="18" height="8" rx="2" />
      <path d="M6.5 9h11M7 15.5c0 1.6-1 1.6-1 3.2M12 15.500c0 1.600-1 1.600-1 3.200M17 15.500c0 1.600-1 1.600-1 3.200" />
    </>
  ),
  flame: <path d="M12 3c3 3.500 5 6 5 9.500a5 5 0 0 1-10 0c0-2 1-3.500 2-4.500.5 1.500 1.500 2 2 2 .5-2 .5-4.500 1-7z" />,
  oven: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 9h16M8 6.500h.01M11 6.500h.01M8 13h8v4H8z" />
    </>
  ),
  car: <path d="M3 15v-3l3-6h12l3 6v3m-18 0v3h3v-3m12 0v3h3v-3M3 12h18m-15 2h2m8 0h2M6 15h12" />,
  hob: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="8" cy="8" r="2.4" />
      <circle cx="16" cy="8" r="1.8" />
      <circle cx="8" cy="16" r="1.8" />
      <circle cx="16" cy="16" r="2.4" />
    </>
  ),
  microwave: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <rect x="5" y="8.5" width="9.5" height="7" rx="1" />
      <path d="M18 9h.01M18 12h.01M18 15h.01" />
    </>
  ),
  hood: <path d="M9.5 3h5v6l6 5v3h-17v-3l6-5zM8 20.5h.01M12 20.5h.01M16 20.5h.01" />,
  coffee: <path d="M5 21V3h14v5H5M5 21h14M12 8v2M9 13h7v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2z" />,
  fridge: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <path d="M6 9h12M9 5v1.5M9 12v3" />
    </>
  ),
  freezer: (
    <>
      <rect x="2.5" y="8" width="19" height="12" rx="1.5" />
      <path d="M2.5 8 4.5 4.5h15l2 3.5M5 20v1.5M19 20v1.5M12 10.5v7M9 12.250l6 3.5M15 12.250l-6 3.5" />
    </>
  ),
  wine: (
    <>
      <path d="M9 2.5h3v5c2 1.3 2.5 2.5 2.5 4.5v9.5h-8V12c0-2 .5-3.2 2.5-4.5zM6.5 13h8M6.5 17.5h8M18.5 5v16.5" />
      <path d="M17 5h3M17 21.5h3" />
    </>
  ),
  heat_pump: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <circle cx="9" cy="12" r="4.5" />
      <path d="M9 7.5v9M4.5 12h9M17 9h2M17 12h2M17 15h2M6 19v2M18 19v2" />
    </>
  ),
  fan: (
    <>
      <circle cx="12" cy="12" r="1.5" />
      <path d="M12 10.5c-3-2-3.5-7.5 0-7.5s3 5 0 7.5z" />
      <path transform="rotate(120 12 12)" d="M12 10.5c-3-2-3.5-7.5 0-7.5s3 5 0 7.5z" />
      <path transform="rotate(240 12 12)" d="M12 10.5c-3-2-3.5-7.5 0-7.5s3 5 0 7.5z" />
    </>
  ),
  dehumidifier: (
    <>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <path d="M8 6.5h8M5 17.5h14M12 9c-2.6 3-2.6 5.5 0 5.5s2.6-2.5 0-5.5z" />
    </>
  ),
  spa: (
    <>
      <path d="M2.5 12h19v3.5a4.5 4.5 0 0 1-4.5 4.5H7a4.5 4.5 0 0 1-4.5-4.5z" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="12.5" cy="5" r="1.5" />
      <circle cx="16.5" cy="8.5" r="1" />
    </>
  ),
  softener: (
    <>
      <rect x="3.5" y="7" width="7" height="14" rx="2.5" />
      <path d="M4.5 3h5v4h-5zM9.5 5H17v5" />
      <path d="M13.5 10h7v9.5a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5zM17 13c-1.7 2-1.7 4 0 4s1.7-2 0-4z" />
    </>
  ),
  rain: <path d="M12 21v-8M8.5 21h7M10 13h4M12 9.5V4M8.5 10.5C7.5 8 6 6.7 3.5 6.5M15.5 10.5c1-2.5 2.5-3.8 5-4" />,
  lamp: <path d="M9 17h6M10 20.5h4M12 3a6 6 0 0 0-3.5 10.9c.4.6.5 1.6.5 3.1h6c0-1.5.1-2.5.5-3.1A6 6 0 0 0 12 3z" />,
  tv: (
    <>
      <rect x="2" y="4" width="20" height="13" rx="1.5" />
      <path d="M8.5 17 7 21M15.5 17l1.5 4" />
    </>
  ),
  speaker: (
    <>
      <rect x="6" y="2" width="12" height="20" rx="2" />
      <circle cx="12" cy="14.5" r="3.5" />
      <circle cx="12" cy="6.5" r="1.2" />
    </>
  ),
  laptop: (
    <>
      <rect x="5" y="5" width="14" height="10" rx="1.5" />
      <path d="M4.5 15 2.5 19h19l-2-4" />
    </>
  ),
  router: (
    <>
      <rect x="3" y="14" width="18" height="6" rx="2" />
      <path d="M7 17h.01M10.5 17h.01M17 14v-3M14 8a4.3 4.3 0 0 1 6 0M12 5.5a7 7 0 0 1 10 0" />
    </>
  ),
  bike: (
    <>
      <circle cx="6" cy="16" r="4" />
      <circle cx="18" cy="16" r="4" />
      <path d="M6 16l3.5-7h7L18 16M9.5 9l3 7L16.5 9M8 6.5h3M16.5 9l-.7-3H18" />
    </>
  ),
  battery: (
    <>
      <rect x="6" y="4" width="12" height="18" rx="2" />
      <path d="M10 2h4m-5 7h6m-6 4h6m-6 4h6" />
    </>
  ),
  coins: (
    <>
      <ellipse cx="9" cy="6" rx="6" ry="3" />
      <path d="M3 6v4c0 2 4 3 6 3m-6-3v4c0 2 3 3 5 3" />
      <ellipse cx="16" cy="13" rx="5" ry="3" />
      <path d="M11 13v5c0 4 10 4 10 0v-5" />
    </>
  ),
  alert: <path d="M12 3 2 21h20L12 3zM12 9v5m0 3v.5" />,
  more: (
    <g fill="currentColor" stroke="none">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </g>
  ),
  calendar: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 2v5m8-5v5" />
    </>
  ),
  sparkles: <path d="M11 4c.6 4.4 2.6 6.4 7 7-4.4.6-6.4 2.6-7 7-.6-4.4-2.6-6.4-7-7 4.400-.6 6.400-2.600 7-7zM19 3v4m-2-2h4M19 17v4m-2-2h4" />,
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.500 11.500a6.500 6.500 0 0 0 13 0M12 18v3" />
    </>
  ),
  send: <path d="M12 20V5m-6 6 6-6 6 6" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  close: <path d="M5 5l14 14M19 5 5 19" />,
  history: <path d="M4 12a8 8 0 1 0 2.600-5.900L4 8.500M4 4v4.500h4.500M12 8v4.500l3 1.800" />,
  compose: <path d="M11 5H5v14h14v-6M10 14l1-3.500L18.500 3 21 5.500 13.500 13z" />,
  enlarge: <path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7" />,
  reduce: <path d="M20 4l-7 7m0-6v6h6M4 20l7-7m0 6v-6H5" />,
  copy: <path d="M9 9h11v11H9zM5 15H4V4h11v1" />,
  trash: <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5" />,
  note: <path d="M5 4h14v16H5zM9 9h6M9 13h6" />,
  run: <path d="m8 4 12 8-12 8z" />,
  trend: <path d="m4 17 5-6 4 3 7-9M15 5h5v5" />,
  report: <path d="M4 20v-6m5 6V10m5 10V6m5 14V3" />,
  devices: <path d="M8 3v5m8-5v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v4" />,
  sliders: (
    <>
      <path d="M4 7h9m5 0h2M4 17h3m5 0h8" />
      <circle cx="15.5" cy="7" r="2.5" />
      <circle cx="9.5" cy="17" r="2.5" />
    </>
  ),
  moon: <path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  down: <path d="m6 9 6 6 6-6" />,
  up: <path d="m6 15 6-6 6 6" />,
  screen: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M12 17v4m-4 0h8" />
    </>
  ),
  pulse: <path d="M2 12h5l3-8 4 16 3-8h5" />,
  database: (
    <>
      <ellipse cx="12" cy="6" rx="8" ry="3" />
      <path d="M4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0" />
    </>
  ),
  link: <path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1m2 4a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1" />,
  save: <path d="M12 3v11m-4-4 4 4 4-4M4 16v5h16v-5" />,
  wrench: <path d="M20 7a5 5 0 0 1-7 6l-7 7-3-3 7-7a5 5 0 0 1 6-7l-3 3 1 3 3 1z" />,
} satisfies Record<string, ReactNode>;

export type Glyph = keyof typeof OWN | IconName;

export function Glyph({ name, size = 24, className }: { name: Glyph; size?: number; className?: string }) {
  return (
    <svg
      className={className ? `nx-glyph ${className}` : "nx-glyph"}
      width={size}
      height={size}
      style={{ "--i": size } as CSSProperties} // agrandie avec les textes sur un grand écran
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {name in OWN ? OWN[name as keyof typeof OWN] : PATHS[name as IconName]}
    </svg>
  );
}

const BY_KIND: Record<string, Glyph> = {
  WaterHeater: "water",
  WashingMachine: "washer",
  Dryer: "dryer",
  Dishwasher: "dishwasher",
  PoolPump: "pool",
  Vehicle: "car", // énergie à fournir avant une heure : une voiture (kindOf, home.ts)
  AirConditioner: "air", // équipements déclarés sans capteur
  Heater: "flame",
  Oven: "oven",
  Hob: "hob",
  Microwave: "microwave",
  RangeHood: "hood",
  CoffeeMaker: "coffee",
  Refrigerator: "fridge",
  Freezer: "freezer",
  WineCooler: "wine",
  HeatPump: "heat_pump",
  Ventilation: "fan",
  Dehumidifier: "dehumidifier",
  HotTub: "spa",
  WaterSoftener: "softener",
  Irrigation: "rain",
  Lighting: "lamp",
  Television: "tv",
  Speaker: "speaker",
  Computer: "laptop",
  NetworkEquipment: "router",
  ElectricBike: "bike",
  Battery: "battery",
  SolarInstallation: "solar",
  GridConnection: "grid",
};

/** Icône d'un équipement d'après son type ; une prise pour un type sans dessin propre. */
export function DeviceGlyph({ kind, size, className }: { kind: string | null | undefined; size?: number; className?: string }) {
  return <Glyph name={(kind && BY_KIND[kind]) || "devices"} size={size} className={className} />;
}

/** Le logo de WattSlot : le fichier du favicon, à une adresse relative (ingress de HA). */
export function BrandMark() {
  return <img className="nx-mark" src="favicon.svg" alt="" width={64} height={64} />;
}

/** Ouverture de l'application : le logo et le nom, le temps des premières lectures. */
export function Opening({ children }: { children?: ReactNode }) {
  return (
    <div className="nx-opening" role="status">
      <BrandMark />
      <strong>WattSlot</strong>
      {children}
    </div>
  );
}
