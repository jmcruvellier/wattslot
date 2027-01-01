"""Modèle de la maison : équipements, capteurs, rôles, liaisons aux entités HA.

Enregistré en RDF dans le graphe de la maison (décision 12), avec la bibliothèque
« Énergie domestique » (``ontology/library/home-energy.ttl``). Les identifiants d'entités HA ne
vivent que dans le magasin de l'installation, jamais dans le dépôt (décision 2).
"""

from collections.abc import Sequence
from importlib import resources

from pydantic import BaseModel, Field, model_validator
from pyoxigraph import Literal, NamedNode, Triple

from wattslot.detection import DeviceKind, Nature, Role, slug
from wattslot.detection import Phase as Phase
from wattslot.detection import Supply as Supply
from wattslot.ontology import (
    BASE,
    GRAPH_HOME,
    GRAPH_LIBRARY,
    GRAPH_SCHEMA,
    HOME,
    VOCAB,
)
from wattslot.storage.graph import GraphStore

RDF_TYPE = NamedNode("http://www.w3.org/1999/02/22-rdf-syntax-ns#type")
RDFS_LABEL = NamedNode("http://www.w3.org/2000/01/rdf-schema#label")
RDFS_SUBCLASS_OF = NamedNode("http://www.w3.org/2000/01/rdf-schema#subClassOf")
OWL_CLASS = NamedNode("http://www.w3.org/2002/07/owl#Class")
XSD_DOUBLE = NamedNode("http://www.w3.org/2001/XMLSchema#double")
XSD_BOOLEAN = NamedNode("http://www.w3.org/2001/XMLSchema#boolean")
HOME_IRI = NamedNode(HOME)


def vocab(name: str) -> NamedNode:
    return NamedNode(f"{VOCAB}{name}")


LINES = (Phase.L1, Phase.L2, Phase.L3)  # les trois phases d'une maison en triphasé


def line_shares(phase: Phase | None) -> dict[Phase, float]:
    """Part de la puissance d'un équipement sur chaque phase : toute sur la sienne, un tiers sur
    chacune pour un équipement triphasé, aucune si sa phase n'est pas connue."""
    if phase is None:
        return {}
    if phase is Phase.ALL:
        return dict.fromkeys(LINES, 1 / 3)
    return {phase: 1.0}


class HomeSensor(BaseModel):
    entity_id: str
    role: Role
    resets_daily: bool = False
    # Raccordement au réseau en triphasé : le capteur ne mesure que cette phase (1, 2 ou 3) ;
    # ``None`` : il mesure le total. Jamais enregistré ailleurs.
    phase: Phase | None = None


class HomeDevice(BaseModel):
    key: str
    kind: DeviceKind
    name: str
    sensors: list[HomeSensor]
    capacity_kwh: float | None = None
    # Type propre (clé d'un ``HomeModel.types``), sous-type de ``kind`` ; ``kind`` reste le type
    # de la bibliothèque, celui que lit le calcul.
    custom_type: str | None = None
    # Type précis d'une « Autre consommation » (réfrigérateur, télévision…) : son libellé et son
    # icône, rien d'autre. Sans objet pour un autre type ou un type propre.
    nature: Nature | None = None
    # Branchement en triphasé ; ``None`` : inconnu. Sans objet pour le raccordement au réseau
    # (jamais enregistré) et dans une maison en monophasé, où il est gardé sans être lu.
    phase: Phase | None = None

    @model_validator(mode="after")
    def _only_other_loads(self) -> "HomeDevice":
        if self.nature and (self.kind is not DeviceKind.OTHER_LOAD or self.custom_type):
            self.nature = None
        return self


class DeviceType(BaseModel):
    """Type d'équipement propre à l'installation (lot 2t.1) : sous-classe d'un type de la
    bibliothèque, dont ses équipements prennent les comportements et les règles de mesure."""

    key: str
    name: str
    parent: DeviceKind


class HomeModel(BaseModel):
    devices: list[HomeDevice] = []
    types: list[DeviceType] = []  # types propres à l'installation
    supply: Supply = Supply.SINGLE
    # Le compteur compte la somme des trois phases : l'injection sur l'une compense le soutirage
    # sur une autre. Sinon, chaque phase est comptée à part. Lu en triphasé seulement.
    meter_sums_phases: bool = True
    # Équipement → celui dont la mesure le compte déjà (``upstream.py``). Lu dans HA, jamais
    # enregistré ni rendu par l'API de la maison.
    upstream: dict[str, str] = Field(default_factory=dict, exclude=True)


