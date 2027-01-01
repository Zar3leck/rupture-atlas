# Rupture Atlas · dedicated server and web interface for StarRupture, in one image.
# The game itself is not in the image: SteamCMD installs it into the data volume on the first start.

FROM debian:trixie-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends nodejs jq diffutils coreutils findutils grep bash openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/sr

# UE4SS (MIT) loads the server module. The official archive, refused if a single byte differs; only what a server needs is kept.
FROM base AS loader
ARG UE4SS_URL=https://github.com/UE4SS-RE/RE-UE4SS/releases/download/v4.0.0/UE4SS_v4.0.0.zip
ARG UE4SS_SHA256=251ad0d1381a241750e036f5918cbf2b5d7ec58ebc608cb2dd09d459d0c81e45
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL --retry 3 -o /tmp/ue4ss.zip "$UE4SS_URL" && echo "$UE4SS_SHA256  /tmp/ue4ss.zip" | sha256sum -c - \
    && mkdir -p /payload && unzip -q /tmp/ue4ss.zip dwmapi.dll ue4ss/UE4SS.dll ue4ss/UE4SS-settings.ini ue4ss/LICENSE ue4ss/UE4SS_SDK_Backends/UE4SS.json -d /payload && rm /tmp/ue4ss.zip
COPY server-module/Scripts/ /payload/ue4ss/Mods/RuptureAtlas/Scripts/
COPY server-module/Signatures/ /payload/ue4ss/UE4SS_Signatures/
RUN printf 'RuptureAtlas : 1\n' > /payload/ue4ss/Mods/mods.txt && chmod -R a+rX /payload

# Every test runs on the exact files that go into the image; the tests themselves are left out.
FROM base AS checks
COPY VERSION Dockerfile ./
COPY supervisor/ ./supervisor/
COPY --chmod=755 scripts/ ./scripts/
COPY web/server/ ./web/server/
COPY web/public/ ./web/public/
COPY tests/ ./tests/
COPY server-module/ ./server-module/
# The tools are checked by the tests, then left out of the image.
COPY tools/ ./tools/
# The ground grid is checked against positions measured in the game; it reaches the image with the other assets below.
COPY web/assets/terrain/ ./web/assets/terrain/
# The edge of the radiation limits teleportation: its rings are checked too.
COPY web/assets/data/world-zones.json web/assets/data/corporations.json web/assets/data/item-stacks.json web/assets/data/reactor-standing.json web/assets/data/far-structures.json web/assets/data/level-pois.json ./web/assets/data/
# The effects of a player: the server reads the list too.
COPY web/assets/data/effects.json ./web/assets/data/
# The calculator is checked on every recipe of the game.
COPY web/assets/data/recipes.json web/assets/data/buildings.json web/assets/data/items.json web/assets/data/upgrades.json ./web/assets/data/
RUN for f in scripts/*.sh; do bash -n "$f" || exit 1; done && node tests/run.cjs && rm -rf tests tools server-module Dockerfile web/assets

FROM base AS server
RUN dpkg --add-architecture i386 && apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl tar gzip lib32gcc-s1 lib32stdc++6 wine wine64 wine32:i386 fonts-wine \
    xvfb xauth procps util-linux tini winbind && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 --shell /bin/bash steam \
    && install -d -o steam -g steam /home/steam/server-files
COPY --from=checks /opt/sr/ /opt/sr/
COPY --from=loader /payload/ /opt/sr/server-module/payload/
# Game data, icons and map of the interface, taken from the game client: © Creepy Jar, see NOTICE.md.
COPY web/assets/ /opt/sr/web/assets/
LABEL org.opencontainers.image.title="Rupture Atlas" \
      org.opencontainers.image.description="StarRupture dedicated server with its web interface: map, saves, settings and live state" \
      org.opencontainers.image.version="1.0.0" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.source="https://github.com/Zar3leck/rupture-atlas" \
      org.opencontainers.image.authors="Zar3leck"
ENV HOME=/home/steam USER=steam WINEDEBUG=-all WINEDLLOVERRIDES=dwmapi=n,b
WORKDIR /home/steam/server-files
# Game (UDP) and web interface (TCP). The game control service stays inside the container, on 127.0.0.1.
EXPOSE 7777-7786/udp 8780/tcp
STOPSIGNAL SIGTERM
# Healthy while the supervisor answers and the game is not left crashed: a game
# stopped from the interface keeps the container, and the interface, up.
HEALTHCHECK --start-period=2m --interval=30s --timeout=6s --retries=4 CMD node /opt/sr/supervisor/supervisor.cjs health
# The entry point gives an empty data folder to the server, leaves root at once, and only then starts the supervisor as steam.
ENTRYPOINT ["/opt/sr/scripts/entrypoint.sh","/usr/bin/tini","--","flock","--no-fork","--nonblock",".","node","/opt/sr/supervisor/supervisor.cjs"]
