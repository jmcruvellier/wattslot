// Tracés des icônes (lot 6b.1, Icon.tsx) : traits de 2 px sur une grille de 24.

export const PATHS = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2" />
    </>
  ),
  planning: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </>
  ),
  curves: (
    <>
      <path d="M4 4v16h16" />
      <path d="M7.5 15l3.5-4 3 2.5 5-6" />
    </>
  ),
  home: (
    <>
      <path d="M4 11l8-6.5 8 6.5V20H4z" />
      <path d="M10 20v-5h4v5" />
    </>
  ),
  assistant: <path d="M4 5.5h16v10H9l-5 4z" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
    </>
  ),
  // Équipements de la frise (Planning des équipements).
  washer: (
    <>
      <rect x="4.5" y="3" width="15" height="18" rx="2.5" />
      <circle cx="12" cy="13.5" r="4" />
      <path d="M8 6.5h2" />
    </>
  ),
  dryer: (
    <>
      <rect x="4.5" y="3" width="15" height="18" rx="2.5" />
      <circle cx="12" cy="13.5" r="4" />
      <path d="M10.2 13.5c.9-1.4 2.7 1.4 3.6 0M15 6.5h1" />
    </>
  ),
  dishwasher: (
    <>
      <rect x="4.5" y="3" width="15" height="18" rx="2.5" />
      <path d="M4.5 8.5h15M10 5.8h4M9 13v4M12 13v4M15 13v4" />
    </>
  ),
  "water-heater": (
    <>
      <rect x="6.5" y="2.5" width="11" height="16.5" rx="4" />
      <path d="M9.5 19v2.5M14.5 19v2.5" />
      <path d="M12 7.5c-1.3 1.8-2 2.8-2 3.8a2 2 0 0 0 4 0c0-1-.7-2-2-3.8z" />
    </>
  ),
  pool: <path d="M3 10c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0M3 16c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0" />,
  battery: (
    <>
      <rect x="3" y="7" width="16" height="10" rx="2" />
      <path d="M21 10.5v3M7 10.5v3" />
    </>
  ),
  plug: <path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  cloud: <path d="M7 18h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 11 3.5 3.5 0 0 0 7 18z" />,
  "cloud-sun": (
    <>
      <path d="M9 4v1.5M4.5 9H3M5.6 5.6l1 1M13.4 5.6l-1 1" />
      <path d="M12.5 10.2A4 4 0 0 0 6 12" />
      <path d="M9 20h8a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8 13.6 3.2 3.2 0 0 0 9 20z" />
    </>
  ),
  "cloud-moon": (
    <>
      <path d="M12.6 10.3A4.6 4.6 0 0 0 14.5 7 3.9 3.9 0 0 1 9.2 3.6 4.7 4.7 0 0 0 5.6 11.8" />
      <path d="M9 20h8a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 8 13.6 3.2 3.2 0 0 0 9 20z" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  warning: <path d="M12 3.5l9.5 16.5h-19zM12 10v4M12 17h.01" />,
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <circle cx="12" cy="12" r="0.8" />
    </>
  ),
  bulb: <path d="M9 18h6M10 21h4M8.5 14.5A6 6 0 1 1 15.5 14.5c-.9.8-1.5 1.6-1.5 2.5h-4c0-.9-.6-1.7-1.5-2.5z" />,
  "arrow-up": <path d="M12 20V5M6 11l6-6 6 6" />,
  play: <path d="M7 4.5l13 7.5-13 7.5z" />,
  refresh: <path d="M20 11a8 8 0 0 0-14.3-4.6L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.6L20 16M20 20v-4h-4" />,
  layout: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
      <rect x="3.5" y="13.5" width="17" height="7" rx="1.5" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.5-4.5" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  "chevron-right": <path d="M9 6l6 6-6 6" />,
  "chevron-left": <path d="M15 6l-6 6 6 6" />,
  "menu-collapse": <path d="M4 5v14M20 12H9M13 8l-4 4 4 4" />,
  "menu-expand": <path d="M4 5v14M9 12h11M16 8l4 4-4 4" />,
  // Temps de l'entité météo de HA (issue 454) : même nuage que « cloud », relevé pour laisser
  // la place à la pluie, à la neige ou à l'éclair dessous.
  "cloud-rain": (
    <>
      <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7 3.5 3.5 0 0 0 7 14z" />
      <path d="M9 17l-1 3M13 17l-1 3M17 17l-1 3" />
    </>
  ),
  "cloud-snow": (
    <>
      <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7 3.5 3.5 0 0 0 7 14z" />
      <path d="M8 18h.01M12 18h.01M16 18h.01M10 21h.01M14 21h.01" />
    </>
  ),
  "cloud-storm": (
    <>
      <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7 3.5 3.5 0 0 0 7 14z" />
      <path d="M13 15l-2 3h3l-2 3" />
    </>
  ),
  fog: <path d="M4 8h16M6 12h12M4 16h16M8 20h8" />,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  wind: <path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7" />,
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];
