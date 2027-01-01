"""Équipements sans capteur dans les bilans : estimation des jours, déclarations, capteur relié.

Les règles sont dans ``unmetered.py``. Le planning ne place jamais ces équipements : la frise montre
la part que la consommation prévue contient déjà. Ce que l'utilisateur annonce pour un jour (« ne
tournera pas », « tournera ») change cette consommation prévue (``planning/announced.py``)."""

import asyncio
import logging
import threading
import uuid
from collections import defaultdict
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

import anyio
from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from wattslot import (
    configuration,
    history,
    home_model,
    house_history,
    unattributed,
    unmetered,
    upstream,
)
from wattslot.aggregation import HOUR, QUARTER
from wattslot.detection import DeviceKind, EntityChoice, Nature, Role, sensor_choices
from wattslot.home_model import HomeDevice, HomeSensor
from wattslot.house_history import Flow, House, Share
from wattslot.planning import announced, past
from wattslot.unmetered import (
    TOGETHER,
    Estimate,
    Habit,
    Hours,
    Icon,
    Pattern,
    Unmetered,
    UnmeteredBar,
    UnmeteredRow,
)

logger = logging.getLogger(__name__)

router = APIRouter()

SHOWN_DAYS = unattributed.DAYS  # jours entiers de l'aperçu et de la suggestion
FREEZE_EVERY_S = 3600.0


def _today(house: House, now: datetime) -> date:
    return now.astimezone(house.zone).date()


def _raw(
    state: Any,
    habits: unattributed.Habits,
    days: Sequence[date],
    today: date,
    now: datetime,
    devices: Sequence[Unmetered] | None = None,
    since: date | None = None,
) -> Hours:
    """Estimation de ces jours, figée ou calculée. ``devices`` : déclarations à l'essai, à partir
    de ``since`` ; rien n'est alors écrit."""
    if not days:
        return {}
    declared = unmetered.load(state.database) if devices is None else devices
    if not declared:
        return {}
    kept = unmetered.frozen(state.database, min(days), max(days))
    told = _told(state, min(days), max(days))
    fresh: dict[date, Hours] = {}
    found: Hours = {}
    for day in days:
        if day in kept and (since is None or day < since):
            found.update(kept[day])
            continue
        hours = unmetered.estimate(habits, day, declared, told.get(day))
        found.update(hours)
        if _settles(habits, day, today, declared):
            fresh[day] = hours
    if devices is None and fresh:
        unmetered.freeze(state.database, fresh, now)
    return found


def _told(state: Any, first: date, last: date) -> dict[date, dict[str, dict[int, float]]]:
    """Énergie attendue aux heures annoncées de ces jours, par équipement."""
    return {
        day: {
            one.device: {hour: made.hours.get(hour, 0.0) for hour in made.told}
            for one in those
            if (made := one.current) is not None and made.runs
        }
        for day, those in announced.load(state.database, first, last).items()
    }


def _settles(
    habits: unattributed.Habits, day: date, today: date, declared: Sequence[Unmetered]
) -> bool:
    """À figer : assez ancien, déclaré ce jour-là, et réparti. Un jour dont l'historique manque
    encore attend."""
    return (
        day < today - timedelta(days=unattributed.DAYS)
        and any(device.habit(day) is not None for device in declared)
        and bool(hours := habits.split(day))
        and hours[0].kind != "unsplit"
    )


def hours_of(
    state: Any,
    house: House,
    habits: unattributed.Habits,
    first: date,
    last: date,
    rests: Mapping[datetime, float],
    now: datetime,
) -> tuple[Hours, bool]:
    """(énergie attribuée de chaque heure, réduite parce que des mesures ont changé)."""
    declared = unmetered.load(state.database)
    days = [day for day in habits.days if first <= day <= last]
    raw = _raw(state, habits, days, _today(house, now), now)
    found = unmetered.settled(raw, declared, rests)
    whole = unmetered.settled(raw, declared, dict.fromkeys(raw, float("inf")))
    lost = sum(unmetered.taken(whole).values()) - sum(unmetered.taken(found).values())
    return found, lost > 0.01


def _clock_slots(moments: Collection[datetime], house: House) -> list[tuple[int, int]]:
    found: list[list[int]] = []
    for clock in sorted({moment.astimezone(house.zone).hour for moment in moments}):
        if found and found[-1][1] == clock:
            found[-1][1] = clock + 1
        else:
            found.append([clock, clock + 1])
    return [(start, end) for start, end in found]


def estimates(
    state: Any,
    house: House,
    hours: Hours,
    reduced: bool,
    shares: Mapping[datetime, Share],
    measured: Mapping[str, Mapping[datetime, float]],
    first: date,
    last: date,
    now: datetime,
) -> list[Estimate]:
    """Lignes d'une période : ce qui est estimé, et les équipements déclarés sans rien ce jour-là
    (leur habitude n'y est pas visible, ou un appareil suivi les mesure déjà)."""
    declared = {device.id: device for device in unmetered.load(state.database)}
    names = {device.key: device.name for device in house.home.devices}
    today = _today(house, now)
    by_key: dict[str, dict[datetime, float]] = defaultdict(dict)
    for moment, parts in hours.items():
        for key, kwh in parts.items():
            by_key[key][moment] = kwh
    known = sorted(moment for moment, share in shares.items() if share.measured)
    span = [first + timedelta(days=n) for n in range((min(last, today) - first).days + 1)]
    for device in declared.values():
        if device.withdrawn:
            continue
        # Présent dans une part commune : son habitude se voit, seul son partage est inconnu.
        common = device.link is None and any(device.id in k.split(TOGETHER) for k in by_key)
        if not common and any(device.habit(day) is not None for day in span):
            by_key.setdefault(device.id, {})
    found = []
    for key, own in by_key.items():
        ids = key.split(TOGETHER)
        those = [declared[one] for one in ids]
        single = those[0] if len(those) == 1 else None
        linked = single.link.device if single and single.link else None
        habit = next((h for day in reversed(span) if single and (h := single.habit(day))), None)
        missing = 0
        if single and linked in names and single.ended is None:
            meter = measured.get(str(linked), {})
            missing = sum(1 for m in known if single.measured(m) and m not in meter)
        if linked and not own and not missing:
            continue  # suivi maintenant : sa ligne est celle de l'appareil
        covered, priced, partial = house_history.device_coverage(own, shares)
        cost, solar = house_history.device_cost(own, shares)
        saved = house_history.device_savings(own, shares)
        found.append(
            Estimate(
                key=f"unmetered:{key}",
                devices=ids,
                names=[device.name for device in those],
                icon=those[0].icon,
                linked=linked if linked in names else None,
                # Estimé une partie de la période : sa ligne garde cette énergie, sans être rangée
                # sous l'appareil qui le mesure depuis.
                parent=habit.parent if habit and habit.parent in names and not own else None,
                energy_kwh=round(sum(own.values()), 3),
                cost_eur=cost if own else None,
                solar_percent=solar if house.solar else None,
                covered_kwh=covered,
                priced_kwh=priced,
                priced_cost_eur=partial if priced else None,
                saved_solar_eur=saved[0],
                saved_battery_eur=saved[1],
                days=len({moment.astimezone(house.zone).date() for moment in own}),
                slots=_clock_slots(own, house),
                reduced=reduced and bool(own),
                refining=any(
                    moment.astimezone(house.zone).date()
                    >= today - timedelta(days=unattributed.DAYS)
                    for moment in own
                ),
                missing_hours=missing,
            )
        )
    return sorted(found, key=lambda one: -one.energy_kwh)


