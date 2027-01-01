#!/bin/bash
set -euo pipefail
umask 077
# One ordered stream. Every script writes its log lines to stderr.
exec 2>&1
say() { node /opt/sr/supervisor/log.cjs say "$@"; }
# Present from the stop request on, so that the server is never announced as
# open while it closes. /tmp survives a restart of the container: clear it.
stop_mark=/tmp/sr-stopping
rm -f "$stop_mark"
# Forced stop asked from the Web interface (the supervisor writes it before the stop): the game is closed at once, without a save.
force_mark=/tmp/sr-force-stop
rm -f "$force_mark"
# Under the supervisor, the banner opens the container log once, not every game start.
[[ -n ${SR_SUPERVISED:-} ]] || node /opt/sr/supervisor/log.cjs banner
cd /home/steam/server-files
volume=$PWD
eos_state() { (cd "$volume" && node /opt/sr/supervisor/eos.cjs "$@"); }
say Setup info 'Checking the settings and the game files.'
selection=$(node /opt/sr/supervisor/maintenance.cjs) && status=0 || status=$?
if (( status == 3 )); then
  # The game is installed and waits for the first setup of the web interface: not an error.
  unset ADMIN_PASSWORD PLAYER_PASSWORD SR_SAVE_EDIT
  exit 3
fi
if (( status != 0 )); then
  unset ADMIN_PASSWORD PLAYER_PASSWORD SR_SAVE_EDIT
  say Setup error 'The server was not started. Correct the point above, then start the container again.'
  exit 1
fi
unset ADMIN_PASSWORD PLAYER_PASSWORD SR_SAVE_EDIT
read -r directory mode <<< "$selection"
[[ $directory == . || $directory =~ ^SR-Releases/[0-9]+-[A-Za-z0-9]{6}$ ]] || exit 1
[[ $mode == load || $mode == create || $mode == new || $mode == retry || $mode == custom ]] || exit 1
cd "$directory"
node /opt/sr/supervisor/log.cjs summary "$mode"
exe="$PWD/StarRupture/Binaries/Win64/StarRuptureServerEOS-Win64-Shipping.exe"
if [[ $mode == load ]]; then
  if ! /opt/sr/scripts/versions.sh --once; then
    say Setup error 'The server was not started, to protect the save. Correct the point above, then start the container again.'
    exit 1
  fi
fi
# Epic may still list the former session of this server. The world loads
# meanwhile, and the server is announced as open only once that time has passed.
open_at=0
if [[ $mode != create ]]; then
  delay=$(eos_state delay)
  if (( delay > 0 )); then
    open_at=$(( $(date +%s) + delay ))
    previous=$(cat "$volume/.sr-session-state" 2>/dev/null || true)
    if [[ $previous == running ]]; then
      say EOS info "The server was not closed properly last time. The world loads now, and players can join in ${delay} s, the time Epic needs to drop the former session."
    elif [[ $previous =~ ^stopped\ [0-9]+\ [0-9]+$ ]]; then
      say EOS info "The previous start was stopped during its wait. The world loads now, and players can join in ${delay} s, when that wait ends."
    else
      say EOS info "The world loads now, and players can join in ${delay} s, once the previous session has closed on the Epic servers."
    fi
  fi
fi
# Each launch starts with no player observations, including after a world change.
control_state=/tmp/sr-control
presence=/tmp/sr-presence
rm -f "$control_state" "$presence" "$presence.tmp"
# The game opens its control service on the number of its own port (GAME_PORT), in TCP: these options keep it local.
control_args=(
  '-ini:Engine:[HTTPServer.Listeners]:DefaultBindAddress=127.0.0.1'
  '-ini:RemoteControl:[/Script/RemoteControlCommon.RemoteControlSettings]:RemoteControlWebsocketServerBindAddress=127.0.0.1'
  '-ini:Engine:[/Script/RemoteControlCommon.RemoteControlSettings]:RemoteControlWebsocketServerBindAddress=127.0.0.1'
)
# Live reading of base attacks needs console commands, reachable from inside the container only.
if [[ ${SR_CONTROL_CONSOLE:-On} == [Oo][Nn] ]]; then
  control_args+=(
    '-ini:RemoteControl:[/Script/RemoteControlCommon.RemoteControlSettings]:bAllowConsoleCommandRemoteExecution=True'
    '-ini:Engine:[/Script/RemoteControlCommon.RemoteControlSettings]:bAllowConsoleCommandRemoteExecution=True'
  )
  say Launch info 'Console commands of the game control service are allowed (live reading of base attacks), inside the container only.'
