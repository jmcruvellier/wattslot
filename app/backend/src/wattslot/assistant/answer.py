"""Réponse chiffrée écrite par WattSlot, sans modèle.

Constaté le 28/12/2026 : l'appareil, la période et les chiffres joints à « Et le mois dernier ? »
étaient les bons, mais le modèle qui les rédigeait ajoutait « données non disponibles pour
novembre 2026 » après avoir donné les 14 cycles, ou disait octobre inconnu alors que « au moins
12 » lui était écrit. Aucune consigne ne l'empêche à coup sûr. Une question qui ne demande qu'un
chiffre connu de WattSlot reçoit donc ces textes-ci tels quels, quel que soit le fournisseur.

``plain_question`` dit si c'est le cas : une fois retirés l'appareil, la période, le sujet et les
mots de liaison, il ne doit rien rester. Un mot inconnu (« normal », « la nuit », « le frigo »)
demande autre chose : la question part au modèle, avec les chiffres.
"""

import re
from collections.abc import Iterable, Sequence

from wattslot.assistant import outlook
from wattslot.assistant.tools import _plain
from wattslot.assistant.words import NATURES, WORDS
from wattslot.detection import Nature
from wattslot.languages import Language
from wattslot.planning.warning_texts import catalog as date_catalog

# Mots de liaison, sans accents : ils ne changent rien à ce qui est demandé.
FILLER: dict[Language, str] = {
    "fr": "a ai aussi au aux avons bien bonjour c ce ces cet cette combien consommateur d dans de"
    " des dernier derniere derniers dernieres dis dit donc donne du durant effectue effectues elle"
    " elles en encore est et etait etaient ete exactement fait faire faite faites faits fera il ils"
    " j jour jours je kwh l la le les leur leurs m ma me merci mes moi mois mon moyen moyenne n nb"
    " niveau nombre nos notre nous on ont ou par pendant periode peux plait plus pour pouvez qu"
    " quel quelle quelles quels qui realise realises s sa se semaine ses si sinon son sont soit"
    " stp sur svp t te termine termines total totale tourne tu un une utilise utilisee vous y"
    " heure heures annee an la ci il-y-a aurai aura auront reste restant restants",
    "en": "a about all also am an and are at average be been by can completed cycle day days did"
    " do does done energy exactly finished for from give had has have hello how i in is it its like"
    " many me mean month much my number of on our over period please ran run running see should so"
    " some still tell than thank thanks the their them there they this time to total us was we week"
    " were what which with would year you your did many hours hour left remaining most",
    "de": "ab alle am an auf aus beendet beendete bis bitte da danke das dem den der des die dies"
    " diese diesem diesen dieser dieses doch du durchschnitt durchschnittlich ein eine einem einen"
    " einer eines er es etwa fur gab gebraucht gelaufen genau gesamt gewesen gibt habe haben hallo"
    " hat hatte hoch ich ihr ihre im in insgesamt ist jahr kannst man mein meine meinem meinen"
    " meiner mich mir mit mittlere mittleren monat noch nun oder pro sag sein seine sie sind so"
    " tag tage tagen uber um und uns viel viele vom von war waren was welche welchem welchen"
    " welcher wie wir woche wurde wurden zeitraum zu zum zur zahl anzahl stunde stunden meisten",
    "es": "a al algo alla cada casi como con cual cuales cuanta cuantas cuanto cuantos de del"
    " dia dias dime durante e el ella ellas ellos en era eran es esa ese eso esta estas este esto"
    " estos exactamente favor fue fueron gracias ha habido han hasta hay he hecho hemos hizo hola"
    " hora horas la las le les lo los mas me media medio mes mi mis nos nuestra nuestro numero o"
    " para periodo por que quedan queda realizado se semana si sido son su sus te terminados tiene"
    " todo total tu un una uno unos y ya yo ano aun todavia",
    "it": "a ad ai al alla alle anche anno ancora all avuto c che ci ciao come con cosa cui d da"
    " dal dalla de degli dei del dell della delle dello di dimmi durante e ed era erano esattamente"
    " fa fare fatti fatto favore fino finora giorni giorno gli grazie ha hai hanno ho i il in io"
    " l la le lo loro ma me media medio mese mi mia mie miei mio ne nel nell nella nelle nello noi"
    " nostra nostro numero o ogni ora ore per periodo piu puoi qual quale quali quanta quante"
    " quanti quanto quest questa queste questi questo restano si sono stata stati stato su sua sue"
    " sui sul sulla suo suoi te terminati totale tu un un'altra una uno settimana",
    "nl": "aan aantal al alle als bedankt bij dag dagen dan dat de deze die dit door een elk en"
    " er exact gedaan gemiddeld gemiddelde geweest gedraaid geven had hallo hebben hebt heb heeft"
    " het hoe hoeveel hun ik in is jaar je kan kun maand me met mij mijn moet nog of om ons onze op"
    " over per periode resterend toe totaal tot u uit uur uren van veel vertel voltooid voltooide"
    " voor was wat week welk welke waren wij ze zijn zo meest meeste",
}
# En plus, pour la journée en cours ou celle de demain : ce qui est prévu est demandé.
PLANNED: dict[Language, str] = {
    "fr": "fera sera seront va vont prevu prevus prevue prevues plan journee combien aurai aura"
    " coutera consommera y",
    "en": "will planned plan forecast be going scheduled today",
    "de": "wird werden geplant geplante geplanten plan sieht aus heute prognose",
    "es": "habra hara sera seran va van a prevista previsto previstos previstas plan costara dia"
    " programados cuanto",
    "it": "sara saranno fara previsti previsto prevista previste piano costera giornata"
    " programmati",
    "nl": "wordt worden zal zullen gaat gepland geplande plan vandaag voor verwacht",
}
# De quelle énergie de la maison parle la question ; sinon, sa consommation.
FLOWS: dict[Language, dict[str, str]] = {
    "fr": {"production": r"produ\w+|panneaux|solaire", "bought": r"achet\w*|reseau"},
    "en": {"production": r"produc\w*|panels?|solar", "bought": r"bought|buy|grid"},
    "de": {"production": r"\w*erzeug\w*|module|solar\w*", "bought": r"gekauft|netz"},
    "es": {"production": r"produ\w+|paneles|solar", "bought": r"compr\w*|red"},
    "it": {"production": r"prod\w+|pannelli|solare", "bought": r"compr\w*|acquist\w*|rete"},
    "nl": {"production": r"\w*opgewekt?|panelen|zonne\w*", "bought": r"(?:ge)?kocht|net"},
}


