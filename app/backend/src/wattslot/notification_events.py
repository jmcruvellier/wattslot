"""Conditions et textes des notifications du catalogue (lot 5.6, PR 2), hors recommandation.

Chaque condition lit les plans gardés en base (format de la v1) et le bilan des équipements des
vues (lot 5.1), et renvoie ses candidates : une clé (équipement, cause…), le jour concerné et le
texte, dans la langue demandée. L'envoi, le journal (une seule fois par clé et par jour), les
heures de silence et l'appareil sont l'affaire de ``notifications``.

- « Lancez X maintenant » : un cycle prévu, pas encore lancé, démarre dans l'heure qui vient.
- Écart au plan : un cycle prévu n'a pas démarré 30 min après son heure, ou la production mesurée
  s'écarte de plus de 25 % de la prévision au relevé (badge « important » des vues).
- Batterie pleine avant midi : le plan prévoit 100 % avant 12 h, et cette heure est à venir.
- Prévision de demain qui chute : la production prévue pour demain a baissé de plus de 30 % par
  rapport à la plus haute prévision vue pour ce jour.
- Charge complète (issue 462) : la veille du jour d'une option de charge complète (charge réseau
  la nuit, ou pas de décharge le matin), celle à régler, avec son coût ; une seule fois par
  échéance, qu'elle n'est pas possible de la semaine. L'heure d'envoi est l'affaire de
  ``notifications``.

- Cycle inhabituel (31/12/2026) : un cycle fini dont la puissance sort de l'habitude, pas encore
  jugé (``house_history.alerts_to_send``). Le choix des cycles est l'affaire de ``notifications``.

Le planning de la semaine (``week``) n'a pas de condition : c'est un texte, une ligne par jour à
venir de la vue Semaine, envoyé les jours choisis (``notifications``).
"""

from collections.abc import Mapping, Sequence, Set
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from wattslot import currency
from wattslot.languages import clock, duration, end_clock, number
from wattslot.planning.full_charge import FullChargeAdvice
from wattslot.planning.warning_texts import catalog as warning_catalog
from wattslot.planning.warning_texts import long_date
from wattslot.unmetered import AnnouncedRun
from wattslot.views.day import build_day
from wattslot.views.display import BATTERY, Context, find_item
from wattslot.views.week import WeekView

LATE_MIN = 30  # cycle prévu non lancé passé ce délai : écart au plan
NOW_MIN = 10  # « maintenant » : le cycle part dans ce délai ; au-delà, l'heure est dite
FULL_PERCENT = 99.5  # « pleine », aux arrondis de la simulation près
NOON = 12
DROP_PERCENT = 30

