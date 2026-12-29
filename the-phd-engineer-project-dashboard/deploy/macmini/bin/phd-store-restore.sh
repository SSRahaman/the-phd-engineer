#!/bin/bash
# Puts a copy that bin/phd-store-backup.sh made, or what an earlier restore put aside, in the place of the dashboard's
# data. People run `sudo /opt/phd/bin/phdctl restore`. It runs this as the service user, stops the app before `switch` and
# starts it afterwards.
#
#   phd-store-restore.sh list            the copies, and what was put aside
#   phd-store-restore.sh holds FROM      what can be loaded from it: "database", "files" or both. Else a sentence, exit 1
#   phd-store-restore.sh prepare FROM T  checks it and builds the new data beside the old. The app may still run
#   phd-store-restore.sh switch FROM T   puts it in its place. The app must be stopped. 1: all is as before. 3: it is not
#   phd-store-restore.sh discard         takes away what `prepare` built
#   phd-store-restore.sh forget FROM     deletes for good what was put aside
#
# FROM is the folder of a copy, or a name replaced-<time>. T is the time of this restore: the old data is kept as replaced-T.
#
# >>> WHY a script, and not steps in the README: a pasted block goes on after a line that failed. The copy could not be read,
#     the next lines moved the live data away all the same, and the app started with an EMPTY database, which SQLite's own
#     check calls "ok" (#card2003, #card2007).
# >>> RULE: the new data is built BESIDE the old, which stays in use until `switch`. There the database is the last step, and a
#     single one. What fails before it puts the files back, so the dashboard has all of the old data or all of the new.
# >>> RULE: nothing that was there is deleted. The names are those of the app's own restore (src/lib/backup/target.ts), so
#     this one also goes back to what that one put aside.
# >>> RULE: never as root. It writes only into folders of the service user (setup.sh step_folders).
set -euo pipefail
umask 077
shopt -s nullglob dotglob
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
. "$HERE/../lib/common.sh"
# shellcheck source=../lib/store.sh
. "$HERE/../lib/store.sh"
LIST="The list: sudo /opt/phd/bin/phdctl restore"
TIME='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z'
stop() { printf '%s\n' "$*" >&2; exit 1; }

cmd="${1:-list}"; FROM="${2:-}"; T="${3:-}"
ASIDE=""                                   # the time in replaced-<time>, when FROM is one
# shellcheck disable=SC2254  # patterns on purpose, here and below
case "$FROM" in replaced-$TIME) ASIDE="${FROM#replaced-}" ;; esac
# shellcheck disable=SC2254
case "$cmd:$T" in prepare:$TIME|switch:$TIME) [ "$T" != "$ASIDE" ] || stop "The time of this restore must be a new one." ;;
  prepare:*|switch:*) stop "phd-store-restore.sh $cmd needs the time of this restore." ;; esac
DB_DIR="$(dirname "$DB")"; DB_NAME="$(basename "$DB")"
# >>> Not restoring-<time>: files can wait there that belong to a downloaded backup, for the next run of `setup.sh --restore-from`.
NEW_DB="$DB.restoring"; NEW_FILES="$FILES/restoring-copy-$T"
if [ -n "$ASIDE" ]; then NEW_DB="$DB_DIR/$FROM/$DB_NAME"; NEW_FILES="$FILES/$FROM"; fi
KEPT="$FILES/replaced-$T"

# ── PostgreSQL ──
if [ "$BACKEND" = postgres ] && database_is_elsewhere; then BACKEND=elsewhere; fi   # the app does not use this Mac's own
sql() { "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCK" -d phd "$@"; }
# For a day after a restore nobody's visit to Files deletes anything, and the app counts that day from this note (housekeepingIfDue
# in src/lib/files.ts). >>> WHY here, and not only with phdctl's self-check at the end: an open page asks again as soon as the app
# answers. And a copy from the day of an earlier restore brings a note along that no clean-up followed, which the self-check leaves
# as it is (#card2088).
restored_now() { # what stands before the name of the table
  printf "INSERT INTO %sdocs (coll, id, data) VALUES ('settings', 'housekeeping-scheduled', '{\"at\":\"%s\"}') ON CONFLICT (coll, id) DO UPDATE SET data = excluded.data;" "$1" "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
}
# What the app's restore calls a schema that it put aside (test/macRestore.test.ts: each goes back to what the other put aside).
kept_schema() { printf '%s_replaced_%s' "$(printf '%s' "$SCHEMA" | cut -c1-15)" "$(printf '%s' "$1" | tr 'TZ' 'tz')"; }
schema_is_there() { [ "$(sql -Atc "SELECT 1 FROM pg_namespace WHERE nspname = '$1'")" = 1 ]; }

