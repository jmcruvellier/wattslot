"""Petits achats et petites injections pendant que la batterie charge (note 37, 31/12/2026)."""

from dataclasses import replace
from datetime import date, timedelta
from typing import Any

import pytest

from tests.planning.test_past import MODEL, PARIS, TODAY, FakeReader
from wattslot.home_model import HomeModel
from wattslot.planning.grid_slips import learned, with_slips
from wattslot.planning.inputs import Battery, GridSlips, PlanningInput
from wattslot.planning.merge import SLIPS, merge_plans
from wattslot.tariff import Tariff, TariffKind
from wattslot.views.display import grid_exchange

SLIP = GridSlips(import_kwh=0.02, export_kwh=0.006)


def _hour(
    reader: FakeReader,
    day: date,
    hour: int,
    charge: float,
    bought: float,
    sent: float,
    given: float = 0.0,
) -> None:
    for entity, kwh in (
        ("sensor.chg", charge),
        ("sensor.dis", given),
        ("sensor.imp_hp", bought),
        ("sensor.exp", sent),
    ):
        reader.add(entity, day, hour, energy_kwh=kwh)


def _charging_days(count: int, first_back: int = 1) -> FakeReader:
    """Deux heures de charge par jour : 0,01 et 0,03 kWh achetés, 0 et 0,02 kWh injectés."""
    reader = FakeReader()
    for back in range(first_back, first_back + count):
        day = TODAY - timedelta(days=back)
        _hour(reader, day, 11, 0.5, 0.01, 0.0)
        _hour(reader, day, 12, 0.6, 0.03, 0.02)
        for hour in (11, 12):
            reader.add("sensor.pv", day, hour, energy_kwh=1.0)
    return reader


def test_the_mean_of_the_charging_hours_is_learned() -> None:
    found = learned(MODEL, _charging_days(5), TODAY, PARIS)
    assert found is not None
    assert (found.import_kwh, found.export_kwh) == pytest.approx((0.02, 0.01))


def test_only_the_hours_charged_from_the_sun_without_a_real_exchange_count() -> None:
    reader = _charging_days(5)
    for back in range(1, 6):
        day = TODAY - timedelta(days=back)
        _hour(reader, day, 2, 1.0, 1.5, 0.0)  # charge depuis le réseau
        _hour(reader, day, 14, 0.3, 0.0, 0.8)  # batterie pleine : le surplus part vraiment
        _hour(reader, day, 20, 0.0, 0.05, 0.0, given=0.4)  # décharge
        reader.add("sensor.chg", day, 15, energy_kwh=0.4)  # réseau pas mesuré
    assert learned(MODEL, reader, TODAY, PARIS) == learned(MODEL, _charging_days(5), TODAY, PARIS)


def test_nothing_is_learned_from_too_few_old_or_missing_hours() -> None:
    assert learned(MODEL, _charging_days(4), TODAY, PARIS) is None
    assert learned(MODEL, _charging_days(20, first_back=29), TODAY, PARIS) is None
    assert learned(HomeModel(devices=[]), _charging_days(9), TODAY, PARIS) is None


def test_a_sunny_hour_counts_whatever_the_battery_does() -> None:
    reader = FakeReader()
    for back in range(1, 6):
        day = TODAY - timedelta(days=back)
        for hour, charge, bought, sent, sun in (
            (9, 0.0, 0.3, 0.01, 0.2),  # la maison achète
            (12, 0.6, 0.02, 0.02, 1.0),  # la batterie charge
            (15, 0.0, 0.2, 0.0, 0.1),
            (16, 0.0, 0.0, 0.4, 0.5),  # vraie injection
            (22, 0.0, 0.5, 0.05, 0.0),  # nuit
        ):
            _hour(reader, day, hour, charge, bought, sent)
            reader.add("sensor.pv", day, hour, energy_kwh=sun)
    found = learned(MODEL, reader, TODAY, PARIS)
    assert found is not None
    assert found.export_kwh == pytest.approx(0.01)
    assert found.import_kwh == 0  # cinq heures de charge : trop peu


@pytest.mark.parametrize("battery", ["absente", "arrêtée"])
def test_without_a_working_battery_the_smaller_of_both_is_learned(battery: str) -> None:
    reader = FakeReader()
    for back in range(1, 6):
        day = TODAY - timedelta(days=back)
        for hour, bought, sent, sun in (
            (9, 0.3, 0.1, 0.4),  # la maison achète, et injecte un peu
            (13, 0.02, 0.9, 1.5),  # le contraire
            (22, 0.5, 0.0, 0.0),  # nuit
        ):
            for entity, kwh in (
                ("sensor.imp_hp", bought),
                ("sensor.exp", sent),
                ("sensor.pv", sun),
            ):
                reader.add(entity, day, hour, energy_kwh=kwh)
            if battery == "arrêtée":
                reader.add("sensor.chg", day, hour, energy_kwh=0.0)
    found = learned(MODEL, reader, TODAY, PARIS)
    assert found is not None
    assert (found.import_kwh, found.export_kwh) == pytest.approx((0.0, 0.06))


BATTERY = Battery(
    capacity_kwh=5.0,
    stored_kwh=1.0,
    soc_percent=20.0,
    charge_max_w=2500,
    discharge_max_w=2500,
)


