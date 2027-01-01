"""Équipements sans capteur : ce que l'utilisateur déclare, et la part de la consommation non
attribuée que WattSlot leur attribue.

Toujours une **estimation**, pour les bilans et la frise. Ces déclarations restent hors du modèle de
la maison : le calcul du planning et l'export ne les connaissent pas. Seule une annonce de
l'utilisateur pour un jour (``planning/announced.py``) change la consommation prévue.

- Une journée ne donne quelque chose à un équipement que si son habitude y est visible : une
  consommation récurrente (``unattributed.py``) à ses heures, d'une taille comparable à celle des
  autres jours. Une petite consommation d'autre chose dans sa plage ne lui est pas attribuée, et ce
  qui dépasse nettement l'ordinaire reste un pic.
- L'énergie d'une heure n'est donnée qu'une fois. Deux équipements aux mêmes heures la portent
  ensemble, sauf si leurs puissances désignent nettement l'un, l'autre ou les deux.
- Chaque changement est une **version** datée : une journée suit la dernière version enregistrée
  parmi celles qui la couvrent. Un changement « dès aujourd'hui » ne touche donc aucun jour passé.
- Une estimation s'affine pendant ``unattributed.DAYS`` jours, puis est **figée** en base : ni les
  habitudes qui changent, ni un capteur ajouté ne la recalculent.
"""

import json
import sqlite3
from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from datetime import UTC, date, datetime, timedelta
from itertools import combinations
from statistics import median
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from wattslot.planning import announced
from wattslot.unattributed import Habits

Icon = Literal["AirConditioner", "Heater", "Oven", "Vehicle", "OtherLoad"]

LEAST_SHARE = 0.25  # en dessous de cette part de son énergie habituelle, ce n'est pas lui
# Vraies bornes d'un fonctionnement, au quart d'heure (``seen_between``).
STEP = timedelta(minutes=15)
REACH = timedelta(hours=2)  # jusqu'où le chercher hors de ses heures
ON_SHARE = 0.25  # en marche : cette part de sa plus forte puissance, au-dessus du repos
LEAST_KW = 0.3  # une puissance plus petite ne se distingue pas du reste de la maison
STEADY = 0.75  # part des quarts d'heure en marche entre les bornes ; sinon elles ne valent rien

MOST_SHARE = 1.5  # au-dessus de tant de fois ses plus fortes heures, le surplus est un pic
CLOSE_POWER = 0.1  # deux équipements : la puissance désigne une combinaison à moins de cet écart…
FAR_POWER = 0.2  # … si toutes les autres sont au moins aussi loin
TOGETHER = "+"  # clé d'une énergie portée par plusieurs équipements

Hours = dict[datetime, dict[str, float]]  # heure (UTC) → équipement, ou plusieurs → kWh


class Slot(BaseModel):
    """Heures d'horloge, ``end`` non compris ; ``end`` avant ``start`` : la plage passe minuit.
    ``first_month`` et ``last_month`` : seulement cette partie de l'année."""

    start: int = Field(ge=0, le=23)
    end: int = Field(ge=1, le=24)
    first_month: int | None = Field(default=None, ge=1, le=12)
    last_month: int | None = Field(default=None, ge=1, le=12)

    def covers(self, day: date, hour: int) -> bool:
        if self.first_month is not None and self.last_month is not None:
            low, high = self.first_month, self.last_month
            inside = low <= day.month <= high if low <= high else not high < day.month < low
            if not inside:
                return False
        if self.start < self.end:
            return self.start <= hour < self.end
        return hour >= self.start or hour < self.end


class Habit(BaseModel):
    """Ce qui décide d'une estimation ; ``parent`` : appareil suivi qui mesure déjà celui-ci."""

    slots: list[Slot] = Field(default=[], max_length=6)
    power_w: int | None = Field(default=None, ge=1, le=50000)
    parent: str | None = None


class Version(BaseModel):
    since: date
    recorded_at: datetime
    habit: Habit


