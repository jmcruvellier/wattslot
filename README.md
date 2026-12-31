<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/banner-en-dark.svg">
    <img src="docs/images/banner-en-light.svg" alt="WattSlot: the right time to run your appliances, with or without solar panels." width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://github.com/sponsors/jmcruvellier"><img src="docs/images/support-github-sponsors.svg" alt="Support WattSlot on GitHub Sponsors" height="40"></a>
  &nbsp;
  <a href="https://ko-fi.com/jmcruvellier"><img src="docs/images/support-ko-fi.svg" alt="Support WattSlot on Ko-fi" height="40"></a>
</p>

*[Version française](README.fr.md)*

**WattSlot finds the right slot to run your household appliances**, so you use your own solar power or the cheapest hours of your electricity contract. It reads your home from Home Assistant, plans the day and the week, and tells you what to start and when: it recommends, you decide.

## Who is it for?

- **No solar panels or battery needed.** A contract whose price changes with the time of day is enough: off-peak hours, colour days (such as EDF Tempo) or dynamic prices. With panels or a battery, WattSlot also plans around the sun and the charge.
- **For everyone.** Once installed, the everyday screens speak plain language: no formula, no YAML, nothing technical to learn for most features.
- **Light.** It runs as an app inside Home Assistant (an entry in the official app store is planned), or on a separate host with Docker for those who prefer.

<p align="center">
  <picture>
    <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/en/now-phone-dark.png">
    <source media="(max-width: 600px)" srcset="docs/images/en/now-phone-light.png">
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/now-desktop-dark.png">
    <img src="docs/images/en/now-desktop-light.png" alt="Now, on a computer" width="74%">
  </picture>
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/spacer.svg">
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/en/now-phone-dark.png">
    <img src="docs/images/en/now-phone-light.png" alt="Now, on a phone" width="21.3%">
  </picture>
</p>

## New in 1.1.0

- **A completely redesigned interface**: **Schedule**, **Report** and **Devices**, on a phone, a tablet or a computer. The powers of your home are read again every 10 seconds; how fresh they are still depends on how often your Home Assistant sensors report.
- **Richer reports**: what a day, a month or a year cost, and where the energy came from. They open much faster.
- **The habits of each appliance**: its last cycle against its usual ones, its history, and a log for your notes.
- **An assistant within reach**: a panel on every screen. When you ask only for figures, WattSlot answers itself, without the language model.
- **Clearer confirmations**: "It's started" counts for one appliance only, and can be undone.

**Version 1.1.1** makes these screens lighter, with less scrolling on a computer, and corrects cycles that run past midnight, short pauses and the battery's measurements.

