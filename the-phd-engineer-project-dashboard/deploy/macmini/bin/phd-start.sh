#!/bin/bash
# The PhD Engineer app, started by launchd (com.phdengineer.app). Runs as ROOT for one reason: to read
# the secrets, which only root can. It then starts Node as the service user, never as root.
#
#   launchd ─▶ this script (root) ─▶ sudo -u _phd ─▶ node --require ./server/bodyGuard.cjs server.js
#                     └─ appends Node's output to /opt/phd/logs/app.log, one line at a time
#
# `phd-start.sh restore ARGS…` starts scripts/backup-restore.mjs in the server's place, with the same settings and
# secrets and as the same user, and its output goes to the caller (#card1353). setup.sh --restore-from stops the app
# before it and starts it afterwards. A passphrase comes on its standard input, never among ARGS.
#
# >>> WHY not UserName in the plist: a job launchd starts as _phd could not read a root-only secret.
#     The secrets stay in a root-only store (System keychain, or a root 0600 file) and exist in
#     clear only in the environment of the Node process.
# >>> WHY the body guard is REQUIRED: it bounds request-body memory (server/README.md) and it is the
#     only code that knows a connection's TCP peer, which src/lib/auth/clientAddress.ts needs before it may
#     trust PHD_CLIENT_IP_HEADER. Without it the app would count every visitor as 127.0.0.1.
# >>> WHY the output goes through this script and not straight to StandardOutPath: launchd opens
#     that file once, so after newsyslog rotates it Node would keep writing to the rotated file.
#     Here each line reopens app.log, so rotation needs no signal and no restart.
# >>> RULE: no `set -x`, ever: it would print the secrets as they are exported.
set -euo pipefail
set +x
umask 077

RESTORE=""; if [ "${1:-}" = restore ]; then RESTORE=1; shift; fi

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
. "$HERE/../lib/common.sh"
# shellcheck source=../lib/secrets.sh
. "$HERE/../lib/secrets.sh"
# shellcheck source=../lib/disks.sh
. "$HERE/../lib/disks.sh"

[ "$(id -u)" = 0 ] || die "phd-start.sh runs as root (launchd starts it); it drops to $SERVICE_USER itself"
ENV_FILE="$PHD_HOME/etc/phd.env"
[ "$(file_meta "$ENV_FILE")" = "root:$(id -gn root):644" ] || die "$ENV_FILE must be root-owned, mode 644"

# The environment Node gets: nothing inherited, only the allow-listed settings and the secrets.
# >>> RULE: this list is the contract with the app. test/macmini.test.ts checks that every key here is
# read somewhere in src/ (a key nobody reads is a typo that would silently do nothing).
APP_KEYS="PHD_MODE PHD_PLATFORM PHD_PUBLIC_URL HOSTNAME PORT KEEP_ALIVE_TIMEOUT NODE_ENV NEXT_TELEMETRY_DISABLED
PHD_DB_BACKEND PHD_SQLITE_FILE PHD_PG_SCHEMA PHD_OBJECTS_BACKEND PHD_OBJECTS_DIR PHD_DATA_DIR PHD_DISK_DURABLE PHD_BACKUP_DIR
PHD_GCS_BUCKET PHD_S3_ENDPOINT PHD_S3_BUCKET PHD_S3_PREFIX PHD_S3_REGION PHD_S3_ADDRESSING
PHD_CLIENT_IP_HEADER PHD_ALLOWED_EMAILS GOOGLE_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_ID PHD_APP_NAME TZ"
REQUIRED_SECRETS="PHD_SECRET PHD_SETUP_CODE PHD_CRON_SECRET"
OPTIONAL_SECRETS="GOOGLE_OAUTH_CLIENT_SECRET GITHUB_OAUTH_CLIENT_SECRET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY PHD_DATABASE_URL"

# Start from an empty environment (launchd's is small, but a hand-run must not leak the admin's).
for v in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do
  case "$v" in PATH|HOME|ROOT|PHD_HOME|PHD_MACMINI_ROOT|PHD_MACMINI_TEST|PHD_MACMINI_STUBS|PHD_SERVICE_USER|PHD_PROXY_USER) ;; *) unset "$v" 2>/dev/null || true;; esac
done
export PATH="/usr/bin:/bin:/usr/sbin:/sbin" HOME=/var/empty LANG=en_US.UTF-8
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_MACMINI_STUBS:-}" ]; then PATH="$PHD_MACMINI_STUBS:$PATH"; fi

for k in $APP_KEYS; do
  v="$(read_kv "$ENV_FILE" "$k")"
  [ -n "$v" ] && export "$k=$v"
done
# The Google client library reads ADC. Only the fixed path crosses the process boundary.
if [ "${PHD_OBJECTS_BACKEND:-}" = gcs ]; then
  export GOOGLE_APPLICATION_CREDENTIALS="$PHD_HOME/etc/gcs-adc.json"
  [ ! -L "$GOOGLE_APPLICATION_CREDENTIALS" ] && [ "$(file_meta "$GOOGLE_APPLICATION_CREDENTIALS")" = "root:$SERVICE_GROUP:640" ] \
    || die "Google credentials must be a private root:$SERVICE_GROUP file (mode 640)"
fi
# >>> RULE: the server listens on loopback only. The client-address rule in src/lib/auth/clientAddress.ts
# trusts a proxy header only from a loopback peer; a server reachable from the network would hand
# that trust to anyone who can reach the port.
case "${HOSTNAME:-}" in 127.0.0.1|::1) ;; *) die "HOSTNAME in $ENV_FILE must be 127.0.0.1 (it is '${HOSTNAME:-unset}')";; esac
[ "${PHD_MODE:-}" = hosted ] || die "PHD_MODE must be hosted on this machine (sign-in required, secrets required)"