class Link(BaseModel):
    """Appareil suivi qui a pris la suite, et sa première mesure valide."""

    device: str
    measured_from: datetime | None = None  # ``None`` : rien de mesuré encore


class AnnouncedRun(BaseModel):
    """Équipement sans capteur dont l'utilisateur a dit qu'il tournera ce jour-là."""

    id: str = ""  # pour ouvrir son annonce
    device: str
    icon: Icon
    start_hour: int
    end_hour: int


class Unmetered(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=60)
    icon: Icon = "OtherLoad"
    created_at: datetime
    versions: list[Version] = []
    ended: date | None = None  # supprimé : plus rien à partir de ce jour
    withdrawn: bool = False  # ses estimations passées aussi sont rendues au non attribué
    link: Link | None = None

    @field_validator("name")
    @classmethod
    def _trimmed(cls, value: str) -> str:
        if not (value := value.strip()):
            raise ValueError("nom vide")
        return value

    def habit(self, day: date) -> Habit | None:
        """Celle de la dernière version enregistrée parmi celles qui couvrent ce jour."""
        if self.ended is not None and day >= self.ended:
            return None
        return next((v.habit for v in reversed(self.versions) if v.since <= day), None)

    def measured(self, moment: datetime) -> bool:
        """Mesuré par son capteur depuis cette heure ou avant : plus jamais estimé, même quand
        le capteur s'interrompt ensuite."""
        start = self.link.measured_from if self.link else None
        return start is not None and moment >= start


def _split(kwh: float, there: Sequence[tuple[str, int | None]]) -> dict[str, float]:
    """Énergie d'une heure entre les équipements possibles. Sans certitude : une part commune."""
    ids = [key for key, _ in there]
    if len(ids) == 1:
        return {ids[0]: kwh}
    shared = {TOGETHER.join(sorted(ids)): kwh}
    powers = {key: watts for key, watts in there if watts is not None}
    if len(powers) < len(ids):
        return shared
    ranked = sorted(
        (abs(1000 * kwh - total) / total, some)
        for size in range(1, len(ids) + 1)
        for some in combinations(sorted(ids), size)
        if (total := sum(powers[key] for key in some))
    )
    if ranked[0][0] > CLOSE_POWER or ranked[1][0] < FAR_POWER:
        return shared
    some = ranked[0][1]
    total = sum(powers[key] for key in some)
    return {key: kwh * powers[key] / total for key in some}


def _strong(values: Sequence[float]) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(0.9 * len(ordered)))]


def _where_told(
    habits: Habits, day: date, devices: Iterable[Unmetered], told: Mapping[str, Mapping[int, float]]
) -> dict[datetime, list[tuple[Unmetered, float]]]:
    """Heures annoncées pour ce jour où une consommation d'une taille comparable se voit bien,
    habituelle ou non → équipements annoncés là, avec leur énergie attendue."""
    split = {hour.moment.astimezone(UTC): hour for hour in habits.split(day)}
    there: dict[datetime, list[tuple[Unmetered, float]]] = defaultdict(list)
    for device in devices:
        hours = told.get(device.id, {})
        habit = device.habit(day)
        if habit is None or habit.parent is not None:
            continue
        own = {
            moment: hours[hour.moment.hour]
            for moment, hour in split.items()
            if hour.moment.hour in hours and hour.kind != "unsplit" and not device.measured(moment)
        }
        above = sum(split[moment].above for moment in own)
        if above <= 0 or above < LEAST_SHARE * sum(own.values()):
            continue
        for moment, kwh in own.items():
            if split[moment].above > 0:
                there[moment].append((device, kwh))
    return there


