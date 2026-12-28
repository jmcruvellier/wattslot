"""Serveur MCP de l'application (lot 6.1), monté sur ``/mcp`` (Streamable HTTP).

SDK officiel ``mcp`` (point n° 3 de la phase 6). Sans état et en réponses JSON : aucune session
gardée en mémoire, des échanges simples. La protection contre le détournement DNS du SDK, qui
n'accepte par défaut que « localhost », est levée : Home Assistant joint l'application par son
adresse sur le réseau local, comme l'interface (point n° 2). En mode extension, seul HA Core y
accède (``ingress.py``).
"""

import json
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Literal

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.shared.exceptions import MCPError
from mcp.types import ToolAnnotations
from starlette.routing import BaseRoute

from wattslot import __version__
from wattslot.assistant import tools

PATH = "/mcp"
READ_ONLY = ToolAnnotations(read_only_hint=True, open_world_hint=False)
# Seule action (point n° 5) : déposer une demande, sans rien effacer ; la redéposer ne change
# que sa date.
REQUEST = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=True, open_world_hint=False
)

INSTRUCTIONS = (
    "WattSlot, for a home with solar panels: daily plan of the appliances and battery, "
    "computed without you. Read the plan and its explanations with the tools; never invent "
    "times or figures. Texts in the answers are already written in the user's language."
)


def build(state: Callable[[], Any], problems: Callable[[], Awaitable[Sequence[Any]]]) -> MCPServer:
    """Serveur et ses outils ; ``state`` rend l'état de l'application (``app.state``) au moment
    de l'appel, ``problems`` les problèmes du diagnostic."""
    server: MCPServer = MCPServer(name="wattslot", version=__version__, instructions=INSTRUCTIONS)

    @server.tool(annotations=READ_ONLY)
    async def get_day_plan(day: tools.Day = "today") -> dict[str, Any]:
        """Plan of a day: appliances and times, the cost of the whole day, the next appliance
        to start today (none left if empty), battery, warnings."""
        return await tools.get_day_plan(state(), day)

    @server.tool(annotations=READ_ONLY)
    async def explain_device(device: str, day: tools.Day = "today") -> dict[str, Any]:
        # « today » par défaut, dit en clair : gemma4 sans réflexion et ministral demandaient
        # « pour quel jour ? » au lieu d'appeler l'outil (banc du 05/11).
        """Why an appliance runs when it does: planned and actual times, reason, whether it
        started on time. No time needed in the question; day is today unless another is asked."""
        return await tools.explain_device(state(), device, day)

    @server.tool(annotations=READ_ONLY)
    async def get_week() -> dict[str, Any]:
        # « weather and temperatures » : à « Météo pour les prochains jours ? » ou « Températures
        # pour les prochains jours ? », qwen3 appelait get_forecast, n'obtenait qu'un jour et
        # disait « aucune prévision » (constaté le 18/12/2026, banc sur le LXC).
        """The next days from tomorrow, about a week (no forecast beyond): weather and
        temperatures, production, appliances. Today: get_day_plan."""
        return await tools.get_week(state())

    @server.tool(annotations=READ_ONLY)
    async def get_current_status() -> dict[str, Any]:
        """Right now: what powers the home, battery level, solar and appliance power."""
        return await tools.get_current_status(state())

    @server.tool(annotations=READ_ONLY)
    async def get_energy(day: str = "today") -> dict[str, Any]:
        # Description laissée telle quelle : y parler de périodes faisait demander « aujourd'hui
        # ou demain ? » à « quel est le prix du kWh ? », sans appeler get_tariff (0 sur 40 contre
        # 7 sur 10, banc du 01/12). Les périodes ont leur outil.
        """Measured energy of a day (today, yesterday or YYYY-MM-DD), and the plan if any."""
        return await tools.get_energy(state(), day)

    @server.tool(annotations=READ_ONLY)
    async def get_statistics(period: str = "this_month") -> dict[str, Any]:
        # « the name of the month asked, like october » : avec « or a month name », qwen3
        # demandait this_month pour « en octobre » dix fois sur dix (banc du 01/12).
        """Measured totals of a week or a month (this_week, last_week, this_month, last_month,
        or the name of the month asked, like october): energy, energy per appliance, number of
        cycles per appliance."""
        return await tools.get_statistics(state(), period)

    @server.tool(annotations=READ_ONLY)
    async def get_forecast(day: str = "today") -> dict[str, Any]:
        # Banc d'essai (2 x 5 essais) : avec « up to about a week ahead », qwen3 n'appelait plus
        # get_tariff pour « le prix du kWh » (0 sur 10, contre 10 sur 10 avec ce texte).
        # Un nombre de jours, avec un exemple : sans date du jour connue, qwen3 refusait « dans
        # 10 jours » sans outil (3 sur 3, et en anglais sans l'exemple) ; avec, il appelle
        # day="10" (3 sur 3), Q5 et Q18 inchangées (banc du 06/11).
        # « Several days or the weekend: get_week » : pour « ce week-end », qwen3 demandait
        # « tomorrow » 3 fois sur 5 et décrivait jeudi (banc du 16/12/2026).
        # « aftertomorrow » en toutes lettres : pour « après-demain », qwen3 demandait
        # « tomorrow » 3 fois sur 5 et donnait le temps de demain ; avec « "2": day after
        # tomorrow », il inventait « afternoon », aussi 3 fois sur 5 (bancs du 18/12/2026).
        # « tonight » : même raison, pour « cette nuit » (« tomorrow » 3 fois sur 5).
        """Weather and solar forecast of one day: today, tonight, tomorrow, aftertomorrow,
        YYYY-MM-DD, or days from today ("10": in 10 days). Hour by hour today and tomorrow; says
        when it ends. Several days or the weekend: get_week."""
        return await tools.get_forecast(state(), day)

    @server.tool(annotations=READ_ONLY)
    def get_home() -> dict[str, Any]:
        """Appliances of the home (not today's plan), battery, solar, tariff, objective."""
        return tools.get_home(state())

    @server.tool(annotations=READ_ONLY)
    async def get_problems() -> dict[str, Any]:
        """What is wrong with the application, most serious first."""
        return await tools.get_problems(state(), problems)

    @server.tool(annotations=READ_ONLY)
    async def get_tariff(day: Literal["today", "tomorrow"] = "today") -> dict[str, Any]:
        """Electricity price (price of a kWh) per time range, off-peak hours, color of the day.
        Not the cost of the day: get_day_plan."""
        return await tools.get_tariff(state(), day)

    @server.tool(annotations=READ_ONLY)
    def get_requests() -> dict[str, Any]:
        """Requests filed in My requests: open ones, and apart those closed this week. An open
        one with a launch date has already run. Not the next appliance: get_day_plan."""
        return tools.get_requests(state())

    @server.tool(annotations=REQUEST)
    def request_device(
        device: str,
        latest_date: str | None = None,
        confirm: bool = False,
        finish_hour: int | None = None,
    ) -> dict[str, Any]:
        """Run an appliance at the best time, by latest_date (today, tomorrow, YYYY-MM-DD),
        done before finish_hour (1-23); one more cycle if pending. First without
        confirm: ask the user the returned question, then confirm true."""
        return tools.request_device(state(), device, latest_date, confirm, finish_hour)

    return server


