# WattSlot : inventaire fonctionnel pour le projet audiovisuel FR/EN

Dossier de référence de la phase 1, rédigé par Claude Code pour Codex (scénarios et storyboards) et Jean-Marc (validation).

| | |
|---|---|
| **Version analysée** | 1.1.1, **pas encore publiée** |
| **Branche et commit** | `main`, `532119e` (30/12/2026, fusion de la PR 555) |
| **Dernière version publiée** | 1.1.0, étiquette `v1.1.0`, 28/12/2026 |
| **Branches non fusionnées examinées** | `evolution/consommation-non-attribuee` (`5b2b0c8`), `interface/pourquoi-ce-plan` (`9027f0d`, locale) |
| **Méthode** | Lecture du code (interface et serveur), des catalogues français et anglais, des guides et du journal des versions |
| **Relecture** | Codex, par le pont, le 30/12/2026 : deux tours. Au second, dossier jugé **suffisant pour les trois formats, sans manque bloquant** ; ses dernières corrections de rédaction sont appliquées |
| **Ce qui n'a pas été fait** | L'application n'a pas été lancée. Le rendu réel (débordements, fluidité, lisibilité à l'image) reste à vérifier avant tout tournage |

## Sommaire

1. [À lire avant d'écrire un scénario](#1-à-lire-avant-décrire-un-scénario)
2. [Cartographie fonctionnelle](#2-cartographie-fonctionnelle)
3. [Parcours utilisateurs](#3-parcours-utilisateurs)
4. [Mécanismes intelligents](#4-mécanismes-intelligents)
5. [Terminologie bilingue](#5-terminologie-bilingue)
6. [Situations de démonstration](#6-situations-de-démonstration)
7. [Hiérarchisation](#7-hiérarchisation)
8. [Fonctions non publiées, expérimentales ou prévues](#8-fonctions-non-publiées-expérimentales-ou-prévues)
9. [Écarts entre l'application et sa documentation](#9-écarts-entre-lapplication-et-sa-documentation)
10. [Points à vérifier ou à trancher](#10-points-à-vérifier-ou-à-trancher)

Annexe A. [Ressources graphiques officielles](#annexe-a-ressources-graphiques-officielles)

---

# 1. À lire avant d'écrire un scénario

## 1.1 WattSlot en une phrase

WattSlot lit la maison dans Home Assistant, calcule chaque heure le meilleur créneau trouvé pour chaque appareil selon le soleil prévu, les prix et la batterie, puis dit quoi lancer, quand et pourquoi. **Il recommande, vous décidez.**

## 1.2 Ce que WattSlot ne fait pas (vérifié dans le code)

- **Il ne démarre ni n'arrête aucun appareil.** Une seule voie peut agir indirectement : un script choisi par l'utilisateur.
- **Il ne pilote pas la batterie.** Il simule son comportement et place les appareils autour d'elle. Une seule exception, expérimentale : lancer un script Home Assistant fourni par l'utilisateur, pour une charge complète.
- **Il ne charge pas la batterie en heures creuses pour économiser.** Une charge depuis le réseau n'est proposée que pour atteindre la charge complète.
- **Il ne connaît pas** le programme choisi sur la machine (éco, rapide), le niveau de charge d'une voiture, ni la température du ballon d'eau.
- **Il ne réagit pas à la seconde.** Les puissances sont relues toutes les 10 secondes ; le plan, lui, est recalculé chaque heure ou à la demande.
- **Il a besoin de Home Assistant**, avec le tableau Énergie configuré.

## 1.3 Mots à surveiller dans les voix off

| À éviter | Pourquoi | À dire plutôt |
|---|---|---|
| « L'IA planifie votre maison » | Le plan est un calcul d'optimisation. Le modèle de langage ne sert qu'à l'assistant, facultatif | « WattSlot calcule » |
| « WattSlot lance, pilote, automatise » | Aucun pilotage | « WattSlot recommande », « vous dit quand lancer » |
| « Il décide quand charger la batterie » | La batterie est simulée, pas commandée | « Il tient compte de votre batterie » |
| « Le créneau optimal », « garanti » | Le plan dépend de prévisions, chaque résolution est limitée à 30 s et un calcul complet peut en demander plusieurs | « Le meilleur créneau trouvé, d'après les prévisions » |
| « Un plan en temps réel » | Seul l'affichage des puissances est quasi instantané | « Un plan recalculé chaque heure » |
| « Réduisez votre facture de X % » | Aucun chiffre vérifié. `PRODUCT.md` interdit d'en inventer | Montrer l'écart calculé **de la maison de démonstration**, et le dire |
| « Il prédit les pannes » | Il signale un cycle inhabituel, sans diagnostic | « Il remarque quand un cycle sort de l'habitude » |
| « Il apprend tout seul » | Médianes et moyennes, une régression pour le chauffe-eau thermodynamique | « Il mesure vos habitudes » |
| « Tout reste chez vous » | Trop absolu : Open-Meteo, GitHub et l'assistant choisi reçoivent des données ([M-26](#m-26)) | « Le calcul et l'historique restent chez vous, sans compte ni télémétrie » |
| « L'assistant ne peut rien commander » | Vrai pour WattSlot. Un agent de Home Assistant garde **ses propres droits** | « Le volet Assistant lit les données de WattSlot. L'agent de Home Assistant garde ses propres droits. » |
| « Fonctionne sans Internet » | Faux si Open-Meteo ou un assistant en ligne est utilisé | « Le calcul et l'historique restent chez vous, sans compte WattSlot ni télémétrie », en citant les connexions ([M-26](#m-26)) |

**Piège de vocabulaire.** L'onglet des appareils planifiés s'appelle « Pilotables » / « Controllable ». Ce mot laisse croire que WattSlot les commande. La voix off doit dire « les appareils que WattSlot sait placer ».

**À ne pas inventer** (`PRODUCT.md`) : témoignages, nombre d'utilisateurs, économies chiffrées, comparaisons avec d'autres outils.

## 1.4 États employés dans ce dossier

| État | Sens |
|---|---|
| **Stable** | Publié dans la 1.1.0 |
| **En recette** | Fusionné dans `main` pour la 1.1.1, **non publié** |
| **Stable, retouché** | Existe dans la 1.1.0, mais l'écran ou les mots changent dans la 1.1.1 |
| **Expérimental** | Publié, mais annoncé comme tel par l'interface ou le guide |
| **Branche** | Codé, ni fusionné ni publié |
| **Prévu** | Annoncé, non codé |

**Conséquence de tournage.** Les écrans diffèrent entre la 1.1.0 et la 1.1.1. Filmer la 1.1.0 donnerait des images vite dépassées. Recommandation : tourner sur la 1.1.1 une fois publiée ([section 10](#10-points-à-vérifier-ou-à-trancher)).

## 1.5 Formats d'écran

Seuils lus dans `app/frontend/src/next/next.css`.

| Largeur | Disposition |
|---|---|
| **899 px et moins** (téléphone, petite tablette) | Menu en bas à cinq entrées, un seul volet. Un détail occupe tout l'écran, avec « Retour » / « Back » |
| **900 px et plus** (ordinateur) | Menu en haut, deux volets côte à côte. Un détail prend la place du volet droit |
| **900 à 1120 px** | Le menu perd ses icônes |
| **1180 px et moins** | Dans Maintenant, « À venir » passe sous la météo et le coût |
| **1430 px et plus** | L'Assistant se place à côté de la page. En dessous, il la recouvre en partie |

Pour montrer l'Assistant à côté d'un écran, il faut donc filmer à 1430 px au moins. Les captures du guide sont faites en 1440 × 900 et 390 × 844.

---

# 2. Cartographie fonctionnelle

**Lecture d'une fiche.** Libellés en français / anglais, tels qu'ils sont dans les catalogues. *Données* : ce qui est lu → ce qui est produit. *Vidéos* : pertinence de 0 (inutile) à 3 (indispensable) pour la **P**romotionnelle, la **C**omplète et les **T**utoriels. Sans mention, une fonction est la même sur ordinateur et sur téléphone. Les chemins partent de `app/frontend/src/` (interface) ou de `app/backend/src/wattslot/` (serveur, préfixe `srv:`).

## 2.1 Toujours à portée

<a id="f-01"></a>
### F-01 · Navigation

- **Description** : quatre sections, « Planning », « Bilan », « Appareils », « Réglages » / « Schedule », « Report », « Devices », « Settings », plus « Faire tourner » / « Run a device » et « Assistant ».
- **Intérêt** : trouver une réponse en un ou deux gestes.
- **Emplacement** : barre haute sur ordinateur, barre basse sur téléphone.
- **Interactions** : toucher une entrée ; flèches gauche et droite au clavier dans les onglets.
- **Données** : problèmes et cycles inhabituels → une pastille sur « Appareils » (cycles à regarder) et sur « Réglages » (problèmes, rouge si le plan est bloqué).
- **Conditions** : pastille absente à zéro. Tant que l'installation n'est pas prête, les premiers pas remplacent Planning et Bilan.
- **Ordinateur / téléphone** : sur téléphone, l'Assistant n'est pas dans la barre basse, mais dans un bandeau en haut de l'écran.
- **Exemple** : la pastille « 1 » sur Appareils mène au lave-vaisselle dont le dernier cycle a été anormalement long.
- **Limites** : les panneaux ouverts (heure, demande) n'ont pas d'adresse propre. Les écrans, eux, en ont une.
- **État** : stable, retouché (ordre du menu sur téléphone).
- **Vidéos** : P1 C3 T2 · *Preuve* : `next/NextApp.tsx`, `next/routes.ts`

<a id="f-02"></a>
### F-02 · Données à jour / Data up to date

- **Description** : dit en un mot si les chiffres sont fiables. Le menu donne quatre âges : « Mesures instantanées », « Mesures historiques », « Prévisions météo », « Planning calculé » / « Live measurements », « Past measurements », « Weather forecast », « Plan computed ».
- **Intérêt** : savoir si l'on peut se fier à l'écran, et relancer soi-même.
- **Emplacement** : en haut de tous les écrans.
- **Interactions** : « Rafraîchir les données » / « Refresh the data » relit les mesures sans changer le plan. « Recalculer le planning » / « Recompute the plan » calcule un nouveau plan.
- **Données** : âge des mesures, de la météo et du plan → un seul message, le plus grave d'abord (« Home Assistant déconnecté », « Planning en retard »…).
- **Conditions** : toujours présent. Retard signalé au bout de 15 min pour l'instantané, 2 h pour la météo et le plan.
- **Exemple** : de retour de vacances, vérifier que tout est à jour avant de lancer une lessive.
- **Limites** : un changement de réglage ne relance pas toujours un calcul. Il est pris en compte au suivant, ou avec ce bouton.
- **État** : stable.
- **Vidéos** : P0 C2 T3 · *Preuve* : `next/Sync.tsx`, `srv:freshness.py`

<a id="f-03"></a>
### F-03 · Faire tourner / Run a device

- **Description** : demander un appareil, que le plan placera au meilleur moment.
- **Intérêt** : dire « j'ai une lessive à faire », et laisser WattSlot trouver l'heure.
- **Emplacement** : bouton du menu. S'ouvre dans le volet droit, ou en plein écran sur téléphone.
- **Interactions** : choisir l'appareil, puis « Dès que possible » (déjà choisi), « Ce jour-là » ou « Au plus tard » / « As soon as possible », « On that day », « By that day ». Les deux derniers montrent sept jours et « Autre » (calendrier). « Ajouter une heure limite » / « Add a time limit » est facultatif. **« Demander » / « Request » valide**, sans autre confirmation. **Trois touchers suffisent.** Le panneau reste ouvert ; un bandeau, avec « Voir » / « View », reste 10 s et n'annonce pas encore l'heure. Pour un appareil déjà demandé : « Ajouter un cycle » / « Add a cycle », ou modifier la demande en attente.
- **Données** : cycles habituels de l'appareil, demandes en cours → une demande enregistrée, suivie aussitôt d'un calcul.
- **Conditions** : l'appareil doit être planifiable et avoir au moins 3 cycles mesurés sur 30 jours.
- **Ordinateur / téléphone** : appareils sur deux colonnes sur téléphone.
- **Exemple** : demander le lave-vaisselle le soir, « Au plus tard » demain, fini avant 19 h. Le plan compare ce soir, la nuit et le soleil de demain.
- **Limites** : l'heure limite est souple. Si aucun créneau ne la respecte, le cycle est placé quand même, avec un avertissement.
- **État** : stable, retouché (choix de l'appareil d'un toucher).
- **Vidéos** : P3 C3 T3 · *Preuve* : `next/RunPanel.tsx`, `srv:user_requests.py`

<a id="f-04"></a>
### F-04 · Volet Assistant

Voir [F-60](#f-60). Il s'ouvre depuis tous les écrans et sait lequel vous regardez.

<a id="f-05"></a>
### F-05 · Protection des modifications

- **Description** : avant de quitter un formulaire modifié, WattSlot demande « Rester », « Quitter sans enregistrer » ou « Enregistrer » / « Stay », « Leave without saving », « Save ».
- **Intérêt** : ne jamais perdre un réglage par mégarde.
- **Emplacement** : tous les formulaires.
- **Interactions** : s'applique au menu, aux liens et au retour du navigateur.
- **Données** : formulaire en cours → aucune.
- **Conditions** : une modification non enregistrée.
- **Exemple** : changer un prix, puis toucher « Bilan » par erreur.
- **Limites** : à la fermeture de la page, c'est l'avertissement du navigateur qui s'affiche.
- **État** : stable.
- **Vidéos** : P0 C0 T1 · *Preuve* : `next/leave.tsx`

<a id="f-06"></a>
### F-06 · Quoi de neuf ? / What's new

- **Description** : une fenêtre résume une nouvelle version à la première ouverture. La page « Nouveautés » garde l'historique.
- **Intérêt** : découvrir les nouveautés sans lire un journal technique.
- **Emplacement** : fenêtre, puis Réglages › Aide et soutien › Nouveautés.
- **Interactions** : fermer, ou « Voir toutes les nouveautés » / « See everything that's new ».
- **Données** : textes embarqués → version vue, notée dans le navigateur.
- **Conditions** : une fois par version et par navigateur. **La 1.1.1 n'ouvre pas de fenêtre** ; la 1.1.0 oui.
- **Exemple** : après la mise à jour en 1.1.0, un bouton mène à la nouvelle interface.
- **Limites** : le lien vers les notes détaillées demande Internet.
- **État** : stable.
- **Vidéos** : P0 C1 T1 · *Preuve* : `news/releases.ts`

<a id="f-07"></a>
### F-07 · Relecture automatique et comportements discrets

- **Description** : puissances relues toutes les 10 s, le reste chaque minute. Page cachée : plus aucune demande, puis relecture au retour. Pendant une panne, la dernière réponse reste affichée et dit son âge.
- **Intérêt** : un écran mural ou un téléphone reste juste sans geste.
- **Emplacement** : partout.
- **Interactions** : aucune.
- **Données** : mesures de Home Assistant → affichage à jour.
- **Conditions** : aucune.
- **Exemple** : la bouilloire démarre, la puissance de la maison monte en quelques secondes, si le capteur suit.
- **Limites** : la fraîcheur dépend du rythme d'envoi des capteurs. Un capteur qui parle une fois par minute change une fois par minute.
- **État** : stable.
- **Vidéos** : P1 C1 T1 · *Preuve* : `next/instant.ts`, `next/data.ts`

## 2.2 Planning › Maintenant / Schedule › Now

<a id="f-10"></a>
### F-10 · Météo du moment et coût du jour

- **Description** : temps et température au dernier relevé ; coût « Prévus aujourd'hui » / « Expected today ».
- **Intérêt** : deux repères en un coup d'œil.
- **Emplacement** : haut de Maintenant.
- **Interactions** : toucher le coût ouvre Bilan › Jour. La météo n'est pas cliquable.
- **Données** : entité météo, mesures, prix → coût mesuré jusqu'ici, plus prévision du reste du jour.
- **Conditions** : la météo demande une entité choisie dans Réglages › Calcul. Sinon : « Météo non disponible » / « Weather not available ».
- **Exemple** : « 18 °C, éclaircies » et « 1,12 € » à 8 h.
- **Limites** : le coût est une estimation tant que la journée n'est pas finie.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T2 · *Preuve* : `next/Planning.tsx`

<a id="f-11"></a>
### F-11 · À venir / Coming up

- **Description** : ce qui reste à faire aujourd'hui et dans la nuit : appareils à lancer, filtration prévue, charge complète à décider, demandes « à placer » / « to place ».
- **Intérêt** : **la réponse à « que dois-je faire maintenant ? »**. C'est le cœur du produit.
- **Emplacement** : haut de Maintenant.
- **Interactions** : choisir un événement ; « C'est lancé » / « It's started » ; « Autre horaire » / « Another time » ; « Me le rappeler » / « Remind me » ; toucher la raison (« 100 % solaire », « heures creuses » / « 100% solar », « off-peak hours »).
- **Données** : plan du jour et de demain, état des appareils → prochaine action, son heure, sa raison.
- **Conditions** : ce qui tourne déjà n'y est pas. Le retard passe en premier : « À lancer dès maintenant, prévu à {heure} » / « Start now, planned at {time} ». « Me le rappeler » n'apparaît que si un appareil est réglé pour les notifications de lancement. Rien à faire : « Rien de prévu pour les prochaines heures » / « Nothing planned for the next few hours ».
- **Ordinateur / téléphone** : liste et détail côte à côte si l'encart fait 430 px au moins ; sinon une carte à la fois, à faire glisser, avec flèches et « 1 / 3 ».
- **Exemple** : « Lave-linge, à lancer à 11 h 15, 100 % solaire ».
- **Limites** : le plan peut bouger d'une heure à l'autre. Une heure annoncée n'est changée que si le gain est net ([M-03](#m-03)).
- **État** : stable, retouché.
- **Vidéos** : P3 C3 T3 · *Preuve* : `next/UpNext.tsx`, `next/upcoming.ts`

<a id="f-12"></a>
### F-12 · C'est lancé / It's started

- **Description** : confirme que vous avez démarré l'appareil. Un message reste 10 s : « Départ confirmé : {appareil} » / « Start confirmed: {device} », avec « Annuler » / « Undo ».
- **Intérêt** : tout le foyer sait où l'on en est, et les rappels cessent.
- **Emplacement** : À venir, demandes, cycle touché sur la frise.
- **Interactions** : un toucher. Pour revenir en arrière : « Annuler » dans le message, puis « Annuler le départ » / « Undo the start » en touchant le cycle.
- **Données** : votre geste → état « départ confirmé », puis « en marche » dès que les mesures le montrent.
- **Conditions** : si l'appareil précédent n'a pas fini, WattSlot demande : « Oui, c'est lancé » / « Non ». Double clic ignoré.
- **Exemple** : vous lancez le lave-linge à 11 h 20 ; votre conjoint voit « départ confirmé » sur son téléphone.
- **Limites** : ne démarre rien. L'annulation n'est plus possible une fois l'appareil vu en marche. États et délais : [2.3 bis](#23-bis-la-vie-dune-demande).
- **État** : stable, retouché.
- **Vidéos** : P3 C3 T3 · *Preuve* : `plan/StartNotice.tsx`, `srv:planning/declared.py`

<a id="f-13"></a>
### F-13 · Autre horaire / Another time

- **Description** : jusqu'à trois autres départs, chacun avec ce qu'il change au coût, ou une heure de votre choix.
- **Intérêt** : garder la main en connaissant le prix de son choix.
- **Emplacement** : À venir, demandes, « Pourquoi ce plan ? » (« Changer l'heure » / « Change the time »).
- **Interactions** : choisir un départ ; « Revenir au choix du calcul » / « Back to the calculation's choice ».
- **Données** : plan, prix, prévision → écart de coût et d'achat ; puis un nouveau calcul autour de votre choix.
- **Conditions** : propositions pour aujourd'hui et demain ; heure libre jusqu'à six jours plus loin. Jamais avant la fin de l'appareil suivi.
- **Exemple** : « 13 h : environ 0,08 € de plus ». Vous préférez être à la maison, vous choisissez 13 h.
- **Limites** : une heure pleine seulement pour le choix libre.
- **État** : stable, retouché.
- **Vidéos** : P3 C3 T3 · *Preuve* : `plan/OtherStarts.tsx`, `srv:planning/explain.py`, `srv:planning/choices.py`

<a id="f-14"></a>
### F-14 · Me le rappeler / Remind me

- **Description** : une notification au début du créneau.
- **Intérêt** : ne pas avoir à retenir l'heure.
- **Emplacement** : carte de l'appareil dans À venir.
- **Interactions** : un toucher ; le bouton devient « Rappel prévu » / « Reminder set ».
- **Données** : plan → un message sur le téléphone, par Home Assistant.
- **Conditions** : un appareil de notification réglé.
- **Exemple** : rappel réglé à 9 h pour 11 h 15 ; si le plan passe à 12 h, le rappel suit.
- **Limites** : demande l'application compagnon de Home Assistant, un autre service de notification ou un script.
- **État** : stable.
- **Vidéos** : P2 C2 T3 · *Preuve* : `srv:reminders.py`

<a id="f-15"></a>
### F-15 · La maison en ce moment / The home right now

- **Description** : une maison illustrée, avec ou sans panneaux, et quatre mesures : « Soleil », « Maison », « Batterie », « Réseau » / « Sun », « Home », « Battery », « Grid ».
- **Intérêt** : voir d'où vient l'électricité à cet instant. **L'image la plus parlante de l'application.**
- **Emplacement** : centre de Maintenant.
- **Interactions** : toucher une mesure ouvre sa fiche ([F-34](#f-34)).
- **Données** : derniers relevés de Home Assistant → puissances, sens (« achetés », « envoyés », « charge », « fournit » / « bought », « sent », « charging », « supplying »), âge du relevé.
- **Conditions** : ce qui n'est pas installé est grisé. « ≈ » signale une moyenne sur 15 min au plus, faute de capteur de puissance. Des mesures contradictoires sont dites « mesures non concordantes » / « measurements do not agree ».
- **Ordinateur / téléphone** : mesures autour de la maison, ou réparties au-dessus et en dessous de l'image.
- **Exemple** : midi, le soleil produit 3,2 kW, la maison en prend 0,6, la batterie se charge.
- **Limites** : pas d'animation de flux entre les éléments ; à ne pas suggérer comme une fonction de l'application.
- **État** : stable, retouché.
- **Vidéos** : P3 C3 T2 · *Preuve* : `next/Planning.tsx`, `next/instant.ts`, `next/installation.ts`

<a id="f-16"></a>
### F-16 · En cours / Running now

- **Description** : ce qui tourne ou vient de s'arrêter, avec l'heure de fin estimée et un anneau de progression.
- **Intérêt** : savoir quand vider la machine.
- **Emplacement** : sous la maison, dans Maintenant.
- **Interactions** : toucher ouvre la fiche. Au-delà de trois appareils, « {n} de plus » ouvre Journée.
- **Données** : puissance de l'appareil et cycles habituels → heure de fin, dépassement (« de plus que prévu »).
- **Conditions** : absent si rien ne tourne. Une pause de 5 min au plus compte comme en marche.
- **Ordinateur / téléphone** : anneau masqué entre 900 et 1180 px.
- **Exemple** : « Lave-linge, fin 13 h 30 ».
- **Limites** : l'estimation suit les cycles habituels, pas le programme choisi.
- **État** : stable, retouché.
- **Vidéos** : P2 C2 T2 · *Preuve* : `next/Planning.tsx`

<a id="f-17"></a>
### F-17 · Le fil de la journée / The day as it unfolds

- **Description** : trois étages alignés sur les mêmes 24 heures : le temps, les courbes (soleil, maison, batterie), une ligne par appareil.
- **Intérêt** : **voir d'un regard que les appareils se placent sous la courbe du soleil.** Meilleure image pédagogique de l'application.
- **Emplacement** : volet droit de Maintenant et de Journée ; sous la maison sur téléphone.
- **Interactions** : survoler ou glisser le doigt pour lire une heure ; toucher une heure pour son détail ; toucher un cycle pour agir ; toucher un nom de courbe pour la masquer ; flèches au clavier.
- **Données** : mesures, prévisions, plan → trait plein mesuré, pointillé prévu, heures creuses grisées, trait de l'heure courante.
- **Conditions** : la météo demande une entité. Les heures creuses ne sont pas grisées avec un prix unique.
- **Ordinateur / téléphone** : météo toutes les 3 h, ou toutes les 6 h quand la place manque.
- **Exemple** : le lave-linge à 11 h, le sèche-linge relié par un trait à 13 h 30, sous la bosse du soleil.
- **Limites** : une heure sans mesure reste vide, rien n'est inventé. Les courbes masquées reviennent à la visite suivante.
- **État** : stable, retouché (liaisons entre appareils, repos de la batterie, charge complète sur la ligne de la batterie).
- **Vidéos** : P3 C3 T3 · *Preuve* : `next/Timeline.tsx`, `next/Plot.tsx`, `next/Links.tsx`

**Alphabet visuel de la frise**, à respecter dans toute animation :

| Forme | Sens |
|---|---|
| Bloc plein | Mesuré |
| Bloc en pointillé | Prévu |
| Contour plein | Départ confirmé |
| Pointillé d'alerte | Heure passée, non lancé |
| Remplissage progressif | En marche |
| Hachures | Charge complète, proposée ou retenue |
| Trait fin | Batterie au repos |
| Trait entre deux lignes | Un appareil suit l'autre ; pointillé tant que le second n'est pas lancé |
| Couleurs différentes sur une filtration | Vitesses (trois couleurs au plus) |

<a id="f-18"></a>
### F-18 · Charge complète de la batterie / Full charge

- **Description** : quand le soleil ne suffit pas pour atteindre 100 % à l'échéance, WattSlot chiffre des options : ne pas décharger jusqu'à une heure donnée, ou charger un peu depuis le réseau la nuit. Attendre peut aussi être proposé.
- **Intérêt** : entretenir une batterie au lithium sans surcoût inutile.
- **Emplacement** : À venir, ligne de la batterie, Journée, Semaine.
- **Interactions** : **« Confirmer »** : l'option entre dans le plan du jour et des suivants, et un calcul part. **« Ignorer »** : ce type d'option est masqué ce jour-là, sans calcul ; il peut revenir un autre jour. **« Annuler »** : l'option est retirée, un calcul part. / « Confirm », « Dismiss », « Cancel ».
- **Données** : batterie simulée, prévision, prix → plage, énergie, coût, heure où la batterie serait pleine.
- **Conditions** : batterie, visée régulière active (**par défaut, tous les 7 jours**), et aucun jour prévu à 99,5 % avant l'échéance. **Le plus souvent, rien n'est proposé.** Deux options au plus dans À venir, trois dans Semaine. L'option réseau doit être autorisée, et demande des heures libres avant la plage active de la batterie. « Attendre » n'est proposé qu'avec une autre option.
- **Exemple** : « Sans décharge, 6 h à 13 h, environ 0,40 € de plus, pleine vers 15 h ».
- **Limites** : sans script, **c'est à vous de régler la batterie** dans son application ; « Confirmer » note seulement que c'est fait. Une seule option retenue à la fois. Si rien ne suffit, l'écran le dit.
- **État** : stable ; l'application par script est expérimentale.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/UpNext.tsx`, `plan/fullCharge.tsx`, `srv:planning/full_charge.py`

## 2.3 Planning › Journée / Schedule › Day

<a id="f-20"></a>
### F-20 · Une journée, passée ou à venir

- **Description** : la frise complète d'un côté, « Bilan de la journée » / « Report of the day » de l'autre, ou « Prévision de la journée » / « Forecast for the day » pour un jour futur.
- **Intérêt** : relire hier, préparer demain.
- **Emplacement** : Planning › Journée.
- **Interactions** : flèches, calendrier ; onglets « Coût », « Consommation », « Appareils », « Prévu », « Demandes » / « Cost », « Consumption », « Devices », « Forecast », « Requests ».
- **Données** : mesures et plan du jour → courbes et bilan.
- **Conditions** : du premier jour gardé jusqu'à six jours après aujourd'hui.
- **Ordinateur / téléphone** : sur téléphone, le bilan et les demandes s'ouvrent par deux liens sous la frise.
- **Exemple** : demain, « 30 % de soleil de plus qu'aujourd'hui » / « 30% more sun than today ».
- **Limites** : les vieux jours peuvent avoir des cycles reconstitués, à l'heure près.
- **État** : stable, retouché.
- **Vidéos** : P1 C3 T3 · *Preuve* : `next/Planning.tsx`

<a id="f-21"></a>
### F-21 · Production solaire favorable / Favourable solar production

- **Description** : « Production solaire favorable de 9 h à 15 h » : les heures où les panneaux devraient donner au moins la moitié du maximum du jour.
- **Intérêt** : un repère simple pour les gestes que WattSlot ne planifie pas (four, aspirateur).
- **Emplacement** : en-tête de Journée.
- **Interactions** : aucune.
- **Données** : prévision solaire → une plage horaire.
- **Conditions** : panneaux, et journée jugée ensoleillée ou mitigée.
- **Exemple** : décider de cuisiner à midi plutôt qu'à 19 h.
- **Limites** : relatif au jour affiché ; ne dit pas que le ciel est dégagé.
- **État** : en recette (la 1.1.0 dit « Plein soleil »).
- **Vidéos** : P1 C2 T2 · *Preuve* : `next/notices.tsx`

<a id="f-22"></a>
### F-22 · Pourquoi ce plan ? / Why this plan?

- **Description** : ce que vise le calcul, ce qu'il en attend, la raison de chaque horaire, les données utilisées et les points d'attention.
- **Intérêt** : **faire confiance parce qu'on comprend.** Aucune boîte noire.
- **Emplacement** : lien au-dessus de la frise de Journée.
- **Interactions** : « Changer l'heure » / « Change the time » ; confiance cliquable ; « Demander à l'assistant » / « Ask the assistant ».
- **Données** : plan et critères → phrases écrites par des règles, en six langues, sans modèle de langage.
- **Conditions** : gardé pour hier et aujourd'hui, et pour les jours à venir.
- **Exemple** : « 96 % de son énergie vient du surplus solaire. Démarre après la fin du lave-linge. »
- **Limites** : redondance reconnue avec « Ce que dit le plan » ; une version simplifiée est en préparation ([section 8](#8-fonctions-non-publiées-expérimentales-ou-prévues)).
- **État** : stable ; refonte en branche.
- **Vidéos** : P3 C3 T3 · *Preuve* : `next/WhyPanel.tsx`, `srv:planning/explain.py`

<a id="f-23"></a>
### F-23 · Détail de l'heure / Hour in detail

- **Description** : pour une heure, son prix, le temps, la consommation, le soleil, la batterie, le réseau et chaque appareil, mesurés et prévus.
- **Intérêt** : comprendre un pic ou un achat inattendu.
- **Emplacement** : toucher une heure sur une courbe ou sur l'onglet Coût.
- **Interactions** : flèches et liste des 24 heures.
- **Données** : mesures, prévision, prix → tableau de l'heure.
- **Conditions** : le jour a au moins une valeur.
- **Exemple** : 19 h : 1,8 kWh achetés à 0,25 €, four et chauffe-eau ensemble.
- **Limites** : précision à l'heure. L'heure en cours compare sur les mêmes minutes (« Prévu, même durée » / « Planned, same time »).
- **État** : stable, retouché.
- **Vidéos** : P0 C2 T3 · *Preuve* : `next/HourPanel.tsx`

<a id="f-24"></a>
### F-24 · Demandes du jour / Requests

- **Description** : tout ce qui a été demandé ce jour-là : ouvertes, « Reportées », « Terminées », « Annulées » / « Postponed », « Finished », « Cancelled ».
- **Intérêt** : un tableau de bord des tâches du foyer.
- **Emplacement** : onglet de Journée et de Bilan › Jour.
- **Interactions** : « C'est lancé », « Autre horaire », puis sous « … » : « C'est terminé », « Modifier la demande », « Reporter à demain », « Annuler la demande » / « It's finished », « Edit the request », « Postpone to tomorrow », « Cancel the request ».
- **Données** : demandes, plan, cycles mesurés → pour une demande terminée : heures réelles, durée, énergie, part solaire, coût, écart à l'heure annoncée.
- **Conditions** : jusqu'à sept jours en arrière. La pastille compte les demandes encore ouvertes.
- **Ordinateur / téléphone** : un lien à part sur téléphone.
- **Exemple** : « Lave-linge, terminé, de 11 h 18 à 13 h 32, 86 % solaire, 0,04 €. Parti à l'heure prévue. »
- **Limites** : la part solaire et le coût arrivent une fois l'heure close. « C'est terminé » ne s'annule pas. Un cycle qui passe minuit compte **en entier** le jour de son départ, alors que le bilan d'énergie s'arrête à minuit. États et délais : [2.3 bis](#23-bis-la-vie-dune-demande).
- **État** : en recette.
- **Vidéos** : P1 C3 T3 · *Preuve* : `next/DayRequests.tsx`, `next/DoneRequests.tsx`, `next/CycleActs.tsx`

<a id="f-25"></a>
### F-25 · Toucher un cycle pour agir

- **Description** : toucher un cycle sur la frise ouvre sa demande, avec les gestes possibles dans son état.
- **Intérêt** : agir là où l'on regarde.
- **Emplacement** : frise de Maintenant, de Journée et de Semaine.
- **Interactions** : les mêmes que F-24. La demande visée est cernée 3 s.
- **Données** : cycle touché → demande correspondante.
- **Conditions** : pour un cycle sans demande, « Reporter à demain » devient « Pas aujourd'hui » / « Not today ».
- **Exemple** : toucher le lave-vaisselle de 14 h et le reporter à demain.
- **Limites** : retirer la demande d'un appareil en marche ne l'arrête pas ; l'écran le dit.
- **État** : en recette.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/CyclePanel.tsx`, `next/CycleActs.tsx`

<a id="f-26"></a>
### F-26 · Avertissements du plan / Warnings for this day

- **Description** : ce que le plan n'a pas pu tenir, ou ce qui le rend moins sûr.
- **Intérêt** : être prévenu au lieu de découvrir.
- **Emplacement** : en-tête de Journée ; un résumé dans Semaine.
- **Interactions** : déplier « et {n} de plus » / « and {n} more » ; lien vers le réglage utile.
- **Données** : calcul → phrases : heure limite dépassée, contrainte souple non tenue, délai entre deux appareils dépassé, puissance souscrite dépassée, report avec coût, prévision interrompue, mesures écartées.
- **Conditions** : seulement s'il y a lieu.
- **Exemple** : « Sèche-linge démarre 3 h après la fin du lave-linge, au lieu de 2 h au plus ».
- **Limites** : ne s'affichent plus sous la maison dans Maintenant.
- **État** : stable, retouché.
- **Vidéos** : P0 C2 T2 · *Preuve* : `next/alerts.ts`, `srv:planning/locales/warnings/`

## 2.3 bis La vie d'une demande

C'est le parcours quotidien central. Libellés exacts ; accolades : partie variable.

| À l'écran | English | Ce qui le déclenche | Gestes possibles |
|---|---|---|---|
| « pas encore placé », ou « à placer » dans À venir | not placed yet, to place | Aucun créneau aujourd'hui | Modifier, terminer, annuler |
| « Prévu de {start} à {end} » | Planned from {start} to {end} | Un créneau est choisi | C'est lancé, Autre horaire ; sous « … » : C'est terminé, Modifier la demande, Reporter à demain, Annuler la demande |
| « En retard, prévu à {time} » | Late, planned at {time} | Dès la minute qui suit l'heure prévue | Les mêmes |
| Départ confirmé, pas encore détecté | start confirmed | « C'est lancé » | C'est terminé, Annuler le départ |
| « En marche, fin vers {time} » | Running, ends around {time} | La mesure montre l'appareil en marche | C'est terminé ; sous « … » : Retirer la demande |
| « vient de s'arrêter », ou « Ne consomme plus, fin à confirmer » | just stopped, or No longer drawing power, end to confirm | Plus de 5 min sans consommation | Les mêmes |
| « Terminé, de {start} à {end} » | Finished, from {start} to {end} | 30 min d'arrêt (20 pour un sèche-linge), ou « C'est terminé » | Ouvrir le cycle |
| « Aucun cycle mesuré » | No cycle measured | Déclarée terminée, sans trace dans les mesures | Ouvrir la fiche |
| « À replanifier à partir de demain » | To be planned again from tomorrow | « Reporter à demain » | Remettre aujourd'hui, annuler |
| « Annulée à {time} » | Cancelled at {time} | Annulée, ou retirée pendant la marche | Aucun |

**Cas à connaître**

- **Départ manqué, avec capteur de puissance** : passé 30 min sans activité, l'appareil est replacé **au calcul suivant**, pas à la 30e minute.
- **Départ manqué, sans capteur de puissance** : WattSlot suppose, au calcul suivant, que l'appareil est parti comme prévu. À dire dans les tutoriels.
- **Départ spontané** : il satisfait une demande déjà ouverte. Sans demande, il apparaît hors du plan, sans créer de demande. Un cycle commencé *avant* la demande ne compte pas pour elle.
- **Deux demandes du même appareil** : un cycle chacune, à la suite, nommées « #2 ».
- **Appareil précédent en retard** : le second est replacé après lui. Confirmer trop tôt fait poser la question.
- **Retirer la demande en marche** n'arrête pas l'appareil ; l'écran le rappelle.
- **« C'est terminé »** clôt la demande sans modifier les mesures. Si l'appareil consomme encore, un message le signale et il reste affiché en marche.
- **Échéance passée** : la demande est reprise aujourd'hui.
- **Conservation** : les demandes closes restent visibles 7 jours. Quand tout est fait, un résumé additionne la journée : « Plus rien à lancer » / « Nothing left to start ».

*Disponible* : onglet Demandes et gestes sur un cycle en 1.1.1 ; suivi des demandes, sous une autre forme, en 1.1.0. *Preuve* : `next/cycleStep.ts`, `next/CycleActs.tsx`, `srv:planning/journal.py`, `srv:planning/problem.py`, `srv:user_requests.py`

## 2.4 Planning › Semaine / Schedule › Week

<a id="f-28"></a>
### F-28 · La semaine à venir

- **Description** : jour par jour, le temps, le soleil attendu, les départs et le plus haut niveau de la batterie. Titre : « Plus de soleil samedi » / « Most sun Saturday ».
- **Intérêt** : choisir le jour des grosses lessives.
- **Emplacement** : Planning › Semaine.
- **Interactions** : trois vues, « Jours », « Courbes », « Tableau » / « Days », « Curves », « Table » ; toucher un jour ouvre son détail, puis « Ouvrir la journée » / « Open the day ».
- **Données** : plan sur sept jours → production, achats, surplus, batterie, départs.
- **Conditions** : un jour sans plan le dit. La vue Jours commence par hier.
- **Ordinateur / téléphone** : détail à côté, ou en plein écran.
- **Exemple** : samedi très ensoleillé : deux lessives et le lave-vaisselle.
- **Limites** : au-delà de deux ou trois jours, la prévision solaire est incertaine. Les jours sont calculés l'un après l'autre.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T2 · *Preuve* : `next/Planning.tsx`, `next/WeekMore.tsx`, `srv:planning/horizon.py`

## 2.5 Bilan / Report

<a id="f-40"></a>
### F-40 · Coût d'un jour, d'un mois, d'une année

- **Description** : le coût **calculé** de la période (pour aujourd'hui, estimé jusqu'à minuit par défaut), « au lieu de » / « instead of » celui de la même consommation, aux mêmes heures, sans soleil ni batterie, et l'écart en euros et en pourcentage.
- **Intérêt** : **estimer l'effet du solaire et de la batterie sur le coût de l'électricité.**
- **Emplacement** : Bilan › Jour, Mois, Année / Day, Month, Year.
- **Interactions** : flèches, calendrier, liste de périodes ; « Comment c'est calculé » / « How it is calculated ».
- **Données** : achats, ventes, prix de chaque heure, abonnement → coût, référence, économie ou surcoût.
- **Conditions** : la référence demande du soleil ou une batterie.
- **Ordinateur / téléphone** : un volet et un lien « Le détail » / « The detail » sur téléphone.
- **Exemple** : « 0,85 € au lieu de 3,10 € » (chiffres d'illustration, à remplacer par ceux de la démonstration).
- **Limites** : comparaison **calculée**, pas une facture. Elle mesure l'effet du soleil et de la batterie, **pas celui des conseils de WattSlot** : à ne pas présenter comme « l'économie faite grâce à WattSlot ».
- **État** : stable, retouché (règle unique pour les montants).
- **Vidéos** : P2 C3 T3 · *Preuve* : `next/Report.tsx`, `next/cost.ts`, `srv:house_history.py`

<a id="f-41"></a>
### F-41 · La maison à étages : d'où vient l'énergie

- **Description** : une maison dessinée dont chaque étage est une source : « Soleil en direct », « Batterie », « Heures creuses », « Heures pleines » / « Direct solar », « Battery », « Off-peak », « Peak ».
- **Intérêt** : comprendre sa journée sans lire un graphique.
- **Emplacement** : Bilan, volet gauche.
- **Interactions** : aucune.
- **Données** : mesures de chaque heure → kWh et part de chaque source ; en dessous, où est allée la production solaire.
- **Conditions** : des mesures sur la période.
- **Exemple** : comparer la répartition des sources entre deux saisons, une fois l'historique fictif étendu et les résultats vérifiés.
- **Limites** : un étage de moins de 4 % est agrandi pour rester visible ; les chiffres restent exacts. La répartition est calculée, seule la production est mesurée.
- **État** : stable.
- **Vidéos** : P2 C3 T2 · *Preuve* : `next/Report.tsx`, `next/model.ts`

<a id="f-42"></a>
### F-42 · Mesuré ou fin de journée estimée

- **Description** : pour aujourd'hui, compter seulement le mesuré, ou y ajouter la prévision jusqu'à minuit (« Fin de journée estimée » / « Estimated end of day », par défaut).
- **Intérêt** : distinguer un fait d'une estimation.
- **Emplacement** : Bilan › Jour, aujourd'hui.
- **Interactions** : un bouton à deux choix.
- **Données** : heures closes, prévision → deux totaux.
- **Conditions** : aujourd'hui seulement. Mois et année ne comptent que des mesures.
- **Exemple** : à midi, 0,30 € mesuré, 1,10 € attendu ce soir.
- **Limites** : sans effet sur les onglets Prévu et Demandes.
- **État** : stable, retouché.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/Report.tsx`

<a id="f-43"></a>
### F-43 · Consommation et autonomie

- **Description** : consommation, « Autonomie » / « Self-sufficiency » avec sa jauge, « Autoconsommation » / « Self-consumption », énergie achetée, envoyée, produite, et un graphique heure par heure, jour par jour ou mois par mois.
- **Intérêt** : suivre ses progrès d'une saison à l'autre.
- **Emplacement** : Bilan, onglet « Consommation ».
- **Interactions** : lire une colonne, masquer une série.
- **Données** : mesures → parts et totaux. L'achat est séparé entre la maison et la batterie.
- **Conditions** : heures sans mesure hachurées et absentes des totaux.
- **Exemple** : autonomie de 82 % en juin.
- **Limites** : l'autonomie ne compte que le soleil. L'énergie rendue par la batterie mais achetée au réseau n'est pas comptée, et une ligne le dit.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T3 · *Preuve* : `next/Report.tsx`

<a id="f-44"></a>
### F-44 · Coût heure par heure, jour par jour, mois par mois

- **Description** : colonnes de coût et tableau des achats par prix, « dont charge de la batterie » / « of which battery charging », revente et abonnement.
- **Intérêt** : repérer les heures ou les jours chers.
- **Emplacement** : Bilan, onglet « Coût ».
- **Interactions** : toucher une heure ouvre son détail ; toucher une ligne de la liste ouvre le jour ou le mois.
- **Données** : achats et prix → coût de chaque tranche.
- **Conditions** : une heure sans prix connu est comptée à part.
- **Exemple** : un jour rouge Tempo ressort dans le mois.
- **Limites** : le graphique du mois n'est pas cliquable, seule sa liste l'est.
- **État** : stable, retouché.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/Report.tsx`

<a id="f-45"></a>
### F-45 · Appareils et part non mesurée

- **Description** : énergie, coût et part solaire de chaque appareil, puis une ligne « Non mesuré » / « Not measured » : la maison moins les appareils suivis.
- **Intérêt** : savoir qui consomme quoi, et combien reste inexpliqué.
- **Emplacement** : Bilan et Journée, onglet « Appareils ».
- **Interactions** : toucher un appareil ouvre sa fiche.
- **Données** : compteurs de la maison et des appareils → classement décroissant et reste.
- **Conditions** : au moins un appareil mesuré.
- **Exemple** : le chauffe-eau pèse un tiers du mois ; un quart reste non mesuré.
- **Limites** : sur `main`, **une seule ligne**, sans graphique, catégorie ni cause. La répartition en quatre catégories est en branche ([section 8](#8-fonctions-non-publiées-expérimentales-ou-prévues)). La part solaire d'un appareil est celle de la maison à la même heure.
- **État** : stable, retouché (appareils derrière un autre comptés une seule fois).
- **Vidéos** : P1 C3 T3 · *Preuve* : `next/EnergyList.tsx`, `srv:house_history.py`

<a id="f-46"></a>
### F-46 · Prévision face aux mesures

- **Description** : première prévision du jour, mesures et écart, en tableau et heure par heure. « Confiance dans la prévision » / « Confidence in the forecast » avant, « Précision constatée » / « Observed accuracy » après.
- **Intérêt** : **WattSlot montre ses erreurs au lieu de les cacher.**
- **Emplacement** : onglet « Prévu » / « Forecast », pour un jour.
- **Interactions** : choisir soleil, maison, batterie ou réseau ; ouvrir l'explication.
- **Données** : première prévision, jamais réécrite, gardée 90 jours → confiance « Élevée », « Moyenne », « Faible » / « High », « Medium », « Low », puis précision « Bonne », « Moyenne », « Faible » / « Good », « Fair », « Poor ».
- **Conditions** : 6 h mesurées aujourd'hui, 20 h pour un jour passé.
- **Exemple** : ciel plus couvert que prévu : production −25 %.
- **Limites** : la pire grandeur décide du niveau. L'archive de 90 jours commence la **veille** de la mise à jour en 1.1.1, ou au premier calcul d'une installation neuve. Seuils : énergies à 10 % près « Bonne », à 20 % près « Moyenne » ; batterie à 5 et 12 points près.
- **État** : stable, retouché (conservation 90 jours en recette).
- **Vidéos** : P1 C3 T3 · *Preuve* : `next/Compare.tsx`, `srv:planning/forecast_accuracy.py`, `srv:planning/forecast_archive.py`

<a id="f-47"></a>
### F-47 · Pourquoi la prévision a différé / Why the forecast was off

- **Description** : quelques phrases, puis trois plages d'heures au plus par grandeur, avec ce qu'ont fait la batterie et les appareils.
- **Intérêt** : distinguer une mauvaise prévision de sa propre décision.
- **Emplacement** : fenêtre ouverte depuis « Précision constatée ».
- **Interactions** : ouvrir, lire, fermer.
- **Données** : archive, décisions, mesures → explications prouvées : cycle déplacé, demandé ou annulé, charge depuis le réseau, consommation qu'aucun appareil suivi n'explique.
- **Conditions** : une journée bien prévue le dit : « Une journée bien prévue » / « A well forecast day ».
- **Exemple** : « 18 h à 20 h : la maison a consommé plus. Le four était en marche. »
- **Limites** : aucune cause supposée. Le détail par appareil commence le lendemain de la mise à jour en 1.1.1 ; dès le premier jour sur une installation neuve.
- **État** : en recette.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/Gaps.tsx`, `srv:planning/forecast_gaps.py`

<a id="f-48"></a>
### F-48 · Comparaisons et CO₂

- **Description** : « 0,20 € de moins qu'hier » / « less than yesterday », ou que le mois précédent. « CO₂ des achats » / « CO₂ from purchases » si un capteur d'intensité est choisi.
- **Intérêt** : situer une période ; suivre son empreinte.
- **Emplacement** : Bilan.
- **Interactions** : aucune.
- **Données** : deux périodes complètes ; intensité carbone → écart, masse de CO₂.
- **Conditions** : comparaison seulement si les deux périodes sont complètes ; jamais pour l'année ni le mois en cours.
- **Exemple** : novembre comparé à octobre.
- **Limites** : le CO₂ **évité** n'est pas affiché : ne pas l'annoncer.
- **État** : stable, retouché.
- **Vidéos** : P0 C1 T2 · *Preuve* : `next/Report.tsx`, `next/co2.ts`

<a id="f-49"></a>
### F-49 · Honnêteté des chiffres

- **Description** : « ≈ » moyenne, « ≥ » minimum, « < 0,01 € », « en partie » / « partly », hachures sans mesure, « {n} h sans mesure, absentes de ces totaux » / « left out of these totals ».
- **Intérêt** : ne jamais prendre une absence pour un zéro.
- **Emplacement** : partout.
- **Interactions** : icône ⓘ pour les définitions.
- **Données** : qualité des mesures → signes et phrases.
- **Conditions** : dès qu'une donnée manque ou est approchée.
- **Exemple** : une coupure de Home Assistant de 3 h apparaît hachurée et comptée.
- **Limites** : ne dit pas d'où vient la panne.
- **État** : stable, retouché.
- **Vidéos** : P0 C2 T2 · *Preuve* : `plan/format.ts`, `i18n/money.ts`

## 2.6 Appareils / Devices

<a id="f-30"></a>
### F-30 · Liste des appareils

- **Description** : « Pilotables » et « Suivis uniquement » / « Controllable » et « Monitored only », puis « Production et stockage » / « Production and storage ». Énergie d'aujourd'hui ou de 30 jours.
- **Intérêt** : l'état de tout l'équipement au même endroit.
- **Emplacement** : Appareils.
- **Interactions** : période, recherche et tri (suivis uniquement) ; toucher ouvre la fiche ; « Ajouter un appareil » / « Add a device ».
- **Données** : plan et compteurs → état, puissance du moment, énergie, mini-frise de 24 h.
- **Conditions** : ce qui demande attention remonte en tête.
- **Ordinateur / téléphone** : jusqu'à deux colonnes de cartes sur ordinateur.
- **Exemple** : trouver les plus gros consommateurs des 30 derniers jours.
- **Limites** : pas de tri ni de recherche dans l'onglet Pilotables.
- **État** : stable, retouché.
- **Vidéos** : P1 C3 T2 · *Preuve* : `next/Devices.tsx`, `next/EnergyList.tsx`

<a id="f-31"></a>
### F-31 · Normal ? / Normal?

- **Description** : le dernier cycle tracé sur la bande de ses cycles habituels, avec durée, énergie et puissance à côté de « d'habitude » / « usually ».
- **Intérêt** : **repérer un appareil qui change de comportement** : filtre encrassé, résistance entartrée.
- **Emplacement** : fiche d'un appareil, premier onglet.
- **Interactions** : si le cycle est inhabituel : « C'est normal », « C'est un défaut », « Je ne sais pas » / « It is normal », « It is a fault », « I don't know », avec une raison gardée au carnet.
- **Données** : cycles des 90 jours précédents (5 au moins) → signalement si la puissance s'écarte de 25 %, ou si la durée dépasse 1,5 fois l'habitude avec au moins 45 min de plus.
- **Conditions** : appareil à cycles. Pastille pendant 7 jours.
- **Exemple** : le lave-vaisselle dure 3 h 20 au lieu de 2 h 05.
- **Limites** : un signal, pas un diagnostic. Un programme différent peut suffire à l'expliquer.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T3 · *Preuve* : `next/DeviceFile.tsx`, `srv:house_history.py`

<a id="f-32"></a>
### F-32 · Cycles et Mois / Cycles and Month

- **Description** : chaque cycle avec sa courbe, ceux d'un même jour comparés, un histogramme des durées ; puis énergie, coût et nombre de cycles par jour et par mois.
- **Intérêt** : savoir combien coûte vraiment une lessive.
- **Emplacement** : fiche, onglets « Cycles » et « Mois ».
- **Interactions** : précédent, suivant, toucher une barre.
- **Données** : puissance et compteur de l'appareil → cycles « détaillés » ou « reconstitués » / « Detailed », « Rebuilt ».
- **Conditions** : un cycle qui vient de finir attend d'être confirmé avant d'être analysé.
- **Exemple** : quatorze lessives en novembre.
- **Limites** : cycle reconstitué : heures approchées, pas de courbe. Douze mois au plus dans la fiche.
- **État** : stable, retouché.
- **Vidéos** : P1 C2 T3 · *Preuve* : `next/DeviceFile.tsx`, `srv:cycle_history.py`

<a id="f-33"></a>
### F-33 · Carnet / Log

- **Description** : notes datées : « Note », « Entretien », « Défaut » / « Note », « Maintenance », « Fault ».
- **Intérêt** : se rappeler la date du dernier détartrage.
- **Emplacement** : fiche, onglet « Carnet ».
- **Interactions** : ajouter, supprimer.
- **Données** : votre texte (500 caractères) → note gardée.
- **Conditions** : aucune.
- **Exemple** : « Détartrage, 12 mars », puis un cycle qui redevient normal.
- **Limites** : **les notes ne servent pas au calcul.** Ni modification, ni confirmation de suppression.
- **État** : stable.
- **Vidéos** : P0 C1 T2 · *Preuve* : `next/DeviceFile.tsx`

<a id="f-34"></a>
### F-34 · Fiches Soleil, Maison, Batterie, Réseau

- **Description** : pour chaque source, la courbe du jour, « Produit jusqu'ici », « Attendu sur la journée », « Première prévision » / « Produced so far », « Expected over the day », « First forecast », puis le mois.
- **Intérêt** : zoomer sur une source.
- **Emplacement** : toucher une mesure de Maintenant ou une ligne de « Production et stockage ».
- **Interactions** : onglets Aujourd'hui, Mois, et Batteries ou Installations s'il y en a plusieurs.
- **Données** : mesures et prévision → chiffres du jour et du mois ; dernière charge complète pour la batterie.
- **Conditions** : source installée.
- **Exemple** : la batterie partira à 34 % à minuit.
- **Limites** : avec plusieurs batteries, chacune n'a que son niveau mesuré, la prévision est commune.
- **État** : stable, retouché.
- **Vidéos** : P1 C2 T2 · *Preuve* : `next/PanelView.tsx`

<a id="f-35"></a>
### F-35 · Appareils branchés derrière un autre

- **Description** : un ordinateur derrière un onduleur est rangé dessous et ne compte qu'une fois. La fiche de l'appareil amont donne la « Consommation non détaillée » / « Consumption not broken down ».
- **Intérêt** : des totaux justes, sans double compte.
- **Emplacement** : Appareils, Bilan, fiche.
- **Interactions** : afficher plus ou moins d'appareils liés.
- **Données** : lien « appareil en amont » du tableau Énergie → hiérarchie et reste.
- **Conditions** : lien déclaré dans Home Assistant ; rien à régler dans WattSlot.
- **Exemple** : une prise « Bureau » dont dépendent l'écran et l'ordinateur.
- **Limites** : le lien actuel s'applique aussi au passé. Une incohérence est signalée, jamais corrigée.
- **État** : en recette.
- **Vidéos** : P0 C1 T2 · *Preuve* : `srv:upstream.py`, `next/upstream.ts`

<a id="f-36"></a>
### F-36 · Compteur inchangé / Unchanged since

- **Description** : « inchangé depuis le {date} » : un compteur qui avançait presque chaque jour ne bouge plus depuis 14 jours.
- **Intérêt** : découvrir un capteur figé avant de perdre des mois de mesures.
- **Emplacement** : liste et fiche.
- **Interactions** : aucune, sinon vérifier le capteur dans Home Assistant.
- **Données** : compteur → consommation dite inconnue, pas nulle.
- **Conditions** : au moins 27 jours actifs sur 30 auparavant. Jamais pour un appareil planifié.
- **Exemple** : une prise connectée remplacée, dont le compteur est resté sur l'ancienne.
- **Limites** : un appareil simplement débranché donne le même signe.
- **État** : en recette.
- **Vidéos** : P0 C1 T1 · *Preuve* : `srv:house_history.py`

<a id="f-37"></a>
### F-37 · Puissance du jour et vitesses de filtration

- **Description** : pour un appareil sans cycle, sa puissance au fil du jour, une couleur par vitesse.
- **Intérêt** : vérifier que la piscine tourne bien aux bonnes heures.
- **Emplacement** : fiche, onglet « Aujourd'hui ».
- **Interactions** : lire un instant.
- **Données** : capteur de puissance → courbe par pas de 5 min.
- **Conditions** : appareil à durée de fonctionnement.
- **Exemple** : vitesse lente la nuit, rapide au soleil.
- **Limites** : trois couleurs au plus.
- **État** : en recette.
- **Vidéos** : P0 C1 T2 · *Preuve* : `next/DeviceFile.tsx`, `srv:day_power.py`

## 2.7 Réglages / Settings

<a id="f-50"></a>
### F-50 · Page des réglages

- **Description** : tous les réglages sur une page, en familles : « Électricité », « Installation », « Préférences », « Système », « Autres » / « Electricity », « Installation », « Preferences », « System », « Other ». Chaque ligne montre sa valeur actuelle.
- **Intérêt** : voir l'état de l'installation sans ouvrir de formulaire.
- **Emplacement** : Réglages.
- **Interactions** : « Chercher un réglage » / « Search for a setting » accepte aussi des mots absents des titres (« Tempo », « triphasé », « téléphone »). Toucher une ligne ouvre le formulaire.
- **Données** : configuration → résumé par ligne.
- **Conditions** : la page s'ouvre sur « État » / « Status » s'il y a un problème, sinon sur « Contrat » / « Contract ».
- **Ordinateur / téléphone** : liste et formulaire côte à côte ; sur téléphone, la liste puis le formulaire.
- **Exemple** : taper « Tempo » mène au contrat.
- **Limites** : les réglages rares sont repliés, avec la mention « modifié » / « changed » s'ils ne sont plus à leur valeur d'origine.
- **État** : stable, retouché.
- **Vidéos** : P0 C2 T3 · *Preuve* : `next/Settings.tsx`

<a id="f-51"></a>
### F-51 · Contrat d'électricité / Contract

- **Description** : quatre sortes de contrat : « Prix unique », « Heures creuses et pleines », « Jour annoncé (Tempo, EJP…) », « Prix dynamique » / « Single price », « Off-peak and peak hours », « Announced day (Tempo, EJP…) », « Dynamic price ».
- **Intérêt** : **WattSlot est utile même sans panneaux**, dès que le prix change dans la journée.
- **Emplacement** : Réglages › Contrat, onglets « Tarif », « Plages horaires », « Autres » / « Rate », « Time slots », « Other ».
- **Interactions** : saisir un prix ou le lire dans un capteur ; ajouter des plages à la minute, par jour et par mois ; « Proposer d'après le tableau Énergie » / « Suggest from the energy dashboard ».
- **Données** : votre contrat → prix de chaque heure, aperçu coloré des 7 prochains jours, abonnement, revente, puissance souscrite.
- **Conditions** : un jour annoncé demande un capteur qui donne la couleur (intégration RTE Tempo, par exemple). Un prix dynamique demande un capteur de prix avec les heures à venir.
- **Ordinateur / téléphone** : le prix d'une case de l'aperçu ne se lit qu'au survol, donc sur ordinateur.
- **Exemple** : heures creuses de 22 h à 6 h : **deux plages** à saisir, 22 h à 24 h et 0 h à 6 h.
- **Limites** : sans contrat, WattSlot suppose un prix unique de 0,25 par kWh. Les prix Tempo et EJP des modèles sont **indicatifs, à remplacer par les vôtres**. L'abonnement compte dans le bilan, pas dans le plan. Changer de devise ne convertit rien.
- **État** : stable.
- **Vidéos** : P2 C3 T3 · *Preuve* : `next/TariffForm.tsx`, `home/TariffEditor.tsx`, `srv:tariff.py`

**Les quatre contrats**

| Contrat | Ce que l'on saisit | Prix d'une heure | Si une donnée manque | Aperçu |
|---|---|---|---|---|
| Prix unique | Un prix, ou un capteur | Le même partout | Prix saisi | 7 jours |
| Heures creuses et pleines | Prix hors plages, puis plages par heure, jour, mois | Première plage qui convient ; une heure à cheval sur deux prix est pondérée à la minute | Prix saisi | 7 jours |
| Jour annoncé | Capteur du jour, capteur du lendemain facultatif, heure de début du jour, prix de chaque sorte de jour | Selon la couleur, puis les plages | Jour inconnu : première sorte de jour. Pour choisir le jour d'un report : moyenne des sortes | Une ligne par sorte de jour |
| Prix dynamique | Capteur avec les heures à venir, unité | Moyenne des quarts d'heure | Prix de repli saisi | 7 jours |

- Une plage ne passe pas minuit. Saisir une plage à la minute ne rend pas le calcul plus fin que l'heure.
- La revente suit la même règle : capteur, sinon prix saisi, 0 si rien n'est vendu.
- **Limite Tempo et EJP** : entre minuit et le début du jour annoncé (6 h pour Tempo), le bon prix est celui de la couleur de la veille. WattSlot ne la relit pas et prend la première sorte de jour (bleu). Après un jour blanc ou rouge, ces heures sont donc sous-évaluées : ne pas montrer un coût Tempo de nuit comme exact.

<a id="f-52"></a>
### F-52 · Priorité du calcul / Priority

- **Description** : « Le calcul vise » / « The planner aims for » : le coût le plus bas (par défaut), l'autonomie, l'autoconsommation, le moins de CO₂, ou un compromis aux poids libres.
- **Intérêt** : chacun ses raisons d'optimiser.
- **Emplacement** : Réglages › Priorité.
- **Interactions** : choisir un but ; pour le compromis, régler le poids du coût, de l'achat, du surplus, du CO₂ et du ménagement de la batterie.
- **Données** : but choisi → critère du calcul, repris dans « Pourquoi ce plan ? ».
- **Conditions** : le CO₂ demande un capteur d'intensité carbone du réseau.
- **Exemple** : passer de « coût » à « autonomie » peut déplacer une lessive des heures creuses vers le soleil.
- **Limites** : si le capteur de CO₂ ne donne pas de prévision, le plan est celui de l'autonomie ; l'écran le dit.
- **État** : stable.
- **Vidéos** : P1 C2 T3 · *Preuve* : `home/ObjectiveEditor.tsx`, `srv:objective_settings.py`

<a id="f-53"></a>
### F-53 · Raccordement / Grid connection

- **Description** : « Monophasé » ou « Triphasé » / « Single-phase », « Three-phase », et « Mon compteur additionne les trois phases » / « My meter sums the three phases ».
- **Intérêt** : des calculs justes quand la batterie n'alimente qu'une phase.
- **Emplacement** : Réglages › Raccordement ; phase de chaque appareil dans ses règles.
- **Interactions** : deux choix, puis « Branché sur » / « Connected to » par appareil, batterie et installation solaire.
- **Données** : phases et compteurs → plan et achats par phase.
- **Conditions** : le calcul par phase demande des mesures par phase ; sinon le plan porte sur le total et l'écran explique ce qui manque.
- **Exemple** : une batterie sur la phase 1, le chauffe-eau sur la phase 3.
- **Limites** : le guide dit le triphasé **expérimental** ; l'interface ne le dit pas.
- **État** : expérimental.
- **Vidéos** : P0 C1 T2 · *Preuve* : `home/SupplySheet.tsx`, `plan/PhasesCard.tsx`, `docs/fr/battery.md`

<a id="f-54"></a>
### F-54 · Panneaux et batteries / Your home

- **Description** : puissance crête, inclinaison, orientation des panneaux ; capacité, puissances, plancher « Ne jamais décharger en dessous de » / « Never discharge below », heures actives et charge complète des batteries.
- **Intérêt** : une prévision et une simulation qui ressemblent à votre installation.
- **Emplacement** : Réglages › Votre maison / Your home.
- **Interactions** : formulaires ; plancher plus haut sur certaines plages ; réglages propres à une batterie.
- **Données** : caractéristiques → prévision solaire de secours, simulation de la batterie.
- **Conditions** : lignes présentes selon l'équipement ; « Ajouter des panneaux », « Ajouter une batterie » / « Add panels », « Add a battery » sinon.
- **Exemple** : plancher de 30 % entre 17 h et 21 h, pour garder une réserve le soir.
- **Limites** : valeurs par défaut : plancher de 10 %, moitié de la capacité par heure, charge complète tous les 7 jours. **Ces réglages décrivent la batterie, ils ne la commandent pas.**
- **État** : stable ; script de batterie expérimental.
- **Vidéos** : P0 C2 T3 · *Preuve* : `home/PanelsEditor.tsx`, `home/BatteryEditor.tsx`, `srv:battery_settings.py`

<a id="f-55"></a>
### F-55 · Règles d'un appareil / Rules of a device

- **Description** : ce que WattSlot sait d'un appareil et ce qu'il doit respecter. Trois formes planifiables : « Cycle à démarrer », « Besoin d'énergie avant une échéance », « Durée de fonctionnement à placer » / « Cycle to start », « Energy needed by a deadline », « Runtime to schedule ».
- **Intérêt** : un plan qui tient compte de la vie de la maison.
- **Emplacement** : Réglages › Règles d'un appareil, ou depuis la fiche de l'appareil.
- **Interactions** : pris en compte ou non ; démarre après un autre, avec un délai maximal ; répétition (tous les N jours, jours de semaine, tâches de Home Assistant) ; report permis ; heures interdites, « pas avant », « terminé avant », strictes ou souples.
- **Données** : règles → contraintes du calcul.
- **Conditions** : selon le comportement. Une voiture ou un chauffe-eau peut être décrit par une énergie et une heure limite ; une filtration par des vitesses et des heures minimales par saison.
- **Exemple** : pas de lave-linge entre 22 h et 7 h ; le sèche-linge suit le lave-linge de 2 h au plus.
- **Limites** : report permis de 2 jours par défaut. Un besoin d'énergie doit tenir **dans une même journée** : « de 22 h à 7 h » n'est pas possible. L'appoint électrique du chauffe-eau est enregistré, mais **sans effet sur le calcul**.
- **État** : stable.
- **Vidéos** : P1 C3 T3 · *Preuve* : `home/DeviceSettings.tsx`, `home/ConstraintEditor.tsx`, `srv:time_constraints.py`, `srv:energy_need.py`

<a id="f-56"></a>
### F-56 · Ajouter un appareil / Add a device

- **Description** : WattSlot propose ce qu'il trouve dans le tableau Énergie de Home Assistant, avec un type reconnu d'après le nom.
- **Intérêt** : presque rien à saisir.
- **Emplacement** : Réglages › Ajouter un appareil, ou Appareils.
- **Interactions** : accepter une proposition, relire Home Assistant, ou décrire un appareil absent du tableau.
- **Données** : tableau Énergie → appareils, capteurs, liens.
- **Conditions** : l'appareil doit avoir une mesure d'énergie, idéalement aussi de puissance.
- **Exemple** : une prise nommée « Lave-vaisselle » est proposée comme lave-vaisselle.
- **Limites** : noms reconnus en français et en anglais seulement. Aucun type « voiture » n'est détecté.
- **État** : stable.
- **Vidéos** : P1 C2 T3 · *Preuve* : `home/AddDevice.tsx`, `srv:detection.py`

<a id="f-57"></a>
### F-57 · Calcul / Calculation

- **Description** : recalcul automatique, relecture des mesures, entité météo, prévision solaire de repli, demandes par une liste de tâches, durée de l'historique, capteurs publiés.
- **Intérêt** : accorder WattSlot au reste de Home Assistant.
- **Emplacement** : Réglages › Calcul.
- **Interactions** : interrupteurs et listes.
- **Données** : « Demandes par une liste de tâches » / « Requests from a to-do list » : une tâche « Lave-linge » dans Home Assistant devient une demande. Historique par heure : de 3 mois à 10 ans, ou sans limite (15 mois par défaut).
- **Conditions** : Home Assistant connecté.
- **Exemple** : dire « ajoute lave-linge à ma liste » à l'assistant vocal de Home Assistant crée une demande.
- **Limites** : les capteurs publiés vers Home Assistant (« Publier le plan du jour », « Publier la prévision de consommation de la maison » / « Publish today's plan », « Publish the home consumption forecast ») sont **expérimentaux** et désactivés par défaut.
- **État** : stable, sauf capteurs publiés.
- **Vidéos** : P0 C2 T3 · *Preuve* : `settings/SettingsScreen.tsx`, `srv:planning/assemble.py`, `srv:published_sensors.py`

**Les cinq capteurs expérimentaux**, à montrer seulement dans un contenu avancé :

| Capteur | Contenu |
|---|---|
| `sensor.wattslot_home_consumption_forecast_remaining_today` | Consommation prévue jusqu'à minuit, en kWh |
| `sensor.wattslot_home_consumption_forecast_today` et `…_tomorrow` | Aujourd'hui : consommation mesurée, puis prévue. Demain : prévue |
| `sensor.wattslot_next_action` | Prochain cycle, avec début, fin et raison |
| `sensor.wattslot_plan_today` | Nombre de cycles à lancer, liste, achat et coût |

Mis à jour après chaque calcul planifié, tous les quarts d'heure et à la reconnexion. Les deux capteurs du plan le sont aussi après « C'est lancé » et « Annuler le départ ». `unavailable` sans plan du jour. En mode Docker, l'écriture demande un compte administrateur de Home Assistant. La durée de l'historique se règle ici en autonome, et dans les options de l'application sous Home Assistant.

<a id="f-58"></a>
### F-58 · État, données et ressources / Status, Data

- **Description** : ce qui « bloque le plan », rend le « plan moins juste » ou est « à surveiller » / « Blocks the plan », « Less accurate plan », « To watch », avec le geste à faire ; valeurs de compteur corrigées ; mémoire, disque et trafic de WattSlot.
- **Intérêt** : dépanner seul.
- **Emplacement** : Réglages › État et Réglages › Données.
- **Interactions** : ouvrir le bon formulaire ; « Estimer », « Écarter », « Annuler la correction », « Analyser une période » / « Estimate », « Set aside », « Undo the correction », « Check a period » ; télécharger un rapport, montré avant d'être enregistré.
- **Données** : contrôles du serveur → problèmes classés, corrections, rapport anonymisé.
- **Conditions** : toujours présent.
- **Exemple** : un compteur saute de 300 kWh en une heure ; la valeur est corrigée, l'original reste intact. Sans problème : « Rien à signaler : tout fonctionne. » dans État, « Vos données sont saines » / « Your data is sound » dans Données.
- **Limites** : les corrections restent dans WattSlot ; Home Assistant n'est pas modifié.
- **État** : stable, retouché.
- **Vidéos** : P0 C2 T3 · *Preuve* : `diagnostic/DiagnosticScreen.tsx`, `srv:problems.py`, `srv:quality.py`

<a id="f-59"></a>
### F-59 · Affichage, sauvegarde, outils et aide

- **Description** : langue (six), devise, thème (« Automatique », « Ivoire », « Graphite », « Océan », « Prairie », « Crépuscule » / « Automatic », « Ivory », « Graphite », « Ocean », « Meadow », « Dusk »), ancienne interface ; export et import ; modèles, graphe et bibliothèque ; lexique, nouveautés, avis et soutien.
- **Intérêt** : adapter l'application, la sauvegarder, la comprendre.
- **Emplacement** : Réglages › Affichage, Sauvegarde, Outils avancés, Aide et soutien.
- **Interactions** : le thème et la langue changent aussitôt. Un modèle montre « ce qui changerait » avant d'être appliqué. Un import est vérifié avant de remplacer quoi que ce soit.
- **Données** : configuration → JSON, **seul format que l'on peut réimporter**, ou Turtle, pour l'ontologie. Ni mesures, ni clés, ni réglages de notification dedans.
- **Conditions** : le graphe devient une liste à 700 px de large ou moins.
- **Exemple** : passer d'Ivoire à Graphite à la nuit tombée : belle transition vidéo.
- **Limites** : la langue, le thème et l'interface sont propres au navigateur. La sauvegarde exporte la configuration ; l'historique suit les sauvegardes de Home Assistant.
- **État** : stable.
- **Vidéos** : P1 C2 T2 · *Preuve* : `settings/AppearanceSection.tsx`, `srv:backup.py`, `library/LibraryScreen.tsx`

## 2.8 Notifications

<a id="f-65"></a>
### F-65 · Huit messages au choix

- **Description** : des messages sur le téléphone, par Home Assistant, dans la langue choisie.
- **Intérêt** : profiter du plan sans ouvrir l'application.
- **Emplacement** : Réglages › Notifications.
- **Interactions** : activer chaque message, choisir un appareil commun ou propre, des « Heures de silence » / « Quiet hours », puis « Envoyer un essai » / « Send a test ».
- **Données** : plan, mesures → huit sortes de messages, dans le tableau ci-dessous.
- **Conditions** : application compagnon de Home Assistant, autre service de notification, ou script (une enceinte, par exemple).
- **Exemple** : « Lancez le lave-linge à 14 h », 15 min avant.
- **Limites** : pendant les heures de silence, un message est **sauté, pas différé**. La recommandation part au premier calcul automatique **après** l'heure choisie, pas à l'heure pile. Un rappel déjà envoyé pour un départ n'est pas envoyé en double à la même heure. Un message n'a pas de bouton pour confirmer.
- **État** : stable.
- **Vidéos** : P2 C3 T3 · *Preuve* : `settings/NotificationSettings.tsx`, `srv:notifications.py`, `srv:notification_events.py`

| Message | English | Quand |
|---|---|---|
| Recommandation du jour | Today's recommendation | À chaque calcul, **quand le plan change** (par défaut), ou une fois par jour ; en option, plan de demain à partir de 21 h la veille |
| « Lancez X à 14h00 » | “Start X at 14:00” | De 0 à 120 min avant le départ (15 par défaut), avec rappels possibles |
| Écart au plan | Off plan | Appareil 30 min en retard, ou soleil à plus de 25 % du prévu |
| Batterie pleine avant midi | Battery full before noon | Quand la prévision le montre |
| Prévision de demain en baisse | Tomorrow's forecast drops | Baisse de 30 % ou plus (le guide dit « plus de 30 % ») depuis la plus haute prévision déjà vue pour ce jour |
| Planning de la semaine | This week's plan | Dimanche à partir de 18 h, réglable |
| Charge complète de la batterie | Battery full charge | La veille à partir de 18 h, s'il faut décider |
| Alertes des ressources | Resource alerts | Disque, sauvegarde, mémoire, ou calcul de plus de 10 min ; **seule active par défaut**, si un appareil est choisi |

## 2.9 Assistant

<a id="f-60"></a>
### F-60 · Volet Assistant / WattSlot assistant

- **Description** : poser une question en langage courant sur l'écran affiché. « L'assistant lit WattSlot et répond. Il ne change aucun réglage et ne lance rien. »
- **Intérêt** : obtenir une réponse sans chercher le bon écran.
- **Emplacement** : bouton « Assistant », sur tous les écrans.
- **Interactions** : trois questions de départ propres à l'écran ; jusqu'à trois questions suivantes ; complétion de la phrase (touche Tab ou « Compléter » / « Complete ») ; « Reposer la question » / « Ask again » ; « Arrêter la réponse » / « Stop the answer » ; retirer le contexte.
- **Données** : question, écran, jour et appareil affichés, chiffres de WattSlot → réponse écrite.
- **Conditions** : **un moteur choisi est nécessaire pour toute question**, même chiffrée : un agent de Home Assistant, ou un modèle d'Open WebUI (« Qui répond » / « Who answers », choix propre au navigateur). Il n'est jamais remplacé en silence. En autonome, les agents de Home Assistant sont désactivés par défaut.
- **Ordinateur / téléphone** : volet à droite, plein écran possible sur ordinateur ; tout l'écran sur téléphone.
- **Exemple** : sur la fiche du lave-linge : « Combien a-t-il consommé ce mois-ci ? »
- **Limites** : les conversations restent dans ce navigateur (30 au plus). Le texte d'un modèle n'est pas garanti. **Un agent de Home Assistant garde ses propres droits de commande** ; WattSlot le dit sous le choix du moteur. « Arrêter la réponse » coupe Open WebUI ; Home Assistant peut finir de son côté. Changer l'« Assistant préféré » dans Réglages modifie bien Home Assistant.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T3 · *Preuve* : `next/assistant/AssistantPanel.tsx`, `srv:assistant/chat.py`

**Ce qui part, et vers qui**

| Question | Transmis |
|---|---|
| Entièrement calculée | **Rien**, ni à Home Assistant ni à Open WebUI |
| Mixte (« est-ce normal ? » avec des chiffres) | Les chiffres de WattSlot, la question, le contexte, vers le moteur choisi |
| Libre, agent de Home Assistant | La question et le contexte affiché |
| Libre, Open WebUI | La question, le contexte, la conversation, puis ce que le modèle lit avec les outils de lecture |

<a id="f-61"></a>
### F-61 · Chiffres de WattSlot / Figures from WattSlot

- **Description** : les questions chiffrées courantes (énergie, coût, nombre de cycles, durée moyenne, prix, puissances, plan du jour) reçoivent une réponse **calculée par WattSlot, sans modèle de langage**, signée « Chiffres de WattSlot ».
- **Intérêt** : **un chiffre calculé par WattSlot, pas rédigé par un modèle.** Il vaut ce que valent les mesures de la période.
- **Emplacement** : volet Assistant.
- **Interactions** : poser la question, puis « Et le mois dernier ? » / « And last month? ».
- **Données** : historique et plan → phrase et chiffre.
- **Conditions** : question reconnue, dans la langue de l'interface (six langues), et un moteur configuré, même s'il n'est pas sollicité : sans lui, le volet n'envoie rien.
- **Exemple** : « Combien de cycles du lave-linge ai-je effectués ce mois-ci ? »
- **Limites** : si la question n'est pas reconnue, elle va au modèle choisi.
- **État** : stable, retouché.
- **Vidéos** : P2 C3 T3 · *Preuve* : `srv:assistant/facts.py`, `srv:assistant/answer.py`

<a id="f-62"></a>
### F-62 · Voix et accès par un autre assistant (MCP)

- **Description** : WattSlot offre douze outils à un assistant compatible MCP, dont l'assistant vocal de Home Assistant : plan, semaine, explication d'un appareil, énergie, statistiques, tarif, problèmes…
- **Intérêt** : demander à voix haute « Quand lancer le lave-linge ? ».
- **Emplacement** : Réglages › Assistant.
- **Interactions** : ajouter l'intégration MCP dans Home Assistant, choisir l'agent, coller les consignes conseillées (six langues).
- **Données** : lecture seule, sauf `request_device` : déposer une demande, **après confirmation** sous 10 minutes.
- **Conditions** : Home Assistant avec l'intégration MCP et un agent de conversation.
- **Exemple** : « Fais tourner le lave-vaisselle avant demain soir. – Je dépose la demande ? – Oui. »
- **Limites** : la voix est celle de Home Assistant, WattSlot n'a ni micro ni synthèse. Une demande n'allume rien. Le volet de la nouvelle interface ne dépose pas de demande.
- **État** : stable.
- **Vidéos** : P1 C2 T3 · *Preuve* : `srv:assistant/tools.py`, `srv:assistant/server.py`, `docs/fr/assistant.md`

## 2.10 Installation et accès

<a id="f-70"></a>
### F-70 · Deux façons d'installer

- **Description** : application de Home Assistant (dépôt à ajouter, puis « Installer »), ou conteneur Docker sur une autre machine, port 8100.
- **Intérêt** : un clic pour la plupart, de la souplesse pour les autres.
- **Emplacement** : boutique d'applications de Home Assistant, puis barre latérale.
- **Interactions** : ajouter le dépôt, installer, démarrer, afficher dans la barre latérale.
- **Données** : aucune saisie de jeton en application ; connexion par Home Assistant ou par jeton en autonome.
- **Conditions** : Home Assistant OS ou Supervised pour l'application ; processeur amd64 ou aarch64 ; SSD conseillé.
- **Exemple** : un Raspberry Pi 5 avec SSD.
- **Limites** : l'accès autonome **n'a pas de mot de passe** : réseau local seulement. WattSlot n'est pas encore dans la boutique officielle.
- **État** : stable.
- **Vidéos** : P1 C2 T3 · *Preuve* : `docs/fr/installation.md`

<a id="f-71"></a>
### F-71 · Premiers pas / First steps

- **Description** : quatre écrans au plus : relier Home Assistant, vérifier ce qui a été trouvé, choisir le contrat, calculer le premier plan.
- **Intérêt** : **un premier plan en quelques minutes.** À chronométrer avant de l'annoncer.
- **Emplacement** : première ouverture.
- **Interactions** : « C'est bon, continuer » / « Looks good, continue » ; « Utiliser ce modèle » / « Use this template » ou « Je réglerai plus tard » / « I'll set it later » ; « Calculer mon premier plan » / « Calculate my first plan ». **Aucun prix ne se saisit ici** et il n'y a pas d'aperçu : on les règle ensuite dans Contrat. Le prix dynamique renvoie aux modèles.
- **Données** : tableau Énergie → équipements ; Home Assistant → historique repris en arrière-plan.
- **Conditions** : **pour un plan** : connexion, tableau Énergie, maison enregistrée, et une prévision solaire s'il y a des panneaux. Il manque quelque chose : « Encore une étape » / « One more step » remplace le bouton de calcul. **Pour voir un appareil dans À venir**, il faut en plus : 3 cycles mesurés sur 30 jours, et une demande ou une répétition. **Un premier plan peut donc être juste et vide.** Les textes « Premiers pas / First steps » sont éditoriaux ; l'écran affiche « Étape {step} sur {count} » / « Step {step} of {count} ».
- **Exemple** : « Voici ce que nous avons trouvé chez vous » / « Here is what we found in your home », avec les panneaux, la batterie, le lave-linge.
- **Limites** : la reprise de l'historique dure de quelques minutes à plus d'une heure ; le plan est utilisable pendant ce temps, mais moins juste. L'écran dit la batterie « Chargée au meilleur moment » : **ne pas reprendre ces mots**, WattSlot ne la charge pas.
- **État** : stable.
- **Vidéos** : P2 C3 T3 · *Preuve* : `start/Onboarding.tsx`, `srv:setup.py`

<a id="f-72"></a>
### F-72 · Mise à jour, retour arrière, retrait

- **Description** : mise à jour depuis Home Assistant, avec sauvegarde préalable ; retour à la version précédente par cette sauvegarde ; désinstallation.
- **Intérêt** : pouvoir revenir en arrière.
- **Emplacement** : page de l'application dans Home Assistant ; annonce dans Réglages › État.
- **Interactions** : celles de Home Assistant.
- **Données** : base de WattSlot → sauvegarde.
- **Conditions** : laisser cochée la sauvegarde proposée à la mise à jour.
- **Exemple** : sauvegarder, passer en 1.1.1, vérifier « Nouveautés ».
- **Limites** : Home Assistant n'a pas de bouton pour revenir en arrière. La restauration perd ce que WattSlot a enregistré depuis, sauf ce que Home Assistant garde encore. Désinstaller supprime aussi les données.
- **État** : stable.
- **Vidéos** : P0 C1 T3 · *Preuve* : `docs/fr/installation.md`, `nav/updates.ts`

---

# 3. Parcours utilisateurs

Chaque parcours peut devenir un chapitre ou un tutoriel. *Accroche* : le problème à poser à l'image. *Fin* : le plan qui prouve que c'est réussi.

| N° | Parcours | Fonctions | Prérequis |
|---|---|---|---|
| P-01 | Installer WattSlot | F-70 | Home Assistant, tableau Énergie |
| P-02 | Faire ses premiers pas | F-71, F-56 | P-01 |
| P-03 | Relier Home Assistant en mode autonome | F-70, F-57 | Docker, compte Home Assistant |
| P-04 | Déclarer ses sources et ses appareils | F-54, F-56, F-55 | P-02 |
| P-05 | Régler son contrat | F-51 | une facture sous la main |
| P-06 | Lire l'écran Maintenant | F-10 à F-18 | un plan calculé |
| P-07 | Suivre une recommandation du matin au soir | F-11 à F-14, F-16, F-24 | un appareil à cycles |
| P-08 | Demander un appareil et choisir son heure | F-03, F-13, F-25 | 3 cycles mesurés |
| P-09 | Comprendre un plan | F-22, F-26, F-46 | un plan calculé |
| P-10 | Préparer sa semaine | F-28, F-21 | un plan calculé |
| P-11 | Donner ses règles à la maison | F-55, F-52 | P-04 |
| P-12 | Lire ses bilans | F-40 à F-49 | quelques jours de mesures |
| P-13 | Chercher ce qui consomme sans être suivi | F-45, F-35 | quelques jours de mesures |
| P-14 | Surveiller un appareil | F-31 à F-33 | 5 cycles au moins |
| P-15 | Recevoir le plan sur son téléphone | F-65, F-14 | application compagnon |
| P-16 | Poser une question à l'assistant | F-60 à F-62 | un moteur configuré, même pour F-61 ; pour la voix, Assist et MCP |
| P-17 | Entretenir sa batterie | F-18, F-54 | une batterie |
| P-18 | Résoudre un problème | F-02, F-58 | aucun |
| P-19 | Personnaliser, sauvegarder, mettre à jour | F-59, F-72, F-06 | aucun |

## 3.1 De l'installation au premier plan (P-01 à P-05)

1. **Vérifier le tableau Énergie** dans Home Assistant : au moins le compteur, puis le solaire, la batterie et les appareils mesurés. *C'est l'étape que les débutants oublient : à montrer en premier.*
2. **Ajouter le dépôt**, installer, cocher « Afficher dans la barre latérale », démarrer. En autonome : lancer le conteneur, ouvrir le port 8100, « Se connecter avec Home Assistant ».
3. **« Voici ce que nous avons trouvé chez vous »** : vérifier les appareils proposés. Ajouter ceux qui manquent **ensuite**, dans Réglages › Ajouter un appareil.
4. **« Quel est votre contrat d'électricité ? »** : choisir un modèle. Les prix se remplacent **ensuite**, dans Réglages › Contrat, avec l'aperçu coloré.
5. **« Tout est prêt »** : « Calculer mon premier plan ».
6. **Laisser l'historique se reprendre.** Un appareil sans 3 cycles mesurés n'est pas encore plaçable : « À venir » peut rester vide. *Ne pas le cacher.*
7. **Si besoin, demander un premier appareil éligible** avec « Faire tourner », puis vérifier son placement.

*Accroche* : « Il est midi, il fait beau, et la machine tournera ce soir. » *Fin* : le premier plan, puis le premier appareil demandé dans « À venir ».

## 3.2 Une journée avec WattSlot (P-06 à P-08)

1. **8 h.** Ouvrir Maintenant : météo, coût prévu, « À venir » annonce le lave-linge.
2. **Regarder le fil de la journée** : le lave-linge et le sèche-linge sont sous la bosse du soleil.
3. **Demander en plus le lave-vaisselle** : « Faire tourner », « Au plus tard » demain, avant 19 h.
4. **L'heure ne convient pas** : « Autre horaire », comparer les horaires proposés et leur coût, puis choisir.
5. **Le téléphone prévient.** On lance la machine soi-même, puis « C'est lancé ».
6. **« En cours »** donne l'heure de fin ; le sèche-linge attend son tour.
7. **Le soir**, l'onglet Demandes dit ce qui a tourné, avec quel soleil et à quel coût.

*Accroche* : « Trois machines, un seul après-midi de soleil. Dans quel ordre ? » *Fin* : « Tout est terminé ».

## 3.3 Comprendre et préparer (P-09 à P-11)

1. Ouvrir Journée, puis « Pourquoi ce plan ? » : une raison par appareil.
2. Lire la confiance dans la prévision, puis les avertissements s'il y en a.
3. Passer à Semaine : repérer le jour le plus ensoleillé, ouvrir ce jour.
4. Ajouter une règle : pas de lave-linge la nuit ; le sèche-linge suit le lave-linge.
5. Changer la priorité de « coût » à « autonomie », recalculer, comparer les deux plans.

*Accroche* : « Pourquoi 11 h 15, et pas midi ? » *Fin* : la raison écrite, puis le plan qui respecte la nouvelle règle.

## 3.4 Mesurer (P-12 à P-14)

1. Bilan › Jour : le coût, « au lieu de », et la maison à étages.
2. Changer de mois, puis d'année : la part du soleil varie avec la saison. *Uniquement après extension de l'historique fictif et vérification des résultats.*
3. Onglet Appareils : le classement, puis la ligne « Non mesuré ».
4. Onglet Prévu : ce qui était prévu, ce qui s'est passé, puis « Pourquoi la prévision a différé ».
5. Ouvrir la fiche du lave-vaisselle : le dernier cycle sur la bande habituelle. Noter un entretien dans le Carnet.

*Accroche* : « Où part vraiment votre électricité ? » *Fin* : une cause trouvée, ou une part honnêtement laissée sans explication.

## 3.5 Être prévenu, demander (P-15, P-16)

1. Choisir le téléphone, activer « Lancez X à 14h00 », régler l'avance et les heures de silence, envoyer un essai.
2. Ouvrir l'Assistant sur la fiche d'un appareil : la question s'appuie sur ce qui est affiché.
3. Poser une question chiffrée, montrer « Chiffres de WattSlot », puis « Et le mois dernier ? ».
4. Poser une question libre, avec un modèle choisi dans les réglages.
5. En option : la même question à voix haute, par Home Assistant.

*Accroche* : « Et si votre maison savait répondre ? » *Fin* : une réponse chiffrée, vérifiable à l'écran.

## 3.6 Entretenir et dépanner (P-17 à P-19)

1. Une charge complète est proposée : lire les options et leur coût, confirmer, puis **régler la batterie dans son application**.
2. Une pastille rouge sur Réglages : ouvrir État, lire le problème, suivre le geste proposé.
3. Changer de thème et de langue, exporter la configuration, lire les nouveautés.

*Accroche* : « Un capteur s'est tu. Le plan est-il encore juste ? » *Fin* : dans Réglages › État, toucher « Vérifier à nouveau » / « Check again » ; le problème a disparu. S'il n'en reste aucun : « Rien à signaler : tout fonctionne. » / « Nothing to report: everything works. »

---

# 4. Mécanismes intelligents

Tous sont **opérationnels** dans `main`, sauf mention contraire. Aucun n'emploie de modèle de langage, sauf M-24. *À l'image* : une piste d'illustration, pas une fonction de l'application.

## 4.1 Décider

<a id="m-01"></a>
### M-01 · Le calcul du plan

- **Problème** : trois machines, un chauffe-eau, une batterie, des prix qui changent. À la main, impossible de comparer toutes les combinaisons.
- **Fonctionnement** : WattSlot décrit la journée comme un problème d'optimisation. Il décide **ensemble** l'heure de chaque appareil, au lieu de les placer l'un après l'autre.
- **Données** : soleil prévu, consommation habituelle, prix, cycles mesurés, batterie, règles.
- **Bénéfice** : deux appareils ne se disputent pas le même soleil sans raison.
- **À l'image** : des blocs qui cherchent leur place sous une courbe, puis s'arrêtent sur la meilleure combinaison trouvée.
- **Limites** : 30 s au plus **par résolution** ; un jour peut en demander plusieurs, le calcul complet est donc plus long. Limite atteinte : la meilleure solution trouvée est gardée ; aucune solution : le plan précédent reste. Pas d'une heure pour les énergies. *Preuve* : `srv:planning/engine.py`, `srv:planning/problem.py`

<a id="m-02"></a>
### M-02 · Sept jours à l'avance

- **Problème** : faut-il laver aujourd'hui, sous les nuages, ou samedi au soleil ?
- **Fonctionnement** : le plan couvre aujourd'hui et les six jours suivants. L'état de la batterie passe d'un jour au suivant. Un appareil peut être reporté de 2 jours par défaut. **WattSlot reste prudent** : il ne compte que 80 % du soleil prévu demain, 70 % ensuite, et un report doit nettement se justifier.
- **Données** : prévisions à sept jours, fréquence habituelle des appareils.
- **Bénéfice** : les gros usages glissent vers les bons jours, avec le coût du report affiché.
- **À l'image** : sept colonnes de soleil ; un panier de linge glisse de jeudi à samedi.
- **Limites** : jours calculés à la suite, pas en un seul bloc ; prévision moins sûre à mesure que l'on s'éloigne. *Preuve* : `srv:planning/horizon.py`

<a id="m-03"></a>
### M-03 · Un plan qui ne change pas d'avis pour rien

- **Problème** : un plan recalculé chaque heure pourrait déplacer sans cesse le lave-linge.
- **Fonctionnement** : une heure annoncée n'est changée que si le gain dépasse 10 % du coût moyen du cycle. Un départ prévu dans l'heure, ou dépassé de moins de 30 minutes, est tenu.
- **Données** : plan précédent, nouveau calcul.
- **Bénéfice** : on peut s'organiser autour de l'heure annoncée.
- **À l'image** : un nuage passe, la courbe bouge un peu, le bloc reste. Un gros nuage, et il se déplace.
- **Limites** : un changement de règle ou de demande peut toujours tout déplacer. *Preuve* : `srv:planning/engine.py`, `srv:planning/inputs.py`

<a id="m-04"></a>
### M-04 · Le recalcul continu

- **Problème** : la météo de 8 h n'est plus celle de midi.
- **Fonctionnement** : nouveau calcul chaque heure (minute 59 par défaut), à 0 h 01, sur demande, et après une demande, un autre horaire ou une charge confirmée. Après une coupure avec Home Assistant : nouvel essai à 1 min, puis à 5 min. L'ancien plan n'est remplacé que lorsque le nouveau est prêt.
- **Données** : dernières mesures, dernières prévisions.
- **Bénéfice** : le plan suit la journée réelle.
- **À l'image** : la frontière entre plein (mesuré) et pointillé (prévu) avance.
- **Limites** : ni un réglage modifié ni un appareil qui démarre ne lancent un calcul à eux seuls. *Preuve* : `srv:planning/scheduler.py`, `srv:planning/past.py`, `srv:planning/rollover.py`

<a id="m-05"></a>
### M-05 · Les dépendances entre appareils

- **Problème** : le sèche-linge ne peut pas partir avant la fin du lave-linge, et le linge ne doit pas attendre trop longtemps.
- **Fonctionnement** : « démarre après la fin de », avec un délai maximal. Les deux départs sont choisis ensemble.
- **Données** : règle, durées habituelles.
- **Bénéfice** : une lessive et son séchage dans la même fenêtre de soleil.
- **À l'image** : deux blocs reliés par un fil qui se tend, sans rompre.
- **Limites** : le délai maximal est souple ; s'il est dépassé, l'écran le dit. *Preuve* : `srv:planning/problem.py`

<a id="m-06"></a>
### M-06 · Les règles du foyer, strictes ou souples

- **Problème** : pas de machine la nuit, vaisselle propre avant 19 h.
- **Fonctionnement** : dans l'ordre : une règle stricte n'est jamais enfreinte, **même par une heure que vous choisissez** ; puis votre heure ; puis l'attente de l'appareil précédent ; enfin les règles souples, l'heure limite d'une demande et la puissance souscrite (moyenne d'une heure), qui peuvent céder avec un avertissement.
- **Données** : règles, contrat.
- **Bénéfice** : le plan s'adapte à la maison, pas l'inverse.
- **À l'image** : une porte fermée (strict), une porte battante (souple).
- **Limites** : respecter la moyenne horaire ne garantit pas que le disjoncteur ne coupe jamais. *Preuve* : `srv:time_constraints.py`, `srv:planning/engine.py`

<a id="m-07"></a>
### M-07 · Le prix d'un autre choix

- **Problème** : l'heure conseillée ne convient pas. Combien coûte une autre ?
- **Fonctionnement** : WattSlot simule d'autres départs et affiche l'écart de coût.
- **Données** : plan, prix, soleil prévu.
- **Bénéfice** : une décision libre et informée.
- **À l'image** : une étiquette de prix qui change quand on fait glisser le bloc. *Dans l'application, on choisit dans une liste, on ne fait pas glisser.*
- **Limites** : l'écart est une prévision. *Preuve* : `srv:planning/explain.py`

<a id="m-08"></a>
### M-08 · Des raisons, pas une boîte noire

- **Problème** : on ne suit pas un conseil qu'on ne comprend pas.
- **Fonctionnement** : la raison de chaque horaire est déduite du calcul par des règles : part solaire, heures creuses, attente d'un autre appareil, heure limite, votre choix, heure annoncée conservée.
- **Données** : plan retenu.
- **Bénéfice** : la confiance.
- **À l'image** : le bloc s'ouvre et montre sa raison en une ligne.
- **Limites** : phrases types, en six langues. *Preuve* : `srv:planning/explain.py`, `srv:planning/locales/`

## 4.2 Prévoir

<a id="m-10"></a>
### M-10 · La production solaire

- **Problème** : combien les panneaux donneront-ils, et quand ?
- **Fonctionnement** : prévision du tableau Énergie d'abord, puis des capteurs de prévision choisis, enfin Open-Meteo, d'après la puissance, l'inclinaison et l'orientation. Pendant la journée, le reste est recalé sur ce qui a été mesuré.
- **Données** : prévision, mesures du jour, description des panneaux.
- **Bénéfice** : un matin plus gris que prévu corrige la suite de la journée au calcul suivant.
- **À l'image** : la courbe prévue se rapproche de la courbe mesurée.
- **Limites** : ni ombres ni neige avec Open-Meteo ; recalage borné. *Preuve* : `srv:planning/open_meteo.py`, `srv:planning/sources.py`

<a id="m-11"></a>
### M-11 · La consommation habituelle de la maison

- **Problème** : la maison consomme aussi sans les appareils planifiés.
- **Fonctionnement** : moyenne, heure par heure, des six derniers mêmes jours de la semaine, cherchés sur neuf semaines au plus. S'il y en a moins de six, la moyenne de tous les jours de ces neuf semaines. Il faut 3 jours de mesures pour une heure ; sinon elle compte zéro et la confiance baisse.
- **Données** : consommation mesurée, moins les appareils planifiés.
- **Bénéfice** : un mercredi ressemble à un mercredi.
- **À l'image** : six mercredis superposés qui se fondent en une courbe.
- **Limites** : ne connaît ni vacances, ni invités, ni vague de froid. *Preuve* : `srv:planning/past.py`, `srv:planning/forecast_quality.py`

<a id="m-12"></a>
### M-12 · Les cycles appris

- **Problème** : une fiche technique ne dit pas ce que consomme *votre* machine.
- **Fonctionnement** : WattSlot repère départs et fins dans la puissance, puis retient durée, énergie et forme médianes de 30 jours, au quart d'heure.
- **Données** : puissance de chaque appareil.
- **Bénéfice** : un plan fondé sur votre maison. Une pause de 5 minutes n'est pas prise pour une fin.
- **À l'image** : plusieurs courbes de lavage se superposent, une forme typique apparaît.
- **Limites** : 3 cycles au moins ; le programme choisi n'est pas connu. *Preuve* : `srv:planning/cycles.py`, `srv:planning/segmentation.py`

<a id="m-13"></a>
### M-13 · Le rythme de la maison

- **Problème** : personne ne veut saisir chaque lessive.
- **Fonctionnement** : chaque jour ou tous les N jours, comptés depuis le dernier cycle réel ; certains jours de la semaine ; ou une règle libre (iCalendar). Cette répétition remplace celle des tâches de Home Assistant. Une échéance manquée reste due jusqu'au prochain cycle.
- **Données** : cycles mesurés, répétition réglée.
- **Bénéfice** : le plan propose sans qu'on demande.
- **À l'image** : un calendrier où les lessives s'espacent d'elles-mêmes.
- **Limites** : un appareil trop irrégulier se demande à la main. *Preuve* : `srv:planning/recurrence.py`, `srv:planning/overnight.py`

## 4.3 Des équipements particuliers

<a id="m-15"></a>
### M-15 · La batterie simulée

- **Problème** : une batterie change le meilleur moment de tout le reste.
- **Fonctionnement** : WattSlot simule la batterie, qui se charge du surplus et fournit ce qui manque, avec son rendement, ses puissances et son plancher. Les appareils sont placés en conséquence.
- **Données** : niveau, capacité, limites, flux de chaque heure.
- **Bénéfice** : ne pas vider la batterie pour une machine qui pouvait attendre le soleil.
- **À l'image** : un réservoir qui monte et descend pendant que les blocs se placent.
- **Limites** : **simulation, pas commande.** Plusieurs batteries sont vues comme une seule, sauf calcul par phase. *Preuve* : `srv:planning/simulation.py`, `srv:battery_settings.py`

<a id="m-16"></a>
### M-16 · La charge complète au meilleur coût

- **Problème** : beaucoup de batteries doivent atteindre 100 % de temps en temps pour recaler leur mesure ; suivre le conseil du fabricant.
- **Fonctionnement** : à l'approche de l'échéance, si le soleil ne suffit pas, WattSlot chiffre plusieurs façons d'y arriver et leur coût. Il peut aussi conseiller d'attendre un meilleur jour.
- **Données** : dernière charge complète, prévision, prix.
- **Bénéfice** : l'entretien au bon moment.
- **À l'image** : deux ou trois chemins vers 100 %, chacun avec son prix.
- **Limites** : à régler soi-même, sauf script expérimental. *Preuve* : `srv:planning/full_charge.py`, `srv:battery_control.py`

<a id="m-17"></a>
### M-17 · Le chauffe-eau thermodynamique et l'air

- **Problème** : une pompe à chaleur chauffe bien plus longtemps en hiver.
- **Fonctionnement** : durée et énergie suivent la température de l'air. WattSlot part d'une courbe type, puis la mesure sur vos cycles dès que deux sont espacés de 4 °C au moins. Un écart minimal entre deux chauffes peut être demandé (1 à 24 h).
- **Données** : cycles passés, températures.
- **Bénéfice** : une chauffe placée à l'heure douce, avec une durée réaliste.
- **À l'image** : le même ballon, un bloc court en été, long en janvier.
- **Limites** : l'appoint électrique n'est pas pris en compte. *Preuve* : `srv:planning/heater_learning.py`, `srv:planning/heater_air.py`

<a id="m-18"></a>
### M-18 · La filtration de piscine

- **Problème** : des heures à répartir, à plusieurs vitesses, selon la saison.
- **Fonctionnement** : WattSlot choisit les heures et la vitesse, avec un minimum par saison et un nombre limité de démarrages. Un jour peut être sauté pour laisser la batterie se remplir.
- **Données** : vitesses, puissance, heures minimales.
- **Bénéfice** : l'eau filtrée surtout au soleil.
- **À l'image** : un ruban de trois couleurs sous la courbe solaire.
- **Limites** : ne connaît ni la température ni l'état de l'eau. Une saison réglée à zéro heure : aucune marche, même avec du surplus. *Preuve* : `srv:runtime_settings.py`, `srv:planning/problem.py`

<a id="m-19"></a>
### M-19 · Une énergie avant une heure

- **Problème** : 10 kWh dans la voiture avant 18 h.
- **Fonctionnement** : l'énergie est répartie sur les meilleures heures, sans dépasser une puissance.
- **Données** : énergie, puissance maximale, heure limite.
- **Bénéfice** : une charge placée aux heures les plus favorables.
- **À l'image** : des morceaux d'énergie qui remplissent les creux.
- **Limites** : niveau de la voiture inconnu ; **fenêtre dans une même journée** : la charge ne peut pas commencer à 22 h pour finir à 7 h. *Preuve* : `srv:energy_need.py`

<a id="m-20"></a>
### M-20 · Le triphasé (expérimental)

- **Problème** : le soleil d'une phase n'alimente pas toujours une autre.
- **Fonctionnement** : le plan compte phase par phase si l'achat est mesuré sur chaque phase, si la phase du solaire et des batteries est connue, si l'historique suffit, et si la batterie ou le compteur ne compensent pas les trois phases ensemble. Sinon, il compte sur le total, avec une limite d'un tiers de la puissance souscrite par phase.
- **Données** : compteurs et appareils par phase.
- **Bénéfice** : un coût réaliste en triphasé.
- **À l'image** : trois tuyaux au lieu d'un. À réserver à la vidéo complète.
- **Limites** : expérimental ; à défaut de mesures, calcul sur le total. *Preuve* : `srv:planning/problem.py`, `srv:planning/engine.py`

## 4.4 Vérifier

<a id="m-21"></a>
### M-21 · Des mesures contrôlées

- **Problème** : un compteur qui saute ou se tait fausse tout.
- **Fonctionnement** : sauts impossibles et valeurs négatives corrigés, trous signalés, compteur muet ou figé repéré, sens de la batterie vérifié avant d'être affiché.
- **Données** : relevés bruts, limites physiques de la maison.
- **Bénéfice** : moins de fausses alertes et de faux records.
- **À l'image** : un pic absurde se dégonfle, l'original reste en filigrane.
- **Limites** : ne répare pas le capteur. *Preuve* : `srv:quality.py`, `srv:corrections.py`, `srv:problems.py`

<a id="m-22"></a>
### M-22 · Une prévision qui se laisse juger

- **Problème** : toute prévision se trompe. De combien, et pourquoi ?
- **Fonctionnement** : la première prévision du jour est gardée sans retouche, puis comparée aux mesures. Les écarts sont reliés à des faits : cycle déplacé, appareil non lancé, charge depuis le réseau.
- **Données** : archive de 90 jours, décisions, mesures.
- **Bénéfice** : savoir quand se fier au plan.
- **À l'image** : deux courbes, l'écart coloré, une phrase.
- **Limites** : sans preuve, WattSlot dit qu'il ne sait pas. Archive et explications : **en recette**. *Preuve* : `srv:planning/forecast_accuracy.py`, `srv:planning/forecast_gaps.py`, `srv:planning/forecast_archive.py`

<a id="m-23"></a>
### M-23 · D'où vient chaque kWh

- **Problème** : l'énergie sortie de la batterie le soir était-elle solaire ou achetée ?
- **Fonctionnement** : l'origine de l'énergie stockée est suivie heure par heure. Les appareils branchés derrière un autre ne comptent qu'une fois. Le reste est dit « non mesuré ».
- **Données** : flux de chaque heure, liens entre appareils.
- **Bénéfice** : une autonomie honnête.
- **À l'image** : deux couleurs dans la batterie, puis dans la maison.
- **Limites** : répartition calculée, non mesurée. *Preuve* : `srv:energy_hours.py`, `srv:house_history.py`, `srv:upstream.py`

## 4.5 Expliquer et protéger

<a id="m-24"></a>
### M-24 · Un assistant tenu par les chiffres

- **Problème** : un modèle de langage peut inventer un chiffre.
- **Fonctionnement** : les questions chiffrées courantes sont traitées par WattSlot sans modèle. Pour les autres, le modèle reçoit les données de WattSlot et l'écran affiché.
- **Données** : question, contexte, outils de lecture.
- **Bénéfice** : un langage naturel, des chiffres vérifiables.
- **À l'image** : la question se sépare en deux chemins : calcul ou modèle.
- **Limites** : une réponse rédigée par un modèle peut être fausse, même avec les bons chiffres joints. *Preuve* : `srv:assistant/facts.py`, `srv:assistant/tools.py`

<a id="m-25"></a>
### M-25 · Un écran qui reste vivant

- **Problème** : un calcul lourd ne doit pas figer l'application.
- **Fonctionnement** : le calcul se fait à part ; les puissances continuent d'arriver ; une page cachée ne demande plus rien.
- **Données** : aucune en plus.
- **Bénéfice** : confirmer un départ reste immédiat.
- **À l'image** : rien à illustrer ; une mention suffit.
- **Limites** : calcul à part **en recette**. *Preuve* : `srv:planning/runner.py`, `srv:planning/apart.py`, `next/instant.ts`

<a id="m-26"></a>
### M-26 · Le calcul et l'historique restent chez vous

- **Problème** : une consommation raconte la vie d'un foyer.
- **Fonctionnement** : calcul et historique sont sur votre machine. Ni compte, ni télémétrie.
- **Données** : connexions possibles : Home Assistant ; Open-Meteo, avec une position arrondie, pour le soleil de repli et l'air du chauffe-eau thermodynamique ; GitHub, pour savoir s'il existe une nouvelle version ; le modèle de langage que **vous** avez choisi.
- **Bénéfice** : une maîtrise réelle.
- **À l'image** : la maison garde ses chiffres ; trois fils sortent, chacun nommé.
- **Limites** : avec un modèle en ligne, la question et les chiffres utiles partent chez son fournisseur. *Preuve* : `docs/fr/privacy.md`, `srv:planning/open_meteo.py`, `nav/updates.ts`

## 4.6 Envisagé, à ne pas montrer comme acquis

| Idée | État |
|---|---|
| Répartir la consommation non mesurée en quatre catégories | **Branche** ([section 8](#8-fonctions-non-publiées-expérimentales-ou-prévues)) |
| Piloter les appareils, avec confirmation puis automatiquement | **Prévu** |
| Commander la batterie (charge du matin, charge en heures creuses) | **Prévu** |
| Décrire un appareil sans capteur | Idée, non codée |

---

# 5. Terminologie bilingue

Libellés de la **nouvelle interface**, lus dans les catalogues au commit `532119e`. Les reprendre tels quels dans les voix off et les sous-titres, sauf avis contraire en 5.2.

## 5.1 Glossaire

### Navigation et écrans

| Français | English |
|---|---|
| Planning | Schedule |
| Maintenant | Now |
| Journée | Day |
| Semaine | Week |
| Bilan | Report |
| Jour | Day |
| Mois | Month |
| Année | Year |
| Appareils | Devices |
| Réglages | Settings |
| Faire tourner | Run a device |
| Assistant | Assistant |
| À venir | Coming up |
| En cours | Running now |
| Rafraîchir les données | Refresh the data |
| Recalculer le planning | Recompute the plan |

### Énergie

| Français | English |
|---|---|
| Soleil | Sun |
| Maison | Home |
| Batterie | Battery |
| Réseau | Grid |
| Mesuré | Measured |
| Prévu | Planned (onglet : Forecast) |
| Heures creuses | Off-peak (lexique : Off-peak hours) |
| Heures pleines | Peak |
| Autoconsommation | Self-consumption |
| Autonomie | Self-sufficiency (lexique et priorité : Autonomy) |
| Énergie achetée au réseau | Energy bought from the grid |
| Surplus envoyé au réseau | Surplus sent to the grid |
| Achat au réseau | Buying from the grid (écarts : Grid purchase) |
| Production solaire | Solar production |
| Consommation | Consumption |
| Coût | Cost |
| Abonnement | Standing charge (contrat : Subscription) |
| Non mesuré | Not measured |
| Consommation non détaillée | Consumption not broken down |
| Plancher de la batterie | Battery floor |
| Charge complète | Full charge |
| Tableau Énergie | Energy dashboard |

### Appareils

| Français | English |
|---|---|
| Pilotables | Controllable |
| Suivis uniquement | Monitored only |
| Lave-linge | Washing machine |
| Sèche-linge | Dryer |
| Lave-vaisselle | Dishwasher |
| Chauffe-eau | Water heater |
| Filtration de piscine | Pool pump |
| Autre consommation | Other consumption |
| Production et stockage | Production and storage |
| Normal ? | Normal? |
| Cycles | Cycles |
| Carnet | Log |
| Entretien | Maintenance |
| Défaut | Fault |
| Ajouter un appareil | Add a device |

### Gestes et demandes

| Français | English |
|---|---|
| Dès que possible | As soon as possible |
| Ce jour-là | On that day |
| Au plus tard | By that day |
| Ajouter une heure limite | Add a time limit |
| C'est lancé | It's started |
| C'est terminé | It's finished |
| Autre horaire | Another time |
| Me le rappeler | Remind me |
| Modifier la demande | Edit the request |
| Annuler la demande | Cancel the request |
| Reporter à demain | Postpone to tomorrow |
| Remettre aujourd'hui | Put back today |
| Pas aujourd'hui | Not today |
| Demandes | Requests |
| Reportées | Postponed |
| Terminées | Finished |
| Annulées | Cancelled |
| Confirmer | Confirm |
| Ignorer | Dismiss |
| Demander | Request |
| Terminé avant | Finished before |
| Annuler le départ | Undo the start |
| Retirer la demande | Remove the request |
| Autres actions | More actions |
| Demandes ouvertes | Open requests |
| Plus rien à lancer | Nothing left to start |
| Aucun cycle mesuré | No cycle measured |
| vient de s'arrêter | just stopped |

### Comprendre

| Français | English |
|---|---|
| Pourquoi ce plan ? | Why this plan? |
| Ce que dit le plan | What the plan says |
| Comment c'est calculé | How it is calculated |
| Confiance dans la prévision | Confidence in the forecast |
| Précision constatée | Observed accuracy |
| Pourquoi la prévision a différé | Why the forecast was off |
| Première prévision | First forecast |
| Bilan de la journée | Report of the day |
| Prévision de la journée | Forecast for the day |
| Fin de journée estimée | Estimated end of day |
| Chiffres de WattSlot | Figures from WattSlot |
| Qui répond | Who answers |
| Pourquoi cet horaire | Why this time |
| Par phase | By phase |
| Courbe | Curve |

### Réglages

| Français | English |
|---|---|
| Électricité | Electricity |
| Installation | Installation |
| Préférences | Preferences |
| Système | System |
| Contrat | Contract |
| Priorité | Priority |
| Raccordement | Grid connection |
| Votre maison | Your home |
| Règles d'un appareil | Rules of a device |
| Panneaux solaires | Solar panels |
| Notifications | Notifications |
| Affichage | Display |
| État | Status |
| Données | Data |
| Calcul | Calculation |
| Sauvegarde | Backup |
| Outils avancés | Advanced tools |
| Nouveautés | What's new |
| Prix unique | Single price |
| Heures creuses et pleines | Off-peak and peak hours |
| Jour annoncé (Tempo, EJP…) | Announced day (Tempo, EJP…) |
| Prix dynamique | Dynamic price |
| Monophasé | Single-phase |
| Triphasé | Three-phase |
| Puissance souscrite | Contract power |
| Heures de silence | Quiet hours |
| Bloque le plan | Blocks the plan |
| Plan moins juste | Less accurate plan |
| À surveiller | To watch |
| Voir toutes les étapes | See all steps |
| Encore une étape | One more step |
| Vérifier à nouveau | Check again |
| Recalculer depuis le brut | Recompute from raw readings |
| Cycle détaillé | Detailed cycle |
| Cycle reconstitué | Rebuilt cycle |

Les tournures entre accolades des fiches sont **dynamiques**. Heures sur 24 h dans les deux langues. Deux mots à ne pas confondre : « Annuler » se dit *Undo* pour revenir sur un départ, *Cancel* dans un formulaire ou pour une demande.

### Mots de narration conseillés (non affichés à l'écran)

| Français | English | Note |
|---|---|---|
| le plan | the plan | Jamais « le programme », réservé aux machines |
| un créneau | a slot | Le mot du nom WattSlot |
| lancer un appareil | to start an appliance | C'est toujours l'utilisateur qui lance |
| un cycle | a cycle | Pas « a run » |
| à placer | to place | Pour une demande sans heure |
| la maison | the home | Pas « the house », sauf pour le dessin |
| les heures ensoleillées | the sunny hours | Reste vrai avec ou sans panneaux |
| WattSlot recommande, vous décidez | WattSlot recommends, you decide | Phrase de référence |

## 5.2 Incohérences relevées

Rien n'a été corrigé. La colonne de droite est une proposition pour les vidéos, pas une décision.

| Sujet | Constat | Pour les vidéos |
|---|---|---|
| Planning (EN) | « Schedule » dans le menu, « Planning » dans l'ancienne interface, « plan » dans les textes | *Schedule* pour l'écran, *plan* pour le contenu |
| Autonomie (EN) | « Self-sufficiency » dans Bilan, « Autonomy » dans le lexique et la priorité | *Self-sufficiency* |
| Abonnement (EN) | « Standing charge » et « Subscription » | *Standing charge* |
| Contrat (EN) | « Contract », « Rate », « tariff » | *Contract* pour l'écran, *rate* pour le prix |
| Appareil (EN) | « Device » et « appliance » | *Appliance* pour une machine, *device* pour l'écran |
| Cycle (EN) | « cycle » partout, « run » dans l'assistant | *Cycle* |
| Orthographe (EN) | « behavior », « recognized » (États-Unis), « favourable » (Royaume-Uni) | **Américain** pour la narration (décidé) ; libellés cités tels quels |
| À venir (EN) | « Coming up » à l'écran, « Up next » dans le guide | *Coming up* |
| Pilotables | Laisse croire à une commande. « schedulable » dans les réglages, « Controllable » dans Appareils | « que WattSlot sait placer » / *that WattSlot can schedule* |
| Suivis | « Suivis uniquement » et « Suivi seulement » ; « Monitored only » et « Tracked consumption only » | « suivis » / *monitored* |
| Autre horaire | « Autre horaire » à l'écran, « Autre heure » dans le guide | « Autre horaire » |
| Priorité | « Priorité », « Objectif du calcul », « Le calcul vise » | « la priorité » |
| Raccordement | « Raccordement » et « Alimentation » ; « Grid connection » et « Supply » | « Raccordement » / *Grid connection* |
| Application HA | « extension », « module complémentaire », « application » | « application de Home Assistant » / *Home Assistant app* |
| Prévu | « Planned » dans les graphiques, « Forecast » pour l'onglet | Selon l'écran montré |
| Non mesuré | « Non mesuré » dans `main`, « Consommation non attribuée » dans la branche | **Attendre la fusion** avant d'enregistrer |
| Fin d'un cycle | « vient de s'arrêter » presque partout, « fin à confirmer » dans une demande | « vient de s'arrêter » |
| Réserve | « Plancher » à l'écran, « réserve » dans les aides | « plancher », expliqué comme une réserve |

---

# 6. Situations de démonstration

## 6.1 Ce que la démonstration actuelle permet

`dev/tools/demo.py` sert l'application réelle avec une **maison entièrement inventée**, à une heure figée : 10 juin 2026, 14 h 30. Elle a 4,5 kWc plein sud, une batterie de 5 kWh, un chauffe-eau, un lave-linge, un sèche-linge, un lave-vaisselle, des heures creuses et 31 jours simulés, en français ou en anglais. Deux options : triphasé, compteur séparé.

**Règles absolues** : aucune image d'une installation réelle ; ne pas employer `dev/donnees/`, tiré d'une journée réelle anonymisée ; toute maison de démonstration est annoncée comme telle.

## 6.2 Situations à filmer

**Garantie** : les données existantes produisent la situation. **À constater** : possible, résultat non garanti. **Données à créer** : impossible aujourd'hui ; extension **après accord de Jean-Marc**. Classement fait en lisant le code de la démonstration, sans la lancer.

| N° | Situation | Ce qu'elle démontre | Fonctions | État | Raison ou préparation |
|---|---|---|---|---|---|
| S-01 | Forte journée solaire | Les machines se rangent sous le soleil | F-11, F-17, M-01 | **Garantie** | 10 juin, ciel dégagé |
| S-02 | Hiver, faible production | Heures creuses, report vers un meilleur jour | F-28, M-02 | Données à créer | Juin seulement |
| S-03 | Trois appareils, un après-midi | L'ordre n'est pas évident | F-03, M-01 | **Garantie** | Trois demandes le jour même |
| S-04 | Lave-linge puis sèche-linge | Dépendance | F-17, F-55, M-05 | **Garantie** | Lave-linge jusqu'à 14 h 45, puis sèche-linge |
| S-05 | Batterie | Pleine à 14 h, elle tient la soirée | F-15, F-34, M-15 | **Garantie** | |
| S-06 | Matin plus gris que prévu | Le plan se corrige, ou tient | M-03, M-04, M-10 | Données à créer | Plusieurs heures à préparer |
| S-07 | Prévision et mesures différentes | Une cause expliquée, une autre ouverte | F-46, F-47, M-22 | À constater | La veille diffère ; cause à lire |
| S-08 | Consommation non mesurée | Une part échappe aux appareils suivis | F-45 | **Garantie** | Une ligne ; catégories en branche |
| S-09 | Bilans de jour, mois, année | La part du soleil varie | F-40 à F-44 | Jour garanti ; mois et année partiels | Données depuis le 10 mai |
| S-10 | Sans panneaux ni batterie | Utile avec les seules heures creuses | F-51, M-01 | Données à créer | **Prioritaire** |
| S-11 | Tempo ou prix dynamique | Éviter les heures chères | F-51 | Données à créer | Voir la limite de nuit en F-51 |
| S-12 | « Je serai absent à 15 h » | Choisir une autre heure et voir son coût | F-13, M-07 | À constater | Lave-vaisselle de 15 h |
| S-13 | Lave-vaisselle inhabituel | Le cycle sort de sa bande | F-31, F-33 | Données à créer | Programmes identiques |
| S-14 | Pas de machine la nuit | Avant et après une règle | F-55, M-06 | À constater | Rien ne tourne la nuit : écart sans doute invisible |
| S-15 | Coût ou autonomie | Deux plans, ou deux fois le même | F-52 | À constater | Un plan inchangé est aussi une réponse |
| S-16 | Question chiffrée | Réponse sans modèle | F-61, M-24 | Données à créer | Moteur à brancher ; mois précédent partiel |
| S-17 | Question libre | Réponse d'un modèle | F-60 | Données à créer | Modèle à brancher |
| S-18 | Charge complète à décider | Des options et leur coût | F-18, M-16 | Données à créer | La batterie se remplit presque chaque jour |
| S-19 | Piscine | Trois vitesses sous le soleil | M-18 | Données à créer | |
| S-20 | Capteur muet, puis rétabli | Le problème est nommé, le geste indiqué | F-58, M-21 | Données à créer | |
| S-21 | Notification reçue | Le téléphone prévient | F-65 | Données à créer | Téléphone réel, nom neutre. **Prioritaire** |
| S-22 | Première installation | Du dépôt au premier appareil demandé | F-70, F-71 | Données à créer | Home Assistant neuf **avec** tableau Énergie fictif et historique de 3 cycles |
| S-23 | Départ manqué, puis replacé | Le plan rattrape un oubli | F-24, M-04 | Données à créer | Deux heures à préparer |
| S-24 | Deux cycles le même jour, un cycle passe minuit | Le suivi reste juste | F-24, M-13 | Données à créer | |
| S-25 | Historique insuffisant | WattSlot dit ce qui lui manque | F-03, M-11 | Données à créer | |

**Contraintes de la démonstration**

- Tout est au 10 juin 2026, 14 h 30 ; l'heure n'avance pas.
- On peut enregistrer une demande, une règle ou une priorité, mais **un seul nouveau calcul a lieu par lancement** du service (déduit du code). Prévoir une relance entre deux prises.
- Après un recalcul, les icônes de la météo à venir sont à vérifier.
- Remise à zéro : régénérer le dossier, ou restaurer une copie.
- Aucun moteur d'assistant, aucun envoi réel de notification.

**Maison de référence proposée**, la même dans toutes les vidéos, pour que le spectateur s'y retrouve : la maison de démonstration actuelle, sans nom ni lieu réel. Une seconde, sans panneaux ni batterie, pour S-10.

**Limite importante** : l'heure figée empêche de filmer une vraie journée qui avance. Un « matin au soir » demande plusieurs états préparés ou une horloge simulée.

---

# 7. Hiérarchisation

Notes de 0 (inutile) à 3 (indispensable), reprises des fiches. *Différenciante* ★ : ce que l'on ne trouve pas d'emblée dans un tableau de bord d'énergie. C'est un jugement de rédaction, **pas une comparaison avec d'autres produits**.

| Fiche | Fonction | Promo | Complète | Tutoriels | ★ | État |
|---|---|---|---|---|---|---|
| [F-03](#f-03) | Faire tourner | 3 | 3 | 3 | ★ | stable, retouché |
| [F-11](#f-11) | À venir | 3 | 3 | 3 | ★ | stable, retouché |
| [F-12](#f-12) | C'est lancé | 3 | 3 | 3 |  | stable, retouché |
| [F-13](#f-13) | Autre horaire | 3 | 3 | 3 | ★ | stable, retouché |
| [F-17](#f-17) | Le fil de la journée | 3 | 3 | 3 | ★ | stable, retouché |
| [F-22](#f-22) | Pourquoi ce plan ? | 3 | 3 | 3 | ★ | stable |
| [F-15](#f-15) | La maison en ce moment | 3 | 3 | 2 |  | stable, retouché |
| [F-31](#f-31) | Normal ? | 2 | 3 | 3 | ★ | stable, retouché |
| [F-40](#f-40) | Coût d'un jour, d'un mois, d'une année | 2 | 3 | 3 |  | stable, retouché |
| [F-43](#f-43) | Consommation et autonomie | 2 | 3 | 3 |  | stable, retouché |
| [F-51](#f-51) | Contrat d'électricité | 2 | 3 | 3 |  | stable |
| [F-60](#f-60) | Volet Assistant | 2 | 3 | 3 |  | stable, retouché |
| [F-61](#f-61) | Chiffres de WattSlot | 2 | 3 | 3 | ★ | stable, retouché |
| [F-65](#f-65) | Huit messages au choix | 2 | 3 | 3 |  | stable |
| [F-71](#f-71) | Premiers pas | 2 | 3 | 3 |  | stable |
| [F-10](#f-10) | Météo du moment et coût du jour | 2 | 3 | 2 |  | stable, retouché |
| [F-28](#f-28) | La semaine à venir | 2 | 3 | 2 |  | stable, retouché |
| [F-41](#f-41) | La maison à étages : d'où vient l'énergie | 2 | 3 | 2 | ★ | stable |
| [F-14](#f-14) | Me le rappeler | 2 | 2 | 3 |  | stable |
| [F-16](#f-16) | En cours | 2 | 2 | 2 |  | stable, retouché |
| [F-20](#f-20) | Une journée, passée ou à venir | 1 | 3 | 3 |  | stable, retouché |
| [F-24](#f-24) | Demandes du jour | 1 | 3 | 3 |  | en recette |
| [F-45](#f-45) | Appareils et part non mesurée | 1 | 3 | 3 |  | stable, retouché |
| [F-46](#f-46) | Prévision face aux mesures | 1 | 3 | 3 | ★ | stable, retouché |
| [F-55](#f-55) | Règles d'un appareil | 1 | 3 | 3 |  | stable |
| [F-01](#f-01) | Navigation | 1 | 3 | 2 |  | stable, retouché |
| [F-30](#f-30) | Liste des appareils | 1 | 3 | 2 |  | stable, retouché |
| [F-18](#f-18) | Charge complète de la batterie | 1 | 2 | 3 |  | stable |
| [F-25](#f-25) | Toucher un cycle pour agir | 1 | 2 | 3 |  | en recette |
| [F-32](#f-32) | Cycles et Mois | 1 | 2 | 3 |  | stable, retouché |
| [F-42](#f-42) | Mesuré ou fin de journée estimée | 1 | 2 | 3 |  | stable, retouché |
| [F-44](#f-44) | Coût heure par heure, jour par jour, mois par mois | 1 | 2 | 3 |  | stable, retouché |
| [F-47](#f-47) | Pourquoi la prévision a différé | 1 | 2 | 3 | ★ | en recette |
| [F-52](#f-52) | Priorité du calcul | 1 | 2 | 3 |  | stable |
| [F-56](#f-56) | Ajouter un appareil | 1 | 2 | 3 |  | stable |
| [F-62](#f-62) | Voix et accès par un autre assistant (MCP) | 1 | 2 | 3 |  | stable |
| [F-70](#f-70) | Deux façons d'installer | 1 | 2 | 3 |  | stable |
| [F-21](#f-21) | Production solaire favorable | 1 | 2 | 2 |  | en recette |
| [F-34](#f-34) | Fiches Soleil, Maison, Batterie, Réseau | 1 | 2 | 2 |  | stable, retouché |
| [F-59](#f-59) | Affichage, sauvegarde, outils et aide | 1 | 2 | 2 |  | stable |
| [F-07](#f-07) | Relecture automatique et comportements discrets | 1 | 1 | 1 |  | stable |
| [F-02](#f-02) | Données à jour | 0 | 2 | 3 |  | stable |
| [F-23](#f-23) | Détail de l'heure | 0 | 2 | 3 |  | stable, retouché |
| [F-50](#f-50) | Page des réglages | 0 | 2 | 3 |  | stable, retouché |
| [F-54](#f-54) | Panneaux et batteries | 0 | 2 | 3 |  | stable |
| [F-57](#f-57) | Calcul | 0 | 2 | 3 |  | stable, sauf capteurs publiés |
| [F-58](#f-58) | État, données et ressources | 0 | 2 | 3 |  | stable, retouché |
| [F-26](#f-26) | Avertissements du plan | 0 | 2 | 2 |  | stable, retouché |
| [F-49](#f-49) | Honnêteté des chiffres | 0 | 2 | 2 |  | stable, retouché |
| [F-72](#f-72) | Mise à jour, retour arrière, retrait | 0 | 1 | 3 |  | stable |
| [F-33](#f-33) | Carnet | 0 | 1 | 2 |  | stable |
| [F-35](#f-35) | Appareils branchés derrière un autre | 0 | 1 | 2 |  | en recette |
| [F-37](#f-37) | Puissance du jour et vitesses de filtration | 0 | 1 | 2 |  | en recette |
| [F-48](#f-48) | Comparaisons et CO₂ | 0 | 1 | 2 |  | stable, retouché |
| [F-53](#f-53) | Raccordement | 0 | 1 | 2 |  | expérimental |
| [F-06](#f-06) | Quoi de neuf ? | 0 | 1 | 1 |  | stable |
| [F-36](#f-36) | Compteur inchangé | 0 | 1 | 1 |  | en recette |
| [F-05](#f-05) | Protection des modifications | 0 | 0 | 1 |  | stable |

## 7.1 Les six idées à faire passer

1. **Quoi lancer, quand, et pourquoi.** Une phrase, pas un tableau de bord (F-11, F-22).
2. **Les machines se rangent sous le soleil, ensemble** (F-17, M-01, M-05).
3. **Utile sans panneaux aussi**, dès que le prix varie (F-51).
4. **Vous décidez, en connaissant le prix de votre choix** (F-13, M-07).
5. **WattSlot montre ses erreurs** (F-46, F-47). *En partie en recette.*
6. **Le calcul et l'historique restent chez vous**, sans compte (M-26).

À dire aussi : gratuit, libre (Apache 2.0), sans publicité, sans YAML à écrire pour l'usage courant (`PRODUCT.md`).

## 7.2 Matière pour la vidéo promotionnelle

Ordre d'importance des images, **pas un scénario** :

1. Maintenant : la maison, puis « À venir ».
2. Le fil de la journée, avec lave-linge et sèche-linge reliés.
3. « Faire tourner » en trois gestes, sur téléphone.
4. « Autre horaire » et ses coûts.
5. La maison à étages, d'une saison à l'autre. *Uniquement après extension de l'historique fictif et vérification des résultats.*
6. La notification sur le téléphone.
7. Une question chiffrée à l'assistant.
8. Une maison sans panneaux, **traitée comme un vrai argument**, pas comme une note.

À laisser hors de la promotion : triphasé, scripts, graphe, corrections de données, piscine, CO₂.

## 7.3 Découpage possible en tutoriels

| Priorité | Tutoriels |
|---|---|
| **1** | Installer, faire ses premiers pas, vérifier ses appareils (P-01, P-02, P-04) · Lire Maintenant et suivre une recommandation (P-06, P-07) · Demander un appareil et choisir son heure (P-08) · Régler son contrat (P-05) |
| **2** | Donner ses règles (P-11) · Comprendre un plan (P-09) · Lire ses bilans (P-12) · Notifications (P-15) · Assistant (P-16) · Préparer sa semaine (P-10) · Chercher ce qui n'est pas suivi (P-13) |
| **3** | Batterie et charge complète (P-17) · Surveiller un appareil (P-14) · Chauffe-eau, piscine, voiture (M-17 à M-19) · Dépannage (P-18) · Mode autonome (P-03) · Personnaliser, sauvegarder, mettre à jour (P-19) |

## 7.4 Correspondances

| Parcours | Mécanismes | Situations |
|---|---|---|
| P-01 à P-04 | M-12, M-21 | S-22, S-25 |
| P-05 | M-01 | S-10, S-11 |
| P-06, P-07 | M-01, M-03, M-04, M-05 | S-01, S-03, S-04, S-05, S-23 |
| P-08 | M-07 | S-03, S-12 |
| P-09 | M-08, M-22 | S-07 |
| P-10 | M-02 | S-02 |
| P-11 | M-06, M-05 | S-14, S-15 |
| P-12, P-13 | M-23 | S-08, S-09 |
| P-14 | M-12 | S-13 |
| P-15, P-16 | M-24, M-26 | S-16, S-17, S-21 |
| P-17 | M-15, M-16 | S-05, S-18 |
| P-18 | M-21 | S-20 |

---

# 8. Fonctions non publiées, expérimentales ou prévues

## 8.1 Fusionné pour la 1.1.1, **non publié**

| Fonction | Fiche |
|---|---|
| Onglet Demandes et bilan des demandes | F-24 |
| Toucher un cycle pour agir | F-25 |
| « Pourquoi la prévision a différé » et archive de 90 jours | F-46, F-47, M-22 |
| Appareils branchés derrière un autre | F-35 |
| Compteur inchangé | F-36 |
| Puissance de la filtration dans sa fiche | F-37 |
| « Production solaire favorable » au lieu de « Plein soleil » | F-21 |
| Corrections de minuit, règle unique des montants, calcul à part, écrans allégés | F-17, F-40, M-25 |

**Ce qui change à l'écran entre la 1.1.0 et la 1.1.1**

| Écran | 1.1.0 | 1.1.1 |
|---|---|---|
| Maintenant | « Autre heure » | « Autre horaire » / Another time |
| Maintenant | « fin à confirmer » / end to be confirmed | « vient de s'arrêter » / just stopped |
| Maintenant | Avertissements sous la maison | Aucun ; ils sont dans Journée et Réglages |
| Maintenant | Demandes sans heure absentes de À venir | « à placer » / to place |
| Fil de la journée | Pas de liaisons ; charge complète à part | Liaisons ; charge sur la ligne de la batterie ; toucher un cycle ouvre sa demande |
| Journée | « Plein soleil de… » / Best sun from… | « Production solaire favorable de… » / Favourable solar production from… |
| Demandes | Suivies dans « Faire tourner » | Onglet « Demandes » / Requests |
| Demandes | « Fait », « Rétablir » | « C'est terminé », « Remettre aujourd'hui » |
| Faire tourner | Formulaire | Tuiles, puis trois choix |
| Bilan | « grâce au soleil » même en surcoût | Surcoût expliqué, ou état de la mesure |
| Bilan, Prévu | Écarts en « pts » | « Plus élevé », « Plus faible », et explication |
| Appareils | « en cours » dans les tableaux | « aujourd'hui », « ce mois-ci » |

« Pourquoi ce plan ? » garde le même contenu dans les deux versions.

## 8.2 En branche, **ni fusionné ni publié**

**Consommation non attribuée** (`evolution/consommation-non-attribuee`, `5b2b0c8`) : **branche** : encore susceptible de changer.

- **Libellés** : « Consommation non attribuée » (Unattributed consumption), répartie en « Consommation de fond » (Background consumption), « Consommation récurrente » (Recurring consumption), « Pics ponctuels » (Occasional peaks), « Autres consommations » (Other consumption). « Non répartie » (Not broken down) quand les mesures ne suffisent pas.
- **Principe** : le niveau des heures calmes donne le fond ; ce qui revient aux mêmes heures est récurrent ; les pics ne reviennent pas. Lecture sur les 28 jours les plus proches, 14 au moins.
- **Affichage** : par jour, par mois, par année, avec un profil moyen.
- **Limites** : une estimation. Ne nomme aucun appareil, ne change ni les totaux ni le plan.
- **Intérêt vidéo** : P2 C3 T3 **si** elle est publiée avant le tournage. Sinon, ne rien montrer.

**« Pourquoi ce plan ? » simplifié** (`interface/pourquoi-ce-plan`, `9027f0d`, locale) : raisons d'un côté, chiffres de l'autre. Attendre la version retenue avant de filmer F-22.

## 8.3 Publié, mais **expérimental**

| Fonction | Où c'est dit |
|---|---|
| Script de charge de la batterie | Interface et guide |
| Capteurs publiés dans Home Assistant | Interface et guide |
| Triphasé | Guide seulement |

## 8.4 **Prévu**, non codé

Pilotage des appareils, avec confirmation puis automatique ; pilotage de la batterie ; publication dans la boutique officielle de Home Assistant. Annoncé dans le README et les guides, **sans date** : ne pas en donner.

---

# 9. Écarts entre l'application et sa documentation

Constats seulement ; rien n'a été modifié. En cas de doute, **le code fait foi**.

| N° | Document | Écart |
|---|---|---|
| D-01 | `README.fr.md` | Le plan dirait quand charger ou décharger la batterie. C'est une simulation, pas une consigne |
| D-02 | `docs/fr/battery.md` | Charge complète régulière annoncée désactivée ; le code l'active par défaut, tous les 7 jours |
| D-03 | `docs/fr/battery.md` | L'application automatique d'une option viserait demain ; le code accepte aujourd'hui ou demain |
| D-04 | `docs/fr/battery.md` | Puissances dites moyennes de 15 min ; elles viennent du capteur de puissance quand il existe |
| D-05 | `docs/fr/privacy.md` | La liste des actions vers Home Assistant oublie les scripts de batterie et de notification |
| D-06 | `docs/fr/privacy.md` | Open-Meteo sert aussi à la température du chauffe-eau thermodynamique |
| D-07 | `docs/fr/your-home.md` et interface | L'appoint électrique se règle, mais le calcul n'en tient pas compte |
| D-08 | `docs/fr/your-home.md` | « Voiture chargée avant 7 h » : possible seulement à partir de minuit. La charge ne peut pas commencer la veille au soir |
| D-09 | `docs/fr/notifications.md` | `full_charge` absent des sortes de messages transmises à un script |
| D-10 | Interface, notifications | « Rien n'est activé par défaut », alors que les alertes des ressources le sont |
| D-11 | `docs/fr/screens.md` | « Autre heure » au lieu de « Autre horaire » ; place de l'annulation ; calendrier limité à six jours après aujourd'hui |
| D-12 | `docs/fr/assistant.md` | Décrit un écran Assistant plein et le dépôt de demandes en discussion, propres à l'ancienne interface ou à MCP |
| D-13 | `PRODUCT.md`, `DESIGN.md` | Décrivent l'ancienne interface (six sections, Manrope) |
| D-14 | Interface, triphasé | Le caractère expérimental n'est pas dit |
| D-15 | Interface, premiers pas | Batterie « Chargée au meilleur moment » : WattSlot ne la charge pas |
| D-16 | Interface, textes d'aide | Quelques renvois à « Ma maison », « l'accueil » ou « la carte d'Aujourd'hui », noms de l'ancienne interface |
| D-17 | Interface, tarif Tempo ou EJP | Avant le début du jour annoncé, le prix est celui de la première sorte de jour, pas de la veille. Comportement connu et fixé par un test |
| D-18 | Interface, script de batterie | L'aide parle de « Programmer » / Schedule ; le bouton réel est « Confirmer » / Confirm |
| D-19 | Interface, alertes | « bien plus que d'habitude » pour un calcul long : le seuil réel est fixe, 10 min |
| D-20 | Captures de `docs/images/` | Faites avant le nouvel ordre du menu sur téléphone : ne pas les réutiliser telles quelles |

---

# 10. Points à vérifier ou à trancher

## 10.1 Décisions de Jean-Marc (30/12/2026)

| Sujet | Décision |
|---|---|
| Version filmée | La 1.1.1 **une fois publiée**, figée pendant tout le tournage |
| Consommation non attribuée | Vidéo complète et tutoriels **seulement si elle est publiée** avant le tournage. La promotion n'en dépend pas |
| Données fictives | Deux priorités : une journée à plusieurs heures, une maison sans panneaux ni batterie. Le reste se décide après les scénarios |
| Chaîne YouTube | Une seule, vidéos FR et EN séparées, listes par langue |
| Identité | Noir et doré du logo, ivoire en version claire, Manrope pour le nom, Figtree pour les textes |
| Fichiers dérivés du logo | **Trois essais validés** le 30/12/2026 (`video/identite/essais`) : avatar rond, couverture, paire de miniatures FR/EN. Originaux intacts |
| Série graphique | **Validée** le 30/12/2026 (`video/identite/serie`) : signature, ouverture, écran de fin, filigrane, nom horizontal. Filigrane activé, avec une marge en bas à droite au tournage |
| Heure en anglais | « 2:45 PM » sur les miniatures ; « 14:45 » dans la vidéo, comme l'interface |
| Anglais | **Américain**, voix et sous-titres. Libellés de l'interface cités tels quels |
| Textes trompeurs de l'application (D-01, D-10, D-15, D-18) | À corriger avant le tournage, dans un lot séparé, après accord au moment voulu |

Aucun de ces travaux n'est commencé. **Reste ouvert** : le mot « Pilotables », gardé tel quel pour l'instant.

**Chiffres à l'image** : seulement ceux de la démonstration, avec la mention « maison de démonstration ».

## 10.2 À vérifier avant de tourner

- Rendu réel en français et en anglais, en 1440 et 1920 px de large, et sur téléphone. **Rien n'a été ouvert pendant cet inventaire.**
- Durée réelle des premiers pas, pour ne pas annoncer un temps faux.
- Vitesse de réponse de l'assistant avec le modèle choisi.
- Lisibilité des petits textes après compression vidéo : prévoir des recadrages.
- Tarifs Tempo et EJP : indicatifs dans l'application, à ne pas citer comme officiels.

---

# Annexe A. Ressources graphiques officielles

Lues au commit `532119e`, transmises à Codex, **aucune modifiée**.

| Ressource | Emplacement | Remarque |
|---|---|---|
| Logo SVG | `app/frontend/public/favicon.svg` | « Créneau inversé », 64 × 64, source de référence |
| PNG transparents | `ha-addon/wattslot/icon.png` (128 × 128), `ha-addon/wattslot/logo.png` (250 × 100) | Transparence autour du cartouche ; petites tailles |
| Bannières avec le nom | `docs/images/banner-{fr,en}-{light,dark}.svg` | 1280 × 320, clair et sombre |
| Icônes | `app/frontend/src/next/icons.tsx`, `app/frontend/src/ui/iconPaths.tsx` | Traits de 1,6 sur 24 × 24 |
| Maisons | `app/frontend/src/next/assets/house-solar.webp`, `house-plain.webp` | Droits hors application à confirmer |
| Couleurs du logo | `#f2c26b`, `#c99a45`, `#17191c` | |
| Couleurs de l'interface | `app/frontend/src/next/next.css`, `app/frontend/src/theme/themes.css` | Ivoire, Graphite, puis Océan, Prairie, Crépuscule |
| Police de l'interface | Figtree, `app/frontend/src/next/assets/` | Licence OFL jointe |
| Police des bannières et de l'ancienne interface | Manrope, paquet `@fontsource-variable/manrope` | Absente du dépôt en fichier |

**N'existent pas** : PNG transparent de grande taille, logo monochrome, signature horizontale vectorisée, charte vidéo, ressource nommée « WattSlot Studio ».
