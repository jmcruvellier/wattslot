"""Puissances de l'instant, lues en mémoire.

Home Assistant pousse chaque changement d'état à l'ingestion ; le filtre du brut n'en garde qu'une
partie, et « En ce moment » n'en montrait que la moyenne du dernier quart d'heure clos : 15 à
30 minutes de retard (28/12/2026). Ici, les mêmes changements, gardés un quart d'heure en mémoire :
rien n'est demandé à Home Assistant, ni écrit, ni recalculé à chaque lecture.

- Capteur de puissance : sa dernière valeur. Ceux du réseau et de la batterie viennent du tableau
  Énergie (``stat_rate``), par un second abonnement ; leurs valeurs ne sont pas conservées.
  Leur sens y est souvent déclaré à l'envers : les compteurs du même équipement le vérifient
  (``Directions``).
- Compteur seul : puissance moyenne sur la plus courte durée où il a assez avancé pour sa
  résolution, au plus un quart d'heure. Elle est rendue avec sa durée, jamais comme instantanée.
- Maison : bilan des autres mesures, toutes sur la même durée. Un bilan négatif au-delà de la
  précision des capteurs n'est pas corrigé : ses mesures ne vont pas ensemble, rien n'est dit.

Home Assistant ne renvoie pas une valeur inchangée : une valeur ancienne n'est donc pas forcément
périmée. Une puissance nulle reste une mesure ; une puissance non nulle qui n'a pas bougé depuis
``OLD_AFTER`` est rendue avec son âge (``old``).
"""

import asyncio
import json
import logging
import math
import sqlite3
from collections import deque
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from typing import Any

from fastapi import APIRouter, Request
from pydantic import BaseModel

from wattslot import home_model
from wattslot.daylight import night_at
from wattslot.detection import POWER_ROLES, DeviceKind, Role
from wattslot.home_assistant import HomeSnapshot
from wattslot.home_model import HomeDevice, HomeModel

logger = logging.getLogger(__name__)

KEPT = timedelta(minutes=15)  # la plus longue moyenne : le quart d'heure d'avant
SHORTEST = timedelta(minutes=1)
# Pas du compteur à parcourir : la puissance est juste à un pas près, 20 % au plus.
STEPS = 5
POINTS_MAX = 1000  # par capteur : un relevé par seconde pendant un quart d'heure
OLD_AFTER = timedelta(minutes=10)
SILENT_AFTER = timedelta(minutes=30)  # maison muette : plus aucune puissance n'est dite
CUT_AFTER = timedelta(minutes=2)
STILL_W = 30.0
ZERO_W = 1.0
# Sens d'un capteur de puissance : avances de compteur concordantes pour en changer, et au plus
# retenues (un sens établi résiste à quelques avances contraires).
DIRECTION_PROOFS, DIRECTION_MEMORY = 2, 4
# Avances de compteur sans verdict, étalées sur cette durée au moins, au bout desquelles on cesse
# d'attendre : ces compteurs ne permettent pas de vérifier le sens (pas de 1 kWh, relevés trop en
# retard).
DIRECTION_TRIES, DIRECTION_WAIT = 5, timedelta(hours=1)
# Capteurs reconnus de sens inverse, et capteurs dont le sens déclaré est gardé (listes JSON dans
# ``app_settings``).
DIRECTIONS_KEY = "inverted_power_sensors"
CHECKED_KEY = "checked_power_sensors"
ABSURD_W = 43_000.0  # au-delà d'un raccordement domestique : compteur remplacé ou faux saut

IN, OUT = 1, -1
GRID = {Role.ENERGY_IMPORTED: IN, Role.ENERGY_EXPORTED: OUT}
BATTERY = {Role.ENERGY_CHARGED: IN, Role.ENERGY_DISCHARGED: OUT}
SOLAR = {Role.ENERGY_PRODUCED: IN}
APPLIANCE = {Role.ENERGY_CONSUMED: IN}