# --- Frise --------------------------------------------------------------------------------------


SHOWN_KWH = 0.05  # une heure plus petite ne se voit pas sur la courbe


@dataclass(frozen=True)
class UsualDay:
    """Une journée où l'équipement tourne : son énergie, et combien d'heures il y met."""

    hours: dict[int, float]
    length: int

    @property
    def kwh(self) -> float:
        return sum(self.hours.values())


@dataclass(frozen=True)
class Expected:
    parts: dict[str, dict[int, float]]  # part de chaque équipement dans la consommation prévue
    usual: dict[str, UsualDay]


def _usual_day(
    device: Unmetered, day: date, series: past.DaySeries | None, part: Mapping[int, float]
) -> UsualDay | None:
    """D'après les jours où il s'est vu, les plus récents comptant davantage, comme dans la
    prévision ; sinon sa puissance déclarée, à toutes ses heures. Un jour où il tourne ne vaut
    jamais moins que ``part``, ce que la prévision compte déjà de lui : le déplacer sans changer sa
    durée ne doit pas faire baisser la consommation prévue."""
    seen = {each: hours for each, hours in (series or {}).items() if sum(hours.values()) > 0}
    if seen:
        newest = max(seen)
        weights = {each: 0.5 ** ((newest - each).days / past.GAP_HALF_LIFE_DAYS) for each in seen}
        total = sum(weights.values())
        typical: dict[int, float] = defaultdict(float)
        length = 0.0
        for each, hours in seen.items():
            for hour, kwh in hours.items():
                if kwh > 0:
                    typical[hour] += weights[each] / total * kwh
                    length += weights[each] / total
        scale = max(1.0, sum(part.values()) / sum(typical.values()))
        return UsualDay(
            {hour: scale * kwh for hour, kwh in sorted(typical.items())}, max(1, round(length))
        )
    habit = device.habit(day)
    if habit is None or habit.power_w is None:
        return None
    own = [hour for hour in range(24) if any(slot.covers(day, hour) for slot in habit.slots)]
    return UsualDay(dict.fromkeys(own, habit.power_w / 1000), len(own))


def expected_of(state: Any, house: House, day: date, now: datetime) -> Expected:
    """Part de chaque équipement sans capteur dans la consommation prévue de ``day``, par heure
    d'horloge. La prévision fait la moyenne de jours mesurés (``past.baseline``) : le même calcul,
    sur ce qui lui est attribué ces jours-là, donne exactement ce qu'elle contient de lui."""
    today = _today(house, now)

    def build() -> Expected:
        declared = [
            found
            for device in unmetered.load(state.database)
            if (found := unmetered.as_usual(device, day)) is not None
        ]
        if not declared:
            return Expected({}, {})
        weeks = past.SAME_WEEKDAY_OCCURRENCES + past.SAFETY_WEEKS
        first, last = today - timedelta(weeks=weeks), today - timedelta(days=1)
        habits, _ = _habits(state, house, first, last, now)
        known = {
            each: {moment.hour: 0.0 for moment, _ in hours}
            for each, hours in habits.days.items()
            if first <= each <= last
        }
        parts: dict[str, past.DaySeries] = {}
        for each in known:
            for moment, own in unmetered.estimate(habits, each, declared).items():
                for key, kwh in own.items():
                    series = parts.setdefault(key, {d: dict(hours) for d, hours in known.items()})
                    series[each][moment.astimezone(house.zone).hour] += kwh
        counted = {key: past.baseline_part(series, day) for key, series in parts.items()}
        usual = {
            device.id: typical
            for device in declared
            if (
                typical := _usual_day(device, day, parts.get(device.id), counted.get(device.id, {}))
            )
            is not None
        }
        return Expected(counted, usual)

    found: Expected = house_history._cached(
        state,
        (
            "unmetered_planned",
            day,
            today,
            house.saved.model_dump_json(),
            len(house.home.devices),
            unmetered.version(state.database),
        ),
        build,
    )
    return found


async def change_of(state: Any, day: date) -> Mapping[int, float]:
    """Ce que les annonces de ``day`` changent à sa consommation prévue (``announced.ChangeOf``)."""
    if not any(one.current for one in announced.on_day(state.database, day)):
        return {}
    house = await house_history.house_of(state)
    return await anyio.to_thread.run_sync(_change, state, house, day, datetime.now(UTC))


def _change(state: Any, house: House, day: date, now: datetime) -> dict[int, float]:
    parts = expected_of(state, house, day, now).parts
    known = _countable(state, day)
    change: dict[int, float] = defaultdict(float)
    for one in announced.on_day(state.database, day):
        if one.current is None or one.device not in known:
            continue
        for hour, kwh in one.current.hours.items():
            change[hour] += kwh
        for hour, kwh in parts.get(one.device, {}).items():
            change[hour] -= kwh
    return dict(change)


def _countable(state: Any, day: date) -> dict[str, Unmetered]:
    """Équipements que rien ne mesure ce jour-là, tels que la prévision les compte."""
    return {
        device.id: found
        for device in unmetered.load(state.database)
        if (found := unmetered.as_usual(device, day)) is not None
    }


def _joined(parts: Mapping[str, Mapping[int, float]]) -> dict[str, dict[int, float]]:
    """Une seule ligne par heure pour des équipements dont le partage n'y est pas toujours connu."""
    found: dict[str, dict[int, float]] = defaultdict(dict)
    for hour in sorted({hour for hours in parts.values() for hour in hours}):
        own = {key: kwh for key, hours in parts.items() if (kwh := hours.get(hour, 0.0)) > 0}
        if any(TOGETHER in key for key in own):
            ids = sorted({one for key in own for one in key.split(TOGETHER)})
            own = {TOGETHER.join(ids): sum(own.values())}
        for key, kwh in own.items():
            if kwh >= SHOWN_KWH:
                found[key][hour] = kwh
    return found


