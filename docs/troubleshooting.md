# Troubleshooting

Look at the log first: it is written in plain words, and a line marked **ERROR** says what to do. You will find it in the *Log* window of the interface, in the Unraid log viewer, or with `docker logs`.

## The container stops at once

- **"ADMIN_STEAM_ID"**: the Steam ID of the main administrator is missing or wrong. It has 17 digits and starts with 7656119. See [Installation](installation.md#before-you-start).
- **The data folder is in use**: another container already runs on the same folder. Never start two servers on one folder.
- **"The server cannot write in its data folder"**: it already holds files of another user. On the host, give it to the server with `chown -R 1000:1000 <your data folder>`, then start the container again.

## Players cannot join

1. Wait for the green **server online** block in the log. After a crash or a forced stop, Epic needs three minutes: a yellow block shows the countdown.
2. Use the address of that block, port included, and the **player** password, not the administrator one.
3. Check that the game port is forwarded on your router, in **UDP**.
4. If you changed the game port: forward the new number on the router. The server page warns an administrator when Docker does not open it. See [Using another game port](installation.md#using-another-game-port).
5. If the game refuses at once while the server is online, close the game completely and start it again. A client can stay stuck after a server restart.

**"Several servers on the same address"**: wait for the end of the countdown. If it happens after clean stops, raise *EOS restart delay*, up to 120 seconds.

**The in-game *Manage server* screen says "connection lost"**: this is expected. Its service is kept inside the container on purpose; the web interface replaces it.

## I cannot sign in to the interface

- **From the Internet**: open it with `https://`. Steam sign-in works only at the addresses you declared, in *Public address of the interface*.
- **The browser shows a warning**: the certificate made by the container is self-signed. The connection is encrypted. Use your own certificate or a reverse proxy to remove the warning.
- **"Not allowed"**: only the administrators, the players found in the saves and the players you add can sign in.

## The game stops by itself

- **Right after starting, with a message about the management service**: something listens beyond the container, and the game was stopped on purpose. Keep the container on a bridge network. See [Security](security.md#the-game-management-service).
- **Memory**: 8 GB at least for the game. A limit of 6 GB proved too small on an existing world, and use rises while players join.
- **Crash**: the game starts again 30 seconds later, at most three times an hour. Details are in `StarRupture/Saved/Logs` and `StarRupture/Saved/Crashes` in the data folder.

## The chat, the announcements or the commands stopped

The [server module](server-module.md) turned itself off: the game was updated to a version it was not checked with, or the game crashed with it. *Administration*, *In game*, says which. Update Rupture Atlas; the server runs normally meanwhile.

## Figures look old

Some figures only come from the last save: see [Live, or from the last save](interface.md#live-or-from-the-last-save). If the attacks, the corporations and the Forgotten Engine are never live, check that *Console commands* is on, in *Server settings*, *Advanced*.

## The log is full of strange characters

Set *Log style* to *Plain*.

## Still stuck?

Open an issue with the [bug report form](https://github.com/Zar3leck/rupture-atlas/issues/new/choose). Before you paste a log, set *Game output in the log* to *Events* and *Public address in the log* to *Hide*, or remove the addresses by hand.