Point = tuple[datetime, float]


class Recent:
    """Les derniers relevés de chaque capteur, en mémoire."""

    def __init__(self) -> None:
        self._points: dict[str, deque[Point]] = {}
        self._lost: set[str] = set()
        self._seeded: set[str] = set()
        self.seeding = asyncio.Lock()  # reprise des relevés d'avant l'abonnement en cours

    def note(self, entity_id: str, value: float | None, time: datetime) -> None:
        """Relevé reçu ; ``None`` : capteur indisponible, sa dernière valeur ne vaut plus."""
        if value is None:
            self._lost.add(entity_id)
            return
        self._lost.discard(entity_id)
        points = self._points.setdefault(entity_id, deque(maxlen=POINTS_MAX))
        if points and time <= points[-1][0]:
            if time == points[-1][0]:
                points[-1] = (time, value)
            return
        points.append((time, value))
        # Un point d'avant la durée gardée : la valeur au début de celle-ci.
        while len(points) > 2 and points[1][0] <= time - KEPT:
            points.popleft()

    def seed(self, entity_id: str, earlier: Iterable[Point]) -> None:
        """Relevés d'avant l'abonnement (démarrage) : de quoi ne pas attendre un quart d'heure."""
        points = self._points.get(entity_id)
        if not points:
            return
        first = points[0][0]
        for point in sorted((p for p in earlier if p[0] < first), reverse=True):
            points.appendleft(point)

    def unseeded(self) -> set[str]:
        """Capteurs reçus dont les relevés d'avant l'abonnement n'ont pas été repris ; une fois
        rendus, ils ne le sont plus."""
        found = set(self._points) - self._seeded
        self._seeded |= found
        return found

    def last(self, entity_id: str) -> Point | None:
        points = self._points.get(entity_id)
        return points[-1] if points else None

    def points(self, entity_id: str) -> list[Point]:
        return list(self._points.get(entity_id, ()))

    def lost(self, entity_id: str) -> bool:
        return entity_id in self._lost or entity_id not in self._points

    def heard(self) -> datetime | None:
        return max((points[-1][0] for points in self._points.values()), default=None)


class Reading(BaseModel):
    """D'où vient une puissance. ``at`` : dernier changement du capteur, ou fin de la moyenne."""

    at: datetime
    minutes: float | None = None  # moyenne sur cette durée ; aucune : capteur de puissance
    old: bool = False


class Power(BaseModel):
    power_w: int
    reading: Reading


class InstantBattery(BaseModel):
    key: str
    soc_percent: float | None = None
    stored_kwh: float | None = None
    power_w: int | None = None
    reading: Reading | None = None


class Instant(BaseModel):
    """Le moment. Une puissance absente n'est pas nulle : elle n'est pas mesurée."""

    moment: datetime  # heure du serveur : les âges s'y rapportent, pas à l'horloge de l'écran
    last_at: datetime | None = None  # rien de récent : dernier relevé de la maison
    # Dernier relevé reçu des panneaux, des batteries et du réseau : l'âge à montrer. Ce n'est pas
    # l'heure de cette réponse.
    heard_at: datetime | None = None
    production_w: int | None = None
    consumption_w: int | None = None
    battery_w: int | None = None  # positive en charge
    grid_w: int | None = None  # positive à l'achat
    soc_percent: float | None = None
    readings: dict[str, Reading] = {}  # sun, home, battery, grid
    batteries: list[InstantBattery] = []
    devices: dict[str, Power] = {}  # panneaux et appareils, par clé
    unsettled: bool = False  # les mesures de la maison ne vont pas ensemble à cet instant


@dataclass(frozen=True)
class Rate:
    """Capteur de puissance du tableau Énergie et le sens de sa valeur."""

    entity_id: str
    sign: int
    factor: float  # vers des watts


