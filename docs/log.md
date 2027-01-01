# Reading the log

The container log is meant to be read by anyone. It is shown in the *Log* window of the web interface, in the Unraid log viewer, and by `docker logs`.

## Format

Every line written by Rupture Atlas has the same shape: a local time, a step and a message. Set the time zone (`TZ`), otherwise the times are in UTC.

```text
2026-12-13 01:48:34 | Steam   | Downloading  ━━━━━━━━━━┄┄┄┄┄┄┄┄┄┄  50 %  10.6 GiB of 21.2 GiB
2026-12-13 02:07:12 | Archive | Game save archived and verified · Backups/Worlds/MyWorld/2026-12-13_02-07-10 · 3 kept
```

| Step | Meaning |
|---|---|
| Setup | Settings, passwords and game files are checked before anything starts. |
| Steam | Download, version check or verification by SteamCMD. Each phase keeps one progress line, rewritten in place. With *Log style* on *Plain*, or in a viewer that ignores terminal codes, progress is one line per ten percent. SteamCMD sometimes answers *Missing configuration* right after its own update: Rupture Atlas tries again by itself, up to twice, and says nothing unless every attempt fails. |
| Launch | Settings used for this start, then the game is started. |
| EOS | Publication of the online session. Players can join once the green block is shown. After a crash or a forced stop, a yellow block and a three-minute countdown come first. |
| Archive | A verified copy of the save pair, made a few seconds after each game save. |
| Players | Arrivals and departures, as a number of connected players, never a name. |
| Stop | Shutdown, with the save requested first when *Save before stopping* is on. |
| Game | Lines written by the game itself, shown as they are (*Game output in the log*: *Full*). |

The game publishes its online session before it has finished loading the world, then updates it about eight seconds later. The green **server online** block waits for that update, so it appears once the server is really ready, with the address players type in the game, whether a password is required, the world and the time. The port shown is the one of the *Game port* setting, which Docker must publish unchanged: see [Using another game port](installation.md#using-another-game-port).

A line marked **WARNING** needs no action unless it repeats. A line marked **ERROR** says what to do.

A teleportation from the web interface writes where the player was sent. When the first place was not good, the line ends with *It took 2 attempts, about 15 s*, and why: this is what makes some of them longer for the player.

A wave paused, resumed, started or moved to its next stage from the web interface writes one line, with the stage of the wave and how far it was. A return to calm writes one line when it starts and one when it ends, with the reason if it stopped before the end.

## Diagnostics

A read-only report of the installation, the passwords format, the archives and the latest game events:

```bash
docker exec rupture-atlas node /opt/sr/supervisor/status.cjs
docker exec rupture-atlas node /opt/sr/supervisor/status.cjs --all
```

The first command verifies the latest archive; the second verifies every archive of the world and can take longer. Exit code 2 flags an invalid password file or a failed archive check; exit code 1 means the report is unavailable. The report never prints passwords, player IDs or raw log lines. Use the container name you chose (`RuptureAtlas` on Unraid).

## Troubleshooting

The usual problems have their own page: [Troubleshooting](troubleshooting.md). Two settings are made for the log:

- *Log style* on *Plain* removes the colours and the special characters.
- *Unreal ensure reporting* is 0 by default, to avoid pauses during non-fatal reports. Set it to 100 while you investigate a problem of the game.
