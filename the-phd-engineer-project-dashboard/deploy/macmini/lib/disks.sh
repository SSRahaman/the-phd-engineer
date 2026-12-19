# shellcheck shell=bash
# deploy/macmini/lib/disks.sh — keeping the database, the files or the nightly copies on an external
# disk (the owner's ask of 19 Dec 2026: "database on main systems and all uploaded and created object
# file on external ssd and vise versa user can choose").
#
# Each of the three may live on this Mac (/opt/phd/...) or on a disk mounted under /Volumes. On a
# disk, everything goes in one folder, <disk>/PhDEngineer/, which holds a marker file:
#
#   <disk>/PhDEngineer/.phd-engineer     root 644   "this disk holds PhD Engineer data"
#   <disk>/PhDEngineer/data/             _phd 700   the SQLite file, when the database is here
#   <disk>/PhDEngineer/pgdata/           _phd 700   the PostgreSQL cluster instead, with --db postgres
#                                                   (bin/phd-postgres.sh waits for the disk, as the app does)
#   <disk>/PhDEngineer/objects/          _phd 700   uploaded and created files, when they are here
#   <disk>/PhDEngineer/backups/          _phd 700   the nightly copies, when they are here
#
# >>> RULE: nothing starts until every disk it needs is really there. An external disk can be
# unplugged, or not yet mounted after a restart (macOS mounts external disks at login unless told
# otherwise — Apple's forums, read 19 Dec 2026). Then /Volumes/<name> is missing or is an empty
# folder on the Mac's own disk, and a program that went ahead would start an EMPTY database there
# and the owner would see their work "gone". So a disk counts as ready only when the marker file
# is there AND the folder is on another device than /opt/phd.
# >>> WHY the marker is root-owned: the app (as _phd) cannot make or remove it, so a bug in the app
# cannot make an unplugged disk look present.
# >>> RULE: macOS /bin/bash 3.2 (lib/common.sh).

DISK_DIR_NAME="PhDEngineer"
DISK_MARKER=".phd-engineer"

# The folder this install uses on a disk.
disk_root() { printf '%s/%s' "${1%/}" "$DISK_DIR_NAME"; }

# The device number of a path: GNU stat first (the Linux harness), then BSD (macOS). GNU `stat -f`
# would "succeed" with file-system data, so the order matters (the same trick as file_meta).
dev_of() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null; }

# 0 when <disk>/PhDEngineer is present and on its own device. The harness's fake disks are folders on
# one file system, so there only the marker is checked.
disk_ready() { # disk (a mount point such as /Volumes/T7)
  local r; r="$(disk_root "$1")"
  [ -f "$r/$DISK_MARKER" ] || return 1
  [ "${PHD_MACMINI_TEST:-}" = 1 ] && return 0
  local a b; a="$(dev_of "$r")"; b="$(dev_of "$PHD_HOME")"
  [ -n "$a" ] && [ -n "$b" ] && [ "$a" != "$b" ]
}

# The external disks a person may choose: real folders (not links) under /Volumes, mounted read-write.
# One per line. The startup disk shows up as a link (/Volumes/Macintosh HD -> /), so it is skipped.
list_disks() {
  local v
  for v in "$ROOT"/Volumes/*; do
    [ -d "$v" ] && [ ! -L "$v" ] || continue
    out_has 'Read-Only:[[:space:]]*Yes' diskutil info "$v" && continue
    printf '%s\n' "$v"
  done
  return 0
}

# What a disk is, in a few words, for the question: "T7 (APFS, 1.7 TB free)".
disk_label() {
  local v="$1" kb fs; kb="$(df -Pk "$v" 2>/dev/null | awk 'NR==2{print $4}')"
  fs="$(disk_fs "$v")"
  printf '%s (%s, %s GB free)' "$(basename "$v")" "${fs:-unknown format}" "$(( ${kb:-0} / 1048576 ))"
}

# Why a disk cannot hold the data, or nothing when it can. One message for setup.sh's stop and for the
# setup wizard's list, so both say the same thing.
# >>> WHY APFS or Mac OS Extended only: exFAT and FAT keep no owner or mode, so the database and the
# files could not be kept private to the app's own user.
disk_format_problem() { # disk what ("the database", "the data"…)
  local fs; fs="$(disk_fs "$1")"
  case "$fs" in apfs|hfs) return 0;; esac
  printf '%s is formatted as %s. %s can be kept private to the app only on APFS or Mac OS Extended; reformat it in Disk Utility (this erases it) or choose another disk' \
    "$(basename "$1")" "${fs:-an unknown format}" "$2"
}

# The disk's format, from `diskutil info` ("Type (Bundle): apfs"). Read on a Mac it is apfs, hfs,
# exfat, msdos or ntfs; only the first two keep owners and modes.
disk_fs() { diskutil info "$1" 2>/dev/null | sed -n 's/^[[:space:]]*Type (Bundle):[[:space:]]*//p' | head -n 1; }
