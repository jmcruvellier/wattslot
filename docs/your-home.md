# Your home and its rules

*[Version française](fr/your-home.md) · [User guide](README.md)*

The rules of each appliance are on its page in **Devices** (**Settings** tab); your priority, contract, grid connection, panels and batteries are in **Settings**. A ready-made template sets most of it in one go; then adjust what differs in your home.

## What WattSlot does with each device

The **type** of a device decides what the plan can do with it, through its **behaviour**:

| Behaviour | Typical devices | What the plan does |
|---|---|---|
| **Cycle to start** | Washing machine, dryer, dishwasher | Picks the best start for one program, knowing its usual energy and length (learned from the history) |
| **Energy needed by a deadline** | Water heater, electric car | Delivers a given energy before an hour, without exceeding a power (all at once or in steps) |
| **Runtime to schedule** | Pool pump | Places a number of hours per day, by season, when the sun produces the most |
| **Storage** | Home battery | Charges and discharges around the plan (see [Battery](battery.md)) |
| **Production** | Solar panels | Gives the forecast |
| **Grid exchange** | Your meter | Measures what you buy and the surplus |
| **Tracked consumption only** | Fridge, TV, anything else | Measured, counted in the consumption, never placed |

Untick **Scheduled by planning** on a device to keep it only monitored.

## When a cycle is due

A cycle (washing machine…) is placed on a day when something asks for it:

- **A request**: **Run a device**, *as soon as possible* or on a date. **Date** says what the date means: *On that day* (the default) runs the cycle on that day, at the best time; *By that day at the latest* lets it run from today, on the best day until that date, but not on the day of an earlier “at the latest” request for the same appliance: requests spread over the coming days stay spread out. With **Finished before**, the cycle ends before the hour you give: on the chosen day (for an “at the latest” request, a dishwasher asked for in the evening, by tomorrow and done before 19:00: tonight, during the night or tomorrow in the sun), on the day it runs otherwise; if no time slot allows it, the plan still schedules the cycle and says so. The planning shows them: see [Screens](screens.md).
- **A Home Assistant to-do list**: choose the list in **Settings › Calculation**; a task such as "run the washing machine", with a due date, becomes a request.
- **A recurrence**, in the device's **Cycle rules**: every N days since the last cycle, on some days of the week, or an advanced rule (iCalendar format). The recurring Home Assistant tasks of that device are then ignored.

Other cycle rules:

- **Starts after the end of** another device: the dryer after the washing machine, the same day.
  - **At the latest** so many hours after it ends: so that wet laundry does not wait. The calculation keeps the two cycles close; if the limit cannot be kept, the device is placed as close as it can be and a warning of the plan says so. Empty: no limit.
- **May be postponed by** N days at most (2 by default): a waiting cycle can move to a better day for your objective. With the *lowest cost*, the plan compares what the cycle would cost each day: tonight's off-peak hours, tomorrow's sun (counted at 80%, 70% beyond, since a forecast can be wrong), the colour of the day once it is published (before that, the average of the colours). A postponed cycle says how much it should cost that day, compared with today.

## Water heater

In the water heater's sheet, under **Behaviour**, its **Type**: *electric resistance* (the default) or *heat pump*. A heat pump takes heat from the air, and heats for longer when the air is cold. For one, say where its **air is drawn from** (*outdoors*, or an *indoor room* such as a garage or cellar), the Home Assistant **sensor of this air** if you have one (otherwise the outdoor temperature of the weather entity, or of Open-Meteo), and its **electric backup**: *none*, or *automatic below* a temperature. Once saved, the sheet shows the **heating time learned against the air temperature** (*around 0 °C: about 3 h 30 · around 15 °C: about 1 h 30*): each measured cycle takes the mean temperature of the air while it ran, from the sensor (Home Assistant's statistics) or else from Open-Meteo (the last 92 days). WattSlot starts from the usual curve of a heat pump and moves towards your measurements as their temperatures spread out; it does not extrapolate more than 5 °C beyond the temperatures seen. Measured cycles only go back to the installation of WattSlot. The calculation uses it: each possible start of the water heater costs the energy learned for the temperature forecast at that hour (from the weather entity, otherwise Open-Meteo), and the day of a waiting heating cycle is chosen the same way. The plan then weighs a shorter heating in the milder hours against the off-peak hours and what the battery needs, according to your objective. The plan says it for each heating: about how many kWh at that start, and how much less than at the coldest hour of the day, or how much more than at the mildest one when price, sun or battery outweigh it. The duration of each heating follows the same law: longer at a cold start, shorter in the milder hours. The slot on the schedule has the length of its start, and *finished before*, chained appliances and the overflow after midnight take it into account; the plan gives it too (*about 2.2 kWh and 4 h 40 min of heating at this start*). With a sensor, the forecast is corrected to what the sensor would read: over the last 30 days, WattSlot compares the sensor with the outdoor temperature of Open-Meteo, hour by hour, and learns how the sensor follows it, with a constant gap for a sensor that follows outdoors (a shelter, a north-facing wall), or damped for a room that varies less (a cellar stays around 11 °C whether it is 0 °C or 15 °C outdoors). The sheet says it (*The sensor reads 3.3 °C more than outdoors on average…*). It needs 7 days of readings and the position of the home in Home Assistant; otherwise the forecast is used as it is. If the sensor does not read the air the heat pump draws, remove it from the sheet.

