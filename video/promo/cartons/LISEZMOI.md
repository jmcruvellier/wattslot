# Cartons et textes de la vidéo promotionnelle

Validés par Jean-Marc le 30/12/2026, composés d'après le [scénario](../../../WATTSLOT_VIDEO_PROMO_SCRIPT.md) et la [série graphique](../../identite/serie/LISEZMOI.md). Tous en 3840 × 2160, en français (`-fr`) et en anglais (`-en`).

| Fichiers | Plan | Usage |
|---|---|---|
| `c1-marge-telephone`, `c1-marge-ordinateur` | Toutes les prises de l'application | Posés au-dessus de la prise, qui passe dans la fenêtre transparente |
| `c1-marge-ordinateur-texte` | 03, 07, 08, 12 | Même marge, fenêtre moins haute : la place d'une ligne de texte |
| `c2-geste-1`, `c2-geste-2` | 06 | L'heure, puis « Sur le sèche-linge » |
| `c2-confirmation` | 06 | Variante si le bouton n'est pas filmable : le libellé entre guillemets, jamais un bouton dessiné |
| `c3-seconde-maison-1`, `-2` | 09 | Changement de foyer, puis le contrat |
| `c4-chez-vous-0`, `-1`, `-2` | 13 | Nom et connexions possibles, puis une ligne après l'autre |

Le plan 14 est la signature de la série graphique : `signature` pour le film, `signature-30s` pour la version courte.

## Textes posés sur les prises

Fond transparent, à poser par-dessus la prise et sa marge. Ils ne couvrent jamais l'interface.

| Fichiers | Plan | Marge | Texte |
|---|---|---|---|
| `t03-prerequis` | 03 | ordinateur-texte | Nécessite Home Assistant et son tableau Énergie configuré |
| `t06-confirmer` | 06 | téléphone | Confirmer le départ |
| `t07-repartition` | 07 | ordinateur-texte | Répartition calculée |
| `t08-prevision` | 08 | ordinateur-texte | La première prévision est conservée |
| `t09-sans-panneaux` | 09, version de 30 s | téléphone | Sans panneaux ni batterie |
| `t10-demande` | 10 | téléphone | Une demande de créneau |
| `t12-vous-choisissez` | 12 | ordinateur-texte | Vous choisissez. Vous lancez. |

Au plan 01, « WattSlot » est déjà dans la marge du téléphone. Les plans 02, 04, 05 et 11 n'ont pas de texte ajouté.

**Au montage** : d'un état au suivant, un fondu court ; tout le reste est exactement à la même place. Plan 13 : nom et connexions dès le début, première ligne vers 0,5 s, seconde vers 4 s, puis au moins 5 s sans bouger. Plan 06 : garder « Sur le sèche-linge » jusqu'à la fin du geste raconté, une demi-seconde de pause, puis le libellé « C'est lancé » lisible au moins 2 s ; sinon « Confirmer le départ » pourrait faire croire que WattSlot démarre l'appareil.

## Fenêtres des marges, en px de l'image 3840 × 2160

| Marge | Gauche | Haut | Largeur | Hauteur | Prise |
|---|---|---|---|---|---|
| Téléphone | 1468 | 102 | 904 | 1956 | 390 × 844 |
| Ordinateur | 400 | 60 | 3040 | 1900 | 1440 × 900 |
| Ordinateur avec texte | 400 | 60 | 3040 | 1680 | gros plan |

Le coin bas droit reste libre pour le filigrane de YouTube. Autour du téléphone, la place à droite sert aux incrustations du scénario. Pour un gros plan, agrandir la prise dans la fenêtre et garder la marge, donc la mention de démonstration.

**Coût du jour** : il s'affiche en haut de Planning › Maintenant, et le scénario n'admet aucun autre montant que l'écart du plan 05. Cadrer les prises plus bas ou plus serré, y compris pendant les mouvements.

**Plan 07** : la maison à étages est presque aussi haute que la fenêtre. Un cadrage qui la remplit montre soit les économies au-dessus, soit un morceau du tableau à droite. Prendre la maison et sa légende seules, puis compléter la fenêtre avec le même ivoire (`#faf7f0`).

## Textes

- Ceux du scénario validé. **Seul ajout, validé** : « Une autre maison de démonstration » / “Another demo home” au plan 09, pour identifier le changement de foyer que demande le scénario.
- Plan 06 en anglais : « 14:45 », comme l'interface filmée ; la voix dit “two forty-five”. « 2:45 PM » est réservé aux miniatures.

`controle-a.png`, `controle-b.png`, `controle-textes-a.png` et `controle-textes-b.png` montrent l'ensemble ; les prises qu'on y voit sont des captures d'essai de la démonstration, pas les images du film.
