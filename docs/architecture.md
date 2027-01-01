# Architecture

For those who want to understand the project, adapt it or improve it. Start with [Contributing](../CONTRIBUTING.md) for the rules and the tests.

## The big picture

One container, one supervisor, two children:

```text
                          container (user 1000, bridge network)
 ┌────────────────────────────────────────────────────────────────────────────┐
 │  supervisor/supervisor.cjs          first process, never stops             │
 │     │  starts, watches, restarts                                           │
 │     ├── scripts/launch.sh ── Wine ── StarRupture dedicated server          │
 │     │                                   │  UDP game port ────────────────────── players
 │     │                                   │  TCP same number, 127.0.0.1 only │
 │     │                                   │    (management service)          │
 │     └── web/server/main.cjs ────────────┘  live reads, actions             │
 │              │   Unix socket to the supervisor: start, stop, save…         │
 │              └── TCP 8780, HTTP and HTTPS ────────────────────────────────── browsers
 │                                                                            │
 │  /home/steam/server-files   data volume: game, worlds, archives, settings  │
 └────────────────────────────────────────────────────────────────────────────┘
```

Three ideas explain most of the code:

1. **The game can die, the interface cannot.** The supervisor keeps the web interface online while the game stops, updates, crashes or restarts.
2. **Two sources of truth.** What the running game lets out is read live; everything else comes from the last save. What is live always wins. Each figure shown knows which one it comes from.
3. **No dependency.** Node.js and its built-in modules, plain JavaScript in the browser, no build step. What you read is what runs.

## Where things live

| Path | Role |
|---|---|
| `supervisor/` | Everything around the game process |
| `scripts/` | Shell: launch of the game, SteamCMD, watch of the saves |
| `web/server/` | HTTP server, sign-in, API |
| `web/server/live/` | Live reads of the game, one file for each subject |
| `web/public/` | Pages, scripts, styles, translations |
| `web/public/js/save/` | Reading and changing a save. **Shared** by the browser, the server and the supervisor |
| `web/assets/` | Data, icons, map and models taken from the game (© Creepy Jar, see [NOTICE](../NOTICE.md)) |
| `server-module/` | Script loaded beside the game server |
| `tests/` | One test file for each subject, same layout as the code |
| `tools/` | Standalone password generator |
| `unraid/`, `compose.yaml`, `Dockerfile` | Packaging |

### Supervisor

| File | Role |
|---|---|
| `supervisor.cjs` | Main process: state of the game, restarts, planned restarts, requests of the interface |
| `prepare.cjs` | Everything checked and written before a start: settings, world, passwords |
| `control.cjs` | Client of the management service, check that it is not exposed, save requests |
| `maintenance.cjs` | Updates of the game, installed next to the current one |
| `snapshots.cjs`, `savepair.cjs` | Archives, and the check that a `.sav` and its `.met` belong together |
| `saveedit.cjs`, `inventory.cjs`, `storage.cjs`, `building.cjs`, `discovery.cjs`, `progress.cjs` | Changes of a save while the game is stopped |
| `module.cjs` | Installation and removal of the server module, list of the builds it was checked with |
| `log.cjs` | Every line of the container log |

### Web server

| File | Role |
|---|---|
| `main.cjs`, `http.cjs`, `tls.cjs` | Start, headers, static files, HTTP and HTTPS on one port |
| `steam.cjs`, `sessions.cjs`, `hosts.cjs` | Steam sign-in, sessions, accepted addresses |
| `api.cjs` | All the routes, with the right each one needs |
| `settings.cjs` | `Web/settings.json`: defaults, checks, environment variables |
| `live.cjs`, `live/control.cjs` | Cycle of the live reads, one request at a time to the game |
| `*-live.cjs`, `enemies.cjs`, `teleport.cjs` | Actions on the running game. Each file holds the closed list of the calls it may send |
| `commands.cjs`, `module-settings.cjs` | Commands of the chat, settings of the module |

### Pages

`app.js` holds the application. Large subjects have their own file: `map.js` and `map3d.js` (map), `codex.js` (encyclopedia), `factory.js` and `planner.js` (calculator), `waveclock.js` and `wavetimes.js` (countdowns), `ingame.js` (chat, commands).

## The life of a start

1. `scripts/entrypoint.sh` gives an empty data folder to the server, and leaves root. Then `supervisor.cjs` reads the settings and starts the web interface, then `scripts/launch.sh`.
2. `prepare.cjs` checks the settings, the world and the passwords, and writes the configuration of the game. Any doubt stops the start with an explanation: a world is never replaced.
3. `module.cjs` installs the server module, or removes it.
4. The game starts under Wine. `control.cjs guard` reads the listening sockets: anything beyond `127.0.0.1` stops the game.
5. `log.cjs` follows the output of the game and announces the server once its online session is ready.
6. The web interface begins its live reads.

## Talking to the game

The management service of the game (Unreal Remote Control) answers on `127.0.0.1`, on the same number as the game port, in TCP. Some calls stop the game at once, so the rules are strict:

- One request at a time, through the queue of `live/control.cjs`. Only `/remote/object/call` and `/remote/object/property`, **never `/remote/batch`**.
- An action goes through the `ALLOWED` list of its file. What is not in the list is not sent.
- Read before you act, refuse in case of doubt, read again after.
- Object names change at every start: resolve them each time, never keep them across a restart.
- Console commands are limited to the fixed `getall` reads listed in `live/control.cjs`.
- Try a new call on a world you can lose.

## Changing a save

A save is JSON, compressed. `web/public/js/save/` reads it and changes only the values asked for, in the text itself: everything else stays identical to the byte. The supervisor always stops the game, archives the save, changes it, reads it again, then starts the game. Keep that order.

## Recipes

**Add a server setting.** `web/server/settings.cjs`: default, rule in `RULES`, variable in `ENV_PARSERS` and `toEnv`. Then `SETTINGS_FORM` in `web/public/js/app.js`, its texts in the 12 languages, a check in `supervisor/prepare.cjs` if the game uses it, and [configuration.md](configuration.md).

**Add a command of the chat.** `CATALOG` and `DO` in `web/server/commands.cjs`, its text `cmd_<name>` in the 12 languages, a test in `tests/web/commands.test.cjs`, and [commands.md](commands.md). The server module needs no change.

**Add a live figure.** A file in `web/server/live/`, called from the cycle in `live.cjs`, exposed in `api.cjs` with the right it needs. Give the time of the reading, and what to show when it is missing.

**Fix or add a text.** `web/public/i18n/<language>.json`, then `node tests/run.cjs i18n`. Names of the game come from the game: do not translate them by hand.

**Support a new version of the game.** Check that the server starts and stays confined, that a save is read and changed correctly, and that the live reads still answer. Then check the server module, and only then add the build to `BUILDS` in `supervisor/module.cjs`. Recipes follow the game by themselves; the other data of `web/assets/data/` describes one build, named in [NOTICE](../NOTICE.md).

## Making it yours

You may run, change and redistribute the project under the [AGPL-3.0-or-later](../LICENSE):

- keep the license and the copyright notices, and say what you changed;
- if other people use your version, over a network included, offer them its source code under the same license. The link of the project in the interface is in `web/server/project.cjs`: point it to your repository;
- the resources taken from StarRupture are not covered by this license. They belong to Creepy Jar: see [NOTICE](../NOTICE.md);
- give your version another name, so nobody takes it for this one.
