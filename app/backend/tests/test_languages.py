"""Textes rédigés par le serveur dans les six langues (lot 5.7) : catalogues complets (mêmes clés
et mêmes paramètres que l'anglais), avertissements identiques à la v1 en français et en anglais,
recommandation, vues et notifications dans chaque langue."""

import json
import re
import string
from collections.abc import Callable, Mapping
from datetime import date, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from tests.test_views_day import state_of
from tests.v1_oracle import STATES, v1
from wattslot import notification_events
from wattslot.languages import LANGUAGES, TO_REVIEW, clock, end_clock, language_of, number
from wattslot.main import create_app
from wattslot.notifications import NotificationSettings
from wattslot.planning.recommendation import recommendation, title
from wattslot.planning.runner import ImpossibleData
from wattslot.planning.store import PlanStore
from wattslot.planning.warning_texts import LOCALES as WARNING_LOCALES
from wattslot.planning.warning_texts import catalog, warning_text
from wattslot.storage.database import open_database
from wattslot.views.banners import as_stored

PLANNING_LOCALES = Path(__file__).parents[1] / "src/wattslot/planning/locales"


def _flat(value: dict[str, Any], prefix: str = "") -> dict[str, str]:
    found: dict[str, str] = {}
    for key, item in value.items():
        path = f"{prefix}{key}"
        if isinstance(item, dict):
            found.update(_flat(item, f"{path}."))
        else:
            found[path] = str(item)
    return found


def _params(text: str) -> list[str]:
    return sorted(name for _, name, _, _ in string.Formatter().parse(text) if name)


def _same_as_english(catalogs: Mapping[str, Mapping[str, str]]) -> None:
    reference = catalogs["en"]
    for lang, current in catalogs.items():
        assert sorted(current) == sorted(reference), lang
        for key, text in reference.items():
            assert _params(current[key]) == _params(text), (lang, key)


def _json(folder: Path, lang: str) -> dict[str, Any]:
    found: dict[str, Any] = json.loads((folder / f"{lang}.json").read_text(encoding="utf-8"))
    return found


def test_the_planning_catalogs_have_the_same_keys_and_parameters() -> None:
    _same_as_english({lang: _flat(_json(PLANNING_LOCALES, lang)) for lang in LANGUAGES})


def test_the_warning_catalogs_have_the_same_keys_and_parameters_and_a_status() -> None:
    catalogs: dict[str, dict[str, str]] = {
        lang: _flat(_json(WARNING_LOCALES, lang)) for lang in LANGUAGES
    }
    _same_as_english(catalogs)
    for lang, found in catalogs.items():
        assert found["_meta.status"] == ("to_review" if lang in TO_REVIEW else "reviewed")


def test_the_notification_texts_have_the_same_keys_and_parameters() -> None:
    assert set(notification_events.TEXTS) == set(LANGUAGES)
    _same_as_english(notification_events.TEXTS)


# Un avertissement de chaque code, avec des paramètres de chaque forme.
WARNINGS: list[dict[str, Any] | str] = [
    {"code": "profil_indisponible_du", "params": {"equipement": "Lave-linge", "status": "absent"}},
    {
        "code": "heures_insuffisantes_du",
        "params": {"equipement": "Lave-vaisselle", "duree_min": 140, "debut_min": 1290},
    },
    {"code": "profil_indisponible_attente", "params": {"equipement": "Sèche-linge", "status": "x"}},
    {
        "code": "dependance_non_placee",
        "params": {"equipement": "Sèche-linge", "depend_de": "Lave-linge"},
    },
    {
        "code": "heures_insuffisantes_attente",
        "params": {"equipement": "Lave-linge", "duree_min": 60, "debut_min": 1200},
    },
    {"code": "contrainte_impossible", "params": {"equipement": "Chauffe-eau", "contraintes": "c"}},
    {
        "code": "contrainte_non_respectee",
        "params": {"equipement": "Chauffe-eau", "contraintes": "c"},
    },
    {"code": "prevision_open_meteo", "params": {}},
    {"code": "prevision_horaire_indisponible", "params": {"jours": 7}},
    {"code": "panneau_sans_historique", "params": {"panneau": "Est", "jours": 3}},
    {"code": "soc_depart_approximatif", "params": {}},
    {"code": "regle_recurrence_non_geree", "params": {"equipement": "Piscine (filtration)"}},
    {"code": "horizon_interrompu", "params": {"jour": "2026-10-20", "raison": "pas de prévision"}},
    {
        "code": "tache_reportee",
        "params": {
            "equipement": "Sèche-linge",
            "jour": "2026-10-18",
            "pct_jour": 80,
            "pct_auj": 20,
        },
    },
    {
        "code": "tache_reportee_sans_creneau",
        "params": {"equipement": "Lave-linge", "jour": "2026-10-18"},
    },
    "Texte libre d'un ancien cache",
]