# ── what there is ──
aside_database() { # time → 0 when a restore put a database aside then
  # >>> Not a second name of the file in use, which a restore leaves when the power goes at the wrong moment: SQLite damages a
  #     file that is open under two names.
  case "$BACKEND" in sqlite) [ -f "$DB_DIR/replaced-$1/$DB_NAME" ] && [ ! "$DB_DIR/replaced-$1/$DB_NAME" -ef "$DB" ] ;; postgres) schema_is_there "$(kept_schema "$1")" ;; *) return 1 ;; esac
}
aside_files() { [ -d "$FILES/replaced-$1" ]; }
aside_times() { # the newest first
  {
    [ "$BACKEND" != sqlite ] || find "$DB_DIR" -mindepth 1 -maxdepth 1 -type d -name "replaced-$TIME"
    [ "$BACKEND" != postgres ] || sql -Atc "SELECT nspname FROM pg_namespace WHERE nspname LIKE '$(kept_schema '%')'"
    [ ! -d "$FILES" ] || find "$FILES" -mindepth 1 -maxdepth 1 -type d -name "replaced-$TIME"
  } | sed 's/.*replaced[-_]//' | tr 'tz' 'TZ' | sort -ru
}
in_words() { case "$1" in "database files") printf 'database and files' ;; *) printf '%s' "$1" ;; esac; }

holds() {
  local what=""
  if [ -n "$ASIDE" ]; then
    if aside_database "$ASIDE"; then what="database"; fi
    if aside_files "$ASIDE"; then what="$what files"; fi
    [ -n "$what" ] || stop "Nothing was put aside as $FROM. $LIST"
    printf '%s\n' "${what# }"; return 0
  fi
  [ -f "$FROM/SHA256SUMS" ] || stop "This is no finished copy: its list SHA256SUMS is missing. $LIST"
  if [ "$BACKEND" = sqlite ]; then
    [ ! -e "$FROM/phd.dump" ] || stop "This copy holds a PostgreSQL database, and this dashboard keeps its data in SQLite. It cannot be loaded here."
    [ ! -f "$FROM/phd-store.sqlite" ] || what="database"
  else
    [ ! -e "$FROM/phd-store.sqlite" ] || stop "This copy holds a SQLite database, and this dashboard keeps its data in PostgreSQL. It cannot be loaded here."
    [ "$BACKEND" != postgres ] || [ ! -f "$FROM/phd.dump" ] || what="database"
  fi
  # In a bucket nothing can be put in its place from here.
  if [ -f "$FROM/objects.tar.gz" ] && [ "${PHD_OBJECTS_BACKEND:-fs}" = fs ]; then what="$what files"; fi
  [ -n "$what" ] || stop "This copy holds nothing that this dashboard keeps on this Mac."
  printf '%s\n' "${what# }"
}

