"""Compose la série graphique des vidéos à partir du logo officiel et des essais validés.

Images : signature du dernier plan, nom horizontal transparent, filigrane, écran de fin.
Vidéo : l'ouverture (muette), image par image, donc identique à chaque lancement.
Le logo est lu tel quel, jamais redessiné : l'ouverture le déplace sans le déformer.

Demande Playwright (``dev/requirements-screenshots.txt``), l'interface installée (``npm ci``) et,
pour l'ouverture, ``pip install imageio-ffmpeg``. Depuis la racine du dépôt :
``python video/identite/serie/sources/composer.py [images|ouverture]`` (les deux sans argument).
"""

import subprocess
import sys
from pathlib import Path

from playwright.sync_api import Browser, sync_playwright

HERE = Path(__file__).resolve()
OUT = HERE.parents[1]
sys.path.insert(0, str(HERE.parents[2] / "essais" / "sources"))

from composer import BASE, BLACK, GOLD, IVORY, LOGO  # noqa: E402

LINE = "#3d3527"  # piste des grands aplats, comme sur la couverture
FPS = 60
# Même mouvement, coupé plus tôt pour un tutoriel court : le nom est entier à 1,6 s.
OPENINGS = {"ouverture": 2.6, "ouverture-courte": 1.8}

TEXTS = {
    "fr": (
        "WattSlot recommande.<br>Vous décidez.",
        "Gratuit et libre · Apache 2.0 · Sans publicité",
        "Usage courant sans YAML",
    ),
    "en": (
        "WattSlot recommends.<br>You decide.",
        "Free and open source · Apache 2.0 · No ads",
        "No YAML needed for everyday use",
    ),
}

NAME = f"""
.piste {{ position: absolute; left: 0; width: 100%; height: 6px; background: {LINE} }}
.nom {{ display: flex; align-items: center; gap: 42px; font: 800 132px/1 Manrope;
  letter-spacing: -0.03em; white-space: nowrap }}
.nom img {{ width: 186px; display: block }}
"""


# Version de 30 secondes : le prérequis remplace la licence détaillée.
SHORT = {
    "fr": ("Gratuit et libre", "Nécessite Home Assistant et son tableau Énergie configuré"),
    "en": ("Free and open source", "Requires Home Assistant with the Energy dashboard set up"),
}


def signature(lang: str, short: bool = False, start: bool = False) -> str:
    """`start` : sans les deux lignes du bas, pour les faire apparaître au montage."""
    motto, licence, use = TEXTS[lang]
    if short:
        licence, use = SHORT[lang]
    if start:
        licence = use = ""
    return f"""{BASE}{NAME}
.nom {{ position: absolute; left: 0; right: 0; top: 206px; justify-content: center }}
p {{ position: absolute; left: 0; right: 0; text-align: center; font-family: Figtree }}
.devise {{ top: 510px; font-size: 84px; line-height: 1.16; font-weight: 700;
  letter-spacing: -0.02em }}
.licence {{ top: 772px; font-size: 52px; font-weight: 600; color: {GOLD} }}
.usage {{ top: 844px; font-size: 52px; font-weight: 500; color: #c9c4b8 }}
</style><div class="piste" style="top: 170px"></div><div class="piste" style="top: 422px"></div>
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>
<p class="devise">{motto}</p><p class="licence">{licence}</p><p class="usage">{use}</p>"""


def end_screen(lang: str) -> str:
    """Aucun cadre vide ni « à voir ensuite » : YouTube ne montre pas partout ses éléments, et
    l'image doit rester entière sans eux. Emplacements : voir le LISEZMOI.
    """
    return f"""{BASE}{NAME}
.nom {{ position: absolute; left: 120px; top: 236px; font-size: 104px; gap: 34px }}
.nom img {{ width: 148px }}
.devise {{ position: absolute; left: 120px; top: 446px; font: 700 64px/1.18 Figtree;
  letter-spacing: -0.02em }}
</style><div class="piste" style="top: 817px"></div>
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>
<p class="devise">{TEXTS[lang][0]}</p>"""


def name(color: str) -> str:
    return f"""{BASE}{NAME} body {{ background: transparent; color: {color} }}
.nom {{ padding: 0 12px 0 0; width: max-content }}
</style><div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>"""