# Types de la bibliothèque qui peuvent avoir des sous-types propres : tous sauf le raccordement
# au réseau (un seul par maison).
TYPE_PARENTS = tuple(kind for kind in DeviceKind if kind is not DeviceKind.GRID)


# Rôles qu'on attend des capteurs d'un équipement de chaque type (indication de la bibliothèque,
# lot 2t.2 : ce que le calcul sait lire).
_APPLIANCE = (Role.POWER_CONSUMED, Role.ENERGY_CONSUMED)
EXPECTED_ROLES: dict[DeviceKind, tuple[Role, ...]] = {
    DeviceKind.SOLAR: (Role.ENERGY_PRODUCED, Role.POWER_PRODUCED),
    DeviceKind.GRID: (Role.ENERGY_IMPORTED, Role.ENERGY_EXPORTED),
    DeviceKind.BATTERY: (Role.ENERGY_CHARGED, Role.ENERGY_DISCHARGED, Role.STATE_OF_CHARGE),
    DeviceKind.WATER_HEATER: _APPLIANCE,
    DeviceKind.WASHING_MACHINE: _APPLIANCE,
    DeviceKind.DRYER: _APPLIANCE,
    DeviceKind.DISHWASHER: _APPLIANCE,
    DeviceKind.POOL_PUMP: _APPLIANCE,
    DeviceKind.OTHER_LOAD: _APPLIANCE,
}


def counted_sensors(device: HomeDevice) -> list[HomeSensor]:
    """Capteurs comptés dans les totaux de la maison : tous, sauf ceux qui ne mesurent qu'une
    phase quand un capteur du même rôle mesure déjà le total (sinon le réseau serait compté
    deux fois). Sans capteur du total, les capteurs par phase le font à eux trois."""
    whole = {sensor.role for sensor in device.sensors if sensor.phase is None}
    return [s for s in device.sensors if s.phase is None or s.role not in whole]


def phase_gaps(model: HomeModel) -> tuple[list[Phase], list[HomeDevice]]:
    """Ce qui empêche de mesurer la consommation de chaque phase : (phases sans capteur de
    soutirage sur le raccordement au réseau ; installations solaires et batteries dont la phase
    n'est pas connue, leur production ou leur décharge manquerait au bilan d'une phase)."""
    measured = {
        sensor.phase
        for device in model.devices
        if device.kind is DeviceKind.GRID
        for sensor in device.sensors
        if sensor.role is Role.ENERGY_IMPORTED
    }
    sources = {
        Role.ENERGY_PRODUCED: DeviceKind.SOLAR,
        Role.ENERGY_CHARGED: DeviceKind.BATTERY,
        Role.ENERGY_DISCHARGED: DeviceKind.BATTERY,
    }
    unknown = [
        device
        for device in model.devices
        if device.phase is None and any(sources.get(s.role) is device.kind for s in device.sensors)
    ]
    return [line for line in LINES if line not in measured], unknown


def line_numbers(lines: Sequence[Phase]) -> str:
    """« 1, 3 » : numéros de ces phases, pour un message."""
    return ", ".join(str(LINES.index(line) + 1) for line in lines)


def problems(model: HomeModel) -> list[tuple[str, str | None, dict[str, str]]]:
    """Anomalies du modèle (code, équipement ou type, paramètres) : clés en double, type propre
    inconnu ou d'un autre parent que le type de l'équipement."""
    found: list[tuple[str, str | None, dict[str, str]]] = []
    device_keys = [d.key for d in model.devices]
    for key in sorted({k for k in device_keys if device_keys.count(k) > 1}):
        found.append(("duplicate_device", key, {}))
    type_keys = [t.key for t in model.types]
    for key in sorted({k for k in type_keys if type_keys.count(k) > 1}):
        found.append(("duplicate_type", key, {}))
    types = {t.key: t for t in model.types}
    for device_type in model.types:
        if device_type.parent not in TYPE_PARENTS:
            found.append(("type_parent_not_allowed", device_type.key, {}))
    for device in model.devices:
        if device.custom_type is None:
            continue
        own = types.get(device.custom_type)
        if own is None:
            found.append(("type_unknown", device.key, {"type": device.custom_type}))
        elif own.parent is not device.kind:
            params = {"type": own.name, "parent": own.parent.value, "kind": device.kind.value}
            found.append(("type_kind_mismatch", device.key, params))
    return found


