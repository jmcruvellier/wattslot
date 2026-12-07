---
name: WattSlot
description: Le bon moment pour faire tourner vos appareils, avec ou sans panneaux solaires.
colors:
  bg: "#f6f5f1"
  surface: "#ffffff"
  surface-alt: "#efede7"
  border: "#e6e3db"
  text: "#17191c"
  text-dim: "#5f646c"
  accent: "#17191c"
  accent-text: "#ffffff"
  link: "#1f5fd6"
  danger: "#b42318"
  ok: "#1e7a43"
  warning: "#8a5300"
  sun: "#e8a23a"
  sun-soft: "#fff5e3"
  battery: "#3d7bf5"
  battery-soft: "#eaf1fe"
  go: "#2e9e57"
  discharge: "#f08a6e"
  consumption: "#8b6fe0"
  grid-import: "#3b6fd8"
  grid-import-peak: "#9dbbf2"
  grid-export: "#2fb27c"
typography:
  headline:
    fontFamily: "Manrope Variable, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1.4rem"
    fontWeight: 700
    lineHeight: 1.45
  title:
    fontFamily: "Manrope Variable, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1.2rem"
    fontWeight: 800
    lineHeight: 1.45
  body:
    fontFamily: "Manrope Variable, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  help:
    fontFamily: "Manrope Variable, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Manrope Variable, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 700
    letterSpacing: "0.08em"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace"
    fontSize: "0.78rem"
    fontWeight: 400
rounded:
  field: "0.6rem"
  control: "0.75rem"
  card: "1.25rem"
  sheet: "1.5rem"
  pill: "999px"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "0.75rem"
  lg: "1rem"
  gutter-phone: "1rem"
  gutter-desktop: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.control}"
    padding: "0.6rem 1.1rem"
    height: "2.75rem"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "0.6rem 1.1rem"
    height: "2.75rem"
  button-quiet:
    backgroundColor: "transparent"
    textColor: "{colors.link}"
    rounded: "{rounded.control}"
    padding: "0.6rem 1.1rem"
    height: "2.75rem"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.card}"
    padding: "1.1rem 1.25rem"
  card-sun:
    backgroundColor: "{colors.sun-soft}"
    textColor: "{colors.text}"
    rounded: "{rounded.card}"
    padding: "1.1rem 1.25rem"
  card-battery:
    backgroundColor: "{colors.battery-soft}"
    textColor: "{colors.text}"
    rounded: "{rounded.card}"
    padding: "1.1rem 1.25rem"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.field}"
    padding: "0.45rem 0.6rem"
    height: "2.75rem"
  nav-item-active:
    backgroundColor: "{colors.surface-alt}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
---

<!-- Système de design lu par Impeccable (greffon de design) et relevé dans le code le 01/12/2026.
     Les titres de section restent en anglais : c'est le format que les outils lisent. Les valeurs
     de l'en-tête sont celles du thème Ivoire, thème clair par défaut ; la source reste
     app/frontend/src/theme/themes.css et app/frontend/src/styles.css. En cas d'écart, le code a raison
     et ce fichier est à refaire. -->

# Design System: WattSlot

## Overview

**Creative North Star: "Le mot sur le frigo"**

WattSlot parle comme une note claire laissée à toute la maison : une chose à faire, une heure, une raison. L'écran s'ouvre sur cette note (« Lancez le lave-vaisselle », départ à 15 h, pourquoi), écrite en gras dans la seule carte cerclée de la couleur d'action. Tout le reste, chiffres, frise de la journée, courbes, est rangé dessous, pour qui veut le détail.

Le système est calme et plat : des cartes blanches aux coins très arrondis sur un fond légèrement teinté, une bordure fine, aucune ombre. Une seule famille de caractères, Manrope, dont la graisse fait la hiérarchie ; seuls les identifiants techniques sont en chasse fixe. Peu de couleurs, et chacune a un sens : le soleil, la batterie, le réseau, les appareils à lancer. Cinq thèmes portent les mêmes rôles avec d'autres teintes ; aucun écran ne dépend d'une teinte précise.

