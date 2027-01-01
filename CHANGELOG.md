# Changelog

All notable changes to Rupture Atlas are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2027-01-01

First public release. Checked with build 27247824 of the StarRupture dedicated server.

### Game server

- Official dedicated server run with Wine, installed and updated by SteamCMD into the data folder.
- Game updates on request: check, install next to the current version, verify the files, go back to a previous version.
- Port of the game chosen in the interface, among ports already opened by Docker; the interface warns when Docker does not open it.
- Settings follow the last change, made in the interface or in the variables of the container.
- Passwords encrypted locally in the format of the game.
- Epic online session handled after clean stops, crashes and forced stops, with a countdown to the opening.
- Automatic restarts, every few hours or at chosen times; restart by hand, now or in 1 to 60 minutes.
- Management service of the game kept inside the container, and checked at every start.

### Saves and worlds

- Every save archived and verified, with recent and daily archives; restore in place.
- Save before stopping and when the last player leaves.
- Several worlds, import of a save, game settings of a custom game for each world.
- Changes of a save: map discovery, data points and corporation levels, inventories, personal storages, buildings removed or renamed, repair. The game replaced is always kept.

### Web interface

- Guided first setup, Steam sign-in, administrators and players, HTTPS, 12 languages, from the phone to the ultrawide monitor.
- Server page: state, players, fire wave, attacks on base cores, Geo Scanners, Forgotten Engine, corporations, story of the game, sound alerts.
- Interactive map in 2D and 3D, with the fog of war of each player.
- Encyclopedia and production calculator, following the recipes of the running game.

### In the running game

- Actions of the administrators: teleportation, inventory, gauges, maximum of health and shield, effects, enemies, waves, data points, machines.
- Server module, on by default: 21 commands, announcements, chat on the server page, faster teleportation, live skills. It turns itself off on a version of the game it was not checked with.

### Known limits

- The 3D view of the map is not complete: some plants, caves and resources are missing.
- Cold waves are experimental: the game has not finished them.
- Only x86-64 hosts are supported.

[Unreleased]: https://github.com/Zar3leck/rupture-atlas/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/Zar3leck/rupture-atlas/releases/tag/v1.0.0