def _bars(hours: Mapping[int, float], planned: bool) -> list[UnmeteredBar]:
    bars: list[UnmeteredBar] = []
    for hour in sorted(hours):
        if bars and bars[-1].end_hour == hour:
            bars[-1].end_hour = hour + 1
            bars[-1].energy_kwh += hours[hour]
        else:
            bars.append(
                UnmeteredBar(
                    start_hour=hour, end_hour=hour + 1, energy_kwh=hours[hour], planned=planned
                )
            )
    return [bar.model_copy(update={"energy_kwh": round(bar.energy_kwh, 3)}) for bar in bars]


def _rest_kw(house: House, start: datetime, end: datetime) -> dict[datetime, float]:
    """Puissance moyenne (kW) de la maison que les appareils suivis n'expliquent pas, à chaque quart
    d'heure mesuré (instant UTC). Un quart d'heure qui manque à un seul compteur est absent : ce
    qu'un appareil suivi a pris passerait pour une marche de l'équipement."""
    covered: list[set[datetime]] = []

    def read(entities: Sequence[str]) -> dict[datetime, float]:
        found: dict[datetime, float] = defaultdict(float)
        for entity_id in entities:
            own = {
                one.start.astimezone(UTC): one.energy_kwh
                for one in house.reader.read(entity_id, QUARTER, start, end)
                if one.energy_kwh is not None and 0 <= one.energy_kwh <= house.limit_kwh
            }
            if own:  # un compteur disparu depuis longtemps n'empêche rien
                covered.append(set(own))
            for moment, kwh in own.items():
                found[moment] += kwh
        return dict(found)

    by_role: dict[Role, list[str]] = defaultdict(list)
    for device in house.home.devices:
        for sensor in home_model.counted_sensors(device):
            if sensor.role in house_history.FLOW_KEYS:
                by_role[sensor.role].append(sensor.entity_id)
    values = {
        key: read(by_role[role]) if role in by_role else {}
        for role, key in house_history.FLOW_KEYS.items()
    }
    flows = []
    for moment in sorted({moment for own in values.values() for moment in own}):
        flow = Flow(moment)
        for key, own in values.items():
            setattr(flow, key, own.get(moment))
        flows.append(flow)
    house_history.attribute(flows, house.capacity_kwh, house.solar, bool(house.batteries))
    measured = {
        device.key: read(
            [
                sensor.entity_id
                for sensor in home_model.counted_sensors(device)
                if sensor.role is Role.ENERGY_CONSUMED
            ]
        )
        for device in house.home.devices
    }
    tracked: dict[datetime, float] = defaultdict(float)
    for once in upstream.counted(measured, house.home.upstream).values():
        for moment, kwh in once.items():
            tracked[moment] += kwh
    hours = unmetered.STEP / timedelta(hours=1)
    return {
        flow.start: max(0.0, flow.consumption - tracked[flow.start]) / hours
        for flow in flows
        if flow.consumption is not None and all(flow.start in own for own in covered)
    }


def _placed(
    house: House, day: date, bars: Sequence[UnmeteredBar], moments: Mapping[int, datetime]
) -> list[UnmeteredBar]:
    """Les heures estimées, avec leurs vraies bornes quand la maison les montre."""
    following = {bar.start_hour for bar in bars if bar.planned}
    midnight, next_midnight = (
        moment.astimezone(UTC) for moment in house_history.day_bounds(day, day, house.zone)
    )

    def minute(moment: datetime) -> int:
        if moment >= next_midnight:
            return 24 * 60
        local = max(moment, midnight).astimezone(house.zone)
        return local.hour * 60 + local.minute

    placed = []
    for bar in bars:
        first, last = moments.get(bar.start_hour), moments.get(bar.end_hour - 1)
        if bar.planned or first is None or last is None:
            placed.append(bar)
            continue
        start = first.astimezone(UTC)
        end = last.astimezone(UTC) + timedelta(hours=1)
        rest = _rest_kw(house, start - unmetered.REACH, end + unmetered.REACH)
        seen = unmetered.seen_between(rest, start, end)
        if seen is not None:
            going_on = bar.end_hour in following  # en marche : sa fin n'est pas connue
            begin, stop = minute(seen[0]), None if going_on else minute(seen[1])
            # Retour à l'heure d'hiver : 2h45 puis 2h15. Les heures entières suffisent alors.
            if begin < (bar.end_hour * 60 if stop is None else stop):
                bar = bar.model_copy(update={"start_min": begin, "end_min": stop})
        placed.append(bar)
    return placed


def timeline_rows(
    state: Any,
    house: House,
    day: date,
    flows: Sequence[Flow],
    estimated: Mapping[str, Mapping[int, float]],
    plan: bool,
    now: datetime,
) -> list[UnmeteredRow]:
    """Lignes de la frise. Une heure mesurée montre l'estimation du jour, ou rien si l'habitude n'y
    est pas visible ; une heure prévue, ce que la courbe contient de l'équipement."""
    declared = {device.id: device for device in unmetered.load(state.database)}
    open_hours = {
        flow.start.astimezone(house.zone).hour: flow.consumption
        for flow in flows
        if plan and not flow.measured and flow.consumption is not None
    }
    expected: dict[str, dict[int, float]] = {}
    runs: dict[str, bool] = {}
    skipped: dict[str, dict[int, float]] = {}
    if open_hours:
        whole = {
            key: {h: kwh for h, kwh in hours.items() if h in open_hours}
            for key, hours in expected_of(state, house, day, now).parts.items()
        }
        parts = {
            key: {h: min(kwh, open_hours[h]) for h, kwh in hours.items()}
            for key, hours in whole.items()
        }
        known = _countable(state, day)
        for one in announced.on_day(state.database, day):
            if (made := one.current) is None or made.runs is None or one.device not in known:
                continue
            # Entier : la courbe, déjà recalculée, ne contient plus ce qui en a été retiré.
            parts.pop(one.device, None)
            usual = _joined({one.device: whole.get(one.device, {})}).get(one.device, {})
            told = {h: kwh for h, kwh in made.hours.items() if h in open_hours}
            if not usual and not told:
                continue  # ses heures sont passées : les mesures disent la suite
            runs[one.device] = made.runs
            if made.runs:
                parts[one.device] = told
            else:
                skipped[one.device] = usual
        expected = _joined(parts)
    seen = {key.removeprefix("unmetered:"): dict(hours) for key, hours in estimated.items()}
    moments = {flow.start.astimezone(house.zone).hour: flow.start for flow in flows}
    shares = house_history.shares_of(flows, house)
    rows = []
    for key in dict.fromkeys([*seen, *expected, *skipped]):
        those = [declared[one] for one in key.split(TOGETHER)]
        past_hours, next_hours = seen.get(key, {}), expected.get(key, {})
        bars = sorted(
            [*_bars(past_hours, False), *_bars(next_hours, True)], key=lambda bar: bar.start_hour
        )
        without = _bars(skipped.get(key, {}), True)
        if not bars and not without:
            continue
        own = {
            moments[hour].astimezone(UTC): kwh
            for hour, kwh in {**past_hours, **next_hours}.items()
            if hour in moments
        }
        rows.append(
            UnmeteredRow(
                key=f"unmetered:{key}",
                devices=[device.id for device in those],
                names=[device.name for device in those],
                icon=those[0].icon,
                bars=_placed(house, day, bars, moments),
                planned_hours={hour: round(kwh, 3) for hour, kwh in next_hours.items()},
                runs=runs.get(key),
                skipped=without,
                cost_eur=house_history.device_cost(own, shares)[0] if own else None,
            )
        )
    return sorted(rows, key=lambda row: min(bar.start_hour for bar in [*row.bars, *row.skipped]))


