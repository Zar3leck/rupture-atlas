#!/bin/bash
set -euo pipefail
exec node /opt/sr/supervisor/snapshots.cjs "$@"
