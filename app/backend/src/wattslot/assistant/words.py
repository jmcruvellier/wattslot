"""Mots d'une question, dans les six langues : périodes, sujets et types d'appareil que
``facts.py`` reconnaît. Expressions régulières sur un texte sans accents, sans majuscules et sans
tirets (« lave-linge » → « lave linge ») ; une seule langue à la fois : « hier » veut dire « ici »
en allemand et en néerlandais."""

from dataclasses import dataclass

from wattslot.detection import DeviceKind as Kind
from wattslot.detection import Nature
from wattslot.languages import Language


@dataclass(frozen=True)
class Words:
    periods: dict[str, str]  # la première reconnue l'emporte
    topics: dict[str, str]
    kinds: dict[Kind, str]
    now: str
    house: str  # la maison et son installation : pas un appareil
    other: str  # futur, cause, heure, ordre : pas un chiffre du passé
    follows: str  # début d'une suite
    these: str  # renvoi à ce qui vient d'être dit
    which: str  # « quel appareil », « le plus » : tous les appareils, à comparer
    compares: str  # avec ce qui vient d'être dit : la conversation reste utile
    tariff: str  # le contrat (prix du kWh) : pas un chiffre mesuré
    rates: str  # heures creuses ou pleines : précisent une question de prix, sans en être une
    battery: str  # « en ce moment » : son niveau de charge, que les flux ne disent pas
    share: str  # une part, un pourcentage : de quoi, le reste de la question le dit


