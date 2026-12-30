# Série graphique des vidéos WattSlot

Validée par Jean-Marc le 30/12/2026, composée d'après les essais validés (`../essais`). Le logo est `app/frontend/public/favicon.svg`, tel quel.

| Fichier | Format | Usage |
|---|---|---|
| `signature-fr.png`, `signature-en.png` | 3840 × 2160 | Dernier plan (plan 14 du scénario), textes du scénario |
| `signature-30s-fr.png`, `signature-30s-en.png` | 3840 × 2160 | Dernier plan de la version de 30 s, avec le prérequis |
| `signature-debut-fr.png`, `signature-debut-en.png` | 3840 × 2160 | Premier état des deux signatures, sans les lignes du bas ; version de 30 s : fondu de 0,3 s à 00:24, puis fixe |
| `ouverture.mp4` | 3840 × 2160, 60 images/s, 2,6 s, muette | Vidéo complète ; sans texte à traduire |
| `ouverture-courte.mp4` | la même, coupée à 1,8 s | Tutoriels courts |
| `ecran-de-fin-fr.png`, `ecran-de-fin-en.png` | 3840 × 2160 | Après la signature ; 5 à 8 s conseillées |
| `filigrane.png` | 600 × 600, fond transparent | Filigrane de la chaîne, dans YouTube Studio |
| `nom-sur-fond-sombre.png`, `nom-sur-fond-clair.png` | fond transparent | Signe et nom, à incruster dans une vidéo |

**La promo n'a pas d'ouverture** : son scénario commence directement sur la question.

**Filigrane** : YouTube le pose en bas à droite. Essayé sur une capture de l'application en plein cadre, il recouvre un chiffre de la ligne de la batterie. Décision : filigrane activé, et ce coin gardé libre au tournage (prise dans une marge).

## Placer les éléments de l'écran de fin

Dans YouTube Studio, en part de la largeur et de la hauteur de l'image :

| Élément | Centre | Taille |
|---|---|---|
| Vidéo ou playlist | 72 % à droite, 45 % en bas | 44 % de la largeur |
| Abonnement | 12 % à droite, 76 % en bas | 11 % de la largeur |

Aucun cadre ni « à voir ensuite » n'est dessiné : YouTube n'affiche pas ces éléments partout (site sur téléphone, YouTube Music), et le spectateur peut les masquer. L'image reste entière sans eux.

## Règles de YouTube, lues le 30/12/2026

- [Écran de fin](https://support.google.com/youtube/answer/6388789?hl=fr) : 5 à 20 dernières secondes, vidéo d'au moins 25 s, quatre éléments au plus en 16:9 ; le filigrane est masqué pendant ce temps.
- [Filigrane](https://support.google.com/youtube/answer/10456525?hl=fr) : carré, 150 × 150 px au moins, moins de 1 Mo.

## Refaire les fichiers

`python video/identite/serie/sources/composer.py` ; les besoins sont en tête du script.
