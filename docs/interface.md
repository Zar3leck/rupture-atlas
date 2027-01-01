# The web interface

What each page shows, where the figures come from, and what administrators can do. Every page is available in the 12 languages of the game.

## Live, or from the last save

While the game runs, Rupture Atlas asks it for what it lets out: players and their position, gauges, waves, attacks, the Forgotten Engine, Geo Scanners, base cores, abandoned bases searched, caves visited, data points and corporations. Everything else (loot left, rails, machines, skills, L.E.M., discovery) comes from the last save, and is read again as soon as a new one reaches the disk. The pace of the live figures is set in *Administration › Web interface*: fast, normal or light.

What is read live always wins over the save: a base core is lost, or repaired, when the running game says so. The number of its tumors is in the saves only: a core lost since the last one shows none. Abandoned bases and caves are read about once a minute, not during an attack nor the charge of a Geo Scanner. The levels of the skills carry the time of the save they come from.

The inventory follows the game too, with one precaution: the game only tells how many of an item a player carries. These amounts are shown once they matched a save for that player. Until then, the inventory is the one of the last save.

## Server page

- State of the server, address, version, players online, start, stop, restart and save. *Force stop* and *Force restart* close a game that no longer answers, without a save.
- Next fire wave and its stages, alien attack on a base core, Geo Scanner charge, Forgotten Engine sequence: each has a band of its own while it lasts. The colour of the most urgent one surrounds the map and shows in the browser tab.
- World progress, corporations with the rewards of every level, places found, recent connections, time played.
- *Story of the game*: what happened in the world, from the oldest event at the top to the latest at the bottom. What is seen live and not saved yet is highlighted.
- *Online now*: shield, health, calories and hydration of everybody online, and the passing states that are active (toxicity, radiation, corrosion, infection, drain, heat). A click opens the card of a player, with their skills and a button to find them on the map. The main administrator chooses what players see of each other (*Administration*, *Server settings*). An inventory is never shown to another player.
- *My character*: gauges, active effects with their time left (live while you play), skills, L.E.M., equipment, inventory, hotbar.

Sound alerts are off at first and kept per browser. Each type of event has its own sound; the page must stay open.

The countdowns of the fire wave stop when the world is paused (nobody connected, or the only player paused the game) and when the wave alone is paused; the band says which. After a pause of the wave, the end of the warning is no longer foretold to the second: the countdown shows *soon* until the game says that the explosion has happened, and the sound alert waits for it too.

### What the players see of a wave changed from the page

The game of a player does not follow the server all the time: it plays the stage in progress on its own, and only catches up when the stage changes, or when the game tells it where the wave is.

- **Wave started by an administrator**: connected players are told as for a natural wave, with the alert, the warning and the countdown on their screen.
- **Stage shortened**: the game tells the players the real progress after each step. In *Gradual* mode the planet changes in fast motion, in fits and starts; in *Fast* mode it changes suddenly, a few times per stage.
- **Wave paused**: the screen goes on as if nothing had happened, and the fire still burns.

### Cold wave

The game holds a cold wave in its code and data, and its roadmap announces it, but it is not finished: treat it as an experiment. It does real damage, by cold and not by heat, with freezing effects and a map covered in snow. Platforms are shown in red, and resources are frozen and cannot be collected during the last stage. Measured on the real game: warning about 1 min, front about 3 min 10 s, dying down about 9 min, last stage about 12 min. The band shows these durations as approximate, with the progress read in the game, and no countdown.

### When no natural wave comes any more

Ending a wave with other tools (the functions `SkipToNextWaveStage` and `CancelCurrentWave` of the game) stops it, but the game no longer waits for the next one: no natural wave comes any more. Rupture Atlas never uses them. To repair such a world, start a fire wave from the page and let it end, or use *Return to calm*: at its natural end the game waits for the next wave again.

## Map

