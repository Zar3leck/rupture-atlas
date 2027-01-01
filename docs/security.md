# Security

This page describes how Rupture Atlas protects the server. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Published ports

| Port | Protocol | Published | Use |
|---|---|---|---|
| 7777 to 7786 | UDP | Yes | The game. It listens on one of them only, nothing answers on the others. |
| 8780 | TCP | Yes | The web interface. |
| 7777 to 7786 | TCP | **Never** | Game management service, inside the container only. |

The game port can be [changed](installation.md#using-another-game-port). The service then follows it, and that number must not be published in TCP either.

Do not add other port mappings. The templates and `compose.yaml` publish exactly the ports above.

## The game management service

The StarRupture dedicated server includes a remote management service (Unreal Remote Control) on the same number as the game port, in TCP (7777 by default). The in-game *Manage server* screen uses it to check the administrator password and change the game settings of a world. Remote code execution flaws have been reported in that kind of service, so it must never be reachable from a network.

Rupture Atlas keeps it, because it is the only way to ask the game to save before a stop, to change the game settings of a world and to follow the running game. It confines it:

- **Bound to 127.0.0.1.** The game is started with every listener of that service bound to the loopback address. In a container on a bridge network, the loopback address belongs to the container alone: the service cannot be reached from your network, from the host, or from other containers, even on the same Docker network.
- **Checked at every start.** Rupture Atlas reads the listening sockets of the container (`/proc/net/tcp` and `/proc/net/tcp6`). If anything other than the web interface listens on an address other than loopback, for example after a game update that ignores the option, the game is stopped at once and the log explains why. The service is used only once this check has passed.
- **Limited calls.** The code calls a closed list of functions of the game, one at a time. Each part that acts on the game holds its own list, and refuses anything else:

  | What | Used for |
  |---|---|
  | Reading the world | Players, positions, gauges, waves, attacks, enemies nearby, machines, places, corporations, recipes |
  | Saving | Before a stop, when the server becomes empty, on request |
  | Game settings of a world | After a check of the administrator password by the game |
  | Actions of the administrators | Waves, enemies, teleportation, inventory, gauges, effects, data points, machines. See [the list](interface.md#actions-of-the-administrators) |

- **Console commands, for reading only.** They are on by default, because the attacks, the corporations and the Forgotten Engine cannot be read otherwise. The code sends only the engine command `getall`, with a fixed list of subjects: nothing typed by a person ever reaches the console. They can be turned off in *Server settings*, *Advanced*; those figures then come from the last save.

Keep the container on a **bridge** network, as in the provided templates. With host networking, the loopback address would be the host's own, reachable by every process on the host.

The consequence for players: the in-game *Manage server* screen cannot reach the server and answers "connection lost". The web interface replaces it.

## The web interface

- **Nothing without sign-in.** A visitor who is not signed in sees only the sign-in page: no server data, no map tile.
- **Steam sign-in (OpenID 2.0).** The browser is sent to `steamcommunity.com`, which only confirms the account ID. The interface never sees a Steam password, and contacts no other Steam address.
- **Who can sign in.** The main administrator (`ADMIN_STEAM_ID`), the administrators added in the interface, the players found in the server's saves, and the players added by an administrator. Any other Steam account is refused.
- **Only at your own addresses.** Steam's proof of identity names the site it was made for. Sign-in works on the local network, at the public IP address of the server and at the addresses you declare (*Administration › Web interface › Public address of the interface*, or `WEB_ADDRESS`), so another site offering *Sign in through Steam* cannot reuse its proof here.
- **Roles.** Server actions, settings, passwords and the log are reserved for administrators. Players see the server state and the map, with their own discovery. When the whole map is not open to players, what they have not discovered is not sent to their browser.
- **Sessions** use an `HttpOnly`, `SameSite=Lax` cookie. Sign-in attempts are rate-limited per address. Behind a reverse proxy or a tunnel, declare its address in *Administration › Web interface › Trusted proxies* so the real client address is used: otherwise every visitor shares the same limit and the cookie is not marked `Secure`. When the main administrator opens the page through a proxy that is not declared, its address is shown there. Declare only proxies you run: a trusted proxy decides which address the server sees.
- **HTTPS from the Internet.** Port 8780 answers both HTTP and HTTPS. Plain HTTP is accepted only from the local network (private addresses, this computer, private VPN ranges); a visitor from the Internet is sent to `https://` on the same port, and changes over plain HTTP are refused. Without a certificate of your own, a self-signed one is created at the first start in `Web/tls` (`key.pem`, `cert.pem`): the browser shows a warning once, and the connection is encrypted. Replace these two files with your own certificate, or put the interface behind an HTTPS reverse proxy or tunnel and declare the proxy in *Trusted proxies*.
- **Session cookie.** Marked `Secure` whenever the page is served over HTTPS.
- **No external resources.** Pages, scripts, fonts, icons and map tiles are all served by the container, under a strict Content Security Policy (`self` only, no frames).

## The server module and the commands

- The [server module](server-module.md) runs inside the game server, as the same unprivileged user. It opens no port and runs no code received from outside: it reads settings as plain `key=value` lines. Its loader, UE4SS, is pinned to one version and checked by its SHA-256 when the image is built.
- The game server does not verify the account number a client declares. So a reserved command typed in the game works only once the owner of that account, signed in with Steam on the page, has confirmed that it is really them; a different client is asked again. See [Commands](commands.md#confirm-that-it-is-you).
- Each command has its own right, and goes through the same checks as the button of the interface that does the same thing.

## Passwords and secrets

- Server passwords are encrypted for the game in its own format (RSA with the public key built into the server), in the container, and stored only in the game's `Password.json` and `PlayerPassword.json`.
- The join password set from the interface is also kept in `Web/join-password` in the data folder, so signed-in players can display and copy it. The administrator password is never shown to players.
- Passwords given as environment variables are used once at the start, then removed from the environment of the game. Docker administrators can still read the variables of a container: remove them after the first start.
- Lines written by Rupture Atlas never contain a password, a password file, a player ID or a player name. The public IP address appears only in the *server online* block and can be hidden. The game's own output (*Game output in the log*: *Full*) can include player addresses; choose *Events* to keep it out of the log.

## The container

- The game and the web interface run as an unprivileged user (UID 1000), never as root. Only the first lines of the start (`scripts/entrypoint.sh`) use root, to give an empty data folder to that user; root is then left for good, with no way back (`no-new-privs`).
- One container runs one server: a lock on the data folder refuses a second container on the same files.
- The image contains no game file, no Steam account and no secret. SteamCMD logs in anonymously.
