"""Types précis d'une « Autre consommation » (note 36, 01/01/2027) : table de cuisson,
réfrigérateur, télévision… Sous-classes de ``OtherLoad`` dans la bibliothèque
(``home-energy.ttl``).

Un type précis ne change que le libellé et l'icône : le calcul continue de lire ``OtherLoad``.
WattSlot en propose d'après le nom de l'équipement, sans jamais rien enregistrer de lui-même :
l'utilisateur accepte, corrige ou écarte. Un nom ambigu (deux types possibles, ou aucun mot connu)
ne donne aucune proposition.
"""

import json
import re
import sqlite3
from typing import Literal

from pydantic import BaseModel

from wattslot.detection import KIND_KEYWORDS, DeviceKind, Nature, normalize
from wattslot.home_model import HomeDevice, HomeModel

SETTINGS_KEY = "type_proposals"

# Icône d'un équipement déclaré sans capteur : un type précis, ou aucun.
Icon = Literal[
    "Hob",
    "Oven",
    "Microwave",
    "RangeHood",
    "CoffeeMaker",
    "Refrigerator",
    "Freezer",
    "WineCooler",
    "Heater",
    "AirConditioner",
    "HeatPump",
    "Ventilation",
    "Dehumidifier",
    "HotTub",
    "WaterSoftener",
    "Irrigation",
    "Lighting",
    "Television",
    "Speaker",
    "Computer",
    "NetworkEquipment",
    "Vehicle",
    "ElectricBike",
    "OtherLoad",
]

