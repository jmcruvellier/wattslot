"""Chiffres joints aux questions : les mêmes que les écrans, quel que soit le modèle."""

import asyncio
import dataclasses
import json
from collections.abc import AsyncIterator, Callable, Iterator
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from tests.test_health import _settings
from wattslot import configuration, home_model, house_history
from wattslot.aggregation import HOUR, Aggregate
from wattslot.assistant.answer import in_sentence, plain_question
from wattslot.assistant.chat import ChatMessage, ChatReply
from wattslot.assistant.context import ScreenContext
from wattslot.assistant.facts import About, Asked, _share, asked, facts, said
from wattslot.assistant.open_webui import HistoryLine, OpenWebUISetting
from wattslot.assistant.outlook import Outlook
from wattslot.assistant.tools import get_energy, get_statistics, share_text
from wattslot.assistant.words import NATURES, WORDS
from wattslot.configuration import Configuration
from wattslot.detection import DeviceKind, Nature, Role
from wattslot.home_assistant import ConnectionState
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.languages import LANGUAGES
from wattslot.main import create_app
from wattslot.planning.warning_texts import catalog as date_catalog
from wattslot.tariff import ColorPrices, PriceBand, Tariff, TariffKind

PARIS = ZoneInfo("Europe/Paris")
ROLES = {
    "grid": (Role.ENERGY_IMPORTED, DeviceKind.GRID, "Réseau"),
    "heater": (Role.ENERGY_CONSUMED, DeviceKind.WATER_HEATER, "Ballon cellier"),
    "dryer": (Role.ENERGY_CONSUMED, DeviceKind.DRYER, "Sèche-linge"),
}
DEVICES = [
    HomeDevice(
        key=key,
        kind=kind,
        name=name,
        sensors=[HomeSensor(entity_id=f"sensor.{key}", role=role)],
    )
    for key, (role, kind, name) in ROLES.items()
]
TODAY = date(2026, 12, 27)
CLOCK = SimpleNamespace(raw=SimpleNamespace(zone=PARIS))


class Meters:
    """Compteurs à l'heure : 1 kWh acheté chaque heure, 0,5 kWh au ballon de 2 h à 4 h."""

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        if period != HOUR:
            return []
        found = []
        moment = start.astimezone(UTC)
        while moment < min(end, datetime.now(UTC)):
            hour = moment.astimezone(PARIS).hour
            kwh = {
                "sensor.grid": 1.0,
                "sensor.heater": 0.5 if hour in (10, 11) else 0.0,
                "sensor.tv1": 0.125 if hour == 20 else 0.0,
                "sensor.tv2": 0.25 if hour == 20 else 0.0,
            }.get(entity_id)
            if kwh is not None:
                found.append(
                    Aggregate(entity_id=entity_id, period=HOUR, start=moment, energy_kwh=kwh)
                )
            moment += timedelta(hours=1)
        return found

    def hour_energy(self, entity_id: str, start: datetime, end: datetime) -> dict[datetime, float]:
        return {a.start: a.energy_kwh or 0.0 for a in self.read(entity_id, HOUR, start, end)}

    def status(self) -> Any:
        now = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
        return SimpleNamespace(complete_until={HOUR: now})


def _cycle(day: date, minutes: int = 120, kwh: float = 1.0) -> dict[str, Any]:
    start = datetime.combine(day, time(10), PARIS)
    return {
        "start": start.isoformat(),
        "end": (start + timedelta(minutes=minutes)).isoformat(),
        "energy_kwh": kwh,
        "from_counter": True,
        "shape": [],
    }


def _month(back: int, zone: tzinfo = UTC) -> tuple[date, date]:
    """La maison des tests est en UTC, faute de Home Assistant : à minuit et demi à Paris, un 1er
    du mois, elle est encore au mois d'avant."""
    first = datetime.now(zone).date().replace(day=1)
    for _ in range(back):
        first = house_history.previous_month(first)
    return first, house_history.month_end(first)


@pytest.fixture
def state(api: TestClient) -> Any:
    return api.app.state  # type: ignore[attr-defined]


@pytest.fixture
def api(tmp_path: Path) -> Iterator[TestClient]:
    """Mois dernier connu à partir du 17 (un cycle un jour sur deux), le précédent en entier."""
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        home_model.save(app.state.graph, HomeModel(devices=DEVICES))
        configuration.save(
            app.state.graph,
            Configuration(tariff=Tariff(kind=TariffKind.SINGLE, base_eur_kwh=0.2)),
        )
        app.state.aggregator = Meters()
        rows = []
        first, last = _month(2)
        for k in range((last - first).days + 1):
            day = first + timedelta(days=k)
            rows.append(("heater", day.isoformat(), [_cycle(day)] if k % 3 == 0 else []))
        first, last = _month(1)
        for k in range(16, (last - first).days + 1):
            day = first + timedelta(days=k)
            rows.append(("heater", day.isoformat(), [_cycle(day, 130)] if k % 2 == 0 else []))
        with app.state.database:
            app.state.database.executemany(
                "INSERT INTO appliance_days VALUES (?, ?, 'raw', ?)",
                [(key, day, json.dumps(cycles)) for key, day, cycles in rows],
            )
        yield client
        app.state.aggregator = None


def _facts(state: Any, text: str, *before: str, screen: ScreenContext | None = None) -> str:
    lines = [HistoryLine(role="user", content=line) for line in before]
    found = asyncio.run(facts(state, text, lines, screen, "fr"))
    return found.text if found else ""


def test_the_month_asked_after_another_keeps_the_appliance_and_says_what_is_missing(
    state: Any,
) -> None:
    """27/12/2026 : « Et le mois dernier ? » a reçu 14 pour un mois connu du 17 au 30."""
    first, last = _month(1)
    house = asyncio.run(house_history.house_of(state))
    screen = house_history.period_report(state, house, "month", first, datetime.now(UTC))
    shown = next(d for d in screen.devices if d.key == "heater")
    assert shown.cycles is not None and shown.cycles_since == first + timedelta(days=16)

    text = _facts(state, "Et le mois dernier ?", "Combien de cycles du chauffe-eau ce mois-ci ?")

    assert "Ballon cellier" in text and "Sèche-linge" not in text
    assert f"cycles terminés : {shown.cycles}, mais {last.day - 16} jours connus" in text
    assert "cycle moyen" not in text  # son « sur 7 cycles mesurés » passait pour le total
    mean = _facts(state, "Quelle est la durée moyenne d'un cycle du chauffe-eau le mois dernier ?")
    assert "cycle moyen : 2h10 et 1,00\u00a0kWh" in mean
    # L'outil, pour un assistant vocal qui ne passe pas par le volet : le même compte.
    tool = asyncio.run(get_statistics(state, "last_month"))
    assert tool["cycles"]["Ballon cellier"].startswith(f"{shown.cycles}, mais ")
    assert tool["cycles"].get("Sèche-linge", "inconnu").startswith("inconnu")


def test_a_whole_month_gives_the_figures_of_its_report(state: Any) -> None:
    first, _ = _month(2)
    house = asyncio.run(house_history.house_of(state))
    screen = house_history.period_report(state, house, "month", first, datetime.now(UTC))
    shown = next(d for d in screen.devices if d.key == "heater")
    tool = asyncio.run(get_statistics(state, f"{first:%Y-%m}"))
    assert tool["cycles"]["Ballon cellier"] == shown.cycles
    assert "incomplete" not in tool and "cycles_until" not in tool
    bought = f"{screen.balance.import_kwh:.2f}".replace(".", ",")
    assert tool["measured"]["bought_from_grid_kwh"] == f"{bought}\u00a0kWh"

    text = _facts(state, f"Combien a coûté le chauffe-eau en {first:%Y-%m} ?")
    assert shown.energy_kwh is not None and shown.cost_eur is not None
    assert f"{shown.cost_eur:.2f}".replace(".", ",") in text
    # Rien que ce qui est demandé, et le mois nommé d'un mot.
    assert "énergie mesurée" not in text and "cycles terminés" not in text
    month = date_catalog("fr")["date"][f"mois_{first.month}"].lower()
    assert f", {month} {first.year}, " in text
    text = _facts(state, f"Combien a consommé le chauffe-eau en {first:%Y-%m} ?")
    assert f"énergie mesurée {shown.energy_kwh:.2f}".replace(".", ",") in text