# --- Annoncé pour un jour -----------------------------------------------------------------------

LAST_DAY = 6  # comme les départs choisis : le dernier jour du plan


class DayDevice(BaseModel):
    """Un équipement sans capteur un jour donné, avec ce qui peut encore y être annoncé."""

    id: str
    name: str
    icon: Icon
    usual: list[tuple[int, int]]  # ses heures d'habitude ce jour-là
    counted_kwh: float  # sa part dans la prévision, sans annonce
    day_kwh: float | None = None  # une journée où il tourne ; ``None`` : puissance inconnue
    length: int = 1  # combien d'heures elle dure
    runs: bool | None = None  # annoncé
    told: list[tuple[int, int]] = []  # heures annoncées
    told_kwh: float = 0.0  # énergie annoncée, ou retirée
    can_skip: bool = False
    can_run: bool = False
    can_move: bool = False
    can_cancel: bool = False
    # Heures communes au partage inconnu avec ces équipements : cette énergie-là ne se retire pas.
    shared_with: list[str] = []


class DayDevices(BaseModel):
    day: date
    first_hour: int  # aujourd'hui, l'heure en cours : une heure passée ne s'annonce plus
    devices: list[DayDevice]


class Announce(BaseModel):
    """``start`` et ``end`` absents : ses heures habituelles."""

    runs: bool
    start: int | None = Field(default=None, ge=0, le=23)
    end: int | None = Field(default=None, ge=1, le=24)


def _spans(hours: Collection[int]) -> list[tuple[int, int]]:
    return [(bar.start_hour, bar.end_hour) for bar in _bars(dict.fromkeys(hours, 0.0), True)]


def _open(house: House, day: date, now: datetime) -> int:
    """Première heure encore à venir de ``day``, celle en cours comprise."""
    today = _today(house, now)
    if not today <= day <= today + timedelta(days=LAST_DAY):
        raise HTTPException(status_code=422, detail="day_out_of_horizon")
    return now.astimezone(house.zone).hour if day == today else 0


def day_devices(state: Any, house: House, day: date, now: datetime) -> DayDevices:
    first = _open(house, day, now)
    expected = expected_of(state, house, day, now)
    known = _countable(state, day)
    names = {key: device.name for key, device in known.items()}
    made = {one.device: one for one in announced.on_day(state.database, day)}
    together = [key.split(TOGETHER) for key in _joined(expected.parts) if TOGETHER in key]
    found = []
    for key, device in known.items():
        habit = device.habit(day)
        assert habit is not None  # ``as_usual``
        part = expected.parts.get(key, {})
        usual = expected.usual.get(key)
        visible = _joined({key: part}).get(key, {})
        others = sorted({names[one] for ids in together if key in ids for one in ids if one != key})
        current = made[key].current if key in made else None
        runs = current.runs if current else None
        told: Collection[int] = current.told if current and runs else []
        energy = sum(current.hours.get(hour, 0.0) for hour in told) if current else 0.0
        changed = {*part, *(current.hours if current else {})}
        found.append(
            DayDevice(
                id=key,
                name=device.name,
                icon=device.icon,
                usual=_spans([h for h in range(24) if any(s.covers(day, h) for s in habit.slots)]),
                counted_kwh=round(sum(visible.values()), 3),
                day_kwh=round(usual.kwh, 3) if usual else None,
                length=usual.length if usual else 1,
                runs=runs,
                told=_spans(told),
                told_kwh=round(energy if runs else sum(visible.values()), 3),
                can_skip=current is None and any(hour >= first for hour in visible),
                # Même quand la prévision le compte déjà en entier : chaque équipement offre les
                # mêmes choix, et celui-ci confirme ses heures habituelles.
                can_run=not others
                and current is None
                and usual is not None
                and any(hour >= first for hour in usual.hours),
                can_move=not others and usual is not None and runs is not False,
                can_cancel=current is not None and any(hour >= first for hour in changed),
                shared_with=others,
            )
        )
    return DayDevices(day=day, first_hour=first, devices=found)


def _entry(
    device: DayDevice, form: Announce, first: int, usual: UsualDay | None, now: datetime
) -> announced.Entry:
    def refuse(code: str) -> HTTPException:
        return HTTPException(status_code=409, detail=code)

    if not form.runs:
        if not device.can_skip:
            raise refuse("nothing_to_skip")
        return announced.Entry(at=now, runs=False)
    if usual is None:
        raise refuse("power_unknown")
    if form.start is None or form.end is None:
        if not device.can_run:
            raise refuse("cannot_run")
        hours = {hour: kwh for hour, kwh in usual.hours.items() if hour >= first}
    else:
        if not device.can_move:
            raise refuse("cannot_move")
        if not first <= form.start < form.end:
            raise HTTPException(status_code=422, detail="hours_invalid")
        hours = dict.fromkeys(range(form.start, form.end), usual.kwh / usual.length)
    return announced.Entry(at=now, runs=True, hours=hours, told=sorted(hours))


def announce(
    state: Any, house: House, day: date, key: str, form: Announce | None, now: datetime
) -> DayDevices:
    """Note ce que l'utilisateur annonce ; ``form`` absent : annule son annonce. Le calcul suivant
    en tient compte (la page le relance aussitôt)."""
    first = _open(house, day, now)
    with _writing:
        shown = day_devices(state, house, day, now)
        device = next((one for one in shown.devices if one.id == key), None)
        if device is None:
            raise HTTPException(status_code=404, detail="unmetered_unknown")
        expected = expected_of(state, house, day, now)
        part = expected.parts.get(key, {})
        before = next((o for o in announced.on_day(state.database, day) if o.device == key), None)
        if form is None:
            if not device.can_cancel:
                raise HTTPException(status_code=409, detail="nothing_to_cancel")
            entry = announced.Entry(at=now, runs=None, hours=part)
        else:
            entry = _entry(device, form, first, expected.usual.get(key), now)
        one = before or announced.Announced(device=key, name=device.name, usual=part, entries=[])
        # Les heures passées restent ce que la prévision en disait : rien n'y est annoncé.
        gone = {hour: kwh for hour, kwh in one.counted(now).items() if hour < first}
        entry.hours = {**gone, **{h: kwh for h, kwh in entry.hours.items() if h >= first}}
        one = one.model_copy(update={"name": device.name, "entries": [*one.entries, entry]})
        announced.save(state.database, day, one)
    return day_devices(state, house, day, now)


