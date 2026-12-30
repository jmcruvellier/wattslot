"""Équipements branchés derrière un autre : chaque énergie comptée une seule fois."""

import asyncio
import sqlite3
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast

import pytest

from tests.fake_home_assistant import (
    ENERGY_PREFERENCES,
    default_responses,
    fake_home_assistant,
    running_client,
)
from tests.test_house_history import GRID, WASHER, at, device, house
from wattslot import house_history, upstream
from wattslot.aggregation import HOUR, Aggregate
from wattslot.detection import DeviceKind, Role
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.house_history import Flow, House, attribute, unchanged_since

UPS, SERVER, DISK = (
    device(key, DeviceKind.OTHER_LOAD, Role.ENERGY_CONSUMED) for key in ("ups", "server", "disk")
)


def stats(**above: str) -> dict[str, str]:
    return {f"sensor.{own}": f"sensor.{other}" for own, other in above.items()}


def database() -> sqlite3.Connection:
    found = sqlite3.connect(":memory:")
    found.execute("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)")
    return found


def test_links_come_from_the_energy_dashboard() -> None:
    preferences = {
        "device_consumption": [
            {"stat_consumption": "sensor.ups"},
            {"stat_consumption": "sensor.server", "included_in_stat": "sensor.ups"},
            {"stat_consumption": "sensor.disk", "included_in_stat": None},
        ]
    }
    assert upstream.declared(preferences) == {"sensor.server": "sensor.ups"}
    assert upstream.declared({}) == {}


def test_the_last_known_links_are_kept_without_home_assistant() -> None:
    kept = database()
    linked = {
        "device_consumption": [
            {"stat_consumption": "sensor.server", "included_in_stat": "sensor.ups"}
        ]
    }
    home = HomeModel(devices=[UPS, SERVER])

    assert upstream.attached(home, None, kept).upstream == {}
    assert upstream.attached(home, linked, kept).upstream == {"server": "ups"}
    assert upstream.attached(home, None, kept).upstream == {"server": "ups"}
    # Retiré dans HA : oublié aussi.
    assert upstream.attached(home, {"device_consumption": []}, kept).upstream == {}
    assert upstream.attached(home, None, kept).upstream == {}
    assert "upstream" not in home.model_dump()


@pytest.mark.parametrize(
    ("above", "expected"),
    [
        ({"disk": "server", "server": "ups"}, {"disk": "server", "server": "ups"}),
        # Un appareil de HA absent de WattSlot est traversé.
        ({"disk": "strip", "strip": "ups"}, {"disk": "ups"}),
        ({"disk": "strip"}, {}),
        # Boucles : sur soi, à deux, et derrière une boucle.
        ({"disk": "disk"}, {}),
        ({"disk": "server", "server": "disk"}, {}),
        ({"disk": "server", "server": "ups", "ups": "server"}, {"disk": "server"}),
    ],
)
def test_nearest_known_device(above: dict[str, str], expected: dict[str, str]) -> None:
    home = HomeModel(devices=[UPS, SERVER, DISK])
    assert upstream.links(home, stats(**above)) == expected


def test_a_device_with_two_meters_is_attached_only_if_both_are() -> None:
    double = HomeDevice(
        key="double",
        kind=DeviceKind.OTHER_LOAD,
        name="double",
        sensors=[
            HomeSensor(entity_id=f"sensor.{name}", role=Role.ENERGY_CONSUMED)
            for name in ("one", "two")
        ],
    )
    home = HomeModel(devices=[UPS, double])
    assert upstream.links(home, stats(one="ups")) == {}
    assert upstream.links(home, stats(one="ups", two="ups")) == {"double": "ups"}


def test_each_energy_is_counted_once_hour_by_hour() -> None:
    measured = {
        "ups": {1: 1.0, 2: 0.0},  # rien à 3 h
        "server": {1: 0.6, 2: 0.5, 3: 0.4},
        "disk": {1: 0.1, 3: 0.2, 4: 0.3},
        "washer": {1: 2.0},
    }
    found = upstream.counted(measured, {"server": "ups", "disk": "server"})

    # Un zéro mesuré compte ; seule une mesure absente laisse la place à celle d'après.
    assert found == {
        "ups": {1: 1.0, 2: 0.0},
        "server": {3: 0.4},
        "disk": {4: 0.3},
        "washer": {1: 2.0},
    }
    assert upstream.counted(measured, {}) == measured


def flows_of(*hours: int) -> list[Flow]:
    found = [Flow(at(hour), imported=2.0, exported=0.0) for hour in hours]
    attribute(found, 0.0, solar=False, battery=False)
    return found


def linked(*devices: HomeDevice, **above: str) -> House:
    found = house(GRID, *devices)
    found.home.upstream.update(above)
    return found


def series(**hours: float) -> dict[datetime, float]:
    return {at(int(h[1:])).astimezone(UTC): kwh for h, kwh in hours.items()}


def energies(home: House, flows: list[Flow], measured: dict[str, Any]) -> dict[str, Any]:
    return {d.key: d for d in house_history.device_energies(home, flows, measured, {})}


def rest(home: House, flows: list[Flow], measured: dict[str, Any]) -> float:
    found = house_history.unmeasured(
        flows, upstream.counted(measured, home.home.upstream).values(), home
    )
    assert found is not None
    return found.energy_kwh