def test_the_cost_of_the_house_says_its_subscription(state: Any) -> None:
    """« 0,90 kWh acheté, cela coûte 0,76 € » : le coût comprend l'abonnement (28/12/2026)."""
    first, _ = _month(2)
    question = f"Combien m'a coûté l'électricité en {first:%Y-%m} ?"
    assert "abonnement" not in _facts(state, question)
    assert "abonnement" not in asyncio.run(get_statistics(state, f"{first:%Y-%m}"))["cost"]
    tariff = Tariff(kind=TariffKind.SINGLE, base_eur_kwh=0.2, subscription_eur_month=15.5)
    configuration.save(state.graph, Configuration(tariff=tariff))
    said = "(dont abonnement 15,50\u00a0€)"
    assert said in _facts(state, question)
    assert said in asyncio.run(get_statistics(state, f"{first:%Y-%m}"))["cost"]


class Sunny(Meters):
    """0,5 kWh de soleil chaque heure, consommé sur place : le réseau couvre les deux tiers."""

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        if entity_id != "sensor.solar":
            return super().read(entity_id, period, start, end)
        return [
            a.model_copy(update={"entity_id": entity_id, "energy_kwh": 0.5})
            for a in super().read("sensor.grid", period, start, end)
        ]


SHARE = "Quelle part ai-je achetée au réseau en {month} ?"


def test_the_share_of_the_grid_is_the_one_of_the_screen(state: Any) -> None:
    """« 310,13 kWh » à « Quelle part ai-je achetée au réseau ? » (8100, 02/01/2027)."""
    panels = HomeDevice(
        key="solar",
        kind=DeviceKind.SOLAR,
        name="Panneaux",
        sensors=[HomeSensor(entity_id="sensor.solar", role=Role.ENERGY_PRODUCED)],
    )
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, panels]))
    state.aggregator = Sunny()
    first, _ = _month(2)
    house = asyncio.run(house_history.house_of(state))
    screen = house_history.period_report(state, house, "month", first, datetime.now(UTC)).balance
    assert screen.autonomy_percent == 33.3
    short = "e réseau a couvert 67\u00a0% de la consommation de la maison"
    said = f"{short} (autonomie 33\u00a0%)"

    def ask(text: str, subject: Any = None) -> Any:
        return asyncio.run(facts(state, text, [], None, "fr", subject))

    found = ask(SHARE.format(month=f"{first:%Y-%m}"))
    assert found.answer is not None and said in found.answer and "Acheté au réseau" in found.answer
    # La question que propose l'écran Bilan, sans date : le mois affiché.
    month = ScreenContext(screen="period", day=first, period="month")
    offered = SHARE.removesuffix(" en {month} ?") + " ?"
    shown = asyncio.run(facts(state, offered, [], month, "fr"))
    assert shown is not None and shown.answer == found.answer
    # « Et le mois dernier ? » demande encore la part ; un achat seul reste en kWh.
    after = ask("Et le mois dernier ?", found.about)
    assert after.answer is not None and said in after.answer
    bought = ask(f"Combien ai-je acheté au réseau en {first:%Y-%m} ?")
    assert bought.answer is not None and "%" not in bought.answer
    # Une autre part, ou une question ouverte : au modèle, avec les chiffres.
    for text in ("Quelle part de ma production ai-je consommée", "Quelle part vient du réseau"):
        open_ = ask(f"{text} en {first:%Y-%m} ?")
        assert open_ is not None and open_.answer is None and short in open_.text, text
        assert "autonomie" not in open_.text, text
    # Une part de production, puis « Et le mois dernier ? » : pas celle du réseau.
    after = ask("Et le mois dernier ?", ask("Quelle part de ma production ai-je consommée ?").about)
    assert after.answer is not None and "couvert" not in after.answer
    now = ask("Quelle est la part du réseau en ce moment ?")
    assert now is None or now.answer is None
    # Celle d'un appareil n'est pas calculée : aucune réponse toute faite.
    device = ask(f"Quelle part a consommé le chauffe-eau en {first:%Y-%m} ?")
    assert device is None or device.answer is None
    # Les outils, pour un assistant vocal : un mois, puis un jour.
    for tool in (get_statistics(state, f"{first:%Y-%m}"), get_energy(state, first.isoformat())):
        assert asyncio.run(tool)["consumption_share"] == f"l{short}"


def test_a_home_without_panels_buys_everything(state: Any) -> None:
    first, _ = _month(2)
    found = asyncio.run(facts(state, SHARE.format(month=f"{first:%Y-%m}"), [], None, "fr"))
    assert found is not None and found.answer is not None
    assert "couvert 100\u00a0%" in found.answer
    assert "consumption_share" not in asyncio.run(get_statistics(state, f"{first:%Y-%m}"))


def test_the_share_leaves_the_battery_charge_apart() -> None:
    """Décembre 2026 : 33 % d'autonomie à l'écran, et non 32 % d'après l'achat seul."""
    balance = house_history.Balance(
        consumption_kwh=456.29, import_kwh=310.13, autonomy_percent=32.5, grid_charge_kwh=7.3
    )
    assert _share(balance, False, "fr") == [
        "le réseau a couvert 67\u00a0% de la consommation de la maison (autonomie 33\u00a0%)",
        "acheté au réseau 310,13\u00a0kWh, dont 7,30\u00a0kWh pour recharger la batterie",
    ]
    unknown = balance.model_copy(update={"autonomy_percent": None})
    assert "inconnue" in _share(unknown, False, "fr")[0]
    assert _share(house_history.Balance(), True, "fr") == [
        "aucune mesure gardée pour cette période"
    ]


@pytest.mark.parametrize(
    ("own", "grid", "autonomy"),
    [
        (0.0, "100", "0"),
        (0.4, "> 99", "< 1"),
        (12.5, "87", "13"),
        (99.6, "< 1", "> 99"),
        (100.0, "0", "100"),
    ],
)
def test_a_share_is_rounded_as_on_the_screen(own: float, grid: str, autonomy: str) -> None:
    balance = house_history.Balance(autonomy_percent=own)
    said = share_text(balance, "fr", with_own=True)
    assert said is not None
    assert f"couvert {grid}\u00a0%" in said and f"autonomie {autonomy}\u00a0%" in said
    # Au modèle, le réseau seul.
    assert share_text(balance, "fr") == said.split(" (autonomie")[0]


@pytest.mark.parametrize("lang", LANGUAGES)
def test_the_share_the_report_offers_needs_no_model(lang: Any) -> None:
    texts = json.loads((CATALOGS / f"{lang}.json").read_text(encoding="utf-8"))["next"]["ask"]
    question = texts["questions"]["period"]["three"]
    found = asked(CLOCK, question, [], None, DEVICES, TODAY, lang)
    assert found is not None and "share" in found.topics and not found.devices
    assert plain_question(question, [d.name for d in DEVICES], lang, False, False)


def test_a_percentage_of_something_else_is_not_the_grid(state: Any) -> None:
    cases: tuple[tuple[Any, str], ...] = (
        ("fr", "Quel est le pourcentage de la batterie ?"),
        ("fr", "Quel pourcentage de la batterie vient du réseau ?"),
        ("fr", "Quel pourcentage de ma consommation ?"),
        ("en", "What is the battery percentage?"),
        ("de", "Wie hoch ist der Anteil der Batterie?"),
        ("es", "¿Cuál es el porcentaje de la batería?"),
        ("it", "Qual è la percentuale della batteria?"),
        ("nl", "Wat is het percentage van de batterij?"),
    )
    for lang, text in cases:
        found = said(state, text, DEVICES, TODAY, lang)
        assert found.share and "share" not in found.topics, text
        answer = asyncio.run(facts(state, text, [], None, lang))
        assert answer is None or answer.answer is None, text


def test_a_day_gives_the_figures_of_its_report(state: Any) -> None:
    day = datetime.now(PARIS).date() - timedelta(days=1)
    house = asyncio.run(house_history.house_of(state))
    report = house_history.day_report(state, house, day, None, datetime.now(UTC))
    tool = asyncio.run(get_energy(state, day.isoformat()))
    assert report.balance.import_kwh is not None
    assert tool["measured"]["bought_from_grid_kwh"] == (
        f"{report.balance.import_kwh:.2f}\u00a0kWh".replace(".", ",")
    )