# Mots qui désignent chaque type dans les six langues de l'application, en minuscules et sans
# accents, séparés par « , ». Mots entiers ; les mots à deux sens (« PC » : ordinateur ou prise de
# courant, « Whirlpool » : bain ou marque, « cuisinière » : four et table) n'y sont pas.
_WORDS: dict[Nature, str] = {
    Nature.HOB: "table de cuisson, plaque de cuisson, plaques de cuisson, plaque a induction, "
    "plaques a induction, plaque induction, plaques induction, table induction, "
    "table a induction, vitroceramique, hob, cooktop, induction hob, kochfeld, "
    "induktionskochfeld, placa de induccion, placa de coccion, vitroceramica, "
    "piano cottura, piano a induzione, kookplaat, inductiekookplaat",
    Nature.OVEN: "four, oven, backofen, horno, forno",
    Nature.MICROWAVE: "micro ondes, micro onde, microondes, four micro ondes, four a micro ondes, "
    "microwave, microwave oven, mikrowelle, microondas, horno microondas, microonde, "
    "forno a microonde, forno microonde, magnetron",
    Nature.RANGE_HOOD: "hotte, range hood, cooker hood, extractor hood, dunstabzug, "
    "dunstabzugshaube, campana extractora, cappa, cappa aspirante, afzuigkap",
    Nature.COFFEE_MAKER: "cafetiere, machine a cafe, expresso, espresso, nespresso, senseo, "
    "coffee maker, coffee machine, kaffeemaschine, kaffeevollautomat, cafetera, "
    "macchina caffe, macchina del caffe, koffiezetapparaat, koffiemachine",
    Nature.REFRIGERATOR: "frigo, frigidaire, refrigerateur, refrigerateur congelateur, "
    "frigo congelateur, frigo congelo, fridge, refrigerator, fridge freezer, kuhlschrank, "
    "kuhl gefrierkombination, frigorifico, frigorifico congelador, nevera, frigorifero, "
    "koelkast, koel vriescombinatie",
    Nature.FREEZER: "congelateur, congelo, freezer, gefrierschrank, gefriertruhe, congelador, "
    "congelatore, vriezer, diepvries, vrieskist",
    Nature.WINE_COOLER: "cave a vin, cave vin, wine cooler, wine cellar, wine fridge, "
    "weinkuhlschrank, weinklimaschrank, vinoteca, cantinetta, cantinetta vini, "
    "wijnkoelkast, wijnklimaatkast",
    Nature.HEATER: "chauffage, radiateur, radiateurs, convecteur, seche serviette, "
    "seche serviettes, poele a granules, poele a pellets, heater, heating, radiator, "
    "radiators, towel rail, heizung, heizkorper, heizlufter, calefaccion, calefactor, "
    "radiador, riscaldamento, termosifone, stufa, verwarming",
    Nature.AIR_CONDITIONER: "clim, climatisation, climatiseur, air conditioner, "
    "air conditioning, aircon, klimaanlage, klimagerat, aire acondicionado, condizionatore, "
    "climatizzatore, airco, airconditioning",
    Nature.HEAT_PUMP: "pompe a chaleur, pac, heat pump, heatpump, warmepumpe, bomba de calor, "
    "aerotermia, pompa di calore, warmtepomp",
    Nature.VENTILATION: "vmc, ventilation, ventilateur, ventilator, fan, luftung, lufter, "
    "ventilador, ventilacion, ventilatore, ventilazione, ventilatie",
    Nature.DEHUMIDIFIER: "deshumidificateur, dehumidifier, entfeuchter, luftentfeuchter, "
    "deshumidificador, deumidificatore, ontvochtiger, luchtontvochtiger",
    Nature.HOT_TUB: "spa, jacuzzi, hot tub, hidromasaje, vasca idromassaggio, bubbelbad",
    Nature.WATER_SOFTENER: "adoucisseur, water softener, enthartungsanlage, wasserentharter, "
    "descalcificador, addolcitore, waterontharder, ontharder",
    Nature.IRRIGATION: "arrosage, irrigation, sprinkler, sprinklers, bewasserung, riego, "
    "irrigazione, beregening, besproeiing",
    Nature.LIGHTING: "eclairage, lampe, lampes, lumiere, lumieres, ruban led, bande led, "
    "lighting, light, lights, lamp, lamps, led strip, beleuchtung, licht, lampen, leuchte, "
    "iluminacion, lampara, lamparas, luz, luces, illuminazione, luce, luci, lampada, "
    "lampade, verlichting",
    Nature.TELEVISION: "tv, tele, television, televiseur, fernseher, televisor, televisore, "
    "televisie",
    Nature.SPEAKER: "enceinte, enceintes, barre de son, caisson de basses, sonos, speaker, "
    "speakers, soundbar, subwoofer, lautsprecher, altavoz, altavoces, altoparlante, "
    "luidspreker, luidsprekers",
    Nature.COMPUTER: "ordinateur, ordinateurs, ordi, pc portable, pc gamer, gaming pc, computer, "
    "laptop, macbook, imac, ordenador, ordenador portatil, computadora portatil, rechner",
    Nature.NETWORK: "box internet, freebox, livebox, bbox, routeur, modem, "
    "repeteur wifi, borne wifi, mesh, extender, router, access point, fritzbox, fritz box, "
    "repetidor wifi, netwerk, netzwerk",
    Nature.VEHICLE: "voiture, voiture electrique, vehicule electrique, borne de recharge, "
    "borne recharge, wallbox, electric car, electric vehicle, car charger, ev charger, "
    "elektroauto, coche electrico, auto elettrica, elektrische auto, laadpaal",
    Nature.ELECTRIC_BIKE: "velo electrique, velos electriques, vae, e bike, ebike, "
    "electric bike, elektrofahrrad, pedelec, bicicleta electrica, bici elettrica, "
    "bicicletta elettrica, elektrische fiets",
}
# Types qui existaient déjà, dans les langues que la détection (``KIND_KEYWORDS``) n'a pas : pour
# chercher un type, et pour s'abstenir quand un nom en désigne deux (« pompe à chaleur piscine »).
_KINDS: dict[DeviceKind, str] = {
    DeviceKind.DISHWASHER: "geschirrspuler, spulmaschine, lavavajillas, lavastoviglie, vaatwasser",
    DeviceKind.DRYER: "trockner, waschetrockner, secadora, asciugatrice, wasdroger, droger",
    DeviceKind.WASHING_MACHINE: "machine a laver, waschmaschine, lavadora, lavatrice, wasmachine",
    DeviceKind.WATER_HEATER: "cumulus electrique, warmwasserbereiter, warmwasserspeicher, "
    "calentador de agua, termo electrico, scaldabagno, scaldacqua",
    DeviceKind.POOL_PUMP: "schwimmbad, poolpumpe, piscina, zwembad, zwembadpomp",
    DeviceKind.SOLAR: "panneaux, panneaux solaires, photovoltaique, pv, solar, solar panels",
    DeviceKind.BATTERY: "batterie, battery, bateria, batteria, batterij",
    DeviceKind.GRID: "reseau electrique, linky, grid, stromnetz, red electrica, stroomnet",
}
# Un nom qui contient l'une de ces expressions ne dit pas quel appareil est mesuré.
_UNCLEAR = (
    "apple tv, android tv, fire tv, chromecast tv, tv stick, box tv, tv box, meuble tv, "
    "multiprise, power strip, steckdosenleiste, regleta, ciabatta, stekkerdoos, "
    "plug four, socket four, outlet four, zone four, channel four"  # le nombre, en anglais
)