def estimate(
    habits: Habits,
    day: date,
    devices: Iterable[Unmetered],
    told: Mapping[str, Mapping[int, float]] | None = None,
) -> Hours:
    """Ce que chaque équipement a probablement consommé ce jour-là, heure par heure. Rien les
    jours où l'habitude n'est pas visible. ``told`` : énergie attendue aux heures annoncées pour ce
    jour ; il est cherché là, et à ses heures habituelles seulement si rien ne s'y voit."""
    devices = list(devices)
    called = _where_told(habits, day, devices, told) if told else {}
    seen = {device.id for those in called.values() for device, _ in those}
    active = [
        (device, habit)
        for device in devices
        if (habit := device.habit(day)) is not None
        and habit.slots
        and habit.parent is None
        and device.id not in seen
    ]
    if not active and not called:
        return {}
    usual = {
        hour.moment.astimezone(UTC): hour
        for hour in habits.split(day)
        if hour.kind == "recurring" and hour.above > 0
    }
    if not usual and not called:
        return {}
    clocks = {hour.moment.hour for hour in usual.values()}
    levels = habits.excesses(day, clocks)  # heure d'horloge → autre jour → dépassement net
    there: dict[datetime, list[tuple[str, int | None]]] = defaultdict(list)
    for device, habit in active:
        for slot in habit.slots:
            own = [
                moment
                for moment, hour in usual.items()
                if slot.covers(day, hour.moment.hour) and not device.measured(moment)
            ]
            if not own:
                continue
            totals: dict[date, float] = defaultdict(float)
            for clock in {usual[moment].moment.hour for moment in own}:
                for other, kwh in levels[clock].items():
                    totals[other] += kwh
            if sum(usual[m].above for m in own) < LEAST_SHARE * median(totals.values()):
                continue  # quelque chose de bien plus petit que lui
            for moment in own:
                if all(key != device.id for key, _ in there[moment]):
                    there[moment].append((device.id, habit.power_w))
    above = {hour.moment.astimezone(UTC): hour.above for hour in habits.split(day)}
    found: Hours = {}
    for moment in sorted({*there, *called}):
        some = [*there.get(moment, [])]
        most = _strong(list(levels[usual[moment].moment.hour].values())) if some else 0.0
        for device, kwh in called.get(moment, []):
            habit = device.habit(day)
            some.append((device.id, habit.power_w if habit else None))
            most += kwh
        found[moment] = _split(min(above[moment], MOST_SHARE * most), some)
    return found


def settled(kept: Hours, devices: Iterable[Unmetered], rests: Mapping[datetime, float]) -> Hours:
    """Estimation gardée, telle qu'elle s'affiche aujourd'hui : sans ce qu'un capteur a mesuré
    depuis, sans les estimations retirées, et jamais plus que ce qui n'est attribué à rien (des
    mesures corrigées, un appareil suivi ajouté avec son historique)."""
    known = {device.id: device for device in devices}
    found: Hours = {}
    for moment, parts in kept.items():
        room = max(0.0, rests.get(moment, 0.0))
        own: dict[str, float] = defaultdict(float)
        for key, kwh in parts.items():
            ids = [
                one
                for one in key.split(TOGETHER)
                if one in known and not known[one].measured(moment)
            ]
            # Une part commune reste celle de l'autre équipement : elle n'est pas retirée.
            if not ids or all(known[one].withdrawn for one in ids):
                continue
            own[TOGETHER.join(ids)] += kwh
        total = sum(own.values())
        if total <= 0 or room <= 0:
            continue
        ratio = min(1.0, room / total)
        found[moment] = {key: kwh * ratio for key, kwh in own.items()}
    return found


def seen_between(
    rest: Mapping[datetime, float], start: datetime, end: datetime
) -> tuple[datetime, datetime] | None:
    """Quand un équipement estimé dans [start, end) s'est vraiment mis en marche puis arrêté,
    d'après la puissance (kW) que rien n'explique à chaque quart d'heure. Il déborde de ses heures
    quand il y est déjà, ou encore, en marche. ``None`` : mesures absentes, ou trop hachées pour le
    dire (un compteur qui avance par gros pas)."""
    inside = [start + STEP * n for n in range(int((end - start) / STEP))]
    around = [
        kw
        for moment, kw in rest.items()
        if start - REACH <= moment < end + REACH and not start <= moment < end
    ]
    if not inside or any(moment not in rest for moment in inside) or len(around) < REACH / STEP / 2:
        return None
    calm = median(around)
    most = max(rest[moment] for moment in inside) - calm
    if most < LEAST_KW:
        return None

    def on(moment: datetime) -> bool:
        return rest.get(moment, calm) - calm > ON_SHARE * most

    first = next(moment for moment in inside if on(moment))
    last = next(moment for moment in reversed(inside) if on(moment))
    if first == start:
        while on(first - STEP) and first > start - REACH:
            first -= STEP
    if last + STEP == end:
        while on(last + STEP) and last + STEP < end + REACH:
            last += STEP
    length = int((last - first) / STEP) + 1
    if length < 2 or sum(on(first + STEP * n) for n in range(length)) < STEADY * length:
        return None  # un seul quart d'heure : peut-être le pas d'un compteur
    return first, last + STEP


