# shellcheck shell=bash
# deploy/macmini/lib/store.sh — where this dashboard keeps its data. For the two scripts that run as the service user:
# bin/phd-store-backup.sh makes the nightly copy, and bin/phd-store-restore.sh puts one back. The settings are those of
# etc/phd.env. launchd (the nightly job) or phdctl passes them.
# >>> RESTRICTION: no secret is read or printed here. Neither store has a password: SQLite is a file, and PostgreSQL knows the
# service user by peer authentication over the socket. A database elsewhere may have one, so neither script touches it:
# bin/phd-start.sh only leaves word that the app uses one (etc/database.env).
# >>> RULE: macOS /bin/bash 3.2 (lib/common.sh).

# shellcheck disable=SC2034  # these are used by the scripts that source this file
DATA="${PHD_DATA_DIR:?PHD_DATA_DIR is not set}"
DEST="${PHD_BACKUP_DIR:?PHD_BACKUP_DIR is not set}"
BACKEND="${PHD_DB_BACKEND:-sqlite}"
SCHEMA="${PHD_PG_SCHEMA:-phd}"
# Either may be a full path on an external disk (lib/disks.sh), or a name under the data folder.
case "${PHD_SQLITE_FILE:-phd-store.sqlite}" in /*) DB="$PHD_SQLITE_FILE" ;; *) DB="$DATA/${PHD_SQLITE_FILE:-phd-store.sqlite}" ;; esac
case "${PHD_OBJECTS_DIR:-objects}" in /*) FILES="$PHD_OBJECTS_DIR" ;; *) FILES="$DATA/${PHD_OBJECTS_DIR:-objects}" ;; esac
OBJ_PARENT="$(dirname "$FILES")"; OBJ="$(basename "$FILES")"
SQLITE3=/usr/bin/sqlite3                   # the one macOS ships
# The Mac harness uses the system sqlite3 for the successful paths; tests may inject a failing tool.
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_SQLITE3:-}" ]; then SQLITE3="$PHD_SQLITE3"; fi
PG_BIN="${PHD_PG_BIN:-}"                    # Homebrew's postgresql@<the cluster's major> (setup.sh writes it to phd.env)
ETC="$(dirname "${BASH_SOURCE[0]}")/../etc"

# Does the app use a PostgreSQL that is not on this Mac?
database_is_elsewhere() { grep -qsx 'PHD_DATABASE_ELSEWHERE=1' "$ETC/database.env"; }
# The two settings that only PostgreSQL needs. Sets SOCK.
need_postgres() {
  [ -n "$PG_BIN" ] || { echo "PHD_PG_BIN is not set" >&2; exit 1; }
  SOCK="${PHD_PG_SOCKET_DIR:?PHD_PG_SOCKET_DIR is not set}"
}
# On an external disk setup.sh made the folder of the files, so a missing one means a missing disk. On the Mac's own disk the
# app makes it with the first file.
files_disk_is_away() { grep -qs '^PHD_DISK_FILES=.' "$ETC/phd.env" && [ ! -d "$FILES" ]; }
