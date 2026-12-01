# Product

<!-- impeccable:product-schema 1 -->

<!-- Fiche produit lue par Impeccable (greffon de design). Les titres de section restent en anglais :
     c'est le format que l'outil attend. Le contenu est en français, comme la documentation des
     développeurs. Elle ne décrit pas l'apparence : celle-ci est dans le code (styles.css, theme/). -->

## Platform

web

## Users

Deux publics, selon l'écran :

- **Tout le foyer**, sans connaissance technique, sur **Aujourd'hui**, **Planning** et **Courbes**. Le plus souvent sur un téléphone, pour une question courte : que lancer, à quelle heure, et pourquoi. Sur ces écrans, le langage courant passe avant tout.
- **La personne qui a installé Home Assistant à la maison**, sur **Ma maison**, **Réglages** et l'**état de l'application**. À l'aise avec la technique, elle règle, vérifie les données et cherche la cause d'un problème. Sur ces écrans, la précision passe avant la simplicité, sans imposer de formule ni de fichier à écrire.

L'**Assistant** et les **premiers pas** s'adressent à la personne qui installe.

## Product Purpose

WattSlot trouve le bon créneau pour faire tourner les appareils de la maison, afin d'utiliser sa propre production solaire ou les heures les moins chères du contrat d'électricité. Il lit la maison depuis Home Assistant, planifie la journée et les sept jours à venir, et dit quoi lancer et quand.

Réussite : l'utilisateur sait en un coup d'œil ce qu'il a à faire maintenant, comprend pourquoi, et peut se fier aux chiffres affichés.

## Positioning

Quatre traits, tenus ensemble :

- **Langage courant, zéro YAML** : tout se règle dans l'interface, sans formule ni fichier de configuration.
- **Utile sans solaire ni batterie** : un contrat dont le prix varie dans la journée suffit (heures creuses, jours de couleur comme Tempo, prix dynamiques). Panneaux et batterie sont un plus.
- **Part du tableau Énergie de Home Assistant** : rien à saisir pour commencer ; les données sont vérifiées et corrigeables.
- **Tout reste à la maison** : aucun compte, aucun service en ligne, aucune télémétrie ; léger, dans Home Assistant ou sur un hôte séparé.

## Operating Context

- Ouvert depuis la barre latérale de Home Assistant (servi derrière l'ingress, sous un préfixe variable) ou directement sur un hôte séparé (Docker).
- Six sections : Aujourd'hui, Planning, Courbes, Ma maison, Assistant, Réglages. Menu en bas de l'écran sur téléphone, à gauche sur ordinateur. Toujours à portée : la pastille d'état (vert, orange, rouge) et « Demander un appareil ».
- Le plan est recalculé chaque heure ; l'écran montre côte à côte ce qui était prévu et ce qui a été mesuré.
- Des notifications et l'assistant vocal de Home Assistant prolongent l'interface : une partie des utilisateurs ne l'ouvre que de temps en temps.
- Guide de l'utilisateur dans `docs/` (anglais) et `docs/fr/`, avec des captures des écrans.

## Capabilities and Constraints

- **Recommande seulement, pour l'instant** : WattSlot ne démarre aucun appareil et ne pilote pas la batterie. Le pilotage direct est prévu.
- **Décision ouverte** : ce que devient « il recommande, vous décidez » quand le pilotage arrivera (option par appareil ou fonctionnement normal) n'est pas tranché. Ne rien concevoir qui suppose l'une ou l'autre réponse.
- **Six langues** (français, anglais, allemand, néerlandais, espagnol, italien) : tout texte de l'interface existe dans les six catalogues ; les longueurs varient beaucoup d'une langue à l'autre.
- **Téléphone d'abord**, puis ordinateur.
- **Cinq thèmes** (Ivoire, Graphite, Océan, Prairie, Crépuscule) et **Automatique**, qui suit le mode clair ou sombre de l'appareil. Tout écran doit tenir dans chacun.
- **Budgets de taille** tenus par la CI (`app/frontend/scripts/check-size.mjs`) : fichier principal, graphiques, écran « Maison », graphe de la maison.
- **Adresses relatives** partout (ingress de Home Assistant).
- **Rien d'extérieur** : pas de police, d'image ni de script chargés depuis un autre site.
- Monnaie des prix et des coûts réglable ; contrats surtout éprouvés en France, les autres tarifs fonctionnent.
- Une restructuration plus profonde de l'interface est prévue après la 1.0.0.

## Brand Commitments

- Nom : **WattSlot**. Promesse : « le bon moment pour faire tourner vos appareils, avec ou sans panneaux solaires ».
- « Il recommande, vous décidez » (voir la décision ouverte ci-dessus).
- Ton : phrases simples, vocabulaire de tous les jours ; chaque recommandation donne sa raison en quelques mots (« 100 % solaire », « heures creuses »).
- Gratuit et libre (Apache 2.0), sans publicité ni collecte de données.
- Éléments existants : bannières et captures dans `docs/images/`, favicon et icônes dans `app/frontend/public/` et `app/frontend/src/ui/`.

## Evidence on Hand

- Captures réelles des écrans, en clair et en sombre, sur téléphone et ordinateur : `docs/images/en/` et `docs/images/fr/`.
- Description de chaque écran : `docs/screens.md`.
- Données d'exemple pour les tests de l'interface : `app/frontend/src/plan/testViews.ts`.
- Utilisé chaque jour chez son auteur et chez d'autres utilisateurs.
- **Absents, à ne pas inventer** : témoignages, nombre d'utilisateurs, économies chiffrées, comparaisons avec d'autres outils.
- Aucune donnée d'une vraie maison (noms d'appareils, adresses, noms d'hôtes) dans le dépôt ni dans une capture.

## Product Principles

1. **L'action d'abord** : ce qu'il y a à faire maintenant, avant les chiffres et les courbes.
2. **Toujours dire pourquoi** : une recommandation sans sa raison n'est pas finie.
3. **Prévu et mesuré côte à côte** : on montre l'écart, on ne le cache pas ; une donnée douteuse est signalée et corrigeable.
4. **Le public décide du niveau de détail** : langage courant sur les écrans du quotidien, précision sur ceux de l'installateur.
5. **Léger et chez soi** : rien qui alourdisse l'application ou fasse sortir une donnée de la maison.

## Accessibility & Inclusion

- Contraste du texte d'au moins 4,5 pour 1 dans chaque thème, vérifié par `app/frontend/src/theme/themes.test.ts`.
- Règles axe-core vérifiées sur chaque section par `app/frontend/src/a11y.test.tsx`.
- Les animations respectent le réglage « réduire les animations » du système.