# Arrêts de l'horizon selon leur cause (lot 7.3), sans équivalent dans la v1.
HORIZON_STOPS = [
    {"code": "horizon_sans_solution", "params": {"jour": "2026-10-23", "raison": "NoPlanError"}},
    {"code": "horizon_sans_prevision", "params": {"jour": "2026-10-23", "raison": "KeyError"}},
    {"code": "horizon_calcul_echoue", "params": {"jour": "2026-10-23", "raison": "SoC inconnu"}},
]


@pytest.mark.parametrize("lang", ["fr", "en"])
def test_warnings_read_as_in_the_v1_in_french_and_english(lang: str) -> None:
    compared = 0
    for warning in WARNINGS:
        # Comparé à la v1 d'origine (résultats figés), pas à sa copie que le lot 5.8 supprime ;
        # les codes ajoutés par la v2 (contraintes, Open-Meteo…) n'y sont pas.
        expected = v1("i18n.texte_avertissement", warning, lang)
        # Écart voulu à la v1 : le profil indisponible dit sa cause et quoi faire (20/11/2026).
        rewritten = isinstance(warning, dict) and warning["code"].startswith("profil_indisponible")
        if not expected.startswith("avertissement.") and not rewritten:
            assert warning_text(warning, lang) == expected
            compared += 1
    assert compared >= 10


def test_warnings_in_the_new_languages() -> None:
    postponed = WARNINGS[13]
    assert warning_text(postponed, "de") == (
        "Trockner auf Sonntag, 18. Oktober 2026 verschoben: 80 % durch Solarstrom gedeckt, "
        "gegenüber 20 % heute."
    )
    assert warning_text(postponed, "es").startswith("Secadora aplazado al domingo, 18 de octubre")
    assert "21:30" in warning_text(WARNINGS[1], "it")  # 24 heures, à la minute
    assert "2 h 20 min" in warning_text(WARNINGS[1], "nl")
    for lang in LANGUAGES:
        for warning in WARNINGS:
            assert not re.search(r"\{\w+\}", warning_text(warning, lang)), (lang, warning)


def test_a_count_or_a_list_of_hours_is_not_read_as_an_hour_of_the_day() -> None:
    """« heures » : un nombre d'heures (durée minimale) ou une liste (puissance dépassée).
    Pris pour une heure de la journée, il donnait « seules 3h h » et une erreur à l'affichage
    de la liste « 12, 13 » (constaté le 02/12/2026)."""
    short = {
        "code": "duree_minimale_non_tenue",
        "params": {"equipement": "Chauffe-eau", "heures": 3, "minimum": 4},
    }
    assert "seules 3 h de la durée minimale de 4 h" in warning_text(short, "fr")
    assert "only 3 h of the 4 h minimum runtime" in warning_text(short, "en")
    over = {"code": "puissance_souscrite_depassee", "params": {"kva": "6", "heures": "12, 13"}}
    phase = {"code": "phase_depassee", "params": {"phase": "2", "kva": "2", "heures": "12, 13"}}
    for lang in LANGUAGES:
        assert "12, 13" in warning_text(over, lang), lang
        assert "12, 13" in warning_text(phase, lang), lang
        assert "3 " in warning_text(short, lang), lang