@dataclass(frozen=True)
class Flow:
    """Une grandeur de la maison : ses capteurs de puissance, ses compteurs, ou les deux."""

    rates: tuple[Rate, ...] = ()
    counters: tuple[tuple[str, int], ...] = ()  # (entité, sens)


@dataclass
class _Mean:
    watts: float
    start: datetime
    end: datetime
    error_w: float  # un pas de compteur sur cette durée


def rate_entities(snapshot: HomeSnapshot) -> list[str]:
    """Tous les capteurs de puissance du tableau Énergie pour le réseau et les batteries, même
    sans état pour l'instant : au redémarrage de Home Assistant, ils arrivent après la connexion."""
    return sorted(
        {
            item["stat_rate"]
            for source in (snapshot.energy_preferences or {}).get("energy_sources") or []
            if source.get("type") in ("grid", "battery")
            for item in (source, *(source.get("power") or []))
            if item.get("stat_rate")
        }
    )


def rates_of(
    snapshot: HomeSnapshot, home: HomeModel, units: Mapping[str, str] | None = None
) -> dict[str, tuple[Rate, ...]]:
    """Capteurs de puissance du réseau et des batteries (clé d'équipement → capteurs), d'après le
    tableau Énergie. Sens de Home Assistant : positif quand le réseau ou la batterie fournit.
    ``units`` : unités reçues depuis l'instantané, qui priment."""
    preferences = snapshot.energy_preferences or {}

    def rate(source: Mapping[str, Any], sign: int) -> list[Rate]:
        found = []
        for item in (source, *(source.get("power") or [])):
            entity_id = item.get("stat_rate")
            state = snapshot.states.get(entity_id or "") or {}
            unit = (units or {}).get(entity_id or "") or (state.get("attributes") or {}).get(
                "unit_of_measurement"
            )
            if entity_id and unit in ("W", "kW"):
                found.append(Rate(entity_id, sign, 1000.0 if unit == "kW" else 1.0))
        return found

    result: dict[str, tuple[Rate, ...]] = {}
    for device in home.devices:
        own = {sensor.entity_id for sensor in device.sensors}
        found: list[Rate] = []
        for source in preferences.get("energy_sources") or []:
            if device.kind is DeviceKind.GRID and source.get("type") == "grid":
                found += rate(source, IN)
            elif (
                device.kind is DeviceKind.BATTERY
                and source.get("type") == "battery"
                and source.get("stat_energy_from") in own
            ):
                found += rate(source, OUT)
        if found:
            result[device.key] = tuple(dict.fromkeys(found))
    return result


# Avance d'un compteur : (heure, énergie, sens, heure du relevé d'avant).
_Step = tuple[datetime, float, int, datetime]


def _mean(
    recent: Recent, counters: Sequence[tuple[str, int]], now: datetime, start: datetime | None
) -> _Mean | None:
    """Puissance moyenne lue aux compteurs : depuis ``start``, ou sur la plus courte durée où ils
    ont assez avancé. ``None`` : pas encore assez de recul."""
    steps: list[_Step] = []
    since: datetime | None = None  # avant, l'un des compteurs n'est pas connu
    grain = 0.0
    for entity_id, sign in counters:
        points = recent.points(entity_id)
        if not points:
            return None
        since = max(since or points[0][0], points[0][0])
        rises = [
            (moment, value - before, earlier)
            for (earlier, before), (moment, value) in pairwise(points)
            if value > before and moment <= now
        ]
        steps += [(moment, rise, sign, earlier) for moment, rise, earlier in rises]
        grain = max(grain, min((rise for _, rise, _ in rises), default=0.0))
    assert since is not None
    steps.sort(reverse=True)
    earliest = now - KEPT
    if start is None and steps and steps[0][0] > earliest:
        # D'un changement à l'autre : la durée exacte de l'énergie comptée.
        moved = 0.0
        for index, (moment, *_) in enumerate(steps):
            if moment < max(earliest, since):
                break
            if moved >= STEPS * grain and steps[0][0] - moment >= SHORTEST:
                # Un compteur en retard sur son rythme ralentit : le silence compte alors aussi.
                pace = (steps[0][0] - moment) / index
                end = steps[0][0] if now - steps[0][0] <= max(pace * 2, SHORTEST) else now
                return _over(steps, moment, end, grain)
            moved += steps[index][1]
    begin = start or earliest
    if since > begin:
        # Démarrage : un seul pas sur trois minutes ne donne pas une puissance. On attend.
        if start is None or now - since < SHORTEST:
            return None
        begin = since
    end = now if start is None else _heard_to(steps, begin, now)
    return _over(steps, begin, end, grain)