For any water heater, the sheet also sets a **gap between two heatings**: *none* (the default), or *at least* a number of hours (12 offered). The next heating then does not start before this gap after the end of the previous one, even at a cheaper hour, including a heating of the day before that ran past midnight: a cycle finished at 1 am no longer lets the plan start the next one at 2 am, with the tank still hot. The gap stops where the cycle still fits in the day, and a start you chose yourself is kept.

## Time constraints

For any placed device, in its **Time constraints**:

| Constraint | Example |
|---|---|
| **Forbidden** from … to … | No washing machine between 10 pm and 7 am (noise) |
| **Not before** … | Dishwasher not before 9 am |
| **Finished before** … | Car charged before 7 am |

A constraint is strict by default. Tick **Soft** to have it met if possible: otherwise the plan places the device anyway and says so.

## Energy needs and runtimes

- **Energy needed by a deadline**: the energy to deliver, the maximum power, **Not before** and **Before** hours, **In steps** (all or nothing at full power, for a simple on/off plug), and **Every day** or only when a task asks for it.
- **Runtime to schedule**: one or more **speeds** with their power (eco, silent… for a variable-speed pump), the **minimum hours per day** in summer, mid-season and winter, the days that can be skipped when the battery needs its full charge, and the maximum number of starts per day. With no speed set, a single one is used, at the power measured over the last 30 days. A season set to 0 h schedules no hour on those days, even when there is solar surplus; above 0, the minimum is guaranteed and extra hours may be added to absorb a surplus.

## Panels

Needed only if Home Assistant's Energy dashboard has no solar forecast: describe each **array** (one per orientation) with its **peak power** (kWp, on the installer's invoice), its **tilt** and its **orientation**, plus the inverter's maximum power if it caps the production. WattSlot then computes a forecast with Open-Meteo, at your Home Assistant's location (rounded). A forecast integration in Home Assistant (Forecast.Solar, Solcast…) is usually more accurate.

### Panels on the roof

To see your own panels on the house of **Now**, open **Settings › Your home › Solar panels** and give two more things for each installation:

- its **location**: terrace, garage, garden… The panels of one location are drawn together, slightly apart from the others. Leave it empty if all your panels are in the same place.
- its **number of panels**, all arrays together.

Each panel fills with what its installation produces, out of its peak power, or of the inverter's maximum power if that is smaller. While an installation has no number of panels, the roof keeps its usual drawing. The roof has room for ten panels, fewer with several locations: beyond that, each location keeps its share. The forecast does not depend on these two fields.

To choose where a group of panels stands, open one of its installations (click a panel on a computer, or **Devices › Sun › Installations**), then its **On the roof** tab: in a row, in a column or on two rows, to the left or right of the others, at the top or bottom. When a location has several installations, **Order within the group** puts them in the order of your real roof: choose one and move it to the left or right, or reverse them all. The preview follows each choice, and **Save** keeps it for the whole location. The roof has two rows of five panels: a choice that does not fit with the other groups is struck through. The sensors, name and type of an installation are in its card, in **Settings › Your home › Solar panels**.

## Three-phase homes