def flows_asked(plain: str, lang: Language) -> list[str]:
    found = [n for n, pattern in FLOWS[lang].items() if re.search(rf"\b(?:{pattern})\b", plain)]
    return found or ["consumption"]


def plain_question(
    text: str,
    names: Iterable[str],
    lang: Language,
    dated: bool,
    planned: bool,
    natures: Iterable[Nature] = (),
) -> bool:
    """La question ne demande que ce que WattSlot a reconnu. ``dated`` : sa date est lue ;
    ``planned`` : elle porte sur la journée en cours ou demain ; ``natures`` : types précis
    reconnus (« mes télés »), jamais un type sans appareil."""
    rest = f" {_plain(text.replace(chr(0x2019), chr(39)))} "
    words = WORDS[lang]

    def drop(pattern: str, count: int = 0) -> None:
        nonlocal rest
        rest = re.sub(rf"\b(?:{pattern})\b", " ", rest, count=count)

    for name in sorted((_plain(name) for name in names), key=len, reverse=True):
        if name:
            drop(rf"{re.escape(name)}s?")
    if planned:
        day = outlook.WORDS[lang]
        for pattern in (day.weather, day.tomorrow, day.that_day):
            drop(pattern)
    # Une seule période : la seconde (« en octobre et en novembre ») demande plus d'un chiffre.
    for pattern in words.periods.values():
        before = rest
        drop(pattern, count=1)
        if rest != before:
            break
    else:
        if dated:
            months: dict[str, str] = date_catalog(lang)["date"]
            for month in range(1, 13):
                before = rest
                drop(re.escape(_plain(months[f"mois_{month}"])), count=1)
                if rest != before:
                    break
            drop(r"\d{4}(?: \d{2}){0,2}|\d{1,2}(?:er|st|nd|rd|th)?", count=2)
    said = [pattern for nature, pattern in NATURES[lang].items() if nature in {*natures}]
    for pattern in (words.now, words.which, words.these, *words.kinds.values(), *said):
        drop(pattern)
    for pattern in (*words.topics.values(), words.share, words.house):
        drop(pattern)
    known = {*FILLER[lang].split(), *words.follows.split("|")}
    if planned:
        known |= {*PLANNED[lang].split()}
    known |= {word for phrase in words.follows.split("|") for word in phrase.split()}
    return all(word in known for word in re.findall(r"\w+", rest))


def capitalized(text: str) -> str:
    return text[:1].upper() + text[1:]


def in_sentence(text: str, lang: Language) -> str:
    """Jours et mois sans majuscule dans une phrase, là où la langue n'en met pas : le catalogue
    des dates sert aussi en tête de ligne."""
    if lang in ("en", "de"):
        return text
    names: dict[str, str] = date_catalog(lang)["date"]
    words = "|".join(re.escape(n) for key, n in names.items() if key.startswith(("mois_", "jour_")))
    return re.sub(rf"(?<=[\w,] )(?:{words})\b", lambda found: found[0].lower(), text)


def written(period: str, parts: Sequence[tuple[str, Sequence[str]]], lang: Language) -> str:
    """Un appareil : son nom et la période, puis ses chiffres. Plusieurs : une ligne chacun."""
    if len(parts) == 1:
        name, values = parts[0]
        return in_sentence(f"**{capitalized(name)}, {period}**\n\n{sentences(values)}", lang)
    lines = [f"- {capitalized(name)} : {' ; '.join(values)}" for name, values in parts]
    return in_sentence(f"**{capitalized(period)}**\n\n" + "\n".join(lines), lang)


def sentences(values: Sequence[str]) -> str:
    return " ".join(f"{capitalized(value.rstrip('.'))}." for value in values)
