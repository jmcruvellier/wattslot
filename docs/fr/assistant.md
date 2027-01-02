# Assistant vocal

*[English version](../assistant.md) · [Guide d'utilisation](README.md)*

Posez vos questions sur votre énergie à l'**Assist** de Home Assistant (*« Pourquoi le lave-linge est-il prévu à 11h ? »*, *« Combien les panneaux ont-ils produit hier ? »*, *« La batterie sera-t-elle pleine aujourd'hui ? »*) avec le modèle de langage que vous utilisez déjà : un modèle local sur votre réseau (Ollama, par exemple) ou un service en ligne. WattSlot fournit les réponses par un **serveur MCP** ; le plan, lui, est toujours calculé sans modèle de langage.

**Réglages › Assistant** vérifie le branchement et vous guide pas à pas (**Brancher l'Assist pas à pas**, sous *Pour aller plus loin*). L'écran **Assistant** sert à discuter.

## 1. Brancher WattSlot dans Home Assistant

Dans Home Assistant : **Paramètres › Appareils et services › Ajouter une intégration › Model Context Protocol**, avec l'adresse indiquée dans **Réglages › Assistant** (**Copier l'adresse du serveur MCP**) :

- **Comme application de Home Assistant** : une adresse sur le réseau interne de Home Assistant, que seul Home Assistant peut joindre.
- **En mode autonome** : `http://<adresse de WattSlot>:8100/mcp`, son adresse sur votre réseau local : seuls Home Assistant (et Open WebUI) appellent le serveur MCP, jamais votre navigateur. WattSlot la retient la première fois que vous ouvrez la page depuis votre réseau local, et l'affiche ensuite même depuis l'extérieur ; **Modifier** la corrige.

## 2. Choisir l'agent de conversation

1. Ajoutez un agent de conversation : l'intégration **Ollama** (un modèle sur votre réseau) ou celle d'un service en ligne.
2. Choisissez un modèle qui sait **appeler des outils**, avec une taille de contexte d'au moins **8 192 tokens**.
3. Dans les options de l'agent, choisissez le serveur MCP de WattSlot comme **API LLM**, puis prenez cet agent dans l'Assist.

## 3. Coller le prompt conseillé

**Copier le prompt** dans **Réglages › Assistant** (pas à pas), puis collez-le dans les instructions de l'agent de conversation : il dit au modèle quel outil utiliser pour chaque question et de ne rien inventer. Il existe dans les six langues de l'application.

**Vérifier** confirme que le serveur MCP répond.

Quand une mise à jour de WattSlot apporte de nouveaux outils, copiez à nouveau le prompt et remplacez celui de l'agent : un ancien prompt ne les cite pas.

## Avec Open WebUI

