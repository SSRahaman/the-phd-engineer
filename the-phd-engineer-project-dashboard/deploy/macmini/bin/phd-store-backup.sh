#!/bin/bash
# Nightly local backup of the PhD Engineer store on the Mac mini: the SQLite file (online copy, never `cp`
# — the newest writes live in the -wal file), or a `pg_dump -Fc` of the PostgreSQL schema (online,
# consistent, over the socket), plus the object folder. Runs as the service user (launchd UserName), so it
# can read the data and nothing else. Restore steps: deploy/macmini/README.md "Backups and restore".
# >>> RESTRICTION: no secret is read or printed here. Neither store has a password: SQLite is a file, and
# PostgreSQL knows the service user by peer authentication over the socket. A database elsewhere may have one, so this
# script never copies it: phd-start.sh only leaves word that the app uses one (etc/database.env).
set -euo pipefail
umask 077                                   # copies are 0600, like the live file
DATA="${PHD_DATA_DIR:?PHD_DATA_DIR is not set}"
DEST="${PHD_BACKUP_DIR:?PHD_BACKUP_DIR is not set}"
KEEP="${PHD_BACKUP_KEEP:-14}"
# Either may be a full path on an external disk (lib/disks.sh), or a name under the data folder.
case "${PHD_SQLITE_FILE:-phd-store.sqlite}" in /*) DB="$PHD_SQLITE_FILE" ;; *) DB="$DATA/${PHD_SQLITE_FILE:-phd-store.sqlite}" ;; esac
SQLITE3=/usr/bin/sqlite3                   # the one macOS ships
# The Mac harness uses the system sqlite3 for the successful backup path; tests may inject a failing tool.
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_SQLITE3:-}" ]; then SQLITE3="$PHD_SQLITE3"; fi
PG_BIN="${PHD_PG_BIN:-}"                    # Homebrew's postgresql@<the cluster's major> (setup.sh writes it to phd.env)
case "${PHD_OBJECTS_DIR:-objects}" in /*) OBJ_PARENT="$(dirname "$PHD_OBJECTS_DIR")"; OBJ="$(basename "$PHD_OBJECTS_DIR")" ;;
  *) OBJ_PARENT="$DATA"; OBJ="${PHD_OBJECTS_DIR:-objects}" ;; esac
case "$DEST" in *"'"*|*$'\n'*) echo "PHD_BACKUP_DIR must not contain quotes or newlines" >&2; exit 1;; esac
final="$DEST/$(date -u +%Y%m%dT%H%M%SZ)"
# Build into "<stamp>.partial" and rename only when every check passed. A failed night leaves no
# dated folder behind, so it is never counted as "the last backup" and the rotation below can
# never push the last GOOD backups out with failed ones. (Critic fix.)
out="$final.partial"
# >>> On an external disk the folder must already be there: mkdir -p would make it on the Mac's own
# disk while the external one is unplugged. setup.sh made it; only a missing disk lacks it.
[ -d "$DEST" ] || { echo "the backup folder $DEST is not there (is its disk connected?)" >&2; exit 1; }
# The same for the files on an external disk. A copy without them was called a backup, or "nothing to back up", and each such
# night pushed one out that has them (#card1919). On the Mac's own disk the app makes the folder with the first file.
if grep -qs '^PHD_DISK_FILES=.' "$(dirname "$0")/../etc/phd.env" && [ ! -d "$OBJ_PARENT/$OBJ" ]; then
  echo "the files folder $OBJ_PARENT/$OBJ is not there (is its disk connected?)" >&2; exit 1
fi
# left over by a run that was killed (older than 12 h, so a run going on right now is left alone)
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z.partial' -mmin +720 -exec rm -rf -- {} +
case "${PHD_DB_BACKEND:-sqlite}" in
  sqlite)
    [ -f "$DB" ] || { echo "no store at $DB" >&2; exit 1; }
    mkdir "$out"; trap 'rm -rf -- "$out"' EXIT   # only a folder THIS run made is cleaned up
    "$SQLITE3" "$DB" ".backup '$out/phd-store.sqlite'"
    check="$("$SQLITE3" "$out/phd-store.sqlite" 'PRAGMA integrity_check')"
    [ "$check" = "ok" ] || { echo "backup failed integrity_check: $check" >&2; exit 1; } ;;
  postgres)
    if grep -qsx 'PHD_DATABASE_ELSEWHERE=1' "$(dirname "$0")/../etc/database.env"; then
      # >>> WHY the Mac's own PostgreSQL is not copied either: the app does not use it. Old data would lie in every kept
      #     folder under the name of a backup, and one day somebody would restore it (#card1919).
      echo "The database is NOT in this copy: the dashboard uses another one than this Mac's own. Make backups of it where it runs."
      [ -d "$OBJ_PARENT/$OBJ" ] || { echo "There are no files on this Mac either, so there is nothing to back up here."; exit 0; }
      mkdir "$out"; trap 'rm -rf -- "$out"' EXIT
    else
      [ -n "$PG_BIN" ] || { echo "PHD_PG_BIN is not set" >&2; exit 1; }
      SOCK="${PHD_PG_SOCKET_DIR:?PHD_PG_SOCKET_DIR is not set}"
      mkdir "$out"; trap 'rm -rf -- "$out"' EXIT   # only a folder THIS run made is cleaned up
      # One snapshot of the whole schema, taken while the app runs (pg_dump reads in one transaction).
      "$PG_BIN/pg_dump" -h "$SOCK" -d phd -n "${PHD_PG_SCHEMA:-phd}" -Fc -f "$out/phd.dump"
      # Read the archive back: a dump that pg_restore cannot list would restore nothing.
      toc="$("$PG_BIN/pg_restore" -l "$out/phd.dump")" || { echo "the pg_dump archive is unreadable (pg_restore -l failed)" >&2; exit 1; }
      case "$toc" in *"TABLE DATA ${PHD_PG_SCHEMA:-phd} r_projects "*) ;; *) echo "the pg_dump archive holds no projects table: not a backup of the dashboard's schema" >&2; exit 1;; esac
    fi ;;
  *) echo "store backup: PHD_DB_BACKEND=${PHD_DB_BACKEND} is not kept on this Mac; nothing to back up here"; exit 0 ;;
esac
if [ -d "$OBJ_PARENT/$OBJ" ]; then
  # What a restore put aside or left half done (src/lib/backup/target.ts) would double every copy.
  # >>> RULE: with ^ and the folder's name, so only at the top. A person's own file may be called replaced-….
  tar -C "$OBJ_PARENT" --exclude '.tmp-*' --exclude "^$OBJ/replaced-*Z" --exclude "^$OBJ/restoring-*Z" -czf "$out/objects.tar.gz" "$OBJ"
fi
( cd "$out" && shasum -a 256 ./* > SHA256SUMS )
mv -- "$out" "$final"
trap - EXIT
out="$final"
# keep the newest $KEEP backups (BSD-safe: no `head -n -N`)
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort -r | tail -n +"$((KEEP + 1))" |
  while IFS= read -r old; do rm -rf -- "$old"; done
echo "backup ok: $out"
