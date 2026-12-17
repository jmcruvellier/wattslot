# Batterie

*[English version](../battery.md) · [Guide d'utilisation](README.md)*

WattSlot ne pilote pas votre batterie : il simule son comportement (elle charge tout surplus et se décharge sur tout déficit, comme la plupart des batteries domestiques en autoconsommation) pour placer vos appareils là où ils sont le plus utiles. Plusieurs batteries sont vues comme une seule, chacune pouvant avoir ses propres réglages (voir [Plusieurs batteries](#plusieurs-batteries)). Les réglages sont dans **Ma maison › L'essentiel › Batterie**.

## Réglages

| Réglage | Par défaut | Rôle |
|---|---|---|
| **Ne jamais décharger en dessous de** | 10 % | Le plancher : une réserve pour la nuit ou une coupure |
| **Plancher plus haut sur certaines plages** | aucun | Une réserve plus haute à certaines heures, par exemple 30 % de 18 h à 22 h |
| **Puissance de charge maximale** / **de décharge maximale** | de quoi charger ou vider la moitié de la batterie en une heure | Les limites de votre batterie, sur sa fiche technique |
| **La batterie charge et décharge de … à …** | toute la journée | Pour les batteries qui ne fonctionnent qu'à certaines heures |
| **Viser régulièrement une charge complète**, au moins tous les N jours | non | Les batteries au lithium recalent leur mesure de charge quand elles atteignent 100 % : le plan garde alors assez de surplus pour cela, et peut sauter quelques heures de piscine ces jours-là, seulement si la batterie peut vraiment atteindre 100 % ce jour-là |
| **Proposer une charge depuis le réseau quand le soleil ne suffit pas** | non | Seulement si votre batterie peut se charger depuis le réseau : voir plus bas |
| **Puissance de la charge depuis le réseau**, une fois la case ci-dessus cochée | vide : la puissance de charge maximale | La puissance avec laquelle la charge réseau est calculée ; plus basse, la charge dure plus longtemps. Jamais au-delà de la puissance de charge maximale |

La capacité vient de Home Assistant quand un capteur la donne, sinon de sa fiche dans **Ma maison › Appareils** (**Capteurs, nom et type**).

### Quand la charge complète est hors de portée

Le plan ne peut pas toujours atteindre 100 % avant l'échéance de la charge complète : avec trop peu de soleil, la batterie couvre la maison le matin et le surplus qui reste ne suffit pas. WattSlot ne pilote pas la batterie, mais il cherche des réglages qui l'atteindraient, et vous choisissez :

- **pas de décharge de l'ouverture de la plage active jusqu'à une heure donnée**, un jour donné. La batterie garde alors ce qu'elle a et ne fait que charger ;
- **une charge depuis le réseau**, aux heures les moins chères de la nuit, avant l'ouverture de la plage active, quand **Proposer une charge depuis le réseau quand le soleil ne suffit pas** est coché. WattSlot cherche la plus petite charge qui suffit ; la plage active de la batterie ne doit pas commencer à minuit ;
- **attendre**, avec la charge réseau : le premier jour après l'échéance qui l'atteint sans rien changer, s'il y en a un dans la semaine.

- **Planning › Semaine** commence par un avis : une option en une phrase, par exemple « Charge complète due jeudi 17. Pour l'atteindre mardi 15 : pas de décharge de 6h à 13h ce jour-là (environ 0,40 € de plus). À régler dans l'application de la batterie. », ou plusieurs au choix, chacune avec son jour et son coût. Le coût est l'écart avec le plan de ce jour : « sans surcoût », ou une économie quand la charge de nuit coûte moins que les heures pleines qu'elle évite. Sur la ligne de chacun de ces jours, la colonne de la batterie donne ses niveaux avec l'option (matin, plus haut, soir), avec dessous ses niveaux telle qu'elle est réglée, et l'option elle-même sous les appareils.
- Dans la vue de ce jour, la tuile **Batterie à minuit** rappelle l'option et son coût, et le **planning des équipements** la montre sur la ligne de la batterie, en hachuré : une charge réseau remplace les décharges prévues, une plage sans décharge les remplace sur ses heures. Son infobulle donne le coût et l'heure où la batterie serait pleine. Sous **Planning**, **La journée** donne l'option à son heure, puis l'heure où la batterie serait pleine.
- **Aujourd'hui** affiche, la veille, une carte **Charge complète** avec l'option de demain la moins chère : une charge réseau se fait pendant la nuit. Passé minuit, la carte garde l'option de la nuit jusqu'à sa fin ; une charge réseau prévue la nuit suivante s'affiche alors **La nuit prochaine**. **Voir les options** ouvre **Planning › Semaine**. Sans script de batterie, **C'est réglé** sur la carte dit à WattSlot que vous avez réglé l'option dans l'application de la batterie : un nouveau calcul la compte aussitôt (la batterie part plus haut après une charge réseau), le planning, **La journée** et la semaine la montrent réglée, et elle n'est plus proposée. **Annuler** revient en arrière.
- **Planning**, le jour d'une option, affiche une carte **Charge complète** au-dessus de **Mes demandes** : sa plage, son énergie, son coût et l'heure où la batterie serait pleine, marquée *proposée*. **Confirmer** la fait compter (avec un script de batterie, la programme) : un nouveau calcul suit, et les courbes, le réseau, les indicateurs et **La journée** de ce jour en tiennent compte, avec le niveau de la batterie à la fin d'une charge réseau ; les jours suivants partent de la batterie qu'elle laisse. La carte dit alors *confirmée* (*programmée* avec un script), et **Annuler** revient en arrière. Une seule option est confirmée à la fois. **Ignorer** écarte une option dont vous ne voulez pas ce jour-là : elle n'est plus montrée, ni notifiée, ni programmée en mode automatique ; les autres options restent, et elle peut revenir un autre jour si la charge complète est toujours due.
- Quand aucune option ne suffit, l'avis dit que la charge complète n'est pas possible d'ici là.
- La [notification](notifications.md) **Charge complète de la batterie** (désactivée par défaut) envoie l'option à régler la veille, à partir de 18h.

La recherche part d'aujourd'hui, avec seulement ce qui n'a pas commencé à l'heure du calcul (passé minuit, la charge réseau de la nuit reste proposée), essaie d'abord les jours les plus ensoleillés et garde, pour chaque option, le jour le moins cher. Le coût est l'écart du plan de ce jour avec et sans l'option ; pour une charge réseau, il comprend le prix des heures de nuit. Quand la charge complète est déjà en retard, la recherche couvre toute la semaine et garde le jour le plus proche. Le plan affiché reste celui de votre batterie telle qu'elle est réglée.

### Appliquer une option par un script (expérimental)

WattSlot ne parle pas directement à votre batterie : chaque intégration a ses propres entités. Sous **Ma maison › Batterie › Avancé**, **Appliquer les options par le script** prend un script de Home Assistant qui règle votre batterie. La carte **Charge complète** d'**Aujourd'hui** propose alors **Programmer** : WattSlot lance le script au début de l'option, puis à sa fin.

| Variable | Au début | À la fin |
|---|---|---|
| `action` | `grid_charge` ou `hold` (pas de décharge) | `end` |
| `start`, `end` | les heures de l'option, comme `"04:00"` et `"06:00"` | |
| `energy_kwh` | charge réseau : énergie à stocker | |
| `power_w` | charge réseau : sa puissance, celle réglée dans **Puissance de la charge depuis le réseau** ou sinon la puissance de charge maximale | |
| `target_percent` | `100` | |

`end` remet la batterie dans son mode habituel. **Annuler** avant le début ne lance rien ; pendant l'option, `end` part tout de suite. Une option dont la fin est passée pendant que WattSlot était arrêté n'est pas lancée en retard. **Essayer le script (fin seulement)** lance `action: end` avec `test: true`. Les appels demandent que Home Assistant soit connecté ; la carte affiche **Programmée** avec les heures des appels.

**Quand**, une fois le script choisi : **après mon accord** (le bouton **Programmer**) ou **automatiquement** : WattSlot programme alors lui-même l'option la moins chère de demain dès que le plan la propose, et une option que vous annulez n'est pas reprogrammée. Une option programmée compte comme réglée : le plan de son jour l'inclut (la batterie part plus haut après une charge réseau, ou ne décharge pas sur la plage), elle n'est donc plus proposée et la notification ne part pas. Le planning des équipements la montre en bloc plein sur la ligne de la batterie, **La journée** la donne à son heure, et la semaine la signale sur la ligne de son jour.

Un exemple à adapter aux entités de votre batterie :

```yaml
alias: Charge complète de la batterie
mode: queued
fields:
  action: {}
  energy_kwh: {}
sequence:
  - choose:
      - conditions: "{{ action == 'grid_charge' }}"
        sequence:
          - action: select.select_option
            target: {entity_id: select.mode_de_ma_batterie}
            data: {option: Force charge}
      - conditions: "{{ action == 'hold' }}"
        sequence:
          - action: number.set_value
            target: {entity_id: number.limite_de_decharge_de_ma_batterie}
            data: {value: 0}
      - conditions: "{{ action == 'end' }}"
        sequence:
          - action: select.select_option
            target: {entity_id: select.mode_de_ma_batterie}
            data: {option: Self-consumption}
          - action: number.set_value
            target: {entity_id: number.limite_de_decharge_de_ma_batterie}
            data: {value: 100}
```

## Plusieurs batteries

Les réglages ci-dessus valent pour toutes vos batteries. Quand la maison en a plusieurs, la feuille **Batterie** liste chacune sous **Réglages par batterie** : **Donner ses propres réglages à cette batterie** lui ouvre les mêmes réglages, pour elle seule ; **Reprendre les réglages de la maison** les retire.

Hors du cas du triphasé décrit plus bas, le calcul voit vos batteries comme une seule :

- les **puissances** s'additionnent (sans réglage, chacune compte pour la moitié de sa capacité par heure). Les puissances réglées pour la maison sont celles de toutes vos batteries ensemble : une batterie sans réglages propres en prend sa part, selon sa capacité ;
- le **plancher** suit la capacité de chacune : 30 % d'une batterie de 2 kWh et 10 % d'une batterie de 6 kWh font 1,2 kWh gardés en réserve, heure par heure avec les plages ;
- la **plage active** est celle où une batterie au moins fonctionne, et la **charge complète** suit la batterie qui la demande le plus souvent.

C'est exact pour des batteries branchées au même endroit.

Dans une maison en **triphasé** (voir [Votre maison et ses règles](your-home.md#maisons-en-triphasé)), une case demande si **la batterie compense le total des trois phases** (elle suit un compteur triphasé) ou seulement sa phase. Une batterie qui ne compense que sa phase charge sur le surplus de cette phase et ne couvre que son déficit : un lave-linge sur la phase 1 n'est pas couvert par une batterie de la phase 2. Le plan la calcule ainsi quand :

- la **phase** de la batterie est renseignée dans sa fiche, et la case est décochée ;
- la **consommation de chaque phase** est mesurée (un capteur de soutirage par phase sur le raccordement au réseau, et la phase de chaque installation solaire et de chaque batterie).

Les batteries d'une même phase sont vues comme une seule, avec leur propre contenu ; celles qui compensent le total passent après elles. Sinon, toutes les batteries sont calculées sur le total de la maison, comme avant.

Quand l'une de ces conditions n'est pas remplie, WattSlot le dit au lieu de retomber sans rien dire sur le total : la carte **Par phase** de **Planning** indique ce qui manque (un capteur de soutirage pour une phase, la phase d'une batterie ou d'une installation solaire, ou simplement quelques jours d'historique de plus pour les capteurs par phase), et la même raison figure dans **Réglages › État de l'application**. Une batterie dont le niveau de charge est illisible dans Home Assistant est écartée du calcul ; elle y est signalée aussi.

Le **Planning des équipements** a alors une ligne par phase (« Batterie phase 2 », « Batterie phase 3 »), chacune avec ses propres charges et décharges, prévues et mesurées, et une ligne « Batterie (total) » pour les batteries qui compensent le total. La courbe **Batterie (SoC)** montre toutes vos batteries ensemble ; dessous, une courbe plus petite montre chaque phase (prévu et mesuré), puis chaque batterie d'une phase qui en a plusieurs (mesuré seulement). Au-delà d'aujourd'hui, le plan ne connaît que leur contenu total et le répartit entre elles selon leur capacité.

**Chaque batterie, mesurée.** Quand une ligne de batterie du Planning des équipements réunit plusieurs batteries (toutes dans une maison en monophasé, ou celles d'une même phase), une ligne plus fine montre dessous, pour chaque batterie, ses charges et ses décharges mesurées. La prévision reste celle du groupe : le partage entre des batteries branchées au même endroit dépend de leurs régulateurs, et WattSlot ne peut pas le prévoir. Ces lignes rendent visible une batterie qui se décharge dans une autre. De même, la courbe **Batterie (SoC)** est suivie d'une courbe plus petite du niveau de charge mesuré de chaque batterie.

## Ce que vous voyez

- **Aujourd'hui** : la charge maintenant, son point le plus haut et son niveau à minuit. Avec plusieurs batteries, la charge de la maison est leur moyenne, pondérée par la capacité, et chaque batterie est listée dessous avec sa propre charge, son contenu et ce qu'elle fait en ce moment. Le pourcentage est le dernier relevé ; les puissances sont des moyennes sur le dernier quart d'heure.
- **Planning** : une carte **Batteries** liste chaque batterie de la même façon quand il y en a plusieurs ; la charge prévue (en pointillés) face à la charge mesurée, la ligne du plancher, et la charge et la décharge de la batterie dans le Planning des équipements.
- **Batterie pleine avant midi** ([notification](notifications.md)) : le surplus suivant partirait sur le réseau, bon moment pour lancer un appareil.

## Bon à savoir

- WattSlot **recommande** seulement. Piloter la batterie (ralentir sa charge le matin pour qu'elle ne soit pas pleine avant le pic solaire, la charger en heures creuses) est prévu dans une version suivante, équipement par équipement.
- Le comportement réel de la batterie est mesuré : s'il diffère des réglages (une puissance plus faible, un autre plancher), la courbe mesurée le montre.