TEXTS: dict[str, dict[str, str]] = {
    "fr": {
        "device_now.title": "À lancer maintenant",
        "device_now": "Lancez {device} maintenant : son cycle est prévu à {time} ({kwh} kWh).",
        "device_soon": "Lancez {device} à {time} : son cycle est prévu à cette heure ({kwh} kWh).",
        "device_ahead": (
            "Lancez {device} à {time}, dans {minutes} min : "
            "son cycle est prévu à cette heure ({kwh} kWh)."
        ),
        "announced_now": (
            "Lancez {device} maintenant : vous avez annoncé sa marche de {start} à {end}."
        ),
        "announced_ahead": (
            "Lancez {device} à {start}, dans {minutes} min : "
            "vous avez annoncé sa marche de {start} à {end}."
        ),
        "plan_gap.title": "Écart au plan",
        "plan_gap.cycle": "{device} n'a pas démarré : son cycle était prévu à {time}.",
        "plan_gap.production": (
            "Production solaire {direction} : {measured} kWh mesurés au relevé de {time}, "
            "{estimated} kWh prévus ({gap} %)."
        ),
        "plan_gap.above": "au-dessus de la prévision",
        "plan_gap.below": "en dessous de la prévision",
        "battery_full.title": "Batterie pleine avant midi",
        "battery_full": (
            "Batterie pleine prévue vers {time} : le surplus suivant partira sur le réseau, "
            "c'est le bon moment pour lancer un appareil."
        ),
        "forecast_drop.title": "Prévision de demain en baisse",
        "forecast_drop": (
            "Prévision de demain en baisse : {kwh} kWh de production, contre {reference} kWh "
            "prévus plus tôt ({gap} %)."
        ),
        "full_charge.title": "Charge complète de la batterie",
        "full_charge.title_tonight": "Charge complète : à régler ce soir",
        "full_charge.title_tomorrow": "Charge complète : à régler pour demain",
        "full_charge.title_late": "Charge complète en retard",
        "full_charge.title_out": "Charge complète hors de portée",
        "full_charge.grid": "Cette nuit : charge réseau de {start} à {end}, {cost}.",
        "full_charge.hold": "Demain : pas de décharge de {start} à {end}, {cost}.",
        "full_charge.full_tomorrow": "Batterie pleine demain vers {time}.",
        "full_charge.full": "Batterie pleine vers {time}.",
        "full_charge.set": "À régler dans l'application de la batterie.",
        "full_charge.others": "Autres options dans Planning \u203a Semaine.",
        "full_charge.cost_more": "environ {amount} de plus",
        "full_charge.cost_none": "sans surcoût",
        "full_charge.cost_unknown": "coût inconnu",
        "full_charge.cost_more_tiny": "moins de {amount} de plus",
        "full_charge.cost_saving_tiny": "moins de {amount} d'économie",
        "full_charge.cost_saving": "environ {amount} d'économie",
        "full_charge.impossible": (
            "Charge complète due {date} : pas possible d'ici là avec le soleil prévu, même "
            "sans décharge."
        ),
        "full_charge.impossible_late": (
            "Pas possible cette semaine avec le soleil prévu, même sans décharge."
        ),
        "full_charge.grid_hint": (
            "Une charge depuis le réseau peut être proposée : réglage de la batterie dans WattSlot."
        ),
        "unusual_cycle.title": "Cycle inhabituel",
        "unusual_cycle.heading": "{device} : puissance inhabituelle",
        "unusual_cycle": (
            "{day}, de {start} à {end} : {mean} W en moyenne, au "
            "lieu de {usual} W d'habitude. Est-ce normal ? Répondez dans sa fiche."
        ),
        "unusual_cycle.heading_long": "{device} : cycle plus long que d'habitude",
        "unusual_cycle.long": (
            "{day}, de {start} à {end} : {length} de marche, au lieu de {usual}. "
            "C'est souvent dû à l'usage. Détail dans sa fiche."
        ),
        "unusual_cycle.today": "Aujourd'hui",
        "unusual_cycle.yesterday": "Hier",
        "test": "[Essai] {message}",
        "week.title": "Planning de la semaine",
        "resources.title": "Ressources de WattSlot",
        "week.day": "{day} : {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} le lendemain",
        "week.nothing": "rien à lancer",
        "week.until": "Pas de prévision au-delà du {date}.",
        "week.announced": "Annoncé · {runs}",
        "announced_run": "{device} de {start} à {end}",
    },
    "en": {
        "device_now.title": "Start now",
        "device_now": "Start the {device} now: its cycle is planned at {time} ({kwh} kWh).",
        "device_soon": "Start the {device} at {time}: its cycle is planned then ({kwh} kWh).",
        "device_ahead": (
            "Start the {device} at {time}, in {minutes} min: its cycle is planned then ({kwh} kWh)."
        ),
        "announced_now": (
            "Start the {device} now: you announced that it would run from {start} to {end}."
        ),
        "announced_ahead": (
            "Start the {device} at {start}, in {minutes} min: "
            "you announced that it would run from {start} to {end}."
        ),
        "plan_gap.title": "Off plan",
        "plan_gap.cycle": "The {device} has not started: its cycle was planned at {time}.",
        "plan_gap.production": (
            "Solar production {direction}: {measured} kWh measured at the {time} reading, "
            "{estimated} kWh forecast ({gap} %)."
        ),
        "plan_gap.above": "above the forecast",
        "plan_gap.below": "below the forecast",
        "battery_full.title": "Battery full before noon",
        "battery_full": (
            "Battery expected full around {time}: the next surplus will go to the grid, "
            "a good time to start an appliance."
        ),
        "forecast_drop.title": "Tomorrow's forecast drops",
        "forecast_drop": (
            "Tomorrow's forecast drops: {kwh} kWh of production, against {reference} kWh "
            "forecast earlier ({gap} %)."
        ),
        "full_charge.title": "Battery full charge",
        "full_charge.title_tonight": "Full charge: set it tonight",
        "full_charge.title_tomorrow": "Full charge: set it for tomorrow",
        "full_charge.title_late": "Full charge overdue",
        "full_charge.title_out": "Full charge out of reach",
        "full_charge.grid": "Tonight: grid charge from {start} to {end}, {cost}.",
        "full_charge.hold": "Tomorrow: no discharge from {start} to {end}, {cost}.",
        "full_charge.full_tomorrow": "Battery full tomorrow around {time}.",
        "full_charge.full": "Battery full around {time}.",
        "full_charge.set": "Set this in the battery's app.",
        "full_charge.others": "Other options in Planning \u203a Week.",
        "full_charge.cost_more": "about {amount} more",
        "full_charge.cost_none": "no extra cost",
        "full_charge.cost_unknown": "unknown cost",
        "full_charge.cost_more_tiny": "less than {amount} more",
        "full_charge.cost_saving_tiny": "less than {amount} saved",
        "full_charge.cost_saving": "about {amount} saved",
        "full_charge.impossible": (
            "Full charge due {date}: not possible by then with the expected sun, even without "
            "discharge."
        ),
        "full_charge.impossible_late": (
            "Not possible this week with the expected sun, even without discharge."
        ),
        "full_charge.grid_hint": (
            "A charge from the grid can be suggested: battery setting in WattSlot."
        ),
        "unusual_cycle.title": "Unusual cycle",
        "unusual_cycle.heading": "{device}: unusual power",
        "unusual_cycle": (
            "{day}, from {start} to {end}: {mean} W on average, "
            "instead of the usual {usual} W. Is that normal? Answer on its page."
        ),
        "unusual_cycle.heading_long": "{device}: longer cycle than usual",
        "unusual_cycle.long": (
            "{day}, from {start} to {end}: ran for {length} instead of {usual}. "
            "It often comes from use. Details on its page."
        ),
        "unusual_cycle.today": "Today",
        "unusual_cycle.yesterday": "Yesterday",
        "test": "[Test] {message}",
        "week.title": "This week's plan",
        "resources.title": "WattSlot resources",
        "week.day": "{day}: {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} the next day",
        "week.nothing": "nothing to start",
        "week.until": "No forecast beyond {date}.",
        "week.announced": "Announced · {runs}",
        "announced_run": "{device} from {start} to {end}",
    },
    # Allemand, néerlandais, espagnol, italien : préparés puis « à relire » (lot 5.7).
    "de": {
        "device_now.title": "Jetzt starten",
        "device_now": "Starten Sie {device} jetzt: Sein Zyklus ist um {time} geplant ({kwh} kWh).",
        "device_soon": "Starten Sie {device} um {time}: Sein Zyklus ist dann geplant ({kwh} kWh).",
        "device_ahead": (
            "Starten Sie {device} um {time}, in {minutes} Min.: "
            "Sein Zyklus ist dann geplant ({kwh} kWh)."
        ),
        "announced_now": (
            "Starten Sie {device} jetzt: Sie haben den Betrieb von {start} bis {end} angekündigt."
        ),
        "announced_ahead": (
            "Starten Sie {device} um {start}, in {minutes} Min.: "
            "Sie haben den Betrieb von {start} bis {end} angekündigt."
        ),
        "plan_gap.title": "Abweichung vom Plan",
        "plan_gap.cycle": "{device} hat nicht begonnen: Sein Zyklus war um {time} geplant.",
        "plan_gap.production": (
            "Solarerzeugung {direction}: {measured} kWh bei der Messung um {time} gemessen, "
            "{estimated} kWh prognostiziert ({gap} %)."
        ),
        "plan_gap.above": "über der Prognose",
        "plan_gap.below": "unter der Prognose",
        "battery_full.title": "Batterie vor Mittag voll",
        "battery_full": (
            "Batterie voraussichtlich gegen {time} voll: Der nächste Überschuss geht ins Netz, "
            "ein guter Moment, ein Gerät zu starten."
        ),
        "forecast_drop.title": "Prognose für morgen sinkt",
        "forecast_drop": (
            "Prognose für morgen sinkt: {kwh} kWh Erzeugung, gegenüber {reference} kWh "
            "zuvor prognostiziert ({gap} %)."
        ),
        "full_charge.title": "Vollladung der Batterie",
        "full_charge.title_tonight": "Vollladung: heute Abend einstellen",
        "full_charge.title_tomorrow": "Vollladung: für morgen einstellen",
        "full_charge.title_late": "Vollladung überfällig",
        "full_charge.title_out": "Vollladung außer Reichweite",
        "full_charge.grid": "Heute Nacht: Netzladung von {start} bis {end}, {cost}.",
        "full_charge.hold": "Morgen: keine Entladung von {start} bis {end}, {cost}.",
        "full_charge.full_tomorrow": "Batterie morgen gegen {time} voll.",
        "full_charge.full": "Batterie gegen {time} voll.",
        "full_charge.set": "In der App der Batterie einzustellen.",
        "full_charge.others": "Weitere Optionen unter Planung \u203a Woche.",
        "full_charge.cost_more": "etwa {amount} mehr",
        "full_charge.cost_none": "ohne Mehrkosten",
        "full_charge.cost_unknown": "Kosten unbekannt",
        "full_charge.cost_more_tiny": "weniger als {amount} mehr",
        "full_charge.cost_saving_tiny": "weniger als {amount} gespart",
        "full_charge.cost_saving": "etwa {amount} gespart",
        "full_charge.impossible": (
            "Vollladung fällig am {date}: bis dahin mit der erwarteten Sonne nicht möglich, "
            "auch ohne Entladung."
        ),
        "full_charge.impossible_late": (
            "Diese Woche mit der erwarteten Sonne nicht möglich, auch ohne Entladung."
        ),
        "full_charge.grid_hint": (
            "Eine Ladung aus dem Netz kann vorgeschlagen werden: Einstellung der Batterie in "
            "WattSlot."
        ),
        "unusual_cycle.title": "Ungewöhnlicher Zyklus",
        "unusual_cycle.heading": "{device}: ungewöhnliche Leistung",
        "unusual_cycle": (
            "{day}, von {start} bis {end}: im Mittel {mean} W statt der "
            "üblichen {usual} W. Ist das normal? Antworten Sie auf der Seite des Geräts."
        ),
        "unusual_cycle.heading_long": "{device}: Zyklus länger als üblich",
        "unusual_cycle.long": (
            "{day}, von {start} bis {end}: lief {length} statt {usual}. "
            "Das liegt oft an der Nutzung. Einzelheiten auf der Seite des Geräts."
        ),
        "unusual_cycle.today": "Heute",
        "unusual_cycle.yesterday": "Gestern",
        "test": "[Test] {message}",
        "week.title": "Wochenplan",
        "resources.title": "Ressourcen von WattSlot",
        "week.day": "{day}: {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} am Folgetag",
        "week.nothing": "nichts zu starten",
        "week.until": "Keine Prognose über {date} hinaus.",
        "week.announced": "Angekündigt · {runs}",
        "announced_run": "{device} von {start} bis {end}",
    },
    "nl": {
        "device_now.title": "Nu starten",
        "device_now": "Start {device} nu: de cyclus is gepland om {time} ({kwh} kWh).",
        "device_soon": "Start {device} om {time}: de cyclus is dan gepland ({kwh} kWh).",
        "device_ahead": (
            "Start {device} om {time}, over {minutes} min: de cyclus is dan gepland ({kwh} kWh)."
        ),
        "announced_now": (
            "Start {device} nu: u hebt aangekondigd dat het draait van {start} tot {end}."
        ),
        "announced_ahead": (
            "Start {device} om {start}, over {minutes} min: "
            "u hebt aangekondigd dat het draait van {start} tot {end}."
        ),
        "plan_gap.title": "Afwijking van het plan",
        "plan_gap.cycle": "{device} is niet gestart: de cyclus was gepland om {time}.",
        "plan_gap.production": (
            "Zonneproductie {direction}: {measured} kWh gemeten bij de meting van {time}, "
            "{estimated} kWh voorspeld ({gap} %)."
        ),
        "plan_gap.above": "boven de prognose",
        "plan_gap.below": "onder de prognose",
        "battery_full.title": "Batterij vol vóór de middag",
        "battery_full": (
            "Batterij naar verwachting vol rond {time}: het volgende overschot gaat naar het net, "
            "een goed moment om een apparaat te starten."
        ),
        "forecast_drop.title": "Prognose voor morgen daalt",
        "forecast_drop": (
            "Prognose voor morgen daalt: {kwh} kWh productie, tegenover {reference} kWh "
            "eerder voorspeld ({gap} %)."
        ),
        "full_charge.title": "Volledige lading van de batterij",
        "full_charge.title_tonight": "Volledige lading: vanavond instellen",
        "full_charge.title_tomorrow": "Volledige lading: voor morgen instellen",
        "full_charge.title_late": "Volledige lading te laat",
        "full_charge.title_out": "Volledige lading buiten bereik",
        "full_charge.grid": "Vannacht: netlading van {start} tot {end}, {cost}.",
        "full_charge.hold": "Morgen: geen ontlading van {start} tot {end}, {cost}.",
        "full_charge.full_tomorrow": "Batterij morgen rond {time} vol.",
        "full_charge.full": "Batterij rond {time} vol.",
        "full_charge.set": "In te stellen in de app van de batterij.",
        "full_charge.others": "Andere opties in Planning \u203a Week.",
        "full_charge.cost_more": "ongeveer {amount} meer",
        "full_charge.cost_none": "zonder meerkosten",
        "full_charge.cost_unknown": "kosten onbekend",
        "full_charge.cost_more_tiny": "minder dan {amount} meer",
        "full_charge.cost_saving_tiny": "minder dan {amount} besparing",
        "full_charge.cost_saving": "ongeveer {amount} besparing",
        "full_charge.impossible": (
            "Volledige lading verwacht op {date}: tot dan niet mogelijk met de verwachte zon, "
            "zelfs zonder ontlading."
        ),
        "full_charge.impossible_late": (
            "Deze week niet mogelijk met de verwachte zon, zelfs zonder ontlading."
        ),
        "full_charge.grid_hint": (
            "Een lading uit het net kan worden voorgesteld: instelling van de batterij in WattSlot."
        ),
        "unusual_cycle.title": "Ongewone cyclus",
        "unusual_cycle.heading": "{device}: ongewoon vermogen",
        "unusual_cycle": (
            "{day}, van {start} tot {end}: gemiddeld {mean} W in plaats van de "
            "gebruikelijke {usual} W. Is dat normaal? Antwoord op de pagina van het apparaat."
        ),
        "unusual_cycle.heading_long": "{device}: cyclus langer dan gewoonlijk",
        "unusual_cycle.long": (
            "{day}, van {start} tot {end}: {length} gedraaid in plaats van {usual}. "
            "Dat komt vaak door het gebruik. Details op de pagina van het apparaat."
        ),
        "unusual_cycle.today": "Vandaag",
        "unusual_cycle.yesterday": "Gisteren",
        "test": "[Test] {message}",
        "week.title": "Weekplanning",
        "resources.title": "Middelen van WattSlot",
        "week.day": "{day}: {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} de volgende dag",
        "week.nothing": "niets te starten",
        "week.until": "Geen prognose na {date}.",
        "week.announced": "Aangekondigd · {runs}",
        "announced_run": "{device} van {start} tot {end}",
    },
    "es": {
        "device_now.title": "Póngalo ahora",
        "device_now": "Ponga {device} ahora: su ciclo está previsto a las {time} ({kwh} kWh).",
        "device_soon": "Ponga {device} a las {time}: su ciclo está previsto entonces ({kwh} kWh).",
        "device_ahead": (
            "Ponga {device} a las {time}, dentro de {minutes} min: "
            "su ciclo está previsto entonces ({kwh} kWh)."
        ),
        "announced_now": ("Ponga {device} ahora: anunció que funcionaría de {start} a {end}."),
        "announced_ahead": (
            "Ponga {device} a las {start}, dentro de {minutes} min: "
            "anunció que funcionaría de {start} a {end}."
        ),
        "plan_gap.title": "Desviación del plan",
        "plan_gap.cycle": "{device} no ha empezado: su ciclo estaba previsto a las {time}.",
        "plan_gap.production": (
            "Producción solar {direction}: {measured} kWh medidos en la lectura de las {time}, "
            "{estimated} kWh previstos ({gap} %)."
        ),
        "plan_gap.above": "por encima de la previsión",
        "plan_gap.below": "por debajo de la previsión",
        "battery_full.title": "Batería llena antes del mediodía",
        "battery_full": (
            "Batería llena prevista hacia las {time}: el siguiente excedente irá a la red, "
            "buen momento para poner un aparato."
        ),
        "forecast_drop.title": "La previsión de mañana baja",
        "forecast_drop": (
            "La previsión de mañana baja: {kwh} kWh de producción, frente a {reference} kWh "
            "previstos antes ({gap} %)."
        ),
        "full_charge.title": "Carga completa de la batería",
        "full_charge.title_tonight": "Carga completa: ajustar esta noche",
        "full_charge.title_tomorrow": "Carga completa: ajustar para mañana",
        "full_charge.title_late": "Carga completa atrasada",
        "full_charge.title_out": "Carga completa fuera de alcance",
        "full_charge.grid": "Esta noche: carga desde la red de {start} a {end}, {cost}.",
        "full_charge.hold": "Mañana: sin descarga de {start} a {end}, {cost}.",
        "full_charge.full_tomorrow": "Batería llena mañana hacia las {time}.",
        "full_charge.full": "Batería llena hacia las {time}.",
        "full_charge.set": "A ajustar en la aplicación de la batería.",
        "full_charge.others": "Otras opciones en Planificación \u203a Semana.",
        "full_charge.cost_more": "unos {amount} más",
        "full_charge.cost_none": "sin coste adicional",
        "full_charge.cost_unknown": "coste desconocido",
        "full_charge.cost_more_tiny": "menos de {amount} más",
        "full_charge.cost_saving_tiny": "menos de {amount} de ahorro",
        "full_charge.cost_saving": "unos {amount} de ahorro",
        "full_charge.impossible": (
            "Carga completa prevista para el {date}: no es posible hasta entonces con el sol "
            "previsto, ni siquiera sin descarga."
        ),
        "full_charge.impossible_late": (
            "No es posible esta semana con el sol previsto, ni siquiera sin descarga."
        ),
        "full_charge.grid_hint": (
            "Se puede proponer una carga desde la red: ajuste de la batería en WattSlot."
        ),
        "unusual_cycle.title": "Ciclo inusual",
        "unusual_cycle.heading": "{device}: potencia inusual",
        "unusual_cycle": (
            "{day}, de {start} a {end}: {mean} W de media, en "
            "lugar de los {usual} W habituales. ¿Es normal? Responda en su ficha."
        ),
        "unusual_cycle.heading_long": "{device}: ciclo más largo de lo habitual",
        "unusual_cycle.long": (
            "{day}, de {start} a {end}: {length} de marcha, en lugar de {usual}. "
            "Suele deberse al uso. Detalles en su ficha."
        ),
        "unusual_cycle.today": "Hoy",
        "unusual_cycle.yesterday": "Ayer",
        "test": "[Prueba] {message}",
        "week.title": "Planificación de la semana",
        "resources.title": "Recursos de WattSlot",
        "week.day": "{day}: {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} del día siguiente",
        "week.nothing": "nada que poner",
        "week.until": "Sin previsión más allá del {date}.",
        "week.announced": "Anunciado · {runs}",
        "announced_run": "{device} de {start} a {end}",
    },
    "it": {
        "device_now.title": "Da avviare ora",
        "device_now": "Avvii {device} ora: il suo ciclo è previsto alle {time} ({kwh} kWh).",
        "device_soon": "Avvii {device} alle {time}: il suo ciclo è previsto allora ({kwh} kWh).",
        "device_ahead": (
            "Avvii {device} alle {time}, tra {minutes} min: "
            "il suo ciclo è previsto allora ({kwh} kWh)."
        ),
        "announced_now": (
            "Avvii {device} ora: ha annunciato che funzionerà dalle {start} alle {end}."
        ),
        "announced_ahead": (
            "Avvii {device} alle {start}, tra {minutes} min: "
            "ha annunciato che funzionerà dalle {start} alle {end}."
        ),
        "plan_gap.title": "Scostamento dal piano",
        "plan_gap.cycle": "{device} non è partito: il suo ciclo era previsto alle {time}.",
        "plan_gap.production": (
            "Produzione solare {direction}: {measured} kWh misurati alla lettura delle {time}, "
            "{estimated} kWh previsti ({gap} %)."
        ),
        "plan_gap.above": "sopra la previsione",
        "plan_gap.below": "sotto la previsione",
        "battery_full.title": "Batteria piena prima di mezzogiorno",
        "battery_full": (
            "Batteria piena prevista verso le {time}: il surplus successivo andrà in rete, "
            "buon momento per avviare un apparecchio."
        ),
        "forecast_drop.title": "La previsione di domani cala",
        "forecast_drop": (
            "La previsione di domani cala: {kwh} kWh di produzione, contro {reference} kWh "
            "previsti prima ({gap} %)."
        ),
        "full_charge.title": "Carica completa della batteria",
        "full_charge.title_tonight": "Carica completa: da impostare stasera",
        "full_charge.title_tomorrow": "Carica completa: da impostare per domani",
        "full_charge.title_late": "Carica completa in ritardo",
        "full_charge.title_out": "Carica completa fuori portata",
        "full_charge.grid": "Stanotte: carica dalla rete dalle {start} alle {end}, {cost}.",
        "full_charge.hold": "Domani: nessuna scarica dalle {start} alle {end}, {cost}.",
        "full_charge.full_tomorrow": "Batteria piena domani verso le {time}.",
        "full_charge.full": "Batteria piena verso le {time}.",
        "full_charge.set": "Da impostare nell'app della batteria.",
        "full_charge.others": "Altre opzioni in Pianificazione \u203a Settimana.",
        "full_charge.cost_more": "circa {amount} in più",
        "full_charge.cost_none": "senza costi aggiuntivi",
        "full_charge.cost_unknown": "costo sconosciuto",
        "full_charge.cost_more_tiny": "meno di {amount} in più",
        "full_charge.cost_saving_tiny": "meno di {amount} di risparmio",
        "full_charge.cost_saving": "circa {amount} di risparmio",
        "full_charge.impossible": (
            "Carica completa prevista per {date}: non possibile entro allora con il sole "
            "previsto, nemmeno senza scarica."
        ),
        "full_charge.impossible_late": (
            "Non possibile questa settimana con il sole previsto, nemmeno senza scarica."
        ),
        "full_charge.grid_hint": (
            "Si può proporre una carica dalla rete: impostazione della batteria in WattSlot."
        ),
        "unusual_cycle.title": "Ciclo insolito",
        "unusual_cycle.heading": "{device}: potenza insolita",
        "unusual_cycle": (
            "{day}, dalle {start} alle {end}: in media {mean} W invece dei "
            "soliti {usual} W. È normale? Risponda nella sua scheda."
        ),
        "unusual_cycle.heading_long": "{device}: ciclo più lungo del solito",
        "unusual_cycle.long": (
            "{day}, dalle {start} alle {end}: in funzione per {length} invece di {usual}. "
            "Spesso dipende dall'uso. Dettagli nella sua scheda."
        ),
        "unusual_cycle.today": "Oggi",
        "unusual_cycle.yesterday": "Ieri",
        "test": "[Prova] {message}",
        "week.title": "Programma della settimana",
        "resources.title": "Risorse di WattSlot",
        "week.day": "{day}: {devices}",
        "week.device": "{device} {start}\u2013{end}",
        "week.next_day": "{time} del giorno dopo",
        "week.nothing": "niente da avviare",
        "week.until": "Nessuna previsione oltre {date}.",
        "week.announced": "Annunciato · {runs}",
        "announced_run": "{device} dalle {start} alle {end}",
    },
}