- **Discovery.** Each player sees what they discovered. The whole map is for administrators, and for players if the main administrator allows it.
- **Layers.** One box per layer, one per section. A click opens a card: what a wreck or a crate still holds, the recipe and rates of a machine, the text of a log, the content of a cave.
- **Appearance.** Background before or after the Forgotten Engine, icons, and *Ground*: 2D or 3D. In 3D the map is drawn with the terrain and the models of the game: structures, rocks, deposits and the players' buildings. Turn it with the right or middle button, *Shift* or two fingers; on a keyboard, move with *W A S D* (or *Z Q S D*), turn with *A* / *E* and tilt with *R* / *F*; the arrow puts the north back on top. It needs WebGL 2. The 3D view is still being completed: vegetation and caves are not all there yet.
- **Monsters around the players.** Only those the game simulates against someone, up to about 140 m, with what is left of their health. A player sees those near them.
- **Forgotten Engine.** The switch at the top shows its interior, floor by floor.
- **Structures on the horizon.** With the whole map: the second engine, the giant pump and the tower, far from the island, drawn at the edge on their side.

## Encyclopedia

Every machine and every item of the game with their recipes, whatever the progress of the world. A machine shows its electricity, its cost, the corporation level that unlocks it, the conditions of its upgrade and all its recipes; an item shows what makes it, what it is used for and the reputation points it gives. *Not available yet* marks what is in the game files but that nothing lets you get so far. Amounts are given per cycle and per minute. `/` goes to the search, *Esc* closes a card.

## Calculator

It works both ways.

**I want to make.** Choose one or several items and either a quantity per minute or a number of machines: the page works out every step down to the ores, with the machines, the electricity, the resources to extract and the building materials. It shows them as a diagram, as steps or as a list to build.

**I have resources.** Say what you have per minute, or how many extractors on which deposit: every item shows the most you could make of it, and those that need something else are listed apart. Pick one or several. The resources are shared between them; move a slider to change the shares, or type a quantity to fix it and let the others share the rest. A bar for each resource shows where it goes and what is left.

In both cases:

- *Basic* or *Improved* machines for the whole plan; another recipe can be chosen for a single step.
- *I have it* takes out of the calculation what is already produced elsewhere.
- *Copy the link* shares the plan with anyone who can open the interface. *Save* keeps it in the browser.

Machines are rounded up, and transport is not counted.

**When the game changes its recipes.** The game is asked once for each of its versions, a moment after it comes online. Ingredients, amounts, times and machines then follow it without an update of Rupture Atlas, and what changed is marked. New items show their technical name, without an icon, until the data of Rupture Atlas is updated. Electricity and building costs come from that data only.

## On a phone

All pages fit a phone: the menu moves to the bottom of the screen, cards open in full, and the back gesture closes them.

## Administration

- **Worlds and saves.** The list of the worlds, the one being played first. The chosen world shows its time played, its players, the Forgotten Engine, Geo Scanners, abandoned bases, buildings, data points and corporation levels. Its archives are sorted by day, each with what changed since the one before; those with nothing new are folded into one line.
- **Server settings.** Everything that applies at the next restart of the game.
- **Access and maintenance.** Administrators, passwords, restart of the interface, statistics.

## Restarts of the game server

On the server page, *Restart the game* asks when: now, or in 1 to 60 minutes. *Automatic restarts…* plans them for good: every few hours from a starting time, or at up to twelve chosen times, on the days you pick. Times are read on the clock of the server (*Time zone* setting). They are off by default.

The next restart, whoever asked for it, is shown to everybody on the server page, and in the header during the last ten minutes. Administrators can skip it: the following automatic ones are kept. The world is saved before each restart. The server module announces it in the chat of the game; without the module, the restart still happens, without a warning in the game.

An automatic restart is left out when the game has been online for less than ten minutes, or is not online at that time.

## Chat, commands and announcements

They come from the [server module](server-module.md), on by default: messages before a wave or a restart, the chat of the game on the server page, and the [commands](commands.md) typed in the game or on the page.

## Actions of the administrators

