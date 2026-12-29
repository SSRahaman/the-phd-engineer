#!/bin/bash
# Nightly local backup of the PhD Engineer store on the Mac mini: the SQLite file (online copy, never `cp`
# — the newest writes live in the -wal file), or a `pg_dump -Fc` of the PostgreSQL schema (online,
# consistent, over the socket), plus the object folder. Runs as the service user (launchd UserName), so it
# can read the data and nothing else. bin/phd-store-restore.sh puts such a copy back (`phdctl restore`).
# `phd-store-backup.sh own`: with this Mac's own PostgreSQL also while the app uses one elsewhere (`phdctl backup-now` knows when).
set -euo pipefail
umask 077                                   # copies are 0600, like the live file
# shellcheck source=../lib/store.sh
. "$(dirname "${BASH_SOURCE[0]}")/../lib/store.sh"
KEEP="${PHD_BACKUP_KEEP:-14}"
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
# night pushed one out that has them (#card1919).
! files_disk_is_away || { echo "the files folder $FILES is not there (is its disk connected?)" >&2; exit 1; }
# left over by a run that was killed (older than 12 h, so a run going on right now is left alone)
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z.partial' -mmin +720 -exec rm -rf -- {} +
case "$BACKEND" in
  sqlite)
    [ -f "$DB" ] || { echo "no store at $DB" >&2; exit 1; }
    mkdir "$out"; trap 'rm -rf -- "$out"' EXIT   # only a folder THIS run made is cleaned up
    "$SQLITE3" "$DB" ".backup '$out/phd-store.sqlite'"
    check="$("$SQLITE3" "$out/phd-store.sqlite" 'PRAGMA integrity_check')"
    [ "$check" = "ok" ] || { echo "backup failed integrity_check: $check" >&2; exit 1; } ;;
  postgres)
    if database_is_elsewhere && [ "${1:-}" != own ]; then
      # >>> WHY the Mac's own PostgreSQL is not copied either: the app does not use it. Old data would lie in every kept
      #     folder under the name of a backup, and one day somebody would restore it (#card1919).
      echo "The database is NOT in this copy: the dashboard uses another one than this Mac's own. Make backups of it where it runs."
      [ -d "$FILES" ] || { echo "There are no files on this Mac either, so there is nothing to back up here."; exit 0; }
      mkdir "$out"; trap 'rm -rf -- "$out"' EXIT
    else
      need_postgres
      mkdir "$out"; trap 'rm -rf -- "$out"' EXIT   # only a folder THIS run made is cleaned up
      # One snapshot of the whole schema, taken while the app runs (pg_dump reads in one transaction).
      "$PG_BIN/pg_dump" -h "$SOCK" -d phd -n "$SCHEMA" -Fc -f "$out/phd.dump"
      # Read the archive back: a dump that pg_restore cannot list would restore nothing.
      toc="$("$PG_BIN/pg_restore" -l "$out/phd.dump")" || { echo "the pg_dump archive is unreadable (pg_restore -l failed)" >&2; exit 1; }
      case "$toc" in *"TABLE DATA $SCHEMA r_projects "*) ;; *) echo "the pg_dump archive holds no projects table: not a backup of the dashboard's schema" >&2; exit 1;; esac
    fi ;;
  *) echo "store backup: PHD_DB_BACKEND=$BACKEND is not kept on this Mac; nothing to back up here"; exit 0 ;;
esac
if [ -d "$FILES" ]; then
  # What a restore put aside or left half done (src/lib/backup/target.ts) would double every copy.
  # >>> RULE: with ^ and the folder's name, so only at the top. A person's own file may be called replaced-….
  # And no file that the app is still writing (`UNFINISHED` in src/lib/store/fsObjects.ts). >>> WHY it matters: such a name goes
  # away at the end of the upload, and tar fails when a file goes away while it reads, so the night had no copy at all.
  h='[0-9a-f]'; h="$h$h$h$h$h$h$h$h$h$h$h$h"
  tar -C "$OBJ_PARENT" --exclude "*.$h.part" --exclude "*.$h.gone" --exclude "^$OBJ/replaced-*Z" --exclude "^$OBJ/restoring-*Z" -czf "$out/objects.tar.gz" "$OBJ"
fi
( cd "$out" && shasum -a 256 ./* > SHA256SUMS )
mv -- "$out" "$final"
trap - EXIT
out="$final"
# keep the newest $KEEP backups (BSD-safe: no `head -n -N`)
find "$DEST" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort -r | tail -n +"$((KEEP + 1))" |
  while IFS= read -r old; do rm -rf -- "$old"; done
echo "backup ok: $out"