WATERMARK = f"""{BASE} body {{ background: transparent }} img {{ width: 100%; display: block }}
</style><img src="{LOGO}">"""

# Les pistes se tracent, le logo glisse jusqu'à sa place comme un créneau que l'on décale, puis le
# nom se découvre. Arrivée : le signe et le nom de la couverture.
OPENING = f"""{BASE}{NAME}
.nom {{ position: absolute; left: 0; right: 0; top: 447px; justify-content: center }}
.nom img {{ position: relative; z-index: 1 }}
</style><div class="piste" style="top: 411px"></div><div class="piste" style="top: 663px"></div>
<div class="nom"><img src="{LOGO}"><span>WattSlot</span></div>
<script>
const part = (t, from, to) => Math.min(1, Math.max(0, (t - from) / (to - from)));
const settle = (x) => 1 - Math.pow(1 - x, 4);
const logo = document.querySelector("img"), text = document.querySelector("span");
const lines = [...document.querySelectorAll(".piste")];
window.at = (t) => {{
  lines.forEach((line) => {{ line.style.width = settle(part(t, 0, 0.7)) * 100 + "%"; }});
  const start = -(logo.offsetLeft + logo.offsetWidth + 20);
  logo.style.transform = `translateX(${{start * (1 - settle(part(t, 0.15, 1.25)))}}px)`;
  const shown = settle(part(t, 0.95, 1.6));
  text.style.clipPath = `inset(-20% ${{(1 - shown) * 100}}% -20% 0)`;
}};
</script>"""

IMAGES = (
    ("signature-fr", signature("fr"), 1920, 1080, 2),
    ("signature-en", signature("en"), 1920, 1080, 2),
    ("signature-debut-fr", signature("fr", start=True), 1920, 1080, 2),
    ("signature-debut-en", signature("en", start=True), 1920, 1080, 2),
    ("signature-30s-fr", signature("fr", short=True), 1920, 1080, 2),
    ("signature-30s-en", signature("en", short=True), 1920, 1080, 2),
    ("ecran-de-fin-fr", end_screen("fr"), 1920, 1080, 2),
    ("ecran-de-fin-en", end_screen("en"), 1920, 1080, 2),
    ("filigrane", WATERMARK, 600, 600, 1),
    ("nom-sur-fond-sombre", name(IVORY), 1920, 1080, 3),
    ("nom-sur-fond-clair", name(BLACK), 1920, 1080, 3),
)


def images(browser: Browser) -> None:
    for title, html, width, height, scale in IMAGES:
        page = browser.new_page(
            viewport={"width": width, "height": height}, device_scale_factor=scale
        )
        page.set_content(html)
        page.evaluate("document.fonts.ready")
        page.wait_for_timeout(300)
        path = str(OUT / f"{title}.png")
        if title.startswith("nom-"):
            page.locator(".nom").screenshot(path=path, omit_background=True)
        else:
            page.screenshot(path=path, omit_background=title == "filigrane")
        page.close()


def encode(title: str, frames: list[bytes]) -> None:
    import imageio_ffmpeg

    command = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error"]
    command += ["-f", "image2pipe", "-framerate", str(FPS), "-c:v", "png", "-i", "-"]
    command += [
        "-vf",
        "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,"
        "format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
    ]
    command += ["-c:v", "libx264", "-preset", "slow", "-crf", "12", "-movflags", "+faststart"]
    subprocess.run([*command, str(OUT / f"{title}.mp4")], input=b"".join(frames), check=True)


def opening(browser: Browser) -> None:
    page = browser.new_page(viewport={"width": 1920, "height": 1080}, device_scale_factor=2)
    page.set_content(OPENING)
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(300)
    frames = []
    for frame in range(round(FPS * max(OPENINGS.values()))):
        page.evaluate("(t) => window.at(t)", frame / FPS)
        frames.append(page.screenshot())
    page.close()
    for title, seconds in OPENINGS.items():
        encode(title, frames[: round(FPS * seconds)])


def main() -> None:
    wanted = sys.argv[1:] or ["images", "ouverture"]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        if "images" in wanted:
            images(browser)
        if "ouverture" in wanted:
            opening(browser)
        browser.close()


if __name__ == "__main__":
    main()
