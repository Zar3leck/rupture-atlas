# Game updates

Rupture Atlas never updates the game on its own. Choose an action with *Game update at startup* (`STEAM_MODE`) in *Administration*; it runs at the next start of the game. Switch back to *No update* afterwards.

| Mode | What it does |
|---|---|
| No update | Default. Starts the installed game without contacting Steam. |
| Check version | Compares the installed version with the public Steam branch, writes the result in the log and starts the installed game. A network failure only produces a warning. |
| Update game | Only when a newer public version exists: installs it **next to** the current one, copies the worlds, settings, password files and archive history, runs local checks, then switches. The previous version stays in place. |
| Verify files | Runs SteamCMD validation on a temporary copy of the installed game, reports whether the game files differ, then deletes the copy. It never changes the live files. |

The former names `Manual`, `Check`, `Update` and `Validate` are still accepted.

## Before an update

- Back up the whole data folder to another disk.
- Make sure no one is playing.
- *Update game* and *Verify files* need about 22 GB of free space for the copy. On a copy-on-write file system such as btrfs the copy may use less; do not count on it elsewhere.
- They refuse an installation that uses nested mounts: use a single data volume.

The switch is blocked, and the current version kept, if the public version changes during the operation, if the game's password key changed, if a save is missing, if Steam fails or if space runs out. After an update, join the server and check the passwords, the Epic session and your world's progress: local checks cannot guarantee that a new game version behaves the same.

## Versions on disk

The original installation stays at the root of the data folder. Updated versions live in `SR-Releases`, and `.sr-current` names the active one. A start interrupted during an update leaves a temporary copy in `SR-Releases`, which the next start removes and reports. Older versions are never deleted automatically.

To go back to a previous version, set *Pin game release* (`SERVER_RELEASE`) to `original` or to the exact folder name in `SR-Releases`, with *No update*. The game then loads that version with **its own** saved progress: progress made after the switch is not merged. Clear the pin to return to the current version. Never delete a selected or pinned release.

## Password key check

The game encrypts its password files with a public key built into the server. Before writing any password, Rupture Atlas checks that the installed server still contains the expected key. If the key or its storage format changes in a game update, the start stops for review instead of writing files the game could not read.

## Server module

After an update of the game, the [server module](server-module.md) stays off until an update of Rupture Atlas says that it was checked with this version. The server starts and runs without it.
