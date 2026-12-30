"""Compose les essais d'identité de la chaîne YouTube à partir du logo officiel (favicon.svg).

Le logo est lu tel quel, jamais redessiné ni modifié. Demande Playwright
(``dev/requirements-screenshots.txt``) et l'interface installée (``npm ci`` : police Manrope).
Depuis la racine du dépôt : ``python video/identite/essais/sources/composer.py``.
"""

import base64
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parents[1]
FRONT = ROOT / "app" / "frontend"
BLACK, GOLD, TRACK, IVORY = "#17191c", "#f2c26b", "#c99a45", "#faf7f0"


def data(path: Path, kind: str) -> str:
    return f"data:{kind};base64,{base64.b64encode(path.read_bytes()).decode()}"


LOGO = data(FRONT / "public" / "favicon.svg", "image/svg+xml")
MANROPE = data(
    FRONT / "node_modules/@fontsource-variable/manrope/files/manrope-latin-wght-normal.woff2",
    "font/woff2",
)
FIGTREE = data(FRONT / "src/next/assets/Figtree-latin.woff2", "font/woff2")
BASE = f"""<meta charset="utf-8"><style>
@font-face {{ font-family: Manrope; src: url({MANROPE}); font-weight: 200 800 }}
@font-face {{ font-family: Figtree; src: url({FIGTREE}); font-weight: 300 900 }}
* {{ box-sizing: border-box; margin: 0 }}
body {{ background: {BLACK}; color: {IVORY}; position: relative; overflow: hidden }}
"""

AVATAR = f"""{BASE} img {{ position: absolute; left: 100px; top: 100px; width: 600px }}
</style><img src="{LOGO}">"""

# Les deux pistes du logo se prolongent d'un bord à l'autre ; le signe et le nom tiennent dans la
# zone sûre (1546 x 423 au centre).
COVER = f"""{BASE}
.piste {{ position: absolute; left: 0; width: 100%; height: 8px; background: #3d3527 }}
.nom {{ position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  gap: 56px; font: 800 176px/1 Manrope; letter-spacing: -0.03em }}
img {{ width: 248px }}
</style><div class="piste" style="top: 548px"></div><div class="piste" style="top: 884px"></div>
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>"""

# Icône du sèche-linge de l'application (``src/next/icons.tsx``).
DRYER = (
    '<rect x="3" y="2" width="18" height="20" rx="3"/>'
    '<path d="M3 7h18M8 10c-3 3 3 5 0 8m4-8c-3 3 3 5 0 8m4-8c-3 3 3 5 0 8"/>'
)


def thumbnail(first: str, second: str, hour: str) -> str:
    """Le créneau s'arrête à 72 % de la largeur : YouTube affiche la durée en bas à droite.
    Trait ivoire : l'heure qu'il est ; créneau doré, plus loin sur la piste : le bon départ.
    """
    return f"""{BASE}
.texte {{ position: absolute; left: 72px; top: 76px; font: 800 148px/1.02 Figtree;
  letter-spacing: -0.03em }}
.piste {{ position: absolute; left: 0; width: 100%; height: 16px; background: #80683f; top: 516px }}
.repere {{ position: absolute; left: 80px; top: 464px; width: 16px; height: 120px;
  border-radius: 8px; background: {IVORY} }}
.creneau {{ position: absolute; right: 358px; top: 428px; height: 192px; border-radius: 40px;
  background: {GOLD}; color: {BLACK}; display: flex; align-items: center; gap: 30px;
  padding: 0 52px 0 40px; font: 800 132px/1 Figtree; letter-spacing: -0.02em }}
svg {{ width: 132px; height: 132px; fill: none; stroke: {BLACK}; stroke-width: 1.8;
  stroke-linecap: round; stroke-linejoin: round }}
</style><div class="texte">{first}<br>{second}</div><div class="piste"></div>
<div class="repere"></div><div class="creneau"><svg viewBox="0 0 24 24">{DRYER}</svg>{hour}</div>"""


IMAGES = (
    ("avatar", AVATAR, 800, 800, 1),
    ("couverture", COVER, 2560, 1440, 1),
    ("miniature-fr", thumbnail("Maintenant", "ou plus tard ?", "14h45"), 1280, 720, 3),
    ("miniature-en", thumbnail("Now", "or later?", "14:45"), 1280, 720, 3),
    ("miniature-en-12h", thumbnail("Now", "or later?", "2:45 PM"), 1280, 720, 3),
)


def main() -> None:
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for name, html, width, height, scale in IMAGES:
            page = browser.new_page(
                viewport={"width": width, "height": height}, device_scale_factor=scale
            )
            page.set_content(html)
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(300)
            page.screenshot(path=str(OUT / f"{name}.png"))
            page.close()
        browser.close()


if __name__ == "__main__":
    main()