def _split(words: str) -> tuple[str, ...]:
    return tuple(word.strip() for word in words.split(","))


def words() -> dict[str, list[str]]:
    """Mots de chaque type, pour le chercher dans la liste (« frigo », « clim »)."""
    known = {kind.value: list(found) for kind, found in KIND_KEYWORDS}
    for kind, more in _KINDS.items():
        known[kind.value] = [*known.get(kind.value, []), *_split(more)]
    return known | {nature.value: list(_split(found)) for nature, found in _WORDS.items()}


_EXPRESSIONS = [
    *((word, key) for key, found in words().items() for word in found),
    *((word, "") for word in _split(_UNCLEAR)),
]
# Les plus longues d'abord : « cave à vin », « water heater » avant « heater ».
_PATTERN = re.compile(
    r"\b(?:"
    + "|".join(re.escape(w) for w, _ in sorted(_EXPRESSIONS, key=lambda e: -len(e[0])))
    + r")\b"
)
_TYPE_OF = dict(_EXPRESSIONS)


def recognize(name: str) -> Nature | None:
    """Type que dit ce nom ; ``None`` s'il n'en dit aucun, ou plusieurs."""
    found = {_TYPE_OF[word] for word in _PATTERN.findall(normalize(name))}
    only = found.pop() if len(found) == 1 else None
    return Nature(only) if only in set(Nature) else None


def unspecified(device: HomeDevice) -> bool:
    """« Autre consommation » sans type précis ni type propre."""
    return (
        device.kind is DeviceKind.OTHER_LOAD
        and device.nature is None
        and device.custom_type is None
    )


class Proposal(BaseModel):
    key: str
    nature: Nature


class Proposals(BaseModel):
    proposals: list[Proposal] = []
    others: int = 0  # équipements dont le nom ne dit pas ce qu'ils sont


class Choices(BaseModel):
    """Choix de l'utilisateur ; ``None`` : il le laisse en « Autre consommation »."""

    choices: dict[str, Nature | None]


class Refusals(BaseModel):
    off: bool = False  # « Ne plus proposer de types »
    kept: list[str] = []  # équipements laissés tels quels : plus proposés


def refusals(database: sqlite3.Connection) -> Refusals:
    row = database.execute(
        "SELECT value FROM app_settings WHERE key = ?", (SETTINGS_KEY,)
    ).fetchone()
    try:
        return Refusals.model_validate(json.loads(row[0])) if row else Refusals()
    except ValueError:
        return Refusals()


def refuse(
    database: sqlite3.Connection, *, keys: set[str] | None = None, off: bool = False
) -> None:
    """Retient les équipements laissés tels quels, ou la fin de toute proposition."""
    with database:
        # Lu et réécrit d'un seul tenant : deux refus simultanés s'ajoutent.
        database.execute("BEGIN IMMEDIATE")
        saved = refusals(database)
        value = Refusals(off=saved.off or off, kept=sorted({*saved.kept, *(keys or set())}))
        database.execute(
            "INSERT INTO app_settings VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (SETTINGS_KEY, value.model_dump_json()),
        )


def propose(home: HomeModel, refused: Refusals) -> Proposals:
    if refused.off:
        return Proposals()
    found = Proposals()
    for device in home.devices:
        if not unspecified(device):
            continue
        nature = recognize(device.name)
        if nature is None:
            found.others += 1
        elif device.key not in refused.kept:
            found.proposals.append(Proposal(key=device.key, nature=nature))
    return found


def apply(home: HomeModel, choices: dict[str, Nature | None]) -> HomeModel:
    """Maison avec les types choisis. Un équipement précisé entre-temps n'est pas touché."""
    devices = [
        device.model_copy(update={"nature": choices[device.key]})
        if device.key in choices and unspecified(device)
        else device
        for device in home.devices
    ]
    return home.model_copy(update={"devices": devices})