WORDS: dict[Language, Words] = {
    "fr": Words(
        periods={
            "month_before": r"(?:le |du |au )?mois (?:d'avant|precedent|avant(?! \w))",
            "week_before": r"semaine (?:d'avant|precedente|avant(?! \w))",
            "year_before": r"(?:l')?(?:an|annee) (?:d'avant|precedente?|avant(?! \w))",
            "last_month": r"(?:le |du |au )?mois (?:dernier|passe)",
            "this_month": r"ce mois(?: ci)?|mois en cours|mois ci",
            "last_week": r"semaine (?:derniere|passee)",
            "this_week": r"cette semaine",
            "last_year": r"(?:l')?(?:an|annee) (?:dernier|derniere|passee?)",
            "this_year": r"cette annee",
            "last_30_days": r"30 (?:derniers|jours)(?: \w+)?|trente derniers jours",
            "last_7_days": r"7 derniers jours|sept derniers jours",
            "before_yesterday": r"avant hier",
            "yesterday": r"hier",
            "today": r"aujourd'hui|ce jour|ce matin|cet apres midi",
        },
        topics={
            "cycles": r"cycles?|combien de fois|fois",
            "energy": r"consomm\w*|energie|kwh|electricite|achet\w*|produ\w+",
            "cost": r"cout\w*|depens\w*|paye\w*|euros?|facture\w*",
            "duration": r"durees?|dure|durent|dure\w*|longtemps",
        },
        kinds={
            Kind.WATER_HEATER: r"chauffe eau|ballon(?: d'eau chaude)?|cumulus",
            Kind.WASHING_MACHINE: r"lave linge|machine a laver",
            Kind.DRYER: r"seche linge|sechoir",
            Kind.DISHWASHER: r"lave vaisselle",
            Kind.POOL_PUMP: r"piscine|filtration|pompe de piscine",
        },
        now=r"en ce moment|maintenant|actuel\w*|a l'instant|la tout de suite",
        house=r"maison|au total|en tout|foyer|reseau|panneaux|solaire|batterie|achet\w*|produ\w+"
        r"|electricite|facture",
        other=r"demain|prochain\w*|pourquoi|quand|a quelle heure|prevu\w*|prevision\w*"
        r"|programm\w*|vais|va|vont|sera|seront",
        follows=r"et|mais|alors|ok|d'accord",
        these=r"ces cycles|ce cycle|cet appareil|celui ci|lui|sa|son|ses",
        which=r"quels? appareils?|chaque appareil|par appareil",
        compares=r"compar\w*|(?:plus|moins|autant) qu\w*|par rapport|difference|ecart|evolution",
        tariff=r"prix (?:\w+ |[dl]'){0,4}(?:kwh|kilowatt\w*|electricite|courant)"
        r"|tarifs?|tarification|tarifaire|cout\w* (?:un|le|du) (?:kwh|kilowatt\w*)",
        rates=r"heures? (?:creuses?|pleines?)",
        battery=r"batteries?",
        share=r"quelle part|la part|pourcentage|proportion",
    ),
    "en": Words(
        periods={
            "month_before": r"(?:previous|preceding) month|month before(?: that)?(?! \w)",
            "week_before": r"(?:previous|preceding) week|week before(?: that)?(?! \w)",
            "year_before": r"(?:previous|preceding) year|year before(?: that)?(?! \w)",
            "last_month": r"last month",
            "this_month": r"this month",
            "last_week": r"last week",
            "this_week": r"this week",
            "last_year": r"last year",
            "this_year": r"this year",
            "last_30_days": r"(?:last|past) (?:30|thirty) days",
            "last_7_days": r"(?:last|past) (?:7|seven) days",
            "before_yesterday": r"day before yesterday",
            "yesterday": r"yesterday",
            "today": r"today|this morning|this afternoon",
        },
        topics={
            "cycles": r"cycles?|how often|times",
            "energy": r"consum\w*|energy|kwh|electricity|used?|bought|buy|produc\w*",
            "cost": r"costs?|spen[dt]|paid|pay|bill|euros?",
            "duration": r"how long|duration|lasts|length",
        },
        kinds={
            Kind.WATER_HEATER: r"water heater|hot water tank|boiler",
            Kind.WASHING_MACHINE: r"washing machine|washer",
            Kind.DRYER: r"dryer|tumble dryer",
            Kind.DISHWASHER: r"dishwasher",
            Kind.POOL_PUMP: r"pool(?: pump)?",
        },
        now=r"now|right now|currently|at the moment",
        house=r"house|home|overall|in total|household|grid|panels?|solar|battery|bought|buy"
        r"|produc\w*|electricity|bill",
        other=r"tomorrow|next|why|when|what time|planned|plan|forecast|will|schedul\w*",
        follows=r"and|but|what about|how about|ok|so",
        these=r"these cycles|those cycles|this cycle|this appliance|it|its",
        which=r"which appliances?|each appliance|per appliance",
        compares=r"compar\w*|(?:more|less|fewer|higher|lower) than|difference|versus|vs",
        tariff=r"(?:price|rate)s? (?:\w+ ){0,4}(?:kwh|kilowatt\w*|electricity|power)"
        r"|(?:electricity|kwh|energy) (?:price|rate)s?|tariffs?"
        r"|costs? (?:of )?(?:a|one|per|the) (?:kwh|kilowatt\w*)"
        r"|(?:a|one|the) (?:kwh|kilowatt\w*) costs?",
        rates=r"(?:off )?peak(?: hours?| times?)?",
        battery=r"batter(?:y|ies)",
        share=r"(?:what|which) share|the share|percentage|proportion",
    ),
    "de": Words(
        periods={
            "month_before": r"vormonat|(?:vorherig|vorangegangen|vorhergehend)\w* monat"
            r"|monat (?:davor|zuvor)",
            "week_before": r"vorwoche|(?:vorherig|vorangegangen|vorhergehend)\w* woche"
            r"|woche (?:davor|zuvor)",
            "year_before": r"vorjahr|(?:vorherig|vorangegangen|vorhergehend)\w* jahr"
            r"|jahr (?:davor|zuvor)",
            "last_month": r"(?:letzt|vorig|vergangen)(?:er|en|em) monat",
            "this_month": r"diese[nmr]s? monat|diesen monat",
            "last_week": r"(?:letzte|vorige|vergangene)n? woche",
            "this_week": r"diese[rn]? woche",
            "last_year": r"(?:letzte|vorige|vergangene)[sn] jahr",
            "this_year": r"diese[sm] jahr",
            "last_30_days": r"letzten 30 tagen?",
            "last_7_days": r"letzten (?:7|sieben) tagen?",
            "before_yesterday": r"vorgestern",
            "yesterday": r"gestern",
            "today": r"heute",
        },
        topics={
            "cycles": r"zyklus|zyklen|durchgange?|laufe|wie oft|mal",
            "energy": r"\w*verbrau\w*|energie|kwh|strom|gekauft|\w*erzeug\w*",
            "cost": r"\w*kosten|gekostet|kostet\w*|bezahlt|euro|rechnung",
            "duration": r"wie lange|dauer\w*|gedauert",
        },
        kinds={
            Kind.WATER_HEATER: r"(?:warmwasserbereiter|warmwasserspeicher|boiler)s?",
            Kind.WASHING_MACHINE: r"waschmaschine",
            Kind.DRYER: r"(?:trockner|waschetrockner)s?",
            Kind.DISHWASHER: r"geschirrspulers?|spulmaschine",
            Kind.POOL_PUMP: r"pool(?:pumpe)?",
        },
        now=r"jetzt|gerade|aktuell\w*|im moment|momentan",
        house=r"haus|haushalt|insgesamt|netz|module|solar\w*|batterie|gekauft|\w*erzeug\w*|strom"
        r"|rechnung",
        other=r"morgen|ubermorgen|nachste\w*|warum|wieso|wann|um wie viel uhr|geplant\w*"
        r"|prognose|wird|werden",
        follows=r"und|aber|ok|also",
        these=r"diese zyklen|dieser zyklus|dieses gerat|sein\w*|ihr\w*",
        which=r"welche[sr]? gerate?|jedes gerat|pro gerat",
        compares=r"vergl\w*|(?:mehr|weniger|hoher|niedriger) als|unterschied|gegenuber",
        tariff=r"(?:strom|kwh )preise?|preise? (?:\w+ ){0,4}(?:kwh|kilowatt\w*|strom\w*)"
        r"|\w*tarife?|kostet (?:eine?|die|der|das) (?:kwh|kilowatt\w*)",
        rates=r"niedertarif\w*|hochtarif\w*|nebenzeit\w*|hauptzeit\w*",
        battery=r"batterien?|(?:batterie|strom|heim)?speicher",
        share=r"anteile?|prozent\w*",
    ),
    "es": Words(
        periods={
            "month_before": r"mes (?:anterior|previ[oa]|de antes|antes(?! \w))",
            "week_before": r"semana (?:anterior|previ[oa]|de antes|antes(?! \w))",
            "year_before": r"ano (?:anterior|previ[oa]|de antes|antes(?! \w))",
            "last_month": r"mes pasado|ultimo mes",
            "this_month": r"este mes|mes en curso",
            "last_week": r"semana pasada|ultima semana",
            "this_week": r"esta semana",
            "last_year": r"ano pasado|ultimo ano",
            "this_year": r"este ano",
            "last_30_days": r"ultimos 30 dias",
            "last_7_days": r"ultimos (?:7|siete) dias",
            "before_yesterday": r"anteayer|antes de ayer",
            "yesterday": r"ayer",
            "today": r"hoy|esta manana|esta tarde",
        },
        topics={
            "cycles": r"ciclos?|cuantas veces|veces",
            "energy": r"consum\w*|energia|kwh|electricidad|compr\w*|produ\w+",
            "cost": r"cost\w*|cuest\w*|gast\w*|pag\w*|euros?|factura",
            "duration": r"cuanto tiempo|duracion|dura\w*",
        },
        kinds={
            Kind.WATER_HEATER: r"termo(?: electrico)?|calentador(?: de agua)?",
            Kind.WASHING_MACHINE: r"lavadora",
            Kind.DRYER: r"secadora",
            Kind.DISHWASHER: r"lavavajillas",
            Kind.POOL_PUMP: r"piscina|bomba de piscina",
        },
        now=r"ahora(?: mismo)?|en este momento|actual\w*",
        house=r"casa|en total|hogar|red|paneles|solar|bateria|compr\w*|produ\w+|electricidad"
        r"|factura",
        # « mañana » seul est demain ; « esta mañana » est une période, lue avant.
        other=r"(?<!esta )manana|proxim\w*|por que|cuando|a que hora|previst\w*|prevision"
        r"|programad\w*|sera|seran|va a|costara|gastara|consumira|habra|hara",
        follows=r"y|pero|entonces|ok",
        these=r"estos ciclos|esos ciclos|este ciclo|este aparato|sus?",
        which=r"que aparatos?|cada aparato|por aparato",
        compares=r"compar\w*|(?:mas|menos) que|diferencia|respecto",
        tariff=r"precios? (?:\w+ ){0,4}(?:kwh|kilovatio\w*|electricidad|luz)|tarifas?"
        r"|cuesta (?:un|el) (?:kwh|kilovatio\w*)",
        rates=r"horas? (?:valle|punta|llanas?)",
        battery=r"baterias?",
        share=r"(?:que|la) parte|porcentaje|proporcion",
    ),
    "it": Words(
        periods={
            "month_before": r"mese (?:precedente|prima(?! \w))",
            "week_before": r"settimana (?:precedente|prima(?! \w))",
            "year_before": r"(?:l')?anno (?:precedente|prima(?! \w))",
            "last_month": r"mese (?:scorso|passato)|scorso mese",
            "this_month": r"questo mese|mese in corso",
            "last_week": r"settimana (?:scorsa|passata)|scorsa settimana",
            "this_week": r"questa settimana",
            "last_year": r"anno (?:scorso|passato)|scorso anno",
            "this_year": r"quest'anno",
            "last_30_days": r"ultimi 30 giorni",
            "last_7_days": r"ultimi (?:7|sette) giorni",
            "before_yesterday": r"l'altro ieri|ieri l'altro|altroieri",
            "yesterday": r"ieri",
            "today": r"oggi|stamattina|questa mattina",
        },
        topics={
            "cycles": r"cicli|ciclo|quante volte|volte",
            "energy": r"consum\w*|energia|kwh|elettricita|compr\w*|acquist\w*|prod\w+",
            "cost": r"cost\w*|spes\w*|spend\w*|pagat\w*|euro|bolletta",
            "duration": r"quanto tempo|durata|dura\w*",
        },
        kinds={
            Kind.WATER_HEATER: r"scaldabagno|boiler|scaldacqua",
            Kind.WASHING_MACHINE: r"lavatrice",
            Kind.DRYER: r"asciugatrice",
            Kind.DISHWASHER: r"lavastoviglie",
            Kind.POOL_PUMP: r"piscina|pompa della piscina",
        },
        now=r"adesso|ora|in questo momento|attual\w*",
        house=r"casa|in totale|abitazione|rete|pannelli|solare|batteria|compr\w*|acquist\w*"
        r"|prod\w+|elettricita|bolletta",
        other=r"domani|prossim\w*|perche|quando|a che ora|previst\w*|previsione"
        r"|programmat\w*|sara|saranno|costera|consumera|fara",
        follows=r"e|ma|allora|ok",
        these=r"questi cicli|quei cicli|questo ciclo|questo apparecchio|suoi?|sua|sue",
        which=r"qual[ei] apparecchio?|ogni apparecchio|per apparecchio",
        compares=r"confront\w*|(?:piu|meno) (?:di|che|del\w*)|differenza|rispetto",
        tariff=r"prezz[oi] (?:\w+ |\w+'){0,4}(?:kwh|kilowatt\w*|elettricita|energia|corrente)"
        r"|tariff[ae]|costa (?:un|il) (?:kwh|kilowatt\w*)",
        rates=r"fasc(?:ia|e) (?:economic(?:a|he)|di punta)|ore (?:di punta|vuote|piene)",
        battery=r"batteri[ae]",
        share=r"(?:quale|la) parte|percentuale|quota",
    ),
    "nl": Words(
        periods={
            "month_before": r"maand (?:ervoor|daarvoor)|(?:voorgaande?|voorafgaande?) maand",
            "week_before": r"week (?:ervoor|daarvoor)|(?:voorgaande?|voorafgaande?) week",
            "year_before": r"jaar (?:ervoor|daarvoor)|(?:voorgaande?|voorafgaande?) jaar",
            "last_month": r"(?:vorige|afgelopen|laatste) maand",
            "this_month": r"deze maand",
            "last_week": r"(?:vorige|afgelopen) week",
            "this_week": r"deze week",
            "last_year": r"(?:vorig|afgelopen) jaar",
            "this_year": r"dit jaar",
            "last_30_days": r"(?:laatste|afgelopen) 30 dagen",
            "last_7_days": r"(?:laatste|afgelopen) (?:7|zeven) dagen",
            "before_yesterday": r"eergisteren",
            "yesterday": r"gisteren",
            "today": r"vandaag|vanochtend|vanmiddag",
        },
        topics={
            "cycles": r"cyclus|cycli|cyclussen|hoe vaak|keer",
            "energy": r"\w*verbrui\w*|energie|kwh|stroom|elektriciteit|(?:ge)?kocht|\w*opgewekt?",
            "cost": r"kost\w*|gekost|betaald|euro|rekening",
            "duration": r"hoe lang|duur\w*|duurt|duren",
        },
        kinds={
            Kind.WATER_HEATER: r"boiler|waterverwarmer",
            Kind.WASHING_MACHINE: r"wasmachine",
            Kind.DRYER: r"droger|wasdroger",
            Kind.DISHWASHER: r"vaatwasser|afwasmachine",
            Kind.POOL_PUMP: r"zwembad(?:pomp)?",
        },
        now=r"nu|op dit moment|momenteel|huidige?",
        house=r"huis|woning|in totaal|huishouden|net|panelen|zonne\w*|batterij|(?:ge)?kocht"
        r"|\w*opgewekt?|stroom|rekening",
        other=r"morgen|overmorgen|volgende?|waarom|wanneer|hoe laat|gepland\w*"
        r"|verwacht\w*|voorspelling|zal|zullen|gaat",
        follows=r"en|maar|ok|dus",
        these=r"deze cycli|die cycli|deze cyclus|dit apparaat|zijn",
        which=r"welke? (?:apparaat|apparaten)|elk apparaat|per apparaat",
        compares=r"vergel\w*|(?:meer|minder|hoger|lager) dan|verschil|ten opzichte",
        tariff=r"(?:stroom|kwh )prij(?:s|zen)"
        r"|prij(?:s|zen) (?:\w+ ){0,4}(?:kwh|kilowatt\w*|stroom|elektriciteit)"
        r"|\w*tari(?:ef|even)|kost (?:een|de|het) (?:kwh|kilowatt\w*)",
        rates=r"dal(?:uren|tarief)|piek(?:uren|tarief)",
        battery=r"batterij(?:en)?|accu",
        share=r"welk deel|het deel|aandeel|percentage",
    ),
}