def taken(hours: Hours) -> dict[datetime, float]:
    """Énergie attribuée de chaque heure, tous équipements confondus."""
    return {moment: sum(parts.values()) for moment, parts in hours.items()}


class Estimate(BaseModel):
    """Énergie estimée d'un équipement sans capteur sur une période, ou de plusieurs dont le
    partage n'est pas connu. Jamais une mesure."""

    key: str  # ``unmetered:`` et les identifiants
    devices: list[str]  # identifiants
    names: list[str]
    icon: Icon
    linked: str | None = None  # appareil suivi qui a pris la suite
    parent: str | None = None  # appareil suivi qui le mesure déjà : aucune énergie à son nom
    energy_kwh: float = 0.0
    cost_eur: float | None = None
    solar_percent: float | None = None
    covered_kwh: float | None = None  # comme ``DeviceEnergy`` : part dont le prix est connu
    priced_kwh: float | None = None
    priced_cost_eur: float | None = None
    saved_solar_eur: float | None = None
    saved_battery_eur: float | None = None
    days: int = 0  # jours où il a quelque chose
    slots: list[tuple[int, int]] = []  # heures d'horloge où il l'a
    reduced: bool = False  # des mesures ont changé depuis : l'estimation gardée n'y tient plus
    refining: bool = False  # des jours pas encore figés
    missing_hours: int = 0  # son capteur n'a rien donné, depuis sa première mesure


class UnmeteredBar(BaseModel):
    """Heures d'horloge qui se suivent. ``planned`` : heures pas encore mesurées, avec la part de
    l'équipement dans la consommation prévue ; sinon son estimation."""

    start_hour: int
    end_hour: int
    energy_kwh: float
    planned: bool
    # Minutes du jour où la consommation de la maison monte puis retombe, au quart d'heure ; rien
    # quand elle ne le montre pas nettement : il ne reste que les heures entières.
    start_min: int | None = None
    end_min: int | None = None


class UnmeteredRow(BaseModel):
    """Ligne de la frise d'un équipement sans capteur, ou de plusieurs aux mêmes heures."""

    key: str  # comme ``Estimate``
    devices: list[str]
    names: list[str]
    icon: Icon
    bars: list[UnmeteredBar]
    planned_hours: dict[int, float] = {}  # énergie de chaque heure prévue
    runs: bool | None = None  # annoncé pour ce jour : tournera, ou non
    skipped: list[UnmeteredBar] = []  # annoncé à l'arrêt : ce qui n'est plus prévu
    cost_eur: float | None = None


def as_usual(device: Unmetered, day: date) -> Unmetered | None:
    """L'équipement tel qu'il est déclaré pour ``day``, comme s'il l'avait toujours été : la
    consommation prévue contient aussi ce qu'il a pris avant sa déclaration. ``None`` : rien à
    attendre de lui ce jour-là, ou un capteur le mesure maintenant."""
    habit = device.habit(day)
    if habit is None or habit.parent is not None or (device.link and device.link.measured_from):
        return None
    slots = [
        slot.model_copy(update={"first_month": None, "last_month": None})
        for slot in habit.slots
        if any(slot.covers(day, hour) for hour in range(24))
    ]
    if not slots:
        return None
    always = Version(
        since=date.min,
        recorded_at=device.created_at,
        habit=habit.model_copy(update={"slots": slots}),
    )
    return device.model_copy(update={"versions": [always], "ended": None, "withdrawn": False})