def type_key(name: str, existing: list[DeviceType]) -> str:
    """Clé d'un nouveau type, tirée de son nom, unique dans la maison."""
    base = slug(name) or "type"
    key, n = base, 2
    while any(t.key == key for t in existing):
        key, n = f"{base}-{n}", n + 1
    return key


VOCABULARY_FILES = {GRAPH_LIBRARY: "library/home-energy.ttl", GRAPH_SCHEMA: "schema.ttl"}


def load_vocabulary(graph: GraphStore) -> None:
    """Bibliothèque et schéma, chacun dans son graphe, remplacés à chaque démarrage."""
    folder = resources.files("wattslot.ontology")
    for graph_iri, name in VOCABULARY_FILES.items():
        turtle = folder.joinpath(name).read_bytes()
        graph.replace_graph_turtle(graph_iri, turtle, base_iri=BASE)


def _device_iri(key: str) -> NamedNode:
    return NamedNode(f"{HOME}device/{slug(key)}")


def sensor_iri(device_key: str, entity_id: str) -> str:
    """IRI du capteur d'un équipement (partagée avec les relevés bruts)."""
    return f"{HOME}sensor/{slug(device_key)}/{slug(entity_id)}"


def _type_iri(key: str) -> NamedNode:
    return NamedNode(f"{HOME}type/{slug(key)}")


def to_triples(model: HomeModel) -> list[Triple]:
    triples = [
        Triple(HOME_IRI, RDF_TYPE, vocab("Home")),
        Triple(HOME_IRI, vocab("supply"), vocab(model.supply)),
        Triple(
            HOME_IRI,
            vocab("meterSumsPhases"),
            Literal(str(model.meter_sums_phases).lower(), datatype=XSD_BOOLEAN),
        ),
    ]
    for device_type in model.types:
        type_iri = _type_iri(device_type.key)
        triples += [
            Triple(type_iri, RDF_TYPE, OWL_CLASS),
            Triple(type_iri, RDFS_SUBCLASS_OF, vocab(device_type.parent)),
            Triple(type_iri, RDFS_LABEL, Literal(device_type.name)),
            Triple(type_iri, vocab("typeKey"), Literal(device_type.key)),
        ]
    for device in model.devices:
        device_iri = _device_iri(device.key)
        triples += [
            Triple(HOME_IRI, vocab("hasDevice"), device_iri),
            Triple(device_iri, RDF_TYPE, vocab(device.kind)),
            Triple(device_iri, RDFS_LABEL, Literal(device.name)),
            Triple(device_iri, vocab("key"), Literal(device.key)),
        ]
        if device.custom_type is not None:
            triples.append(Triple(device_iri, RDF_TYPE, _type_iri(device.custom_type)))
        if device.nature is not None:
            triples.append(Triple(device_iri, RDF_TYPE, vocab(device.nature)))
        if device.phase is not None and device.kind is not DeviceKind.GRID:
            triples.append(Triple(device_iri, vocab("phase"), vocab(device.phase)))
        if device.capacity_kwh is not None:
            triples.append(
                Triple(
                    device_iri,
                    vocab("capacityKwh"),
                    Literal(str(device.capacity_kwh), datatype=XSD_DOUBLE),
                )
            )
        for sensor in device.sensors:
            sensor_node = NamedNode(sensor_iri(device.key, sensor.entity_id))
            triples += [
                Triple(device_iri, vocab("hasSensor"), sensor_node),
                Triple(sensor_node, RDF_TYPE, vocab("Sensor")),
                Triple(sensor_node, vocab("role"), vocab(sensor.role)),
                Triple(sensor_node, vocab("haEntity"), Literal(sensor.entity_id)),
                Triple(
                    sensor_node,
                    vocab("resetsDaily"),
                    Literal(str(sensor.resets_daily).lower(), datatype=XSD_BOOLEAN),
                ),
            ]
            if sensor.phase in LINES and device.kind is DeviceKind.GRID:
                triples.append(Triple(sensor_node, vocab("measuresPhase"), vocab(sensor.phase)))
    return triples


def save(graph: GraphStore, model: HomeModel) -> None:
    graph.replace_graph(GRAPH_HOME, to_triples(model))


