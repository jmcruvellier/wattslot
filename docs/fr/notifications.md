# Notifications et rappels

*[English version](../notifications.md) · [Guide d'utilisation](README.md)*

WattSlot envoie ses messages par Home Assistant, vers un appareil qui a l'**application compagnon de Home Assistant** (un service `notify.mobile_app_…`). Rien n'est envoyé tant que vous n'avez pas choisi un appareil ; seules les alertes des ressources sont activées par défaut, les autres notifications sont à activer. Les réglages sont dans **Réglages › Notifications**.

## Où les envoyer

- **Appareil commun** : utilisé par toutes les notifications qui n'ont pas leur propre appareil.
- **Appareil**, sur chaque notification : pour envoyer, par exemple, la recommandation du jour sur un téléphone et « lancez maintenant » sur un autre.
- **Autre service de notification ou script** : tout autre service `notify.*` de Home Assistant, une entité `notify.*`, ou un script (`script.*`, voir plus bas). Telegram Bot, comme d'autres intégrations récentes, crée une entité par discussion (par exemple `notify.ma_discussion_telegram`) au lieu d'un service : WattSlot la propose et lui envoie ses messages par `notify.send_message`, sans YAML à écrire.
- **Langue du message** : l'une des six langues de l'application.
- **Envoyer un essai** vérifie chaque notification tout de suite.

### Envoyer par un script

Si vos notifications passent déjà par un script de Home Assistant, choisissez-le comme appareil : les scripts sont proposés après les services de notification. WattSlot le lance avec trois variables :

| Variable | Contenu |
|---|---|
| `title` | Le titre de la notification |
| `message` | Son texte |
| `kind` | La notification : `recommendation`, `recommendation_tomorrow` (plan de demain la veille au soir), `week`, `device_now`, `plan_gap`, `battery_full`, `forecast_drop` ou `resources` |

Le script décide qui reçoit quoi, par exemple d'après `kind`. WattSlot n'attend pas sa fin. Exemple :

```yaml
script:
  notifier:
    fields:
      title: {}
      message: {}
      kind: {}
    sequence:
      - action: notify.mobile_app_phone
        data:
          title: "{{ title }}"
          message: "{{ message }}"
```

## Les neuf notifications

| Notification | Quand |
|---|---|
| **Recommandation du jour** | Le plan du jour : équipements, batterie, piscine, bilan et avertissements, avec les équipements sans capteur que vous avez annoncés et dont l'heure de départ est à venir. Une annonce seule ne fait jamais partir le message. **Rythme** : seulement quand le plan change (par défaut : ce qu'il y a à faire, comme le départ d'un équipement, une plage de fonctionnement ou un avertissement, pas ses chiffres), à chaque calcul (un plan sans équipement à lancer n'est pas répété tant qu'il ne change pas), ou une fois par jour à partir d'une heure donnée. **Plan de demain la veille au soir** (désactivé par défaut) : le même message pour demain, envoyé une fois le soir à partir d'une heure donnée (21 h par défaut), pour ne pas rater un départ de nuit. Le plan de demain est recalculé toutes les heures jusqu'à minuit : un départ annoncé le soir peut encore bouger un peu |
| **Planning de la semaine** | Les appareils prévus pour les jours à venir, une ligne par jour (« Samedi 17 Octobre : Lave-linge 11h–13h »), puis ceux sans capteur que vous avez annoncés (« Annoncé · Climatisation de 14h à 16h »). **Jours et heure d'envoi** : un ou plusieurs jours de la semaine, à partir d'une heure donnée (le dimanche à partir de 18h par défaut) |
| **« Lancez X à 14h00 »** | Le cycle prévu d'un équipement va démarrer et il n'est pas encore lancé. Envoyée à la minute, **Prévenir** avant le départ (à l'heure du départ, ou de 5 minutes à 2 heures avant ; 15 minutes par défaut), puis, si vous le choisissez, de nouveau toutes les **Rappeler** minutes jusqu'à l'heure, où part « Lancez X maintenant ». Le rappel est plus court que l'avance. Plus rien une fois l'appareil lancé ou **C'est lancé** touché. Un départ peu après minuit est annoncé la veille au soir. **Prévenir aussi pour les appareils sans capteur** (désactivé par défaut) fait de même pour ceux dont vous avez annoncé la marche : WattSlot ne voit pas s'ils tournent déjà, le message part donc même s'ils sont lancés |
| **Écart au plan** | Un cycle prévu n'a pas démarré 30 minutes après son heure, ou la production solaire s'écarte de plus de 25 % de la prévision |
| **Batterie pleine avant midi** | Le plan prévoit la batterie pleine avant midi : bon moment pour lancer un appareil, le surplus suivant partirait sur le réseau |
| **Prévision de demain en baisse** | La production prévue pour demain baisse de plus de 30 % par rapport à la prévision la plus haute vue jusque-là |
| **Charge complète de la batterie** | Le plan n'atteint pas la [charge complète](battery.md#quand-la-charge-complète-est-hors-de-portée) due : la veille du jour de l'option, celle à régler dans l'application de la batterie (une charge réseau cette nuit, ou pas de décharge demain matin), avec son coût et l'heure où la batterie serait pleine. Une seule fois par échéance, aussi quand elle n'est pas possible de la semaine. **Heure d'envoi** : à partir de 18h par défaut, avant la nuit |
| **Cycle inhabituel** | Un cycle terminé a pris nettement plus ou moins de puissance que les cycles précédents de l'appareil (au moins cinq sur 90 jours) : sa moyenne et son quart d'heure le plus fort sortent tous deux de l'habitude. Une durée inhabituelle seule n'est pas annoncée, car elle dépend de l'usage ; activez **Prévenir aussi des cycles trop longs** pour l'être aussi (au moins moitié plus longs que d'habitude, et de 45 minutes). Une seule fois par cycle, au premier calcul automatique après sa fin, et jamais pour un cycle terminé avant l'activation. Le message donne les heures et les deux puissances ; dites sur la fiche de l'appareil (**Appareils**, **Normal ?**) si c'est normal. Un écart semblable que vous avez déjà dit normal n'est pas renvoyé, sauf s'il est nettement plus fort |
| **Alertes des ressources** | Le disque des données est presque plein, WattSlot utilise beaucoup de mémoire, ou un calcul du plan est très long (voir [Dépannage](troubleshooting.md)). Une fois par jour pour chaque alerte tant qu'elle dure. **Activées par défaut** : désactivez-les ici |

**Silence**, sur chaque notification : rien n'est envoyé entre deux heures (la nuit, par exemple). Choisissez **Aucun**, **Horaires personnalisés**, ou les **Heures de sommeil**, communes à toute la maison. Celles-ci se règlent une seule fois dans **Réglages › Heures de sommeil**, à l'heure de la maison, où vous choisissez aussi les messages qui les suivent ; si vous les changez, tous ces messages suivent. À la première activation, WattSlot propose les messages à mettre en silence, et rien ne change avant **Enregistrer**. **« Lancez X à 14h00 »** et les **Alertes des ressources** ne sont pas proposés : un départ de nuit ne serait pas annoncé. Un message qui ne suit plus les heures de sommeil retrouve ses propres heures.

Pendant le silence, seul **Cycle inhabituel** attend leur fin au lieu d'être sauté, jusqu'à un jour après le cycle.

Une notification envoyée « à partir d'une heure » part avec le premier calcul automatique après cette heure (les calculs ont lieu chaque heure, à la minute choisie dans **Réglages › Calcul**). Le planning de la semaine est une prévision : au-delà de deux ou trois jours, il suit une prévision météo encore incertaine, et le plan est recalculé chaque heure. « Lancez X à 14h00 » et les rappels suivent le plan du moment.

## Rappels

Dans **Planning › Maintenant**, sous le prochain appareil à lancer, **Me le rappeler** envoie une notification au début de son créneau. Elle part sur l'appareil de **« Lancez X à 14h00 »**, ou sur l'appareil commun. Si l'appareil n'est pas lancé et qu'un calcul suivant déplace son créneau, le rappel repart à la nouvelle heure ; il prend fin quand l'appareil est lancé. Un départ déjà annoncé à son heure par « Lancez X à 14h00 » n'est pas répété.

## Des demandes depuis Home Assistant

Dans l'autre sens, une tâche d'une **liste de tâches** de Home Assistant (« lancer le lave-linge », avec une échéance) devient une demande : choisissez la liste dans **Réglages › Calcul**. L'[assistant vocal](assistant.md) peut aussi déposer des demandes.