Nothing to do when updating: your settings, your history and your plan are kept. **Prefer the previous interface?** It stays available in every 1.1.x version, in **Settings → Display → Interface**, and you can switch back and forth without losing anything. See [the screens](docs/screens.md), [where each thing has moved](docs/classic-screens.md#where-to-find-it-in-the-new-interface) and the [changelog](ha-addon/wattslot/CHANGELOG.md).

| | Light | Dark |
|---|---|---|
| **Report**, on a computer | <img src="docs/images/en/report-desktop-light.png" alt="Report of a day, light theme" width="380"> | <img src="docs/images/en/report-desktop-dark.png" alt="Report of a day, dark theme" width="380"> |
| **Report**, on a phone | <img src="docs/images/en/report-phone-light.png" alt="Report of a day on a phone, light theme" width="150"> | <img src="docs/images/en/report-phone-dark.png" alt="Report of a day on a phone, dark theme" width="150"> |

<p align="center">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/en/device-phone-light.png">
    <img src="docs/images/en/device-desktop-light.png" alt="A washing machine and its usual cycle" width="49%">
  </picture>
  <picture>
    <source media="(max-width: 600px)" srcset="docs/images/en/week-phone-light.png">
    <img src="docs/images/en/week-desktop-light.png" alt="The week ahead" width="49%">
  </picture>
</p>

*These pictures show a demonstration home, not a real one.*

## Features

- **Reads your home from Home Assistant**: the Energy dashboard gives the solar production, the grid, the battery and the tracked appliances; past data comes from the statistics. Nothing to type in to get started.
- **Daily plan and seven-day horizon**: when to start each appliance and how the battery is expected to charge and discharge, from the solar forecast and your prices (single price, off-peak hours, colour days, dynamic prices read from an entity).
- **Your home, your rules**: appliance behaviours, time windows, recurrences, battery settings, and what to optimise (cost, self-consumption, grid draw, CO₂). Ready-made templates, backup and sharing.
- **Made for every day**: **Schedule** (now, the day, the week), **Report** (day, week, month, year), **Devices** and **Tracking** (payback, reliability of the forecasts), on a phone, a tablet or a computer. Five themes with automatic light and dark, six languages.
- **Reports you can check**: what each day, month or year cost, where the energy came from, and what each appliance used, cycle by cycle, compared with what is usual. What was not measured is said, never guessed.
- **Recommendations explained**: for each appliance, the recommended start, why, and the other possible starts; for the battery, how to reach a full charge when the sun is not enough, with its cost. Confirm, change or ignore.
- **Every cycle followed**: planned, start confirmed, running, finished, with the same words on every screen. Two loads the same day each get their own slot.
- **Requests and reminders**: ask for an appliance from the app or from Home Assistant's Assist, get notified at the right time.
- **Data you can trust**: WattSlot checks your sensors, flags glitches and lets you correct them, so one wrong reading does not spoil the rest.
- **Assistant (optional)**: ask from any screen, with Home Assistant or Open WebUI; the figures come from WattSlot. A built-in MCP server also lets Home Assistant's Assist answer questions about your plan, with the language model you already use.

## We need you

WattSlot is used every day on its author's home and in other users' homes. Your feedback decides what comes next.

- **[Give feedback](https://github.com/jmcruvellier/wattslot/issues/new?template=beta_feedback.yml)**: what works, what bothers you, what you did not understand. The same link is in the app, in **Settings → Help and support**.
- **Known limits**:
  - For now, WattSlot **recommends only**: it does not start an appliance or control your battery yet. You start the appliance, or you build the automation yourself. Controlling devices directly is planned.
  - It starts from Home Assistant's **Energy dashboard**: it must be set up.
  - The assistant is as good as its language model: a small local model can be slow, or wrong when it explains a choice. The figures written by WattSlot itself are not affected.
  - WattSlot is tested mostly on French contracts (off-peak hours, Tempo). Other tariffs work, and your feedback on them is especially welcome.
- **Experimental**, to be used with care, and where your feedback matters most:
  - **Three-phase homes**: checked on simulated homes, and only starting to run on real ones ([details](docs/your-home.md#three-phase-homes)).
  - **Applying a full charge with a Home Assistant script** ([details](docs/battery.md#applying-an-option-with-a-script-experimental)).
  - **Forecast sensors published to Home Assistant** ([details](docs/sensors.md)).
- **Native speakers wanted**: the German, Dutch, Spanish and Italian translations need a native proofreader. See [CONTRIBUTING.md](CONTRIBUTING.md) or open a [translation issue](https://github.com/jmcruvellier/wattslot/issues/new/choose).

## Privacy

- WattSlot runs **entirely at home**: no account, no cloud service, no telemetry.
- Your home, settings, measurements and plans stay in its data folder, included in Home Assistant's backups.
- Nothing about you leaves your home. Besides Home Assistant, WattSlot only calls **Open-Meteo** for the solar forecast, when Home Assistant gives none (location rounded to about 1 km), and GitHub to learn about new versions. Details in [Privacy](docs/privacy.md).

## Requirements

- **Home Assistant OS or Supervised** to install WattSlot as an app, on `amd64` or `aarch64` (Raspberry Pi 5 with an SSD, mini PC…). See the [hardware advice](docs/installation.md).
- Or **Docker** next to any Home Assistant installation (standalone mode, below).
- Home Assistant's **Energy dashboard** set up.

## Installation

### As a Home Assistant app (recommended)

[![Add the WattSlot repository to my Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fjmcruvellier%2Fwattslot%23addon)

1. Click the button above, or add `https://github.com/jmcruvellier/wattslot#addon` in **Settings → Apps → App store → ⋮ → Repositories**.
2. Install **WattSlot**, tick **Show in sidebar**, then **Start**.
3. Open WattSlot from the sidebar and follow the first steps: they check the connection, the devices found in your Energy dashboard, your contract, and compute a first plan.

Updates arrive like any other app: leave the backup offered by Home Assistant ticked, so that you can [go back to the previous version](docs/installation.md#going-back-to-the-previous-version).

### Standalone (Docker)

In `HA_URL`, put the address you open your Home Assistant at. Its name and port depend on your installation: `homeassistant.local:8123` below is only a common example.

```bash
docker run -d --name wattslot --restart unless-stopped \
  -p 8100:8100 -v wattslot-data:/data \
  -e HA_URL=http://homeassistant.local:8123 \
  ghcr.io/jmcruvellier/wattslot:latest
```

Open `http://<host>:8100` and sign in with Home Assistant from the connection page (or pass a long-lived access token in `HA_TOKEN`). Keep port 8100 on your local network only. To update: `docker pull ghcr.io/jmcruvellier/wattslot:latest`, then remove the container and run the same command again; the data stays in the volume. See [Installation](docs/installation.md).

## Documentation

- [User guide](docs/) (installation, first steps, screens, tariffs, battery, assistant, FAQ)
- [Changelog](ha-addon/wattslot/CHANGELOG.md)

## Help and contributing

- **Questions and ideas**: the [Discussions](https://github.com/jmcruvellier/wattslot/discussions), in English or French.
- **Bugs**: [open an issue](https://github.com/jmcruvellier/wattslot/issues/new/choose) and attach the anonymised report from **Settings → Status → Prepare a report**.
- **Contributing** (code, translations): [CONTRIBUTING.md](CONTRIBUTING.md). **Security**: [SECURITY.md](SECURITY.md).

## Support WattSlot

WattSlot is free and open source, with no ads and no data collection. If it saves you money, you can support its development, monthly or once:

<p>
  <a href="https://github.com/sponsors/jmcruvellier"><img src="docs/images/support-github-sponsors.svg" alt="Support WattSlot on GitHub Sponsors" height="40"></a>
  &nbsp;
  <a href="https://ko-fi.com/jmcruvellier"><img src="docs/images/support-ko-fi.svg" alt="Support WattSlot on Ko-fi" height="40"></a>
</p>

## License

[Apache License 2.0](LICENSE). WattSlot gives recommendations and does not control your devices; it comes with no warranty (see the license).