class Linked(Meters):
    """Le sèche-linge compte la moitié du ballon, aux mêmes heures."""

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        if entity_id != "sensor.dryer":
            return super().read(entity_id, period, start, end)
        return [
            a.model_copy(update={"entity_id": entity_id, "energy_kwh": (a.energy_kwh or 0.0) / 2})
            for a in super().read("sensor.heater", period, start, end)
        ]


def _base_w(start: datetime, end: datetime) -> int:
    """Fond moyen de ``Linked`` : 1 kWh chaque heure, moins le ballon."""
    hours = [start + timedelta(hours=n) for n in range((end - start) // timedelta(hours=1))]
    heated = sum(hour.astimezone(PARIS).hour in (10, 11) for hour in hours)
    return round(1000 * (len(hours) - heated / 2) / len(hours))


def test_a_device_behind_another_is_counted_once_everywhere(
    state: Any, api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La hiérarchie de HA, du tableau Énergie jusqu'aux bilans, à la liste et à l'assistant."""
    state.aggregator = Linked()
    # Maison suivie depuis deux mois : au début d'un mois, ses seuls jours ne suffisent pas.
    monkeypatch.setattr(house_history, "first_month", lambda state: _month(2)[0])
    # Hier pour la maison, en UTC sans HA : le jour de Paris n'y est pas fini entre minuit et 1 h.
    zone = asyncio.run(house_history.house_of(state)).zone
    day = datetime.now(zone).date() - timedelta(days=1)
    url = f"/api/history/day/{day}"
    apart = api.get(url).json()
    assert "whole_home_not_measured" not in asyncio.run(get_energy(state, day.isoformat()))

    link = {"stat_consumption": "sensor.dryer", "included_in_stat": "sensor.heater"}
    state.home_assistant = SimpleNamespace(energy_preferences={"device_consumption": [link]})
    once = api.get(url).json()
    state.home_assistant = None  # HA absent : le dernier lien connu reste
    assert api.get(url).json()["unmeasured"] == once["unmeasured"]

    dryer = next(d for d in once["devices"] if d["key"] == "dryer")
    assert (dryer["parent"], dryer["outside"]["energy_kwh"]) == ("heater", None)
    more = once["unmeasured"]["energy_kwh"] - apart["unmeasured"]["energy_kwh"]
    assert more == pytest.approx(dryer["energy_kwh"]) and more > 0
    assert once["balance"] == apart["balance"]
    hour = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    month = api.get(f"/api/history/period/month?start={day.replace(day=1)}")
    assert month.status_code == 200
    # La répartition redonne la consommation non attribuée, sans changer ni total ni coût.
    # Le mois en cours compte la matinée d'aujourd'hui : son fond moyen dépend de l'heure.
    midnight = datetime.combine(day, time(), zone)
    opening = midnight.replace(day=1)
    closing = datetime.combine(house_history.month_end(day) + timedelta(days=1), time(), zone)
    for report, mean_w in (
        (once, _base_w(midnight, midnight + timedelta(days=1))),
        (month.json(), _base_w(opening, min(hour, closing))),
    ):
        split = report["unmeasured"]["split"]
        assert sum(part["energy_kwh"] for part in split["parts"]) == pytest.approx(
            report["unmeasured"]["energy_kwh"], abs=0.01
        )
        assert next(p for p in split["parts"] if p["kind"] == "base")["mean_w"] == mean_w
    assert {d["key"]: d["parent"] for d in month.json()["devices"]}["dryer"] == "heater"
    listed = {d["key"]: d for d in api.get("/api/history/devices").json()}
    assert (listed["dryer"]["parent"], listed["heater"]["parent"]) == ("heater", None)

    said = "déjà comptée dans l'énergie de Ballon cellier"
    tool = asyncio.run(get_energy(state, day.isoformat()))
    devices = tool["measured"]["devices"]
    both = f"Ballon cellier et Sèche-linge ensemble : {2 * dryer['energy_kwh']:.2f}\u00a0kWh"
    both = both.replace(".", ",")
    half = f"{dryer['energy_kwh']:.2f}\u00a0kWh".replace(".", ",")
    assert devices["Sèche-linge"] == f"{half} ; {said} ; {both}"
    total = f"{2 * dryer['energy_kwh']:.2f}\u00a0kWh".replace(".", ",")
    assert tool["all_tracked_devices"] == total
    assert devices["Ballon cellier"] == f"{total} ; Sèche-linge déjà compris dedans"
    inside = tool["not_detailed_by_its_devices"]
    assert inside["Ballon cellier"].startswith(f"{half} de la consommation de Ballon cellier")
    asked = "Combien ont consommé le ballon cellier et le sèche-linge ensemble hier ?"
    assert both in _facts(state, asked)
    assert both not in _facts(state, "Combien a consommé le sèche-linge hier ?")
    rest = f"{once['unmeasured']['energy_kwh']:.2f}\u00a0kWh".replace(".", ",")
    assert tool["whole_home_not_measured"].startswith(f"{rest} pour toute la maison, en dehors")
    asked = _facts(state, "Quelle consommation n'est mesurée par aucun appareil hier ?")
    assert f"dont {rest} de consommation non attribuée, qu'aucun appareil suivi ne mesure" in asked
    # Le total seul, demandé simplement, reste une phrase simple.
    assert "aucun appareil suivi" not in _facts(state, "Combien la maison a consommé hier ?")
    assert said in _facts(state, "Combien a consommé le sèche-linge hier ?")
    assert said not in _facts(state, "Combien a consommé le ballon cellier hier ?")


def test_the_split_does_not_wait_for_the_first_aggregation(state: Any) -> None:
    """Redémarrage : l'agrégation n'a encore rien annoncé, le mois en cours a pourtant ses heures.
    Il était vu vide, et la répartition des derniers jours disparaissait (30/12/2026)."""

    class Starting(Linked):
        def status(self) -> Any:
            return SimpleNamespace(complete_until={})

    now = datetime.now(UTC)
    first = now.astimezone(PARIS).date().replace(day=1)
    found = []
    for aggregator in (Linked(), Starting()):
        state.aggregator = aggregator
        house = asyncio.run(house_history.house_of(state))
        found.append(house_history._month_rests(state, house, first, now))
    assert found[0] == found[1]


def test_a_stuck_counter_is_not_said_to_have_used_nothing(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    day = datetime.now(PARIS).date() - timedelta(days=1)
    stopped = day - timedelta(days=60)

    class Stuck(Linked):
        def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Any]:
            found = super().read(entity_id, period, start, end)
            if entity_id != "sensor.dryer":
                return found
            return [
                a
                if a.start.astimezone(PARIS).date() <= stopped
                else a.model_copy(update={"energy_kwh": 0.0})
                for a in found
            ]

    state.aggregator = Stuck()
    monkeypatch.setattr(configuration, "keys_with", lambda *_: [])  # suivi seulement
    tool = asyncio.run(get_energy(state, day.isoformat()))
    said = tool["measured"]["devices"]["Sèche-linge"]
    assert said.startswith("énergie inconnue") and "compteur inchangé depuis le " in said
    assert "0,00" not in said
    text = _facts(state, "Combien a consommé le sèche-linge hier ?")
    assert "énergie inconnue" in text and "compteur inchangé" in text and "0,00" not in text


def test_which_appliance_used_the_most(state: Any) -> None:
    text = _facts(state, "Quel appareil a consommé le plus le mois dernier ?")
    assert "Ballon cellier : " in text and "la maison : " in text


def test_an_unknown_month_is_not_zero(state: Any) -> None:
    text = _facts(state, "Combien de cycles du sèche-linge le mois dernier ?")
    assert "inconnu sur cette période" in text
    assert "énergie inconnue" in _facts(state, "Combien a coûté le sèche-linge le mois dernier ?")


def test_what_the_tools_answer_better_is_left_to_them(state: Any) -> None:
    for text in (
        "Pourquoi le chauffe-eau tourne la nuit ?",
        "Quand lancer le sèche-linge ?",
        "Combien va consommer la maison demain ?",
        "Quel temps fait-il ?",
        "Bonjour",
    ):
        assert _facts(state, text) == "", text


HEATER_MONTH = Asked(("heater",), (date(2026, 12, 1), TODAY), frozenset({"cycles"}))


@pytest.mark.parametrize(
    ("lang", "first", "then"),
    [
        ("fr", "Combien de cycles du chauffe-eau ce mois-ci ?", "Et le mois dernier ?"),
        ("en", "How many cycles of the water heater this month?", "And last month?"),
        ("de", "Wie viele Zyklen vom Boiler diesen Monat?", "Und letzten Monat?"),
        ("es", "¿Cuántos ciclos del termo este mes?", "¿Y el mes pasado?"),
        ("it", "Quanti cicli dello scaldabagno questo mese?", "E il mese scorso?"),
        ("nl", "Hoeveel cycli van de boiler deze maand?", "En vorige maand?"),
    ],
)
def test_a_follow_up_in_every_language(
    lang: Any, first: str, then: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Clock(datetime):
        @classmethod
        def now(cls, tz: Any = None) -> "Clock":
            return cls(2026, 12, 27, 23, 21, tzinfo=tz)

    monkeypatch.setattr("wattslot.assistant.tools.datetime", Clock)
    assert asked(CLOCK, first, [], None, DEVICES, TODAY, lang) == HEATER_MONTH
    line = HistoryLine(role="user", content=first)
    november = (date(2026, 11, 1), date(2026, 11, 30))
    assert asked(CLOCK, then, [line], None, DEVICES, TODAY, lang) == Asked(
        ("heater",), november, frozenset({"cycles"})
    )


def test_the_screen_gives_what_the_question_leaves_out() -> None:
    def ask(text: str, *before: str, screen: ScreenContext | None = None) -> Asked | None:
        lines = [HistoryLine(role="user", content=line) for line in before]
        return asked(CLOCK, text, lines, screen, DEVICES, TODAY, "fr")

    dryer = ScreenContext(screen="device", device="dryer")
    october = ScreenContext(screen="period", period="month", day=date(2026, 10, 1))
    whole_october = (date(2026, 10, 1), date(2026, 10, 31))
    # La fiche ouverte l'emporte, sauf sur un renvoi à ce qui vient d'être dit.
    found = ask("Combien de cycles ?", screen=dryer)
    assert found and found.devices == ("dryer",)
    found = ask(
        "Combien ces cycles m'ont-ils coûté ?", "Cycles du chauffe-eau hier ?", screen=dryer
    )
    assert found and found.devices == ("heater",) and found.span == (date(2026, 12, 26),) * 2
    found = ask("Combien a consommé le chauffe-eau ?", screen=october)
    assert found and found.span == whole_october
    # Les suites que la page propose se comprennent aussi.
    for text in (
        "Quelle est la durée moyenne d'un cycle ?",
        "Combien ces cycles m'ont-ils coûté ?",
        "Quelle est sa consommation ?",
    ):
        found = ask(text, "Combien de cycles du chauffe-eau en octobre ?")
        assert found and (found.devices, found.span) == (("heater",), whole_october), text
    # « La maison » n'est pas l'appareil d'avant.
    found = ask("Et la maison, combien a-t-elle consommé ?", "Cycles du chauffe-eau hier ?")
    assert found and found.devices == ()
    assert ask("Combien j'achète au réseau en ce moment ?") == Asked(now=True)


def _about(span: tuple[date, date]) -> About:
    return About(topics=["energy"], first=span[0], last=span[1])


def test_the_month_before_is_the_one_before_what_is_talked_about() -> None:
    """« Et le mois d'avant ? » après décembre redonnait décembre (8101, 02/01/2027)."""
    today = date(2027, 1, 2)

    def span(text: str, *before: str, screen: Any = None, about: Any = None) -> Any:
        lines = [HistoryLine(role="user", content=line) for line in before]
        found = asked(CLOCK, text, lines, screen, DEVICES, today, "fr", about)
        return found and found.span

    def month(year: int, number: int) -> tuple[date, date]:
        return house_history.span_of("month", date(year, number, 1))

    december = ScreenContext(screen="period", period="month", day=date(2026, 12, 1))
    first = "Combien ai-je acheté au réseau ?"
    for text in ("Et le mois d'avant ?", "Et le mois précédent ?", "Et le mois avant ?"):
        assert span(text, first, screen=december, about=_about(month(2026, 12))) == month(2026, 11)
    # La réponse d'avant l'emporte sur l'écran, et les suites s'enchaînent, même sans elle.
    after = _about(month(2026, 11))
    assert span("Et le mois d'avant ?", screen=december, about=after) == month(2026, 10)
    talk = (f"{first[:-2]} en décembre 2026 ?", "Et le mois d'avant ?")
    assert span("Et le mois d'avant ?", *talk) == month(2026, 10)
    assert span("Le mois d'avant ?", talk[0], "Le mois d'avant ?") == month(2026, 10)
    assert span("Et le mois d'avant ?", about=_about(month(2026, 1))) == month(2025, 12)
    # Un jour a son mois ; une année ou une semaine à cheval n'en a pas un seul.
    day = (date(2026, 11, 20),) * 2
    assert span("Et le mois d'avant ?", about=_about(day)) == month(2026, 10)
    for base in (
        (date(2026, 1, 1), date(2026, 12, 31)),
        (date(2026, 11, 30), date(2026, 12, 6)),
    ):
        assert span("Et le mois d'avant ?", about=_about(base)) == month(2026, 12)
    # Sans rien avant, l'écran, puis aujourd'hui.
    asked_whole = "Combien ai-je acheté le mois précédent ?"
    assert span(asked_whole, screen=december) == month(2026, 11)
    assert span(asked_whole) == month(2026, 12)
    # « Le mois dernier » se compte toujours depuis aujourd'hui.
    assert span("Et le mois dernier ?", about=_about(month(2026, 11))) == month(2026, 12)
    # Semaines à cheval sur le Nouvel An, et années.
    week = (date(2026, 12, 28), date(2027, 1, 3))
    assert span("Et la semaine d'avant ?", about=_about(week)) == (
        date(2026, 12, 21),
        date(2026, 12, 27),
    )
    year = (date(2026, 1, 1), date(2026, 12, 31))
    assert span("Et l'année d'avant ?", about=_about(year)) == (
        date(2025, 1, 1),
        date(2025, 12, 31),
    )


@pytest.mark.parametrize(
    ("lang", "before", "last"),
    [
        ("fr", "Et {} ?", ["l'an précédent", "la semaine précédente", "le mois d'avant"]),
        ("en", "And {}?", ["the year before", "the previous week", "the month before that"]),
        ("de", "Und {}?", ["im Jahr davor", "in der vorherigen Woche", "im Vormonat"]),
        ("es", "¿Y {}?", ["el año anterior", "la semana de antes", "el mes anterior"]),
        ("it", "E {}?", ["l'anno prima", "la settimana precedente", "il mese prima"]),
        ("nl", "En {}?", ["het voorgaande jaar", "de week ervoor", "de maand daarvoor"]),
    ],
)
def test_before_in_every_language(lang: Any, before: str, last: list[str]) -> None:
    bases = (
        (date(2025, 1, 1), date(2025, 12, 31)),
        (date(2025, 6, 11), date(2025, 6, 11)),
        (date(2025, 6, 1), date(2025, 6, 30)),
    )
    wanted = (
        (date(2024, 1, 1), date(2024, 12, 31)),
        (date(2025, 6, 2), date(2025, 6, 8)),
        (date(2025, 5, 1), date(2025, 5, 31)),
    )
    for words, base, span in zip(last, bases, wanted, strict=True):
        text = before.format(words)
        found = asked(CLOCK, text, [], None, DEVICES, TODAY, lang, _about(base))
        assert found is not None and found.span == span, text
        assert plain_question(text, [], lang, True, False), text


def test_the_month_before_last_is_another_question() -> None:
    assert said(CLOCK, "And the month before last?", DEVICES, TODAY, "en").back is None
    assert said(CLOCK, "And last month?", DEVICES, TODAY, "en").back is None


def test_the_report_of_a_week_is_a_week() -> None:
    week = ScreenContext(screen="period", period="week", day=date(2026, 12, 7))
    found = asked(CLOCK, "Combien ai-je acheté ?", [], week, DEVICES, TODAY, "fr")
    assert found is not None and found.span == (date(2026, 12, 7), date(2026, 12, 13))


def test_dates_written_in_a_question() -> None:
    def span(text: str, lang: Any = "fr") -> Any:
        return said(CLOCK, text, DEVICES, TODAY, lang).span

    assert span("le sèche-linge du 3 octobre") == (date(2026, 10, 3),) * 2
    assert span("le 1er janvier 2026") == (date(2026, 1, 1),) * 2
    assert span("le 30 décembre") == (date(2025, 12, 30),) * 2  # pas encore passé cette année
    assert span("en octobre") == (date(2026, 10, 1), date(2026, 10, 31))
    assert span("2026-10-03") == (date(2026, 10, 3),) * 2
    assert span("October 3", "en") == (date(2026, 10, 3),) * 2
    assert span("may I ask how much", "en") is None
    assert span("avant-hier") == (date(2026, 12, 25),) * 2
    assert span("Verbrauch vom Trockner hier", "de") is None


def test_every_language_has_its_words() -> None:
    assert set(WORDS) == set(LANGUAGES)
    for lang in LANGUAGES:
        assert set(WORDS[lang].periods) == set(WORDS["fr"].periods)
        assert set(WORDS[lang].topics) == set(WORDS["fr"].topics)
        assert date_catalog(lang)["date"]["mois_12"]


def test_the_question_leaves_with_its_figures_for_any_provider(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Un agent de Home Assistant ne reçoit qu'un texte : les chiffres y précèdent la question,
    même quand l'écran lui a déjà été dit."""
    sent: list[tuple[str, str | None]] = []

    async def send(_: Any, message: ChatMessage, context: str | None = None) -> ChatReply:
        sent.append((message.text, context))
        return ChatReply(text="Oui")

    async def stream(
        setting: Any, model: str, system: str, history: Any, text: str, *_: Any
    ) -> AsyncIterator[dict[str, Any]]:
        sent.append((text, system))
        yield {"type": "delta", "text": "Oui"}

    monkeypatch.setattr("wattslot.main.assistant_chat.send", send)
    monkeypatch.setattr("wattslot.main.open_webui.stream", stream)
    connected = SimpleNamespace(status=SimpleNamespace(state=ConnectionState.CONNECTED))
    monkeypatch.setattr(api.app.state, "home_assistant", connected)  # type: ignore[attr-defined]
    monkeypatch.setattr(
        "wattslot.main.open_webui.load",
        lambda _: OpenWebUISetting(url="http://192.0.2.1", api_key="x"),
    )
    body = {
        "text": "Et le mois dernier, c'était normal ?",
        "history": [{"role": "user", "content": "Combien de cycles du chauffe-eau ce mois-ci ?"}],
        "context": {"screen": "settings"},
        "context_known": True,
    }
    for agent in ("conversation.x", "open_webui:x"):
        answer = api.post("/api/assistant/chat/stream", json={**body, "agent_id": agent})
        assert answer.status_code == 200
        first = json.loads(answer.text.splitlines()[0])
        assert first["type"] == "about" and first["devices"] == ["heater"] and first["cycles"]
    (home, context), (webui, system) = sent
    assert home == webui and context is None and system is not None
    assert home.startswith("Chiffres de WattSlot") and "Ballon cellier : cycles" in home
    assert "\n\nEt le mois dernier, c'était normal ? (" in home
    api.post("/api/assistant/chat/stream", json={**body, "text": "Bonjour", "history": []})
    assert sent[-1][0] == "Bonjour"


def test_past_answers_are_kept_only_to_compare(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """28/12/2026 : « octobre : 18 cycles », recopié d'une réponse d'avant malgré « au moins
    12 » joint à la question."""
    sent: list[int] = []

    async def stream(
        setting: Any, model: str, system: str, history: Any, text: str, *_: Any
    ) -> AsyncIterator[dict[str, Any]]:
        sent.append(len(history))
        yield {"type": "delta", "text": "Oui"}

    monkeypatch.setattr("wattslot.main.open_webui.stream", stream)
    monkeypatch.setattr(
        "wattslot.main.open_webui.load",
        lambda _: OpenWebUISetting(url="http://192.0.2.1", api_key="x"),
    )
    before = [
        {"role": "user", "content": "Combien de cycles du chauffe-eau ce mois-ci ?"},
        {"role": "assistant", "content": "18 cycles."},
    ]
    for text in ("Et le mois dernier, normal ?", "Compare avec le mois dernier", "Pourquoi ?"):
        body = {"agent_id": "open_webui:x", "text": text, "history": before, "language": "fr"}
        assert api.post("/api/assistant/chat/stream", json=body).status_code == 200
    assert sent == [0, 2, 2]


PROVIDERS = ("conversation.x", "open_webui:x")  # Home Assistant Assist, Open WebUI


@pytest.fixture
def ask(
    api: TestClient, monkeypatch: pytest.MonkeyPatch
) -> Callable[[str, str, list[dict[str, str]]], str]:
    """Pose une question par la route du volet ; rend la réponse de WattSlot, à défaut le texte
    que reçoit le modèle (il répond « Oui »)."""
    sent: list[str] = []

    async def send(_: Any, message: ChatMessage, context: str | None = None) -> ChatReply:
        sent.append(message.text)
        return ChatReply(text="Oui")

    async def stream(
        setting: Any, model: str, system: str, history: Any, text: str, *_: Any
    ) -> AsyncIterator[dict[str, Any]]:
        sent.append(text)
        yield {"type": "delta", "text": "Oui"}

    monkeypatch.setattr("wattslot.main.assistant_chat.send", send)
    monkeypatch.setattr("wattslot.main.open_webui.stream", stream)
    connected = SimpleNamespace(status=SimpleNamespace(state=ConnectionState.CONNECTED))
    monkeypatch.setattr(api.app.state, "home_assistant", connected)  # type: ignore[attr-defined]
    monkeypatch.setattr(
        "wattslot.main.open_webui.load",
        lambda _: OpenWebUISetting(url="http://192.0.2.1", api_key="x"),
    )

    def ask(agent: str, text: str, history: list[dict[str, str]]) -> str:
        body = {
            "agent_id": agent,
            "text": text,
            "history": history,
            "language": "fr",
            "context": {"screen": "settings"},
        }
        answer = api.post("/api/assistant/chat/stream", json=body)
        assert answer.status_code == 200
        events = [json.loads(line) for line in answer.text.splitlines()]
        text = "".join(event["text"] for event in events if event["type"] == "delta")
        assert (text != "Oui") == bool(events[-1].get("computed"))
        return sent[-1] if text == "Oui" else text

    return ask


@pytest.mark.parametrize("agent", PROVIDERS)
def test_rebuilt_cycles_are_never_said_measured(agent: str, ask: Any, state: Any) -> None:
    """Un mois reconstitué sur les heures : un minimum, expliqué, jamais « mesuré »."""
    first, last = _month(2)
    with state.database:
        state.database.execute(
            "UPDATE appliance_days SET source = 'hours' WHERE day BETWEEN ? AND ?",
            (first.isoformat(), last.isoformat()),
        )
    month = date_catalog("fr")["date"][f"mois_{first.month}"]
    days = (last - first).days + 1
    count = len(range(0, days, 3))
    text = ask(agent, f"Combien de cycles du chauffe-eau en {month} ?", [])
    assert f"Cycles terminés : au moins {count} (estimation minimale" in text
    assert f"{days} jours sur {days} ne sont connus que par l'énergie de chaque heure" in text
    assert "cycles mesurés" not in text and "cycle moyen" not in text
    # La suite garde l'appareil et le mois ; une durée jamais mesurée n'est pas donnée.
    before = [{"role": "user", "content": f"Combien de cycles du chauffe-eau en {month} ?"}]
    text = ask(agent, "Quelle est la durée moyenne d'un cycle ?", before)
    assert "leur durée n'a pas été mesurée" in text and "cycle moyen" not in text


@pytest.mark.parametrize("agent", PROVIDERS)
def test_a_conversation_keeps_its_appliance_month_after_month(agent: str, ask: Any) -> None:
    history: list[dict[str, str]] = []
    first, _ = _month(1)
    month = date_catalog("fr")["date"][f"mois_{first.month}"].lower()
    for question, expected in (
        ("Combien de cycles du chauffe-eau ce mois-ci ?", "**Ballon cellier, "),
        ("Et le mois dernier ?", "Cycles terminés : "),
        ("Combien ces cycles m'ont-ils coûté ?", "Coût total de l'électricité achetée pour lui"),
    ):
        text = ask(agent, question, history)
        assert expected in text, question
        if history:
            assert text.startswith(f"**Ballon cellier, {month} {first.year}**\n\n"), question
        history.append({"role": "user", "content": question})
        history.append({"role": "assistant", "content": "Oui"})


@pytest.mark.parametrize("agent", PROVIDERS)
def test_no_data_is_not_zero_for_any_provider(agent: str, ask: Any) -> None:
    first, _ = _month(4)
    month = date_catalog("fr")["date"][f"mois_{first.month}"]
    text = ask(agent, f"Combien de cycles du chauffe-eau en {month} {first.year} ?", [])
    assert "Cycles terminés : inconnu sur cette période (pas de données, ce n'est pas zéro)" in text
    text = ask(agent, "Et la consommation du sèche-linge ce mois-ci ?", [])
    assert "Énergie inconnue sur cette période (pas de mesure, ce n'est pas zéro)" in text


@pytest.mark.parametrize("agent", PROVIDERS)
def test_tomorrow_comes_with_its_plan(
    agent: str, ask: Any, state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def planned(_: Any, day: date, lang: str, cyclic: Any = ()) -> Outlook:
        items = [("cost", "coût 1,44"), ("weather", "beau"), *(("cycles", c) for c in cyclic)]
        return Outlook(f"Plan du {day}, déjà calculé :", items, "Prévisions.")

    monkeypatch.setattr("wattslot.assistant.facts.outlook", planned)
    tomorrow = datetime.now(state.raw.zone).date() + timedelta(days=1)
    before = [{"role": "user", "content": "Combien va coûter la journée ?"}]
    head = f"**Plan du {tomorrow}, déjà calculé**\n\n"
    # « Et demain ? » reprend ce qui était demandé, et rien d'autre.
    assert ask(agent, "et demain?", before) == f"{head}Coût 1,44."
    assert ask(agent, "Quel temps fera-t-il demain ?", []) == f"{head}Beau."
    today = f"**Plan du {tomorrow - timedelta(days=1)}, déjà calculé**\n\n"
    text = ask(agent, "Combien de cycles du chauffe-eau sont prévus aujourd'hui ?", [])
    assert text == f"{today}Ballon cellier."
    # Sans appareil nommé : celui dont on parlait, sinon tous ceux qui font des cycles.
    planned_today = "Combien de cycles sont encore prévus aujourd'hui ?"
    talked = [{"role": "user", "content": "Et le sèche-linge hier ?"}]
    assert ask(agent, planned_today, talked) == f"{today}Sèche-linge."
    assert ask(agent, planned_today, []) == f"{today}Sèche-linge. Ballon cellier."
    # Autre chose est demandé : le modèle, avec les mêmes chiffres.
    text = ask(agent, "Faut-il attendre demain ?", [])
    assert text.startswith(f"Plan du {tomorrow}, déjà calculé : coût 1,44 ; beau. Prévisions.")


@pytest.mark.parametrize("agent", PROVIDERS)
def test_a_power_comes_with_its_period(
    agent: str, ask: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def flows(_: Any, lang: str) -> str:
        return "En moyenne de 23:00 à 23:15 : acheté au réseau 360 W."

    monkeypatch.setattr("wattslot.assistant.facts.flow_facts", flows)
    text = ask(agent, "Combien j'achète au réseau en ce moment ?", [])
    assert text == "En moyenne de 23:00 à 23:15 : acheté au réseau 360 W."


CATALOGS = Path(__file__).parents[2] / "frontend" / "src" / "i18n" / "catalogs"


@pytest.mark.parametrize("lang", LANGUAGES)
def test_the_questions_the_page_offers_are_understood(lang: Any) -> None:
    """Une question proposée ou complétée par la page reçoit ses chiffres dans sa langue."""
    texts = json.loads((CATALOGS / f"{lang}.json").read_text(encoding="utf-8"))["next"]["ask"]
    real = datetime.now(PARIS).date()  # ``period_of`` lit l'horloge
    spans = {
        "this_month": (real.replace(day=1), real),
        "last_month": _month(1, PARIS),
        "this_week": (real - timedelta(days=real.weekday()), real),
        "yesterday": (real - timedelta(days=1),) * 2,
    }

    def ask(text: str, *before: str) -> Asked | None:
        lines = [HistoryLine(role="user", content=line) for line in before]
        return asked(CLOCK, text, lines, None, DEVICES, real, lang)

    topics = {"cycles": "cycles", "duration": "duration", "energy": "energy", "cost": "cost"}
    for when, period in texts["when"].items():
        for name, topic in topics.items():
            text = texts["complete"][name].format(of=texts["of"]["Dryer"], period=period)
            found = ask(text)
            assert found and found.devices == ("dryer",) and found.span == spans[when], text
            assert topic in found.topics, text
        for name in ("house_energy", "house_cost", "bought", "solar", "which"):
            text = texts["complete"][name].format(period=period)
            found = ask(text)
            assert found and not found.devices and found.span == spans[when], text
            assert found.which is (name == "which"), text
    assert ask(texts["complete"]["now"]) == Asked(now=True)
    for name in ("tomorrow", "weather", "battery"):
        assert ask(texts["complete"][name]) is None, name

    yesterday = texts["when"]["yesterday"]
    first = texts["complete"]["cycles"].format(of=texts["of"]["Dryer"], period=yesterday)
    for name in ("duration", "cycles", "cycles_cost", "device_cost", "device_energy", "last_month"):
        found = ask(texts["next"][name], first)
        assert found and found.devices == ("dryer",), texts["next"][name]
        assert found.span == spans["last_month" if name == "last_month" else "yesterday"], name
    for name in ("house_cost", "house_energy", "which"):
        house = texts["complete"]["house_energy"].format(period=yesterday)
        found = ask(texts["next"][name], house)
        assert found and not found.devices, texts["next"][name]


@pytest.mark.parametrize("lang", LANGUAGES)
def test_the_figures_the_page_offers_need_no_model(lang: Any) -> None:
    """Chaque question chiffrée proposée par la page reçoit la réponse de WattSlot."""
    texts = json.loads((CATALOGS / f"{lang}.json").read_text(encoding="utf-8"))["next"]["ask"]
    names = [device.name for device in DEVICES]
    ahead = {"tomorrow", "weather", "today_cost", "plan"}
    for period in texts["when"].values():
        for name, text in [*texts["complete"].items(), *texts["next"].items()]:
            if name != "battery":  # un niveau, pas une énergie : l'affaire des outils
                question = text.format(of=texts["of"]["Dryer"], period=period)
                assert plain_question(question, names, lang, True, name in ahead), question


def test_anything_more_than_a_figure_goes_to_the_model() -> None:
    names = [device.name for device in DEVICES]
    for text in (
        "Et en octobre, c'est normal ?",
        "Combien de cycles la nuit en octobre ?",
        "Combien de cycles en octobre et en novembre ?",
        "Combien consomme le frigo ce mois-ci ?",
        "Combien de cycles depuis octobre ?",
        "Que penser de ma consommation ?",
    ):
        assert not plain_question(text, names, "fr", dated=True, planned=False), text


@pytest.mark.parametrize("agent", PROVIDERS)
def test_no_model_can_contradict_a_figure(agent: str, api: TestClient, ask: Any) -> None:
    """Recette du 28/12/2026 : « 14 cycles », puis « données non disponibles » ; et « octobre :
    aucune information » après une réponse fausse. Le modèle n'écrit plus ces réponses, et ce
    qu'il a dit avant n'y change rien."""
    wrong = {"role": "assistant", "content": "Données non disponibles. 0 cycle, 99 kWh."}
    history = [
        {"role": "user", "content": "Combien de cycles du chauffe-eau ce mois-ci ?"},
        wrong,
        {"role": "user", "content": "Et il y a deux mois ?"},
        wrong,
    ]
    found = {ask(agent, "Et le mois dernier ?", history) for _ in range(3)}
    assert len(found) == 1
    text = found.pop()
    cycles = len(range(17, _month(1)[1].day + 1, 2))  # un jour sur deux à partir du 17
    assert "disponibles" not in text and "99" not in text
    assert f"Cycles terminés : {cycles}, mais" in text
    assert ask(agent, "Et leur consommation ?", [*history, *history]).count("**") == 2


def test_the_subject_outlives_the_screen_the_day_and_the_engine(state: Any) -> None:
    """Le sujet reconnu revient avec la question : une conversation reprise un autre mois, ou
    commencée depuis la fiche d'un appareil, n'en change pas."""
    first, last = _month(2)
    subject = About(devices=["heater"], topics=["cycles"], first=first, last=last)
    october = ScreenContext(screen="device", device="dryer")
    before = [HistoryLine(role="user", content="Combien de cycles le mois dernier ?")]
    house = asyncio.run(house_history.house_of(state))

    def ask(text: str, about: About | None = subject) -> Any:
        return asyncio.run(facts(state, text, before, october, "fr", about))

    month = date_catalog("fr")["date"][f"mois_{first.month}"].lower()
    whose = f"**Ballon cellier, {month} {first.year}**"
    for text in ("Et leur consommation ?", "Combien ces cycles m'ont-ils coûté ?"):
        assert ask(text).answer.startswith(whose), text
    # Seule la période change, ou seul l'appareil.
    then = ask("Et le mois dernier ?")
    assert then.about.devices == ["heater"] and then.about.topics == ["cycles"]
    assert (then.about.first, then.about.last) == _month(1)
    then = ask("Et le sèche-linge ?")
    assert then.about.devices == ["dryer"] and (then.about.first, then.about.last) == (first, last)
    # Une nouvelle question sans renvoi parle de l'écran regardé, pas de l'ancien sujet.
    assert ask("Combien de cycles ce mois-ci ?").about.devices == ["dryer"]
    # La maison reste la maison.
    home = About(topics=["energy"], first=first, last=last)
    then = ask("Et le mois dernier ?", home)
    assert then.about.devices == [] and then.answer.startswith("**La maison, ")
    assert "Consommation" in then.answer or "Aucune mesure" in then.answer
    assert house.home.devices


def test_an_ambiguous_question_is_asked_back(state: Any) -> None:
    """Rien à reprendre : WattSlot demande, il ne devine pas ; la réponse suffit ensuite."""
    found = asyncio.run(facts(state, "Et en octobre pour le chauffe-eau ?", [], None, "fr"))
    assert found and found.answer and found.answer.startswith("Que voulez-vous savoir")
    assert found.about and found.about.devices == ["heater"] and found.about.topics == []
    then = asyncio.run(facts(state, "Les cycles", [], None, "fr", found.about))
    assert then and then.about and then.about.first == found.about.first
    assert then.answer and then.answer.startswith("**Ballon cellier, octobre")
    # Un appareil que WattSlot ne connaît pas n'est pas celui d'avant.
    line = [HistoryLine(role="user", content="Combien de cycles du chauffe-eau hier ?")]
    assert asyncio.run(facts(state, "Et le frigo ?", line, None, "fr", then.about)) is None


def test_an_appliance_without_any_measure_is_said_unknown(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Aucun compteur lu sur la période : rien n'était joint, et le modèle répondait à sa guise."""
    real = house_history.span_report

    def empty(*args: Any) -> Any:
        return dataclasses.replace(real(*args), devices=[], cycles={}, means={})

    monkeypatch.setattr(house_history, "span_report", empty)
    line = [HistoryLine(role="user", content="Combien de cycles du chauffe-eau hier ?")]
    for text, expected in (
        ("Et le mois dernier ?", "Cycles terminés : inconnu sur cette période"),
        ("Et leur consommation ?", "Énergie inconnue sur cette période"),
        ("Combien de cycles la maison a-t-elle faits hier ?", "Aucune mesure gardée"),
    ):
        found = asyncio.run(facts(state, text, line, None, "fr"))
        assert found and found.answer and expected in found.answer, text


def test_dates_are_written_inside_a_sentence() -> None:
    day = date_catalog("fr")["date"]["jour_0"]
    text = f"**Ballon, {day} 9 {date_catalog('fr')['date']['mois_6']} 2026**"
    assert in_sentence(text, "fr") == "**Ballon, lundi 9 juin 2026**"
    assert in_sentence("**Mai 2026**", "fr") == "**Mai 2026**"
    assert in_sentence("**Boiler, Montag 9 Juni**", "de") == "**Boiler, Montag 9 Juni**"


def test_two_appliances_of_a_kind_are_both_answered() -> None:
    twins = [*DEVICES, DEVICES[2].model_copy(update={"key": "dryer2", "name": "Sèche-linge bas"})]
    twins[2] = DEVICES[2].model_copy(update={"name": "Sèche-linge haut"})
    text = "Combien de cycles du sèche-linge hier ?"
    assert said(CLOCK, text, twins, TODAY, "fr").devices == ("dryer", "dryer2")
    text = "Combien de cycles du sèche-linge bas hier ?"
    assert said(CLOCK, text, twins, TODAY, "fr").devices == ("dryer2",)


def _typed(key: str, name: str, nature: Nature) -> HomeDevice:
    sensors = [HomeSensor(entity_id=f"sensor.{key}", role=Role.ENERGY_CONSUMED)]
    return HomeDevice(
        key=key, kind=DeviceKind.OTHER_LOAD, nature=nature, name=name, sensors=sensors
    )


TELEVISIONS = [
    _typed("tv1", "Écran du salon", Nature.TELEVISION),
    _typed("tv2", "Télé", Nature.TELEVISION),
]


def _answer(state: Any, text: str, *before: str) -> str | None:
    lines = [HistoryLine(role="user", content=line) for line in before]
    found = asyncio.run(facts(state, text, lines, None, "fr"))
    return found.answer.replace(chr(160), " ") if found and found.answer else None


def test_my_televisions_are_all_answered_with_their_total(state: Any) -> None:
    """« Mes télés » (01/01/2027) : reconnues par leur type, quel que soit leur nom."""
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS]))
    for question in (
        "Combien ont consommé mes télés hier ?",
        "Quelle est la consommation des télévisions hier ?",
    ):
        text = _answer(state, question) or ""
        assert "Écran du salon : énergie mesurée 0,13 kWh" in text, text
        assert "Télé : énergie mesurée 0,25 kWh" in text
        assert "Total de ces appareils : énergie mesurée 0,38 kWh" in text
    text = _answer(state, "Combien ont coûté mes télés hier ?") or ""
    assert "Total de ces appareils : coût de l'électricité achetée 0,08" in text, text
    # La suite de la conversation porte sur les mêmes.
    text = _facts(state, "Et avant-hier ?", "Combien ont consommé mes télés hier ?")
    assert "total de ces appareils : énergie mesurée 0,38" in text
    # Une seule, par son nom : elle seule, sans total.
    assert "Total" not in (_answer(state, "Combien a consommé l'écran du salon hier ?") or "Total")


def test_a_total_is_given_only_when_it_is_exact(state: Any) -> None:
    """Une télé sans mesure, ou derrière une autre : pas de total."""
    silent = _typed("tv3", "Télé du garage", Nature.TELEVISION)
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS, silent]))
    text = _facts(state, "Combien ont consommé mes télés hier ?")
    assert "Télé du garage : énergie inconnue" in text and "total de ces" not in text
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS]))
    link = {"stat_consumption": "sensor.tv1", "included_in_stat": "sensor.tv2"}
    state.home_assistant = SimpleNamespace(energy_preferences={"device_consumption": [link]})
    assert "total de ces" not in _facts(state, "Combien ont consommé mes télés hier ?")