# --- Suggestion --------------------------------------------------------------------------------

LEAST_TIMES = 7  # jours où elle revient, parmi les ``unattributed.DAYS`` derniers
LEAST_KWH = 0.5  # énergie moyenne de chaque fois
SAME_HOURS = 0.5  # deux habitudes se ressemblent : la moitié de leurs heures en commun…
SAME_KWH = 1.6  # … une énergie de chaque fois dans ce rapport au plus…
SAME_DAYS = 7  # … et un nombre de jours à celui-ci près


class Pattern(BaseModel):
    """Consommation qui revient, sans nom : quand, combien de jours, combien à chaque fois."""

    start: int
    end: int
    days: int
    measured_days: int
    energy_kwh: float  # en moyenne, les jours où elle est là
    mean_w: int

    def like(self, other: "Pattern") -> bool:
        own, its = set(range(self.start, self.end)), set(range(other.start, other.end))
        ratio = self.energy_kwh / other.energy_kwh if other.energy_kwh else SAME_KWH + 1
        return (
            len(own & its) >= SAME_HOURS * len(own | its)
            and 1 / SAME_KWH <= ratio <= SAME_KWH
            and abs(self.days - other.days) <= SAME_DAYS
        )


def patterns(
    habits: Habits, days: Iterable[date], given: Mapping[datetime, float]
) -> list[Pattern]:
    """Habitudes assez nettes pour demander ce que c'est, la plus grosse d'abord. ``given`` :
    énergie déjà attribuée. Un jour sans mesure n'est pas une absence."""
    measured = [day for day in days if habits.days.get(day)]
    clocks: dict[int, dict[date, float]] = defaultdict(lambda: defaultdict(float))
    for day in measured:
        for hour in habits.split(day):
            left = hour.above - given.get(hour.moment.astimezone(UTC), 0.0)
            if hour.kind == "recurring" and left > 0.05:
                clocks[hour.moment.hour][day] += left
    groups: list[list[int]] = []
    for clock in sorted(clocks):
        if groups and groups[-1][-1] == clock - 1:
            groups[-1].append(clock)
        else:
            groups.append([clock])
    found = []
    for group in groups:
        # Une heure rare au bord d'une plage ne l'allonge pas.
        most = max(len(clocks[clock]) for clock in group)
        while len(clocks[group[0]]) < most / 4:
            group.pop(0)
        while len(clocks[group[-1]]) < most / 4:
            group.pop()
        sums: dict[date, float] = defaultdict(float)
        for clock in group:
            for day, kwh in clocks[clock].items():
                sums[day] += kwh
        total = sum(sums.values())
        if len(sums) < LEAST_TIMES or total < LEAST_KWH * len(sums):
            continue
        hours = sum(len(clocks[clock]) for clock in group)
        found.append(
            Pattern(
                start=group[0],
                end=group[-1] + 1,
                days=len(sums),
                measured_days=len(measured),
                energy_kwh=round(total / len(sums), 3),
                mean_w=round(1000 * total / hours),
            )
        )
    return sorted(found, key=lambda one: -one.energy_kwh * one.days)


# --- En base ----------------------------------------------------------------------------------


def load(database: sqlite3.Connection) -> list[Unmetered]:
    """Tous, supprimés compris : leurs anciennes estimations gardent leur nom."""
    rows = database.execute("SELECT content FROM unmetered_devices ORDER BY rowid").fetchall()
    return [Unmetered.model_validate_json(row[0]) for row in rows]


def any_declared(database: sqlite3.Connection) -> bool:
    return database.execute("SELECT 1 FROM unmetered_devices LIMIT 1").fetchone() is not None


def version(database: sqlite3.Connection) -> str:
    """Change avec toute déclaration et toute annonce : clé des bilans gardés quelques minutes."""
    row = database.execute("SELECT GROUP_CONCAT(content) FROM unmetered_devices").fetchone()
    return str(row[0] or "") + announced.version(database)


