# Saves and worlds

## How the game saves

The game writes a save at its autosave interval while players are online, and also each time a player joins or leaves. An empty server does not save by itself. **The game never saves when it closes**: Rupture Atlas asks it to.

- **Before stopping** (*Save before stopping*, on by default). When a stop or restart is requested from the interface or by `docker stop`, Rupture Atlas checks for player activity since the last complete game save. It skips an extra save when the world has been idle and asks the game to save when players were active or the activity is unknown. The log tells you what happened. Give the container time to check the players and finish any save. The provided templates allow 100 seconds.
- **When the last player leaves** (*Save when the last player leaves*, on by default). The player count is read every ten seconds. When it falls to zero and no save was written in the last thirty seconds, the game is asked to save. Two such saves are at least two minutes apart.
- **At any time** from the *Save* button of the interface, or from the save button of the game menu.

These requests go through the game management service, inside the container only: see [Security](security.md).

## Archives

A few seconds after each game save, Rupture Atlas copies the save pair (`.sav` and `.met`), verifies the copy and keeps it in `Backups/Worlds/<world>/<date>_<time>`, named after the local date and time. The `Backups` folder sits at the root of the data folder, outside the game folders, so a game update cannot touch it.

Which archives are kept:

- The latest save is always archived.
- If an existing archive already contains the same verified pair, it is reused. This includes loading a previously archived save through a restore.
- Saves often come in bursts. When a new archive arrives, the one before it is removed if it was made less than 15 minutes after its elder, so a burst leaves a single archive.
- Each world keeps its *Snapshots per save* most recent archives (5 by default), plus the last archive of each day for *Daily archives* days that have a save (7 by default, 0 to keep recent archives only).
- An archive that fails verification is never removed.

The interface lists the archives of each world under *Administration*, *Worlds and saves*: sorted by day, with what changed since the one before, and the details of each save. Before a restore, it compares the archive with the current game.

## Restoring an archive

*Restore* in the interface replaces the save of the world with the chosen archive. Nothing is lost:

1. If the world being stopped needs a new save, the game writes it. The save being replaced is kept as a verified archive.
2. That archive is tagged **before restore** and kept out of the rotation: it is never removed automatically, so you can always come back to it with *Restore*.
3. The chosen archive is copied over the save of the world, checked again, and the game starts on it. Allow about twenty seconds.

The other archives are not touched. The game settings are those of the archive: each save keeps its own.

The `RESTORE_VERSION` container setting does the same at the next start, once only: left set, it is not applied again over new progress.

## Changing what a player has discovered

On the *Map* page, *Change the discovery…* (administrators) acts on the players you tick, in the world being played:

- **Reveal the whole map**: the fog of their map is removed.
- **Share the discoveries**: each of them receives what the others discovered. Nobody loses anything.

The game offers no function for this, so the save is changed while it is stopped: the game saves and stops, that save is kept as an archive out of the rotation, only the fog of the chosen players is replaced, the result is read again and checked, then the game starts. If anything is wrong, the save stays as it was. To hide the map again, restore the archive made just before.

## Changing the data points and the corporation levels

On the *Server* page, *Change the progress…* under the corporations (administrators) sets, in the world being played:

- the **data points** shared by the server, up or down;
- the **level of each corporation**, upwards only. The rewards of the added levels are claimed in the game, on the corporations screen. Before the corporations are open in a new world, only the data points can be changed.

The data points alone are changed in the running game, without a restart: the page says the value before and after, and the next save of the game holds it. No archive is made for that.

With a corporation level, or when the game is not online, it works like the map discovery above: the game saves and stops, that save is kept as an archive out of the rotation, only these numbers are replaced and checked, then the game starts. To go back to a lower level, restore that archive.

## Changing the inventory of a player

While the player is connected, administrators change the inventory in the running game, without a restart: in the character window (*Server* page, *My character*), *Inventory* tab, a right click or a tap on a cell adds an item, adds or removes an amount, or removes everything of that item. *Inventory of another player…* does the same for anybody connected.

- Materials, food and ammunition only. *Change with a restart…* leads to the save for the rest: weapons, L.E.M. modules, items moved to other cells.
- The game chooses the cells. When there is not enough room, what fits is added, and the page says how much.
- An item received since the last save shows in the inventory after the next save, unless it was added from the interface.

When the player is not connected, the change is made in the save. In the same tab, *Change the inventory…* opens the inventory of any player of the world being played. Choose a cell, then the item and its amount, or empty the cell. The changes are applied together.

- The amount never goes over the size of a stack in the game.
- Materials, resources, food, ammunition and L.E.M. modules can be added. Blueprints, keys, weapons and supporter items cannot: the game ties them to something else than the inventory.
- It works like the two changes above, with an archive made just before. If the player moved something in one of those cells in the meantime, nothing is changed.

## Changing the content of a personal storage

On the map, the card of a personal storage (layer *Personal storages*, small, large or massive) tells administrators how many cells are used. *View or change the content…* opens it, with the same window and the same rules as the inventory of a player: the game saves and stops, that save is kept as an archive, the chosen cells are changed and checked, then the game starts again. If the storage changed in the meantime, nothing is modified.

Players do not see what storages hold. The storages of the drone network (depots) are not covered.

## Importing a save

*Import a save* in the administration takes the `.sav` and `.met` files of a world played elsewhere, checks that they belong to the same StarRupture save, shows its sheet (date, game version, time played, players), then adds it as a **new world**. The current world stays active until you choose to switch. The first setup of a new server offers the same import and starts the server with the imported world.

## Worlds

One data folder can hold several worlds. Each keeps its own progress, its own archives and its own game settings; the passwords are shared. Worlds named `R-…` were made by restores of earlier versions; they can be deleted from the interface.

- **World** (*Administration*) is the world to play. Change it and restart the game to switch.
- **If this world does not exist**: *Stop*, the default, refuses to start and lists the existing worlds, so a typing mistake never opens an empty world. *Create it* starts a new world next to the others.
- A world that was created but never saved, because nobody joined before the server stopped, is simply created again at the next start. A world whose folder holds files but no complete save is never created over: restore an archive instead.

## Server without a join password

With *Password to join* set to *None*, anyone who knows the address can join; players leave the password field empty in the game, and a typed password is refused. The player password is put aside under `Backups/Settings`. To protect the server again, choose *Required* and restart the game: the former password comes back. If none was ever set, the page asks for one.

## The Epic online session

After a clean stop the game closes its online session on the Epic servers, and the server can open again at once. After a crash or a forced stop, Epic keeps the former session listed for about three minutes: the world loads meanwhile, and the server opens 180 seconds after its start. The log shows a yellow *server started, not open to players yet* block with the opening time and a countdown, then the green *server online* block. A player who joins during the countdown may get the "several servers on the same address" error and only has to try again later.

## If something went wrong

- A partial installation or a missing save pair blocks the start, with an explanation in the log. Nothing is ever replaced by an empty world.
- Settings files are backed up in `Backups/Settings` before any change. If a change fails, Rupture Atlas restores the previous files; if `.sr-config-incomplete` remains, the start stops. Preserve the whole data folder, compare the files named in that marker and restore a consistent set on a copy. Do not remove the marker to bypass a failed recovery.
- Keep `.sr-session-state` on the data volume: it records the last stop, for the Epic wait.
