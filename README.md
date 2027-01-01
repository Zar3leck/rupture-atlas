# Rupture Atlas

**A complete StarRupture dedicated server with its own web interface, in one Docker container.**

[![Tests](https://github.com/Zar3leck/rupture-atlas/actions/workflows/tests.yml/badge.svg)](https://github.com/Zar3leck/rupture-atlas/actions/workflows/tests.yml)
[![Release](https://img.shields.io/github/v/release/Zar3leck/rupture-atlas)](https://github.com/Zar3leck/rupture-atlas/releases)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)

[Quick start](#quick-start) · [Online tools](https://rupture-atlas.com) · [Live demo](https://demo.rupture-atlas.com) · [Documentation](docs/README.md) · [Commands](docs/commands.md) · [Contributing](CONTRIBUTING.md)

[StarRupture](https://starrupture-game.com/) is an open-world survival and factory-building game by [Creepy Jar](https://www.creepyjar.com/). Rupture Atlas runs its official dedicated server and adds what a server owner needs: installation through Steam, verified save archives, several worlds, clean shutdowns, and a web page to manage and follow everything.

Players install nothing. You need no command line once the container runs.

> Rupture Atlas is an unofficial community project. It is not affiliated with or endorsed by Creepy Jar.

![Server page: state of the game, fire wave countdown, attack on a base core and world progress](docs/images/server.png)

## No server? Use the tools online

**[rupture-atlas.com](https://rupture-atlas.com)** gives you the tools of Rupture Atlas in your browser, free, without an account and without installing anything:

- **Map** of the whole planet, in 2D and 3D: caves, deposits, monoliths, Geo Scanners, abandoned bases.
- **Encyclopedia** of every machine, item and recipe.
- **Production calculator.**
- **Your own save:** open it to see your world on the map, change it, and download it again. It stays on your computer, nothing is sent.
- **Password files** for any StarRupture dedicated server.

To see the server interface itself, open the **[live demo](https://demo.rupture-atlas.com)**: a simulated server, yours to try. The site is a separate service of the author; its code is not in this repository.

## What it does

**Run the server**

- Installs and updates the official server through Steam, only when you ask, and keeps the previous version.
- Archives and verifies every save. Restores one in a click, and keeps the game it replaces.
- Saves before it stops and when the last player leaves.
- Holds several worlds, imports a save from a solo game or another server, downloads any of them.
- Restarts on a schedule, announced in the chat of the game.

**Play your way**

- All the options of a custom game on a dedicated server, for each world: enemies, waves, attacks, free building, god mode, death penalty and more.
- [Commands in the chat of the game](docs/commands.md): `/home`, `/tp`, `/give`, `/heal`, `/wave`, `/restart`… with a right for each one.
- Live actions from the page: teleport, inventory, gauges, effects, enemies, waves, machines.
- Changes of a save: map discovery, corporation levels, inventories, storages, buildings.

**Follow the world**

- Who is online, the countdown of the fire wave with sound alerts, attacks on the base cores, the chat of the game.
- An interactive map in 2D or 3D, with each player's own fog of war, deposits, caves, loot, dangers and everything you built.
- An encyclopedia of every machine, item and recipe, and a production calculator that follows the running game.

**Share it**

- Players sign in with Steam and see the server and their own map. You choose who is an administrator.
- 12 languages, on any screen from a phone to an ultrawide monitor.

## In pictures

| | |
|---|---|
| ![Interactive map of the planet, in 2D](docs/images/map.png)<br>The map, with the icons of the game | ![The same map in 3D, with the terrain and the models of the game](docs/images/map-3d.png)<br>The same map in 3D |
| ![Commands, on the server page](docs/images/commands.png)<br>Commands, typed in the game or clicked on the page | ![Announcements and rights of the commands](docs/images/ingame.png)<br>Announcements, and who may use each command |
| ![Worlds and their archives](docs/images/worlds.png)<br>Worlds and archives, with what changed in each | ![Production calculator](docs/images/calculator.png)<br>Production calculator |
| ![Encyclopedia of the machines and items](docs/images/encyclopedia.png)<br>Encyclopedia | ![rupture-atlas.com, the tools without a server](docs/images/site.png)<br>The same tools online, without a server |

## Quick start

**You need** a Linux x86-64 host with Docker (Unraid is fully supported), 8 GB of memory for the game, about 25 GB of disk, and your [SteamID64](https://store.steampowered.com/account/) (17 digits, under your account name).

**Unraid.** Open the *Terminal* of Unraid and download the template:

```bash
wget -O /boot/config/plugins/dockerMan/templates-user/my-RuptureAtlas.xml https://raw.githubusercontent.com/Zar3leck/rupture-atlas/main/unraid/rupture-atlas.xml
```

Then, in the *Docker* tab, *Add Container*, choose **RuptureAtlas** in the *Template* list, set the data folder and your Steam ID, and *Apply*.

**Docker Compose.** Download [compose.yaml](compose.yaml), set `ADMIN_STEAM_ID` and `TZ`, then:

```bash
docker compose up -d
```

**Docker CLI.**

```bash
docker run -d --name rupture-atlas --restart unless-stopped --stop-timeout 100 \
  -p 7777-7786:7777-7786/udp -p 8780:8780/tcp \
  -v rupture-atlas-data:/home/steam/server-files \
  -e ADMIN_STEAM_ID=7656119xxxxxxxxxx -e TZ=Europe/Paris \
  ghcr.io/zar3leck/rupture-atlas:latest
```

Then open `http://<server address>:8780/` and sign in with Steam. The first setup guides you while the game downloads, about 20 GB. For players outside your network, forward **UDP 7777** on your router.

Every step, another game port and updates: [Installation](docs/installation.md).

## Security in short

- Published ports: 7777 to 7786 in UDP for the game, which uses one of them, and 8780 in TCP for the interface. **Never publish the game ports in TCP.**
- The management service of the game, in which remote code execution flaws have been reported, is kept inside the container. This is checked at every start: if it is exposed, the game is stopped.
- Nothing is shown without a Steam sign-in. From the Internet, HTTPS is required.
- No password, player ID or player name is written in the lines of Rupture Atlas in the log.

Details: [Security](docs/security.md). To report a vulnerability: [SECURITY.md](SECURITY.md).

## Documentation

| | |
|---|---|
| **Set up** | [Installation](docs/installation.md) · [Configuration](docs/configuration.md) · [Security](docs/security.md) |
| **Use** | [Web interface](docs/interface.md) · [Commands](docs/commands.md) · [Server module](docs/server-module.md) · [Saves and worlds](docs/saves-and-worlds.md) · [Game updates](docs/game-updates.md) |
| **Fix** | [Troubleshooting](docs/troubleshooting.md) · [Reading the log](docs/log.md) |
| **Develop** | [Contributing](CONTRIBUTING.md) · [Architecture](docs/architecture.md) · [Changelog](CHANGELOG.md) |

## Take part

Bug reports, translations, ideas and code are welcome. The project has no dependency and no build step: with Node.js 20, `node tests/run.cjs` is all you need to start. [Contributing](CONTRIBUTING.md) explains how, and [Architecture](docs/architecture.md) shows where everything lives.

Rupture Atlas is free and stays free. If it is useful to you, you can support it on [Ko-fi](https://ko-fi.com/zareleck).

## License

Rupture Atlas is free software under the [GNU Affero General Public License v3.0 or later](LICENSE). In short, and without replacing the license:

- **You may** use it, study it, change it and share it.
- **You must** keep the license and the copyright notices, say what you changed, and share your version under the same license.
- **If other people use your modified version**, even only over a network, you must offer them its source code.
- It comes **without warranty**.

The data, icons, map, models and texts taken from StarRupture (`web/assets/`, and the screenshots) are © Creepy Jar S.A. and are **not** covered by this license: see [NOTICE.md](NOTICE.md). StarRupture® is a trademark of Creepy Jar S.A.

## Credits

Made by **Zar3leck**. Thanks to [Creepy Jar](https://www.creepyjar.com/) for the game and its dedicated server. Built on [Debian](https://www.debian.org/), [Wine](https://www.winehq.org/), [Node.js](https://nodejs.org/), [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) and Valve's [SteamCMD](https://developer.valvesoftware.com/wiki/SteamCMD).