[Open WebUI](https://openwebui.com) peut utiliser directement le serveur MCP de WattSlot, sans passer par l'Assist. Chaque élément a son rôle ; les garder séparés, c'est ce qui garde fiable un petit modèle local :

| Élément | Son rôle | Ce que vous y mettez |
|---|---|---|
| **Prompt système** du modèle | quel outil répond à quelle question, et les règles qui ne se discutent pas | le prompt conseillé, tel quel |
| **Serveur MCP de WattSlot**, comme outil | tout ce qui change : plan, prix, batterie, mesures, demandes | rien à écrire |
| **Skill** (facultatif) | la manière d'expliquer une réponse | quelques lignes courtes |
| **Base de connaissances** (facultatif) | ce qu'est WattSlot : des notions qui ne changent pas | une page documentaire |

1. Dans l'administration d'Open WebUI, ajoutez le serveur MCP de WattSlot comme serveur d'outils (MCP, HTTP « streamable », sans connexion), avec l'adresse copiée depuis **Réglages › Assistant**.
2. Créez un modèle à partir d'un modèle de base qui sait **appeler des outils**, collez le prompt conseillé comme prompt système, et attachez-lui le serveur d'outils de WattSlot.
3. Si vous le souhaitez, attachez un skill et une base de connaissances (ci-dessous).

### Un skill pour les explications

Un skill ajoute des garde-fous sur la *manière* d'expliquer ; il ne redit pas quel outil appeler, c'est le rôle du prompt. Écrivez-le dans la langue de réponse de votre assistant. Un exemple :

```markdown
---
name: wattslot-energy-advisor
description: Améliore l'explication des recommandations WattSlot et évite les conclusions non confirmées par les données.
---

# WattSlot Energy Advisor

Pour expliquer une recommandation WattSlot :

- utiliser uniquement les raisons confirmées par les données retournées ;
- ne pas inventer de causalité à partir d'une situation qui semble logique ;
- distinguer clairement mesure réelle, prévision et recommandation ;
- ne jamais présenter une prévision comme une certitude ;
- si une information demandée n'est pas disponible, le dire sans inventer de valeur ;
- ne jamais affirmer qu'une action a été exécutée si aucun outil ne le confirme.

Répondre de manière courte, naturelle et concrète.
```

### Une base de connaissances pour les notions

Une base de connaissances répond à *« Qu'est-ce que WattSlot ? »*, pas à *« Qu'est-ce qui est prévu aujourd'hui ? »*. Deux règles :

- **Des faits, pas des consignes.** Une page qui dit au modèle quoi faire (*« l'assistant doit consulter le tarif »*) a conduit un petit modèle à citer l'outil dans sa réponse au lieu de l'appeler. Décrivez WattSlot ; ne vous adressez pas au modèle.
- **Rien de ce qui change.** Ni prix, ni niveau de batterie, ni plan du jour, ni demande : tout cela vient du serveur MCP, seule source pour l'état de votre maison.

<details>
<summary>Un exemple de page : « Comment fonctionne WattSlot »</summary>

```markdown
# Comment fonctionne WattSlot

WattSlot est une application de planification énergétique pour Home Assistant.

## Objectif

WattSlot recherche les meilleurs créneaux pour utiliser les équipements de la maison, à partir des données énergétiques disponibles. Selon la configuration, le calcul peut tenir compte de la production solaire prévue, du prix de l'électricité et de ses plages, de la batterie domestique, des contraintes d'horaire et d'énergie des équipements, et des autres consommations planifiées.

## Planification

Le plan est calculé par WattSlot. Il contient les créneaux recommandés des équipements, et des informations sur la batterie. Les prévisions sur lesquelles il s'appuie peuvent évoluer au cours de la journée.

## Recommandation et commande

Une recommandation de WattSlot décrit un créneau proposé. Elle ne veut pas dire que l'équipement a été physiquement démarré : WattSlot recommande, et c'est la personne, ou une automatisation qu'elle a écrite, qui lance l'équipement.

## Données

Certaines données sont plutôt stables : la configuration des équipements, leurs contraintes, les principes de l'optimisation. D'autres changent au fil du temps : le plan du jour, l'état de la batterie, la consommation mesurée, la production solaire constatée ou prévue, le prix de l'électricité, les demandes en cours.
```

</details>

### Avec un petit modèle local, moins de texte marche mieux

Ces choix viennent d'essais répétés des mêmes questions avec un modèle de 4 milliards de paramètres sur une petite machine :

- Une description d'outil plus longue et plus explicite a conduit le modèle à ne plus appeler l'outil et à inventer des prix.
- Ajouter le texte d'un skill à la fin du prompt système n'équivaut pas à un vrai skill, et a dégradé le choix des outils.
- Les questions qui mêlent la base de connaissances et l'état de la maison restent difficiles pour un tel modèle ; allonger le prompt n'a rien arrangé.

Changez une seule chose à la fois, et posez la même question plusieurs fois avant de conclure : ces modèles ne répondent pas toujours de la même façon.

## Exemples de questions

En mode autonome, la discussion avec les agents de Home Assistant est désactivée par défaut (`WATTSLOT_HOME_ASSISTANT_CHAT`, voir [Installation](installation.md)) ; les modèles d'Open WebUI restent disponibles.

La carte de discussion de l'écran **Assistant** propose des questions, par thème, tant que la conversation est vide ; un clic en met une dans la zone de saisie, où vous pouvez la modifier (un autre appareil, un autre jour) avant de l'envoyer.

| Thème | Questions | Ce qui répond |
|---|---|---|
| Aujourd'hui | *Que dois-je faire aujourd'hui ?* · *Quel est le prochain appareil à lancer ?* · *Pourquoi le lave-linge est-il prévu à 11h ?* · *Qu'est-ce qui alimente la maison en ce moment ?* · *Combien va me coûter la journée ?* | le plan du jour, son coût et le prochain appareil, avec ses autres heures de départ possibles ; les mesures du moment |
| Demain et la semaine | *Combien les panneaux produiront-ils demain ?* · *Quel jour de la semaine sera le plus ensoleillé ?* · *Quand sont les heures creuses demain ?* · *Va-t-il pleuvoir demain ?* · *Fera-t-il froid cette nuit ?* · *Quel temps ce week-end ?* · *Météo pour les prochains jours ?* | la prévision, les jours suivants, le tarif (prix heure par heure, heures creuses, couleur du jour) ; avec une entité météo choisie dans **Réglages › Calcul**, son temps, ses températures la plus basse et la plus haute et la pluie, heure par heure aujourd'hui et demain, et l'heure la plus froide de la nuit qui suit |
| Mesures | *Combien les panneaux ont-ils produit hier ?* · *Le lave-vaisselle a-t-il démarré à l'heure ?* | l'énergie mesurée d'un jour, par appareil ; ce qu'a fait chaque appareil par rapport au plan |
| Sur une semaine ou un mois | *Combien les panneaux ont-ils produit ce mois-ci ?* · *Combien de cycles le lave-linge a-t-il faits le mois dernier ?* · *Quel appareil a consommé le plus en octobre ?* | l'énergie mesurée de cette semaine, de la semaine dernière, de ce mois, du mois dernier ou d'un mois nommé, par appareil, et le nombre de cycles de chaque appareil ; les mesures à l'heure sont gardées 15 mois par défaut |
| Demandes et état | *Lance le lave-vaisselle au meilleur moment avant demain soir.* · *Lance le lave-vaisselle pour qu'il soit terminé demain avant midi.* · *Quelles sont mes demandes en cours ?* · *Est-ce que quelque chose ne va pas ?* | vos demandes, les problèmes de l'application |

## Ce que l'assistant peut faire, et ne fait pas

- **Il lit** : le plan d'un jour, son coût et ses explications, la semaine, les mesures, la prévision, le tarif, vos demandes, votre maison et ses problèmes. Avec plusieurs batteries, il connaît la charge et la réserve de chacune ; dans une maison en triphasé, la phase de chaque appareil placé et de chaque batterie, ce que compte votre compteur et la limite de chaque phase.
- **Il fait une seule chose de lui-même** : déposer une demande (*« Lance le lave-vaisselle au meilleur moment avant demain soir »*), après vous l'avoir confirmée. WattSlot l'impose : le premier appel rend seulement la question à vous poser, et la demande n'est déposée que si l'assistant rappelle pour confirmer, dans les dix minutes qui suivent cette question. Si l'appareil a déjà une demande en attente, la question le dit et la nouvelle demande lui ajoute un cycle.
- **Il ne fait jamais** de calcul, ne change aucun réglage et ne pilote aucun appareil. Quand il dit qu'un appareil a démarré, c'est un démarrage que WattSlot a constaté, pas un ordre qu'il a donné : si vous lui demandez si WattSlot a lancé l'appareil, il répond que WattSlot recommande seulement.

## Le volet Assistant

**Assistant** ouvre un volet sur n'importe quel écran ; le bouton est en haut, entre « Données à jour » et « Réglages ». Dans une fenêtre large (dès 1430 px), le volet se place à côté de la page, qui se resserre ; dans une plus petite, il en recouvre une partie. Il sait quel écran, quel jour ou quel appareil vous regardez ; ce contexte, envoyé avec les principaux chiffres de l'écran, est écrit au-dessus de la question et peut être retiré.

- **Il lit seulement.** Depuis ce volet, il ne dépose aucune demande et ne change aucun réglage ; pour une demande, utilisez **Faire tourner**. Un agent de Home Assistant garde par ailleurs les droits que vous lui avez donnés dans Home Assistant.
- **Avec Open WebUI**, la réponse s'affiche au fil de son écriture et peut être arrêtée. **Avec un agent de Home Assistant**, elle arrive d'un seul coup, et cesser d'attendre n'arrête pas l'agent.
- **Les chiffres viennent de WattSlot, pas du modèle.** Quand une question porte sur une énergie, un coût, des cycles, les puissances du moment, ou le plan et la météo d'aujourd'hui ou de demain, WattSlot reconnaît l'appareil et la période, et lit ses propres écrans. Si la question ne demande que ces chiffres, il écrit lui-même la réponse, avec la période et ce qui manque : aucun modèle ne la réécrit, et « Chiffres de WattSlot » s'affiche dessous. Si elle demande plus (« est-ce normal ? »), les chiffres sont joints à la question pour le modèle. « Et le mois dernier ? », « et leur consommation ? » gardent l'appareil, le chiffre ou la période dont il était question ; quand rien ne dit quel chiffre est voulu, WattSlot le demande. Cela vaut pour le volet et l'écran **Assistant**, avec Home Assistant comme avec Open WebUI ; une question posée directement dans l'Assist ou dans Open WebUI passe par les outils.
- **Au clavier** : Entrée envoie, Maj+Entrée passe à la ligne. En écrivant, la fin d'une question connue peut s'afficher en gris : Tab l'accepte sans envoyer, Échap la masque, Entrée envoie seulement ce que vous avez écrit. Sur un téléphone, un bouton **Compléter** l'accepte, et Entrée passe à la ligne ; un ordinateur à écran tactile garde le comportement du clavier. Ces fins viennent d'une liste contenue dans l'application : rien n'est envoyé pendant que vous écrivez.
- **À la voix** : touchez le micro, parlez pendant 30 secondes au plus, puis touchez **✓** (**✕** annule). Le son devient du texte, qui s'ajoute à la saisie : relisez-le, puis envoyez-le vous-même. La première fois, WattSlot dit quel moteur reçoit le son. Le bouton n'apparaît que s'il peut servir : les navigateurs n'ouvrent le micro qu'en **https**, et il faut un moteur vocal. Dans **Réglages › Assistant › Qui transcrit votre voix**, choisissez Home Assistant (la transcription de votre assistant préféré, sous **Paramètres › Assistants vocaux** dans Home Assistant) ou, une fois configuré, Open WebUI (le moteur de ses réglages audio). Ce choix est distinct de celui qui répond, et gardé sur chaque appareil. WattSlot ne passe jamais de l'un à l'autre de lui-même. Sinon, la dictée de votre clavier marche partout.
- **Après une réponse**, jusqu'à trois questions suivantes sont proposées. Un clic en met une dans la zone de saisie, où vous pouvez la modifier avant de l'envoyer.
- **Les conversations restent dans votre navigateur** : le serveur ne les garde pas, elles ne sont dans aucune sauvegarde, et vos autres appareils ne les voient pas. Fermer le volet, changer d'écran ou passer en plein écran n'en perd rien. Vous pouvez les supprimer une à une ou toutes à la fois.
- L'agent, le branchement et sa vérification sont dans **Réglages › Assistant** ; le volet écrit en tête, puis sous chaque réponse, qui répond : Home Assistant Assist ou Open WebUI. Si celui que vous avez choisi ne répond pas, le volet le dit et n'en prend jamais un autre de lui-même.

## Conseils

- Les petits modèles locaux répondent bien avec le prompt conseillé ; si les réponses dérapent, vérifiez que le prompt est collé et que la taille de contexte est suffisante.
- **Sécurité** : l'intégration MCP de Home Assistant n'a pas d'autre connexion qu'OAuth, que WattSlot ne propose pas. Le serveur MCP est donc protégé comme l'application elle-même : seul Home Assistant peut le joindre comme application ; réseau local seulement en mode autonome.