def text(lang: str, key: str, **params: Any) -> str:
    return TEXTS[lang if lang in TEXTS else "fr"][key].format(**params)


@dataclass(frozen=True)
class Candidate:
    key: str
    day: str
    message: str
    title: str | None = None  # autre que celui de la notification


def _hour(hour: int, lang: str) -> str:
    """Heure ronde : « 4h » / « 4:00 »."""
    return f"{hour % 24}h" if lang == "fr" else f"{hour % 24}:00"


def _cost(value: float | None, lang: str) -> str:
    """Écart du plan du jour avec l'option : « sans surcoût » seulement s'il est nul."""
    if value is None:
        return text(lang, "full_charge.cost_unknown")
    if abs(value) < currency.NOTHING:
        return text(lang, "full_charge.cost_none")
    key = "full_charge.cost_more" if value > 0 else "full_charge.cost_saving"
    unit = currency.unit()
    if abs(value) < unit - currency.NOTHING:
        return text(lang, f"{key}_tiny", amount=currency.amount(unit, lang))
    return text(lang, key, amount=currency.amount(abs(value), lang))


def full_charge(advice: FullChargeAdvice | None, local: datetime, lang: str) -> list[Candidate]:
    """L'option de demain à régler dès ce soir (la moins chère : elles viennent triées par
    coût) ; ou, une fois par échéance, qu'elle n'est pas possible."""
    if advice is None:
        return []
    if advice.status == "impossible":
        if advice.late:
            body = text(lang, "full_charge.impossible_late")
        else:
            body = text(lang, "full_charge.impossible", date=_short_date(advice.due, lang))
        if not advice.from_grid:
            body = f"{body} {text(lang, 'full_charge.grid_hint')}"
        title = text(lang, "full_charge.title_late" if advice.late else "full_charge.title_out")
        due = advice.due.isoformat()
        return [Candidate(key=f"impossible:{due}", day=due, message=body, title=title)]
    if advice.status != "variant":
        return []
    tomorrow = local.date() + timedelta(days=1)
    actions = [o for o in advice.options if o.kind != "wait"]
    option = next((o for o in actions if o.day == tomorrow), None)
    if option is None or option.from_hour is None or option.to_hour is None:
        return []
    grid = option.kind == "grid"
    params = {
        "start": _hour(option.from_hour, lang),
        "end": end_clock(option.to_hour * 60, lang),
        "cost": _cost(option.cost_eur, lang),
    }
    parts = [text(lang, "full_charge.grid" if grid else "full_charge.hold", **params)]
    if option.full_hour is not None:
        key = "full_charge.full_tomorrow" if grid else "full_charge.full"
        parts.append(text(lang, key, time=_hour(option.full_hour, lang)))
    parts.append(text(lang, "full_charge.set"))
    if len(advice.options) > 1:
        parts.append(text(lang, "full_charge.others"))
    title = text(lang, "full_charge.title_tonight" if grid else "full_charge.title_tomorrow")
    day = local.date().isoformat()
    return [
        Candidate(
            key=f"option:{tomorrow.isoformat()}", day=day, message=" ".join(parts), title=title
        )
    ]