def _heard_to(steps: Sequence[_Step], begin: datetime, now: datetime) -> datetime:
    """Fin de la durée que le compteur a vraiment comptée. Entre deux avances il ne dit rien :
    étaler son énergie jusqu'à maintenant faisait baisser la moyenne à chaque seconde. Silencieux
    plus longtemps que son rythme, il ralentit ou s'arrête : le silence compte alors."""
    moves = [step for step in steps if step[0] > begin]
    if not moves:
        return now
    last = moves[0][0]
    pace = (last - max(begin, moves[-1][3])) / len(moves)
    patience = max(SHORTEST, min(pace * 2, last - begin))
    return last if now - last <= patience else now


def _over(steps: Sequence[_Step], start: datetime, end: datetime, grain: float) -> _Mean | None:
    hours = (end - start).total_seconds() / 3600
    if hours <= 0:
        return None
    # L'énergie d'un pas a passé depuis le relevé d'avant, pas à l'instant où il arrive : après
    # une coupure d'une heure, le rattrapage du compteur n'est pas une pointe.
    energy = 0.0
    for moment, rise, sign, earlier in steps:
        shared = (min(moment, end) - max(earlier, start)) / (moment - earlier)
        if shared > 0:
            energy += rise * sign * shared
    watts = energy * 1000 / hours
    if abs(watts) > ABSURD_W:
        return None
    return _Mean(watts, start, end, grain * 1000 / hours)


def _averaged(recent: Recent, rate: Rate, start: datetime, end: datetime) -> float | None:
    """Moyenne d'un capteur de puissance sur la durée d'une autre mesure."""
    points = [(t, v) for t, v in recent.points(rate.entity_id) if t < end]
    if not points or points[0][0] > start + (end - start) / 4:
        return None  # la durée n'est pas couverte
    total = 0.0
    for (moment, value), after in zip(points, [t for t, _ in points[1:]] + [end], strict=True):
        length = (after - max(moment, start)).total_seconds()
        if length > 0:
            total += value * length
    covered = (end - max(points[0][0], start)).total_seconds()
    return total / covered * rate.factor * rate.sign


