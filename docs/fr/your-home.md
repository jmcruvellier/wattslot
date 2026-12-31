# Votre maison et ses règles

*[English version](../your-home.md) · [Guide d'utilisation](README.md)*

Les règles de chaque appareil sont sur sa fiche dans **Appareils** (onglet **Réglages**) ; votre priorité, votre contrat, votre raccordement, vos panneaux et vos batteries sont dans **Réglages**. Un modèle prêt à l'emploi règle presque tout d'un coup ; ajustez ensuite ce qui diffère chez vous.

## Ce que WattSlot fait de chaque équipement

Le **type** d'un équipement décide de ce que le plan peut en faire, par son **comportement** :

| Comportement | Équipements typiques | Ce que fait le plan |
|---|---|---|
| **Cycle à démarrer** | Lave-linge, sèche-linge, lave-vaisselle | Choisit le meilleur départ d'un programme, d'après son énergie et sa durée habituelles (apprises dans l'historique) |
| **Besoin d'énergie avant une échéance** | Chauffe-eau, voiture électrique | Fournit une énergie donnée avant une heure, sans dépasser une puissance (d'un coup ou par paliers) |
| **Durée de fonctionnement à placer** | Pompe de piscine | Place un nombre d'heures par jour, selon la saison, quand le soleil produit le plus |
| **Stockage** | Batterie de la maison | Charge et décharge autour du plan (voir [Batterie](battery.md)) |
| **Production** | Panneaux solaires | Donne la prévision |
| **Échanges avec le réseau** | Votre compteur | Mesure vos achats et votre surplus |
| **Consommation seulement suivie** | Réfrigérateur, télévision, le reste | Mesurée, comptée dans la consommation, jamais placée |

Décochez **Pris en compte par le calcul** sur un équipement pour seulement le suivre.

## Quand un cycle est dû

Un cycle (lave-linge…) est placé un jour où quelque chose le demande :

- **Une demande** : **Faire tourner**, *dès que possible* ou à une date. **Date** dit le sens de cette date : *Ce jour-là* (par défaut) fait tourner le cycle ce jour-là, au meilleur moment ; *Au plus tard ce jour-là* le laisse tourner dès aujourd'hui, le meilleur jour d'ici cette date, mais pas le jour d'une demande « au plus tard » plus tôt du même appareil : des demandes étalées sur les jours suivants le restent. Avec **Terminé avant**, le cycle finit avant l'heure donnée : le jour choisi (pour une demande « au plus tard », lave-vaisselle demandé le soir, au plus tard demain et fini avant 19h : ce soir, la nuit ou demain au soleil), le jour où il tourne sinon ; si aucun créneau ne le permet, le plan place quand même le cycle et le signale. Planning les montre : voir [Écrans](screens.md).
- **Une liste de tâches de Home Assistant** : choisissez la liste dans **Réglages › Calcul** ; une tâche comme « lancer le lave-linge », avec une échéance, devient une demande.
- **Une récurrence**, dans les **Règles du cycle** de l'équipement : tous les N jours depuis le dernier cycle, certains jours de la semaine, ou une règle avancée (format iCalendar). Les tâches récurrentes de Home Assistant pour cet équipement sont alors ignorées.

Autres règles du cycle :

- **Démarre après la fin de** un autre équipement : le sèche-linge après le lave-linge, le même jour.
  - **Au plus tard** tant d'heures après sa fin : pour que le linge mouillé n'attende pas. Le calcul garde les deux cycles proches ; si la limite ne peut pas être tenue, l'équipement est placé au plus près et un avertissement du plan le dit. Vide : pas de limite.
- **Peut être reporté de** N jours au plus (2 par défaut) : un cycle en attente peut glisser vers un jour meilleur pour votre objectif. Avec *le coût le plus bas*, le plan compare ce que le cycle coûterait chaque jour : les heures creuses de ce soir, le soleil de demain (compté à 80 %, 70 % au-delà, une prévision pouvant se tromper), la couleur du jour une fois publiée (avant, la moyenne des couleurs). Un cycle reporté dit combien il devrait coûter ce jour-là, contre aujourd'hui.

## Chauffe-eau

Dans la fiche du chauffe-eau, sous **Comportement**, son **Type** : *à résistance* (par défaut) ou *thermodynamique*. Un thermodynamique prend les calories de l'air, et chauffe plus longtemps quand l'air est froid. Pour lui, dites d'où vient l'**air aspiré** (*extérieur*, ou une *pièce intérieure* comme un garage ou une cave), la **sonde de cet air** dans Home Assistant si vous en avez une (sinon la température extérieure de l'entité météo, ou d'Open-Meteo), et son **appoint électrique** : *aucun*, ou *automatique sous* une température. Une fois enregistrés, la fiche montre la **durée de chauffe apprise selon la température de l'air** (*vers 0 °C : environ 3h30 · vers 15 °C : environ 1h30*) : chaque cycle mesuré prend la température moyenne de l'air pendant qu'il tournait, d'après la sonde (statistiques de Home Assistant) ou sinon Open-Meteo (les 92 derniers jours). WattSlot part de la courbe habituelle d'un thermodynamique et se rapproche de vos mesures à mesure que leurs températures s'écartent ; il n'extrapole pas à plus de 5 °C des températures vues. Les cycles mesurés ne remontent qu'à l'installation de WattSlot. Le calcul s'en sert : chaque départ possible du chauffe-eau coûte l'énergie apprise pour la température prévue à cette heure (d'après l'entité météo, sinon Open-Meteo), et le jour d'une chauffe en attente se choisit de la même façon. Le plan pèse alors une chauffe plus sobre aux heures douces contre les heures creuses et le besoin de la batterie, selon votre objectif. Le plan le dit pour chaque chauffe : environ combien de kWh à ce départ, et combien de moins qu'au plus froid de la journée, ou combien de plus qu'à l'heure la plus douce quand le prix, le soleil ou la batterie l'emportent. La durée de chaque chauffe suit la même loi : plus longue à un départ dans le froid, plus courte aux heures douces. Le créneau du planning a la longueur de son départ, et *terminé avant*, les enchaînements et le débordement après minuit en tiennent compte ; le plan la donne aussi (*environ 2,2 kWh et 4 h 40 de chauffe à ce départ*). Avec une sonde, la prévision est recalée sur ce que lirait la sonde : sur les 30 derniers jours, WattSlot compare la sonde à la température extérieure d'Open-Meteo, heure par heure, et apprend comment elle la suit, avec un écart constant pour une sonde qui suit l'extérieur (un abri, un mur au nord), ou amortie pour une pièce qui varie moins (une cave reste vers 11 °C qu'il fasse 0 °C ou 15 °C dehors). La fiche le dit (*La sonde lit en moyenne 3,3 °C de plus que dehors…*). Il faut 7 jours de relevés et la position de la maison dans Home Assistant ; sinon la prévision sert telle quelle. Si la sonde ne mesure pas l'air que respire la pompe, retirez-la de la fiche.

Pour tout chauffe-eau, la fiche règle aussi un **écart entre deux chauffes** : *aucun* (par défaut), ou *au moins* un nombre d'heures (12 proposées). La chauffe suivante ne part alors pas avant cet écart après la fin de la précédente, même à une heure moins chère, y compris une chauffe de la veille qui a débordé après minuit : un cycle fini à 1h ne laisse plus le plan lancer le suivant à 2h, ballon encore chaud. L'écart s'arrête où le cycle tient encore dans la journée, et un départ que vous avez choisi est gardé.

## Contraintes horaires

Pour tout équipement placé, dans ses **Contraintes horaires** :

| Contrainte | Exemple |
|---|---|
| **Interdit** de … à … | Pas de lave-linge entre 22 h et 7 h (le bruit) |
| **Pas avant** … | Lave-vaisselle pas avant 9 h |
| **Terminé avant** … | Voiture chargée avant 7 h |

Une contrainte est stricte par défaut. Cochez **Souple** pour qu'elle soit respectée si possible : sinon, le plan place quand même l'équipement et le signale.

## Besoins d'énergie et durées de fonctionnement

- **Besoin d'énergie avant une échéance** : l'énergie à fournir, la puissance maximale, les heures **Au plus tôt à** et **Avant**, **Par paliers** (tout ou rien à pleine puissance, pour une simple prise marche/arrêt), et **Chaque jour** ou seulement quand une tâche le demande.
- **Durée de fonctionnement à placer** : une ou plusieurs **vitesses** avec leur puissance (éco, silence… pour une pompe à vitesse variable), les **heures minimales par jour** en été, à la mi-saison et en hiver, les jours qu'on peut sauter quand la batterie doit faire sa charge complète, et le nombre de démarrages par jour au plus. Sans vitesse réglée, une seule est utilisée, à la puissance mesurée sur les 30 derniers jours. Une saison réglée sur 0 h ne place aucune heure ces jours-là, même avec un surplus solaire ; au-dessus de 0, le minimum est garanti et des heures peuvent s'ajouter pour absorber un surplus.

## Panneaux

Seulement si le tableau Énergie de Home Assistant n'a pas de prévision solaire : décrivez chaque **champ** (un par orientation) avec sa **puissance crête** (kWc, sur la facture de l'installateur), son **inclinaison** et son **orientation**, plus la puissance maximale de l'onduleur s'il plafonne la production. WattSlot calcule alors une prévision avec Open-Meteo, à l'emplacement (arrondi) de votre Home Assistant. Une intégration de prévision dans Home Assistant (Forecast.Solar, Solcast…) est en général plus juste.

### Panneaux sur le toit

Pour voir vos propres panneaux sur la maison de **Maintenant**, ouvrez **Réglages › Votre maison › Panneaux solaires** et indiquez deux choses de plus pour chaque installation :

- son **emplacement** : terrasse, garage, jardin… Les panneaux d'un même emplacement sont dessinés ensemble, un peu à l'écart des autres. Laissez vide si tous vos panneaux sont au même endroit.
- son **nombre de panneaux**, tous champs réunis.

Chaque panneau se remplit selon ce que produit son installation, par rapport à sa puissance crête, ou à la puissance maximale de l'onduleur si elle est plus petite. Tant qu'une installation n'a pas de nombre de panneaux, le toit garde son dessin habituel. Le toit a la place de dix panneaux, un peu moins avec plusieurs emplacements : au-delà, chaque emplacement garde sa part. La prévision ne dépend pas de ces deux champs.

Pour choisir la place d'un groupe de panneaux, ouvrez l'une de ses installations (cliquez sur un panneau sur ordinateur, ou **Appareils › Soleil › Installations**), puis son onglet **Sur le toit** : en ligne, en colonne ou sur deux rangées, à gauche ou à droite des autres, en haut ou en bas. Quand un emplacement a plusieurs installations, **Ordre dans le groupe** les range comme sur votre vrai toit : choisissez-en une et déplacez-la à gauche ou à droite, ou inversez-les toutes. L'aperçu suit chaque choix, et **Enregistrer** le garde pour tout l'emplacement. Le toit a deux rangées de cinq panneaux : un choix qui ne tient pas avec les autres groupes est barré. Les capteurs, le nom et le type d'une installation sont dans sa carte, dans **Réglages › Votre maison › Panneaux solaires**.

## Maisons en triphasé

> **Expérimental.** Le triphasé a été vérifié sur des maisons simulées et commence seulement à tourner sur de vraies installations. Si quelque chose vous semble faux chez vous, [dites-le-nous](https://github.com/jmcruvellier/wattslot/issues) en joignant le rapport de **Réglages › État**.

Les premiers pas demandent si votre maison est en **monophasé** (par défaut) ou en **triphasé** ; ensuite, cela se règle dans **Réglages › Raccordement**, et l'étape **Triphasé** de la mise en route vous mène à ce qu'il reste à régler. WattSlot lit ce que disent les noms de Home Assistant : quand un capteur ou un appareil nomme une phase (`l1`, `phase 2`, `phase a`, `channel c`…), l'appareil prend cette phase, une nouvelle maison est proposée en triphasé quand au moins deux phases différentes sont nommées, et les compteurs par phase d'un compteur triphasé sont proposés dans la fiche du réseau. Vérifiez ces propositions : un nom peut tromper. En triphasé :

- **Mon compteur additionne les trois phases** (coché par défaut) : ce que vous injectez sur une phase compense ce que vous soutirez sur une autre, comme le font la plupart des compteurs communicants. Décochez si chaque phase est comptée à part.
- La fiche de chaque appareil demande alors sur quelle phase il est **branché** : phase 1, 2 ou 3, les trois phases pour un appareil triphasé (borne de recharge, pompe à chaleur…), ou *Je ne sais pas*. Cela vaut aussi pour chaque batterie et chaque installation solaire.

**Limite de puissance de chaque phase.** Avec la **puissance souscrite** réglée dans **Réglages › Contrat**, chaque phase en reçoit un tiers (4 kVA par phase pour 12 kVA). Le plan évite alors de faire tourner ensemble, sur une même phase, des appareils qui tireraient davantage : il en déplace un à une autre heure. Un appareil triphasé compte pour un tiers sur chaque phase, et la production des installations solaires branchées sur la phase est déduite. Un appareil dont la phase n'est pas renseignée n'est pas limité.

**Consommation de chaque phase.** Par défaut, la limite ne compte que les appareils que le plan place. Pour compter aussi le reste de la consommation de chaque phase, ouvrez la fiche de votre **raccordement au réseau** (onglet **Appareils**, **Capteurs, nom et type**) et ajoutez un **capteur de soutirage pour chacune des trois phases** (compteur triphasé, pince sur chaque phase…), et ceux d'injection si vous en avez ; pour chacun, choisissez la phase qu'il mesure. Gardez le capteur du total s'il existe : les capteurs par phase ne sont jamais comptés deux fois. La phase de chaque installation solaire et de chaque batterie doit aussi être renseignée. WattSlot apprend alors la consommation habituelle de chaque phase dans l'historique, comme il le fait pour toute la maison.

Un appareil qui dépasse sa phase à lui seul reste placé, avec un avertissement dans le plan.

**Batteries.** Dès que la consommation de chaque phase est mesurée, une batterie qui ne compense que sa phase est calculée sur cette phase : voir [Batterie](battery.md#plusieurs-batteries).

**Un compteur qui compte chaque phase à part.** Avec **Mon compteur additionne les trois phases** décoché, et dès que la consommation de chaque phase est mesurée, le coût est compté phase par phase : ce qu'une phase injecte ne compense plus ce qu'une autre soutire. Le plan place alors un appareil sous le surplus de sa propre phase, et le coût, l'énergie achetée et l'énergie vendue du plan sont ceux que le compteur facture. Ce qui n'est sur aucune phase (un appareil ou une installation solaire dont la phase n'est pas renseignée, une batterie qui compense le total) est réparti à parts égales entre les trois. Les courbes montrent alors, heure par heure, ce que les trois phases achètent et vendent ensemble : une heure peut avoir les deux.

**Ce que vous voyez.** Quand le plan est calculé par phase (batteries qui ne compensent que leur phase, ou compteur qui compte chaque phase à part), le détail du réseau dans **Planning** et l'onglet **Prévu** de **Bilan** montrent une carte **Par phase** : ce que chaque phase achète et vend au réseau sur la journée, prévu et, avec des capteurs par phase sur le raccordement au réseau, mesuré jusqu'ici. La courbe de la batterie est alors celle du plan.

**Installations particulières.**

- **Onduleur hybride triphasé** (un seul onduleur pour les panneaux et la batterie, branché sur les trois phases) : choisissez **Les trois phases** pour l'installation solaire et pour la batterie. La batterie compense alors le total de la maison, et la production est répartie à parts égales sur les trois phases.
- **Plusieurs installations solaires de tailles différentes** : la prévision est partagée à parts égales entre les installations, quelle que soit leur puissance. Avec des tailles très différentes sur des phases différentes, le surplus prévu pour chaque phase n'est qu'approché.
- **Un appareil branché sur deux phases seulement** : aucun réglage ne le décrit encore. Laissez **Je ne sais pas** : l'appareil reste planifié, mais il n'est pas compté dans la limite de puissance d'une phase, et l'étape **Triphasé** de la mise en route continue de demander sa phase.
- **3×230 V sans neutre** (chaque appareil est branché entre deux phases) : pas encore couvert. Laissez la maison en **monophasé** : le plan est alors calculé sur le total de la maison, comme pour toute maison en monophasé.

## Objectif

**Le calcul vise** :

| Choix | En bref |
|---|---|
| **Le coût le plus bas** (par défaut) | La facture la plus basse : acheter aux heures les moins chères, consommer le surplus plutôt que le revendre à bas prix |
| **L'autonomie** | Acheter le moins d'énergie possible au réseau, même un peu plus cher |
| **L'autoconsommation** | Consommer sur place le plus de votre production, même s'il faut acheter en heures pleines |
| **Le moins de CO₂** | Acheter quand l'électricité du réseau émet le moins (il faut un capteur d'intensité carbone) |
| **Un compromis** | Des poids libres entre coût, achat, surplus, CO₂ et ménagement de la batterie |

## Modèles, sauvegarde et partage

- **Modèles prêts à l'emploi** règle d'un coup comportements, tarif, objectif et batterie. **Voir ce qui changerait** avant **Appliquer le modèle** : les équipements qu'il ne connaît pas restent tels quels.
- **Sauvegarder ou partager** exporte votre maison et ses réglages dans un fichier lisible, et en réimporte un : pour garder une copie, passer à une nouvelle installation, ou le joindre à un signalement. Votre connexion à Home Assistant n'y figure jamais.