def _day(state: Mapping[str, Any]) -> str:
    return str(state.get("date_cible"))


def _today_view(state: Mapping[str, Any], zone: Any, lang: str) -> Any:
    return build_day(state, "today", Context(zone=zone), lang)


def device_now(
    state: Mapping[str, Any],
    local: datetime,
    lang: str,
    next_run_min: int | None = None,
    declared: Set[str] = frozenset(),
) -> list[Candidate]:
    """Cycles à lancer d'ici une heure. ``next_run_min`` : minutes d'ici le prochain calcul ; un
    cycle qui part après lui attend ce calcul, plus proche de son heure (le calcul de 0 h 01
    disait « maintenant » pour un cycle de 1 h, que celui de 0 h 59 annonce une minute avant).
    Un départ à plus de ``NOW_MIN`` minutes dit son heure, pas « maintenant ». ``declared`` :
    appareils déclarés lancés par l'utilisateur (« C'est lancé »), qui ne sont plus à annoncer."""
    view = _today_view(state, local.tzinfo, lang)
    cycles = {row.device for row in view.timeline.rows if row.kind == "cycle"}
    now_min = local.hour * 60 + local.minute
    window = 60 if next_run_min is None else min(60, next_run_min)
    return [
        Candidate(
            key=f"{status.device}@{status.planned_start_min}",
            day=_day(state),
            message=text(
                lang,
                "device_now" if status.planned_start_min - now_min <= NOW_MIN else "device_soon",
                device=status.device,
                time=clock(status.planned_start_min, lang),
                kwh=number(status.planned_kwh, lang, 1),
            ),
        )
        for status in view.timeline.statuses
        if (status.appliance or status.device) in cycles
        and status.device not in declared
        and status.status == "planned"
        and now_min < status.planned_start_min <= now_min + window
    ]


