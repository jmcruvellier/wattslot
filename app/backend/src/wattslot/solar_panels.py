"""Panneaux d'une installation solaire (lot 4.4) : ce qu'il faut
pour calculer une prévision Open-Meteo sans intégration de prévision dans HA.

Un ou plusieurs champs (puissance crête, inclinaison, orientation), un onduleur qui plafonne
éventuellement leur somme, et un rendement global (câbles, onduleur, salissures ; l'effet de la
température est calculé à part). L'orientation est en degrés de boussole : 180 plein sud, 90 est,
270 ouest.
"""

from typing import Literal as Choice
from typing import cast

from pydantic import BaseModel, Field
from pyoxigraph import Literal, NamedNode, Triple

from wattslot.home_model import RDF_TYPE, XSD_DOUBLE, vocab
from wattslot.storage.graph import GraphStore

XSD_INTEGER = NamedNode("http://www.w3.org/2001/XMLSchema#integer")


class PanelArray(BaseModel):
    kwp: float = Field(gt=0, le=1000)  # puissance crête (kWc)
    tilt: float = Field(default=30, ge=0, le=90)  # inclinaison (°), 0 à plat
    azimuth: float = Field(default=180, ge=0, lt=360)  # orientation (°, boussole)


class SolarPanels(BaseModel):
    arrays: list[PanelArray] = Field(min_length=1)
    inverter_kw: float | None = Field(default=None, gt=0)  # plafond de l'onduleur (kW AC)
    efficiency: float = Field(default=0.9, gt=0, le=1)
    # Pour le toit de l'écran « Maintenant » (note 3) ; la prévision n'en dépend pas.
    count: int | None = Field(default=None, ge=1, le=1000)  # panneaux de l'installation
    location: str | None = Field(default=None, max_length=60)  # emplacement : terrasse, garage…
    # Place du groupe sur ce toit, la même pour les installations d'un emplacement ; absente, elle
    # est choisie par l'écran.
    roof_rows: int | None = Field(default=None, ge=1, le=2)  # en ligne, ou sur deux rangées
    roof_row: Choice["top", "bottom"] | None = None  # en ligne : rangée du haut ou du bas
    roof_order: int | None = Field(default=None, ge=0, le=1000)  # rang, de gauche à droite
    roof_rank: int | None = Field(default=None, ge=0, le=1000)  # rang dans son groupe


def _number(value: float) -> Literal:
    return Literal(repr(float(value)), datatype=XSD_DOUBLE)


def to_triples(owner: NamedNode, panels: SolarPanels) -> list[Triple]:
    node = NamedNode(f"{owner.value}/panels")
    triples = [
        Triple(owner, vocab("hasSolarPanels"), node),
        Triple(node, RDF_TYPE, vocab("SolarPanels")),
        Triple(node, vocab("panelsEfficiency"), _number(panels.efficiency)),
    ]
    if panels.inverter_kw is not None:
        triples.append(Triple(node, vocab("inverterKw"), _number(panels.inverter_kw)))
    if panels.count is not None:
        count = Literal(str(panels.count), datatype=XSD_INTEGER)
        triples.append(Triple(node, vocab("panelCount"), count))
    if panels.location and panels.location.strip():
        triples.append(Triple(node, vocab("panelsLocation"), Literal(panels.location.strip())))
    if panels.roof_rows is not None:
        rows = Literal(str(panels.roof_rows), datatype=XSD_INTEGER)
        triples.append(Triple(node, vocab("roofRows"), rows))
    if panels.roof_row is not None:
        triples.append(Triple(node, vocab("roofRow"), Literal(panels.roof_row)))
    if panels.roof_order is not None:
        order = Literal(str(panels.roof_order), datatype=XSD_INTEGER)
        triples.append(Triple(node, vocab("roofOrder"), order))
    if panels.roof_rank is not None:
        rank = Literal(str(panels.roof_rank), datatype=XSD_INTEGER)
        triples.append(Triple(node, vocab("roofRank"), rank))
    for index, array in enumerate(panels.arrays):
        item = NamedNode(f"{node.value}/{index}")
        triples += [
            Triple(node, vocab("hasPanelArray"), item),
            Triple(item, RDF_TYPE, vocab("PanelArray")),
            Triple(item, vocab("arrayIndex"), Literal(str(index), datatype=XSD_INTEGER)),
            Triple(item, vocab("peakPowerKw"), _number(array.kwp)),
            Triple(item, vocab("tiltDegrees"), _number(array.tilt)),
            Triple(item, vocab("azimuthDegrees"), _number(array.azimuth)),
        ]
    return triples


def load(graph: GraphStore, graph_iri: str, owner: str, vocab_ns: str) -> SolarPanels | None:
    found = None
    for row in graph.select(
        f"""
        PREFIX wattslot: <{vocab_ns}>
        SELECT ?panels ?efficiency ?inverter ?count ?location ?rows ?row ?order ?rank
        WHERE {{
          GRAPH <{graph_iri}> {{
            <{owner}> wattslot:hasSolarPanels ?panels .
            ?panels wattslot:panelsEfficiency ?efficiency .
            OPTIONAL {{ ?panels wattslot:inverterKw ?inverter }}
            OPTIONAL {{ ?panels wattslot:panelCount ?count }}
            OPTIONAL {{ ?panels wattslot:panelsLocation ?location }}
            OPTIONAL {{ ?panels wattslot:roofRows ?rows }}
            OPTIONAL {{ ?panels wattslot:roofRow ?row }}
            OPTIONAL {{ ?panels wattslot:roofOrder ?order }}
            OPTIONAL {{ ?panels wattslot:roofRank ?rank }}
          }}
        }}
        """
    ):
        found = row
    if found is None:
        return None
    arrays = [
        PanelArray(kwp=float(row["kwp"]), tilt=float(row["tilt"]), azimuth=float(row["azimuth"]))
        for row in graph.select(
            f"""
            PREFIX wattslot: <{vocab_ns}>
            SELECT ?index ?kwp ?tilt ?azimuth WHERE {{
              GRAPH <{graph_iri}> {{
                <{found["panels"]}> wattslot:hasPanelArray ?array .
                ?array wattslot:arrayIndex ?index ; wattslot:peakPowerKw ?kwp ;
                  wattslot:tiltDegrees ?tilt ;
                  wattslot:azimuthDegrees ?azimuth .
              }}
            }}
            ORDER BY ?index
            """
        )
    ]
    if not arrays:
        return None
    return SolarPanels(
        arrays=arrays,
        inverter_kw=float(found["inverter"]) if "inverter" in found else None,
        efficiency=float(found["efficiency"]),
        count=int(found["count"]) if "count" in found else None,
        location=found.get("location"),
        roof_rows=int(found["rows"]) if "rows" in found else None,
        roof_row=cast(Choice["top", "bottom"] | None, found.get("row")),
        roof_order=int(found["order"]) if "order" in found else None,
        roof_rank=int(found["rank"]) if "rank" in found else None,
    )