> **Experimental.** Three-phase support has been checked on simulated homes and is only starting to run on real installations. If something looks wrong in yours, please [tell us](https://github.com/jmcruvellier/wattslot/issues) and attach the report from **Settings › Status**.

The first steps ask whether your home is **single-phase** (the default) or **three-phase**; afterwards, this is set in **Settings › Grid connection**, and the **Three-phase** step of the setup checklist leads you to what is left to set. WattSlot reads what the names in Home Assistant say: when a sensor or a device names a phase (`l1`, `phase 2`, `phase a`, `channel c`…), the device takes that phase, a new home is suggested as three-phase when at least two different phases are named, and the phase meters of a three-phase meter are suggested in the sheet of the grid connection. Check these suggestions: a name can be misleading. In a three-phase home:

- **My meter sums the three phases** (ticked by default): what you export on one phase offsets what you import on another, as most smart meters do. Untick it if each phase is metered separately.
- Each device's sheet then asks which phase it is **connected to**: phase 1, 2 or 3, all three phases for a three-phase device (car charger, heat pump…), or *I don't know*. This also applies to each battery and each solar installation.

**Power limit of each phase.** With the **contract power** set in **Settings › Contract**, each phase gets a third of it (4 kVA per phase for 12 kVA). The plan then avoids running together, on one phase, appliances that would draw more than that: it moves one to another hour. A three-phase device counts for a third on each phase, and the production of the solar installations connected to the phase is deducted. A device whose phase is not set is not limited.

**Consumption of each phase.** By default the limit only counts the appliances the plan places. To count the rest of the consumption of each phase too, open the sheet of your **grid connection** (**Devices** tab, **Sensors, name and type**) and add an **import sensor for each of the three phases** (three-phase meter, a clamp on each phase…), and the export sensors if you have them; for each one, choose the phase it measures. Keep the sensor of the total if there is one: phase sensors are never counted twice. The phase of every solar installation and battery must be set as well. WattSlot then learns the usual consumption of each phase from the history, like it does for the whole home.

An appliance that exceeds its phase on its own stays placed, with a warning in the plan.

**Batteries.** Once the consumption of each phase is measured, a battery that only offsets its own phase is calculated on that phase: see [Battery](battery.md#several-batteries).

**A meter that counts each phase apart.** With **My meter sums the three phases** unticked, and once the consumption of each phase is measured, the cost is counted phase by phase: what one phase exports no longer offsets what another imports. The plan then places an appliance under the surplus of its own phase, and the cost, bought and sold energy of the plan are those the meter bills. What is on no phase (a device or a solar installation whose phase is not set, a battery that offsets the total) is shared equally between the three. The curves then show, hour by hour, what the three phases buy and sell together: an hour can have both.

**What you see.** When the plan is calculated by phase (batteries that only offset their phase, or a meter that counts each phase apart), the grid detail of **Schedule** and the **Forecast** tab of **Report** show a **By phase** card: what each phase buys from and sells to the grid over the day, as planned and, with phase sensors on the grid connection, as measured so far. The battery curve is then the one of the plan.

**Particular installations.**

- **Three-phase hybrid inverter** (one inverter for the panels and the battery, connected to the three phases): choose **All three phases** for the solar installation and for the battery. The battery then offsets the total of the home, and the production is spread equally over the three phases.
- **Several solar installations of different sizes**: the forecast is shared equally between the installations, whatever their power. With very different sizes on different phases, the surplus planned for each phase is only approximate.
- **A device connected to two phases only**: there is no setting for it yet. Leave **I don't know**: the device is still planned, but it is not counted in the power limit of a phase, and the **Three-phase** step of the setup checklist keeps asking for its phase.
- **3×230 V without neutral** (each device is connected between two phases): not covered yet. Leave the home as **single-phase**: the plan is then calculated on the total of the home, as for any single-phase home.

## Objective

**The planner aims for**:

| Choice | In short |
|---|---|
| **The lowest cost** (default) | The lowest bill: buy at the cheapest hours, use the surplus rather than selling it cheap |
| **Autonomy** | Buy the least energy from the grid, even if a bit more expensive |
| **Self-consumption** | Use as much of your production on site, even if it means buying at peak hours |
| **The least CO₂** | Buy when grid electricity emits the least (needs a carbon intensity sensor) |
| **A compromise** | Free weights between cost, buying, surplus, CO₂ and battery care |

## Templates, backup and sharing

- **Ready-made templates** sets behaviours, tariff, objective and battery at once. **See what would change** before **Apply the template**: devices it does not know stay as they are.
- **Back up or share** exports your home and its settings as a readable file, and imports one back: to keep a copy, move to a new installation, or attach to a bug report. Your Home Assistant connection is never in it.