def test_a_type_nobody_has_is_not_understood(state: Any) -> None:
    """Sans frigo connu, la réponse ne devient pas celle de la maison ; « four micro-ondes »
    n'est pas le four."""
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS]))
    assert _answer(state, "Combien a consommé le frigo hier ?") is None
    oven = _typed("tv1", "Cuisine", Nature.OVEN)
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, oven]))
    assert _answer(state, "Combien a consommé le four micro-ondes hier ?") is None
    assert "0,13 kWh" in (_answer(state, "Combien a consommé le four hier ?") or "")
    # Ni l'instant ni la suite de la journée ne se donnent par type : au modèle.
    assert _answer(state, "Combien consomme le four en ce moment ?") is None
    assert _answer(state, "Combien consommera le four demain ?") is None


def test_a_followed_device_has_no_cycle_to_say(state: Any) -> None:
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS]))
    assert _answer(state, "Combien de cycles de mes télés hier ?") is None


def test_a_word_names_one_type_only() -> None:
    """Relecture du 01/01/2027 : « water heater » prenait aussi les radiateurs, et « le four à
    micro-ondes » l'appareil nommé « Four »."""
    tank = HomeDevice(key="tank", kind=DeviceKind.WATER_HEATER, name="Cellar", sensors=[])
    radiator = _typed("rad", "Bedroom", Nature.HEATER)
    oven, microwave = _typed("o", "Four", Nature.OVEN), _typed("m", "Cuisine", Nature.MICROWAVE)

    def keys(text: str, devices: list[HomeDevice], lang: Any) -> tuple[str, ...]:
        return said(CLOCK, text, devices, TODAY, lang).devices

    text = "How much energy did my water heater use yesterday?"
    assert keys(text, [tank, radiator], "en") == ("tank",)
    assert keys(text, [radiator], "en") == ()
    text = "Combien a consommé mon four à micro-ondes hier ?"
    assert keys(text, [oven, microwave], "fr") == ("m",)
    assert keys(text, [oven], "fr") == ()
    assert keys("Combien a consommé le four hier ?", [oven, microwave], "fr") == ("o",)