fi
# Settings mode (SR_START_MAP, prepare.cjs): on the start map no world is loaded, so the game is never asked
# to save at the stop (a save there could replace the world of DSSettings.txt) and the player watch stays off.
# The Web interface saves the world itself once it is loaded with its new settings.
start_map=
[[ ${SR_START_MAP:-} == 1 && $mode == load ]] && start_map=1
# State of the main thread of the game under Wine: a letter of ps (R, S, Z for a dead thread left as a zombie) or "none".
game_thread(){
  local id
  id=$(pgrep -x GameThread 2>/dev/null | head -n 1 || true)
  if [[ -z $id ]]; then echo none; return; fi
  ps -o stat= -p "$id" 2>/dev/null | cut -c1 || echo none
}
# Closes what is left of the game: Wine keeps its processes alive around a crashed main thread (17 December 2026: the game died,
# nothing ended, the server looked online and a normal stop waited for ever).
force_close(){
  kill -TERM "$game" 2>/dev/null || true
  pkill -TERM -f 'start.exe /exec' 2>/dev/null || true
  wineserver -k 2>/dev/null || true
  sleep 3
  kill -KILL "$game" 2>/dev/null || true
}
stop(){
  trap '' TERM INT
  : > "$stop_mark" 2>/dev/null || true
  local known reason
  if [[ -n ${crashwatch:-} ]]; then kill "$crashwatch" 2>/dev/null || true; crashwatch=; fi
  if [[ -f $force_mark ]]; then
    rm -f "$force_mark"
    say Stop warn 'Forced stop requested from the Web interface: the game is closed at once, without a save. Progress since its last save is not kept.'
    force_close
    return
  fi
  case $(game_thread) in
    Z|none)
      say Stop warn 'The game no longer answers (its main thread stopped). It is closed without a save. Progress since its last save is not kept.'
      force_close
      return ;;
  esac
  # Finish any save already started by the player watch before making the stop decision.
  if [[ -n ${guardian:-} ]]; then
    kill "$guardian" 2>/dev/null || true
    wait "$guardian" 2>/dev/null || true
    guardian=
  fi
  known=$(cat "$control_state" 2>/dev/null || true)
  if [[ -z $known && -z $start_map ]]; then
    known=$(node /opt/sr/supervisor/control.cjs state) || true
  fi
  if [[ -n $start_map || ( $mode == custom && ! -f $SR_CUSTOM_READY ) ]]; then known=start-map; fi
  if [[ $known == exposed ]]; then
    say Stop info 'Closing the game server.'
  elif [[ $known == start-map ]]; then
    say Stop info 'Closing the game server. No completed world is ready for an automatic save.'
  elif [[ ${SAVE_ON_STOP:-On} == [Oo][Ff][Ff] ]]; then
    say Stop info 'Closing the game server. Save before stopping is off.'
  elif [[ $known == local ]]; then
    say Stop info 'Stop requested. Checking whether the game needs to save.'
    if reason=$(node /opt/sr/supervisor/control.cjs save-if-needed "$presence" "$mode"); then
      if [[ $reason == saved ]]; then
        say Stop good 'Game saved. Closing the game server.'
        # The players see "Autosave" for three seconds. Cut off before, their game keeps showing it after they come back.
        sleep 4
      else
        say Stop info 'Closing the game server.'
      fi
    else
      say Stop warn "The game did not save before closing ($reason). Progress since its last save is not kept."
    fi
  else
    say Stop warn 'Closing the game server without a save request because the game control service is unavailable. Progress since the last game save is not kept.'
  fi
  mapfile -t ids < <(pgrep -x GameThread || true)
  if (( ${#ids[@]} == 1 )); then
    kill -INT "${ids[0]}" || true
  else
    kill -TERM "$game" 2>/dev/null || true
  fi
  # A game that does not close within a minute is closed by force.
  ( sleep 60
    if kill -0 "$game" 2>/dev/null; then
      say Stop warn 'The game did not close within a minute. It is closed by force.'
      force_close
    fi ) &
}
# The server module (UE4SS and our script) is put beside the game, or taken away, before it starts. Never on the start map.
if [[ -z $start_map ]]; then (cd "$volume" && node /opt/sr/supervisor/module.cjs prepare "$directory") || true; fi
eos_state start
say Launch info 'Starting the game server. Loading the world usually takes one to two minutes.'
# The game output goes through the filter, which ends when the game closes it.
exec 3> >(SR_OPEN_AT=$open_at SR_STOP_MARK=$stop_mark exec node /opt/sr/supervisor/log.cjs game)
filter=$!
xvfb-run -a wine "$exe" -Log "-Port=${GAME_PORT:-7777}" -ServerName=starrupture-server "${control_args[@]}" "-handleensurepercent=${SR_ENSURE_PERCENT:-0}" >&3 2>&1 &
game=$!
exec 3>&-
trap stop TERM INT
(
  verdict=$(node /opt/sr/supervisor/control.cjs guard) || true
  printf '%s' "$verdict" > "$control_state"
  case $verdict in
    local)
      if [[ -n $start_map ]]; then
        say Launch info 'Settings mode: the game control service answers inside the container only. The Web interface can read and change the game settings.'
      else
        say Launch info 'The game control service is ready and answers inside the container only.'
        if [[ $mode == custom ]]; then
          while [[ ! -f $SR_CUSTOM_READY ]]; do sleep 1; done
        fi
        exec node /opt/sr/supervisor/control.cjs watch "$presence" "$mode"
      fi ;;
    exposed)
      say Launch error 'The game control service listens beyond the container. The game server is stopped for safety.'
      kill -TERM $$ ;;
    *) say Launch warn 'The game control service did not start. Live game data, game settings and requested saves may be unavailable.' ;;
  esac
) &
guardian=$!
# Crash watch: once the main thread of the game has been seen, it is checked every 5 s. If it ends or is left as a zombie while Wine
# goes on, or if the game stops answering its control service for about 90 s once it answered (frozen), the crash
# is said in the log and what is left of the game is closed, so that the supervisor sees it end and starts it again. A game that ends
# by itself was already seen by the supervisor.
crash_mark=/tmp/sr-crashed
rm -f "$crash_mark"
(
  seen= answered= silent=0 tick=0
  while kill -0 "$game" 2>/dev/null; do
    sleep 5
    [[ -e $stop_mark ]] && exit 0
    state=$(game_thread)
    if [[ $state == none && -z $seen ]]; then continue; fi
    seen=1
    if [[ $state == Z || $state == none ]]; then
      [[ -e $stop_mark ]] && exit 0
      : > "$crash_mark"
      say Game error 'The game server crashed: its main thread stopped. What is left of it is closed, then it starts again.'
      force_close
      exit 0
    fi
    # Every 15 s, only once the control service is known and has answered once: 6 silences in a row (90 s) mean a frozen game.
    tick=$(( (tick + 1) % 3 ))
    (( tick == 0 )) || continue
    # Last sign of life, for the wait of the next start if this one ends badly (eos.cjs).
    touch -c "$volume/.sr-session-state" 2>/dev/null || true
    [[ $(cat "$control_state" 2>/dev/null || true) == local ]] || continue
    if timeout 12 node /opt/sr/supervisor/control.cjs ping >/dev/null 2>&1; then answered=1; silent=0; continue; fi
    [[ -n $answered ]] || continue
    silent=$((silent + 1))
    if (( silent >= 6 )); then
      [[ -e $stop_mark ]] && exit 0
      : > "$crash_mark"
      say Game error 'The game server froze: it has not answered for 90 s. It is closed, then it starts again.'
      force_close
      exit 0
    fi
  done
) &
crashwatch=$!
(
  if [[ $mode == custom ]]; then
    while [[ ! -f $SR_CUSTOM_READY ]]; do sleep 1; done
  fi
  exec /opt/sr/scripts/versions.sh --watch
) &
watcher=$!
result=0
wait "$game" || result=$?
if kill -0 "$game" 2>/dev/null; then
  result=0
  wait "$game" || result=$?
