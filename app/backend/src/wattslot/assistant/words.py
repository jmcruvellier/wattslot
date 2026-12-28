"""Mots d'une question, dans les six langues : périodes, sujets et types d'appareil que
``facts.py`` reconnaît. Expressions régulières sur un texte sans accents, sans majuscules et sans
tirets (« lave-linge » → « lave linge ») ; une seule langue à la fois : « hier » veut dire « ici »
en allemand et en néerlandais."""

from dataclasses import dataclass

from wattslot.detection import DeviceKind as Kind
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


WORDS: dict[Language, Words] = {
    "fr": Words(
        periods={
            "last_month": r"(?:le |du |au )?mois (?:dernier|passe|precedent|d'avant)",
            "this_month": r"ce mois(?: ci)?|mois en cours|mois ci",
            "last_week": r"semaine (?:derniere|passee|precedente)",
            "this_week": r"cette semaine",
            "last_year": r"(?:l')?(?:an|annee) (?:dernier|derniere|passee?|precedente)",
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
    ),
    "en": Words(
        periods={
            "last_month": r"(?:last|previous) month",
            "this_month": r"this month",
            "last_week": r"(?:last|previous) week",
            "this_week": r"this week",
            "last_year": r"(?:last|previous) year",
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
    ),
    "de": Words(
        periods={
            "last_month": r"(?:letzt|vorig|vergangen)(?:er|en|em) monat|vormonat",
            "this_month": r"diese[nmr]s? monat|diesen monat",
            "last_week": r"(?:letzte|vorige|vergangene)n? woche",
            "this_week": r"diese[rn]? woche",
            "last_year": r"(?:letzte|vorige|vergangene)[sn] jahr|vorjahr",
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
    ),
    "es": Words(
        periods={
            "last_month": r"mes (?:pasado|anterior)|ultimo mes",
            "this_month": r"este mes|mes en curso",
            "last_week": r"semana (?:pasada|anterior)|ultima semana",
            "this_week": r"esta semana",
            "last_year": r"ano (?:pasado|anterior)|ultimo ano",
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
    ),
    "it": Words(
        periods={
            "last_month": r"mese (?:scorso|passato|precedente)|scorso mese",
            "this_month": r"questo mese|mese in corso",
            "last_week": r"settimana (?:scorsa|passata|precedente)|scorsa settimana",
            "this_week": r"questa settimana",
            "last_year": r"anno (?:scorso|passato|precedente)|scorso anno",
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
    ),
    "nl": Words(
        periods={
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
            "energy": r"\w*verbrui\w*|energie|kwh|stroom|elektriciteit|gekocht|\w*opgewekt?",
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
        house=r"huis|woning|in totaal|huishouden|net|panelen|zonne\w*|batterij|gekocht"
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
    ),
}