# --- Capteur relié ----------------------------------------------------------------------------


# Un équipement est relu, changé puis réécrit en entier : une modification à la fois, sinon la plus
# lente effacerait l'autre (un capteur relié pendant qu'un changement du passé est recalculé).
_writing = threading.RLock()


def _first_measure(state: Any, house: House, device: HomeDevice, now: datetime) -> datetime | None:
    since = house_history.first_month(state)
    if since is None:
        return None
    start, _ = house_history.day_bounds(since, since, house.zone)
    return min(house.consumption_of(device, start, now), default=None)


def refresh_links(state: Any, house: House, now: datetime) -> None:
    """Première mesure valide de chaque capteur relié : l'historique repris de Home Assistant peut
    la faire remonter. Elle ne redescend jamais : la purge des heures anciennes ne rend pas la
    parole à l'estimation."""
    devices = {device.key: device for device in house.home.devices}
    with _writing:
        for one in unmetered.load(state.database):
            if one.link is None or one.link.device not in devices:
                continue
            first = _first_measure(state, house, devices[one.link.device], now)
            before = one.link.measured_from
            if first is not None and (before is None or first < before):
                link = one.link.model_copy(update={"measured_from": first})
                unmetered.save(state.database, one.model_copy(update={"link": link}))


async def freeze_loop(state: Any) -> None:
    """Chaque heure : premières mesures des capteurs reliés, et jours devenus assez anciens
    figés, même si personne n'ouvre leur bilan."""
    while True:
        await asyncio.sleep(FREEZE_EVERY_S)
        try:
            if not unmetered.load(state.database):
                continue
            house = await house_history.house_of(state)
            await anyio.to_thread.run_sync(_freeze_recent, state, house, datetime.now(UTC))
        except Exception:
            logger.exception("Estimations des équipements sans capteur : rien de figé")


def _freeze_recent(state: Any, house: House, now: datetime) -> None:
    refresh_links(state, house, now)
    last = _today(house, now) - timedelta(days=unattributed.DAYS + 1)
    first = last - timedelta(days=unattributed.DAYS)
    kept = unmetered.frozen(state.database, first, last)
    if all(first + timedelta(days=n) in kept for n in range((last - first).days + 1)):
        return
    habits, _ = _habits(state, house, first, last, now)
    _raw(state, habits, [d for d in habits.days if first <= d <= last], _today(house, now), now)


# --- Déclarations -----------------------------------------------------------------------------


def _habits(
    state: Any, house: House, first: date, last: date, now: datetime
) -> tuple[unattributed.Habits, dict[datetime, float]]:
    """Habitudes autour de ces jours, et énergie non attribuée de chacune de leurs heures."""
    around = house_history.rests_around(state, house, first, last, now)
    start, end = house_history.day_bounds(first, last, house.zone)
    rests = {moment: kwh for moment, kwh in around.items() if start <= moment < end}
    return unattributed.Habits(around, house.zone), rests


def _common(parts: Mapping[str, float], key: str) -> float:
    """Énergie d'une heure partagée avec d'autres, sans savoir comment. La part propre d'un autre
    équipement, quand les puissances départagent, n'en est pas."""
    return sum(kwh for joint, kwh in parts.items() if joint != key and key in joint.split(TOGETHER))


class DayValue(BaseModel):
    day: date
    kwh: float | None = None  # estimé ; ``None`` : jour sans mesure
    shared_kwh: float = 0.0  # partagé avec un autre équipement, sans savoir comment
    measured_kwh: float | None = None  # donné par son capteur ; ``None`` : rien de mesuré


class Change(BaseModel):
    """Ce qu'un changement appliqué au passé modifie, du premier jour touché à aujourd'hui."""

    since: date
    before_kwh: float
    after_kwh: float
    shared_before_kwh: float
    shared_after_kwh: float
    others_before_kwh: float  # autres équipements sans capteur, seuls
    others_after_kwh: float
    unattributed_before_kwh: float
    unattributed_after_kwh: float


class Preview(BaseModel):
    days: list[DayValue]
    seen_days: int
    measured_days: int
    energy_kwh: float
    mean_w: int | None = None
    change: Change | None = None


