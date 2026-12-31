"""Précision constatée : la première prévision du jour face aux mesures."""

from typing import Any

import pytest

from wattslot.planning.forecast_accuracy import (
    HOURLY_KEY,
    AccuracyItem,
    ForecastAccuracy,
    MeasuredHour,
    assess,
    first_forecast,
    hourly,
    recalibrations,
)

CAPACITY = 5.0


def initial(
    production: float = 0.5, consumption: float = 0.5, soc: float = 50.0, at: str = "00:05"
) -> dict[str, Any]:
    return {
        "heure_iso": f"2026-12-26T{at}:00+01:00",
        "production_totale": production * 24,
        "consommation_totale": consumption * 24,
        "soc_final_pct": soc,
        HOURLY_KEY: {
            "production": [production] * 24,
            "consommation": [consumption] * 24,
            "soc_pct": [soc] * 24,
        },
    }


def measured(
    hours: int = 24, production: float = 0.5, consumption: float = 0.5, soc: float = 50.0
) -> dict[int, MeasuredHour]:
    return {h: MeasuredHour(production, consumption, soc, 0.0) for h in range(hours)}


def item_of(found: ForecastAccuracy, key: str) -> AccuracyItem:
    return next(item for item in found.items if item.key == key)


def judge(first: Any, found: dict[int, MeasuredHour], today: bool = False, **more: Any) -> Any:
    options = {"solar": True, "battery": True, "capacity_kwh": CAPACITY, "start_percent": 50.0}
    return assess(first, found, today=today, **{**options, **more})


def test_a_right_forecast_is_good() -> None:
    found = judge(initial(), measured())

    assert (found.status, found.level, found.hours) == ("ok", "good", 24)
    assert [item.key for item in found.items] == ["production", "consumption", "battery"]


@pytest.mark.parametrize(
    ("change", "worst"), [({"consumption": 0.8}, "consumption"), ({"soc": 80.0}, "battery")]
)
def test_a_good_solar_forecast_hides_no_other_error(change: dict[str, Any], worst: str) -> None:
    found = judge(initial(), measured(**change), start_percent=change.get("soc", 50.0))

    assert (found.level, found.worst) == ("poor", worst)
    assert item_of(found, "production").level == "good"


def test_the_day_so_far_is_compared_with_the_same_hours_only() -> None:
    found = judge(initial(), measured(10), today=True)

    production = item_of(found, "production")
    assert (production.forecast, production.measured) == (5.0, 5.0)
    assert (found.level, found.hours, found.until) == ("good", 10, 10)


def test_nothing_is_concluded_without_enough_measures() -> None:
    assert judge(initial(), measured(4), today=True).status == "too_early"
    assert judge(initial(), measured(12)).status == "incomplete"
    assert judge(None, measured()).status == "no_forecast"
    # Première prévision gardée sans ses heures : ses totaux ne valent que pour la journée.
    totals = {key: value for key, value in initial().items() if key != HOURLY_KEY}
    assert judge(totals, measured(10), today=True).status == "no_detail"
    assert judge(totals, measured()).level == "good"


def test_a_tiny_production_is_not_a_total_error() -> None:
    first = initial(production=0.0)
    found = judge(first, {h: MeasuredHour(0.01, 0.5, 50.0, 0.0) for h in range(24)})
    production = item_of(found, "production")

    # Rien de prévu : l'écart se dit en kWh, pas en pourcentage infini.
    assert (production.percent, production.gap, production.level) == (None, 0.24, "good")
    # Ni prévu ni mesuré : rien à juger, et surtout pas « exact ».
    night = judge(first, measured(production=0.0))
    assert item_of(night, "production").level is None


def test_a_forecast_made_during_the_day_is_judged_from_there() -> None:
    found = judge(initial(at="15:10"), measured(23), today=True)

    assert found.hours == 8