class Directions:
    """Sens réel des capteurs de puissance du tableau Énergie, d'après les compteurs du même
    équipement.

    Home Assistant attend une batterie positive en décharge ; beaucoup d'intégrations font
    l'inverse, et l'écran annonçait alors une charge pendant la décharge (constaté le 28/12/2026).
    Une avance de compteur ne prouve un sens que si la puissance n'a pas changé de signe pendant
    toute sa durée, qu'elle explique l'énergie comptée, et que l'autre compteur n'a pas bougé.
    Les valeurs ne sont jamais corrigées, et rien n'est déduit de l'équilibre de la maison.

    Tant que rien n'est prouvé, le capteur d'une batterie qui a des compteurs n'est pas utilisé dès
    qu'il annonce une puissance : ses compteurs donnent la moyenne, dans le bon sens. Une batterie
    neuve pour WattSlot « fournissait » sinon 1 kW pendant les premières minutes de sa charge, et
    la consommation de la maison était fausse d'autant (constaté le 29/12/2026). Le réseau garde le
    sens déclaré : ses compteurs, souvent en retard, ne le prouveraient pas toujours.

    Le sens reconnu est retenu dans la base, sans quoi l'erreur reviendrait à chaque démarrage le
    temps de nouvelles preuves. Celles-ci peuvent le contredire, comme en marche."""

    def __init__(self, database: sqlite3.Connection | None = None) -> None:
        self._database = database
        self._seen: dict[str, datetime] = {}  # dernière avance déjà comptée
        self._tries: dict[str, tuple[int, datetime]] = {}  # avances sans verdict, première
        self._inverted = self._load(DIRECTIONS_KEY)
        self._checked = self._load(CHECKED_KEY) - self._inverted
        self._scores = {
            **dict.fromkeys(self._checked, DIRECTION_PROOFS),
            **dict.fromkeys(self._inverted, -DIRECTION_PROOFS),
        }

    def _load(self, key: str) -> set[str]:
        if self._database is None:
            return set()
        try:
            row = self._database.execute(
                "SELECT value FROM app_settings WHERE key = ?", (key,)
            ).fetchone()
            return set(json.loads(row[0])) if row else set()
        except (sqlite3.Error, ValueError):
            logger.exception("Sens des capteurs de puissance illisible")
            return set()

    def _save(self) -> None:
        if self._database is None:
            return
        try:
            with self._database:
                self._database.executemany(
                    "INSERT INTO app_settings VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    [
                        (DIRECTIONS_KEY, json.dumps(sorted(self._inverted))),
                        (CHECKED_KEY, json.dumps(sorted(self._checked))),
                    ],
                )
        except sqlite3.Error:
            logger.exception("Sens des capteurs de puissance impossible à retenir")

    def corrected(
        self, recent: Recent, home: HomeModel, rates: Mapping[str, tuple[Rate, ...]]
    ) -> dict[str, tuple[Rate, ...]]:
        """``rates``, dans le sens que montrent les compteurs ; sans le capteur d'une batterie dont
        le sens n'est pas encore vérifié."""
        waiting = set()
        for key, (device, flow) in flows_of(home, {}).items():
            declared = rates.get(key, ())
            if len(declared) == 1:  # plusieurs capteurs : on ne sait pas lequel a tort
                self._learn(recent, declared[0], flow.counters)
                if (
                    device.kind is DeviceKind.BATTERY
                    and flow.counters
                    and declared[0].entity_id not in self._inverted | self._checked
                    and any(  # au repos, le sens ne compte pas
                        abs(value) * declared[0].factor >= STILL_W
                        for _, value in recent.points(declared[0].entity_id)
                    )
                ):
                    waiting.add(key)
        return {
            key: tuple(
                replace(rate, sign=-rate.sign) if rate.entity_id in self._inverted else rate
                for rate in own
            )
            for key, own in rates.items()
            if key not in waiting
        }

    def _learn(self, recent: Recent, rate: Rate, counters: Sequence[tuple[str, int]]) -> None:
        entity_id = rate.entity_id
        steps = sorted(
            (moment, value - before, sign, earlier)
            for counter, sign in counters
            for (earlier, before), (moment, value) in pairwise(recent.points(counter))
            if value > before
        )
        seen = self._seen.get(entity_id)
        powers = recent.points(entity_id)
        for moment, energy, sign, earlier in steps:
            if seen is not None and moment <= seen:
                continue
            self._seen[entity_id] = moment
            if not powers or powers[0][0] > earlier:
                continue  # avance d'avant le premier relevé de puissance : elle n'apprend rien
            # L'autre compteur a bougé aussi : rien de prouvé.
            both = any(s != sign and e < moment and m > earlier for m, _, s, e in steps)
            agrees = None if both else _agrees(recent, rate, earlier, moment, energy * sign)
            if agrees is None:
                tries, first = self._tries.get(entity_id, (0, moment))
                self._tries[entity_id] = tries + 1, first
                if tries + 1 >= DIRECTION_TRIES and moment - first >= DIRECTION_WAIT:
                    self._keep(entity_id)
                continue
            score = self._scores.get(entity_id, 0) + (1 if agrees else -1)
            score = max(-DIRECTION_MEMORY, min(DIRECTION_MEMORY, score))
            self._scores[entity_id] = score
            if score <= -DIRECTION_PROOFS and entity_id not in self._inverted:
                self._inverted.add(entity_id)
                self._checked.discard(entity_id)
                self._save()
                logger.info("Puissance de sens inverse de ses compteurs : %s", entity_id)
            elif score >= DIRECTION_PROOFS:
                self._inverted.discard(entity_id)
                self._keep(entity_id)

    def _keep(self, entity_id: str) -> None:
        """Le sens déclaré est gardé, et retenu."""
        if entity_id not in self._checked | self._inverted:
            self._checked.add(entity_id)
            self._save()