def load(graph: GraphStore) -> HomeModel:
    return graph.model(GRAPH_HOME, lambda: _load(graph))


def _among(values: type[DeviceKind] | type[Nature]) -> str:
    return ", ".join(f"<{VOCAB}{value}>" for value in values)


def _load(graph: GraphStore) -> HomeModel:
    rows = graph.select(
        f"""
        PREFIX wattslot: <{VOCAB}>
        PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
        SELECT ?device ?key ?kind ?name ?capacity ?phase ?entity ?role ?daily ?measured ?own
          ?nature
        WHERE {{
          GRAPH <{GRAPH_HOME}> {{
            <{HOME}> wattslot:hasDevice ?device .
            ?device a ?kind ; rdfs:label ?name ; wattslot:key ?key .
            FILTER (?kind IN ({_among(DeviceKind)}))
            OPTIONAL {{ ?device a ?nature . FILTER (?nature IN ({_among(Nature)})) }}
            OPTIONAL {{ ?device a ?type . ?type wattslot:typeKey ?own }}
            OPTIONAL {{ ?device wattslot:capacityKwh ?capacity }}
            OPTIONAL {{ ?device wattslot:phase ?phase }}
            OPTIONAL {{
              ?device wattslot:hasSensor ?sensor .
              ?sensor wattslot:haEntity ?entity ; wattslot:role ?role ;
                wattslot:resetsDaily ?daily .
              OPTIONAL {{ ?sensor wattslot:measuresPhase ?measured }}
            }}
          }}
        }}
        """
    )
    devices: dict[str, HomeDevice] = {}
    for row in rows:
        key = row["key"]
        if key not in devices:
            capacity = row.get("capacity")
            devices[key] = HomeDevice(
                key=key,
                kind=DeviceKind(row["kind"].removeprefix(VOCAB)),
                name=row["name"],
                sensors=[],
                capacity_kwh=float(capacity) if capacity else None,
                custom_type=row.get("own"),
                nature=Nature(row["nature"].removeprefix(VOCAB)) if "nature" in row else None,
                phase=Phase(row["phase"].removeprefix(VOCAB)) if "phase" in row else None,
            )
        if "entity" in row:
            devices[key].sensors.append(
                HomeSensor(
                    entity_id=row["entity"],
                    role=Role(row["role"].removeprefix(VOCAB)),
                    resets_daily=row["daily"] == "true",
                    phase=Phase(row["measured"].removeprefix(VOCAB)) if "measured" in row else None,
                )
            )
    for device in devices.values():
        device.sensors.sort(key=lambda s: (s.role, s.entity_id))
    supply, meter_sums_phases = _supply(graph)
    return HomeModel(
        devices=sorted(devices.values(), key=lambda d: (d.kind, d.key)),
        types=_types(graph),
        supply=supply,
        meter_sums_phases=meter_sums_phases,
    )


def _supply(graph: GraphStore) -> tuple[Supply, bool]:
    """(alimentation, compteur qui additionne les phases) ; monophasé pour une maison
    enregistrée avant ces réglages."""
    rows = graph.select(
        f"""
        PREFIX wattslot: <{VOCAB}>
        SELECT ?supply ?sums WHERE {{
          GRAPH <{GRAPH_HOME}> {{
            OPTIONAL {{ <{HOME}> wattslot:supply ?supply }}
            OPTIONAL {{ <{HOME}> wattslot:meterSumsPhases ?sums }}
          }}
        }}
        """
    )
    for row in rows:
        supply = Supply(row["supply"].removeprefix(VOCAB)) if "supply" in row else Supply.SINGLE
        return supply, row.get("sums", "true") == "true"
    return Supply.SINGLE, True


def _types(graph: GraphStore) -> list[DeviceType]:
    rows = graph.select(
        f"""
        PREFIX wattslot: <{VOCAB}>
        PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
        SELECT ?key ?name ?parent WHERE {{
          GRAPH <{GRAPH_HOME}> {{
            ?type wattslot:typeKey ?key ; rdfs:label ?name ; rdfs:subClassOf ?parent .
          }}
        }}
        """
    )
    return sorted(
        (
            DeviceType(
                key=r["key"], name=r["name"], parent=DeviceKind(r["parent"].removeprefix(VOCAB))
            )
            for r in rows
        ),
        key=lambda t: t.key,
    )
