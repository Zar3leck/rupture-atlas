# Installation

Rupture Atlas is one image, `ghcr.io/zar3leck/rupture-atlas`, for Linux x86-64. Use one installation method per host, and never start two servers on the same data folder.

## Before you start

- **Data folder.** Use an empty folder (or an empty Docker volume) for a new server. The game is installed into it, with its worlds, their archives and the settings of the web interface. Docker may create it for you: an empty folder is given to the server (UID 1000) at the first start. A folder that already holds files must belong to UID 1000. Keep it on a disk with about 25 GB free, plus as much again if you plan to install game updates.
- **Memory.** 8 GB at least for the game. Do not set a lower limit.
- **Ports.** Forward UDP 7777 on your router for players outside your network. Another number is possible: see [Using another game port](#using-another-game-port). Port 8780 (TCP) is the web interface; keep it on your local network, or behind an HTTPS reverse proxy or tunnel for access from the Internet. Never publish TCP 7777: see [Security](security.md).
- **Your Steam ID (required).** The main administrator is identified by a SteamID64, 17 digits starting with 7656119. Find yours at <https://store.steampowered.com/account/>, under the account name. Without it, the container stops at once and explains why: only this account can set up the server.
- **Stop time.** Give the container at least 30 seconds to stop, so the game can save first. The templates below allow 100 seconds.

## Unraid

1. Open the *Terminal* of Unraid (top right of its page) and download the template:
   ```bash
   wget -O /boot/config/plugins/dockerMan/templates-user/my-RuptureAtlas.xml https://raw.githubusercontent.com/Zar3leck/rupture-atlas/main/unraid/rupture-atlas.xml
   ```
   Then, in the *Docker* tab, choose *Add Container* and pick **RuptureAtlas** in the *Template* list, under *User templates*.
2. Set **Server data** to an empty folder, for example `/mnt/user/appdata/rupture-atlas`.
3. Set **Administrator Steam ID**.
4. Keep the game ports 7777 to 7786 (UDP) and the web interface port 8780 (TCP). If some are taken on your server, see [Using another game port](#using-another-game-port).
5. *Apply*, then open the *WebUI* of the container.

Every other setting is in the web interface. *Apply* in the Docker form recreates the container and starts it: stop the server cleanly from the interface before changing the form.

## Docker Compose

Download [compose.yaml](../compose.yaml) into an empty folder, set `ADMIN_STEAM_ID` and `TZ`, then:

```bash
docker compose up -d
docker compose logs -f
```

Never use `docker compose down -v` on a server you want to keep: `-v` deletes the data volume.

## Docker CLI

```bash
docker run -d --name rupture-atlas --restart unless-stopped --stop-timeout 100 \
  -p 7777-7786:7777-7786/udp -p 8780:8780/tcp \
  -v rupture-atlas-data:/home/steam/server-files \
  -e ADMIN_STEAM_ID=7656119xxxxxxxxxx -e TZ=Europe/Paris \
  ghcr.io/zar3leck/rupture-atlas:latest
docker logs -f rupture-atlas
```

## First start

1. The container starts the web interface, then downloads SteamCMD and the game, about 20 GB. The log shows the progress. An interrupted download resumes at the next start.
2. Open `http://<server address>:8780/` and sign in with Steam as the main administrator. Until the first setup is finished, no other account can sign in.
3. The first setup guides you in four steps while the game downloads: create a new world or continue an existing save (its `.sav` and `.met` files, checked together), the name of the world, the password to join (or an open server), then *Install and start*. The administrator password of the game is generated for you; the main administrator finds it in the administration.
4. The world starts, and the log announces when the server is online, with the address players type in the game.
5. Join, play until the game saves, and check in the interface that an archive appears.

For an automated installation, the passwords can also be given once as the `PLAYER_PASSWORD` and `ADMIN_PASSWORD` environment variables; remove them afterwards, as Docker administrators can read environment variables. See [Configuration](configuration.md).

## Using another game port

The game port is chosen **in the interface only**: *Administration*, *Server settings*, *Network*, *Game port (UDP)*. Docker already opens ports 7777 to 7786 for it, so you can use any of them without touching Docker. Save, restart the game, forward the new number on your router in UDP, and players type the address with that number.

When a port is not opened by Docker, the interface says so, lists those that are, and gives the exact change to make. It cannot change Docker by itself: that would take full control of the host, which Rupture Atlas never asks for.

To use ports outside 7777 to 7786, publish them under **the same number on both sides**: the game gives its own port to Epic, and Epic sends it to the players. For 7790 to 7799, for example:

- **Unraid:** edit the container, then *Game ports*, and put `7790-7799` in *Container Port* and in *Host Port*;
- **Compose:** `- "7790-7799:7790-7799/udp"`, then `docker compose up -d`;
- **CLI:** `-p 7790-7799:7790-7799/udp`.

Then choose the port in the interface. Any number from 1024 to 65535 works, except 8780 and 30020, which are used inside the container. Never publish these numbers in TCP.

Two servers on one host need two containers, two data folders, two ranges of game ports and two ports for the interface.

## Using another port for the interface

This one is set **in Docker only**: change the host side of the mapping, for example `8781:8780/tcp`, or *Host Port* in the Unraid template. The container side stays 8780. Then open the interface at the new address.

## Updating Rupture Atlas

Stop the game from the web interface first, or let `docker stop` save it. Then pull the new image and recreate the container:

- **Unraid:** *Check for updates* in the *Docker* tab, then *Apply update*.
- **Compose:** `docker compose pull && docker compose up -d`
- **CLI:** `docker pull ghcr.io/zar3leck/rupture-atlas:latest`, then remove and run the container again with the same options and the same volume.

Your data folder keeps the game, the worlds, the archives and the settings. Updating the image does not update the game: see [Game updates](game-updates.md).

## Backups of the whole folder

The archives kept by Rupture Atlas live in the data folder itself. Also keep a separate copy of the whole data folder on another disk, made while the game is stopped. Test a restore on a copy, never over a running server.