def _data(**values: Any) -> PlanningInput:
    return PlanningInput(
        day=TODAY,
        first_hour=10,
        net_kwh={},
        production_kwh={h: 1.0 for h in range(8, 16)},
        tariff=Tariff(kind=TariffKind.SINGLE, base_eur_kwh=0.5, export_eur_kwh=0.1),
        **{"grid_slips": SLIP, "battery": BATTERY, **values},
    )


def _state(residual: dict[int, float], charging: dict[int, float]) -> dict[str, Any]:
    return {
        "date_cible": TODAY.isoformat(),
        "planning": [
            {
                "equipement": "Batterie",
                "mouvements": [
                    {"heure": h, "action": "charge", "energie_kwh": kwh}
                    for h, kwh in charging.items()
                ]
                + [{"heure": 20, "action": "decharge", "energie_kwh": 0.4}],
            }
        ],
        "residu_reseau_horaire": residual,
        "indicateurs": {
            "cout_eur": 1.0,
            "soutirage_kwh": 2.4,
            "injection_kwh": 0.5,
            "autoconsommation_pct": 91.7,
        },
    }


# 10 h et 11 h : charge ; 12 h : batterie bientôt pleine ; 13 h : presque rien ;
# 14 h : soleil, et la maison achète ; 22 h : achat.
RESIDUAL = {10: 0.0, 11: 0.0, 12: 0.5, 13: 0.0, 14: -0.4, 20: 0.0, 22: -2.0}
CHARGING = {10: 0.4, 11: 0.6, 12: 0.3, 13: 0.01}


def test_the_sunny_and_charging_hours_of_the_plan_get_them() -> None:
    before = _state(RESIDUAL, CHARGING)
    found = with_slips(before, _data())
    bought, sent = grid_exchange(found)
    assert bought == pytest.approx({10: 0.02, 11: 0.02, 12: 0, 13: 0, 14: 0.4, 20: 0, 22: 2.0})
    assert sent == pytest.approx(
        {10: 0.006, 11: 0.006, 12: 0.5, 13: 0.006, 14: 0.006, 20: 0, 22: 0}
    )
    # Le coût et les échanges du plan les comptent, la batterie et l'échange simulé non.
    counted = found["indicateurs"]
    assert counted["soutirage_kwh"] == pytest.approx(sum(bought.values()))
    assert counted["injection_kwh"] == pytest.approx(sum(sent.values()))
    assert counted["cout_eur"] == pytest.approx(1.0 + 2 * 0.02 * 0.5 - 4 * 0.006 * 0.1, abs=0.001)
    assert counted["autoconsommation_pct"] == pytest.approx(100 * (6 - 0.524) / 6, abs=0.1)
    assert found["planning"] == before["planning"]
    assert found["residu_reseau_horaire"] == RESIDUAL
    assert before == _state(RESIDUAL, CHARGING)


def test_without_battery_every_sunny_hour_buys_and_sends_a_little_more() -> None:
    battery = replace(_data().battery, capacity_kwh=0.0, stored_kwh=0.0)
    slips = GridSlips(import_kwh=0.0, export_kwh=0.06)
    residual = {11: -0.2, 12: 0.8, 22: -0.5}
    found = with_slips(_state(residual, {}), _data(grid_slips=slips, battery=battery))
    bought, sent = grid_exchange(found)
    assert bought == pytest.approx({11: 0.26, 12: 0.06, 22: 0.5})
    assert sent == pytest.approx({11: 0.06, 12: 0.86, 22: 0})
    assert {h: sent[h] - bought[h] for h in residual} == pytest.approx(residual)
    assert found["indicateurs"]["cout_eur"] == pytest.approx(1.0 + 0.12 * (0.5 - 0.1))


def test_a_day_without_sun_keeps_a_forecast_of_zero() -> None:
    found = with_slips(_state({h: -0.3 for h in range(16, 24)}, {}), _data())
    assert sum(grid_exchange(found)[1].values()) == 0
    assert found["indicateurs"] == _state({}, {})["indicateurs"]


@pytest.mark.parametrize("values", [{"grid_slips": None}, {"three_phase": True, "meter": False}])
def test_nothing_changes_without_measures_or_with_each_phase_apart(values: dict[str, Any]) -> None:
    data = _data(**{k: v for k, v in values.items() if k != "meter"})
    if "meter" in values:
        data = replace(data, meter_sums_phases=False)
    state = _state(RESIDUAL, CHARGING)
    assert with_slips(state, data) == state


def test_the_past_hours_keep_what_was_expected_before_them() -> None:
    old = with_slips(_state({h: 0.0 for h in range(9, 13)}, {9: 0.5, 10: 0.5}), _data())
    new = with_slips(_state({h: 0.0 for h in range(10, 13)}, {11: 0.5}), _data())
    bought = merge_plans(new, old, 10)[SLIPS]["soutire"]
    assert bought == pytest.approx({9: 0.02, 10: 0.02, 11: 0.02, 12: 0.0})
    # Premier calcul après la mise à jour : le plan d'avant n'en a pas.
    del old[SLIPS]
    assert merge_plans(new, old, 10)[SLIPS] == new[SLIPS]