def ahead_marks(lead_min: int, repeat_min: int | None) -> list[int]:
    """Minutes avant le départ où un cycle est annoncé : l'avance, puis tous les ``repeat_min``
    jusqu'à l'heure, où part « maintenant » ; sans rappel, l'avance seule (18/12/2026)."""
    if lead_min <= 0:
        return [0]
    if not repeat_min:
        return [lead_min]
    return [*range(lead_min, 0, -repeat_min), 0]


AHEAD_LATE_MIN = 5  # annonce encore envoyée si la boucle l'a manquée de si peu (HA reconnecté)


def announced_text(run: AnnouncedRun, lang: str) -> str:
    """« Climatisation de 14h à 16h »."""
    return text(
        lang,
        "announced_run",
        device=run.device,
        start=clock(run.start_hour * 60, lang),
        end=end_clock(run.end_hour * 60, lang),
    )


def announced_message(run: AnnouncedRun, lang: str, minutes: int = 0) -> str:
    """« Lancez Climatisation … » ; ``minutes`` : d'ici son départ, aucune à l'heure même."""
    return text(
        lang,
        "announced_ahead" if minutes else "announced_now",
        device=run.device,
        start=clock(run.start_hour * 60, lang),
        end=end_clock(run.end_hour * 60, lang),
        minutes=str(minutes),
    )


