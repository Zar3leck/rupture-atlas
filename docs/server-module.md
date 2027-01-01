# Server module

A small program loaded beside the game server does what the game does not open by itself: writing in its chat, reading what players type, moving a player without the fade of the teleporter. It runs on the server only. **Players install nothing.**

It is on by default. Its settings are in *Administration*, *In game*, and apply within seconds. Turning the module itself on or off waits for the next start of the game.

## What it does

| Function | Details |
|---|---|
| **Announcements of the waves** | A message in the chat before the warning of the next wave, at the times you choose among 60, 30, 15, 10, 5, 2 and 1 minutes. Colour, language and signature are yours. Every player reads the same language. |
| **Announcements of the restarts** | The same for a [planned restart](interface.md#restarts-of-the-game-server). |
| **Arrival of the players** | In a custom game, the game replays the tutorial and its gifts each time a player joins. The module prevents it. |
| **Chat** | The server page shows the chat since the last start of the game, and writes in it under your Steam name followed by "(web)". You choose who may write: every signed-in player, the administrators or nobody. |
| **Commands** | `/home`, `/give`, `/restart`… See [Commands](commands.md). |
| **Teleportation** | About a second, without the fade. Without the module, the teleporter of the game is used and takes a few seconds. |
| **Skills** | The levels of the connected players are read in the running game, instead of waiting for a save. |

Time stands still in the world when nobody is connected: no wave is announced to an empty server.

## When it turns itself off

The server must start, whatever happens to the module. It turns itself off, and **cannot be turned on again until an update of Rupture Atlas**, in two cases:

- the game was updated to a version the module has not been checked with;
- the game crashed with the module, within five minutes of its start or twice in a day, even if the cause is elsewhere.

The page says which. The server then runs normally, with everything that does not need the module.

## How it works

- It is loaded by [UE4SS](https://github.com/UE4SS-RE/RE-UE4SS) 4.0.0 (MIT), taken from its official archive and refused at the build of the image if a single byte differs.
- The container puts its files beside the program of the game before each start, and takes them away when the module is off. Only its own files are ever replaced or removed; no file of the game is changed. Another loader found there is left alone, and the module stays off.
- The module is one readable script, [`server-module/Scripts/main.lua`](../server-module/Scripts/main.lua). It uses functions the game already has, opens no port, and exchanges plain text files with the container.
- To turn it off for good: *Administration*, *In game*, then restart the game.