fi
# Let the last game lines through, without waiting on a lingering Wine process.
( sleep 5; kill -KILL "$filter" 2>/dev/null ) &
guard=$!
wait "$filter" 2>/dev/null || true
kill "$guard" 2>/dev/null || true
if [[ -n ${crashwatch:-} ]]; then kill "$crashwatch" 2>/dev/null || true; fi
if [[ -e $crash_mark ]]; then
  # A crash is never a clean stop, whatever the exit code of what was left of it.
  rm -f "$crash_mark"
  (( result != 0 )) || result=70
  say Stop error 'The game server crashed. Details may be in StarRupture/Saved/Logs in the data folder.'
elif (( result == 0 )); then
  # Stopped before its opening: the next start keeps that opening time.
  eos_state stop "$open_at"
  say Stop info 'Game server stopped cleanly.'
else
  say Stop error "The game server stopped unexpectedly (code $result). Details are in StarRupture/Saved/Logs in the data folder."
fi
# A game that ended badly with the module: launch.sh says so, and the module may lock itself (supervisor/module.cjs).
if (( result != 0 )) && [[ ! -e $stop_mark ]]; then (cd "$volume" && node /opt/sr/supervisor/module.cjs crashed) || true; fi
if [[ -n $guardian ]]; then
  kill "$guardian" 2>/dev/null || true
  wait "$guardian" 2>/dev/null || true
fi
if [[ $(cat "$control_state" 2>/dev/null || true) == exposed ]]; then result=1; fi
kill "$watcher" 2>/dev/null || true
wait "$watcher" || true
if [[ $mode != custom || -f $SR_CUSTOM_READY ]]; then
  /opt/sr/scripts/versions.sh --once || true
fi
# Under the supervisor the container stays up: it reports the stop of the container itself.
[[ -n ${SR_SUPERVISED:-} ]] || say Stop info 'Container stopped.'
exit "$result"
