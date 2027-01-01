#!/bin/bash
# First program of the container: entrypoint.sh <command of the server…>, run from the data folder.
# Docker and Unraid create a missing data folder for another user, and the server, which never runs as root, could not write in it.
# An EMPTY folder is given to the server. A folder that holds files is never touched: the log says what to do.
# Then root is left for good, before anything else starts.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
say() { node "$here/../supervisor/log.cjs" say "$@"; }
steam=()
[[ $(id -u) == 0 ]] && steam=(setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs)
writable() { "${steam[@]}" bash -c 'f=.sr-write-test.$$; : > "$f" && rm -f "$f"' 2>/dev/null; }
if ! writable; then
  if (( ${#steam[@]} )) && [[ -z $(ls -A) ]]; then
    chown 1000:1000 . 2>/dev/null || true
  fi
  if ! writable; then
    say Setup error 'The server cannot write in its data folder, and that folder is not empty: it was left as it is.'
    say Setup error 'Give it to the server (UID 1000), then start the container again. On the host: chown -R 1000:1000 <your data folder>'
    exit 1
  fi
  say Setup info 'New data folder: it now belongs to the server.'
fi
exec "${steam[@]}" "$@"
