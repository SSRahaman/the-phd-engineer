#!/bin/bash
# deploy/macmini/update.sh — the same as `bash deploy/macmini/setup.sh update`: git pull, build a new release,
# smoke-test it, back up the store, switch, restart, and roll back on its own if the new release is not healthy.
exec /bin/bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/setup.sh" update "$@"