| Action | Where | What it does to the game |
|---|---|---|
| Turn a machine off or on | Card of a machine on the map: crafters, furnaces, smelters, extractors, turrets… | Live, with a player near the machine: farther, the game does not have it in hand. The generators and the base cores have no such switch in the game. |
| Teleport a player | Card of a place, or an empty spot of the map | Live: about a second with the server module, otherwise a few seconds with the fade of the game's teleporter. Refused in the sea, in dangerous areas, on top of giant structures and, unless allowed, beyond the edge of the radiation. Over a base on pillars, the player lands on its platform when the last save knows it. |
| Turn enemies off, kill them all, or around a player; protect a player | Server page, *Enemies* | Live. No player gets experience or kills for it. Off again when the game stops. |
| Pause the fire wave, resume it | Server page, foot of the *Fire wave* band | Live, while a wave is in progress (from its warning to the end of the burnt planet); the button is greyed the rest of the time and says why. Only the wave stops on the server: the world, the players and the enemies go on. **The game of the players is not told of the pause**: their screen keeps playing the current stage on its own (countdown down to zero, flash of the explosion, planet that looks cooled down) and catches up at the next stage; during the passage of the fire, the fire still burns them as long as the pause lasts. Tried on the real game during the warning, the passage of the fire and the burnt planet. |
| Start a fire wave | Server page, foot of the *Fire wave* band | Live, during the calm only. The wave begins at its warning and does its real damage. It is not counted in the fire waves so far; when it ends, the wait for the next one starts again. The players already connected are told as for a natural wave: alert, warning and countdown on their screen. The web page shows the warning and its countdown. |
| Start a cold wave (experimental) | Same place | The same, with a wave the game has not finished: see [Cold wave](#cold-wave). The game has no voice announcement for it. |
| Go to the next stage | Same place | Live, during a wave that is not paused. The stage in progress is shortened step by step, then the game goes on by itself; the last stage ends the wave. The confirmation offers two modes: **Gradual** (the default), small steps, less than a minute for a stage; **Fast**, only a few steps per stage. No substage is skipped in either: the stage still does its real damage, and danger zones, water and enemies come back as after a natural wave. |
| Return to calm | Same place | Live, during a wave that is not paused. The same, with the same two modes, stage after stage until the wave is over: from the start of the warning, about two and a half minutes in *Gradual* mode, about 1 minute in *Fast* mode. The band says which stage is being shortened. It stops, and says so, when the game does not answer or when a stage has not changed after 60 s: the wave then goes on by itself. |
| Change the discovery | Map | Save changed, the game restarts |
| Change the data points | Server page, under the corporations | Live while the game is online |
| Change corporation levels, with or without the data points | Server page, under the corporations | Save changed, the game restarts |
| Add or remove items of a connected player | *My character*, *Inventory* tab: right click or tap on a cell | Live. Materials, food and ammunition. |
| Heal a connected player, raise or lower their gauges | Any gauge of the player (*Online now* and its card, *My character*, card of the player on the map): right click or tap | Live, by steps of 10 points, 200 at most each time. The game only fills health to its maximum and cannot lower hydration. Health is never lowered to 0. |
| Raise or lower the maximum health or shield of a connected player | Menu of the health or shield gauge, *Set the maximum…* | Live, from −100 to +500 points added to the maximum. Lasts until the player disconnects, or *Cancel the maximum setting*. L.E.M. modules and food still count. At least 10 points remain. |
| Add or remove an active effect of a connected player | *Active effects*, under the gauges: *Add an effect…*, or right click or tap on an effect | Live. The effects of the food and of its capsules, with their normal duration, and a protection from monsters without time limit. The game may refuse one: the page says so. |
| Change the inventory of a player who is not connected, or weapons, L.E.M. modules and the place of the items | *My character*, *Inventory* tab | Save changed, the game restarts |
| Change the content of a personal storage | Its card on the map | Save changed, the game restarts |

A change of the save always keeps the game it replaces as an archive. See [Saves and worlds](saves-and-worlds.md).

The main administrator decides whether players can teleport themselves, and how far.

## What the game does not allow

- Writing in the chat, or warning the players before a restart, without the [server module](server-module.md).
- Reading the skills of a player live without the server module: they are then those of the last save. The same goes for the cells of an inventory, with or without it.
- Changing the level or the reputation of a corporation without a restart.
- Revealing the map of a connected player without a restart.
- Changing the game settings of a world without the game going back to its start map.
