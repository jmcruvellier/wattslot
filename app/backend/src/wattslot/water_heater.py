"""Réglages d'un chauffe-eau (issue 455, lot 1) : à résistance ou thermodynamique, et pour un
thermodynamique, l'air qu'il aspire, la sonde de cet air et l'appoint électrique.

Un chauffe-eau thermodynamique prend les calories de l'air : plus l'air est froid, plus il chauffe
longtemps (deux fois plus la nuit en hiver, mesuré chez un utilisateur). Ces réglages disent quelle
température regarder ; l'apprentissage de la durée selon la température (lot 3) et le calcul (lot
4) s'en serviront. Au lot 1, ils sont enregistrés sans rien changer au calcul.

Cas couverts : pompe à l'extérieur ou gainée vers l'extérieur (air extérieur), pompe dans une pièce
(garage, cave, buanderie : air intérieur), appoint électrique automatique sous un seuil, ou aucun.
La sonde est facultative : sans elle, la température extérieure prévue (entité météo de HA, sinon
Open-Meteo).
"""

from enum import StrEnum

from pydantic import BaseModel, Field
from pyoxigraph import Literal, NamedNode, Triple

from wattslot.home_model import RDF_TYPE, XSD_DOUBLE, vocab
from wattslot.storage.graph import GraphStore


class HeaterType(StrEnum):
    RESISTIVE = "ResistiveWaterHeater"
    HEAT_PUMP = "HeatPumpWaterHeater"


class AirSource(StrEnum):
    OUTDOOR = "OutdoorAir"
    INDOOR = "IndoorAir"


class WaterHeaterSettings(BaseModel):
    type: HeaterType = HeaterType.RESISTIVE
    # Thermodynamique seulement : d'où vient l'air, sa sonde (capteur de HA), le seuil sous
    # lequel l'appoint électrique chauffe à la place de la pompe (aucun : pas d'appoint).
    air: AirSource = AirSource.OUTDOOR
    air_sensor: str | None = Field(default=None, pattern=r"^sensor\.[a-z0-9_]+$")
    backup_below: float | None = Field(default=None, ge=-30, le=20)


def to_triples(owner: NamedNode, settings: WaterHeaterSettings) -> list[Triple]:
    node = NamedNode(f"{owner.value}/water-heater")
    triples = [
        Triple(owner, vocab("hasWaterHeaterSettings"), node),
        Triple(node, RDF_TYPE, vocab("WaterHeaterSettings")),
        Triple(node, vocab("heaterType"), vocab(settings.type)),
    ]
    if settings.type is HeaterType.HEAT_PUMP:
        triples.append(Triple(node, vocab("airSource"), vocab(settings.air)))
        if settings.air_sensor is not None:
            triples.append(Triple(node, vocab("airSensorEntity"), Literal(settings.air_sensor)))
        if settings.backup_below is not None:
            triples.append(
                Triple(
                    node,
                    vocab("backupBelowCelsius"),
                    Literal(repr(float(settings.backup_below)), datatype=XSD_DOUBLE),
                )
            )
    return triples


def load(
    graph: GraphStore, graph_iri: str, owner: str, vocab_ns: str
) -> WaterHeaterSettings | None:
    for row in graph.select(
        f"""
        PREFIX wattslot: <{vocab_ns}>
        SELECT ?type ?air ?sensor ?backup WHERE {{
          GRAPH <{graph_iri}> {{
            <{owner}> wattslot:hasWaterHeaterSettings ?settings .
            ?settings wattslot:heaterType ?type .
            OPTIONAL {{ ?settings wattslot:airSource ?air }}
            OPTIONAL {{ ?settings wattslot:airSensorEntity ?sensor }}
            OPTIONAL {{ ?settings wattslot:backupBelowCelsius ?backup }}
          }}
        }}
        """
    ):
        return WaterHeaterSettings(
            type=HeaterType(row["type"].removeprefix(vocab_ns)),
            air=AirSource(row["air"].removeprefix(vocab_ns)) if "air" in row else AirSource.OUTDOOR,
            air_sensor=row.get("sensor"),
            backup_below=float(row["backup"]) if "backup" in row else None,
        )
    return None
