# Notice

## StarRupture resources

StarRupture is developed and published by [Creepy Jar S.A.](https://www.creepyjar.com/) StarRupture® and its logo are trademarks of Creepy Jar S.A. Rupture Atlas is an unofficial community project, not affiliated with or endorsed by Creepy Jar.

The following resources were taken from the StarRupture game client so that the web interface can show the game as players know it. They are © Creepy Jar S.A. and are **not** covered by the license of Rupture Atlas:

| Path | Content | Origin table |
|---|---|---|
| `web/assets/map/` | Map of the planet, as tiles | |
| `web/assets/items/` | Icons of items, buildings and deposits | `web/assets/items/index.json` |
| `web/assets/effects/` | Icons of the active effects of a character | `web/assets/effects/ORIGIN.md` |
| `web/assets/icons/` | Map markers and interface pictograms | `web/assets/icons/index.json` |
| `web/assets/terrain/` | Terrain heights, 3D models of the structures, rocks, deposits and buildings, and their textures, for the 3D view of the map | `web/assets/terrain/ORIGIN.md` |
| `web/assets/reactor/` | Plans of the three floors of the Forgotten Engine | |
| `web/assets/corporations/` | Corporation logos | |
| `web/assets/sounds/` | Alarms of the Forgotten Engine, of a base attack and of a Geo Scanner | `web/assets/sounds/index.json` |
| `web/assets/portraits/` | Character portraits | |
| `web/assets/data/` | Game data: items, recipes, buildings, corporations, progression, map positions and zones, logs | `web/assets/data/index.json` |
| `web/assets/game-texts.json` | Names and texts of the game in its 12 languages | |
| `docs/images/` | Screenshots of the interface, showing the resources above | |

Where an origin table is named, it gives, for every file it covers, the game asset it comes from. The data describe the game build 27247824.

`supervisor/public.pem` and the key embedded in `tools/password-generator.html` are the public key built into the StarRupture dedicated server. They are used only to write password files in the format the server reads, for interoperability.

## Software in the image

The Docker image also contains software from Debian, each under its own license, notably [Wine](https://www.winehq.org/) (LGPL-2.1-or-later), [Node.js](https://nodejs.org/) (MIT), [tini](https://github.com/krallin/tini) (MIT) and the X virtual frame buffer from X.Org (MIT). Their license texts are in `/usr/share/doc` inside the image.

It also contains [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) v4.0.0 (MIT, © 2022 Narknon), unchanged, which loads the server module of Rupture Atlas beside the game. Its license is in `/opt/sr/server-module/payload/ue4ss/LICENSE` inside the image.

The image does not contain the game or SteamCMD. SteamCMD is downloaded from Valve at the first start, and the StarRupture dedicated server is then installed by SteamCMD, under the terms of Valve and Creepy Jar.