def test_the_total_and_the_rest_do_not_count_a_device_twice() -> None:
    home = linked(UPS, SERVER, WASHER, server="ups")
    flows = flows_of(12, 13)
    measured = {
        "ups": series(h12=1.0, h13=1.0),
        "server": series(h12=0.7, h13=0.7),
        "washer": series(h12=0.5),
    }
    found = energies(home, flows, measured)

    assert rest(home, flows, measured) == pytest.approx(4.0 - 2.5)
    # Chacun garde sa mesure entière ; seule sa part dans un total change.
    assert found["server"].energy_kwh == 1.4
    assert (found["server"].parent, found["server"].outside.energy_kwh) == ("ups", None)
    assert (found["ups"].parent, found["ups"].outside) == (None, None)
    assert found["ups"].undetailed_kwh == 0.6
    assert (found["ups"].partial_kwh, found["ups"].exceeded) == (None, False)
    assert (found["washer"].undetailed_kwh, found["washer"].outside) == (None, None)


def test_a_missing_upstream_measure_is_a_partial_total_not_a_measure() -> None:
    home = linked(UPS, SERVER, server="ups")
    flows = flows_of(12, 13)
    measured = {"ups": series(h12=1.0), "server": series(h12=0.7, h13=0.7)}
    found = energies(home, flows, measured)

    assert (found["ups"].energy_kwh, found["ups"].partial_kwh) == (1.0, 0.7)
    outside = found["server"].outside
    assert (outside.energy_kwh, outside.covered_kwh) == (0.7, 0.7)
    assert outside.cost_eur == pytest.approx(0.7 * 0.30)
    assert rest(home, flows, measured) == pytest.approx(4.0 - 1.7)

    nothing = energies(home, flows, measured | {"ups": {}})["ups"]
    assert (nothing.energy_kwh, nothing.partial_kwh, nothing.undetailed_kwh) == (None, 1.4, None)


def test_more_behind_than_the_upstream_device_is_told_and_nothing_is_adjusted() -> None:
    home = linked(UPS, SERVER, server="ups")
    flows = flows_of(12)
    found = energies(home, flows, {"ups": series(h12=0.5), "server": series(h12=0.9)})
    assert (found["ups"].exceeded, found["ups"].undetailed_kwh) == (True, None)
    assert (found["ups"].energy_kwh, found["server"].energy_kwh) == (0.5, 0.9)
    # Un léger dépassement n'est que l'écart de deux relevés.
    close = energies(home, flows, {"ups": series(h12=1.0), "server": series(h12=1.02)})
    assert (close["ups"].exceeded, close["ups"].undetailed_kwh) == (False, 0.0)


def test_several_levels() -> None:
    home = linked(UPS, SERVER, DISK, server="ups", disk="server")
    flows = flows_of(12)
    measured = {k: series(h12=v) for k, v in (("ups", 1.0), ("server", 0.6), ("disk", 0.2))}
    found = energies(home, flows, measured)
    assert (found["ups"].undetailed_kwh, found["server"].undetailed_kwh) == (0.4, 0.4)
    assert (found["disk"].parent, found["disk"].outside.energy_kwh) == ("server", None)
    assert rest(home, flows, measured) == pytest.approx(1.0)


class Days:
    """Compteur d'un appareil : l'énergie de chaque jour, à midi ; zéro mesuré sinon."""

    def __init__(self, used: dict[date, float], until: date) -> None:
        self.used, self.until = used, until

    def hour_energy(self, entity_id: str, start: datetime, end: datetime) -> dict[datetime, float]:
        found = {}
        moment = start.astimezone(UTC)
        while moment < end:
            if moment.date() <= self.until:
                found[moment] = self.used.get(moment.date(), 0.0) if moment.hour == 12 else 0.0
            moment += timedelta(hours=1)
        return found

    def read(self, entity_id: str, period: str, start: datetime, end: datetime) -> list[Aggregate]:
        return [
            Aggregate(entity_id=entity_id, period=HOUR, start=moment, energy_kwh=kwh)
            for moment, kwh in self.hour_energy(entity_id, start, end).items()
        ]


NOW = date(2026, 6, 20)


def frozen(last: date, days: int = 40, step: int = 1, until: date = NOW) -> date | None:
    home = house(SERVER)
    used = {last - timedelta(days=n): 0.2 for n in range(0, days, step)}
    home = replace(home, reader=cast(Any, Days(used, until)))
    return unchanged_since(home, SERVER, NOW, date(2026, 1, 1))


def test_a_counter_that_stopped_after_daily_use_is_told() -> None:
    last = date(2026, 5, 10)
    assert frozen(last) == last
    # Moins de quatorze jours, un appareil qui sert de temps en temps, ou jamais servi.
    assert frozen(NOW - timedelta(days=10)) is None
    assert frozen(last, step=7) is None
    assert frozen(last, days=0) is None
    # Plus aucune mesure : absente, pas inchangée.
    assert frozen(last, until=date(2026, 5, 12)) is None


def test_the_energy_dashboard_is_read_again_and_its_change_is_told() -> None:
    responses = default_responses()
    told = []

    async def run() -> None:
        async def changed() -> None:
            told.append(True)

        async with running_client(fake_home_assistant(responses)) as client:
            client.on_energy_changed(changed)
            await client.refresh_energy()
            assert not told
            responses["energy/get_prefs"] = {
                **ENERGY_PREFERENCES,
                "device_consumption": [{"stat_consumption": "sensor.ups"}],
            }
            await client.refresh_energy()
            assert client.energy_preferences == responses["energy/get_prefs"]
            responses["energy/get_prefs"] = {"error": "unknown_command"}
            await client.refresh_energy()  # refusé : le dernier connu reste
            assert client.energy_preferences is not None

    asyncio.run(run())
    assert len(told) == 1