async def openai_tools(server: MCPServer, read_only: bool = False) -> list[dict[str, Any]]:
    """Outils du serveur au format des API compatibles OpenAI (Open WebUI en appel direct) ;
    ``read_only`` : seulement ceux qui lisent."""
    return [
        {
            "type": "function",
            "function": {
                "name": tool.name,
                "description": tool.description or "",
                "parameters": tool.input_schema,
            },
        }
        for tool in await server.list_tools()
        if not read_only or (tool.annotations is not None and tool.annotations.read_only_hint)
    ]


async def call_text(server: MCPServer, name: str, arguments: dict[str, Any]) -> str:
    """Résultat d'un outil en texte, comme le lit un client MCP ; une erreur (outil inconnu,
    arguments refusés) en objet JSON, pour que le modèle la lise au lieu d'interrompre."""
    try:
        result = await server.call_tool(name, arguments)
    except (ToolError, MCPError) as error:  # UnexpectedToolError est une ToolError
        return json.dumps({"error": "tool_failed", "hint": str(error)[:300]})
    texts = [getattr(c, "text", "") for c in getattr(result, "content", None) or []]
    return "\n".join(t for t in texts if t) or "{}"


def routes(server: MCPServer) -> list[BaseRoute]:
    """Route ``/mcp`` à ajouter à l'application ; le gestionnaire de sessions du serveur doit
    tourner (``server.session_manager.run()``) pendant toute sa vie."""
    app = server.streamable_http_app(
        streamable_http_path=PATH,
        stateless_http=True,
        json_response=True,
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
    )
    return list(app.routes)
