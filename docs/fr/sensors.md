# Capteurs dans Home Assistant (expérimental)

*[English version](../sensors.md) · [Guide d'utilisation](README.md)*

WattSlot peut écrire certaines de ses prévisions dans des capteurs de Home Assistant, pour que vos tableaux de bord, vos automatisations ou une autre intégration les lisent. C'est **expérimental** et **désactivé par défaut** : les capteurs et leur format peuvent encore changer.

## Prévision de consommation de la maison

Activez **Réglages › Calcul › Capteurs dans Home Assistant › Publier la prévision de consommation de la maison**. Rien d'autre à installer : WattSlot se sert de la connexion qu'il a déjà, comme application de Home Assistant ou avec Docker.

Trois capteurs apparaissent dans Home Assistant, en kWh :

| Capteur | Valeur |
|---|---|
| `sensor.wattslot_home_consumption_forecast_remaining_today` | Consommation prévue de la maison de maintenant à minuit |
| `sensor.wattslot_home_consumption_forecast_today` | Consommation de la journée entière : mesurée jusqu'au dernier relevé, prévue ensuite |
| `sensor.wattslot_home_consumption_forecast_tomorrow` | Consommation prévue de demain |

Ce sont les nombres de la courbe de consommation de **Planning** : la consommation habituelle de votre maison à chaque heure (le même jour de la semaine d'abord, ajusté sur ce que montrent les derniers jours), plus les appareils que le plan a placés. La batterie n'en fait pas partie. La journée entière d'aujourd'hui est ce qui a été mesuré jusqu'au dernier relevé, puis la prévision des heures restantes.

Chaque capteur porte aussi deux attributs : `forecast_date` (le jour de la prévision) et `computed_at` (l'heure du dernier calcul du plan).

## Plan du jour

Activez **Réglages › Calcul › Capteurs dans Home Assistant › Publier le plan du jour**, à part de la prévision de consommation. Deux capteurs apparaissent, pour une carte de tableau de bord, une automatisation ou un widget de téléphone qui ne lit qu'une entité :

| Capteur | État | Attributs |
|---|---|---|
| `sensor.wattslot_next_action` | Le prochain cycle à lancer, comme **Planning › Maintenant** (`Lave-linge`, puis `Lave-linge #2` pour un deuxième cycle de la journée) ; s'il ne reste rien aujourd'hui, le premier de la nuit qui vient, qui finit avec les heures creuses du matin ou, sans elles, au lever du soleil ; indisponible s'il n'y en a pas non plus | `appliance`, `rank`, `start` et `end` (date et heure), `reason`, `late` (l'heure de départ prévue est passée), `waits_for` (l'appareil dont il attend la fin) |
| `sensor.wattslot_plan_today` | Le nombre de cycles restant à lancer aujourd'hui | `cycles` : chaque cycle de la journée dans l'ordre, avec `cycle`, `appliance`, `rank`, `start`, `end` (prévue, puis mesurée une fois l'appareil arrêté) et `status` (`planned` prévu, `started` lancé, `done` fait, `missed` heure passée sans lancement) ; `grid_import_kwh` et `cost_eur` de la journée : mesurés jusqu'ici, puis prévus, comme dans **Bilan** |

Tous deux portent aussi `plan_date` et `computed_at`. Pour un départ de la nuit qui vient, le `plan_date` de `sensor.wattslot_next_action` est demain : pour savoir s'il reste quelque chose **aujourd'hui**, lisez `sensor.wattslot_plan_today`. Dans une automatisation, vérifiez `start` avant d'agir : le capteur annonce un départ, il ne dit pas que son heure est venue. Leurs noms ne changent pas quand vous renommez un appareil : son nom est dans les attributs. La raison est rédigée dans la langue des notifications.

## Quand ils sont mis à jour

- après chaque calcul du plan (chaque heure par défaut) ;
- tous les quarts d'heure, parce que le reste de la journée diminue avec l'heure ;
- à chaque reconnexion de WattSlot à Home Assistant ;
- pour le plan du jour, aussi juste après **C'est lancé** ou **Annuler le départ**.

Un capteur est **indisponible** quand WattSlot n'a pas encore de plan pour ce jour : avant le premier calcul, ou juste après minuit jusqu'au calcul suivant. Une intégration qui le lit doit alors revenir à sa propre estimation.

## Bon à savoir

- **Pas d'historique propre.** Une prévision n'est pas une mesure : les capteurs n'ont pas de `state_class`, Home Assistant n'en garde donc pas de statistiques à long terme. Leurs états récents restent dans l'historique comme ceux de tout capteur.
- **Ni appareil ni réglage dans Home Assistant.** Ces capteurs sont écrits par l'API de Home Assistant : ils n'ont pas d'identifiant unique, on ne peut donc ni les renommer, ni les masquer, ni les ranger dans une pièce depuis l'interface de Home Assistant.
- **Après un redémarrage de Home Assistant**, ils disparaissent un instant, puis reviennent quand WattSlot se reconnecte, en général en moins d'une minute.
- **Désactiver le réglage** les retire de Home Assistant.
- **Compte administrateur.** Avec Docker, le compte utilisé pour la connexion à Home Assistant doit être administrateur : Home Assistant ne laisse écrire des états qu'aux administrateurs. Sinon le réglage indique que Home Assistant refuse l'écriture.
- WattSlot ne propose jamais ses propres capteurs quand vous choisissez les capteurs de votre maison : il ne relit pas ce qu'il publie.

## Exemple : une carte de tableau de bord

```yaml
type: entities
title: Prévision de consommation de la maison
entities:
  - sensor.wattslot_home_consumption_forecast_remaining_today
  - sensor.wattslot_home_consumption_forecast_today
  - sensor.wattslot_home_consumption_forecast_tomorrow
```

## Exemple : la prochaine action sur une carte

```yaml
type: markdown
content: >
  {% set action = 'sensor.wattslot_next_action' %}
  {% set left = states('sensor.wattslot_plan_today') %}
  {% set today = now().date() | string %}
  {% set tomorrow = (now() + timedelta(days=1)).date() | string %}
  {% set day = state_attr(action, 'plan_date') %}
  {% if has_value(action) and day in [today, tomorrow] %}
  **{{ states(action) }}**{{ ' demain' if day == tomorrow }}
  à {{ as_timestamp(state_attr(action, 'start')) | timestamp_custom('%H:%M') }}
  {% elif left == '0' %}
  Plus rien à lancer
  {% else %}
  Prochaine action indisponible
  {% endif %}
  {% if has_value('sensor.wattslot_plan_today') %}— {{ left }} cycle(s) restant aujourd'hui{% endif %}
```

Dites-nous ce que vous faites de ces capteurs, et lesquels vous aimeriez encore : [donnez votre avis](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml).
