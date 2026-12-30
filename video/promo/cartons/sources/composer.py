"""Compose les cartons de la promo (C1 à C4 du scénario) et les textes posés sur les prises.

Chaque carton est donné par états successifs, tous les éléments à la même place : au montage, un
fondu d'un état au suivant fait apparaître la ligne. Les marges ont une fenêtre transparente où
glisser la prise de l'application, et les textes (``t03`` à ``t12``) se posent par-dessus.

Mêmes besoins que la série (``video/identite/serie/sources/composer.py``). Depuis la racine du
dépôt : ``python video/promo/cartons/sources/composer.py``.
"""

import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve()
OUT = HERE.parents[1]
sys.path.insert(0, str(HERE.parents[3] / "identite" / "essais" / "sources"))

from composer import BASE, BLACK, IVORY, LOGO, TRACK  # noqa: E402

SAND = "#ece4d4"  # marge : l'ivoire de l'application s'y détache
SOFT = "#5f584a"
RULE = "#dccba6"  # pistes sur fond ivoire

# Fenêtres de l'application, en px sur 1920 x 1080 : gauche, haut, largeur, hauteur, arrondi.
PHONE = (734, 51, 452, 978, 40)  # prise de 390 x 844
DESKTOP = (200, 30, 1520, 950, 18)  # prise de 1440 x 900
CROPPED = (200, 30, 1520, 840, 18)  # gros plan, avec une ligne de texte dessous

TEXTS = {
    "fr": {
        "demo": ("Maison de", "démonstration"),
        "time": "14h45",
        "dryer": "Sur le sèche-linge",
        "label": "«&nbsp;C'est lancé&nbsp;»",
        "confirm": "Confirmer le départ",
        "other": "Une autre maison de démonstration",
        "without": "Sans panneaux<br>ni batterie",
        "tariff": "Heures creuses et pleines",
        "local": "Calcul et historique chez vous",
        "account": "Sans compte WattSlot ni télémétrie",
        "links": "Connexions possibles selon vos réglages<br>"
        "Home Assistant · Open-Meteo · GitHub · modèle choisi",
    },
    "en": {
        "demo": ("Demo home",),
        "time": "14:45",
        "dryer": "On the dryer",
        "label": "“It's started”",
        "confirm": "Confirm the start",
        "other": "Another demo home",
        "without": "No solar panels.<br>No battery.",
        "tariff": "Off-peak and peak hours",
        "local": "Local calculations and history",
        "account": "No WattSlot account. No telemetry.",
        "links": "Connections may include Home Assistant,<br>"
        "Open-Meteo, GitHub and your chosen model",
    },
}

CARD = f"""{BASE}
body {{ background: {IVORY}; color: {BLACK}; font-family: Figtree }}
p, .nom {{ position: absolute; left: 0; right: 0; text-align: center }}
.piste {{ position: absolute; left: 0; width: 100%; height: 6px; background: {RULE} }}
.nom {{ display: flex; align-items: center; justify-content: center; gap: 30px;
  font: 800 92px/1 Manrope; letter-spacing: -0.03em }}
.nom img {{ width: 130px }}
.cache {{ visibility: hidden }}
"""


def shown(visible: bool) -> str:
    return "" if visible else " cache"


def gesture(lang: str, state: int) -> str:
    """Rien qui ressemble à un bouton : l'heure tient entre deux pistes, sans fond ni contour."""
    text = TEXTS[lang]
    return f"""{CARD}
.heure {{ top: 330px; font-size: 250px; line-height: 1; font-weight: 800; letter-spacing: -0.03em }}
.suite {{ top: 716px; font-size: 92px; line-height: 1.1; font-weight: 600 }}
</style><div class="piste" style="top: 262px"></div><div class="piste" style="top: 634px"></div>
<p class="heure">{text["time"]}</p><p class="suite{shown(state > 1)}">{text["dryer"]}</p>"""


def confirmation(lang: str) -> str:
    text = TEXTS[lang]
    return f"""{CARD}
.libelle {{ top: 374px; font-size: 168px; line-height: 1; font-weight: 700;
  letter-spacing: -0.03em }}
.suite {{ top: 716px; font-size: 72px; line-height: 1.1; font-weight: 500; color: {SOFT} }}
</style><div class="piste" style="top: 262px"></div><div class="piste" style="top: 634px"></div>
<p class="libelle">{text["label"]}</p><p class="suite">{text["confirm"]}</p>"""


def second_home(lang: str, state: int) -> str:
    text = TEXTS[lang]
    return f"""{CARD}
.autre {{ top: 196px; font-size: 52px; line-height: 1.1; font-weight: 600; color: {SOFT} }}
.sans {{ top: 354px; font-size: 136px; line-height: 1.1; font-weight: 800;
  letter-spacing: -0.03em }}
.tarif {{ top: 806px; font-size: 76px; line-height: 1.1; font-weight: 600 }}
</style><div class="piste" style="top: 300px"></div><div class="piste" style="top: 714px"></div>
<p class="autre">{text["other"]}</p><p class="sans">{text["without"]}</p>
<p class="tarif{shown(state > 1)}">{text["tariff"]}</p>"""