Trois allures sont refusées. La console de supervision : grilles de graphiques, sigles, chiffres partout. Le gadget domotique : dégradés, effets de verre, néons, animations de démonstration. L'imitation de Home Assistant : WattSlot vit dans sa barre latérale mais ne reprend ni ses cartes ni Material.

**Key Characteristics:**
- Une phrase d'action avant tout chiffre.
- Surfaces plates, bordure fine, coins très arrondis.
- Une seule police, la hiérarchie par la graisse (600, 700, 800).
- Couleurs de sens, jamais décoratives.
- Cibles de 44 px au moins, pensées pour le doigt.
- Les mêmes rôles de couleur dans cinq thèmes, clairs et sombres.

## Colors

Une base neutre et chaude, et des couleurs qui ne servent qu'à dire de quoi l'on parle. Les valeurs de l'en-tête sont celles du thème Ivoire ; Graphite, Océan, Prairie et Crépuscule redéfinissent chaque rôle dans `app/frontend/src/theme/themes.css`.

### Primary
- **Encre** (`accent`, avec `accent-text` dessus) : la couleur d'action. En fond pour le bouton principal (« Calculer », « Demander un appareil ») ; en contour de 2 px pour la carte « Prochaine action ». En Ivoire elle se confond avec la couleur du texte ; chaque autre thème lui donne sa teinte (ambre en Graphite, bleu en Océan, vert en Prairie, abricot en Crépuscule).

### Secondary
- **Soleil** (`sun`, fond doux `sun-soft`) : production des panneaux, bande solaire de la frise, carte des panneaux.
- **Batterie** (`battery`, fond doux `battery-soft`) : charge de la batterie ; **Décharge** (`discharge`) quand elle alimente la maison.
- **À lancer** (`go`) : appareils planifiés et mesurés sur la frise, interrupteur activé.

### Tertiary
- **Consommation** (`consumption`), **Achat au réseau** (`grid-import`, plus clair en heures pleines : `grid-import-peak`) et **Surplus** (`grid-export`) : séries des courbes seulement.
- **Lien** (`link`) : liens, boutons discrets et contour de focus.
- **États** (`ok`, `warning`, `danger`) : pastille d'état, pastilles de qualité et d'écart, messages. Jamais pour décorer.

### Neutral
- **Fond** (`bg`) : la page, légèrement teintée.
- **Surface** (`surface`) : cartes, champs, menu. **Surface en retrait** (`surface-alt`) : tuiles dans une carte, onglet actif du menu.
- **Bordure** (`border`) : contour des cartes et des champs, séparateurs de lignes.
- **Texte** (`text`) et **Texte atténué** (`text-dim`) : le second pour l'aide, les unités et les étiquettes.

### Named Rules
**La règle de la couleur qui a un sens.** Une couleur de sens ne sert qu'à son sujet : l'ambre du soleil ne signale jamais un avertissement, le vert des appareils ne dit jamais « tout va bien ».

**La règle des cinq thèmes.** Aucune couleur écrite en dur dans un écran : toujours une variable de thème. Chaque thème tient un contraste d'au moins 4,5 pour 1 pour le texte ; un test le vérifie.

**La règle du seul contour.** Une seule carte par écran porte le contour de la couleur d'action : la chose à faire maintenant. En fond, cette couleur est réservée aux boutons.

## Typography

**Display Font:** Manrope Variable (repli : system-ui, -apple-system, Segoe UI, Roboto)
**Body Font:** la même
**Mono Font:** la chasse fixe du système (ui-monospace, SFMono-Regular, Consolas), variable `--font-mono`

**Character:** une seule famille, ronde et lisible, embarquée dans l'application. La hiérarchie vient de la graisse et d'un écart de taille mesuré, pas d'un second caractère. La chasse fixe n'est pas un second caractère de l'interface : elle sert seulement à écrire ce qui se recopie tel quel.