class Form(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    icon: Icon = "OtherLoad"
    habit: Habit
    since: date | None = None  # ``None`` : à partir d'aujourd'hui


class PreviewForm(Form):
    id: str | None = None  # équipement modifié
    name: str = "?"


def _find(devices: Sequence[Unmetered], key: str) -> Unmetered:
    found = next((d for d in devices if d.id == key and d.ended is None), None)
    if found is None:
        raise HTTPException(status_code=404, detail="unmetered_unknown")
    return found


def _checked(state: Any, house: House, form: Form, own: str | None, today: date) -> None:
    def refuse(code: str) -> None:
        raise HTTPException(status_code=422, detail=[{"code": code}])

    names = {
        device.name.strip().casefold()
        for device in unmetered.load(state.database)
        if device.id != own and device.ended is None
    } | {device.name.strip().casefold() for device in house.home.devices}
    if not form.name.strip():
        refuse("name_missing")
    if form.name.strip().casefold() in names:
        refuse("name_used")
    if form.habit.parent is None and not form.habit.slots:
        refuse("slot_missing")
    if any(slot.start == slot.end for slot in form.habit.slots):
        refuse("slot_empty")
    if any((s.first_month is None) != (s.last_month is None) for s in form.habit.slots):
        refuse("season_incomplete")
    if form.habit.parent is not None and form.habit.parent not in {
        device.key
        for device in house.home.devices
        if any(s.role is Role.ENERGY_CONSUMED for s in device.sensors)
    }:
        refuse("parent_unknown")
    if form.since is not None and form.since > today:
        refuse("since_future")


def _changed(before: Unmetered | None, form: Form, today: date, now: datetime) -> Unmetered:
    """L'équipement avec ce formulaire. Un changement de nom ou d'icône seul ne crée pas de
    version : il ne touche à aucune estimation."""
    since = form.since or today
    device = before or Unmetered(id=uuid.uuid4().hex[:12], name=form.name, created_at=now)
    same = bool(device.versions) and form.since is None and device.habit(today) == form.habit
    version = unmetered.Version(since=since, recorded_at=now, habit=form.habit)
    return Unmetered.model_validate(
        {
            **device.model_dump(),
            "name": form.name,
            "icon": form.icon,
            "versions": [*device.versions, *([] if same else [version])],
        }
    )


def _sums(hours: Hours, key: str) -> tuple[float, float, float]:
    """(lui seul, partagé avec un autre, les autres sans lui)."""
    alone = shared = others = 0.0
    for parts in hours.values():
        for one, kwh in parts.items():
            if one == key:
                alone += kwh
            elif key in one.split(TOGETHER):
                shared += kwh
            else:
                others += kwh
    return alone, shared, others


def _preview(state: Any, house: House, form: PreviewForm, now: datetime) -> Preview:
    today = _today(house, now)
    since = form.since or today
    devices = unmetered.load(state.database)
    before = _find(devices, form.id) if form.id else None
    # L'aperçu montre les 28 derniers jours tels que ce formulaire les lirait, même quand il ne
    # s'applique qu'à partir d'aujourd'hui.
    first_shown = today - timedelta(days=SHOWN_DAYS)
    device = before or Unmetered(id="new", name=form.name, created_at=now)
    changed = _changed(device, form, today, now)
    tried = _changed(device, form.model_copy(update={"since": first_shown}), today, now)
    rest = [device for device in devices if before is None or device.id != before.id]
    habits, rests = _habits(state, house, min(since, first_shown), today, now)
    shown = [first_shown + timedelta(days=n) for n in range(SHOWN_DAYS)]
    known = [day for day in shown if habits.days.get(day)]
    trial = [*rest, tried]
    hours = unmetered.settled(
        _raw(state, habits, known, today, now, trial, first_shown), trial, rests
    )
    own: dict[date, float] = defaultdict(float)
    shared: dict[date, float] = defaultdict(float)
    count = 0
    for moment, parts in hours.items():
        for key, kwh in parts.items():
            if device.id not in key.split(TOGETHER):
                continue
            day = moment.astimezone(house.zone).date()
            (own if key == device.id else shared)[day] += kwh
            count += 1
    seen = own.keys() | shared.keys()
    total = sum(own.values()) + sum(shared.values())
    change = None
    if since < today:
        after = [*rest, changed]
        days = [day for day in habits.days if since <= day <= today]
        old = unmetered.settled(_raw(state, habits, days, today, now), devices, rests)
        new = unmetered.settled(_raw(state, habits, days, today, now, after, since), after, rests)
        start, _ = house_history.day_bounds(since, since, house.zone)
        whole = sum(kwh for moment, kwh in rests.items() if moment >= start)
        a, b = _sums(old, device.id), _sums(new, device.id)
        change = Change(
            since=since,
            before_kwh=round(a[0], 3),
            after_kwh=round(b[0], 3),
            shared_before_kwh=round(a[1], 3),
            shared_after_kwh=round(b[1], 3),
            others_before_kwh=round(a[2], 3),
            others_after_kwh=round(b[2], 3),
            unattributed_before_kwh=round(whole - sum(a), 3),
            unattributed_after_kwh=round(whole - sum(b), 3),
        )
    return Preview(
        days=[
            DayValue(
                day=day,
                kwh=round(own.get(day, 0.0), 3) if day in known else None,
                shared_kwh=round(shared.get(day, 0.0), 3),
            )
            for day in shown
        ],
        seen_days=len(seen),
        measured_days=len(known),
        energy_kwh=round(total, 3),
        mean_w=round(1000 * total / count) if count else None,
        change=change,
    )


def _store(state: Any, house: House, device: Unmetered, since: date, now: datetime) -> None:
    """Refait les jours figés que ce changement voulu couvre, puis l'enregistre."""
    today = _today(house, now)
    old = today - timedelta(days=unattributed.DAYS)
    first = max(since, house_history.first_month(state) or since)
    if first < old:
        habits, _ = _habits(state, house, first, old, now)
        kept = unmetered.frozen(state.database, first, old - timedelta(days=1))
        others = [one for one in unmetered.load(state.database) if one.id != device.id]
        devices = [*others, device]
        # Un jour dont les heures ont été purgées depuis n'est pas refait : rien ne le permet.
        told = _told(state, first, old)
        fresh = {
            day: unmetered.estimate(habits, day, devices, told.get(day))
            for day in habits.days
            if first <= day < old and (day in kept or _settles(habits, day, today, devices))
        }
        unmetered.freeze(state.database, fresh, now, revised=kept)
    unmetered.save(state.database, device)


class Declared(BaseModel):
    """Un équipement déclaré, pour l'onglet « Sans capteur »."""

    id: str
    name: str
    icon: Icon
    habit: Habit
    versions: list[unmetered.Version]
    linked: str | None = None  # appareil suivi
    measured_from: datetime | None = None
    seen_days: int = 0  # sur les derniers jours entiers
    measured_days: int = 0
    energy_kwh: float = 0.0
    shared_kwh: float = 0.0
    cost_eur: float | None = None  # de son énergie propre, comme les bilans
    days: list[DayValue] = []


class Overview(BaseModel):
    devices: list[Declared] = []
    suggestion: Pattern | None = None
    similar: str | None = None  # équipement déclaré aux heures voisines de la suggestion
    dismissed: list[Pattern] = []
    faded: list[Pattern] = []  # ignorées qui ne reviennent plus assez : rien à proposer


def _overview(state: Any, house: House, now: datetime) -> Overview:
    today = _today(house, now)
    first, last = today - timedelta(days=SHOWN_DAYS), today - timedelta(days=1)
    refresh_links(state, house, now)
    declared = unmetered.load(state.database)
    habits, rests = _habits(state, house, first, last, now)
    days = [day for day in habits.days if first <= day <= last]
    hours = unmetered.settled(_raw(state, habits, days, today, now), declared, rests)
    ignored = unmetered.dismissed(state.database)
    seen = unmetered.patterns(habits, days, unmetered.taken(hours))
    found = [one for one in seen if not any(one.like(other) for other in ignored)]
    # Celle que l'utilisateur vient de rétablir d'abord : une autre, plus grosse, la cacherait.
    if (again := unmetered.restored(state.database)) is not None:
        found.sort(key=lambda one: not one.like(again))
    names = {device.key for device in house.home.devices}
    start, end = house_history.day_bounds(first, last, house.zone)
    shares = house_history.shares_of(house.flows(start, end), house) if declared else {}
    shown = []
    for device in declared:
        if device.ended is not None or not device.versions:
            continue
        mine = {
            moment: parts
            for moment, parts in hours.items()
            if any(device.id in key.split(TOGETHER) for key in parts)
        }
        alone, shared, _ = _sums(mine, device.id)
        own = {m: parts[device.id] for m, parts in mine.items() if device.id in parts}
        daily = {
            day: DayValue(day=day, kwh=0.0 if day in days else None)
            for day in (first + timedelta(days=n) for n in range(SHOWN_DAYS))
        }
        for moment, parts in mine.items():
            value = daily[moment.astimezone(house.zone).date()]
            kwh = parts.get(device.id, 0.0)
            value.kwh = round((value.kwh or 0.0) + kwh, 6)
            value.shared_kwh = round(value.shared_kwh + _common(parts, device.id), 6)
        shown.append(
            Declared(
                id=device.id,
                name=device.name,
                icon=device.icon,
                habit=device.habit(today) or device.versions[-1].habit,
                versions=device.versions,
                linked=device.link.device if device.link and device.link.device in names else None,
                measured_from=device.link.measured_from if device.link else None,
                seen_days=len({m.astimezone(house.zone).date() for m in mine}),
                measured_days=len(days),
                energy_kwh=round(alone, 3),
                shared_kwh=round(shared, 3),
                cost_eur=house_history.device_cost(own, shares)[0] if own else None,
                days=list(daily.values()),
            )
        )
    suggestion = found[0] if found else None
    return Overview(
        devices=shown,
        suggestion=suggestion,
        similar=_similar(suggestion, shown, today) if suggestion else None,
        dismissed=ignored,
        faded=[one for one in ignored if not any(other.like(one) for other in seen)],
    )


def _similar(pattern: Pattern, devices: Sequence[Declared], today: date) -> str | None:
    """Équipement déclaré à la même heure ou juste à côté : peut-être le même, à confirmer."""
    near = set(range(pattern.start - 1, pattern.end + 1))
    for device in devices:
        if device.linked or device.habit.parent:
            continue
        for slot in device.habit.slots:
            open_slot = slot.model_copy(update={"first_month": None, "last_month": None})
            if any(open_slot.covers(today, hour % 24) for hour in near):
                return device.id
    return None


async def _house(request: Request) -> tuple[Any, House, datetime]:
    state = request.app.state
    return state, await house_history.house_of(state), datetime.now(UTC)


@router.get("/api/unmetered")
async def overview_route(request: Request) -> Overview:
    state, house, now = await _house(request)
    return await anyio.to_thread.run_sync(_overview, state, house, now)


@router.get("/api/unmetered/days/{day}")
async def day_route(request: Request, day: date) -> DayDevices:
    """Ce qui peut être annoncé pour ce jour, d'aujourd'hui à J+6 ; 422 en dehors."""
    state, house, now = await _house(request)
    return await anyio.to_thread.run_sync(day_devices, state, house, day, now)


@router.put("/api/unmetered/days/{day}/{key}")
async def announce_route(request: Request, day: date, key: str, form: Announce) -> DayDevices:
    state, house, now = await _house(request)
    return await anyio.to_thread.run_sync(announce, state, house, day, key, form, now)


@router.delete("/api/unmetered/days/{day}/{key}")
async def withdraw_route(request: Request, day: date, key: str) -> DayDevices:
    state, house, now = await _house(request)
    return await anyio.to_thread.run_sync(announce, state, house, day, key, None, now)


@router.post("/api/unmetered/preview")
async def preview_route(request: Request, form: PreviewForm) -> Preview:
    """Ce que donnerait ce formulaire, sans rien enregistrer."""
    state, house, now = await _house(request)
    return await anyio.to_thread.run_sync(_preview, state, house, form, now)


@router.post("/api/unmetered", status_code=201)
async def create_route(request: Request, form: Form) -> Unmetered:
    return await _record(request, form, None)


@router.put("/api/unmetered/{key}")
async def update_route(request: Request, key: str, form: Form) -> Unmetered:
    return await _record(request, form, key)


async def _record(request: Request, form: Form, key: str | None) -> Unmetered:
    state, house, now = await _house(request)
    today = _today(house, now)

    def write() -> Unmetered:
        with _writing:
            before = _find(unmetered.load(state.database), key) if key else None
            _checked(state, house, form, key, today)
            device = _changed(before, form, today, now)
            _store(state, house, device, form.since or today, now)
            return device

    return await anyio.to_thread.run_sync(write)


class Past(BaseModel):
    """Estimations passées d'un équipement : ce qu'une suppression peut retirer."""

    estimated_kwh: float
    shared_kwh: float  # part commune avec un autre équipement : jamais retirée


@router.get("/api/unmetered/{key}/past")
async def past_route(request: Request, key: str) -> Past:
    state, house, now = await _house(request)

    def read() -> Past:
        devices = unmetered.load(state.database)
        device = _find(devices, key)
        today = _today(house, now)
        first = min((v.since for v in device.versions), default=today)
        first = max(first, house_history.first_month(state) or first)
        habits, rests = _habits(state, house, first, today, now)
        raw = _raw(state, habits, [d for d in habits.days if first <= d <= today], today, now)
        alone, shared, _ = _sums(unmetered.settled(raw, devices, rests), key)
        return Past(estimated_kwh=round(alone, 3), shared_kwh=round(shared, 3))

    return await anyio.to_thread.run_sync(read)


@router.delete("/api/unmetered/{key}", status_code=204)
async def delete_route(request: Request, key: str, withdraw: bool = Query(default=False)) -> None:
    """Plus rien à partir d'aujourd'hui. ``withdraw`` : ses estimations passées aussi reviennent
    dans la consommation non attribuée. Aucune mesure n'est touchée."""
    state, house, now = await _house(request)

    def write() -> None:
        with _writing:
            device = _find(unmetered.load(state.database), key)
            ended = device.model_copy(update={"ended": _today(house, now), "withdrawn": withdraw})
            unmetered.save(state.database, ended)

    await anyio.to_thread.run_sync(write)


# --- Relier un capteur ------------------------------------------------------------------------


class LinkForm(BaseModel):
    """Un appareil déjà suivi, ou un capteur d'énergie de Home Assistant pas encore utilisé."""

    device: str | None = None
    entity_id: str | None = None


class Sources(BaseModel):
    devices: list[tuple[str, str]] = []  # (clé, nom) des appareils suivis
    sensors: list[EntityChoice] = []


class LinkPreview(BaseModel):
    measured_from: datetime | None = None  # ``None`` : aucune mesure connue encore
    # Fin de l'estimation : cette mesure, ou celle d'un capteur relié avant et retiré depuis.
    stopped_from: datetime | None = None
    days: list[DayValue]
    estimated_kwh: float  # reste estimé, avant sa première mesure
    replaced_kwh: float  # estimé jusqu'ici, remplacé par des mesures
    measured_kwh: float | None = None  # ``None`` : aucune heure mesurée sur ces jours


def _sources(state: Any, house: House) -> Sources:
    linked = {d.link.device for d in unmetered.load(state.database) if d.link is not None}
    used = {s.entity_id for device in house.home.devices for s in device.sensors}
    client = getattr(state, "home_assistant", None)
    choices = sensor_choices(client.snapshot) if client and client.snapshot else []
    return Sources(
        devices=[
            (device.key, device.name)
            for device in house.home.devices
            if device.key not in linked
            and any(s.role is Role.ENERGY_CONSUMED for s in device.sensors)
        ],
        sensors=[
            choice
            for choice in choices
            if Role.ENERGY_CONSUMED in choice.roles and choice.entity_id not in used
        ],
    )


def _linkable(house: House, device: Unmetered) -> Unmetered:
    """Un seul capteur à la fois : le remplacer se fait dans les réglages de l'appareil suivi."""
    if device.link and device.link.device in {one.key for one in house.home.devices}:
        raise HTTPException(status_code=409, detail="already_linked")
    return device


def _chosen(state: Any, house: House, form: LinkForm) -> HomeDevice | EntityChoice:
    """L'appareil ou le capteur demandé, s'il ne compte pas déjà pour un autre équipement."""
    found = _sources(state, house)
    if form.device is not None and form.device in {key for key, _ in found.devices}:
        return next(d for d in house.home.devices if d.key == form.device)
    if form.entity_id is not None:
        for choice in found.sensors:
            if choice.entity_id == form.entity_id:
                return choice
    raise HTTPException(status_code=409, detail="sensor_used")


@router.get("/api/unmetered/sources")
async def sources_route(request: Request) -> Sources:
    state, house, _ = await _house(request)
    return _sources(state, house)


@router.post("/api/unmetered/{key}/link/preview")
async def link_preview_route(request: Request, key: str, form: LinkForm) -> LinkPreview:
    state, house, now = await _house(request)
    device = _linkable(house, _find(unmetered.load(state.database), key))
    source = _chosen(state, house, form)
    today = _today(house, now)
    # Aujourd'hui compris : un capteur posé ce matin a déjà des mesures à montrer.
    first = today - timedelta(days=SHOWN_DAYS - 1)
    start, _ = house_history.day_bounds(first, first, house.zone)
    if isinstance(source, HomeDevice):
        meter = await anyio.to_thread.run_sync(house.consumption_of, source, start, now)
        begin = await anyio.to_thread.run_sync(_first_measure, state, house, source, now)
    else:
        # Ses statistiques dans HA : celles que WattSlot reprendra une fois le capteur relié.
        try:
            rows = await history.statistics(
                state.home_assistant, source.entity_id, HOUR, now, counter=True
            )
        except Exception:  # noqa: BLE001 — HA occupé ou capteur sans statistiques
            rows = []
        read = history.group(rows, True, lambda moment: moment, now)
        every = {moment: kwh for moment, (kwh, _, _) in read.items() if kwh is not None}
        meter = {moment: kwh for moment, kwh in every.items() if moment >= start}
        begin = min(every, default=None)
    before = device.link.measured_from if device.link else None
    stop = min((moment for moment in (before, begin) if moment is not None), default=None)

    def build() -> LinkPreview:
        devices = unmetered.load(state.database)
        habits, rests = _habits(state, house, first, today, now)
        known = [day for day in habits.days if first <= day <= today]
        hours = unmetered.settled(_raw(state, habits, known, today, now), devices, rests)
        shown: dict[date, DayValue] = {
            day: DayValue(day=day, kwh=0.0 if day in known else None)
            for day in (first + timedelta(days=n) for n in range(SHOWN_DAYS))
        }
        estimated = replaced = 0.0
        for moment, parts in hours.items():
            kwh = parts.get(device.id, 0.0)
            if stop is not None and moment >= stop:
                replaced += kwh
                continue
            estimated += kwh
            value = shown[moment.astimezone(house.zone).date()]
            value.kwh = (value.kwh or 0.0) + kwh
            value.shared_kwh += _common(parts, device.id)
        for moment, kwh in meter.items():
            day = shown.get(moment.astimezone(house.zone).date())
            if day is not None:
                day.measured_kwh = (day.measured_kwh or 0.0) + kwh
        # Plus estimé, et capteur muet ce jour-là : sans mesure, et non zéro.
        for value in shown.values():
            if (
                stop is not None
                and value.day >= stop.astimezone(house.zone).date()
                and value.measured_kwh is None
                and not value.kwh
                and not value.shared_kwh
            ):
                value.kwh = None
        return LinkPreview(
            measured_from=begin,
            stopped_from=stop,
            days=list(shown.values()),
            estimated_kwh=round(estimated, 3),
            replaced_kwh=round(replaced, 3),
            measured_kwh=round(sum(meter.values()), 3) if meter else None,
        )

    return await anyio.to_thread.run_sync(build)


@router.post("/api/unmetered/{key}/link")
async def link_route(request: Request, key: str, form: LinkForm) -> Unmetered:
    """L'équipement devient un appareil suivi, sous le même nom. Son estimation s'arrête à sa
    première mesure valide et ne reprend jamais."""
    state, house, now = await _house(request)
    device = _linkable(house, _find(unmetered.load(state.database), key))
    source = _chosen(state, house, form)
    if isinstance(source, EntityChoice):
        home = home_model.load(state.graph)
        added = HomeDevice(
            key=f"unmetered-{device.id}",
            kind=DeviceKind.OTHER_LOAD,
            nature=None if device.icon == "OtherLoad" else Nature(device.icon),
            name=device.name,
            sensors=[
                HomeSensor(
                    entity_id=source.entity_id,
                    role=Role.ENERGY_CONSUMED,
                    resets_daily=source.resets_daily,
                )
            ],
        )
        home_model.save(state.graph, home.model_copy(update={"devices": [*home.devices, added]}))
        saved = home_model.load(state.graph)
        configuration.follow_replaced(state.graph, home, saved)
        if state.ingestor:
            await state.ingestor.reload(saved)
        source = added
    house, target = await house_history.house_of(state), source.key

    def write() -> Unmetered:
        with _writing:
            # Relu : une modification a pu être enregistrée entre-temps.
            devices = unmetered.load(state.database)
            device = _linkable(house, _find(devices, key))
            if any(one.link and one.link.device == target for one in devices if one.id != key):
                raise HTTPException(status_code=409, detail="sensor_used")
            # Relié avant à un appareil retiré depuis : ses heures ne redeviennent pas estimées.
            before = device.link.measured_from if device.link else None
            link = unmetered.Link(device=target, measured_from=before)
            unmetered.save(state.database, device.model_copy(update={"link": link}))
            refresh_links(state, house, now)
            return next(one for one in unmetered.load(state.database) if one.id == key)

    return await anyio.to_thread.run_sync(write)


# --- Suggestions ignorées ---------------------------------------------------------------------


@router.post("/api/unmetered/dismissed", status_code=204)
def dismiss_route(request: Request, pattern: Pattern) -> None:
    """Ignorée tant que l'habitude reste la même (``Pattern.like``)."""
    database = request.app.state.database
    kept = [one for one in unmetered.dismissed(database) if not one.like(pattern)]
    unmetered.save_dismissed(database, [*kept, pattern])


@router.post("/api/unmetered/dismissed/restore", status_code=204)
def restore_route(request: Request, pattern: Pattern) -> None:
    database = request.app.state.database
    kept = [one for one in unmetered.dismissed(database) if one != pattern]
    unmetered.save_dismissed(database, kept)
    unmetered.save_restored(database, pattern)