def at_home(lang: str, state: int) -> str:
    text = TEXTS[lang]
    return f"""{CARD}
.nom {{ top: 150px }}
.ligne {{ font-size: 88px; line-height: 1.1; font-weight: 700; letter-spacing: -0.02em }}
.pied {{ top: 836px; font-size: 48px; line-height: 1.35; font-weight: 500; color: {SOFT} }}
</style><div class="piste" style="top: 114px"></div><div class="piste" style="top: 310px"></div>
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>
<p class="ligne{shown(state > 0)}" style="top: 430px">{text["local"]}</p>
<p class="ligne{shown(state > 1)}" style="top: 576px">{text["account"]}</p>
<p class="pied">{text["links"]}</p>"""


def window(box: tuple[int, int, int, int, int]) -> str:
    left, top, width, height, radius = box
    return f"""<svg width="1920" height="1080" style="position: absolute; inset: 0">
<path fill="{SAND}" fill-rule="evenodd" d="M0 0H1920V1080H0Z M{left + radius} {top}
h{width - 2 * radius}a{radius} {radius} 0 0 1 {radius} {radius}
v{height - 2 * radius}a{radius} {radius} 0 0 1 -{radius} {radius}
h-{width - 2 * radius}a{radius} {radius} 0 0 1 -{radius} -{radius}
v-{height - 2 * radius}a{radius} {radius} 0 0 1 {radius} -{radius}Z"/>
<rect x="{left}" y="{top}" width="{width}" height="{height}" rx="{radius}" fill="none"
 stroke="{TRACK}" stroke-width="3"/></svg>"""


MARGIN = f"""{BASE} body {{ background: transparent; color: {BLACK} }}
.demo {{ position: absolute; font: 600 44px/1.2 Figtree; color: {SOFT} }}
.nom {{ position: absolute; left: 96px; top: 84px; display: flex; align-items: center; gap: 20px;
  font: 800 60px/1 Manrope; letter-spacing: -0.03em }}
.nom img {{ width: 84px }}
"""


def phone(lang: str) -> str:
    return f"""{MARGIN}</style>{window(PHONE)}
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>
<div class="demo" style="left: 96px; bottom: 84px">{"<br>".join(TEXTS[lang]["demo"])}</div>"""


def desktop(lang: str, box: tuple[int, int, int, int, int] = DESKTOP) -> str:
    """Sans le nom : l'application le montre déjà en haut à gauche."""
    return f"""{MARGIN}</style>{window(box)}
<div class="demo" style="left: 200px; top: 1004px">{" ".join(TEXTS[lang]["demo"])}</div>"""


# Textes posés sur les prises : plan, support, français, anglais.
OVERLAYS = (
    (
        "t03-prerequis",
        "ordinateur",
        "Nécessite Home Assistant et son tableau Énergie configuré",
        "Requires Home Assistant with the Energy dashboard set up",
    ),
    ("t06-confirmer", "telephone", "Confirmer<br>le départ", "Confirm<br>the start"),
    ("t07-repartition", "ordinateur", "Répartition calculée", "Estimated breakdown"),
    (
        "t08-prevision",
        "ordinateur",
        "La première prévision est conservée",
        "The original forecast is saved",
    ),
    (
        "t09-sans-panneaux",
        "telephone",
        "Sans panneaux<br>ni batterie",
        "No solar panels.<br>No battery.",
    ),
    ("t10-demande", "telephone", "Une demande<br>de créneau", "Request<br>a time slot"),
    (
        "t12-vous-choisissez",
        "ordinateur",
        "Vous choisissez. Vous lancez.",
        "You choose. You start it.",
    ),
)


def overlay(device: str, text: str) -> str:
    """À droite du téléphone, ou sous la fenêtre de l'ordinateur : jamais sur l'interface."""
    place = (
        "left: 1270px; top: 390px; font-size: 72px"
        if device == "telephone"
        else "left: 200px; top: 892px; font-size: 56px"
    )
    return f"""{MARGIN} p {{ position: absolute; white-space: nowrap; {place};
  font-family: Figtree; font-weight: 700; line-height: 1.16; letter-spacing: -0.02em }}
</style><p>{text}</p>"""


def cards(lang: str) -> dict[str, str]:
    return {
        f"c1-marge-telephone-{lang}": phone(lang),
        f"c1-marge-ordinateur-{lang}": desktop(lang),
        f"c1-marge-ordinateur-texte-{lang}": desktop(lang, CROPPED),
        f"c2-geste-1-{lang}": gesture(lang, 1),
        f"c2-geste-2-{lang}": gesture(lang, 2),
        f"c2-confirmation-{lang}": confirmation(lang),
        f"c3-seconde-maison-1-{lang}": second_home(lang, 1),
        f"c3-seconde-maison-2-{lang}": second_home(lang, 2),
        f"c4-chez-vous-0-{lang}": at_home(lang, 0),
        f"c4-chez-vous-1-{lang}": at_home(lang, 1),
        f"c4-chez-vous-2-{lang}": at_home(lang, 2),
        **{
            f"{title}-{lang}": overlay(device, french if lang == "fr" else english)
            for title, device, french, english in OVERLAYS
        },
    }


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={"width": 1920, "height": 1080}, device_scale_factor=2)
        for title, html in {**cards("fr"), **cards("en")}.items():
            page.set_content(html)
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(200)
            page.screenshot(
                path=str(OUT / f"{title}.png"), omit_background=title.startswith(("c1-", "t"))
            )
        browser.close()


if __name__ == "__main__":
    main()