def test_a_battery_that_resets_its_own_level_is_not_a_forecast_error() -> None:
    """Niveau passé de 60 à 85 % en une heure sans énergie reçue : la batterie s'est recalée."""
    hours = measured()
    for h in range(11, 24):
        hours[h] = MeasuredHour(0.5, 0.5, 75.0, 0.0)
    found = judge(initial(), hours)

    assert (found.level, found.recalibrated_points, found.recalibrated_hour) == ("good", 25, 11)
    # La valeur montrée reste celle qui a été mesurée.
    assert item_of(found, "battery").measured == 75.0
    # Le même niveau atteint en chargeant est, lui, un vrai écart.
    charged = {**hours, 11: MeasuredHour(0.5, 0.5, 75.0, 1.25)}
    assert judge(initial(), charged).worst == "battery"
    assert recalibrations(charged, 50.0, CAPACITY) == {}


def test_a_house_without_solar_nor_battery_is_judged_on_its_consumption() -> None:
    found = judge(initial(), measured(), solar=False, battery=False)

    assert [item.key for item in found.items] == ["consumption"]


def test_a_missing_measure_is_not_a_zero() -> None:
    """Capteur solaire muet : ses heures ne comptent pas comme une production nulle."""
    holed = measured()
    for h in (8, 9):
        holed[h] = MeasuredHour(None, 0.5, None, 0.0)
    found = judge(initial(), holed)

    assert (found.level, found.missing) == ("good", [])
    assert (item_of(found, "production").forecast, item_of(found, "production").measured) == (
        11.0,
        11.0,
    )
    # Trop d'heures muettes : ni bonne ni mauvaise, et c'est dit.
    for h in range(6, 16):
        holed[h] = MeasuredHour(None, 0.5, None, None)
    found = judge(initial(), holed)
    assert [item.key for item in found.items] == ["consumption"]
    assert found.missing == ["production", "battery"]
    # Des totaux de journée ne disent pas ce que valaient les heures manquantes.
    totals = {key: value for key, value in initial().items() if key != HOURLY_KEY}
    holed = {**measured(), 8: MeasuredHour(None, 0.5, 50.0, 0.0)}
    assert judge(totals, holed).missing == ["production"]


def test_only_the_missing_sun_counts() -> None:
    """La nuit, un compteur solaire muet ne cache rien : la prévision y est nulle."""
    first = initial()
    first[HOURLY_KEY]["production"] = [0.0] * 8 + [1.0] * 8 + [0.0] * 8
    day = {h: MeasuredHour(1.0 if 8 <= h < 16 else None, 0.5, 50.0, 0.0) for h in range(24)}

    found = judge(first, day)
    assert (found.level, found.missing, item_of(found, "production").measured) == ("good", [], 8.0)


def test_small_energies_and_zero_forecasts() -> None:
    small = item_of(judge(initial(production=0.05), measured(production=0.07)), "production")
    # Jugée au regard de la maison : pas de « +40 % » à côté de « bonne ».
    assert (small.level, small.percent, small.gap) == ("fair", None, 0.48)
    # Du soleil que rien n'annonçait, une maison vide : pas de division par zéro.
    assert item_of(judge(initial(production=0.0), measured()), "production").level == "poor"
    empty = judge(initial(0.0, 0.0), measured(production=0.0, consumption=0.0), battery=False)
    assert (empty.status, empty.level) == ("incomplete", None)
    absent = judge(initial(consumption=0.5), measured(consumption=0.0))
    assert (absent.worst, item_of(absent, "consumption").percent) == ("consumption", -100.0)


def test_a_reset_before_the_forecast_was_known_to_it() -> None:
    """Recalage à 9 h, prévision à 15 h : elle partait déjà du bon niveau."""
    hours = {h: MeasuredHour(0.5, 0.5, 50.0 if h < 9 else 75.0, 0.0) for h in range(23)}
    found = judge(initial(soc=75.0, at="15:10"), hours, today=True)

    assert (found.level, found.recalibrated_points) == ("good", None)


def test_a_reset_during_hours_without_level() -> None:
    hours = {h: MeasuredHour(0.5, 0.5, 50.0 if h < 11 else 75.0, 0.0) for h in range(24)}
    hours[11] = MeasuredHour(0.5, 0.5, None, 0.0)
    assert recalibrations(hours, 50.0, CAPACITY) == {12: 25.0}
    # L'énergie échangée pendant le trou explique le niveau : ce n'est pas un recalage.
    hours[11] = MeasuredHour(0.5, 0.5, None, 1.25)
    assert recalibrations(hours, 50.0, CAPACITY) == {}
    # Énergie inconnue : rien n'est supposé.
    hours[11] = MeasuredHour(0.5, 0.5, None, None)
    assert recalibrations(hours, 50.0, CAPACITY) == {}