# >>> RULE: an external disk that holds the database, the files or the backups must be there before
# Node starts, or the app would begin an EMPTY store where the disk should be (lib/disks.sh). Waiting
# is the safe answer: exit, and launchd (KeepAlive) starts this script again; once the disk is
# mounted the app starts by itself. The sleep keeps that to one log line a minute.
for k in PHD_DISK_DB PHD_DISK_FILES PHD_DISK_BACKUPS; do
  d="$(read_kv "$ENV_FILE" "$k")"
  [ -z "$d" ] || disk_ready "$d" && continue
  [ -z "$RESTORE" ] || die "the disk $(basename "$d") is not connected. Connect it and run the command again"
  printf '%s phd-start: waiting for the disk %s (%s): not connected, or its %s/%s is missing\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$d")" "$k" "$DISK_DIR_NAME" "$DISK_MARKER" >> "$PHD_HOME/logs/app.log"
  sleep 50
  exit 75
done

for k in $REQUIRED_SECRETS; do
  v="$(secret_get "$k")" || true
  [ -n "$v" ] || die "secret $k is missing from the $(secret_store) store — run deploy/macmini/setup.sh again"
  export "$k=$v"
done
for k in $OPTIONAL_SECRETS; do
  v="$(secret_get "$k" 2>/dev/null)" || true
  [ -n "$v" ] && export "$k=$v"
done
v=""
# PHD_DATABASE_URL is needed only with PostgreSQL; there, without it the app could not reach its data.
[ "${PHD_DB_BACKEND:-}" != postgres ] || [ -n "${PHD_DATABASE_URL:-}" ] || die "secret PHD_DATABASE_URL is missing from the $(secret_store) store — run deploy/macmini/setup.sh again"

# >>> WHY a note of its own: the nightly copy (phd-store-backup.sh) runs as the service user and never sees the address,
#     which may hold a password. While the app used a database elsewhere, it went on copying the Mac's own, unused one, and
#     Settings → Cloud called that a working backup (#card1919). So both are told, without the address.
# >>> RULE: written here and nowhere else. It speaks of the app that starts now, not of an address that was stored and is not in use
#     yet. setup.sh wrote the first note itself, from the stored address, where an older kit had left none. No start followed when
#     the build failed or nothing was new, and from then on each night left out the database that the app still used (#card2012).
#     Who has to know what the NEXT start opens asks for the stored address: `phdctl database-elsewhere`.
# >>> RULE: a note that cannot be written never keeps the app from starting. But then an old one that says something else goes:
#     without a note the Mac's own database is copied in any case. The draft lies beside it, in the folder that only root writes, and
#     not in /tmp.
if [ "${PHD_DB_BACKEND:-}" = postgres ] && [ -z "$RESTORE" ]; then
  own_database "$PHD_DATABASE_URL" || export PHD_DATABASE_ELSEWHERE=1
  DATABASE_NOTE="$PHD_HOME/etc/database.env"; says="PHD_DATABASE_ELSEWHERE=${PHD_DATABASE_ELSEWHERE:-}"
  ( TMPDIR="$PHD_HOME/etc"; printf '%s\n' "$says" | install_content "$DATABASE_NOTE" root "$(id -gn root)" 644 ) > /dev/null || true
  grep -qsx "$says" "$DATABASE_NOTE" || rm -f "$DATABASE_NOTE" || true
fi

NODE="$PHD_HOME/runtime/node/bin/node"
APP="$PHD_HOME/current"
LOG="$PHD_HOME/logs/app.log"
[ -x "$NODE" ] || die "Node is missing at $NODE — run deploy/macmini/setup.sh again"
[ -f "$APP/server.js" ] && [ -f "$APP/server/bodyGuard.cjs" ] || die "no release at $APP — run deploy/macmini/setup.sh update"
if [ -n "$RESTORE" ]; then
  # The sources stand in the release beside the server and use its packages (setup.sh step_build).
  cd "$APP/restore" 2>/dev/null || die "this release cannot load a backup — run deploy/macmini/setup.sh update"
  exec sudo -n -E -H -u "$SERVICE_USER" -- /bin/sh -c 'umask 077; exec "$@"' phd-restore \
    "$NODE" --no-warnings --import ./test/resolve-ts.mjs scripts/backup-restore.mjs "$@"
fi
cd "$APP"


printf '%s phd-start: release %s, node %s, listening on %s:%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$(cd "$APP" && pwd -P)")" "$("$NODE" --version)" "$HOSTNAME" "$PORT" >> "$LOG"

# -E keeps the environment built above (root may), -H sets HOME to the service user's, -n never prompts.
# >>> WHY the `sh -c 'umask 077; exec …'` step: sudo (and PAM) may hand the child umask 022, and the
#     database and uploaded files must be readable by the service user only. `exec` keeps one process,
#     so launchd's SIGTERM (relayed by sudo) reaches Node itself.
# shellcheck disable=SC2024  # the redirect is meant to be root's: only root writes app.log
sudo -n -E -H -u "$SERVICE_USER" -- /bin/sh -c 'umask 077; exec "$@"' phd-node \
  "$NODE" --require ./server/bodyGuard.cjs server.js > >(append_lines "$LOG") 2>&1 &
child=$!
for k in $REQUIRED_SECRETS $OPTIONAL_SECRETS; do unset "$k"; done   # this root shell no longer needs them

# launchd stops a job with SIGTERM to THIS process; pass it on, then wait for Node to finish.
trap 'kill -TERM "$child" 2>/dev/null || true' TERM INT HUP
status=0
while kill -0 "$child" 2>/dev/null; do
  set +e; wait "$child"; status=$?; set -e
done
printf '%s phd-start: node exited with status %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$status" >> "$LOG"
exit "$status"
