#!/bin/bash
set -euo pipefail
action=${1:-install}
target=(+force_install_dir "$PWD")
case $action in
  install) steps=(+app_update 3809400) ;;
  # A version check never points SteamCMD at the installed game.
  check) target=(); steps=(+app_info_update 1 +app_info_print 3809400) ;;
  validate) steps=(+app_update 3809400 validate) ;;
  *) exit 2 ;;
esac
unset PLAYER_PASSWORD ADMIN_PASSWORD
mkdir -p "$HOME/steamcmd"
if [[ ! -x "$HOME/steamcmd/steamcmd.sh" ]]; then
  node /opt/sr/supervisor/log.cjs say Steam info 'Fetching the Steam download tool (SteamCMD).'
  if ! curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --retry 3 \
    https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz 2>/dev/null |
    tar -xz -C "$HOME/steamcmd" 2>/dev/null; then
    node /opt/sr/supervisor/log.cjs say Steam error 'The Steam download tool could not be fetched. Check the Internet connection of the server, then start the container again.'
    exit 1
  fi
fi
# The log filter runs SteamCMD and returns its exit code. Its lines go to stderr.
exec node /opt/sr/supervisor/log.cjs steam "$action" -- "$HOME/steamcmd/steamcmd.sh" +@ShutdownOnFailedCommand 1 +@NoPromptForPassword 1 \
  +@sSteamCmdForcePlatformType windows "${target[@]}" +login anonymous "${steps[@]}" +quit