def _agrees(
    recent: Recent, rate: Rate, start: datetime, end: datetime, energy_kwh: float
) -> bool | None:
    """La puissance va-t-elle dans le sens de cette énergie ? ``None`` : rien de prouvé."""
    points = [(t, v) for t, v in recent.points(rate.entity_id) if t < end]
    if not points or points[0][0] > start:
        return None
    during = [
        value
        for (_, value), after in zip(points, [t for t, _ in points[1:]] + [end], strict=True)
        if after > start
    ]
    if min(during) < 0 < max(during):
        return None
    watts = _averaged(recent, rate, start, end)
    if watts is None or abs(watts) < STILL_W:
        return None
    ratio = watts * (end - start).total_seconds() / 3_600_000 / energy_kwh
    return ratio > 0 if 0.5 <= abs(ratio) <= 2 else None


@dataclass
class Meter:
    """Lecture d'une grandeur à un instant donné."""

    recent: Recent
    now: datetime
    cut: bool  # maison muette ou Home Assistant déconnecté : tout est ancien
    dark: bool = False  # soleil couché : des panneaux éteints ne produisent rien
    found: dict[str, tuple[float, Reading]] = field(default_factory=dict)

    def direct(self, flow: Flow) -> tuple[float, Reading] | None:
        """Somme des capteurs de puissance, si tous répondent."""
        if not flow.rates:
            return None
        watts, times, old = 0.0, [], self.cut
        for rate in flow.rates:
            last = self.recent.last(rate.entity_id)
            if last is None or self.recent.lost(rate.entity_id):
                return None
            value = last[1] * rate.factor * rate.sign
            watts += value
            times.append(last[0])
            old = old or (abs(value) >= ZERO_W and self.now - last[0] > OLD_AFTER)
        return watts, Reading(at=max(times), old=old)

    def counted(self, flow: Flow, start: datetime | None = None) -> _Mean | None:
        """Moyenne lue aux compteurs. L'un d'eux muet, elle n'est dite que si les autres montrent
        un mouvement : « rien d'un côté » ne prouve pas l'arrêt."""
        present = [c for c in flow.counters if not self.recent.lost(c[0])]
        if not present:
            return None
        mean = _mean(self.recent, present, self.now, start)
        if mean and len(present) < len(flow.counters) and abs(mean.watts) <= STILL_W:
            return None
        return mean

    def read(self, flow: Flow) -> tuple[float, Reading] | None:
        direct = self.direct(flow)
        if direct is not None and not (direct[1].old and flow.counters):
            return direct
        mean = self.counted(flow)
        if mean is None:
            return direct
        minutes = round((mean.end - mean.start).total_seconds() / 60, 1)
        return mean.watts, Reading(at=mean.end, minutes=minutes, old=self.cut)