def test_four_named_devices_are_all_answered() -> None:
    names = ("Alpha", "Bravo", "Charlie", "Delta")
    devices = [_typed(name, name, Nature.TELEVISION) for name in names]
    text = "Consommation de Alpha, Bravo, Charlie et Delta hier ?"
    assert said(CLOCK, text, devices, TODAY, "fr").devices == names


def test_a_device_without_measure_stays_in_the_conversation(state: Any) -> None:
    silent = _typed("tv3", "Télé du garage", Nature.TELEVISION)
    home_model.save(state.graph, HomeModel(devices=[*DEVICES, *TELEVISIONS, silent]))
    found = asyncio.run(facts(state, "Combien ont consommé mes télés hier ?", [], None, "fr"))
    assert found and found.about and set(found.about.devices) == {"tv1", "tv2", "tv3"}


def test_more_than_three_of_a_type_are_all_answered() -> None:
    lamps = [_typed(f"lamp{i}", f"Pièce {i}", Nature.LIGHTING) for i in range(5)]
    found = said(CLOCK, "Combien consomment mes lampes ce mois-ci ?", lamps, TODAY, "fr")
    assert len(found.devices) == 5 and found.natures == (Nature.LIGHTING,)


@pytest.mark.parametrize("lang", LANGUAGES)
def test_each_type_answers_to_the_name_of_the_screen(lang: Any) -> None:
    """Le nom que l'écran donne à chaque type suffit à le reconnaître, et lui seul."""
    texts = json.loads((CATALOGS / f"{lang}.json").read_text(encoding="utf-8"))["kind"]
    devices = [_typed(nature.value, f"{nature.value}-x", nature) for nature in Nature]
    assert set(NATURES[lang]) == set(Nature)
    for nature in Nature:
        found = said(CLOCK, texts[nature.value], devices, TODAY, lang)
        assert found.natures == (nature,), texts[nature.value]