def save(database: sqlite3.Connection, device: Unmetered) -> None:
    with database:
        database.execute(
            "INSERT INTO unmetered_devices (id, content) VALUES (?, ?) "
            "ON CONFLICT(id) DO UPDATE SET content = excluded.content",
            (device.id, device.model_dump_json()),
        )


def frozen(database: sqlite3.Connection, first: date, last: date) -> dict[date, Hours]:
    """Journées figées, telles qu'elles ont été écrites."""
    rows = database.execute(
        "SELECT day, content FROM unmetered_days WHERE day BETWEEN ? AND ?",
        (first.isoformat(), last.isoformat()),
    ).fetchall()
    return {
        date.fromisoformat(day): {
            datetime.fromisoformat(moment): parts for moment, parts in json.loads(content).items()
        }
        for day, content in rows
    }


def freeze(
    database: sqlite3.Connection,
    days: Mapping[date, Hours],
    now: datetime,
    revised: Collection[date] = (),
) -> None:
    """Fige ces journées. Une journée déjà figée ne change que si elle est dans ``revised`` : un
    changement voulu par l'utilisateur, noté comme tel (``revised_at``)."""
    with database:
        for day, hours in days.items():
            content = json.dumps(
                {
                    moment.isoformat(): {key: round(kwh, 6) for key, kwh in parts.items()}
                    for moment, parts in sorted(hours.items())
                }
            )
            stamp = now.isoformat()
            database.execute(
                "INSERT INTO unmetered_days (day, content, frozen_at) VALUES (?, ?, ?) "
                "ON CONFLICT(day) DO "
                + (
                    "UPDATE SET content = excluded.content, revised_at = excluded.frozen_at"
                    if day in revised
                    else "NOTHING"
                ),
                (day.isoformat(), content, stamp),
            )


RESTORED_KEY = "unmetered.restored"
DISMISSED_KEY = "unmetered.dismissed"


def restored(database: sqlite3.Connection) -> Pattern | None:
    """Dernière suggestion rétablie : posée avant les autres, même plus grosses."""
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (RESTORED_KEY,)
    ).fetchone()
    return Pattern.model_validate_json(row[0]) if row else None


def save_restored(database: sqlite3.Connection, pattern: Pattern) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (RESTORED_KEY, pattern.model_dump_json()),
        )


def dismissed(database: sqlite3.Connection) -> list[Pattern]:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (DISMISSED_KEY,)
    ).fetchone()
    return [Pattern.model_validate(item) for item in json.loads(row[0])] if row else []


def save_dismissed(database: sqlite3.Connection, found: Sequence[Pattern]) -> None:
    with database:
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (DISMISSED_KEY, json.dumps([one.model_dump() for one in found])),
        )


def announced_runs(
    database: sqlite3.Connection, first: date, last: date
) -> dict[date, list[AnnouncedRun]]:
    """Ce que l'utilisateur a dit qui tournera, par jour : une plage par suite d'heures annoncées.
    Ni « ne tournera pas », ni les heures d'habitude."""
    made = announced.load(database, first, last)
    if not made:
        return {}
    devices = {device.id: device for device in load(database)}
    found: dict[date, list[AnnouncedRun]] = {}
    for day, those in made.items():
        for one in those:
            device = devices.get(one.device)
            if device is None or as_usual(device, day) is None:
                continue  # supprimé, ou mesuré depuis par son capteur
            if one.current is None or not one.current.runs:
                continue
            runs: list[AnnouncedRun] = []
            for hour in sorted(one.current.told):
                if runs and runs[-1].end_hour == hour:
                    runs[-1].end_hour = hour + 1
                else:
                    runs.append(
                        AnnouncedRun(
                            id=device.id,
                            device=device.name,
                            icon=device.icon,
                            start_hour=hour,
                            end_hour=hour + 1,
                        )
                    )
            found.setdefault(day, []).extend(runs)
    for listed in found.values():
        listed.sort(key=lambda run: (run.start_hour, run.end_hour))
    return found