def test_the_horizon_stops_are_written_out_in_every_language() -> None:
    """Un texte par cause, dans chaque langue ; seule la panne générique cite la raison."""
    for lang in LANGUAGES:
        texts = [warning_text(w, lang) for w in HORIZON_STOPS]
        assert len(set(texts)) == 3, lang
        for text in texts:
            assert not re.search(r"\{\w+\}", text) and "2026" in text, (lang, text)
        assert "NoPlanError" not in texts[0] and "KeyError" not in texts[1]
        assert "SoC inconnu" in texts[2]
    assert warning_text(HORIZON_STOPS[0], "fr").startswith("Pas de plan à partir du Vendredi 23")


def test_languages_and_numbers() -> None:
    assert language_of("de-DE") == "de" and language_of("xx") == "fr" and language_of(None) == "fr"
    assert number(1.5, "en", 2) == "1.50"
    assert [number(1.5, lang, 1) for lang in ("fr", "de", "nl", "es", "it")] == ["1,5"] * 5


def test_the_recommendation_in_every_language() -> None:
    state = as_stored(state_of(STATES[0]))
    texts = {lang: recommendation(state, lang) for lang in LANGUAGES}
    assert len(set(texts.values())) == len(LANGUAGES)
    assert len({title(lang) for lang in LANGUAGES}) == len(LANGUAGES)
    assert title("de") == "Energieplan des Tages"


def test_the_views_and_the_notifications_accept_every_language(tmp_path: Path) -> None:
    state = state_of(STATES[0])
    state["avertissements"] = [WARNINGS[13]]
    with TestClient(create_app(_settings(tmp_path))) as api:
        PlanStore(open_database(tmp_path / "data")).save(
            "today", date(2026, 10, 12), state, 1.0, False
        )
        notices = {
            lang: api.get(f"/api/views/today?lang={lang}").json()["notices"][0]["text"]
            for lang in LANGUAGES
        }
        settings = NotificationSettings(language="it").model_dump(mode="json")
        saved = api.put("/api/settings/notifications", json=settings)

    assert notices["de"].startswith("Trockner auf Sonntag")
    assert notices["nl"].startswith("Droger uitgesteld naar zondag")
    assert len(set(notices.values())) == len(LANGUAGES)
    assert saved.status_code == 200 and saved.json()["language"] == "it"


def test_the_impossible_data_warning_is_written_out_in_every_language() -> None:
    """Avertissement des données impossibles (lot 7.3) : dates en toutes lettres, heures et
    énergies à la façon de chaque langue, rien de technique."""
    found = ImpossibleData(
        day=date(2026, 10, 23),
        hour=20,
        consumption_kwh=10674.1,
        limit_kwh=11.5,
        device="Réseau",
        entity_id="sensor.grid_import",
        source_start=datetime(2026, 10, 16, 20, tzinfo=ZoneInfo("Europe/Paris")),
        source_kwh=64045.0,
        until=date(2026, 11, 27),
    )
    texts = {lang: warning_text(found.warning(), lang) for lang in LANGUAGES}

    assert texts["fr"] == (
        "Prévisions arrêtées avant le Vendredi 23 Octobre 2026 : la consommation prévue à 20h "
        "(10\u202f674 kWh) dépasse ce que votre maison peut tirer en une heure (11,5 kWh). Elle "
        "vient d'un saut du capteur « Réseau » (sensor.grid_import) le Vendredi 16 Octobre 2026 "
        "à 20h : 64\u202f045 kWh comptés en une heure, sans doute une coupure du capteur. Les "
        "prévisions de ce jour de la semaine resteront faussées jusqu'au Vendredi 27 Novembre 2026."
    )
    for lang, text in texts.items():
        assert "{" not in text and "NoPlanError" not in text and "None" not in text, lang
        assert "sensor.grid_import" in text and "64045" in re.sub(r"[.,\u202f]", "", text), lang
    bare = found.model_copy(update={"source_start": None})
    assert "Home Assistant" in warning_text(bare.warning(), "fr")