def flows_of(
    home: HomeModel, rates: Mapping[str, tuple[Rate, ...]]
) -> dict[str, tuple[HomeDevice, Flow]]:
    """Les capteurs de chaque équipement, par clé."""
    signs = {
        DeviceKind.GRID: GRID,
        DeviceKind.BATTERY: BATTERY,
        DeviceKind.SOLAR: SOLAR,
    }
    found = {}
    for device in home.devices:
        roles = signs.get(device.kind, APPLIANCE)
        counted = home_model.counted_sensors(device)
        own = tuple(Rate(s.entity_id, IN, 1.0) for s in counted if s.role in POWER_ROLES)
        found[device.key] = (
            device,
            Flow(
                rates=own or rates.get(device.key, ()),
                counters=tuple((s.entity_id, roles[s.role]) for s in counted if s.role in roles),
            ),
        )
    return found


def measure(
    recent: Recent,
    home: HomeModel,
    rates: Mapping[str, tuple[Rate, ...]],
    moment: datetime,
    connected: bool,
    position: tuple[float, float] | None = None,
) -> Instant:
    """Toutes les puissances de la maison à cet instant."""
    found = Instant(moment=moment)
    heard = recent.heard()
    flows = flows_of(home, rates)
    batteries = [device for device, _ in flows.values() if device.kind is DeviceKind.BATTERY]
    found.batteries = [_battery(recent, device) for device in batteries]
    if heard is None:
        return found
    silent = not connected or moment - heard > KEPT
    if silent and moment - heard > SILENT_AFTER:
        return found.model_copy(update={"last_at": heard})
    now = min(moment, heard) if silent else moment
    meter = Meter(
        recent,
        now,
        cut=silent and moment - heard > CUT_AFTER,
        dark=night_at(now, position) is True,
    )
    parts: dict[str, list[tuple[float, Reading] | None]] = {"sun": [], "battery": [], "grid": []}
    names = {
        DeviceKind.SOLAR: "sun",
        DeviceKind.BATTERY: "battery",
        DeviceKind.GRID: "grid",
    }
    for key, (device, flow) in flows.items():
        name = names.get(device.kind)
        value = meter.read(flow) if name or flow.rates else None  # appareils : puissance vraie
        if value is None and name == "sun" and meter.dark:
            value = 0.0, Reading(at=now)
        if name:
            parts[name].append(value)
        if value is None:
            continue
        if name == "battery":
            own = next(b for b in found.batteries if b.key == key)
            own.power_w, own.reading = round(value[0]), value[1]
        elif name != "grid":
            found.devices[key] = Power(power_w=round(value[0]), reading=value[1])
    fields = {"sun": "production_w", "battery": "battery_w", "grid": "grid_w"}
    for name, values in parts.items():
        known = [value for value in values if value is not None]
        if not values or len(known) < len(values):
            continue  # une installation sans mesure : la somme serait fausse
        setattr(found, fields[name], round(sum(watts for watts, _ in known)))
        found.readings[name] = _joined([reading for _, reading in known])
    seen = [
        last[0]
        for device, flow in flows.values()
        if device.kind in names
        for entity_id in (*(r.entity_id for r in flow.rates), *(c[0] for c in flow.counters))
        if (last := recent.last(entity_id)) is not None
    ]
    found.heard_at = max(seen, default=None)
    _balance(found, meter, flows)
    return found


def _joined(readings: Sequence[Reading]) -> Reading:
    """Ce qu'il faut dire d'une somme : la plus longue moyenne, et l'âge s'il en est un."""
    spans = [r.minutes for r in readings if r.minutes is not None]
    return Reading(
        at=max(r.at for r in readings),
        minutes=max(spans) if spans else None,
        old=any(r.old for r in readings),
    )


