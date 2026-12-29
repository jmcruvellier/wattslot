# L'ancienne interface

*[English version](../classic-screens.md) · [Guide d'utilisation](README.md) · [La nouvelle interface](screens.md)*

Cette page décrit l'interface des versions 1.0.x. Depuis la version 1.1.0, WattSlot s'ouvre avec la [nouvelle interface](screens.md). Pour revenir à celle-ci, dans chaque navigateur : **Réglages › Affichage › Interface › Ancienne interface** ; pour la quitter : **Réglages › Langue et affichage › Interface**. Les deux lisent les mêmes données et les mêmes réglages : passer de l'une à l'autre ne perd rien. L'ancienne interface reçoit des corrections mais aucune nouveauté, et reste disponible dans toutes les versions 1.1.x. Son retrait est envisagé pour la version 1.2.0, selon vos retours. Si quelque chose vous y retient, [dites-le-nous](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml).

## Où le trouver dans la nouvelle interface

| Ancienne interface | Nouvelle interface |
|---|---|
| **Aujourd'hui** | **Planning › Maintenant** |
| **Planning**, un jour | **Planning › Journée** |
| **Planning › Semaine** | **Planning › Semaine** |
| **Courbes** | les courbes de **Planning** et de **Bilan › Le détail** |
| **Demander un appareil**, **Mes demandes** | **Faire tourner** |
| **Calculer**, **Rafraîchir**, la pastille d'état | **Données à jour**, en haut de l'écran |
| **Ma maison › L'essentiel** | **Réglages** : Contrat, Priorité, Raccordement, Votre maison |
| **Ma maison › Appareils** | **Appareils** ; règles dans **Réglages › Règles d'un appareil** |
| **Ma maison › Données** | **Réglages › Données** |
| **Ma maison › Avancé** | **Réglages › Sauvegarde** et **Outils avancés** |
| **Assistant** | le volet **Assistant**, sur tous les écrans |
| **Réglages › Calcul et données** | **Réglages › Calcul** |
| **Réglages › Langue et affichage** | **Réglages › Affichage** |
| **Réglages › État de l'application** | **Réglages › État** |
| **Réglages › Assistant vocal** | **Réglages › Assistant** |

## Ce que seule cette interface sait faire

**Courbes › Personnaliser** n'a pas d'équivalent dans la nouvelle interface. Ce réglage est gardé dans votre installation, pour tous les navigateurs, et permet de :

- choisir l'ordre des cartes et en masquer, séparément pour **Hier**, **Aujourd'hui**, **Demain** (et les jours suivants) et **Semaine** : synthèse, planning des équipements, charge de la batterie, réseau, énergie, indicateurs et explications pour un jour ; production, consommation, batterie et jours pour la semaine ;
- mettre en avant un indicateur du plan, et masquer ceux que vous ne suivez pas. L'un d'eux, *Énergie passée par la batterie*, n'est affiché qu'ici.

Dans la nouvelle interface, l'ordre est le même pour tous. Masquer une courbe se fait en touchant son nom, le temps d'une visite. Si vous tenez à **Personnaliser**, [dites-nous](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml) quelles cartes vous masquez ou déplacez, et pourquoi.

## Les six sections

Six sections, dans le menu en bas de l'écran sur un téléphone, à gauche sur un ordinateur (il se replie en icônes avec la flèche en haut). Deux choses sont toujours à portée : la **pastille d'état** (verte : tout fonctionne ; orange : à vérifier ; rouge : le calcul est bloqué) et **Demander un appareil** (le bouton `+`).

## Aujourd'hui

Ce dont vous avez besoin tout de suite.

![Aujourd'hui sur un ordinateur](../images/fr/today-desktop-light.png)

- **En ce moment** : la moyenne du dernier quart d'heure pour les panneaux, la maison, la batterie (qui charge ou fournit) et le réseau (achat ou surplus).
- **Prochaine action** : le prochain appareil à lancer et son créneau, par exemple *Lancez le lave-linge : départ à 11h15, fin vers 13h30* ; une fois cette heure passée sans que le cycle ait été vu, le bloc le dit et demande de le lancer dès que possible. **C'est lancé** indique à l'application que vous l'avez fait : le bloc passe à l'appareil suivant, sur tous vos appareils, pour le reste de la journée (**Annuler le départ** revient en arrière, tant que l'application n'a pas vu le cycle dans les mesures) ; **Me le rappeler** envoie une notification au bon moment (voir [Notifications](notifications.md)) ; sous le nom de l'appareil, l'heure de départ et la raison en quelques mots (*100 % solaire*, *heures creuses*) ; **Autre heure** déplie la raison complète, les autres départs, le choix de l'heure vous-même, comme sur la frise, et **Annuler** (ne pas le lancer aujourd'hui). Quand il ne reste rien à lancer, le bloc dit pourquoi : tout est lancé, la planification a été annulée pour aujourd'hui, ou aucun appareil n'est prévu aujourd'hui.
  - **Autres départs possibles** (sous **Autre heure**) : jusqu'à trois autres départs que le plan permet, avec ce qu'ils changent au coût. En choisir un l'impose au calcul du jour, qui est relancé ; **Revenir au choix du calcul** l'annule. Quand la charge complète de la batterie est due, le texte dit pourquoi un départ moins cher a été écarté.
- **Indicateurs du plan** : le coût du jour, l'achat au réseau, le surplus et l'autoconsommation. Dessous, **Consommation** : l'énergie déjà consommée par la maison, et la journée estimée maintenant à côté de la première prévision du jour.
- **Batterie** et **Soleil** : la charge maintenant à côté de celle que le plan prévoyait à cette heure, et son niveau à minuit ; le temps et la température de l'heure en cours (avec une entité météo), l'énergie solaire déjà produite, et la journée estimée maintenant à côté de la première prévision du jour. La pastille sur la ligne dit l'écart avec la valeur juste dessous, ou *trop tôt* tant qu'aucun relevé ne permet de comparer (juste après minuit).
- **Planning des équipements** : une ligne par équipement, avec son icône et, sous son nom, où il en est (en cours, lancé à…, prévu à…, ou l'énergie mesurée). Ce qui a été mesuré est un bloc plein, avec son énergie ; le créneau prévu est un crochet au-dessus. Un créneau encore à venir porte en plus un bloc en pointillés, avec son énergie prévue. Les batteries viennent en premier, puis les équipements dans l'ordre de leur premier lancement de la journée, prévu ou mesuré. Un équipement réglé pour démarrer après un autre (un sèche-linge après un lave-linge) est placé juste sous lui, et un trait fin relie chacun de ses cycles au cycle qu'il suit : plein une fois lancé, en pointillés tant qu'il est seulement prévu ou pas encore lancé. Un trait et son heure marquent le dernier relevé. Touchez une ligne, où que ce soit, pour lire le prévu et le mesuré de cette heure. Sur Aujourd'hui, les heures creuses sont teintées derrière les lignes, une bande au-dessus montre la production solaire heure par heure, et le toucher donne aussi le tarif et la production de cette heure.

![Aujourd'hui en thème sombre](../images/fr/today-phone-dark.png)

## Planning

Le plan en détail, pour **Hier**, **Aujourd'hui**, **Demain**, les jours suivants (**J+2** à **J+6**) et la **Semaine**.

![Planning](../images/fr/planning-desktop-light.png)

- En haut, **Calculer** (recalculer maintenant) et **Rafraîchir** (relire les données réelles), chacun avec l'ancienneté de sa dernière exécution ; sur téléphone, leurs icônes seules.
- Les avertissements, puis trois tuiles pour l'essentiel, chacune avec un chiffre et, en haut à droite, une pastille : la batterie à minuit, le soleil prévu, les appareils lancés et prévus. Sous le chiffre, le détail en lignes : pour la batterie, le niveau mesuré, celui que prévoyait le plan de la veille, leur écart et la dernière charge à 100 % ; pour le soleil, la météo (avec une entité météo de Home Assistant choisie dans les réglages : son temps, la pluie et les températures minimale et maximale, l'ensoleillement tiré de la production à la ligne suivante, et le temps et la température à 6h, 9h, 12h, 15h, 18h et 21h en bas de la tuile), le meilleur jour du mois, la production mesurée comparée à la dernière prévision et les heures où la production solaire est favorable ; pour les appareils, une ligne chacun avec son heure et son énergie. Sur téléphone, ce détail est replié : touchez la tuile pour l'ouvrir.
- **La journée** : ce qui se passe, et quand, une ligne par événement. À droite d'un appareil, son énergie prévue, ou *lancé* et son énergie mesurée une fois le cycle vu ; aujourd'hui, un repère **Maintenant** sépare ce qui est passé de la suite. Pour les heures déjà mesurées (hier, et aujourd'hui jusqu'au dernier relevé), la batterie est racontée d'après ses mesures : quand elle a chargé, quand elle a pris le relais, son plus haut niveau ; ensuite, d'après le plan. Touchez un appareil pour déplier la raison de son créneau ; aujourd'hui, ses autres départs possibles se choisissent là aussi.
  - Un appareil peut démarrer le soir et finir le lendemain, quand les heures de la nuit sont moins chères (ou que la batterie les couvre encore) : son heure de fin est celle du lendemain, et le lendemain commence par la fin du cycle.
- **Pourquoi ce plan**, en bas de la journée (déplié sur un écran large, replié sur téléphone) : ce que fait la batterie et le texte entier du plan.
- **Indicateurs du plan** (coût, achat, surplus, autoconsommation, niveau de la batterie en fin de journée…) : sur la journée entière, mesurés pour les heures déjà passées, prévus pour la suite.
  - Dans son coin, la **qualité des prévisions** (fiables, moyennes ou incertaines) dit à quel point se fier à la production et à la consommation prévues, d'après les données dont disposait le calcul : jours d'historique derrière la consommation habituelle, sa régularité, source de la prévision solaire, nombre de jours d'avance de la météo. Touchez-la pour la raison de chaque critère.
- **Mes demandes** : sous chaque jour, les appareils demandés qui tournent ce jour-là (celui où le plan les place, ou celui où ils ont été lancés) ; sous **Aujourd'hui**, aussi ceux que le plan n'a pas encore placés et, sous **Plus tard**, ceux qu'il a placés un jour suivant (avec ce jour, et l'heure prévue quand c'est demain : *demain vers 12h*) ; sous **Semaine**, toutes les demandes en cours, avec le jour prévu, et les dernières demandes closes. Chaque demande montre où elle en est (lancée, pas encore placée, ou pas encore calculée si elle a été déposée après le dernier calcul), le jour où elle a été faite si c'était un jour d'avant (*demandé hier*), l'heure de fin souhaitée si vous en avez donné une, et ses boutons : **Annuler**, **Modifier** tant que l'appareil n'est pas lancé (la feuille de la demande s'ouvre avec sa date et son heure de fin, à changer), et, sous **Hier** et **Aujourd'hui** seulement, **Fait** (un appareil ne peut pas avoir tourné un jour à venir). Pour une nouvelle demande : **Demander un appareil** (le bouton `+`).
  - Un même appareil peut tourner **plusieurs fois dans la journée** (deux lessives, deux chauffes du chauffe-eau) : redemandez-le. S'il a déjà une demande en attente, choisissez **Ajouter un cycle** plutôt que **Changer la date**. Chaque cycle a son propre créneau, après le précédent ; le second porte son rang (*Lave-linge #2*) dans **Prochaine action**, l'agenda et les notifications, et il a son propre choix de départ, son **Annuler** et son **C'est lancé**. Un sèche-linge réglé pour démarrer après le lave-linge suit la lessive du même rang.
  - Pour que le linge mouillé n'attende pas, les réglages du sèche-linge (**Ma maison**, les règles de son cycle) prennent une limite à côté de **Démarre après la fin de** : **Au plus tard** tant d'heures après sa fin. Le calcul garde alors les deux cycles proches ; si la limite ne peut pas être tenue, le sèche-linge est placé au plus près et un avertissement du plan le dit. Vide, il n'y a pas de limite.
- **Semaine** : une ligne par jour (sa météo, avec ses températures minimale et maximale quand une entité météo est choisie, et sa production, la batterie du matin au soir en passant par son plus haut, les appareils prévus) ; touchez un jour pour l'ouvrir. À droite, **Mes demandes** et la batterie sur la semaine (au plus bas, au plus haut, soleil prévu).

![Planning en thème sombre](../images/fr/planning-desktop-dark.png)

## Courbes

Les chiffres et les graphiques du plan, avec les mêmes onglets que Planning.

![Courbes](../images/fr/curves-desktop-light.png)

- **Un jour** : cartes de synthèse (batterie, réseau, consommation de la maison, production, estimé et mesuré), le Planning des équipements, la charge de la batterie, les échanges avec le réseau et les courbes de production et de consommation, prévues (en pointillés) et mesurées.
  - Touchez un appareil prévu dans le Planning des équipements pour changer son départ : un des autres départs que le plan propose, ou l'heure de votre choix, aujourd'hui, demain ou un jour suivant. L'annulation du lancement ne vaut que pour aujourd'hui.
- **Personnaliser** choisit les cartes affichées et leur ordre (les jours suivants reprennent ceux de Demain).
- Une mesure impossible pour la maison (un compteur qui compte des milliers de kWh en une heure) est écartée : un trou dans les courbes, rien dans les totaux, et une ligne au-dessus des cartes avec **Voir les données** (**Ma maison › Données**). La ligne apparaît dans **Aujourd'hui**, **Planning** et **Courbes**, tant que la plage affichée la couvre : sur **Hier** pour une mesure de la veille, sur **Semaine** seulement tant que c'est celle du jour. Les autres mesures restent affichées. Corriger la mesure dans **Ma maison › Données** (**Estimer** ou **Recalculer**) comble le trou.
- **Semaine** : un tableau d'une ligne par jour (météo, production, batterie, achat dont heures pleines, surplus, appareils) ; touchez un jour pour déplier son détail (appareils et leurs heures, avertissements, **Voir le détail**). Sur téléphone, le tableau garde le jour, la production, la batterie et l'achat, le reste est dans le détail. Puis les courbes de la semaine.

![La semaine dans Courbes](../images/fr/curves-week-desktop-light.png)

## Ma maison

Votre maison en phrases, en quatre onglets. Touchez une ligne : son réglage s'ouvre seul, avec son propre bouton **Enregistrer les réglages** (par le bas de l'écran sur téléphone, dans une fenêtre sur ordinateur).

![Ma maison](../images/fr/home-desktop-light.png)

- **L'essentiel** : votre priorité (payer le moins cher, consommer mon soleil…), votre contrat, votre raccordement (monophasé ou triphasé), vos panneaux et votre batterie : voir [Tarifs](tariffs.md), [Votre maison et ses règles](your-home.md#maisons-en-triphasé) et [Batterie](battery.md).
- **Appareils** : les appareils placés au meilleur moment, puis, repliés, ceux seulement suivis (souvent de nombreuses prises, avec un champ de recherche), la production, le réseau et la batterie, et les appareils que Home Assistant propose mais que WattSlot ne suit pas encore ; **Ajouter un appareil** et **Relire Home Assistant**. Chaque appareil ouvre sa fiche : ses règles (voir [Votre maison et ses règles](your-home.md)), puis, repliés, ses **capteurs, nom et type**, avec les points à vérifier et **Retirer de ma maison**.
- **Données** : le contrôle des données de vos compteurs. Un compteur qui compte plus que la maison ne peut tirer (une coupure du capteur comptée comme une remise à zéro : des milliers de kWh en une heure) est corrigé automatiquement : recalculé sur le relevé brut tant qu'il est gardé (trois jours), sinon écarté, et le calcul comme les courbes l'ignorent. Chaque correction s'ouvre dans une feuille : ce qui s'est passé, ce qui a été fait, et les autres choix (recalculer, estimer d'après les heures voisines, écarter, annuler). Les données d'origine ne changent jamais. Corriger ici répare aussi les courbes du jour : **Recalculer** et **Estimer** comblent le trou laissé par une mesure impossible, **Écarter** le laisse ; les totaux du jour suivent. **Analyser une période** contrôle un compteur ou tous, sur les jours que vous choisissez.

  ![L'onglet Données](../images/fr/home-data-desktop-light.png)

- **Avancé** : **Reprendre les règles des tâches de Home Assistant**, puis **Modèles prêts à l'emploi**, **Sauvegarder ou partager** (exporter ou importer votre maison dans un fichier), **Graphe de la maison** et **Bibliothèque d'appareils** (pour les curieux), et le lexique.

## Assistant

**Discuter avec l'assistant** et le branchement de l'**assistant vocal** : voir [Assistant vocal](assistant.md).

![Assistant](../images/fr/assistant-desktop-light.png)

## Réglages

![Réglages](../images/fr/settings-desktop-light.png)

- **Notifications** : quels messages, sur quel appareil, heures de silence ([Notifications](notifications.md)).
- **Calcul et données** : le calcul automatique, chaque heure à une minute donnée (59 par défaut), ou à la main ; la liste de tâches de Home Assistant dont les tâches deviennent des demandes ; l'**entité météo** de Home Assistant (facultative), lue à chaque calcul pour le temps et les températures prévus ; la durée de conservation de l'historique par heure (15 mois par défaut). Une durée plus courte retire l'historique plus ancien de WattSlot la nuit suivante, après confirmation ; il reste dans Home Assistant, et une durée plus longue le reprend de là (cela peut prendre du temps). Avec l'application de Home Assistant, cette durée se règle dans ses options. En dessous, **Capteurs dans Home Assistant** (expérimental, désactivé par défaut) publie la prévision de consommation de la maison ([Capteurs](sensors.md)).
- **Langue et affichage** : six langues, cinq thèmes (Ivoire, Graphite, Océan, Prairie, Crépuscule) ou **Automatique**, qui suit le mode clair ou sombre de votre appareil, et la **devise** de vos prix et de vos coûts. Par défaut, celle de Home Assistant (Paramètres › Système › Général) ; en changer ne convertit pas les prix déjà saisis.
- **État de l'application** : ce qui ne va pas, s'il y a lieu, et comment le corriger ; la version, et s'il en existe une nouvelle ; les liens pour soutenir le projet ; les ressources utilisées (processeur en moyenne sur 15 minutes, mémoire, données sur disque, espace libre de ce disque et écritures sur ce disque) ; un rapport à joindre à un signalement ([Dépannage](troubleshooting.md)).
- **Connexion à Home Assistant** (mode autonome).
- En bas, **Version stable**, avec **Donner mon avis** (un formulaire tout prêt sur GitHub), et **Soutenir WattSlot** (GitHub Sponsors et Ko-fi).

![État de l'application](../images/fr/status-desktop-light.png)
