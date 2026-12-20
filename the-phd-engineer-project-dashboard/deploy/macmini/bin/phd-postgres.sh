#!/bin/bash
# The PostgreSQL server of the PhD Engineer (only with `setup.sh --db postgres`), started by launchd
# (com.phdengineer.postgres) as the service user. No secret is involved: the app reaches the server over
# the Unix socket in /opt/phd/run, and the server knows it by its system user (peer authentication).
#
#   launchd (as _phd) ─▶ this script ─▶ <Homebrew postgresql@N>/bin/postgres -D <cluster>
#   (N: the major the cluster was made with, 19 for a new one; setup.sh step_postgres chooses it)
#
# >>> WHY a script and not `postgres` in the plist:
#   1. the cluster may be on an external disk (setup.sh --db-disk). Until that disk is mounted, its folder
#      is missing or an EMPTY folder on the Mac's own disk; a server started there would fail, or worse,
#      a later initdb could make a new empty cluster. So it waits for the disk's marker, as the app does
#      (lib/disks.sh, bin/phd-start.sh).
#   2. launchd stops a job with SIGTERM, which is PostgreSQL's "smart" shutdown: it waits until every
#      client has gone, and the app's pool never goes. launchd would then kill it, and the next start
#      would replay the WAL. SIGINT is the "fast" shutdown: clients are cut off and the server stops
#      cleanly. This script turns the one into the other.
# >>> RULE: no `set -x`.
set -euo pipefail
set +x
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
. "$HERE/../lib/common.sh"
# shellcheck source=../lib/disks.sh
. "$HERE/../lib/disks.sh"

ENV_FILE="$PHD_HOME/etc/phd.env"
LOG="$PHD_HOME/logs/postgres.launchd.log"
stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }
PG_BIN="$(read_kv "$ENV_FILE" PHD_PG_BIN)"
PG_DATA="$(read_kv "$ENV_FILE" PHD_PG_DATA)"
[ -n "$PG_BIN" ] && [ -n "$PG_DATA" ] || die "PHD_PG_BIN and PHD_PG_DATA are not in $ENV_FILE — run deploy/macmini/setup.sh --db postgres again"

d="$(read_kv "$ENV_FILE" PHD_DISK_DB)"
if [ -n "$d" ] && ! disk_ready "$d"; then
  printf '%s phd-postgres: waiting for the disk %s: not connected, or its %s/%s is missing\n' "$(stamp)" "$(basename "$d")" "$DISK_DIR_NAME" "$DISK_MARKER" >> "$LOG"
  # (The harness shortens the minute, and only in test mode.)
  if [ "${PHD_MACMINI_TEST:-}" = 1 ]; then sleep "${PHD_TEST_DISK_WAIT:-50}"; else sleep 50; fi
  exit 75
fi
[ -f "$PG_DATA/PG_VERSION" ] || die "no PostgreSQL cluster at $PG_DATA — run deploy/macmini/setup.sh again"
[ -x "$PG_BIN/postgres" ] || die "PostgreSQL is missing at $PG_BIN — run deploy/macmini/setup.sh again (it installs it with Homebrew)"

export PATH="/usr/bin:/bin" LC_ALL=C
cd /
printf '%s phd-postgres: PostgreSQL %s, cluster %s\n' "$(stamp)" "$(cat "$PG_DATA/PG_VERSION")" "$PG_DATA" >> "$LOG"
"$PG_BIN/postgres" -D "$PG_DATA" &
child=$!
trap 'kill -INT "$child" 2>/dev/null || true' TERM INT HUP
status=0
while kill -0 "$child" 2>/dev/null; do
  set +e; wait "$child"; status=$?; set -e
done
printf '%s phd-postgres: the server exited with status %s\n' "$(stamp)" "$status" >> "$LOG"
exit "$status"
