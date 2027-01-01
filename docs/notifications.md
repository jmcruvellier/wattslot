# Notifications and reminders

*[Version française](fr/notifications.md) · [User guide](README.md)*

WattSlot sends its messages through Home Assistant, to a device that has the **Home Assistant companion app** (a `notify.mobile_app_…` service). Nothing is sent until you choose a device; only the resource alerts are on by default, the other notifications have to be enabled. Settings are in **Settings › Notifications**.

## Choosing where they go

- **Common device**: used by every notification that has no device of its own.
- **Device**, on each notification: to send, for instance, the daily recommendation to one phone and "start now" to another.
- **Other notification service or script**: any other `notify.*` service of Home Assistant, a `notify.*` entity, or a script (`script.*`, see below). Telegram Bot, among other recent integrations, creates an entity for each chat (for instance `notify.my_telegram_chat`) instead of a service: WattSlot lists it and sends to it through `notify.send_message`, with no YAML to write.
- **Message language**: one of the six languages of the app.
- **Send a test** checks each notification right away.

### Sending through a script

If you already route your notifications through a Home Assistant script, choose it as the device: scripts are listed after the notification services. WattSlot starts it with three variables:

| Variable | Content |
|---|---|
| `title` | The notification's title |
| `message` | Its text |
| `kind` | The notification: `recommendation`, `recommendation_tomorrow` (tomorrow's plan the evening before), `week`, `device_now`, `plan_gap`, `battery_full`, `forecast_drop` or `resources` |

The script decides who receives what, for instance from `kind`. WattSlot does not wait for it to finish. Example:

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

## The nine notifications

| Notification | When |
|---|---|
| **Today's recommendation** | Today's plan: appliances, battery, pool, balance and warnings, with the devices without a sensor that you announced and that have not reached their start time. An announcement alone never sends the message. **Frequency**: only when the plan changes (by default: what there is to do, such as an appliance's start, a running period or a warning, not its figures), after each run (a plan with no appliance to start is not repeated until it changes), or once a day from a given hour. **Tomorrow's plan the evening before** (off by default): the same message for tomorrow, sent once in the evening from a given hour (9 pm by default), so that a night start is not missed. Tomorrow's plan is recalculated every hour until midnight: a start announced in the evening can still move a little |
| **This week's plan** | The appliances planned for the coming days, one line per day ("Saturday, October 17: Washing machine 11 AM–1 PM"), then those without a sensor that you announced ("Announced · Air conditioning from 14:00 to 16:00"). **Sending days and hour**: one or more days of the week, from a given hour (Sunday from 6 pm by default) |
| **“Start X at 14:00”** | An appliance's planned cycle is about to start and it has not been started yet. Sent at the minute, **Notify** ahead of the start (at the start time, or 5 minutes to 2 hours before; 15 minutes by default), then, if you choose it, again every **Remind** minutes until the start time, where “Start X now” is sent. The reminder is shorter than the lead time. Nothing more once the appliance is started or **It's started** is tapped. A start just after midnight is announced the evening before. **Also notify for devices without a sensor** (off by default) does the same for those you announced: WattSlot cannot see whether they are already running, so the message is sent even if they have been started |
| **Off plan** | A planned cycle has not started 30 minutes after its time, or solar production is more than 25 % away from the forecast |
| **Battery full before noon** | The plan expects a full battery before noon: a good time to start an appliance, as the next surplus would go to the grid |
| **Tomorrow's forecast drops** | Tomorrow's planned production drops by more than 30 % against the highest forecast seen so far |
| **Battery full charge** | The plan does not reach the [full charge](battery.md#when-the-full-charge-is-out-of-reach) when it is due: the day before the option's day, the option to set in the battery's app (a grid charge tonight, or no discharge tomorrow morning), with its cost and the time the battery would be full. Once per due date, also when it is not possible this week. **Sending hour**: from 6 pm by default, before the night |
| **Unusual cycle** | A finished cycle drew clearly more or less power than the appliance's previous cycles (at least five over 90 days): both its average and its highest quarter-hour are out of the ordinary. An unusual length alone is not notified, as it depends on use; turn on **Also notify of cycles that run too long** to be told as well (at least half as long again as usual, and 45 minutes more). Sent once per cycle, with the first automatic run after it ends, and never for a cycle that ended before you switched it on. The message gives the times and the two powers; say on the appliance's page (**Devices**, **Normal?**) whether it is normal. A similar gap you have already called normal is not sent again, unless it is clearly stronger |
| **Resource alerts** | The data disk is nearly full, WattSlot uses a lot of memory, or a plan computation takes very long (see [Troubleshooting](troubleshooting.md)). Once a day for each alert while it lasts. **On by default**: switch it off here |

**Silence**, on each notification: nothing is sent between two hours (the night, for instance). Choose **None**, **Custom hours**, or **Sleep hours**, shared by the whole home. Set those once in **Settings › Sleep hours**, in the home's time zone, and choose there which messages follow them; if you change them, all these messages follow. The first time you turn them on, WattSlot suggests messages to silence, and nothing changes until you press **Save**. **“Start X at 14:00”** and **Resource alerts** are left out of that suggestion: a start at night would go unannounced. A message that stops following the sleep hours gets its own hours back.

During the silence, only **Unusual cycle** waits for their end instead of being skipped, up to one day after the cycle.

Notifications sent "from a given hour" leave with the first automatic run after that hour (runs take place every hour, at the minute set in **Settings › Calculation**). This week's plan is a forecast: beyond two or three days it follows a still uncertain weather forecast, and the plan is recalculated every hour. "Start X at 14:00" and reminders follow the plan of the moment.

## Reminders

In **Schedule › Now**, under the next appliance to start, **Remind me** sends a notification when its slot begins. It uses the device of **“Start X at 14:00”**, or the common device. If the appliance is not started and a later run moves its slot, the reminder is sent again at the new time; it ends once the appliance is started. A start already announced at its time by “Start X at 14:00” is not repeated.

## Requests from Home Assistant

The other way round, a task in a Home Assistant **to-do list** ("run the washing machine", with a due date) becomes a request: choose the list in **Settings › Calculation**. The [voice assistant](assistant.md) can file requests too.