def due_mark(start: int, now_min: int, marks: Sequence[int]) -> int | None:
    """Marque d'avance à annoncer maintenant pour ce départ : la plus proche de son heure."""
    return min((m for m in marks if 0 <= now_min - (start - m) < AHEAD_LATE_MIN), default=None)


def announced_ahead(
    runs: Sequence[AnnouncedRun],
    day: date,
    local: datetime,
    lang: str,
    marks: Sequence[int],
    day_offset_min: int = 0,
) -> list[Candidate]:
    """Équipements sans capteur annoncés pour ``day``, aux mêmes marques que les cycles
    (``device_ahead``). Rien ne dit s'ils tournent déjà : seule l'annonce retirée les arrête."""
    now_min = local.hour * 60 + local.minute + day_offset_min
    found: list[Candidate] = []
    for run in runs:
        start = run.start_hour * 60
        mark = due_mark(start, now_min, marks)
        if mark is None:
            continue
        found.append(
            Candidate(
                key=f"announced:{run.id}@{start}-{mark}",
                day=day.isoformat(),
                message=announced_message(run, lang, start - now_min if mark else 0),
            )
        )
    return found


def device_ahead(
    state: Mapping[str, Any],
    local: datetime,
    lang: str,
    marks: Sequence[int],
    declared: Set[str] = frozenset(),
    day_offset_min: int = 0,
) -> list[Candidate]:
    """Annonces dues maintenant des cycles à lancer, à chaque marque d'avance (``ahead_marks``).
    ``day_offset_min`` : minutes de ce jour avant celui du plan (le plan de demain, dont un
    départ peu après minuit s'annonce la veille : -1440). Un cycle lancé, ou déclaré lancé,
    n'est plus annoncé. Seule la dernière marque passée part : après une coupure, pas de rafale.
    À l'heure même, la clé est celle des rappels « Me le rappeler » : pas de double."""
    view = _today_view(state, local.tzinfo, lang)
    cycles = {row.device for row in view.timeline.rows if row.kind == "cycle"}
    now_min = local.hour * 60 + local.minute + day_offset_min
    found: list[Candidate] = []
    for status in view.timeline.statuses:
        if (
            (status.appliance or status.device) not in cycles
            or status.device in declared
            or status.status != "planned"
        ):
            continue
        start = status.planned_start_min
        mark = due_mark(start, now_min, marks)
        if mark is None:
            continue
        found.append(
            Candidate(
                key=f"{status.device}@{start}" if mark == 0 else f"{status.device}@{start}-{mark}",
                day=_day(state),
                message=text(
                    lang,
                    "device_now" if mark == 0 else "device_ahead",
                    device=status.device,
                    time=clock(start, lang),
                    minutes=str(start - now_min),
                    kwh=number(status.planned_kwh, lang, 1),
                ),
            )
        )
    return found