def test_a_missing_cycle_profile_says_why_and_what_to_do() -> None:
    """20/11/2026 : « Chauffe-Eau est en attente mais son profil est indisponible
    (status=insuffisant) : non placé. » ne disait ni la cause ni quoi faire."""
    warning = {
        "code": "profil_indisponible_attente",
        "params": {"equipement": "Chauffe-Eau", "status": "insuffisant"},
    }
    text = warning_text(warning, "fr")
    assert "3 cycles mesurés sur les 30 derniers jours" in text
    assert "Lancez-le vous-même" in text
    for lang in LANGUAGES:
        for status in ("absent", "insuffisant", "non_planifie"):
            found = warning_text({**warning, "params": {"equipement": "X", "status": status}}, lang)
            assert status not in found and "status" not in found, (lang, found)


def test_the_hours_of_a_warning_are_written_as_on_the_screen() -> None:
    """« 2 PM » et « 22h-7h » se lisaient en anglais à côté d'un écran en « 14:00 » (constaté
    le 02/12/2026) ; le français ne change pas."""
    from wattslot.languages import clock
    from wattslot.planning.warning_texts import hour

    assert hour(14, "fr") == "14h" and clock(680, "fr") == "11h20"
    assert clock(600, "fr") == "10h"
    for lang in LANGUAGES:
        if lang != "fr":
            assert hour(14, lang) == "14:00" and hour(24, lang) == "0:00", lang
            assert clock(600, lang) == "10:00" and clock(680, lang) == "11:20"
    warning = {
        "code": "contrainte_impossible",
        "params": {"equipement": "Chauffe-eau", "contraintes": "22h-7h, ≥15h"},
    }
    assert "(22h-7h, ≥15h)" in warning_text(warning, "fr")
    assert "(22:00-7:00, ≥15:00)" in warning_text(warning, "en")
    assert "(22:00-7:00, ≥15:00)" in warning_text(warning, "de")


def test_a_warning_catalog_never_opens_a_file_outside_the_list() -> None:
    assert catalog("../plan/en") == catalog("fr")
    assert catalog("en") != catalog("fr")


SOURCES = Path(__file__).parents[1] / "src" / "wattslot"


def test_the_server_writes_numbers_and_times_like_the_screens() -> None:
    """La même table est relue par l'interface (``plan/format.test.ts``)."""
    from wattslot import languages

    write: dict[str, Callable[[float, str, int], str]] = {
        "energy": languages.energy_text,
        "percent": lambda value, lang, _: languages.percent(value, lang),
        "clock": lambda value, lang, _: languages.clock(value, lang),
        "duration": lambda value, lang, _: languages.duration(int(value), lang),
    }
    table = Path(__file__).parents[2] / "frontend" / "src" / "i18n" / "numbers.json"
    for lang, kind, value, digits, text in json.loads(table.read_text(encoding="utf-8")):
        assert write[kind](value, lang, digits) == text, (lang, kind, value)


def test_the_percent_sign_follows_the_language() -> None:
    """« 92 % » et « 92% » se lisaient dans la même langue."""
    for lang in LANGUAGES:
        for folder in ("planning/locales", "planning/locales/warnings"):
            text = (SOURCES / folder / f"{lang}.json").read_text(encoding="utf-8")
            wrong = r"[0-9}]\s%" if lang in ("en", "nl", "it") else r"[0-9}]%"
            assert re.findall(wrong, text) == [], (lang, folder)


def test_a_span_ending_at_midnight_ends_at_24() -> None:
    """« 22h-0h » dans le texte du plan, à côté d'une frise finie par « 24h » (30/12/2026)."""
    assert [end_clock(at, "fr") for at in (1320, 1439.8, 1440, 1455)] == [
        "22h",
        "24h",
        "24h",
        "0h15",
    ]
    assert end_clock(1440, "en") == "24:00"
    assert clock(1440, "fr") == "0h"
