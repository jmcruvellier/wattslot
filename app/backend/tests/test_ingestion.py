"""Ingestion en temps réel : filtre, unités, magasins par jour, abonnement auprès d'un faux HA."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import cast

import pytest

from tests.fake_home_assistant import (
    Subscriptions,
    default_responses,
    fake_home_assistant,
    running_client,
)
from wattslot.detection import DeviceKind, Role
from wattslot.home_assistant import HomeAssistantClient
from wattslot.home_model import HomeDevice, HomeModel, HomeSensor
from wattslot.ingestion import Ingestor, ReadingFilter, normalize, targets, wind_kmh
from wattslot.storage.database import open_database
from wattslot.storage.raw import RawStores, Reading

T0 = datetime(2026, 10, 15, 10, 0, tzinfo=UTC)

MODEL = HomeModel(
    devices=[
        HomeDevice(
            key="solar",
            kind=DeviceKind.SOLAR,
            name="PV",
            sensors=[
                HomeSensor(entity_id="sensor.pv_energy", role=Role.ENERGY_PRODUCED),
                HomeSensor(entity_id="sensor.pv_power", role=Role.POWER_PRODUCED),
            ],
        )
    ]
)


# --- Filtre et unités ----------------------------------------------------------------------


def test_power_is_kept_on_a_clear_change_or_once_a_minute() -> None:
    f = ReadingFilter()
    keep = [
        f.keep(Role.POWER_PRODUCED, "p", 1000.0, T0),  # premier relevé
        f.keep(Role.POWER_PRODUCED, "p", 1020.0, T0 + timedelta(seconds=10)),  # < 5 %
        f.keep(Role.POWER_PRODUCED, "p", 1200.0, T0 + timedelta(seconds=20)),  # variation nette
        f.keep(Role.POWER_PRODUCED, "p", 1201.0, T0 + timedelta(seconds=30)),
        f.keep(Role.POWER_PRODUCED, "p", 1202.0, T0 + timedelta(seconds=81)),  # une minute
    ]
    assert keep == [True, False, True, False, True]


def test_small_powers_use_an_absolute_deadband() -> None:
    f = ReadingFilter()
    f.keep(Role.POWER_CONSUMED, "p", 2.0, T0)

    assert not f.keep(Role.POWER_CONSUMED, "p", 9.0, T0 + timedelta(seconds=5))
    assert f.keep(Role.POWER_CONSUMED, "p", 13.0, T0 + timedelta(seconds=10))


def test_counters_at_most_once_a_minute_except_on_reset() -> None:
    f = ReadingFilter()
    keep = [
        f.keep(Role.ENERGY_PRODUCED, "e", 10.0, T0),
        f.keep(Role.ENERGY_PRODUCED, "e", 10.1, T0 + timedelta(seconds=30)),
        f.keep(Role.ENERGY_PRODUCED, "e", 10.2, T0 + timedelta(seconds=61)),
        f.keep(Role.ENERGY_PRODUCED, "e", 10.2, T0 + timedelta(seconds=200)),  # inchangé
        f.keep(Role.ENERGY_PRODUCED, "e", 0.0, T0 + timedelta(seconds=210)),  # remise à zéro
    ]
    assert keep == [True, False, True, False, True]


def test_the_last_increment_of_a_counter_is_written_once_its_minute_has_passed() -> None:
    """Fin d'un cycle : le compteur change 40 s après le dernier relevé retenu, puis ne bouge
    plus. Ce dernier incrément était perdu jusqu'au prochain changement, parfois des heures
    après ; il est rendu dès que sa minute est passée (ou à l'arrêt)."""
    f = ReadingFilter()
    f.keep(Role.ENERGY_CONSUMED, "e", 1.00, T0)
    assert not f.keep(Role.ENERGY_CONSUMED, "e", 1.02, T0 + timedelta(seconds=40))

    assert f.due(T0 + timedelta(seconds=50)) == []  # minute pas encore passée
    assert f.due(T0 + timedelta(seconds=70)) == [("e", 1.02, T0 + timedelta(seconds=40))]
    assert f.due(T0 + timedelta(seconds=200)) == []  # rendu une seule fois

    # Un relevé retenu ensuite remplace l'attente ; à l'arrêt, ce qui reste est rendu.
    assert not f.keep(Role.ENERGY_CONSUMED, "e", 1.03, T0 + timedelta(seconds=80))
    assert f.keep(Role.ENERGY_CONSUMED, "e", 1.05, T0 + timedelta(seconds=110))
    assert f.pending() == []
    assert not f.keep(Role.ENERGY_CONSUMED, "e", 1.06, T0 + timedelta(seconds=120))
    assert f.pending() == [("e", 1.06, T0 + timedelta(seconds=120))]


@pytest.mark.parametrize(
    ("role", "raw", "unit", "expected"),
    [
        (Role.ENERGY_PRODUCED, "1500", "Wh", 1.5),
        (Role.ENERGY_IMPORTED, "2.5", "kWh", 2.5),
        (Role.POWER_CONSUMED, "1.2", "kW", 1200.0),
        (Role.STATE_OF_CHARGE, "55", "%", 55.0),
        (Role.POWER_PRODUCED, "unavailable", "W", None),
        (Role.ENERGY_PRODUCED, "12", "GJ", None),
        (Role.POWER_PRODUCED, "nan", "W", None),
    ],
)
def test_normalize(role: Role, raw: str, unit: str, expected: float | None) -> None:
    assert normalize(role, raw, unit) == expected


def test_targets_come_from_the_home_model() -> None:
    found = targets(MODEL)

    assert set(found) == {"sensor.pv_energy", "sensor.pv_power"}
    assert found["sensor.pv_power"].role is Role.POWER_PRODUCED
    assert found["sensor.pv_power"].sensor_iri.endswith("/sensor/solar/sensor-pv-power")


# --- Magasins par jour -----------------------------------------------------------------------


def test_readings_go_to_the_local_day(tmp_path: Path) -> None:
    stores = RawStores(tmp_path, "Europe/Paris")
    late = datetime(2026, 10, 15, 21, 59, tzinfo=UTC)  # 23h59 à Paris
    early = datetime(2026, 10, 15, 22, 1, tzinfo=UTC)  # 0h01 à Paris, le 16

    written = stores.write(
        [Reading("sensor.x", "urn:s", 1.0, late), Reading("sensor.x", "urn:s", 2.0, early)]
    )

    assert written == 2
    assert stores.days() == [date(2026, 10, 15), date(2026, 10, 16)]
    assert stores.count(date(2026, 10, 15)) == 1
    assert stores.count(date(2026, 10, 16)) == 1


def test_removing_a_day_removes_its_folder(tmp_path: Path) -> None:
    stores = RawStores(tmp_path)
    stores.write([Reading("sensor.x", "urn:s", 1.0, T0)])

    stores.remove_day(T0.date())

    assert stores.days() == []


# --- Abonnement auprès d'un faux HA ------------------------------------------------------------


def _responses() -> dict[str, object]:
    responses = default_responses()
    responses["get_states"] = [
        {
            "entity_id": "sensor.pv_energy",
            "state": "1500",
            "attributes": {"unit_of_measurement": "Wh"},
            "lc": T0.timestamp(),
        },
        {
            "entity_id": "sensor.pv_power",
            "state": "800",
            "attributes": {"unit_of_measurement": "W"},
            "lc": T0.timestamp(),
        },
        {"entity_id": "sensor.not_followed", "state": "1", "attributes": {}},
    ]
    return responses


def test_ingests_followed_entities_into_the_day_store(tmp_path: Path) -> None:
    subscriptions = Subscriptions()

    async def scenario() -> tuple[object, int]:
        handler = fake_home_assistant(_responses(), subscriptions)
        async with running_client(handler) as client:
            stores = RawStores(tmp_path)
            ingestor = Ingestor(client, stores)
            await ingestor.start(MODEL)
            async with asyncio.timeout(5):
                while ingestor.status().received < 2:
                    await asyncio.sleep(0.01)
            later = (T0 + timedelta(seconds=30)).timestamp()
            await subscriptions.push({"c": {"sensor.pv_power": {"+": {"s": "1500", "lu": later}}}})
            async with asyncio.timeout(5):
                while ingestor.status().received < 3:
                    await asyncio.sleep(0.01)
            await ingestor.stop()
            return ingestor.status(), stores.count(T0.date())

    status, stored = asyncio.run(scenario())

    by_entity = {e.entity_id: e for e in status.entities}  # type: ignore[attr-defined]
    assert set(by_entity) == {"sensor.pv_energy", "sensor.pv_power"}
    assert by_entity["sensor.pv_energy"].last_value == 1.5  # Wh → kWh
    assert by_entity["sensor.pv_power"].last_value == 1500.0
    assert status.written == 3  # type: ignore[attr-defined]
    assert stored == 3


# --- Reprise après coupure -------------------------------------------------------------------


def _backfill_responses(last: datetime) -> dict[str, object]:
    responses = _responses()
    before = (last - timedelta(hours=1)).timestamp()  # états actuels plus anciens que la reprise
    for state in responses["get_states"]:  # type: ignore[attr-defined]
        state["lc"] = before
    responses["history/history_during_period"] = {
        "sensor.pv_power": [
            {"s": "800", "lu": last.timestamp()},  # déjà écrit avant la coupure
            {"s": "900", "lu": (last + timedelta(minutes=1)).timestamp()},
            {"s": "2000", "lu": (last + timedelta(minutes=2)).timestamp()},
        ],
        # Pas encore suivie avant la coupure : relève de la reprise de l'historique (lot 1.3).
        "sensor.pv_energy": [{"s": "1600", "lu": last.timestamp()}],
    }
    return responses


def test_backfills_the_gap_left_by_an_outage(tmp_path: Path) -> None:
    last = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    database = open_database(tmp_path)
    with database:
        database.execute(
            "INSERT INTO ingestion_state VALUES (?, ?, ?)",
            ("sensor.pv_power", last.isoformat(), 800.0),
        )

    async def scenario() -> tuple[object, int]:
        handler = fake_home_assistant(_backfill_responses(last))
        async with running_client(handler) as client:
            stores = RawStores(tmp_path)
            ingestor = Ingestor(client, stores, database)
            await ingestor.start(MODEL)
            async with asyncio.timeout(5):
                while ingestor.status().last_backfill_at is None:
                    await asyncio.sleep(0.01)
            await ingestor.stop()
            return ingestor.status(), sum(stores.count(day) for day in stores.days())

    status, stored = asyncio.run(scenario())

    assert status.backfilled == 2  # type: ignore[attr-defined]
    assert stored == 2 + 2  # deux relevés repris, plus les deux états reçus à l'abonnement
    row = database.execute(
        "SELECT last_time, last_value FROM ingestion_state WHERE entity_id = 'sensor.pv_power'"
    ).fetchone()
    assert datetime.fromisoformat(row[0]) == last + timedelta(minutes=2)
    assert row[1] == 2000.0


def test_first_start_records_the_last_written_reading(tmp_path: Path) -> None:
    database = open_database(tmp_path)

    async def scenario() -> object:
        handler = fake_home_assistant(_responses())
        async with running_client(handler) as client:
            ingestor = Ingestor(client, RawStores(tmp_path), database)
            await ingestor.start(MODEL)
            async with asyncio.timeout(5):
                while ingestor.status().received < 2:
                    await asyncio.sleep(0.01)
            await ingestor.stop()  # écrit la file
            return ingestor.status()

    status = asyncio.run(scenario())

    assert status.backfilled == 0  # type: ignore[attr-defined]
    assert status.last_backfill_at is None  # type: ignore[attr-defined]
    rows = dict(database.execute("SELECT entity_id, last_value FROM ingestion_state"))
    assert rows == {"sensor.pv_energy": 1.5, "sensor.pv_power": 800.0}


def test_restart_state_is_saved_every_few_minutes_and_on_close(tmp_path: Path) -> None:
    from datetime import timedelta

    from wattslot.ingestion import STATE_INTERVAL, Ingestor
    from wattslot.storage.raw import RawStores, Reading

    database = open_database(tmp_path)
    ingestor = Ingestor(None, RawStores(tmp_path), database)  # type: ignore[arg-type]
    start = datetime(2026, 10, 16, 8, tzinfo=UTC)

    def reading(minutes: int) -> Reading:
        return Reading("sensor.p", "http://example.org/p", 1.0, start + timedelta(minutes=minutes))

    def saved() -> str | None:
        row = database.execute("SELECT last_time FROM ingestion_state").fetchone()
        return row[0] if row else None

    ingestor.write_batch([reading(0)], start)  # premier lot : en base aussitôt
    assert saved() == start.isoformat()
    ingestor.write_batch([reading(1)], start + timedelta(minutes=1))
    assert saved() == start.isoformat()  # pas avant STATE_INTERVAL
    ingestor.write_batch([reading(6)], start + STATE_INTERVAL + timedelta(minutes=1))
    assert saved() == (start + timedelta(minutes=6)).isoformat()
    ingestor.write_batch([reading(7)], start + STATE_INTERVAL + timedelta(minutes=2))
    ingestor.close()
    assert saved() == (start + timedelta(minutes=7)).isoformat()


def test_a_stable_value_still_counts_as_a_sign_of_life(tmp_path: Path) -> None:
    """HA ne renvoie pas aux abonnés une valeur inchangée : le ``last_reported`` de son
    instantané dit qu'une prise à 0 W ou un compteur à l'arrêt envoie encore ses relevés."""
    from types import SimpleNamespace

    from wattslot.home_assistant import HomeSnapshot
    from wattslot.ingestion import EntityStatus

    old, recent = T0 - timedelta(days=3), T0 - timedelta(minutes=5)
    states = {
        "sensor.plug_power": {
            "entity_id": "sensor.plug_power",
            "state": "0",
            "last_changed": old.isoformat(),
            "last_updated": old.isoformat(),
            "last_reported": recent.isoformat(),
        },
        "sensor.meter": {"entity_id": "sensor.meter", "last_updated": "pas une date"},
    }
    client = SimpleNamespace(
        snapshot=HomeSnapshot(states=states), subscription_error=lambda name: None
    )
    ingestor = Ingestor(client, RawStores(tmp_path))  # type: ignore[arg-type]
    ingestor._counters.entities = {
        "sensor.plug_power": EntityStatus(
            entity_id="sensor.plug_power", role=Role.POWER_CONSUMED, last_time=old
        ),
        "sensor.meter": EntityStatus(
            entity_id="sensor.meter", role=Role.ENERGY_CONSUMED, last_time=old
        ),
        "sensor.gone": EntityStatus(entity_id="sensor.gone", role=Role.ENERGY_CONSUMED),
    }

    seen = {e.entity_id: e.last_seen for e in ingestor.status().entities}

    assert seen == {"sensor.gone": None, "sensor.meter": old, "sensor.plug_power": recent}


def test_only_a_suspicious_frozen_value_is_silent() -> None:
    """HA ne réécrit pas une valeur MQTT inchangée : une prise à 0 W au repos ressemble à une
    prise morte. Seules les valeurs figées suspectes sont retenues."""
    from wattslot.ingestion import EntityStatus, IngestionStatus, silent_entities

    now = T0
    old = now - timedelta(days=2)

    def entity(
        name: str, role: Role, value: float | None, device: str, seen: datetime | None = old
    ) -> EntityStatus:
        return EntityStatus(
            entity_id=name, role=role, device=device, last_value=value, last_time=seen
        )

    status = IngestionStatus(
        running=True,
        entities=[
            entity("idle_power", Role.POWER_CONSUMED, 0.0, "dishwasher"),
            entity("idle_energy", Role.ENERGY_CONSUMED, 12.3, "dishwasher"),
            entity("stuck_power", Role.POWER_CONSUMED, 1500.0, "heater"),
            entity("stuck_energy", Role.ENERGY_CONSUMED, 40.0, "heater"),
            entity("export", Role.ENERGY_EXPORTED, 7.0, "grid"),
            entity("never", Role.ENERGY_CONSUMED, None, "plug", seen=None),
            entity("soc", Role.STATE_OF_CHARGE, 12.0, "battery"),
            entity("fresh", Role.POWER_CONSUMED, 800.0, "dryer", seen=now - timedelta(hours=1)),
            entity("written_today", Role.POWER_CONSUMED, 900.0, "oven"),
        ],
        received=0,
        written=0,
        pending=0,
    )

    found = silent_entities(status, {"written_today": 3}, now)

    assert found == ["stuck_power", "stuck_energy", "never", "soc"]
    assert silent_entities(None, {}, now) == []


class _BrokenClient:
    """Connexion fermée en route : le désabonnement échoue."""

    async def unsubscribe(self, name: str) -> None:
        raise ConnectionError("fermée")


def test_stopping_writes_the_queue_even_if_unsubscribing_fails(tmp_path: Path) -> None:
    database = open_database(tmp_path)
    stores = RawStores(tmp_path)
    ingestor = Ingestor(cast(HomeAssistantClient, _BrokenClient()), stores, database)
    moment = datetime.now(UTC).replace(microsecond=0)
    ingestor._queue = [Reading("sensor.pv_power", "urn:sensor:pv", 800.0, moment)]

    asyncio.run(ingestor.stop())

    assert sum(stores.count(day) for day in stores.days()) == 1
    rows = dict(database.execute("SELECT entity_id, last_value FROM ingestion_state"))
    assert rows == {"sensor.pv_power": 800.0}


def test_ready_only_once_the_gap_of_the_current_session_is_filled(tmp_path: Path) -> None:
    """L'agrégation attend ``ready`` : pas avant la connexion à HA et la reprise du trou, ni
    après une reconnexion dont la reprise n'a pas encore tourné."""
    last = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    database = open_database(tmp_path)
    with database:
        database.execute(
            "INSERT INTO ingestion_state VALUES (?, ?, ?)",
            ("sensor.pv_power", last.isoformat(), 800.0),
        )

    async def scenario() -> list[bool]:
        seen: list[bool] = []
        handler = fake_home_assistant(_backfill_responses(last))
        async with running_client(handler) as client:
            ingestor = Ingestor(client, RawStores(tmp_path), database)
            seen.append(ingestor.ready)  # pas encore démarrée
            await ingestor.start(MODEL)
            async with asyncio.timeout(5):
                while ingestor.status().last_backfill_at is None:
                    await asyncio.sleep(0.01)
                while not ingestor.ready:
                    await asyncio.sleep(0.01)
            seen.append(ingestor.ready)  # trou comblé
            client.sessions += 1  # reconnexion : rappels de connexion pas encore passés
            seen.append(ingestor.ready)
            await ingestor.stop()
        return seen

    assert asyncio.run(scenario()) == [False, True, False]


def test_a_new_backfill_waits_for_the_previous_one(tmp_path: Path) -> None:
    """Reconnexion pendant une reprise : la nouvelle attend la précédente au lieu de tourner en
    même temps qu'elle (deux fils qui écrivent le brut et l'état de reprise)."""
    ingestor = Ingestor(cast(HomeAssistantClient, _BrokenClient()), RawStores(tmp_path))
    order: list[str] = []

    async def scenario() -> None:
        release = asyncio.Event()

        async def first() -> None:
            await release.wait()
            order.append("première")

        async def fill() -> None:
            order.append("seconde")

        ingestor._fill_gap = fill  # type: ignore[method-assign]
        previous = asyncio.create_task(first())
        second = asyncio.create_task(ingestor._backfill(1, previous))
        await asyncio.sleep(0.01)
        assert order == []  # la seconde attend
        release.set()
        await second

    asyncio.run(scenario())

    assert order == ["première", "seconde"]


def test_the_queue_does_not_grow_without_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Écriture impossible (disque plein…) : les lots remis en file sont bornés, les plus
    anciens abandonnés plutôt que de remplir la mémoire."""
    monkeypatch.setattr("wattslot.ingestion.QUEUE_MAX", 5)
    ingestor = Ingestor(cast(HomeAssistantClient, _BrokenClient()), RawStores(tmp_path))
    moment = datetime.now(UTC).replace(microsecond=0)
    ingestor._queue = [
        Reading("sensor.p", "urn:sensor:p", float(i), moment + timedelta(seconds=i))
        for i in range(8)
    ]

    def fail(batch: list[Reading], now: datetime | None = None) -> int:
        raise OSError("disque plein")

    ingestor.write_batch = fail  # type: ignore[method-assign]
    asyncio.run(ingestor._flush_queue())

    assert [r.value for r in ingestor._queue] == [3.0, 4.0, 5.0, 6.0, 7.0]


# --- Statistiques externes du tableau Énergie (issue #224) -----------------------------------

STATISTIC = "linky:grid_import"
MODEL_WITH_STATISTIC = HomeModel(
    devices=[
        *MODEL.devices,
        HomeDevice(
            key="grid",
            kind=DeviceKind.GRID,
            name="Grid",
            sensors=[HomeSensor(entity_id=STATISTIC, role=Role.ENERGY_IMPORTED)],
        ),
    ]
)


def test_an_external_statistic_stays_out_of_the_subscription(tmp_path: Path) -> None:
    """HA refuse tout ``subscribe_entities`` pour un seul identifiant qui n'est pas une entité :
    la statistique externe n'y est pas, les autres capteurs reçoivent leurs relevés, et elle
    reste suivie pour la reprise de son historique."""

    async def scenario() -> object:
        async with running_client(fake_home_assistant(_responses())) as client:
            ingestor = Ingestor(client, RawStores(tmp_path))
            await ingestor.start(MODEL_WITH_STATISTIC)
            async with asyncio.timeout(5):
                while ingestor.status().received < 2:
                    await asyncio.sleep(0.01)
            assert STATISTIC in ingestor.targets
            await ingestor.stop()
            return ingestor.status()

    status = asyncio.run(scenario())

    by_entity = {e.entity_id: e for e in status.entities}  # type: ignore[attr-defined]
    assert not by_entity[STATISTIC].live
    assert by_entity["sensor.pv_power"].live
    assert status.subscription_error is None  # type: ignore[attr-defined]


def test_a_refused_subscription_is_reported_without_failing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Abonnement refusé (ici, une statistique tenue pour une entité) : l'enregistrement de la
    maison n'échoue pas, et le refus est dans l'état de l'ingestion."""
    import wattslot.ingestion as ingestion

    monkeypatch.setattr(ingestion, "is_entity_id", lambda identifier: True)

    async def scenario() -> object:
        async with running_client(fake_home_assistant(_responses())) as client:
            ingestor = Ingestor(client, RawStores(tmp_path))
            await ingestor.start(MODEL)
            await ingestor.reload(MODEL_WITH_STATISTIC)  # PUT /api/home, HA connecté
            status = ingestor.status()
            await ingestor.stop()
            return status

    status = asyncio.run(scenario())

    assert "invalid_format" in (status.subscription_error or "")  # type: ignore[attr-defined]


def test_an_external_statistic_is_never_silent() -> None:
    from wattslot.ingestion import EntityStatus, IngestionStatus, silent_entities

    status = IngestionStatus(
        running=True,
        entities=[EntityStatus(entity_id=STATISTIC, role=Role.ENERGY_IMPORTED, live=False)],
        received=0,
        written=0,
        pending=0,
    )

    assert silent_entities(status, {}, T0) == []


def test_a_lost_entity_is_told_apart_from_an_idle_one(tmp_path: Path) -> None:
    from types import SimpleNamespace

    from wattslot.home_assistant import HomeSnapshot

    model = HomeModel(
        devices=[
            HomeDevice(
                key=key,
                kind=DeviceKind.OTHER_LOAD,
                name=key,
                sensors=[HomeSensor(entity_id=f"sensor.{key}", role=Role.ENERGY_CONSUMED)],
            )
            for key in ("idle", "lost", "gone")
        ]
    )
    states = {f"sensor.{key}": {"state": "1"} for key in ("idle", "lost")}
    client = SimpleNamespace(snapshot=HomeSnapshot(states=states))
    database = open_database(tmp_path)
    ingestor = Ingestor(client, RawStores(tmp_path), database)  # type: ignore[arg-type]
    ingestor._targets = targets(model)
    from wattslot.ingestion import EntityStatus

    ingestor._counters.entities = {
        e: EntityStatus(entity_id=e, role=Role.ENERGY_CONSUMED) for e in ingestor._targets
    }
    units = {"unit_of_measurement": "kWh"}
    stamp = T0.timestamp()
    ingestor.on_event(
        {"a": {f"sensor.{k}": {"s": "1", "a": units, "lu": stamp} for k in ("idle", "lost")}}
    )
    assert ingestor.absent(ingestor._targets) == {
        "sensor.gone": datetime.min.replace(tzinfo=UTC)  # inconnu de HA, jamais lu
    }

    ingestor.on_event({"c": {"sensor.lost": {"+": {"s": "unavailable", "lu": stamp + 60}}}})
    assert ingestor.absent(ingestor._targets)["sensor.lost"] == T0
    assert "sensor.idle" not in ingestor.absent(ingestor._targets)

    ingestor.on_event({"c": {"sensor.lost": {"+": {"s": "1.2", "lu": stamp + 120}}}})
    assert "sensor.lost" not in ingestor.absent(ingestor._targets)


def test_the_weather_follows_each_change_without_a_computation(tmp_path: Path) -> None:
    from types import SimpleNamespace

    asked: list[tuple[str, list[str]]] = []

    async def subscribe(name: str, _: str, __: object, entity_ids: list[str]) -> None:
        asked.append((name, entity_ids))

    async def unsubscribe(name: str) -> None:
        asked.append((name, []))

    client = SimpleNamespace(subscribe=subscribe, unsubscribe=unsubscribe)
    ingestor = Ingestor(client, RawStores(tmp_path))  # type: ignore[arg-type]
    asyncio.run(ingestor.follow_weather("weather.home"))
    stamp = T0.timestamp()

    def now() -> tuple[str | None, float | None, datetime] | None:
        found = ingestor.weather_now
        return (found.condition, found.temperature, found.at) if found else None

    assert now() is None
    ingestor.on_weather(
        {"a": {"weather.home": {"s": "sunny", "a": {"temperature": 15.0}, "lc": stamp}}}
    )
    assert now() == ("sunny", 15.0, T0)
    # Différence : la température seule change, le ciel reste ; l'heure est celle de HA.
    ingestor.on_weather(
        {"c": {"weather.home": {"+": {"a": {"temperature": 12}, "lu": stamp + 600}}}}
    )
    assert now() == ("sunny", 12.0, T0 + timedelta(minutes=10))
    # Indisponible : le dernier relevé reste, avec son heure, sans être rajeuni.
    ingestor.on_weather({"c": {"weather.home": {"+": {"s": "unavailable", "lu": stamp + 900}}}})
    assert now() == ("sunny", 12.0, T0 + timedelta(minutes=10))
    # Le vent suit, dans l'unité de l'entité, que les différences ne répètent pas.
    assert ingestor.weather_now is not None and ingestor.weather_now.wind_kmh is None
    for attributes in ({"wind_speed": 10, "wind_speed_unit": "m/s"}, {"temperature": 11}):
        ingestor.on_weather({"c": {"weather.home": {"+": {"a": attributes, "lu": stamp + 950}}}})
        assert ingestor.weather_now.wind_kmh == 36.0
    ingestor.on_weather({"c": {"weather.home": {"+": {"a": {"wind_speed": 5}, "lu": stamp + 960}}}})
    assert ingestor.weather_now.wind_kmh == 18.0
    asyncio.run(ingestor.follow_weather(None))
    assert now() is None
    assert asked == [("météo", ["weather.home"]), ("météo", [])]


def test_the_home_time_zone_is_known_before_home_assistant_answers(tmp_path: Path) -> None:
    """Après un redémarrage, un écran ouvert avant la connexion découpait ses journées en UTC."""
    database = open_database(tmp_path)

    async def scenario() -> None:
        async with running_client(fake_home_assistant(default_responses())) as client:
            first = Ingestor(client, RawStores(tmp_path), database)
            await first.start(HomeModel(devices=[]))
            await first.stop()
            stores = RawStores(tmp_path)
            assert str(stores.zone) == "UTC"
            Ingestor(client, stores, database)  # pas encore démarré : HA n'a rien dit
            assert str(stores.zone) == "Europe/Paris"
            with database:
                database.execute("UPDATE app_settings SET value = 'Inconnu/Ailleurs'")
            stores = RawStores(tmp_path)
            Ingestor(client, stores, database)
            assert str(stores.zone) == "UTC"

    asyncio.run(scenario())


def test_wind_is_read_in_every_unit_of_home_assistant() -> None:
    def read(speed: object, unit: str | None) -> float | None:
        return wind_kmh({"wind_speed": speed}, unit)

    assert read(20, "km/h") == read(20, None) == 20.0
    assert (read(10, "mph"), read(10, "kn")) == (16.1, 18.5)
    assert read(6, "Beaufort") == 44.2
    assert [read(20, "furlong"), read(None, "km/h"), read(True, "km/h")] == [None, None, None]
