# Sensors in Home Assistant (experimental)

*[Version française](fr/sensors.md) · [User guide](README.md)*

WattSlot can write some of its forecasts to Home Assistant sensors, so that your dashboards, your automations or another integration can read them. This is **experimental** and **off by default**: the sensors and their format may still change.

## Home consumption forecast

Switch on **Settings › Calculation › Sensors in Home Assistant › Publish the home consumption forecast**. Nothing else to install: WattSlot uses the connection it already has, as a Home Assistant app or with Docker.

Three sensors appear in Home Assistant, in kWh:

| Sensor | Value |
|---|---|
| `sensor.wattslot_home_consumption_forecast_remaining_today` | Expected consumption of the home from now until midnight |
| `sensor.wattslot_home_consumption_forecast_today` | Consumption of the whole day: measured until the last reading, expected after |
| `sensor.wattslot_home_consumption_forecast_tomorrow` | Expected consumption of tomorrow |

These are the numbers behind the consumption curve of **Schedule**: the usual consumption of your home at each hour (same day of the week first, adjusted to what the last days show), plus the appliances the plan has placed. The battery is not part of it. The whole day of today is what was measured until the last reading, then the forecast of the hours left.

Each sensor also carries two attributes: `forecast_date` (the day the forecast is for) and `computed_at` (when the plan was last computed).

## Today's plan

Switch on **Settings › Calculation › Sensors in Home Assistant › Publish today's plan**, apart from the consumption forecast. Two sensors appear, for a dashboard card, an automation or a phone widget that reads a single entity:

| Sensor | State | Attributes |
|---|---|---|
| `sensor.wattslot_next_action` | The next cycle to start, as **Schedule › Now** shows it (`Washing machine`, then `Washing machine #2` for a second cycle of the day); once nothing is left today, the first one of the coming night, which ends with the morning's off-peak hours or, without them, at sunrise; unavailable when there is none either | `appliance`, `rank`, `start` and `end` (date and time), `reason`, `late` (the planned start has passed), `waits_for` (the appliance whose end it waits for) |
| `sensor.wattslot_plan_today` | The number of cycles left to start today | `cycles`: each cycle of the day in order, with `cycle`, `appliance`, `rank`, `start`, `end` (planned, then measured once the appliance has stopped) and `status` (`planned`, `started`, `done`, `missed`); `grid_import_kwh` and `cost_eur` of the day: measured so far, then expected, as in **Report** |

Both also carry `plan_date` and `computed_at`. For a start of the coming night, the `plan_date` of `sensor.wattslot_next_action` is tomorrow: to know whether anything is left **today**, read `sensor.wattslot_plan_today`. In an automation, check `start` before acting: the sensor announces a start, it does not say that the time has come. Their names stay the same when you rename an appliance: its name is in the attributes. The reason is written in the language of the notifications.

## When they are updated

- after each plan computation (every hour by default);
- every quarter of an hour, because the rest of today decreases with time;
- each time WattSlot reconnects to Home Assistant;
- for today's plan, also right after **It's started** or **Undo the start**.

A sensor is **unavailable** when WattSlot has no plan for that day yet: before the first computation, or just after midnight until the next one. An integration that reads it should then fall back to its own estimate.

## Good to know

- **No history of their own.** A forecast is not a measurement: the sensors have no `state_class`, so Home Assistant keeps no long-term statistics for them. Their recent states stay in the history like any other sensor.
- **No device, no settings in Home Assistant.** These sensors are written through Home Assistant's API: they have no unique ID, so they cannot be renamed, hidden or assigned to an area from Home Assistant's interface.
- **After a restart of Home Assistant** they disappear for a moment, then come back when WattSlot reconnects, usually within a minute.
- **Switching the setting off** removes them from Home Assistant.
- **Administrator account.** With Docker, the account used for the Home Assistant connection must be an administrator: Home Assistant only lets administrators write states. Otherwise the setting shows that Home Assistant refuses the write.
- WattSlot never offers its own sensors when you choose the sensors of your home: it does not read back what it publishes.

## Example: a dashboard card

```yaml
type: entities
title: Home consumption forecast
entities:
  - sensor.wattslot_home_consumption_forecast_remaining_today
  - sensor.wattslot_home_consumption_forecast_today
  - sensor.wattslot_home_consumption_forecast_tomorrow
```

## Example: the next action on a card

```yaml
type: markdown
content: >
  {% set action = 'sensor.wattslot_next_action' %}
  {% set left = states('sensor.wattslot_plan_today') %}
  {% set today = now().date() | string %}
  {% set tomorrow = (now() + timedelta(days=1)).date() | string %}
  {% set day = state_attr(action, 'plan_date') %}
  {% if has_value(action) and day in [today, tomorrow] %}
  **{{ states(action) }}**{{ ' tomorrow' if day == tomorrow }}
  at {{ as_timestamp(state_attr(action, 'start')) | timestamp_custom('%H:%M') }}
  {% elif left == '0' %}
  Nothing left to start
  {% else %}
  Next action unavailable
  {% endif %}
  {% if has_value('sensor.wattslot_plan_today') %}— {{ left }} cycle(s) left today{% endif %}
```

Tell us what you do with these sensors, and which other ones you would like: [give feedback](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml).
