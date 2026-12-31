# Troubleshooting and FAQ

*[Version française](fr/troubleshooting.md) · [User guide](README.md)*

## Start with App status

**Settings › Status** (or the coloured dot beside **Data up to date**) lists what is wrong, by severity: **Blocks the plan**, **Less accurate plan**, **To watch**. Each problem says what to do and has a **Go there** link. **Check again** re-runs the checks. Their number shows on **Settings** in the menu.

The **Resources** section shows the processor (average over 15 minutes and peak, as a share of one core), the memory (with its peak, and either the container limit or the machine memory), the space used on the disk that holds the app's data, the size of that data (measured every 10 minutes) and, on Linux, what the app wrote to disk over the last 24 hours (database, history and its compactions: useful to watch the wear of an SD card or an SSD). Each line opens on its curve over the last 24 hours, one point a minute, kept across restarts; hover over it to read a value. A dashed red line marks the alert threshold: the alert goes off when the curve rises above it. For the disk, it is the first of its two alerts to be reached (disk nearly full, room for a backup); on the data curve, it is the size the data could reach before that alert, if nothing else filled the disk. The processor has none yet. The memory limit is the container's when it sets one; otherwise it is the memory of the machine, shared with everything else running on it. An hourly summary of these resources is also kept for 30 days, and the last 7 days go into the report below.