list() {
  local p t what found=""
  echo "Copies in $DEST, the newest first:"
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    found=1; what=""
    if [ -f "$p/phd-store.sqlite" ] || [ -f "$p/phd.dump" ]; then what="database"; fi
    if [ -f "$p/objects.tar.gz" ]; then what="$what files"; fi
    printf '  %s   %s   %s, %s\n' "${p##*/}" "$(local_time "${p##*/}")" "$(in_words "${what# }")" "$(du -sh "$p" | awk '{print $1}')"
  done <<<"$(find "$DEST" -mindepth 1 -maxdepth 1 -type d -name "$TIME" | sort -r)"
  [ -n "$found" ] || echo "  none"
  found=""
  while IFS= read -r t; do
    [ -n "$t" ] || continue
    what=""
    if aside_database "$t"; then what="database"; fi
    if aside_files "$t"; then what="$what files"; fi
    [ -n "$what" ] || continue
    [ -n "$found" ] || echo "What an earlier restore put aside:"
    found=1
    printf '  replaced-%s   %s   %s\n' "$t" "$(local_time "$t")" "$(in_words "${what# }")"
  done <<<"$(aside_times)"
}

# ── beside the old data ──
discard() {
  rm -f "$DB.restoring" "$DB.restoring-wal" "$DB.restoring-shm" "$DB.restoring-journal"
  [ ! -d "$FILES" ] || find "$FILES" -mindepth 1 -maxdepth 1 -type d -name "restoring-copy-$TIME" -exec rm -rf -- {} +
}
# Is every file in it the one that was saved? >>> Only what can be loaded: the final backup of a removal also lists two
# settings files (setup.sh final_backup), and phdctl does not bring those along.
is_whole() {
  local f sums
  sums="$(grep -E '^[0-9a-f]{64}  \./(phd-store\.sqlite|phd\.dump|objects\.tar\.gz)$' "$FROM/SHA256SUMS")" || return 1
  for f in phd-store.sqlite phd.dump objects.tar.gz; do
    [ ! -e "$FROM/$f" ] || case "$sums" in *"  ./$f"*) ;; *) return 1 ;; esac
  done
  ( cd "$FROM" && printf '%s\n' "$sums" | shasum -a 256 -c - >/dev/null 2>&1 )
}
# Does this file hold a dashboard? >>> WHY not only SQLite's own check: a new and empty file passes that one.
is_database() {
  [ "$("$SQLITE3" "$1" 'PRAGMA integrity_check' 2>/dev/null)" = ok ] \
    && [ "$("$SQLITE3" "$1" "SELECT count(*) FROM sqlite_master WHERE name = 'r_projects'" 2>/dev/null)" = 1 ]
}
# Everything into the one file. Not when it is damaged, or when somebody else has it open: then its -wal stays.
# >>> The -shm goes by hand: the sqlite3 of a Mac leaves it there. It is made anew from the -wal, so it is never worth keeping.
into_one_file() { "$SQLITE3" "$1" 'PRAGMA journal_mode = DELETE' >/dev/null 2>&1 || true; [ -e "$1-wal" ] || rm -f "$1-shm"; }
prepare() {
  local what p; what="$(holds)"
  if [ -z "$ASIDE" ]; then
    discard
    is_whole || stop "This copy is damaged: a file in it is not the one that was saved (its list SHA256SUMS says so). Take another copy."
  fi
  case "$what:$BACKEND" in
    database*:sqlite)
      [ -n "$ASIDE" ] || cp -c "$FROM/phd-store.sqlite" "$NEW_DB" 2>/dev/null || cp "$FROM/phd-store.sqlite" "$NEW_DB" || stop "The database could not be copied. Is there enough free space?"
      # What was put aside by hand can still have its newest writes beside it.
      chmod 600 "$NEW_DB"; into_one_file "$NEW_DB"
      [ ! -e "$NEW_DB-wal" ] && is_database "$NEW_DB" || stop "The database in it cannot be read. Take another copy."
      "$SQLITE3" "$NEW_DB" "$(restored_now "")" >/dev/null 2>&1 || true ;;
    database*:postgres)
      # The same look at it as after the nightly pg_dump.
      [ -n "$ASIDE" ] || "$PG_BIN/pg_restore" -l "$FROM/phd.dump" 2>/dev/null | grep -c " TABLE DATA $SCHEMA r_projects " >/dev/null || stop "The database in it cannot be read. Take another copy." ;;
  esac
  [[ $what = *files* ]] || return 0
  if [ -z "$ASIDE" ]; then
    mkdir -p "$NEW_FILES" && tar -C "$NEW_FILES" --strip-components 1 -xzf "$FROM/objects.tar.gz" || stop "The files could not be unpacked. Is there enough free space?"
  fi
  # Who moves a folder must be allowed to write into it. Better found out now, while nothing has moved.
  for p in "$FILES"/* "$NEW_FILES"/*; do
    [ ! -d "$p" ] || [ -w "$p" ] || stop "The folder $p does not belong to the dashboard's user, so it cannot be put aside. Run bash deploy/macmini/setup.sh again, which puts that right. Then repeat this."
  done
}

# ── the change itself. Each returns 1 when it did not work ──
move_all() { # from to. What was put aside and what is being built stay where they are
  local p
  for p in "$1"/*; do
    case "${p##*/}" in replaced-*Z|restoring-*Z) continue ;; esac
    mv "$p" "$2/" || return 1
  done
}
OLD_LEFT=""
switch_files() { move_all "$FILES" "$KEPT" && OLD_LEFT=1 && move_all "$NEW_FILES" "$FILES"; }
# >>> Only when every old file had left are the ones in the folder the new ones.
unswitch_files() { { [ -z "$OLD_LEFT" ] || move_all "$FILES" "$NEW_FILES"; } && move_all "$KEPT" "$FILES" && rmdir "$KEPT"; }
switch_sqlite() {
  local kept="$DB_DIR/replaced-$T" end
  if [ -e "$DB" ]; then
    into_one_file "$DB"
    mkdir "$kept" || return 1
    # A second name for the old file, not a move: until the rename below, the dashboard has its old data.
    for end in "" -wal -journal; do
      [ ! -e "$DB$end" ] || ln "$DB$end" "$kept/$DB_NAME$end" 2>/dev/null || cp "$DB$end" "$kept/$DB_NAME$end" || { rm -rf -- "$kept"; return 1; }
    done
  fi
  # >>> RULE: before the rename, never after it: SQLite would play the old writes into the new file.
  rm -f "$DB-wal" "$DB-shm" "$DB-journal" && mv -f "$NEW_DB" "$DB" && return 0
  for end in -wal -journal; do [ ! -e "$kept/$DB_NAME$end" ] || mv -f "$kept/$DB_NAME$end" "$DB$end"; done
  rm -rf -- "$kept"; return 1
}
switch_postgres() {
  # >>> RULE: one transaction, so the old schema has its name back when anything fails. COMMIT is sent only after pg_restore has
  #     ended well: it can break off in the middle, and to psql the end of its input looks like the end of the work.
  {
    printf "BEGIN;\nSET LOCAL lock_timeout = '30s';\n"
    if schema_is_there "$SCHEMA"; then printf 'ALTER SCHEMA "%s" RENAME TO "%s";\n' "$SCHEMA" "$(kept_schema "$T")"; fi
    if [ -n "$ASIDE" ]; then printf 'ALTER SCHEMA "%s" RENAME TO "%s";\n' "$(kept_schema "$ASIDE")" "$SCHEMA"
    else "$PG_BIN/pg_restore" -f - "$FROM/phd.dump"; fi \
      && printf '\nDO $note$ BEGIN %s EXCEPTION WHEN OTHERS THEN NULL; END $note$;\nSELECT count(*) FROM "%s".r_projects;\nCOMMIT;\n' "$(restored_now "\"$SCHEMA\".")" "$SCHEMA"
  } | sql -f - >/dev/null
}
switch() {
  local what; what="$(holds)"
  [[ $what != *files* ]] || mkdir "$KEPT"
  [[ $what != *files* ]] || switch_files || { unswitch_files || exit 3; exit 1; }
  [[ $what != database* ]] || "switch_$BACKEND" || { [[ $what != *files* ]] || unswitch_files || exit 3; exit 1; }
  # It is done. What is empty now is not worth keeping.
  rmdir "$NEW_FILES" "$KEPT" 2>/dev/null || true
  [ -z "$ASIDE" ] || rmdir "$DB_DIR/$FROM" 2>/dev/null || true
}