def test_a_stopped_cycle_is_counted_neither_running_nor_done() -> None:
    from types import SimpleNamespace as Fake

    from wattslot.assistant import facts
    from wattslot.views.timeline import Bar

    def said(*bars: Bar) -> str | None:
        row = Fake(device="Lave-linge", kind="cycle", actual=list(bars))
        timeline = Fake(rows=[row], statuses=[])
        view = Fake(timeline=timeline, confirmed_starts=[])
        return facts._today_cycles(view, "Lave-linge", "fr")

    done = Bar(start_hour=8, end_hour=9, energy_kwh=0.9)
    running = Bar(start_hour=12, end_hour=12.2, energy_kwh=0.0, running=True)
    waiting = Bar(start_hour=12, end_hour=13, energy_kwh=0.5, running=True, waiting=True)
    first, second = said(done, running), said(done, waiting)
    assert first is not None and "fin à confirmer" not in first
    assert second is not None and second.endswith("arrêtés mais fin à confirmer 1")


CONTRACT = {
    "fr": [
        "Quel est le prix du kWh ?",
        "Quel est mon tarif d'électricité ?",
        "Combien coûte le kWh en heures creuses ?",
        "Quel sera le prix de l'électricité demain ?",
    ],
    "en": ["What is the price of a kWh?", "How much is the electricity price tomorrow?"],
    "de": ["Wie hoch ist der Strompreis?", "Was kostet eine kWh?"],
    "es": ["¿Cuál es el precio del kWh?", "¿Cuál es mi tarifa?"],
    "it": ["Qual è il prezzo del kWh?", "Qual è il prezzo dell'elettricità?"],
    "nl": ["Wat is de stroomprijs?", "Wat is de prijs per kWh?"],
}
BATTERY_NOW = {
    "fr": "Où en est la batterie en ce moment ?",
    "en": "How is the battery doing right now?",
    "de": "Wie voll ist die Batterie jetzt?",
    "es": "¿Cómo está la batería ahora?",
    "it": "Com'è la batteria adesso?",
    "nl": "Hoe vol is de batterij nu?",
}