def plan_gap(
    state: Mapping[str, Any], local: datetime, lang: str, ended: Set[str] = frozenset()
) -> list[Candidate]:
    """``ended`` : cycles dont l'utilisateur a confirmé la fin (« Fait »), jamais dits en
    retard."""
    actual = state.get("donnees_reelles_cache") or None
    if not actual:
        return []  # sans relevé, rien à comparer
    view = _today_view(state, local.tzinfo, lang)
    reading = view.actual_updated_at.astimezone(local.tzinfo) if view.actual_updated_at else local
    reading_min = reading.hour * 60 + reading.minute
    cycles = {row.device for row in view.timeline.rows if row.kind == "cycle"}
    found = [
        Candidate(
            key=f"cycle:{status.device}@{status.planned_start_min}",
            day=_day(state),
            message=text(
                lang,
                "plan_gap.cycle",
                device=status.device,
                time=clock(status.planned_start_min, lang),
            ),
        )
        for status in view.timeline.statuses
        if (status.appliance or status.device) in cycles
        and status.device not in ended
        and (
            status.status == "no_cycle"
            or (status.status == "planned" and reading_min >= status.planned_start_min + LATE_MIN)
        )
    ]
    weather = view.cards.weather if view.cards else None
    if weather is not None and weather.badge == "important" and weather.gap_percent is not None:
        found.append(
            Candidate(
                key="production",
                day=_day(state),
                message=text(
                    lang,
                    "plan_gap.production",
                    direction=text(
                        lang, "plan_gap.above" if weather.gap_percent > 0 else "plan_gap.below"
                    ),
                    measured=number(weather.measured_kwh or 0, lang, 1),
                    estimated=number(weather.estimated_kwh or 0, lang, 1),
                    gap=number(weather.gap_percent, lang, 0, signed=True),
                    time=clock(reading_min, lang),
                ),
            )
        )
    return found