def test_two_resets_in_a_day() -> None:
    hours = {
        h: MeasuredHour(0.5, 0.5, 50.0 if h < 9 else 80.0 if h < 18 else 60.0, 0.0)
        for h in range(24)
    }
    found = judge(initial(), hours)

    assert (found.level, found.recalibrated_points, found.recalibrated_hour) == ("good", 30, 9)


def test_a_damaged_forecast_is_not_judged_by_the_hour() -> None:
    first = initial()
    first[HOURLY_KEY]["production"] = [0.5] * 10

    assert judge(first, measured(10), today=True).status == "no_detail"


def test_the_first_forecast_is_told_as_it_was_kept() -> None:
    initial = {
        "heure_iso": "2026-06-10T06:40:00+02:00",
        HOURLY_KEY: hourly({12: 2.0}, {8: 1.0}, [50.0] * 24, {8: 1.0}, {12: 1.5}, {8: 40.0}),
    }
    found = first_forecast(initial)
    assert found is not None and found.grid_import is not None and found.co2_g_kwh is not None
    assert (found.first_hour, found.production[12], found.consumption[8]) == (7, 2.0, 1.0)
    assert (found.grid_import[8], found.co2_g_kwh[8]) == (1.0, 40.0)

    # Plan d'avant ce suivi : le réseau n'était pas gardé, il n'est pas reconstitué.
    before = first_forecast({**initial, HOURLY_KEY: hourly({12: 2.0}, {8: 1.0}, [50.0] * 24)})
    assert before is not None and before.grid_import is None and before.co2_g_kwh is None
    assert first_forecast({"production_totale": 3.0}) is None
    assert first_forecast(None) is None


def test_every_energy_of_the_day_so_far_is_compared_over_the_same_hours() -> None:
    # Par heure : 0,5 de soleil, 0,5 consommé, 0,3 acheté qui charge la batterie.
    first = initial()
    first[HOURLY_KEY] |= {"soutire": [0.3] * 24, "injecte": [0.0] * 24}
    hour = MeasuredHour(
        0.6, 0.5, 50.0, stored=0.2, charged=0.3, discharged=0.1, bought=0.4, sold=0.05
    )
    found = judge(first, dict.fromkeys(range(10), hour), today=True)

    lines = {line.key: (line.forecast, line.measured, line.percent) for line in found.compared}
    assert lines == {
        "production": (5.0, 6.0, 20.0),
        "consumption": (5.0, 5.0, 0.0),
        "grid_import": (3.0, 4.0, 33.333),
        "grid_export": (0.0, 0.5, None),
        "charge": (3.0, 3.0, 0.0),
        "discharge": (0.0, 1.0, None),
    }
    # Les mêmes chiffres que la précision, jamais un second calcul.
    solar = item_of(found, "production")
    assert lines["production"] == (solar.forecast, solar.measured, solar.percent)


def test_the_day_so_far_leaves_out_what_is_unknown() -> None:
    first = initial()
    # Échanges non gardés, batterie et réseau non mesurés : les deux énergies jugées seulement.
    assert [line.key for line in judge(first, measured(10), today=True).compared] == [
        "production",
        "consumption",
    ]
    first[HOURLY_KEY] |= {"soutire": [0.0] * 24, "injecte": [0.0] * 24}
    hour = MeasuredHour(0.5, 0.5, 50.0)
    found = judge(first, dict.fromkeys(range(10), hour), today=True)
    assert [line.key for line in found.compared] == ["production", "consumption"]
    # Une petite énergie face à la maison : en kWh, sans pourcentage.
    small = initial(production=0.05)
    assert judge(small, measured(10, production=0.1), today=True).compared[0].percent is None


def test_a_past_day_has_no_day_so_far() -> None:
    assert judge(initial(), measured()).compared == []