### Hierarchy
- **Headline** (700, 1,4 rem, interligne 1,45) : titre de l'écran.
- **Title** (800, 1,2 rem) : titre d'une carte et phrase d'action ; 1,05 rem pour un titre de section dans une carte.
- **Body** (400, 1 rem, interligne 1,45) : texte courant, raison d'une recommandation.
- **Help** (400, 0,85 rem, couleur atténuée) : aide sous un libellé, unités, précisions.
- **Label** (700, 0,75 rem, espacement 0,08 em, capitales) : surtitre d'une carte et intitulé d'un groupe de réglages (« POUR ALLER PLUS LOIN »). Sur Aujourd'hui et Planning, la tête d'un panneau est plus discrète : icône et intitulé en 0,85 rem, graisse 600, couleur atténuée, sans capitales (« Prochaine action », « En ce moment »). Les libellés du menu sur téléphone descendent à 0,66 rem pour tenir dans les six langues.

### Named Rules
**La règle de l'identifiant.** La chasse fixe est réservée aux identifiants techniques que l'on recopie caractère par caractère : identifiant d'un capteur ou d'une entité de Home Assistant, nom d'un service, commande. Jamais pour un chiffre, une heure, un libellé ou un texte d'aide.

**La règle de la graisse.** On monte en importance par la graisse (600 pour un bouton, 700 pour un libellé, 800 pour un titre), jamais par une autre police ni par la couleur d'action.

**La règle des six langues.** Un texte doit tenir en allemand et en italien : il passe à la ligne ou se coupe, il ne déborde pas et ne rétrécit pas.

## Layout

Téléphone d'abord : rien ne dépasse 360 px de large. Une colonne de cartes empilées, marge de 1 rem, menu fixe en bas sur six colonnes égales. À partir de 768 px, le menu passe à gauche (15,5 rem, repliable en icônes à 4,75 rem), la marge passe à 2 rem et les cartes se rangent en grille ; la colonne de contenu ne dépasse pas 90 rem.

Le rythme repose sur 0,5 rem, 0,75 rem et 1 rem entre les éléments ; l'intérieur d'une carte est à 1,1 rem et 1,25 rem. Sur téléphone, le détail d'une tuile est replié et s'ouvre au toucher ; sur grand écran il est déplié. Une feuille monte du bas de l'écran sur téléphone et devient une fenêtre centrée sur ordinateur.

## Elevation & Depth

Le système est plat. La profondeur vient des tons : fond de page, surface, surface en retrait, séparés par une bordure d'un pixel. Les cartes n'ont pas d'ombre.

### Shadow Vocabulary
- **Onglet actif** (`box-shadow: 0 1px 2px rgb(0 0 0 / 0.08)`) : l'onglet choisi dans une barre d'onglets, seul relief d'usage courant.
- **Panneau flottant** (`box-shadow: 0 0.75rem 2.25rem rgb(0 0 0 / 0.45)`) : le panneau de détail posé sur le graphe de la maison.
- **Halo d'état** (`box-shadow: 0 0 0 4px` de la couleur d'état à 20 %) : autour du point de la pastille d'état.

### Named Rules
**La règle du plat.** Une ombre ne sépare jamais deux cartes. Elle est réservée à ce qui flotte au-dessus de la page ; une feuille, elle, s'appuie sur un voile sombre (noir à 40 %).

## Shapes

Des coins généreux, croissants avec la taille de l'objet : champs (0,6 rem), boutons et éléments du menu (0,75 rem), cartes (1,25 rem), feuilles (1,5 rem en haut). Les pastilles et les boutons en icône seule sont entièrement ronds. Les contours font un pixel, de la couleur de bordure. Les blocs de la frise reprennent ce vocabulaire : bloc plein pour ce qui est mesuré, contour pointillé pour ce qui est prévu, crochet fin au-dessus pour le créneau planifié.

## Components

### Buttons
Francs et faits pour le doigt.
- **Shape :** coins arrondis (0,75 rem), 44 px de haut au moins (2,75 rem), graisse 700.
- **Primary :** fond de la couleur d'action, texte `accent-text`, marge intérieure 0,6 rem et 1,1 rem.
- **Secondary :** fond de surface, bordure fine, texte courant ; au survol, la bordure prend la couleur d'action.
- **Quiet :** sans fond ni bordure, texte de la couleur des liens.
- **Icône seule :** rond de 44 px, sans fond, icône atténuée.
- **Hover / Focus :** transition de 0,15 s ; à l'appui, le bouton se réduit à 98 %. Focus : contour de 2 px de la couleur des liens, décalé de 2 px. Désactivé : opacité à 55 %.