| Problem | What to do |
|---|---|
| The application does not know the Home Assistant address | As an app: restart it. Standalone: set the address and log in (**Settings › Home Assistant**) |
| Home Assistant does not respond | Check that Home Assistant is running, and that the access token is still valid (standalone) |
| The Energy dashboard is not set up | Declare your grid meter, and your solar production if any, in Home Assistant: Settings › Dashboards › Energy |
| Your home is not saved yet | Follow the first steps: check the proposed devices, then save |
| No solar forecast | Add a forecast to the Energy dashboard (Forecast.Solar, Solcast, Open-Meteo…), or describe your panels in **Settings › Solar panels** |
| A sensor no longer exists / is unavailable / has sent nothing for a day | Replace it on the page of the device (**Devices**, its **Settings** tab), or check the device and its integration in Home Assistant |
| A sensor is a statistic from an integration | The Energy dashboard can use a statistic of an integration (its identifier contains `:`, a Linky meter for example) instead of an entity. WattSlot reads its hours from the Home Assistant statistics every quarter of an hour; they often arrive a day late, and hours not yet received are left out of the calculations instead of counting as zero. If the integration also has an entity for the same meter, choosing it on the page of the device gives live readings |
| No new hour of a statistic since a date | The integration that provides this statistic has published nothing for more than two days: check it in Home Assistant |
| Home Assistant refused to send the sensor readings | No live measurement reaches WattSlot. Open **Settings › Home Assistant** and check the connection; if the error persists, attach the report to a bug report |
| No history in Home Assistant for some sensors | Home Assistant returned no statistics for these sensors (named with their device): the plan starts from their live measurements only. Check their `state_class` in **Developer tools › States**; WattSlot asks again at start-up and then every day |
| No plan could be computed for more than 2 hours | Look at the other problems, or **Recompute** in **Data up to date**, at the top of the screen |
| Your home has panels but no export sensor on the grid connection | The surplus sent to the grid is counted as consumption, and the plan underestimates the sun available. If your meter measures the energy returned to the grid, add that sensor in the sheet of the grid connection (**Devices**, then **Settings › Sensors, name and type › Add an export sensor**); if your installation never exports, there is nothing to do |
| The plan is not computed phase by phase (three-phase homes) | The message says what is missing: an import sensor for each phase on the grid connection, the phase of a solar installation or a battery, or a few more days of history. See [Your home and its rules](your-home.md#three-phase-homes) |
| A battery is not counted in the computation | Its charge level cannot be read in Home Assistant: check its charge level sensor in its sheet, and the device or its integration in Home Assistant |
| Little free space on the data disk (under 20% of the disk, between 2 and 20 GB), or not enough for a backup (twice the size of the database and the main store) | Free up space on this disk; as a Home Assistant app, you can also shorten how long readings are kept in its options |
| WattSlot uses a lot of memory for 15 minutes (75% of its container limit, or 1 GB without a container limit) | If it lasts, restart the application and attach the report to a bug report |
| The last plan computation took 10 minutes or more | If it lasts, attach the report to a bug report |

These resource alerts are also sent as notifications, once a day while they last; switch them off in **Settings › Notifications › Messages**.

## The app does not start: "NumPy was built with baseline optimizations (X86_V2)"

The log ends with `RuntimeError: NumPy was built with baseline optimizations: (X86_V2) but your machine doesn't support: (X86_V2)`, or with a message from WattSlot about **x86-64-v2** instructions.

The processor seen by Home Assistant does not report the instructions that WattSlot's planning engine needs. On almost every PC from the last fifteen years, the processor has them, but a **virtual machine** can hide them: on Proxmox, the CPU types `kvm64` and `qemu64` do.

On Proxmox:

1. Select the Home Assistant virtual machine.
2. Open **Hardware**, then double-click **Processors**.
3. Set **Type** to **host** (or **x86-64-v2-AES** if you move the virtual machine between different servers).
4. Click **OK**.
5. **Stop** the virtual machine completely (a restart from Home Assistant is not enough), then start it.
6. Start the WattSlot app again.

Other hypervisors have the same setting (for example *host-passthrough* with libvirt / virt-manager). It also benefits Home Assistant and the other apps.

## Known limits of version 1.1.0

- **WattSlot recommends only.** It starts no appliance and does not control the battery, apart from the [experimental script](battery.md#applying-an-option-with-a-script-experimental) if you set one up.
- **Three-phase homes are experimental**: checked on simulated homes, hardly yet on real ones. See [Three-phase homes](your-home.md#three-phase-homes).
- **An average is not a power.** Without a power sensor, **≈** marks an average over up to 15 minutes: it follows a change late.
- **It's finished cannot be undone.** **It's started** can, until the appliance is seen running.
- **Hours without measurements** are counted and left out of the totals, but WattSlot does not say whether the sensor, Home Assistant or WattSlot itself was stopped.
- **The weather, the forecast accuracy and the carbon footprint** of past hours start with the update to 1.1.0.
- **The first report after the update** can take a minute or more, depending on your hardware and the length of your history: WattSlot adds up the past months once and for all.
- **On a narrow screen**, the line of the current time can cross a figure of the timeline.
- **The assistant** depends on its language model. A small local model can take a minute or two, or explain a choice badly; check on the screen. The answers marked *Figures from WattSlot* do not come from the model.
- **Customize**, for the cards of Charts, exists only in the [previous interface](classic-screens.md#what-only-this-interface-does).

## Reporting a bug

1. **Settings › Status › Prepare a report**: a file describing the state of the app, **without device names, sensor identifiers or location**. The preview shows everything it contains, including the planning runs of the last seven days: for each run, the start time announced for each appliance and whether it was kept, moved, recognised as started or placed again.
2. **Download** it and attach it to a [bug report](https://github.com/jmcruvellier/wattslot/issues/new/choose), with the version and what happened.
3. As a Home Assistant app, the log is in **Settings › Apps › WattSlot › Log**; set the **Log level** option to `debug` if asked.

## FAQ

**The plan does not start any appliance today.** A cycle is only placed when something asks for it: a request, a task in your Home Assistant to-do list, or a recurrence (see [Your home and its rules](your-home.md#when-a-cycle-is-due)). Check also that the device is **Scheduled by planning**.

**The plan changes during the day.** It is recomputed every hour with the latest measurements and forecast: a cloudier morning moves an appliance to the afternoon. When the panels produce less (or more) than forecast since the morning, the rest of the day's forecast is scaled by the same ratio, so the plan no longer counts on sun that is not coming. Appliances already started are kept. An appliance with a power sensor that has not started half an hour after its announced time is placed again later, instead of being counted as started; without a sensor, the recommendation is assumed to have been followed. A start time already announced is only left for a clear gain (about a tenth of what the cycle costs): the plan does not move an appliance for a few cents, and its explanation says when a time was kept.

**The measured values are empty for the first hours.** On a new installation, today's measurements start when WattSlot starts; the history import fills the past days. Measured data is refreshed every 15 minutes, or with **Refresh** in **Data up to date**.

**The production forecast is far from what I measured.** Forecasts are better from an integration in the Energy dashboard (Solcast, Forecast.Solar) than from described panels. The **Off plan** notification warns you when the gap passes 25 %.

**The battery does not behave like the plan.** WattSlot simulates the battery; check its settings (floor, maximum powers), see [Battery](battery.md).

**A meter counted thousands of kWh in one hour.** Its sensor probably dropped to zero for an instant. WattSlot no longer counts a short dropout as a reset, and corrects the hours already affected: see **Settings › Data**.

**Can WattSlot start my appliances by itself?** Not yet: this version recommends only. Controlling appliances, with your confirmation first, then automatically, device by device, will come in a later version.

**Does it work without solar panels?** Yes: with off-peak hours, colour days or dynamic prices, it places your appliances at the cheapest hours ([Tariffs](tariffs.md)).

**How much does it write to the disk?** A few GB per day at most in normal use; the first history import writes more, once. Use an SSD rather than an SD card.

**How do I give feedback?** With **Give feedback**, in **Settings › Help and support**, or directly with the [feedback form](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml): what works, what bothers you, what you did not understand. English or French.

**Where do I ask a question?** In the [Discussions](https://github.com/jmcruvellier/wattslot/discussions); for a bug, open a [GitHub issue](https://github.com/jmcruvellier/wattslot/issues/new/choose).