OFF_PEAK = Tariff(
    kind=TariffKind.TIME_OF_USE,
    base_eur_kwh=0.27,
    bands=[
        PriceBand(start_hour=0, end_hour=6, eur_kwh=0.21),
        PriceBand(start_hour=22, end_hour=24, eur_kwh=0.21),
    ],
)


@pytest.mark.parametrize("lang", LANGUAGES)
def test_the_battery_level_is_left_to_the_tools(state: Any, lang: Any) -> None:
    """Les flux du moment ne disent pas le niveau de la batterie (28/12)."""
    text = BATTERY_NOW[lang]
    assert said(CLOCK, text, DEVICES, TODAY, lang).aside
    assert asyncio.run(facts(state, text, [], None, lang)) is None


@pytest.mark.parametrize("lang", LANGUAGES)
def test_the_price_of_a_kwh_needs_no_model(
    state: Any, lang: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Le modèle disait le coût du mois, ou inventait un prix sans appeler d'outil (28/12)."""
    monkeypatch.setattr("wattslot.configuration.tariff_of", lambda _: OFF_PEAK)
    for text in CONTRACT[lang]:
        found = asyncio.run(facts(state, text, [], None, lang))
        assert found is not None and found.answer is not None, text
        figures = found.answer.replace(",", ".")
        assert "0.210" in figures and "0.270" in figures, text
        assert "22:00-00:00" in figures and "06:00-22:00" in figures, text


@pytest.mark.parametrize("agent", PROVIDERS)
def test_the_price_of_a_kwh_is_the_same_for_any_provider(agent: str, ask: Any) -> None:
    text = ask(agent, "Quel est le prix du kWh ?", [])
    assert "**Prix du kWh, aujourd'hui**" in text and "0,200\u00a0€/kWh" in text


def test_a_price_follows_its_day_and_leaves_the_rest(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("wattslot.configuration.tariff_of", lambda _: OFF_PEAK)
    line = HistoryLine(role="user", content="Quel est le prix du kWh ?")

    def found(text: str, *before: HistoryLine) -> Any:
        return asyncio.run(facts(state, text, before, None, "fr"))

    assert "demain" in found("Quel sera le prix du kWh demain ?").answer
    assert "Prix du kWh, demain" in found("Et demain ?", line).answer
    assert "heures creuses" in found("Et en heures creuses ?", line).answer.lower()
    # Un avis : au modèle, avec les vrais prix.
    opinion = found("Mon tarif d'électricité est-il avantageux ?")
    assert opinion.answer is None and "0,210" in opinion.text
    # Un prix passé n'est pas connu ici ; une cause n'est pas un prix.
    assert found("Quel était le prix du kWh le mois dernier ?") is None
    assert found("Pourquoi le prix du kWh change la nuit ?") is None


def test_a_color_not_announced_is_said_by_the_model(
    state: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    tempo = Tariff(
        kind=TariffKind.DAY_COLOR,
        base_eur_kwh=0.2,
        colors=[ColorPrices(color="Bleu", base_eur_kwh=0.16)],
    )
    monkeypatch.setattr("wattslot.configuration.tariff_of", lambda _: tempo)
    found = asyncio.run(facts(state, "Quel sera le prix du kWh demain ?", [], None, "fr"))
    assert found is not None and found.answer is None and "not announced" in found.text


def test_a_cost_or_an_energy_keeps_its_figures(state: Any) -> None:
    for text in (
        "Combien de kWh ai-je consommé ce mois-ci ?",
        "Combien m'a coûté l'électricité ce mois-ci ?",
        "Quel est le coût de ce mois-ci ?",
    ):
        assert asyncio.run(facts(state, text, [], None, "fr")) is not None, text
    # « Et le mois dernier ? » après le tarif ne reprend pas une énergie jamais demandée.
    line = HistoryLine(role="user", content="Quel est le prix du kWh ?")
    assert asked(CLOCK, "Et le mois dernier ?", [line], None, DEVICES, TODAY, "fr") is None