# Types précis d'une « Autre consommation ». Lus dans cet ordre, le premier l'emporte sur ses
# mots : « four micro-ondes » avant « four ». Ni « luz » ni « luce » : l'électricité d'une facture.
NATURES: dict[Language, dict[Nature, str]] = {
    "fr": {
        Nature.HOB: r"(?:plaques?|tables?)(?: de cuisson| a induction| induction)|plaques?"
        r"|vitroceramiques?",
        Nature.MICROWAVE: r"(?:fours? (?:a )?)?micro ?ondes?",
        Nature.OVEN: r"fours?",
        Nature.RANGE_HOOD: r"hottes?",
        Nature.COFFEE_MAKER: r"cafetieres?|machines? a (?:cafe|expresso)|expresso",
        Nature.WINE_COOLER: r"caves? a vins?",
        Nature.REFRIGERATOR: r"(?:frigos?|refrigerateurs?)(?: congelateurs?)?|frigidaires?",
        Nature.FREEZER: r"congelateurs?|congelos?",
        Nature.HEATER: r"chauffages?|radiateurs?|convecteurs?|seche serviettes?"
        r"|poeles?(?: a (?:granules|pellets))?",
        Nature.AIR_CONDITIONER: r"clims?|climatisations?|climatiseurs?",
        Nature.HEAT_PUMP: r"pompes? a chaleur|pac",
        Nature.VENTILATION: r"vmc|ventilations?|ventilateurs?",
        Nature.DEHUMIDIFIER: r"deshumidificateurs?",
        Nature.HOT_TUB: r"spas?|jacuzzis?",
        Nature.WATER_SOFTENER: r"adoucisseurs?",
        Nature.IRRIGATION: r"arrosages?|irrigation",
        Nature.LIGHTING: r"eclairages?|lampes?|lumieres?",
        Nature.TELEVISION: r"tvs?|teles?|televisions?|televiseurs?",
        Nature.SPEAKER: r"enceintes?|barres? de son",
        Nature.COMPUTER: r"ordinateurs?|ordis?",
        Nature.NETWORK: r"box(?: internet| et reseau)?|routeurs?|modems?",
        Nature.ELECTRIC_BIKE: r"velos?(?: electriques?)?|vae",
        Nature.VEHICLE: r"voitures?(?: electriques?)?|vehicules?(?: electriques?)?"
        r"|borne(?: de recharge)?",
    },
    "en": {
        Nature.HOB: r"(?:induction )?(?:hobs?|cooktops?)",
        Nature.MICROWAVE: r"microwaves?(?: ovens?)?",
        Nature.OVEN: r"ovens?",
        Nature.RANGE_HOOD: r"(?:range|cooker|extractor) hoods?|hoods?",
        Nature.COFFEE_MAKER: r"coffee (?:makers?|machines?)|espresso machines?",
        Nature.WINE_COOLER: r"wine (?:coolers?|cellars?|fridges?)",
        Nature.REFRIGERATOR: r"(?:fridges?|refrigerators?)(?: freezers?)?",
        Nature.FREEZER: r"freezers?",
        Nature.HEATER: r"heaters?|heating|radiators?|towel rails?",
        Nature.AIR_CONDITIONER: r"air (?:conditioners?|conditioning|con)|aircon|ac",
        Nature.HEAT_PUMP: r"heat ?pumps?",
        Nature.VENTILATION: r"ventilation|fans?",
        Nature.DEHUMIDIFIER: r"dehumidifiers?",
        Nature.HOT_TUB: r"hot tubs?|jacuzzis?|spas?",
        Nature.WATER_SOFTENER: r"water softeners?|softeners?",
        Nature.IRRIGATION: r"irrigation|sprinklers?",
        Nature.LIGHTING: r"lights?|lighting|lamps?",
        Nature.TELEVISION: r"tvs?|televisions?|tellys?|tellies",
        Nature.SPEAKER: r"speakers?|soundbars?",
        Nature.COMPUTER: r"computers?|laptops?",
        Nature.NETWORK: r"routers?(?: and network)?|modems?|internet box",
        Nature.ELECTRIC_BIKE: r"(?:electric |e ?)?bikes?",
        Nature.VEHICLE: r"(?:electric )?(?:cars?|vehicles?)|(?:car|ev) chargers?|evs?",
    },
    "de": {
        Nature.HOB: r"(?:induktions)?kochfeld(?:er)?",
        Nature.MICROWAVE: r"mikrowellen?",
        Nature.OVEN: r"backofen",
        Nature.RANGE_HOOD: r"dunstabzug(?:shauben?)?",
        Nature.COFFEE_MAKER: r"kaffee(?:maschinen?|vollautomat(?:en)?)",
        Nature.WINE_COOLER: r"wein(?:kuhl|klima)schrank(?:e|s)?",
        Nature.REFRIGERATOR: r"kuhlschrank(?:e|s)?|kuhl gefrierkombination(?:en)?",
        Nature.FREEZER: r"gefrier(?:schrank(?:e|s)?|truhen?)",
        Nature.HEATER: r"(?:elektro)?heizung(?:en)?|heizkorpers?|heizlufters?",
        Nature.AIR_CONDITIONER: r"klima(?:anlagen?|gerate?s?)",
        Nature.HEAT_PUMP: r"warmepumpen?",
        Nature.VENTILATION: r"luftung(?:en)?|lufters?|ventilator(?:en|s)?",
        Nature.DEHUMIDIFIER: r"(?:luft)?entfeuchters?",
        Nature.HOT_TUB: r"whirlpools?|spas?|jacuzzis?",
        Nature.WATER_SOFTENER: r"(?:wasser)?entharters?|(?:wasser)?enthartungsanlagen?",
        Nature.IRRIGATION: r"bewasserung(?:en)?",
        Nature.LIGHTING: r"beleuchtung(?:en)?|lichter|licht|lampen?|leuchten?",
        Nature.TELEVISION: r"fernsehers?|fernsehern|tvs?",
        Nature.SPEAKER: r"lautsprechers?|lautsprechern",
        Nature.COMPUTER: r"computers?|computern|rechners?|laptops?",
        Nature.NETWORK: r"router(?:s|n)?(?: und netzwerk)?|modems?|netzwerk",
        Nature.ELECTRIC_BIKE: r"(?:e bikes?|ebikes?|pedelecs?|elektrofahrrad(?:er|s)?)",
        Nature.VEHICLE: r"(?:elektro)?autos?|(?:elektro)?fahrzeuge?s?|wallbox(?:en)?",
    },
    "es": {
        Nature.HOB: r"placas?(?: de (?:induccion|coccion))?|vitroceramicas?",
        Nature.MICROWAVE: r"(?:hornos? )?microondas",
        Nature.OVEN: r"hornos?",
        Nature.RANGE_HOOD: r"campanas?(?: extractoras?)?",
        Nature.COFFEE_MAKER: r"cafeteras?",
        Nature.WINE_COOLER: r"vinotecas?",
        Nature.REFRIGERATOR: r"(?:frigorificos?|neveras?)(?: congelador(?:es)?)?",
        Nature.FREEZER: r"congelador(?:es)?",
        Nature.HEATER: r"calefaccion(?:es)?|calefactor(?:es)?|radiador(?:es)?|estufas?",
        Nature.AIR_CONDITIONER: r"aires? acondicionados?|climatizador(?:es)?",
        Nature.HEAT_PUMP: r"bombas? de calor|aerotermia",
        Nature.VENTILATION: r"ventilacion|ventilador(?:es)?",
        Nature.DEHUMIDIFIER: r"deshumidificador(?:es)?",
        Nature.HOT_TUB: r"jacuzzis?|spas?|hidromasajes?",
        Nature.WATER_SOFTENER: r"descalcificador(?:es)?",
        Nature.IRRIGATION: r"riegos?",
        Nature.LIGHTING: r"luces|lamparas?|iluminacion",
        Nature.TELEVISION: r"teles?|television(?:es)?|televisor(?:es)?|tvs?",
        Nature.SPEAKER: r"altavo(?:z|ces)",
        Nature.COMPUTER: r"ordenador(?:es)?|portatil(?:es)?|computadoras?",
        Nature.NETWORK: r"routers?(?: y red)?|modems?",
        Nature.ELECTRIC_BIKE: r"bicicletas?(?: electricas?)?|bicis?(?: electricas?)?",
        Nature.VEHICLE: r"(?:coches?|vehiculos?)(?: electricos?)?",
    },
    "it": {
        Nature.HOB: r"pian[oi](?: (?:di )?cottura| a induzione)",
        Nature.MICROWAVE: r"(?:forn[oi] (?:a )?)?microonde",
        Nature.OVEN: r"forn[oi]",
        Nature.RANGE_HOOD: r"capp[ae](?: aspirant[ei])?",
        Nature.COFFEE_MAKER: r"macchin[ae] (?:da|del|per il)? ?caffe",
        Nature.WINE_COOLER: r"cantinett[ae](?: (?:per )?vini)?",
        Nature.REFRIGERATOR: r"frigorifer[oi]|frigo",
        Nature.FREEZER: r"congelator[ei]|freezer",
        Nature.HEATER: r"riscaldament[oi]|termosifon[ei]|radiator[ei]|stuf[ae]",
        Nature.AIR_CONDITIONER: r"condizionator[ei]|climatizzator[ei]|climatizzazione"
        r"|aria condizionata",
        Nature.HEAT_PUMP: r"pomp[ae] di calore",
        Nature.VENTILATION: r"ventilazione|ventilator[ei]",
        Nature.DEHUMIDIFIER: r"deumidificator[ei]",
        Nature.HOT_TUB: r"vasc(?:a|he) idromassaggio|idromassaggio|jacuzzi|spa",
        Nature.WATER_SOFTENER: r"addolcitor[ei]",
        Nature.IRRIGATION: r"irrigazione",
        Nature.LIGHTING: r"luci|lampad[ae]|illuminazione",
        Nature.TELEVISION: r"television[ei]|televisor[ei]|tv",
        Nature.SPEAKER: r"altoparlant[ei]|cass[ae]|soundbar",
        Nature.COMPUTER: r"computer|portatil[ei]",
        Nature.NETWORK: r"router(?: e rete)?|modem",
        Nature.ELECTRIC_BIKE: r"(?:bici|biciclett[ae])(?: elettric(?:a|he))?",
        Nature.VEHICLE: r"auto(?: elettric(?:a|he))?|macchin[ae]|veicol[oi](?: elettric[oi])?",
    },
    "nl": {
        Nature.HOB: r"(?:inductie)?kookpla(?:at|ten)",
        Nature.MICROWAVE: r"magnetrons?",
        Nature.OVEN: r"ovens?",
        Nature.RANGE_HOOD: r"afzuigkap(?:pen)?",
        Nature.COFFEE_MAKER: r"koffie(?:zetapparaat|zetapparaten|machines?|zetters?)",
        Nature.WINE_COOLER: r"wijn(?:koelkast(?:en)?|klimaatkast(?:en)?)",
        Nature.REFRIGERATOR: r"koelkast(?:en)?|koel vriescombinaties?",
        Nature.FREEZER: r"vriezers?|diepvries|vrieskist(?:en)?",
        Nature.HEATER: r"verwarming(?:en)?|radiator(?:en|s)?|kachels?",
        Nature.AIR_CONDITIONER: r"airco(?:'?s)?|airconditioning",
        Nature.HEAT_PUMP: r"warmtepomp(?:en)?",
        Nature.VENTILATION: r"ventilatie|ventilator(?:en|s)?",
        Nature.DEHUMIDIFIER: r"(?:lucht)?ontvochtigers?",
        Nature.HOT_TUB: r"bubbelbad(?:en)?|jacuzzi'?s?|spa'?s?",
        Nature.WATER_SOFTENER: r"(?:water)?ontharders?",
        Nature.IRRIGATION: r"beregening|besproeiing|irrigatie",
        Nature.LIGHTING: r"verlichting|lampen|lamp|licht(?:en)?",
        Nature.TELEVISION: r"tv(?:'?s)?|televisies?",
        Nature.SPEAKER: r"luidsprekers?|speakers?",
        Nature.COMPUTER: r"computers?|laptops?",
        Nature.NETWORK: r"routers?(?: en netwerk)?|modems?|netwerk",
        Nature.ELECTRIC_BIKE: r"(?:elektrische )?fiets(?:en)?|e ?bikes?",
        Nature.VEHICLE: r"(?:elektrische )?(?:auto(?:'?s)?|voertuig(?:en)?)|laadpa(?:al|len)",
    },
}
