# Les écrans

*[English version](../screens.md) · [Guide d'utilisation](README.md)*

WattSlot 1.1.0 a une nouvelle interface : quatre écrans, **Planning**, **Bilan**, **Appareils** et **Suivi**, plus les **Réglages** et un volet **Assistant**. Le menu est en haut sur un ordinateur, en bas sur un téléphone. Vos données, vos réglages et votre plan sont les mêmes qu'avant.

L'ancienne interface reste disponible quelque temps : **Réglages › Affichage › Interface › Ancienne interface**. Ses écrans sont décrits dans [L'ancienne interface](classic-screens.md), avec [la nouvelle place de chaque chose](classic-screens.md#où-le-trouver-dans-la-nouvelle-interface).

Trois choses sont toujours à portée :

- **Faire tourner** demande un appareil (dès que possible, tel jour, avant telle heure). Choisissez l'appareil, puis quand. Un appareil déjà demandé peut recevoir un cycle de plus, ou vous modifiez une de ses demandes en attente. Les demandes elles-mêmes se suivent dans Planning. Vous pouvez en faire plusieurs à la suite : le planning se recalcule une seule fois, quand vous quittez **Faire tourner** ou la liste des demandes, après deux minutes sans geste, ou dès que vous touchez **Calculer maintenant**. D'ici là, l'en-tête affiche **Recalcul automatique prévu**. Le résultat y reste ensuite affiché (**2 demandes placées**, **1 demande sans créneau**) jusqu'à ce que vous le touchiez : il ouvre la liste, où ces demandes sont encadrées.
- **Données à jour**, en haut, dit si les chiffres sont fiables ; une couleur et d'autres mots signalent un problème. Touchez-le pour voir quatre âges distincts (mesures instantanées, mesures historiques, prévisions météo, planning) et deux actions, chacune à côté de ce qu'elle met à jour : **Rafraîchir** relit les mesures déjà reçues, **Recalculer** calcule un nouveau plan. Rafraîchir ne change jamais le plan. Pendant un calcul, même lancé depuis un autre appareil, l'en-tête affiche **Calcul du planning…**, puis l'écran se met à jour seul ; **Planning non recalculé** signale un échec.
- **Assistant** ouvre l'assistant à côté de l'écran que vous regardez : voir [Assistant](assistant.md).

## Planning

### Maintenant

![Maintenant, sur un ordinateur](../images/fr/now-desktop-light.png)

- **Le temps** au dernier relevé, si une entité météo est choisie, et **le coût** prévu aujourd'hui : touchez-le pour son détail.
- **À venir** : ce qui reste aujourd'hui, dont les appareils à lancer et la charge complète de la batterie à décider. À partir de midi s'y ajoutent les départs de la nuit qui suit et une charge complète qui ne concerne que demain. Avant midi, regardez demain dans **Journée**. Un équipement sans capteur que vous avez annoncé y est aussi, hachuré, jusqu'à son heure de départ : **Modifier l'annonce** l'ouvre dans **Demandes**. Choisissez-en un pour voir son heure et la raison de cette heure. **C'est lancé** indique que vous l'avez fait (voir [Quand vous dites « C'est lancé »](#quand-vous-dites--cest-lancé-)) ; **Autre horaire** montre les autres départs possibles, laisse choisir une heure ou annuler pour aujourd'hui ; **Me le rappeler** envoie une notification au bon moment.
- **La maison en ce moment** : soleil, maison, batterie et réseau, relus toutes les 10 secondes. WattSlot montre la dernière valeur reçue par Home Assistant : un capteur qui envoie une mesure par minute change une fois par minute. La ligne sous la maison donne l'âge du dernier relevé. **≈** signale une moyenne : sans capteur de puissance, WattSlot déduit la puissance du compteur d'énergie, sur 15 minutes au plus. Pour voir la puissance elle-même, déclarez-la pour le réseau et la batterie dans le tableau Énergie de Home Assistant. Touchez l'un d'eux pour son détail.
- **Vos panneaux sur le toit** : une fois leur nombre indiqué (voir [Panneaux sur le toit](your-home.md#panneaux-sur-le-toit)), le toit montre vos propres panneaux. Chacun se remplit depuis le bas selon ce que produit son installation, par rapport à sa puissance maximale, et glisse d'un relevé au suivant ; la nuit, ils sont tous sombres. Les panneaux d'un même emplacement sont ensemble, un peu à l'écart des autres. Sur ordinateur, survolez un panneau pour lire sa puissance et son pourcentage, cliquez dessus pour ouvrir la fiche de son installation à droite, sans quitter cet écran ; sur téléphone, touchez le toit pour ouvrir la liste des installations.
- **Vos batteries sur la façade** : chaque batterie déclarée a son boîtier près de la porte, tous de la même taille, avec une jauge qui montre sa charge au dernier relevé : rouge jusqu'à 20 %, orange au-dessus, verte dès 70 %, comme dans Home Assistant. Survolez-les pour lire chaque niveau, cliquez dessus pour ouvrir le détail de la batterie à droite ; sur téléphone, touchez-les. Une jauge barrée veut dire qu'il n'y a pas de relevé récent. Au-delà de quatre batteries, la maison montre les quatre premières ; leur nombre est écrit en haut de la mesure **Batterie**, et le détail les liste toutes. La lumière derrière le boîtier dit ce que fait la batterie : elle monte pendant la charge, descend pendant la décharge et entoure le boîtier, en variant doucement, au repos. Sa vitesse ne dépend pas de la puissance. Sans relevé récent de la puissance, pas de lumière ; elle reste immobile si votre appareil demande moins de mouvement ou s'il est trop lent.
- **Le ciel autour de la maison** : la lumière suit le vrai lever et le vrai coucher du soleil, et le ciel le dernier relevé de votre entité météo : nuages, brouillard, pluie, neige, vent. Rien ne bouge si votre appareil demande moins de mouvement. Sur un appareil lent, comme certains écrans connectés, WattSlot dessine d'abord moins finement et moins souvent ce qui bouge. Si cela ne suffit pas, il arrête le mouvement par étapes : le ciel et les feuilles, puis les plantes et la pluie ou la neige, et en dernier la piscine. Voir [Le temps, de jour et de nuit](#le-temps-de-jour-et-de-nuit).
- **Votre piscine** : si une filtration est déclarée parmi vos appareils, une piscine apparaît devant la maison. L'eau n'a pas de courant quand la pompe est arrêtée, et va plus vite d'une vitesse à la suivante. Survolez-la pour lire la puissance et la vitesse de la pompe, cliquez dessus pour ouvrir sa fiche à droite ; sur téléphone, touchez-la. Le courant dans la longueur du bassin dit que la pompe tourne, pas l'état de l'eau. Le vent, lui, ne dessine que de petites rides en travers, même pompe arrêtée.
- **La maison en plein écran** : double-cliquez sur la maison ou le ciel, ou touchez-les deux fois sur téléphone. Les barres du navigateur disparaissent aussi quand il le permet ; sinon, comme sur certains téléphones et dans le panneau de Home Assistant, la maison remplit la fenêtre. Les quatre mesures, les panneaux, les batteries et la piscine ouvrent toujours leur détail, par-dessus la maison. Recommencez pour revenir, ou appuyez sur **Échap**, ou sur **Retour** sur téléphone.
- **Lumière éteinte la nuit** : le soir, la pièce derrière la baie vitrée est éclairée. Pendant vos **heures de sommeil**, elle s'éteint, dans la page comme en plein écran. Activez ces heures dans **Réglages › Heures de sommeil** ; **Éteindre la lumière de la maison**, activé par défaut, s'y coupe pour tous vos écrans à la fois. Ce n'est qu'un dessin : WattSlot ne lit ni ne commande vos vraies lampes.
- **En cours** : ce qui tourne ou vient de s'arrêter. Une pause du programme de cinq minutes au plus compte encore comme en marche.
- **Les problèmes et les avertissements** ne s'affichent pas sous la maison : les problèmes de l'application sont comptés sur **Réglages**, dans le menu, et détaillés dans **Réglages › État** ; les avertissements du plan sont dans **Journée**.
- **Le fil de la journée** : le temps, les courbes du jour (trait plein : mesuré ; pointillé : prévu ; les bandes grises sont les heures creuses) et une ligne par appareil. Chaque courbe est en trait plein jusqu'au dernier relevé de ses capteurs, même au milieu d'une heure ; les totaux et les coûts ne comptent que les heures pleines. Touchez une heure ou un appareil pour son détail. La ligne d'une filtration à plusieurs vitesses a une couleur par vitesse, de la moins à la plus puissante : survolez un bloc, ou touchez-le, pour lire le nom de sa vitesse.

![Maintenant, sur un téléphone](../images/fr/now-phone-dark.png)

### Quand vous dites « C'est lancé »

**C'est lancé** confirme le départ de l'appareil affiché, et de lui seul. Un message dit *Départ confirmé*, avec **Annuler**. L'appareil reste sous vos yeux, *départ confirmé, pas encore détecté*, jusqu'à ce que les mesures le montrent en marche.

Si vous avez touché par erreur, **Annuler le départ** retire la confirmation, sur cet écran ou en touchant le cycle sur la frise, tant que l'appareil n'a pas été vu en marche. La demande et son heure prévue restent comme elles étaient. Pour renoncer à la demande elle-même, utilisez **Annuler la demande**, sous **…**.

Tous les écrans emploient les mêmes mots : *prévu*, *départ confirmé* (vous l'avez dit), *en marche* (les mesures le montrent), *terminé*. Si un appareil en suit un autre qui n'a pas fini, WattSlot demande avant de confirmer.

### Toucher un cycle pour agir

Touchez un cycle sur la frise, ou sa raison sous **À venir** : sa demande est mise en évidence dans **Demandes**, avec son état et ce que vous pouvez faire maintenant. **C'est lancé** et **Autre horaire** sont des boutons ; **…** contient le reste : **C'est terminé**, **Modifier la demande**, **Reporter à demain**, **Annuler la demande**. Ce qu'une action demande encore s'ouvre sur place. Avec plusieurs demandes d'un même appareil, chaque action ne change que celle affichée.

- **Reporter à demain** garde la demande et la retire du plan du jour : elle passe sous **Reportées** et sera replanifiée à partir de demain. **Remettre aujourd'hui** l'y remet. Pour un cycle sans demande, l'action s'appelle **Pas aujourd'hui**.
- **Annuler la demande** y renonce définitivement, après une confirmation. Pendant que l'appareil tourne, **Retirer la demande** fait de même ; l'appareil continue.
- **Demandes**, un onglet du bilan du jour dans **Journée** et dans **Bilan**, donne toutes les demandes du jour affiché : les demandes ouvertes, chacune avec ses horaires, son énergie prévue et ses actions, puis les demandes reportées, terminées et annulées. La pastille de l'onglet compte celles encore ouvertes, reportées comprises. Une demande terminée donne les heures réelles de son cycle, sa durée, son énergie, son autonomie et son coût, et dit s'il est parti à l'heure annoncée ou s'il sort de l'habitude ; touchez-la pour ouvrir ce cycle. L'autonomie est la part de son énergie venue de votre soleil, partagée entre soleil direct et batterie ; ce que la batterie a pris au réseau n'y compte pas. Sans batterie, elle s'appelle *solaire*. L'autonomie et le coût sont calculés d'après les mesures horaires de la maison : ils arrivent une fois l'heure close, et une valeur inconnue n'est pas affichée. Un cycle qui passe minuit compte en entier le jour de son départ, alors que le bilan du jour s'arrête à minuit. Une demande que vous avez déclarée terminée sans qu'aucun cycle n'ait été mesuré le dit. Quand il ne reste rien à lancer, un bilan réunit les cycles mesurés du jour. Touchez une demande annulée pour relire ce qui était demandé. Sur téléphone, un lien ouvre la liste. Au-delà de sept jours en arrière, l'onglet n'apparaît pas.
- Une demande annulée, ou close sans cycle mesuré, reste sept jours dans **Dernières demandes**, dans les **Cycles** de l'appareil.

### Quand vous dites « C'est terminé »

**C'est terminé**, une fois le cycle touché, clôt la demande et dit à l'application que l'appareil a fini. WattSlot n'attend alors plus : d'ordinaire, il laisse passer une pause du programme avant de le dire terminé (20 à 30 minutes selon l'appareil). Tous les écrans suivent aussitôt, et un appareil qui démarre après celui-ci ne pose plus sa question.

**C'est terminé** ne change aucune mesure : la durée, l'énergie et les statistiques du cycle restent celles du compteur. Rien n'est envoyé à l'appareil. S'il consomme encore, un message le dit et il reste affiché en marche ; il est terminé quand les mesures le disent.

### Journée

La même journée en entier, pour hier, aujourd'hui, demain ou tout jour du calendrier : les courbes d'un côté, le bilan de la journée de l'autre. **Pourquoi ce plan ?** donne l'objectif du calcul et la raison de chaque horaire, dans l'ordre de la journée. L'onglet **Prévu** donne les chiffres et leur fiabilité, puis compare la première prévision, en gris, aux mesures, heure par heure ; aujourd'hui, la courbe continue après la dernière mesure avec la prévision actuelle, en pointillé. Les chiffres du jour donnent deux écarts avec la première prévision : celui déjà mesuré, sur les mêmes heures que la précision constatée, et celui estimé en fin de journée. La première prévision de chaque jour est gardée 90 jours, pour la comparer aux mesures.

**Production solaire favorable de … à …** donne les heures où les panneaux devraient produire au moins la moitié du maximum de ce jour-là. Elle ne dit rien du ciel : ces heures existent aussi un jour nuageux.

![Journée](../images/fr/day-desktop-light.png)

### Semaine

Une ligne par jour : le temps et les températures, le soleil attendu et ses heures favorables, les appareils à lancer et le plus haut niveau de la batterie. Un appareil sans capteur dont vous avez annoncé la marche y figure sur des hachures violettes : c'est vous qui l'avez dit, WattSlot ne le place pas. Ses heures passées, il s'affiche avec « ≈ », à l'heure où la consommation de la maison est montée, ou « Non confirmé » si rien ne le montre ; une marche estimée que vous n'aviez pas annoncée y figure aussi, hier et aujourd'hui. **Courbes** et **Tableau** montrent la même semaine autrement. Le jour touché s'ouvre à côté de la liste.

![Semaine](../images/fr/week-desktop-light.png)

## Lire les graphiques

Un **ⓘ** à côté d'un titre ouvre une courte explication : touchez-le, ou survolez-le.

Touchez le nom d'une courbe ou d'une couleur, au-dessus d'un graphique, pour la masquer ; touchez-le de nouveau pour la remettre. L'échelle du graphique ne bouge pas, et les chiffres sous votre doigt laissent de côté ce qui est masqué. Touchez une heure pour ouvrir son détail : pour l'heure en cours, ce qui est déjà mesuré est à côté de la prévision sur les mêmes minutes (« ≈ » : celle de l'heure entière, répartie également), puis de celle de l'heure entière. *Mesuré* et *Prévu* ne sont pas des courbes à part : ils expliquent les traits, et restent.

## Bilan

Ce qu'ont coûté une **journée**, une **semaine**, un **mois** ou une **année**, face à ce qu'ils auraient coûté sans le soleil ni la batterie, et d'où venait l'énergie de la maison.

![Bilan d'une journée](../images/fr/report-desktop-light.png)

- **Le détail** a un onglet pour la consommation, la courbe, le coût, les appareils, la prévision face à ce qui s'est passé et, pour un jour, ses demandes.
- Un montant de moins d'un centime s'écrit *< 0,01 €* ; *0,00 €* veut dire que rien n'a été payé. Chaque montant est arrondi à part : la somme des lignes peut différer du total d'un centime.
- Sous la maison, **Production solaire** dit ce que les panneaux ont produit et où c'est allé : consommé en direct, vers la batterie, vers le réseau. La maison montre ce qu'elle a consommé : *Soleil en direct* n'est donc qu'une partie de la production.
- Le bilan d'aujourd'hui compte les heures mesurées, puis la prévision jusqu'à minuit : c'est la **Fin de journée estimée**. **Mesuré** ne garde que les heures mesurées, dans tous les onglets sauf la prévision ; il donne alors les mêmes chiffres que la colonne du jour dans le mois.
- Une semaine, un mois et une année ne comptent que des mesures. Le jour ou le mois **en cours** a un contour en pointillé, et dit jusqu'à quand il est mesuré ; les hachures sont pour les mesures absentes.
- Quand le coût dépasse ce qu'il aurait été sans soleil ni batterie, la phrase dit ce que vaut le chiffre : *pour l'instant*, *prévus sur la journée*, *sur la journée* ou *sur les heures mesurées* quand il en manque. La charge de la batterie depuis le réseau n'est donnée comme cause que si elle explique l'écart à elle seule, sans aucune heure manquante.
- **Comment c'est calculé** donne les prix et les heures derrière les chiffres.
- Ce qui n'est pas mesuré est écrit comme tel : les heures sans mesure sont absentes des totaux et comptées, jamais estimées sans le dire.
- **Appareils** donne, pour chaque appareil mesuré, ce qu'il a payé au réseau et ce que le soleil et la batterie lui ont économisé. La barre entière est ce qu'il aurait coûté sans eux. *Reste de la maison* est ce qui n'est pas mesuré séparément. La vente d'électricité et la recharge de la batterie sur le réseau ont leur ligne : le total est donc l'économie affichée à gauche.
- **Consommation non attribuée**, dans l'onglet des appareils, est ce que la maison a consommé sans qu'aucun appareil suivi ne l'explique. Un graphique montre à quelles heures elle tombe (les mois, pour une année), et WattSlot la répartit d'après les habitudes de la maison :
  - *Consommation de fond* : le niveau des heures calmes, jour et nuit, avec sa puissance moyenne ;
  - *Consommation récurrente* : ce qui revient aux mêmes heures, au moins un jour sur quatre ou presque chaque semaine le même jour ;
  - *Pics ponctuels* : une hausse nette à une heure inhabituelle ;
  - *Autres consommations* : les petits écarts au-dessus du fond, dont les habitudes trop faibles pour être reconnues.

  C'est une estimation, faite sur les 28 jours mesurés les plus proches, avant et après : celle des deux dernières semaines peut encore bouger un peu, jamais le total. WattSlot ne devine pas quel appareil consomme. Il faut 14 jours mesurés ; en dessous, seul le total est donné.
- Une journée garde ses mesures aussi longtemps que l'historique horaire (15 mois par défaut).

## Suivi

Ce que le soleil et la batterie rapportent, et si les prévisions sont fiables, dans le temps. Tout l'écran suit le **jour**, la **semaine**, le **mois** ou l'**année** choisis ; toucher une barre choisit aussi sa période. Le jour choisi vous suit d'une vue à l'autre : depuis le 29 décembre, **Semaine**, **Mois** et **Année** s'ouvrent sur sa semaine, son mois et son année, et **Jour** y revient. Un contour marque la période ouverte, un fond gris le jour ou le mois lu.

- **Rentabilité** : ce qui a été économisé sur la période, puis la part du prix de l'installation couverte à sa fin. Ce prix et les aides se saisissent dans **Réglages › Prix de l'installation**. La ligne *À ce jour* ne suit pas la période.
- L'économie est celle de **Bilan** : ce que la maison aurait payé au réseau aux mêmes heures, moins ce qu'elle a payé. Elle compte depuis la première mesure de WattSlot : ce que l'installation a rapporté avant n'est pas connu.
- L'année où le prix sera couvert vient des douze derniers mois. Elle n'est donnée qu'une fois ceux-ci mesurés presque en entier, et reste un ordre de grandeur : les prix et les habitudes changent.
- **Fiabilité des prévisions** : chaque jour fini, sa première prévision est comparée aux mesures pour le soleil, la maison et la batterie. Le jour prend le niveau de la moins bonne des trois.
- L'encadré à droite de la note dit, pour un jour moyen ou faible, **ce qui a le plus pesé** et pourquoi, d'après les mesures des heures où l'écart s'est creusé : un appareil qui a tourné sans que ce soit prévu, une charge de la batterie absente de la prévision… Sans fait connu, il dit *Cause inconnue*. **Détail** ouvre toutes les causes du jour, comme dans **Bilan**. Sur les graphiques, un trait marque les heures concernées de chaque critère moyen ou faible. Ces faits sont montrés côte à côte : WattSlot ne dit pas que l'un a provoqué l'autre.
- Sur une semaine, un mois ou une année, l'encadré nomme le critère nettement en tête, et les barres donnent le nombre de jours moyens ou faibles où chacun des trois a donné la note. Aucun n'est nommé en dessous de quatre jours. Dessous, un graphique pour chacun : heure par heure pour un jour, jour par jour pour une semaine ou un mois, mois par mois pour une année. Un ▾ marque les jours où il a donné la note ; touchez une barre pour lire les trois ensemble.
- Un écart de batterie peut venir de la prévision du soleil ou de la consommation : la batterie les suit. Le détail heure par heure est gardé 90 jours.
- **Précision selon la confiance initiale**, celle de la première prévision du jour, dit si une confiance élevée valait mieux qu'une faible. Aucun pourcentage n'est donné en dessous de 14 jours.
- Le bilan et la fiabilité de chaque jour sont gardés pour de bon, même une fois l'historique horaire supprimé. Les jours sans première prévision restent *pas jugés* : rien n'est reconstruit.
- Sans panneaux ni batterie, l'écran montre le coût de chaque période à la place des économies.

## Appareils

Les appareils que WattSlot sait placer sous **Pilotables**, les autres sous **Suivis**, ceux que rien ne mesure sous **Sans capteur**, puis ce qui produit et stocke. Pour chacun, son énergie aujourd'hui ou sur 30 jours. Un appareil à durée de fonctionnement à placer, comme une filtration de piscine, n'a pas de cycle : sa fiche montre sa puissance au fil de la journée, une couleur par vitesse.

![Appareils](../images/fr/devices-desktop-light.png)

**Des appareils derrière un autre.** Dans Home Assistant, un appareil du tableau Énergie peut avoir un *appareil en amont* : un onduleur et l'ordinateur branché dessus, par exemple. WattSlot lit ce lien tout seul, il n'y a rien à régler. Dans **Appareils** et **Bilan**, l'ordinateur est placé sous l'onduleur, relié par un trait, et son énergie ne compte qu'une fois dans les totaux et dans la *consommation non attribuée*.

- La fiche de l'onduleur donne la **consommation non détaillée** : ce qu'aucun des appareils branchés derrière n'explique. Ce peut être des appareils non suivis, sa propre consommation et ses pertes.
- Montré sans son appareil en amont (autre onglet, recherche), un appareil dit dans lequel il est *inclus*.
- `≥` devant une énergie : l'appareil en amont n'était pas mesuré, et le chiffre n'additionne que ceux branchés derrière. C'est un minimum.
- *Il manque au moins … pendant ses heures sans mesure* : l'appareil en amont n'a pas été mesuré tout le temps ; son énergie est la sienne, et le manque connu vient de ceux branchés derrière.
- *Mesures à vérifier* : les appareils branchés derrière comptent plus que celui en amont. Rien n'est corrigé.
- Home Assistant ne garde que le lien actuel : les jours, mois et années passés le suivent aussi, même si l'appareil était alors branché ailleurs.

**Inchangé depuis le…** Un compteur qui avançait presque chaque jour, puis plus du tout pendant 14 jours, est peut-être figé : vérifiez son capteur dans Home Assistant. L'appareil peut aussi être simplement débranché. Ses mesures sont gardées telles quelles. Sa consommation est alors dite inconnue, pas nulle.

**Puissance inhabituelle** Un cycle récent a pris nettement plus ou moins de puissance que d'habitude : l'appareil passe en tête de sa liste, mis en évidence, et les pastilles de son onglet et d'**Appareils** le comptent. Ouvrez-le et dites si c'est normal : la pastille disparaît, comme au bout de 7 jours sans réponse. La pastille d'**Appareils** additionne celles de ses onglets, et prend la couleur d'alerte dès qu'un appareil est à vérifier ; sinon, elle dit seulement qu'une consommation attend d'être identifiée. Une durée inhabituelle seule ne se voit que parmi les cycles de la fiche : elle dépend de l'usage. La notification [Cycle inhabituel](notifications.md) prévient votre téléphone.

Touchez un appareil pour ouvrir sa fiche :

- **Normal ?** compare son dernier cycle à ses cycles habituels : forme, durée, énergie et puissance.
- **Cycles** liste les cycles, par jour. Un **cycle détaillé** a sa courbe mesurée. Un **cycle reconstitué** vient de l'historique horaire : ses heures sont à l'heure près et il n'a pas de courbe.
- Un cycle qui vient de s'arrêter y est dès que sa fin est certaine : environ une demi-heure après la chute de puissance, aussitôt si vous avez dit **C'est terminé**. D'ici là, **Normal ?** et **Cycles** disent *Analyse en attente de finalisation*, avec des chiffres provisoires, et la page se met à jour d'elle-même.
- **Mois** donne l'énergie, le coût et le nombre de cycles de chaque mois et des derniers jours. `≥` veut dire *au moins* : une partie des mesures manque. Un mois sans cycle connu le dit, au lieu d'afficher zéro.
- **Carnet** garde ce dont vous voulez vous souvenir : une réparation, un nettoyage, un cycle inhabituel. Une note vaut pour un jour ou pour **Plusieurs jours** ; si l'appareil a tourné plusieurs fois ce jour-là, vous pouvez choisir le cycle. **Cycles** montre les notes d'un cycle et de sa journée, et **Normal ?** celles qui vont avec le dernier, y compris une période finie la veille. Une note n'explique rien d'elle-même et n'arrête jamais une alerte : seuls votre réponse dans **Normal ?** ou un **Défaut** noté sur un cycle le font.
- **Réglages** contient ses règles (voir [Votre maison et ses règles](your-home.md)), ses capteurs, son nom et son type.

**Dire ce qu'est un appareil.** Un réfrigérateur, une télévision ou une table de cuisson que le plan ne déplace pas a son propre **Type d'appareil**, avec son icône, dans **Réglages**, **Capteurs, nom et type**. La liste est rangée par famille et se cherche avec les mots de tous les jours (*frigo*, *clim*). Seuls le libellé du type et l'icône changent : les capteurs et les réglages sont conservés, et le plan n'en tient pas compte. Dans l'application, l'**Assistant** s'en sert : *« Combien ont consommé mes télés hier ? »* donne chaque téléviseur et leur total.

- Quand le nom de vos appareils dit ce qu'ils sont, **Appareils** porte leur nombre et affiche *Types proposés pour X appareils*. Un appareil à vérifier passe devant ce nombre, seul. **Voir les propositions** les liste : décochez ceux à laisser inchangés, touchez une ligne pour choisir un autre type, puis **Appliquer**. Rien n'est enregistré avant, et un appareil laissé inchangé n'est plus proposé. **Ne plus proposer de types** retire ce message pour de bon.
- Les autres, dont le nom ne dit pas ce qu'ils sont, se trouvent sous les propositions, dans **Autres appareils** : **Choisir un type** pour ceux que vous connaissez, puis **Appliquer**. Plus tard, *X appareils en « Autre consommation »*, en haut de **Suivis**, ouvre la même liste. Un appareil peut y rester, par exemple une prise qui change d'usage. Le type se choisit aussi dans la fiche de chaque appareil.

**Des équipements sans capteur.** Une climatisation ou un four que rien ne mesure se déclare sous **Sans capteur** : un nom, un type et ses heures habituelles. WattSlot lui attribue alors une part de la *consommation non attribuée*. Le total de la maison ne change jamais.

- Quand une consommation revient souvent aux mêmes heures, l'onglet **Appareils** de **Bilan** la montre et demande si vous connaissez l'équipement. WattSlot ne devine pas lequel : vous l'identifiez, vous la rattachez à un équipement déjà déclaré, ou vous l'ignorez. Tant que vous n'avez pas répondu, **Appareils** porte une pastille sur tous les écrans ; elle ouvre **Sans capteur**, où la suggestion attend. Les consommations ignorées sont listées en bas de **Sans capteur**, où vous pouvez les faire proposer à nouveau.
- **La frise le montre aussi**, avec des hachures. Aux heures à venir, « d'habitude, 4h à 6h » donne la part de cet équipement que la courbe prévue contient déjà : WattSlot n'a pas choisi ces heures et ne lance rien. Une fois l'heure mesurée, le bloc donne l'estimation du jour, ou disparaît si l'habitude ne s'est pas vue. Plusieurs équipements aux mêmes heures partagent une ligne.
- **Dire ce qui tournera un jour donné.** Vous êtes absent demain, ou vous cuisinez à midi au lieu du soir ? Dans **Journée**, onglet **Demandes**, sous **Sans capteur**, choisissez **Ne tournera pas**, **Tournera** ou **Autre horaire**, pour aujourd'hui ou l'un des six jours suivants. Toucher son bloc hachuré sur la frise y mène aussi. La consommation prévue change et le plan est recalculé ; **Annuler mon choix** revient en arrière. L'énergie est celle des jours récents où il a tourné, à proportion des heures choisies. Le choix ne vaut que pour ce jour : les habitudes ne changent pas, et WattSlot ne commande pas l'équipement. Ensuite, les mesures ont le dernier mot : WattSlot cherche sa consommation aux heures annoncées, sinon à ses heures habituelles, et n'attribue rien si elle ne s'y voit pas.
- Une estimation est toujours marquée ≈ et hachurée. Elle porte sur les jours où l'habitude est visible : les autres jours, rien n'est attribué à l'équipement. Quand deux équipements ont les mêmes heures et que rien ne les départage, leur consommation reste sur une ligne commune, *répartition inconnue*.
- Par défaut, l'estimation commence aujourd'hui. Elle peut aussi porter sur les 28 derniers jours, ou commencer à une date : WattSlot montre d'abord ce qui changerait. Un équipement qui ne sert qu'une partie de l'année peut avoir ses mois. L'estimation d'un jour peut s'affiner pendant 28 jours, puis elle ne bouge plus.
- Changer ses heures vaut à partir d'aujourd'hui, sauf si vous choisissez **Aussi au passé**. Supprimer l'équipement garde ses estimations passées, sauf si vous choisissez de les retirer ; aucune mesure n'est jamais supprimée.
- Si un appareil suivi le mesure déjà, une prise mesurée par exemple, indiquez lequel : il s'affiche dessous, sans énergie à son nom, et rien n'est compté deux fois.
- Le jour où vous posez un capteur, **Relier un capteur** remplace l'estimation dès sa première mesure. L'équipement passe alors dans **Suivis** et garde son historique. Si le capteur s'interrompt, WattSlot le dit et ne revient pas à l'estimation.

Ces estimations ne servent qu'aux bilans et à l'assistant : le planning ne les utilise pas, sauf ce que vous annoncez pour un jour. Il s'appuie sur la consommation mesurée : une habitude qui commence ou s'arrête, comme un chauffage chaque matin, est suivie en une à deux semaines, que vous déclariez l'équipement ou non.

## Réglages

Tout est sur une page, avec un champ de recherche.

![Réglages](../images/fr/preferences-desktop-light.png)

- **Électricité** : votre [contrat](tariffs.md), votre **priorité** (coût le plus bas, autonomie…), votre raccordement, le **prix de l'installation** pour **Suivi**.
- **Installation** : **votre maison** (panneaux solaires, [batteries](battery.md)), **règles d'un appareil**, **ajouter un appareil**.
- **Préférences**
  - **Notifications** : quels messages, sur quel appareil, quand rester en silence ([Notifications](notifications.md)).
  - **Heures de sommeil** : un début et une fin communs à toute la maison, les notifications en silence pendant ce temps, et la lumière éteinte dans la maison de **Maintenant** ([Notifications](notifications.md)).
  - **Assistant** : qui répond, et la mise en place de l'assistant vocal ([Assistant](assistant.md)).
  - **Affichage** : l'**interface**, six langues, cinq thèmes (Ivoire, Graphite, Océan, Prairie, Crépuscule) ou **Automatique**, qui suit le mode clair ou sombre de votre appareil, et la devise. L'interface, la langue et le thème sont gardés dans chaque navigateur.
- **Système**
  - **État** : ce qui ne va pas, s'il y a lieu, et comment le corriger ; la version ; les ressources utilisées ; le rapport à joindre à un signalement ([Dépannage](troubleshooting.md)).
  - **Données** : la vérification de vos compteurs. Une mesure impossible (une coupure comptée comme des milliers de kWh) est corrigée ou écartée ; chaque correction peut être vue, changée ou annulée, et les données d'origine ne sont jamais modifiées.
  - **Calcul** : quand le plan est calculé, la liste de tâches de Home Assistant et l'entité météo à lire, la durée de l'historique horaire (15 mois par défaut ; une durée plus courte retire les heures plus anciennes de WattSlot, pas de Home Assistant), et les [capteurs](sensors.md) publiés dans Home Assistant.
  - **Home Assistant** : la connexion (mode autonome).
  - **Sauvegarde** : exporter ou importer votre maison dans un fichier.
- **Autres**
  - **Outils avancés** : modèles prêts à l'emploi, graphe de la maison, bibliothèque d'appareils.
  - **Aide et soutien** : **Nouveautés**, version par version, **Donner mon avis**, soutenir le projet, et le glossaire.

## Quoi de neuf ?

Après une mise à jour qui apporte quelque chose de visible, une fenêtre la résume à la première ouverture de WattSlot dans chaque navigateur. Une fois fermée, elle ne revient pas. Pour la relire, ou voir ce qu'apportaient les versions précédentes : **Réglages › Aide et soutien › Nouveautés**. Elle fonctionne sans connexion à Internet ; seul le lien vers les notes détaillées mène à GitHub.

## Le temps, de jour et de nuit

Avec une entité météo, chaque heure affiche le temps que Home Assistant lui donnait : le relevé pour une heure passée, la prévision pour les autres. Un ciel dégagé s'écrit soleil ou nuit claire d'après le vrai lever et le vrai coucher du soleil, au lieu réglé dans Home Assistant, quel que soit le mot du service météo. Une heure sans relevé ni prévision reste vide.

La maison de **Maintenant** utilise le même relevé. Le vent est celui du moment, donné par l'entité météo si elle indique une vitesse. Dès 5 km/h, l'olivier et les plantes bougent et le vent ride la piscine, de plus en plus quand il forcit. Dès 20 km/h, des feuilles passent, douze au plus. Sans vitesse, ni les plantes, ni la piscine, ni les feuilles ne bougent, même quand la météo dit que le temps est venteux. La force de la pluie ou de la neige n'est pas mesurée : elle vient du mot du relevé (pluie ou averses) et de la quantité prévue pour l'heure. Sans entité météo, seule la lumière change. La baie un peu plus chaude la nuit fait partie du dessin : WattSlot ne sait rien de vos lumières.