def battery_full(state: Mapping[str, Any], local: datetime, lang: str) -> list[Candidate]:
    battery = find_item(state.get("planning", []), BATTERY) or {}
    capacity = state.get("capacite_batterie_kwh") or 0
    by_hour = battery.get("soc_horaire_kwh") or {}
    if not capacity or not by_hour:
        return []
    for hour in range(NOON):
        kwh = by_hour.get(hour, by_hour.get(str(hour)))
        if kwh is not None and kwh / capacity * 100 >= FULL_PERCENT:
            # Utile seulement avant : pleine à la fin de cette heure (SoC horaire de fin d'heure).
            if local.hour > hour:
                return []
            return [
                Candidate(
                    key="noon",
                    day=_day(state),
                    message=text(lang, "battery_full", time=clock((hour + 1) * 60, lang)),
                )
            ]
    return []


def tomorrow_production(state: Mapping[str, Any]) -> float:
    return float(sum((state.get("production_solaire_horaire") or {}).values()))


def forecast_drop(
    state: Mapping[str, Any], reference_kwh: float | None, lang: str
) -> list[Candidate]:
    """``reference_kwh`` : la plus haute prévision vue jusque-là pour ce jour."""
    kwh = tomorrow_production(state)
    if not reference_kwh or reference_kwh <= 0:
        return []
    gap = (kwh - reference_kwh) / reference_kwh * 100
    if gap > -DROP_PERCENT:
        return []
    return [
        Candidate(
            key="tomorrow",
            day=_day(state),
            message=text(
                lang,
                "forecast_drop",
                kwh=number(kwh, lang, 1),
                reference=number(reference_kwh, lang, 1),
                gap=number(gap, lang, 0, signed=True),
            ),
        )
    ]


def _short_date(day: date, lang: str) -> str:
    """« Lundi 9 Novembre », « Monday, November 9 » : format des catalogues des avertissements."""
    names: dict[str, str] = warning_catalog(lang)["date"]
    return names["format_sans_annee"].format(
        jour=names[f"jour_{day.weekday()}"], num=day.day, mois=names[f"mois_{day.month}"]
    )


def _end(minutes: int, lang: str) -> str:
    """Fin d'un cycle : son heure, et « le lendemain » passé minuit. Un cycle de 23 h fini à
    0 h 15 se lisait « 23h-24h15 » en français, « 23:00-0:15 » ailleurs (10/12/2026)."""
    if minutes <= 24 * 60:
        return end_clock(minutes, lang)
    return text(lang, "week.next_day", time=clock(minutes - 24 * 60, lang))


@dataclass(frozen=True)
class UnusualCycle:
    device: str  # clé de l'équipement
    name: str
    start: datetime
    end: datetime
    mean_w: int
    usual_w: int
    minutes: int = 0
    usual_minutes: int = 0
    long: bool = False  # seule sa durée est inhabituelle : option de la notification


def unusual_cycle(found: UnusualCycle, local: datetime, lang: str) -> Candidate:
    """Cycle à vérifier. Le jour est celui du départ, dit au moment de l'envoi : après des heures
    de silence, « aujourd'hui » serait faux."""
    start, end = found.start.astimezone(local.tzinfo), found.end.astimezone(local.tzinfo)
    ago = (local.date() - start.date()).days
    day = (
        text(lang, "unusual_cycle.today" if ago == 0 else "unusual_cycle.yesterday")
        if ago in (0, 1)
        else _short_date(start.date(), lang)
    )
    return Candidate(
        key=found.device,
        day=found.start.isoformat(),
        message=text(
            lang,
            "unusual_cycle.long" if found.long else "unusual_cycle",
            day=day,
            start=clock(start.hour * 60 + start.minute, lang),
            end=clock(end.hour * 60 + end.minute, lang),
            mean=number(found.mean_w, lang, 0),
            length=duration(found.minutes, lang),
            usual=duration(found.usual_minutes, lang)
            if found.long
            else number(found.usual_w, lang, 0),
        ),
        title=text(
            lang,
            "unusual_cycle.heading_long" if found.long else "unusual_cycle.heading",
            device=found.name,
        ),
    )


def week(view: WeekView, local: datetime, lang: str) -> str | None:
    """Planning de la semaine : une ligne par jour à venir, ses appareils et leurs heures.
    Aujourd'hui, seulement les cycles pas encore commencés, et pas de ligne s'il n'en reste
    aucun ; ``None`` sans aucun jour à venir. Un horizon arrêté plus tôt est signalé."""
    today = local.date()
    now_min = local.hour * 60 + local.minute
    lines: list[str] = []
    days = 0  # une annonce seule ne fait pas partir de message
    for found in view.days:
        devices = sorted(found.devices, key=lambda d: d.start_min)
        told = found.announced
        if found.day < today:
            continue
        if found.day == today:
            devices = [d for d in devices if d.start_min > now_min]
            told = [run for run in told if run.start_hour * 60 > now_min]
            if not devices and not told:
                continue
        days += found.day > today or bool(devices)
        listed = ", ".join(
            text(
                lang,
                "week.device",
                device=d.device,
                start=clock(d.start_min, lang),
                end=_end(d.end_min, lang),
            )
            for d in devices
        )
        lines.append(
            text(
                lang,
                "week.day",
                day=_short_date(found.day, lang),
                devices=listed or text(lang, "week.nothing"),
            )
        )
        if told:
            runs = ", ".join(announced_text(run, lang) for run in told)
            lines.append(text(lang, "week.announced", runs=runs))
    if not days:
        return None
    if view.missing_days:
        last = min(view.missing_days) - timedelta(days=1)
        lines.append(text(lang, "week.until", date=long_date(last, lang)))
    return "\n".join(lines)