def _balance(found: Instant, meter: Meter, flows: Mapping[str, tuple[HomeDevice, Flow]]) -> None:
    """Consommation de la maison : production, plus achat, moins charge de la batterie, sur la
    même durée pour tous. Il y faut chaque mesure : une absente, comptée pour zéro, la
    fausserait."""
    kinds = {
        DeviceKind.SOLAR: ("sun", 1),
        DeviceKind.BATTERY: ("battery", -1),
        DeviceKind.GRID: ("grid", 1),
    }
    own = [(kinds[d.kind], flow) for d, flow in flows.values() if d.kind in kinds]
    names = {name for (name, _), _ in own}
    if "grid" not in names or names - set(found.readings):
        return
    readings = [found.readings[name] for name in names]
    spans = [r.minutes for r in readings if r.minutes is not None]
    if not spans:
        flowing = (found.production_w or 0) + (found.grid_w or 0) - (found.battery_w or 0)
        watts = float(flowing)
        error = STILL_W
        reading = _joined(readings)
    else:
        end = max(r.at for r in readings if r.minutes is not None)
        start = min(r.at - timedelta(minutes=r.minutes) for r in readings if r.minutes is not None)
        watts, error = 0.0, STILL_W
        for (name, sign), flow in own:
            means = [_averaged(meter.recent, rate, start, end) for rate in flow.rates]
            if means and None not in means:
                watts += sign * sum(value for value in means if value is not None)
            elif (mean := meter.counted(flow, start)) is not None:
                watts += sign * mean.watts
                error += mean.error_w
            elif not (name == "sun" and meter.dark):
                return
        reading = Reading(
            at=end,
            minutes=round((end - start).total_seconds() / 60, 1),
            old=any(r.old for r in readings),
        )
    if watts < -error:
        found.unsettled = True
        return
    found.consumption_w = max(0, round(watts))
    found.readings["home"] = reading


def _battery(recent: Recent, device: HomeDevice) -> InstantBattery:
    entity_id = next((s.entity_id for s in device.sensors if s.role is Role.STATE_OF_CHARGE), None)
    last = recent.last(entity_id) if entity_id and not recent.lost(entity_id) else None
    if last is None:
        return InstantBattery(key=device.key)
    capacity = device.capacity_kwh
    return InstantBattery(
        key=device.key,
        soc_percent=round(last[1], 1),
        stored_kwh=round(last[1] * capacity / 100, 2) if capacity else None,
    )


def level_of(home: HomeModel, batteries: Sequence[InstantBattery]) -> float | None:
    """État de charge de la maison : celui de ses batteries, pondéré par leur capacité."""
    capacity = {device.key: device.capacity_kwh or 0.0 for device in home.devices}
    known = [(capacity[b.key], b.soc_percent) for b in batteries if b.soc_percent is not None]
    if not known:
        return None
    if any(weight <= 0 for weight, _ in known):
        known = [(1.0, level) for _, level in known]
    return round(math.fsum(w * v for w, v in known) / math.fsum(w for w, _ in known))


router = APIRouter()


@router.get("/api/instant", response_model_exclude_none=True, response_model_exclude_defaults=True)
async def instant(request: Request) -> Instant:
    """Dernières mesures de la maison, lues en mémoire : à relire toutes les dix secondes."""
    state = request.app.state
    moment = datetime.now(UTC)
    ingestor = getattr(state, "ingestor", None)
    if ingestor is None:
        return Instant(moment=moment)
    # Deux écrans ouverts ensemble au démarrage : le second attend la reprise, sans quoi il
    # annonçait « aucun relevé » jusqu'à sa lecture suivante.
    async with ingestor.recent.seeding:
        if fresh := ingestor.recent.unseeded():  # au démarrage, une fois par capteur
            await asyncio.to_thread(ingestor.seed_recent, fresh, moment)
    home = ingestor.model
    found = measure(
        ingestor.recent,
        home,
        ingestor.directions.corrected(ingestor.recent, home, ingestor.rates),
        moment,
        ingestor.connected,
        ingestor.position,
    )
    found.soc_percent = level_of(home, found.batteries)
    return found
