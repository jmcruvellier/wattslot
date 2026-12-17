# Battery

*[Version française](fr/battery.md) · [User guide](README.md)*

WattSlot does not control your battery: it simulates how it behaves (it charges on any surplus and discharges on any deficit, like most home batteries in self-consumption mode) to place your appliances where they are most useful. Several batteries are seen as one, and each can have its own settings (see [Several batteries](#several-batteries)). Settings are in **My home › Essentials › Battery**.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| **Never discharge below** | 10 % | The floor: a reserve for the night or a power cut |
| **Higher floor over some ranges** | none | A higher reserve at some hours, for instance 30 % from 6 pm to 10 pm |
| **Maximum charge power** / **discharge power** | enough to charge or empty half the battery in one hour | Your battery's limits, on its datasheet |
| **The battery charges and discharges from … to …** | all day | For batteries that only work at some hours |
| **Aim for a full charge regularly**, at least every N days | off | Lithium batteries recalibrate their charge measure when they reach 100 %: the plan then keeps enough surplus for it, and may skip some pool hours on those days, only when the battery can actually reach 100 % that day |
| **Suggest a charge from the grid when the sun is not enough** | off | Only if your battery can charge from the grid: see below |
| **Power of the charge from the grid**, once the box above is ticked | empty: the maximum charge power | The power the grid charge is computed with; a lower power makes it last longer. Never above the maximum charge power |

The capacity comes from Home Assistant when a sensor gives it, otherwise from its sheet in **My home › Devices** (**Sensors, name and type**).

### When the full charge is out of reach

The plan cannot always reach 100 % before the full charge is due: with too little sun, the battery covers the house during the morning and the surplus left is not enough. WattSlot does not control the battery, but it searches for settings that would reach it, and you choose:

- **no discharge from the start of the active range until a given hour**, on one day. The battery then keeps what it has and only charges;
- **a charge from the grid**, at the cheapest night hours before the active range opens, when **Suggest a charge from the grid when the sun is not enough** is ticked. WattSlot looks for the smallest charge that is enough; the battery's active range must not start at midnight;
- **wait**, with the grid option: the first day after the due date that reaches it without changing anything, if there is one in the week.

- **Planning › Week** opens with a notice: one option in one sentence, for instance "Full charge due Thursday 17. To reach it on Tuesday 15: no discharge from 6:00 to 13:00 that day (about €0.40 more). Set this in the battery's app.", or several to choose from, each with its day and cost. The cost is the difference with the plan of that day: "no extra cost", or a saving when the night charge costs less than the peak hours it avoids. In the line of each of those days, the battery column shows the levels with the option (morning, highest, evening), with the levels as the battery is set below them, and the option itself under the appliances.
- In that day's view, the **Battery at midnight** tile repeats the option and its cost, and the **appliance schedule** shows it on the battery line, hatched: a grid charge replaces the planned discharges, a range without discharge replaces them over its hours. Its tooltip gives the cost and the time the battery would be full. Under **Planning**, **The day** lists the option at its time, then the time the battery would be full.
- **Today** shows, the day before, a **Full charge** card with tomorrow's cheapest option: a grid charge happens during the night. After midnight, the card keeps tonight's option until it ends; a grid charge planned for the following night is then shown as **Next night**. **See the options** opens **Planning › Week**. Without a battery script, **It's set** on the card tells WattSlot you have set the option in the battery's app: a new computation counts it at once (the battery starts higher after a grid charge), the schedule, **The day** and the week show it as set, and it is no longer suggested. **Cancel** undoes it.
- **Planning**, on the day of an option, shows a **Full charge** card above **My requests**: its range, energy, cost and the hour the battery would be full, marked *proposed*. **Confirm** counts it (with a battery script, it schedules it): a new computation follows, and that day's curves, grid, indicators and **The day** include it, with the battery level at the end of a grid charge; the following days start from the battery it leaves. The card then says *confirmed* (*scheduled* with a script), and **Cancel** undoes it. Only one option is confirmed at a time. **Dismiss** hides an option you don't want that day: it is no longer shown, notified or scheduled in automatic mode; the other options stay, and it may come back another day if the full charge is still due.
- When no option is enough, the notice says the full charge is not possible by then.
- The **Battery full charge** [notification](notifications.md) (off by default) sends the option to set the day before, from 6 pm.

The search starts today, with only what has not begun yet at the time of the computation (after midnight, tonight's grid charge stays suggested), tries the sunniest days first and keeps, for each option, the cheapest day. The cost is the difference of that day's plan with and without the option; for a grid charge, it includes the price of the night hours. When the full charge is already overdue, the search covers the whole week and keeps the earliest day. The plan shown stays the one of your battery as it is set.

### Applying an option with a script (experimental)

WattSlot does not talk to your battery directly: each integration exposes its own entities. Under **My home › Battery › Advanced**, **Apply the options with the script** takes a Home Assistant script that sets your battery. The **Full charge** card of **Today** then shows **Schedule**: WattSlot runs the script when the option starts, then when it ends.

| Variable | At the start | At the end |
|---|---|---|
| `action` | `grid_charge` or `hold` (no discharge) | `end` |
| `start`, `end` | the option's hours, such as `"04:00"` and `"06:00"` | |
| `energy_kwh` | grid charge: energy to store | |
| `power_w` | grid charge: its power, the one set in **Power of the charge from the grid** or else the maximum charge power | |
| `target_percent` | `100` | |

`end` puts the battery back in its usual mode. **Cancel** before the start runs nothing; during the option, it runs `end` at once. An option whose end has passed while WattSlot was stopped is not started late. **Try the script (end only)** runs `action: end` with `test: true`. The calls need Home Assistant to be connected; the card shows **Scheduled** with the hours of the calls.

**When**, once a script is chosen: **after my approval** (the **Schedule** button) or **automatically**: WattSlot then schedules tomorrow's cheapest option itself as soon as the plan suggests it, and an option you cancel is not scheduled again. A scheduled option counts as set: the plan of its day includes it (the battery starts higher after a grid charge, or does not discharge over the range), so it is no longer suggested and the notification is not sent. The appliance schedule shows it as a solid block on the battery line, **The day** lists it at its time, and the week shows it on the line of its day.

An example to adapt to your battery's entities:

```yaml
alias: Battery full charge
mode: queued
fields:
  action: {}
  energy_kwh: {}
sequence:
  - choose:
      - conditions: "{{ action == 'grid_charge' }}"
        sequence:
          - action: select.select_option
            target: {entity_id: select.my_battery_mode}
            data: {option: Force charge}
      - conditions: "{{ action == 'hold' }}"
        sequence:
          - action: number.set_value
            target: {entity_id: number.my_battery_discharge_limit}
            data: {value: 0}
      - conditions: "{{ action == 'end' }}"
        sequence:
          - action: select.select_option
            target: {entity_id: select.my_battery_mode}
            data: {option: Self-consumption}
          - action: number.set_value
            target: {entity_id: number.my_battery_discharge_limit}
            data: {value: 100}
```

## Several batteries

The settings above apply to all your batteries. When the home has several, the **Battery** sheet lists each one under **Settings per battery**: **Give this battery its own settings** opens the same settings for that battery alone; **Go back to the home's settings** removes them.

Outside the three-phase case described below, the calculation sees your batteries as one:

- the **powers** add up (with no setting, each counts for half its capacity per hour). The powers set for the home are those of all your batteries together: a battery without its own settings takes its share of them, according to its capacity;
- the **floor** follows each battery's capacity: 30 % of a 2 kWh battery and 10 % of a 6 kWh battery keep 1.2 kWh in reserve, hour by hour with the ranges;
- the **active range** is when at least one battery runs, and the **full charge** follows the battery that asks for it most often.

This is exact for batteries connected at the same place.

In a **three-phase** home (see [Your home and its rules](your-home.md#three-phase-homes)), a box asks whether **the battery offsets the total of the three phases** (it follows a three-phase meter) or only its own phase. A battery that only offsets its own phase charges on the surplus of that phase and covers its deficit only: a washing machine on phase 1 is not covered by a battery on phase 2. The plan calculates it that way when:

- the battery's **phase** is set in its sheet, and the box is unticked;
- the **consumption of each phase** is measured (an import sensor for each phase on the grid connection, and the phase of every solar installation and battery).

Batteries on the same phase are seen as one, with their own content; the batteries that offset the total come after them. Otherwise, all batteries are calculated on the total of the home, as before.

When one of these conditions is not met, WattSlot says so instead of silently falling back to the total: the **By phase** card of **Planning** tells what is missing (an import sensor for a phase, the phase of a battery or a solar installation, or simply a few more days of history for the per-phase sensors), and the same reason is listed under **Settings › App status**. A battery whose charge level cannot be read in Home Assistant is left out of the calculation; it is listed there too.

The **appliance schedule** then has one line per phase ("Battery phase 2", "Battery phase 3"), each with its own planned and measured charges and discharges, and a "Battery (total)" line for the batteries that offset the total. The **Battery (SoC)** curve shows all your batteries together; under it, a smaller curve shows each phase (planned and measured), then each battery of a phase that has several (measured only). Beyond today, the plan only knows their total content and shares it between them according to their capacity.

**Each battery, measured.** When a battery line of the appliance schedule groups several batteries (all of them in a single-phase home, or those of one phase), a thinner line under it shows, for each battery, its measured charges and discharges. The forecast stays that of the group: how batteries connected at the same place share the work depends on their own controllers, and WattSlot cannot predict it. These lines make it visible when one battery discharges into another. In the same way, the **Battery (SoC)** curve is followed by a smaller curve of the measured charge level of each battery.

## What you see

- **Today**: the charge now, its highest point and its level at midnight. With several batteries, the charge of the home is their mean, weighted by capacity, and each battery is listed below with its own charge, its content and what it is doing right now. The percentage is the last reading; the powers are averaged over the last quarter of an hour.
- **Planning**: a **Batteries** card lists each battery the same way when there are several; the planned charge (dotted) against the measured one, the floor line, and the battery's charge and discharge in the appliance schedule.
- **Battery full before noon** ([notification](notifications.md)): the next surplus would go to the grid, a good time to start an appliance.

## Good to know

- WattSlot only **recommends**. Controlling the battery (slowing its charge in the morning so that it is not full before the solar peak, charging it at off-peak hours) is planned for a later version, device by device.
- The battery's real behaviour is measured: if it differs from the settings (a lower power, a different floor), the measured curve shows it.
