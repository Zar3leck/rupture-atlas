# Rupture Atlas

**A complete StarRupture dedicated server with its own web interface, in one container.**

Installed through Steam, managed from a web page: verified save archives, several worlds, custom game options, live map in 2D and 3D, commands in the chat, scheduled restarts. Players install nothing. 12 languages.

[Online tools, without a server](https://rupture-atlas.com) · [Live demo](https://demo.rupture-atlas.com) · [Source code](https://github.com/Zar3leck/rupture-atlas) · [Documentation](https://github.com/Zar3leck/rupture-atlas/blob/main/docs/README.md)

```bash
docker run -d --name rupture-atlas --restart unless-stopped --stop-timeout 100 \
  -p 7777-7786:7777-7786/udp -p 8780:8780/tcp \
  -v rupture-atlas-data:/home/steam/server-files \
  -e ADMIN_STEAM_ID=7656119xxxxxxxxxx -e TZ=Europe/Paris \
  zar3leck/rupture-atlas:latest
```

Then open `http://<server address>:8780/` and sign in with Steam. On Unraid, use the template: [Installation](https://github.com/Zar3leck/rupture-atlas/blob/main/docs/installation.md#unraid).

| | |
|---|---|
| **Platform** | Linux x86-64 |
| **Needs** | 8 GB of memory, about 25 GB of disk, your SteamID64 |
| **Ports** | 7777-7786/udp game (one is used, chosen in the interface), 8780/tcp interface. **Never publish these numbers in TCP for the game** |
| **Volume** | `/home/steam/server-files` |
| **Tags** | `latest`, `1`, `1.0`, `1.0.0` |
| **Also on** | `ghcr.io/zar3leck/rupture-atlas` |

The game is not in the image: SteamCMD installs it at the first start.

Free software under the AGPL-3.0-or-later. Unofficial community project, not affiliated with or endorsed by Creepy Jar. StarRupture® and the resources of the game are © Creepy Jar S.A.