### Chips
- **Style :** pastille ronde, bordure et texte de la couleur d'état, fond de cette même couleur à 10 %, 0,85 rem en graisse 700.
- **State :** favorable (`ok`), à regarder (`warning`), défavorable (`danger`), neutre (`text-dim`). Sert à la qualité des prévisions et aux écarts entre prévu et mesuré.

### Cards / Containers
- **Corner Style :** 1,25 rem.
- **Background :** surface ; fond doux du soleil ou de la batterie, sans bordure, quand la carte parle d'eux.
- **Shadow Strategy :** aucune (voir Elevation & Depth).
- **Border :** un pixel, couleur de bordure.
- **Internal Padding :** 1,1 rem en haut et en bas, 1,25 rem sur les côtés.
- **Tête :** intitulé discret avec son icône (panneaux d'Aujourd'hui et de Planning) ou surtitre en capitales, puis titre en graisse 800 ; une pastille peut occuper le coin droit.
- **Tuiles :** dans une carte, une valeur et son libellé sur une surface en retrait (0,8 rem de rayon) ; la ligne mise en avant d'une liste prend ce même fond.

### Inputs / Fields
- **Style :** fond de surface, bordure fine, coins de 0,6 rem, 44 px de haut.
- **Focus :** contour de 2 px de la couleur des liens.
- **Interrupteur :** piste de 2,9 rem sur 1,75 rem, grise au repos, verte (`go`) une fois activée ; le bouton blanc glisse en 0,15 s.
- **Ligne de réglage :** libellé en gras, aide dessous en atténué, 3,6 rem de haut au moins, séparée de la suivante par un trait.

### Navigation
- **Téléphone :** barre fixe en bas, six entrées égales, icône au-dessus du libellé (0,66 rem, graisse 600). L'entrée active se repère à son fond en retrait et à son texte plein, sans changer de graisse.
- **Ordinateur :** colonne à gauche, icône et libellé sur une ligne, repliable en icônes. En tête, « Demander un appareil » ; en pied, la pastille d'état.

### Carte « Prochaine action »
Le mot sur le frigo. Une carte ordinaire, seule à porter un contour de 2 px de la couleur d'action : intitulé discret, phrase d'action en titre (1,2 rem, graisse 800), raison en texte atténué, puis les boutons (« C'est lancé », « Me le rappeler », « Autre heure »). Première carte de l'écran Aujourd'hui.

### Frise des équipements
Une ligne par appareil sur l'axe des heures : icône et nom à gauche, bloc plein pour l'énergie mesurée, pointillé pour ce qui est prévu, crochet pour le créneau du plan, trait vertical pour l'heure du dernier relevé. Heures creuses en fond teinté, production solaire en bande au-dessus.

### Pastille d'état
Un point de couleur (vert, orange, rouge, gris pendant la mise en route) et quelques mots. Toujours visible : dans le menu sur ordinateur, en haut de l'écran sur téléphone.

## Do's and Don'ts

### Do:
- **Do** ouvrir un écran du quotidien par une phrase d'action ou d'état, avant tout chiffre.
- **Do** prendre toutes les couleurs dans les variables de thème, et vérifier l'écran dans les cinq thèmes.
- **Do** garder 44 px au moins (2,75 rem) pour tout ce qui se touche.
- **Do** séparer par un ton et une bordure d'un pixel.
- **Do** montrer le prévu en pointillé et le mesuré en plein, partout de la même façon.
- **Do** respecter le réglage « réduire les animations » ; les transitions durent 0,15 à 0,2 s.

### Don't:
- **Don't** faire une console de supervision : pas de grille de graphiques ni de sigles sur les écrans du quotidien.
- **Don't** ajouter dégradés, effets de verre, néons ou animations de démonstration.
- **Don't** reprendre l'allure des cartes de Home Assistant ou de Material.
- **Don't** poser une ombre sous une carte.
- **Don't** utiliser une couleur de sens (soleil, batterie, à lancer) pour décorer ou pour un autre sujet.
- **Don't** cercler deux cartes de la couleur d'action sur le même écran, ni donner cette couleur en fond à une carte.
- **Don't** charger une police, une image ou un script depuis un autre site.