if [ "$cmd" != discard ]; then
  ! files_disk_is_away && [ -d "$DB_DIR" ] && { [ "$cmd" != list ] || [ -d "$DEST" ]; } || stop "A folder of the dashboard is not there. Is its disk connected? Look with: sudo /opt/phd/bin/phdctl status"
  [ "$BACKEND" != postgres ] || { need_postgres; sql -c 'SELECT 1' >/dev/null 2>&1; } || stop "PostgreSQL does not answer. Look with: sudo /opt/phd/bin/phdctl logs postgres"
fi
case "$cmd" in
  list|holds|prepare|switch|discard) "$cmd" ;;
  forget)
    [ -n "$ASIDE" ] || stop "Only what a restore put aside is deleted here, by its name replaced-<time>. $LIST"
    holds >/dev/null
    [ "$BACKEND" != postgres ] || sql -c 'SET client_min_messages = warning' -c "DROP SCHEMA IF EXISTS \"$(kept_schema "$ASIDE")\" CASCADE"
    rm -rf -- "$FILES/$FROM"
    # Only the names that a restore puts there. Somebody may have laid something of their own beside them.
    if [ "$BACKEND" = sqlite ] && [ -d "$DB_DIR/$FROM" ]; then
      rm -f -- "$NEW_DB" "$NEW_DB-wal" "$NEW_DB-shm" "$NEW_DB-journal"
      rmdir "$DB_DIR/$FROM" 2>/dev/null || echo "Something else lies in $DB_DIR/$FROM. No restore put it there, so it stays."
    fi ;;
  *) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
