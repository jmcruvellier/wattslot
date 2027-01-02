# The screens

*[Version française](fr/screens.md) · [User guide](README.md)*

WattSlot 1.1.0 has a new interface: four screens, **Schedule**, **Report**, **Devices** and **Tracking**, plus **Settings** and an **Assistant** panel. The menu is at the top on a computer, at the bottom on a phone. Your data, your settings and your plan are the same as before.

The previous interface is still there for a while: **Settings › Display › Interface › Previous interface**. Its screens are described in [The previous interface](classic-screens.md), with [where each thing has moved](classic-screens.md#where-to-find-it-in-the-new-interface).

Three things are always at hand:

- **Run a device** asks for an appliance (as soon as possible, on a day, before an hour). Pick the appliance, then when. An appliance already asked for can take one more cycle, or you change one of its pending requests. The requests themselves are followed on the planning. You can make several in a row: the plan is calculated only once, when you leave **Run a device** or the list of requests, after two minutes without a touch, or as soon as you tap **Calculate now**. Until then, the header shows **Plan update scheduled**. The result then stays there (**2 requests placed**, **1 request without a slot**) until you tap it: it opens the list, where those requests are outlined.
- **Data up to date**, at the top, says whether the figures can be trusted; a colour and other words show a problem. Tap it for four separate ages (live measurements, history, weather forecast, plan) and two actions, each beside what it updates: **Refresh** reads again the measurements already received, **Recompute** computes a new plan. Refreshing never changes the plan. While a plan is being computed, even from another device, the header shows **Computing the plan…**, then the screen updates by itself; **Plan not updated** reports a failure.
- **Assistant** opens the assistant beside the screen you are looking at: see [Assistant](assistant.md).

## Schedule

### Now

![Now, on a computer](images/en/now-desktop-light.png)

- **The weather** at the last reading, if a weather entity is chosen, and **the cost** expected today: tap it for its detail.
- **Coming up**: what remains today, such as the appliances to start or a full charge of the battery to decide on. From noon, what starts in the night that follows is added, as well as a full charge that only concerns tomorrow. Before noon, look at tomorrow in **Day**. A device without a sensor that you announced is there too, hatched, until its start time: **Edit the announcement** opens it in **Requests**. Pick one to see its time and why this time. **It's started** tells the app you did it (see [When you say it's started](#when-you-say-its-started)); **Another time** shows the other possible starts, lets you pick an hour or cancel for today; **Remind me** sends a notification at the right time.
- **The home right now**: sun, home, battery and grid, read again every 10 seconds. WattSlot shows the last value Home Assistant received: a sensor that reports once a minute changes once a minute. The line under the house gives the age of the last reading. **≈** marks an average: without a power sensor, WattSlot works the power out of the energy meter, over up to 15 minutes. To see the power itself, declare it for the grid and the battery in Home Assistant's Energy dashboard. Tap one for its detail.
- **Your panels on the roof**: once you have given their number (see [Panels on the roof](your-home.md#panels-on-the-roof)), the roof shows your own panels. Each one fills from the bottom with what its installation produces, out of its maximum power, and glides from one reading to the next; at night they are all dark. The panels of one location stand together, slightly apart from the others. On a computer, point at a panel to read its power and percentage, click it to open the file of its installation on the right, without leaving this screen; on a phone, tap the roof to open the list of installations.
- **Your batteries on the wall**: each battery declared has its box by the door, all the same size, with a gauge that shows its charge at the last reading: red up to 20%, orange above, green from 70%, as in Home Assistant. Point at them to read each level, click them to open the battery detail on the right; on a phone, tap them. A struck-through gauge means there is no recent reading. Beyond four batteries, the house shows the first four; their number is written at the top of the **Battery** value, and the detail lists them all. The light behind a box shows what the battery is doing: it rises while charging, goes down while discharging, and surrounds the box, slowly pulsing, at rest. Its speed does not depend on the power. There is no light without a recent power reading, and it stays still when your device asks for less motion or is too slow.
- **The sky around the house**: the light follows the real sunrise and sunset, and the sky the last reading of your weather entity: clouds, fog, rain, snow, wind. Nothing moves if your device asks for reduced motion. On a slow device, such as some smart displays, WattSlot first draws what moves less finely and less often. If that is not enough, it stops the movement step by step: the sky and the leaves, then the plants and the rain or snow, and last the pool. See [Weather, day and night](#weather-day-and-night).
- **Your pool**: if a pool pump is declared among your appliances, a pool appears in front of the house. The water has no current when the pump is stopped, and moves faster from one speed to the next. Point at it to read the power and the speed of the pump, click it to open its file on the right; on a phone, tap it. The current along the pool shows that the pump is running, not the state of the water. The wind only draws small ripples across it, even with the pump stopped.
- **The house in full screen**: double-click the house or the sky, or double-tap it on a phone. The browser's own bars disappear when it allows it; otherwise, as in some phones and in the Home Assistant panel, the house fills the window. The four values, the panels, the batteries and the pool still open their detail, on top of the house. Do the same again to come back, or press **Esc**, or **Back** on a phone.
- **Light off at night**: in the evening, the room behind the patio door is lit. During your **sleep hours**, its light goes off, in the page as in full screen. Turn these hours on in **Settings › Sleep hours**; **Turn off the light in the house**, on by default, can be turned off there for all your screens at once. It is only a picture: WattSlot neither reads nor controls your real lights.
- **Running now**: what is running or has just stopped. A pause of up to five minutes in the programme still counts as running.
- **Problems and warnings** are not shown under the house: the problems of the app are counted on **Settings** in the menu and listed in **Settings › Status**; the warnings about the plan are in **Day**.
- **The day as it unfolds**: the weather, the curves of the day (solid: measured; dashed: forecast; the grey bands are the off-peak hours) and one line per appliance. Each curve is solid up to the last reading of its sensors, even in the middle of an hour; totals and costs count full hours only. Tap an hour or an appliance for its detail. The line of a pool pump with several speeds has one colour per speed, from the least to the most powerful: point at a block, or tap it, to read the name of its speed.

![Now, on a phone](images/en/now-phone-dark.png)

### When you say it's started

**It's started** confirms the start of the appliance shown, and of that one only. A message says *Start confirmed*, with **Undo**. The appliance stays in sight as *start confirmed, not detected yet* until the measurements show it running.

If you tapped by mistake, **Undo the start** takes back the confirmation, on this screen or by tapping the cycle on the timeline, as long as the appliance has not been seen running. The request and its planned time stay as they were. To give up the request itself, use **Cancel the request**, under **…**.

Every screen uses the same words: *planned*, *start confirmed* (you said so), *running* (the measurements show it), *finished*. If an appliance follows another one that has not finished, WattSlot asks before confirming.

### Tap a cycle to act on it

Tap a cycle on the timeline, or its reason under **Up next**: its request is highlighted in **Requests**, with its state and what you can do now. **It's started** and **Another time** are buttons; **…** holds the rest: **It's finished**, **Edit the request**, **Postpone to tomorrow**, **Cancel the request**. What an action still needs to ask opens in place. With several requests for one appliance, each action changes only the one shown.

- **Postpone to tomorrow** keeps the request and takes it out of today's plan: it moves under **Postponed** and will be planned again from tomorrow. **Put back today** returns it to today's plan. For a cycle without a request, the action is called **Not today**.
- **Cancel the request** gives it up for good, after a confirmation. While the appliance runs, **Remove the request** does the same; the appliance keeps running.
- **Requests**, a tab of the report of the day in **Day** and in **Report**, lists every request of the day shown: the open ones, each with its times, planned energy and actions, then those postponed, finished and cancelled. The badge on the tab counts the ones still open, postponed included. A finished request gives the real times of its cycle, its duration, energy, self-sufficiency and cost, and says whether it started at the announced time or is out of the ordinary; tap it to open that cycle. Self-sufficiency is the share of its energy that came from your sun, split into direct solar and battery; what the battery took from the grid does not count. Without a battery, it is called *solar*. Self-sufficiency and cost are calculated from the hourly measurements of the home: they come once the hour is closed, and an unknown value is not shown. A cycle that runs past midnight counts in full on the day it started, while the report of the day stops at midnight. A request you declared finished without any measured cycle says so. When nothing is left to start, a summary adds up the measured cycles of the day. Tap a cancelled request to read again what was asked. On a phone, a link opens the list. Beyond seven days back, the tab is not shown.
- A cancelled request, or one closed without a measured cycle, stays seven days in **Recent requests**, in the **Cycles** of the appliance.

### When you say it's finished

**It's finished**, once you have tapped the cycle, closes the request and tells the app the appliance has finished. WattSlot then stops waiting: normally it lets a pause of the programme go by before calling it over (20 to 30 minutes, depending on the appliance). Every screen follows at once, and an appliance that starts after this one no longer asks its question.

**It's finished** changes no measurement: the length, the energy and the statistics of the cycle stay those the meter gives. It sends nothing to the appliance. If the appliance still draws power, a message says so and it stays shown as running; it is finished when the measurements say so.

### Day

The same day in full, for yesterday, today, tomorrow or any day of the calendar: the curves on one side, the report of the day on the other. **Why this plan?** gives the goal of the calculation and the reason for each time, in the order of the day. The **Forecast** tab gives the figures and how reliable they are, then compares the first forecast, in grey, with the measurements, hour by hour; today, the curve goes on after the last measurement with the current forecast, in dots. Today's figures give two differences with the first forecast: the one already measured, over the same hours as the observed accuracy, and the one expected at the end of the day. The first forecast of each day is kept 90 days, to compare it with the measurements.

**Favourable solar production from … to …** gives the hours when the panels should produce at least half of that day's maximum. It says nothing of the sky: these hours exist on a cloudy day too.

![Day](images/en/day-desktop-light.png)

### Week

One line per day: the weather and temperatures, the sun expected and its best hours, the appliances to start and the highest level of the battery. An appliance without a sensor that you announced appears on violet hatching: you said it, WattSlot does not place it. Once its hours have passed it is shown with "≈", at the time when the consumption of the home rose, or "Not confirmed" when nothing shows it; an estimated run that you had not announced appears too, yesterday and today. **Curves** and **Table** show the same week in other forms. The day you tap opens beside the list.

![Week](images/en/week-desktop-light.png)

## Reading the charts

An **ⓘ** beside a title opens a short explanation: tap it, or point at it.

Tap the name of a curve or of a colour, above a chart, to hide it; tap again to bring it back. The scale of the chart does not move, and the figures under your finger leave out what is hidden. Tap an hour to open its detail: for the hour in progress, what is measured so far stands beside the forecast over the same minutes (“≈”: the one for the whole hour, spread evenly), then the one for the whole hour. *Measured* and *Forecast* are not curves of their own: they explain the lines, and stay.

## Report

What a **day**, a **week**, a **month** or a **year** cost, against what it would have cost without the sun and the battery, and where the energy of the home came from.

![Report of a day](images/en/report-desktop-light.png)

- **The detail** has a tab for consumption, the curve, the cost, the devices, the forecast against what happened, and, for a day, its requests.
- An amount under one cent reads *< €0.01*; *€0.00* means that nothing was paid. Each amount is rounded on its own, so the lines may differ from their total by a cent.
- Under the house, **Solar production** says how much the panels produced and where it went: used directly, to the battery, to the grid. The house itself shows what the home consumed, so *Direct solar* is only part of the production.
- Today's report counts the measured hours, then the forecast until midnight: this is the **Estimated end of day**. **Measured** keeps the measured hours only, in every tab except the forecast; it then gives the same figures as today's bar in the month.
- A week, a month and a year count measurements only. The day or month **in progress** has a dashed outline, and says until when it is measured; hatching is for missing measurements.
- When the cost is above what it would have been without the sun and the battery, the sentence says what the figure is worth: *so far*, *expected over the day*, *over the day*, or *over the measured hours* when some are missing. The charge of the battery from the grid is given as the cause only when it explains the difference by itself, with no hour missing.
- **How it is calculated** gives the prices and the hours behind the figures.
- What is not measured is written as such: hours without measurements are left out of the totals and counted, never estimated in silence.
- **Devices** gives, for each measured device, what it paid to the grid and what the sun and the battery saved it. The whole bar is what it would have cost without them. *Rest of the home* is what is not measured separately. The selling of electricity and the grid charge of the battery have their own lines, so the total is the saving shown on the left.
- **Unattributed consumption**, in the devices tab, is what the home used without any tracked device explaining it. A chart shows the hours it falls in (the months, for a year), and WattSlot breaks it down from the habits of the home:
  - *Background consumption*: the level of the quiet hours, day and night, with its average power;
  - *Recurring consumption*: what comes back at the same hours, at least one day in four or almost every week on the same day;
  - *Occasional peaks*: a clear rise at an unusual hour;
  - *Other consumption*: the small variations above the background, including habits too small to be recognised.

  This is an estimate, made from the 28 closest measured days, before and after: that of the last two weeks may still move a little, never the total. WattSlot does not guess which appliance is running. It takes 14 measured days; below that, only the total is given.
- A day keeps its measurements for as long as the hourly history (15 months by default).

## Tracking

What the sun and the battery bring in, and how reliable the forecasts are, over time. Everything on the screen follows the **day**, **week**, **month** or **year** you choose; touching a bar chooses its period too. The day you chose follows you from one view to the next: from 29 December, **Week**, **Month** and **Year** open on its week, its month and its year, and **Day** goes back to it. An outline marks the open period, a grey background the day or month being read.

- **Payback**: what was saved over the period, then the part of the price of the installation covered at its end. Enter that price, and the grants, in **Settings › Price of the installation**. The line *To date* does not follow the period.
- The saving is the one of **Report**: what the home would have paid to the grid at the same hours, minus what it paid. It counts from the first measurement of WattSlot: what the installation earned before is not known.
- The year when the price will be covered comes from the last twelve months. It is given only once they are measured almost entirely, and it is an order of magnitude: prices and habits change.
- **Reliability of the forecasts**: each finished day, its first forecast is compared with the measurements for the sun, the home and the battery. The day takes the level of the worst of the three.
- The box to the right of the rating says, for a fair or poor day, **what weighed most** and why, from the measurements of the hours when the gap grew: a device that ran without being planned, a battery charge absent from the forecast… Without a known fact, it says *Cause unknown*. **Details** opens all the causes of the day, as in **Report**. On the charts, a line marks the hours concerned for each fair or poor criterion. These facts are shown side by side: WattSlot does not say that one led to the other.
- Over a week, a month or a year, the box names the one that clearly leads, and the bars give the number of fair or poor days on which each of the three gave the rating. None is named below four days. Below, one chart for each: hour by hour in a day, day by day in a week or a month, month by month in a year. A ▾ marks the days when it gave the rating; touch a bar to read the three together.
- A battery gap can come from the forecast of the sun or of the consumption: the battery follows them. The hourly detail is kept for 90 days.
- **Accuracy by initial confidence**, that of the day's first forecast, says whether a high confidence was worth more than a low one. No percentage is given below 14 days.
- The report and the reliability of each day are kept for good, even once the hourly history is deleted. Days without a first forecast stay *not judged*: nothing is rebuilt.
- Without panels or battery, the screen shows the cost of each period instead of the savings.

## Devices

Appliances WattSlot can schedule under **Controllable**, the others under **Monitored**, those that nothing measures under **No sensor**, then what produces and stores. For each one, its energy today or over 30 days. An appliance with a running time to schedule, such as a pool pump, has no cycles: its sheet shows its power through the day, one colour per speed.

![Devices](images/en/devices-desktop-light.png)

**Devices behind another one.** In Home Assistant, a device of the Energy dashboard can have an *upstream device*: a UPS and the computer plugged into it, for example. WattSlot reads this link by itself, there is nothing to set. In **Devices** and **Report**, the computer stands under the UPS, linked to it by a line, and its energy counts once in the totals and in the *unattributed consumption*.

- The page of the UPS gives the **consumption not broken down**: what none of the devices behind it explains. It can be devices that are not tracked, its own consumption and its losses.
- Shown without its upstream device (the other tab, a search), a device says where it is *included*.
- `≥` in front of an energy: the upstream device was not measured, and the figure adds up the devices behind it only. It is a minimum.
- *At least … missing over its hours without measurements*: the upstream device was not measured all the time. The energy shown is its own, and the known shortfall comes from the devices behind it.
- *Check the measurements*: the devices behind count more than their upstream device. Nothing is adjusted.
- Home Assistant keeps the current link only: past days, months and years follow it too, even if the device was plugged in elsewhere then.

**Unchanged since…** A meter that moved almost every day, then not at all for 14 days, may be stuck: check its sensor in Home Assistant. The device may also simply be unplugged. Its measurements are kept as they are. Its consumption is then said to be unknown, not zero.

**Unusual power** A recent cycle drew clearly more or less power than usual: the appliance comes first in its list, highlighted, and the badges of its tab and of **Devices** count it. Open it and say whether it is normal: the badge goes away, as it does after 7 days without an answer. The badge of **Devices** adds up those of its tabs, and takes the alert colour as soon as one appliance is to be checked; otherwise it only says that a consumption is waiting to be identified. An unusual length alone is only shown among the cycles of the page: it depends on use. The [Unusual cycle](notifications.md) notification tells your phone.

Tap an appliance to open its page:

- **Normal?** compares its last cycle with its usual ones: shape, length, energy and power.
- **Cycles** lists the cycles, by day. A **detailed cycle** has its measured curve. A **rebuilt cycle** comes from the hourly history: its times are to the hour and it has no curve.
- A cycle that has just stopped is there as soon as its end is certain: about half an hour after the power drops, at once if you said **It's finished**. Until then, **Normal?** and **Cycles** say *Analysis waiting to be finalised*, with provisional figures, and the page updates by itself.
- **Month** gives the energy, the cost and the number of cycles of each month and of the last days. `≥` means *at least*: part of the measurements is missing. A month with no known cycle says so, instead of showing zero.
- **Log** keeps what you want to remember: a repair, a cleaning, an unusual cycle. A note is for one day or for **Several days**; when the appliance ran more than once that day, you can choose the cycle. **Cycles** shows the notes of a cycle and of its day, and **Normal?** those that go with the last one, including a period that ended the day before. A note explains nothing by itself and never silences an alert: only your answer in **Normal?**, or a **Fault** noted on a cycle, does.
- **Settings** holds its rules (see [Your home and its rules](your-home.md)), its sensors, its name and its type.

**Say what a device is.** A refrigerator, a television or a hob that the plan does not move has its own **Appliance type**, with its icon, in **Settings**, **Sensors, name and type**. The list is sorted by family and can be searched with everyday words (*fridge*, *AC*). Only the name of the type and the icon change: sensors and settings are kept, and the plan does not use it. In the application, the **Assistant** does: *"How much did my TVs use yesterday?"* gives each television and their total.

- When the names of your devices say what they are, **Devices** carries their number and shows *Types suggested for X appliances*. An appliance to check goes before this number, alone. **See suggestions** lists them: untick those to leave unchanged, touch a line to choose another type, then **Apply**. Nothing is saved before that, and a device left unchanged is not suggested again. **Stop suggesting types** removes this message for good.
- The others, whose names do not say what they are, are under **Other appliances**, below the suggestions: **Choose a type** for those you know, then **Apply**. Later, *X appliances in "Other consumption"*, at the top of **Monitored**, opens the same list. Leaving a device there is fine, for example a plug whose use changes. The type can also be chosen on the page of each device.

**Devices without a sensor.** An air conditioner or an oven that nothing measures can be declared under **No sensor**: give it a name, a type and its usual hours. WattSlot then gives it a share of the *unattributed consumption*. The total of the home never changes.

- When a consumption often comes back at the same hours, **Report**, **Devices** tab, shows it and asks whether you know the device. WattSlot does not guess which one: you identify it, add it to a device already declared, or ignore it. Until you answer, **Devices** carries a badge on every screen; it opens **No sensor**, where the suggestion waits. Ignored ones are listed at the bottom of **No sensor**, where you can have them suggested again.
- **The timeline shows it too**, hatched. For the hours to come, "usually 4:00 to 6:00" gives the share of this device that the expected curve already holds: WattSlot did not choose these hours and starts nothing. Once the hour is measured, the block gives the estimate of the day, or disappears if the habit did not show. Several devices at the same hours share one line.
- **Say what will run on a given day.** Away tomorrow, or cooking at noon instead of the evening? In **Day**, **Requests** tab, under **No sensor**, choose **Will not run**, **Will run** or **Another time**, for today or one of the next six days. Tapping its hatched block on the timeline leads there too. The expected consumption changes and the plan is computed again; **Undo my choice** goes back. The energy is that of the recent days when it ran, in proportion to the hours you choose. The choice is for that day only: the usual pattern does not change, and WattSlot does not control the device. Afterwards, the measurements have the last word: WattSlot looks for its consumption at the hours you gave, otherwise at its usual hours, and assigns nothing if it does not show there.
- An estimate is always marked with ≈ and hatched. It is based on the days when the habit is visible: on the other days, nothing is given to the device. When two devices share the same hours and nothing tells them apart, their consumption stays on a common line, *split unknown*.
- By default the estimate starts today. It can also cover the last 28 days, or start from a date: WattSlot shows what would change first. A device used only part of the year can have its months. The estimate of a day may be refined for 28 days, then it no longer moves.
- Changing the hours applies from today, unless you choose **Also in the past**. Deleting the device keeps its past estimates, unless you choose to remove them; no measurement is ever deleted.
- If a tracked device already measures it, a metered plug for example, choose that device: it is shown under it, with no energy of its own, so nothing is counted twice.
- Once you install a sensor, **Link a sensor** replaces the estimate from its first reading. The device then moves to **Monitored** and keeps its history. If the sensor stops, WattSlot says so and does not go back to the estimate.

These estimates are for the reports and the assistant only: the planning does not use them, except for what you say about a given day. It relies on the measured consumption: a habit that starts or stops, such as heating every morning, is followed within one to two weeks, whether you declare the device or not.

## Settings

Everything is on one page, with a search field.

![Settings](images/en/preferences-desktop-light.png)

- **Electricity**: your [contract](tariffs.md), your **priority** (lowest cost, self-sufficiency…), your grid connection, the **price of the installation** for **Tracking**.
- **Installation**: **your home** (solar panels, [batteries](battery.md)), **rules of a device**, **add a device**.
- **Preferences**
  - **Notifications**: which messages, on which device, when to stay silent ([Notifications](notifications.md)).
  - **Sleep hours**: a start and an end shared by the whole home, the notifications silenced meanwhile, and the light off in the house of **Now** ([Notifications](notifications.md)).
  - **Assistant**: who answers, and the setup of the voice assistant ([Assistant](assistant.md)).
  - **Display**: the **interface**, six languages, five themes (Ivory, Graphite, Ocean, Meadow, Dusk) or **Automatic**, which follows your device's light or dark mode, and the currency. The interface, the language and the theme are kept in each browser.
- **System**
  - **Status**: what is wrong, if anything, and how to fix it; the version; the resources used; the report to attach to a bug report ([Troubleshooting](troubleshooting.md)).
  - **Data**: the check of your meters. An impossible measurement (a dropout counted as thousands of kWh) is corrected or set aside; each correction can be seen, changed or undone, and the original data is never changed.
  - **Calculation**: when the plan is computed, the Home Assistant to-do list and the weather entity to read, how long the hourly history is kept (15 months by default; a shorter duration removes the older hours from WattSlot, not from Home Assistant), and the [sensors](sensors.md) published to Home Assistant.
  - **Home Assistant**: the connection (standalone mode).
  - **Backup**: export or import your home as a file.
- **Other**
  - **Advanced tools**: ready-made templates, the graph of the home, the appliance library.
  - **Help and support**: **What's new**, version by version, **Give feedback**, support the project, and the glossary.

## What's new

After an update that brings something you can see, a window sums it up the first time you open WattSlot in each browser. It does not come back once closed. To read it again, or to see what earlier versions brought: **Settings › Help and support › What's new**. It works without an Internet connection; only the link to the detailed notes leads to GitHub.

## Weather, day and night

With a weather entity, each hour shows the weather Home Assistant gave for it: the reading for a past hour, the forecast for the others. Whether a clear sky is written as sun or as a clear night follows the real sunrise and sunset at the location set in Home Assistant, whatever word the weather service used. An hour without any reading or forecast stays empty.

The house of **Now** uses the same reading. The wind is the current one of the weather entity, if it gives a speed. From 5 km/h, the olive tree and the plants sway and the wind ruffles the pool, more and more as it gets stronger. From 20 km/h, leaves fly past, twelve at most. Without a speed, neither the plants, the pool nor the leaves move, even when the weather says it is windy. The strength of the rain or snow is not measured: it comes from the word of the reading (rain or heavy rain) and from the amount forecast for the hour. Without a weather entity, only the light changes. The slightly warm window at night is part of the picture: WattSlot knows nothing about your lights.
