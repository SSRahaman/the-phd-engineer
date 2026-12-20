#!/bin/bash
# clean-mac.sh — remove what The PhD Engineer added to this Mac while you tried it, and nothing else.
# Your databases are copied into a backup folder first.
#
#   bash clean-mac.sh                    # shows everything it found, with sizes, then asks before deleting
#   bash clean-mac.sh --dry-run          # only shows, also where the backup would go; writes nothing
#   bash clean-mac.sh --keep-data        # frees disk space only: what npm install, a build and the tests
#                                        # make again. Your data, your settings, your sign-in, the Mac
#                                        # mini kit and the phd command stay, so no backup is made
#   bash clean-mac.sh --backup-dir DIR   # the backup goes in DIR (a full path), not ~/PhDEngineer-backups
#   bash clean-mac.sh --no-backup        # deletes your data WITHOUT a backup: only when you say so
#   bash clean-mac.sh --include-shared   # also the two downloads this project made for itself in shared
#                                        # caches: the Firestore emulator and the npx copy of firebase-tools
#   bash clean-mac.sh --yes              # no question (for a script of your own)
#
# The backup, made BEFORE anything is deleted, in ~/PhDEngineer-backups (or --backup-dir):
#   <time>-dashboard-data   the local dashboard's data folder: each database (*.sqlite) copied with
#                           sqlite3's own online copy and checked; everything else in the folder (the
#                           files you uploaded, the key to stored git passwords) in files.tar.gz; and
#                           SHA256SUMS, checked. If any check fails, it stops and deletes nothing.
#   <time>-macmini          the Mac mini kit's own last backup, made by the kit's uninstall
#   Both are private to you (folder 700, files 600), and this script never deletes them. Not copied:
#   phd's sign-in (~/.config/phd holds a token, which is a secret; phd logout revokes it), and the
#   .env files and phd.config.json (settings that may hold passwords: copy them yourself first).
#
# What goes, group by group (each is listed with its size before anything is deleted):
#   built       node_modules and the build output, in both packages
#   temporary   the phd-* folders tests and setup runs left in the temporary folders, the Mac mini
#               kit's setup logs (~/Library/Logs/PhDEngineer)
#   your data   the local dashboard's data folder (its database and files), phd.config.json and the
#               .env files you wrote in the dashboard folder. Backed up first (above), then deleted,
#               so you type "delete"
#   phd         the `phd` command and what it set up: `phd logout` (its token is revoked on the dashboard
#               when the dashboard answers), `phd setup --remove` (its hooks and MCP entry in Claude Code),
#               `npm uninstall -g the-phd-engineer`, and its own folder ~/.config/phd
#   Mac mini    when the kit (deploy/macmini) is installed on THIS Mac: the kit's own
#               `setup.sh uninstall --purge-data --save-backup-to <backup folder>`. The kit backs up its
#               database first (and stops, deleting nothing, if it cannot), asks for your password and
#               its own confirmation, and removes its own copy of Node in /opt/phd/runtime. Programs it
#               found on the Mac (Node, Homebrew, PostgreSQL, Tailscale) stay as they are.
#
# What never goes:
#   - programs you already had, or installed so you could try this: Node.js (however you installed
#     it: Homebrew, nvm or the installer from nodejs.org), npm, Homebrew and everything it installed,
#     git, Tailscale, Xcode's command line tools. Nothing is uninstalled, changed or downgraded: this
#     script never runs brew, and its only npm command that changes anything is
#     `npm uninstall -g the-phd-engineer` (the phd command this project installed)
#   - your backups: no backup folder is ever deleted by this script
#   - the source in this repository: every path removed inside it must be one git ignores. Delete the
#     folder yourself when you are done (run `git status` first: work you have not pushed would be lost)
#   - ~/.claude/skills: your skills, and the copies `phd setup` made (`phd setup --remove` keeps them too)
#   - anything in your clouds (Cloud Run, Firestore, buckets): this script only looks at this Mac
#   - shared caches other projects use (npm's cache): they are listed with the command that empties
#     them, never deleted
#
# >>> RULE: macOS /bin/bash is 3.2 — no associative arrays, no mapfile, no ${v,,}; an array that may be
# empty is expanded as ${a[@]+"${a[@]}"} (3.2 calls a bare empty "${a[@]}" unbound under set -u).
# >>> RULE: a path is deleted only through remove_path, which refuses an empty path, a path with "..",
# anything outside the places named above, and (inside the repository) anything git does not ignore.
# rm never follows a symlink, so a link is removed, never what it points to.
# The unfinished "<time>-dashboard-data.partial" folder this same run made is the one other thing
# removed, when its backup failed: a copy that failed a check must never be taken for a backup.
# >>> RULE: nothing is deleted while a program runs from this folder, or while the Mac mini setup runs.
# >>> RULE: the backup comes BEFORE any deletion. If it cannot be made, or one check fails, the run
# stops and nothing at all is deleted. Only --no-backup, said out loud, deletes data without a copy.
# >>> RULE: this script removes what this project added, never a program you have. It runs no brew,
# and npm only for `npm uninstall -g the-phd-engineer` (plus `npm ls -g`, which only reads).
# >>> WHY not even "the Node.js this project installed": nothing here can tell that Node apart from one
# you use for other work (the owner, 20 Dec 2026: Node was already there, and the Mac mini setup uses
# it too). An upgrade made for the Mac mini stays an upgrade: going back could break your other work.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO="$HERE"
DASH="$REPO/the-phd-engineer-project-dashboard"
AGENT="$REPO/the-phd-engineer"
HOME_DIR="$(cd "${HOME:?HOME is not set}" && pwd -P)"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME_DIR/.config}/phd"       # the phd agent's own folder (lib/paths.mjs)
KIT_ROOT="${PHD_MACMINI_ROOT:-}"                               # the kit's test harness "/" (lib/common.sh)
KIT_LOGS="$HOME_DIR/Library/Logs/PhDEngineer"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"            # names this run's backup folders (UTC, like the kit's)
SQLITE3=/usr/bin/sqlite3                       # the one macOS ships
# The kit's own test convention (bin/phd-store-backup.sh): a stub sqlite3, and only in test mode.
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_SQLITE3:-}" ]; then SQLITE3="$PHD_SQLITE3"; fi

DRY_RUN="" YES="" KEEP_DATA="" SHARED="" NO_BACKUP="" BACKUP_ARG=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run|-n) DRY_RUN=1 ;;
    --yes|-y) YES=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --include-shared) SHARED=1 ;;
    --no-backup) NO_BACKUP=1 ;;
    --backup-dir)
      [ $# -ge 2 ] && [ -n "$2" ] || { printf -- '--backup-dir needs a folder, written in full (try --help)\n' >&2; exit 2; }
      BACKUP_ARG="$2"; shift ;;
    --backup-dir=*) BACKUP_ARG="${1#--backup-dir=}" ;;
    # the header above, up to the first rule
    -h|--help) awk 'NR == 1 { next } /^# >>> RULE/ { exit } { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) printf 'Unknown option: %s (try --help)\n' "$1" >&2; exit 2 ;;
  esac
  shift
done
[ -z "$NO_BACKUP" ] || [ -z "$BACKUP_ARG" ] || { printf -- '--no-backup and --backup-dir say opposite things: choose one\n' >&2; exit 2; }

if [ -t 1 ]; then B=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GRN=$'\033[32m'; YLW=$'\033[33m'; Z=$'\033[0m'
else B=""; DIM=""; RED=""; GRN=""; YLW=""; Z=""; fi
say()  { printf '\n%s%s%s\n' "$B" "$*" "$Z"; }
ok()   { printf '  %s✓%s %s\n' "$GRN" "$Z" "$*"; }
note() { printf '  %s·%s %s\n' "$DIM" "$Z" "$*"; }
warn() { printf '  %s!%s %s\n' "$YLW" "$Z" "$*" >&2; }
die()  { printf '\n%sStopped:%s %s\n' "$RED" "$Z" "$*" >&2; exit 1; }

[ -d "$DASH" ] && [ -d "$AGENT" ] || die "this script cleans the repository it ships in, and $REPO does not hold both packages"

# ── where the backup goes ───────────────────────────────────────────────────────────────────────────
# An absolute path, existing or not, with every part that exists resolved as the disk spells it
# (pwd -P), so "inside" below cannot be dodged with a symlink or a second spelling of /tmp.
resolve_dir() {
  local p="${1%/}" rest="" out
  [ -n "$p" ] || p=/
  while [ ! -d "$p" ]; do
    if [ -e "$p" ] || [ -L "$p" ]; then return 1; fi      # a file, or a broken link, where a folder should be
    rest="/$(basename "$p")$rest"; p="$(dirname "$p")"
  done
  p="$(cd "$p" && pwd -P)" || return 1
  out="${p%/}$rest"
  printf '%s' "${out:-/}"
}
# Why the folder $1 may not hold a backup, or nothing when it may.
# >>> RULE: never inside the repository (you delete it when you are done), a temporary folder (macOS
# empties those), or any place this script or the kit's uninstall deletes. /tmp, /opt/phd and the
# disks are read under the kit's fake root, so a test never looks at the real ones.
# >>> WHY no quote or newline: sqlite3 is handed the path inside quotes, and so is the kit.
backup_dir_problem() {
  local d="$1" r x kind
  case "$d" in /*) ;; *) printf 'write it in full, starting with /'; return ;; esac
  case "$d" in *"'"*|*'"'*|*$'\n'*) printf 'it has a quote or a line break in its name'; return ;; esac
  case "$d/" in */../*|*/./*) printf 'it has . or .. in it: write the folder plainly'; return ;; esac
  r="$(resolve_dir "$d")" || { printf 'part of it is a file, not a folder'; return; }
  for x in "$REPO" "${TMPDIR:-/tmp}" "$KIT_ROOT/tmp" "$KIT_ROOT/private/tmp" "$KIT_ROOT/var/tmp" \
           "$CONFIG_DIR" "$KIT_LOGS" "$HOME_DIR/.cache/firebase/emulators" "$HOME_DIR/.npm/_npx" "$KIT_ROOT/opt/phd"; do
    case "$x" in
      "$REPO") kind="this repository, which you delete when you are done" ;;
      "${TMPDIR:-/tmp}"|*/tmp) kind="a temporary folder, which macOS empties" ;;
      "$KIT_ROOT/opt/phd") kind="the Mac mini kit's folder, which its uninstall deletes" ;;
      *) kind="a folder this script deletes" ;;
    esac
    [ -d "$x" ] && x="$(cd "$x" && pwd -P)"
    case "$r/" in "${x%/}/"*) printf 'it is inside %s, %s' "$x" "$kind"; return ;; esac
    # >>> WHY the other way round too: a backup folder that HOLDS a cleaned place (your home folder,
    # /) would put what is deleted and what is kept for good in one folder. Give backups their own.
    case "$x/" in "${r%/}/"*) printf 'it holds %s, %s: give the backups a folder of their own' "$x" "$kind"; return ;; esac
  done
  case "$r/" in "$KIT_ROOT"/Volumes/*/PhDEngineer/*) printf "it is inside the Mac mini kit's folder on a disk, which its uninstall deletes"; return ;; esac
}
BACKUP_ROOT="${BACKUP_ARG:-$HOME_DIR/PhDEngineer-backups}"
why="$(backup_dir_problem "$BACKUP_ROOT")"
[ -z "$why" ] || die "the backup folder $BACKUP_ROOT: $why. Choose another with --backup-dir. Nothing was deleted."
BACKUP_ROOT="$(resolve_dir "$BACKUP_ROOT")"

# ── sizes ───────────────────────────────────────────────────────────────────────────────────────────
kb_of() { du -sk -- "$1" 2>/dev/null | awk '{print $1}' || true; }
human() { # KB → "612 MB"
  awk -v k="${1:-0}" 'BEGIN { if (k >= 1048576) printf "%.1f GB", k/1048576; else if (k >= 1024) printf "%.0f MB", k/1024; else printf "%d KB", k }'
}

# ── what may be deleted ─────────────────────────────────────────────────────────────────────────────
# One flat list of what was found: path, group, size. (Parallel arrays: bash 3.2 has no maps.)
F_PATH=() F_GROUP=() F_KB=()
LEFT=()            # what is left for the person, printed at the end
KEPT=()            # what was seen and deliberately kept, printed in the plan
TEMP_ROOTS=()      # the temporary folders, as the disk spells them

found() { # path group
  local kb; kb="$(kb_of "$1")"
  F_PATH+=("$1"); F_GROUP+=("$2"); F_KB+=("${kb:-0}")
}

# May $1, inside this repository, be deleted without touching source? Only when git ignores it AND
# not one file under it is tracked.
# >>> WHY both: a folder can match an ignore rule and still hold a file added with `git add -f`.
# git 2.54 (checked 20 Dec 2026) already answers "not ignored" for such a folder; `git ls-files`
# makes "no tracked file is ever deleted" a rule of this script, not a detail of one git version.
# Without git (a downloaded zip) every name this script looks for is one the .gitignore files list.
ignored_by_git() {
  command -v git >/dev/null 2>&1 && git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  git -C "$REPO" check-ignore -q -- "$1" || return 1
  [ -z "$(git -C "$REPO" ls-files -- "$1" 2>/dev/null | head -n 1)" ]
}

# >>> RULE: the only way anything is deleted. See the header.
PARTIAL_MADE=""    # the unfinished backup folder THIS run made, while it is being built
remove_path() {
  local p="$1" root allowed=""
  case "$p" in ""|/|*/..|*/../*|../*) die "refused to delete '$p'" ;; esac
  # a backup that failed a check, made by this run a moment ago: never to be taken for a backup
  if [ -n "$PARTIAL_MADE" ] && [ "$p" = "$PARTIAL_MADE" ]; then rm -rf -- "$p"; return 0; fi
  case "$p/" in "$BACKUP_ROOT/"*) die "refused to delete $p: it is in the backup folder, and backups are never deleted" ;; esac
  case "$BACKUP_ROOT/" in "$p/"*) die "refused to delete $p: it holds the backup folder $BACKUP_ROOT" ;; esac
  for root in ${PROTECTED[@]+"${PROTECTED[@]}"}; do
    case "$root/" in "$p/"*) die "refused to delete $p: it holds $root, a program of yours" ;; esac
  done
  [ "$p" != "$REPO" ] && [ "$p" != "$HOME_DIR" ] || die "refused to delete $p"
  for root in "$DASH/" "$AGENT/" "$CONFIG_DIR" "$KIT_LOGS" "$HOME_DIR/.cache/firebase/emulators" "$HOME_DIR/.npm/_npx/" ${TEMP_ROOTS[@]+"${TEMP_ROOTS[@]}"}; do
    case "$p" in "$root"*) allowed=1 ;; esac
  done
  [ -n "$allowed" ] || die "refused to delete $p: it is not a place this script cleans"
  case "$p" in "$REPO/"*) ignored_by_git "$p" || die "refused to delete $p: git does not ignore it, so it may be source" ;; esac
  rm -rf -- "$p"
}

# ── 0. nothing may be running from here ─────────────────────────────────────────────────────────────
# A program whose command line names a path in this repository (a dev server, a build, an editor's
# TypeScript server reading node_modules), or the Mac mini setup from any clone: deleting under it
# would break it, and deleting the setup's lock would let a second setup run at once.
running_here() {
  command -v pgrep >/dev/null 2>&1 || return 0
  local pattern pid lines=""
  pattern="$(printf '%s' "$REPO/" | sed 's/[][\.*^$()+?{}|]/\\&/g')"
  for pid in $(pgrep -f -- "$pattern" 2>/dev/null || true) $(pgrep -f -- 'deploy/macmini/setup\.sh' 2>/dev/null || true); do
    [ "$pid" = "$$" ] || [ "$pid" = "$PPID" ] && continue
    lines="$lines
    $pid  $(ps -o command= -p "$pid" 2>/dev/null | cut -c1-110 || true)"
  done
  [ -z "$lines" ] || die "these programs use this folder — stop them first (a dev server: Ctrl-C in its terminal; an editor: close it), then run this again:$lines"
}
running_here

# ── 1. look ─────────────────────────────────────────────────────────────────────────────────────────
# built: made again by `npm install` and `npm run build`
for p in "$DASH/node_modules" "$DASH/.next" "$DASH"/.next-* "$DASH/out" "$DASH/build" "$DASH"/*.tsbuildinfo "$DASH/next-env.d.ts" \
         "$DASH"/firebase-debug*.log "$DASH"/firestore-debug*.log "$DASH"/ui-debug*.log "$AGENT/node_modules"; do
  [ -e "$p" ] || [ -L "$p" ] || continue
  ignored_by_git "$p" || { KEPT+=("$p (git keeps a file in it, or does not ignore it)"); continue; }
  found "$p" built
done

# temporary: what tests and setup runs left behind. Every temporary folder this project makes starts
# with "phd-" (the tests' mkdtemp prefixes, setup.sh's lock and work folders, the wizard's opener).
# /tmp is read under the kit's fake root, so a test never sees the real one.
for t in "${TMPDIR:-/tmp}" "$KIT_ROOT/tmp"; do
  [ -d "$t" ] || continue
  t="$(cd "$t" && pwd -P)"
  case " ${TEMP_ROOTS[*]-} " in *" $t/phd-"*) continue ;; esac
  TEMP_ROOTS+=("$t/phd-")
done
for root in ${TEMP_ROOTS[@]+"${TEMP_ROOTS[@]}"}; do
  for p in "$root"*; do
    [ -e "$p" ] || [ -L "$p" ] || continue
    if [ -O "$p" ]; then found "$p" temporary
    else LEFT+=("$p belongs to $(ls -ld "$p" | awk '{print $3}'): sudo rm -rf '$p'"); fi
  done
done
[ -d "$KIT_LOGS" ] && found "$KIT_LOGS" temporary

# your data: cannot be made again
if [ -z "$KEEP_DATA" ]; then
  for p in "$DASH/data" "$DASH/phd.config.json" "$DASH"/.env*; do
    [ -e "$p" ] || [ -L "$p" ] || continue
    ignored_by_git "$p" || { KEPT+=("$p (git keeps a file in it, or does not ignore it)"); continue; }
    found "$p" data
  done
else
  for p in "$DASH/data" "$DASH/phd.config.json" "$DASH"/.env* "$CONFIG_DIR"; do
    [ -e "$p" ] && KEPT+=("$p (--keep-data)")
  done
fi

# phd: the command, its sign-in, and what `phd setup` put into Claude Code.
# >>> Recognised exactly as the agent recognises its own: a hook carries the marker argument
# --phd-managed (lib/settings.mjs), the MCP entry is mcpServers.phd in ~/.claude.json. A plain
# search for "phd" would match this repository's own path, which Claude Code keeps in that file.
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME_DIR/.claude}"
CLAUDE_JSON="${CLAUDE_CONFIG_DIR:-$HOME_DIR}/.claude.json"
PHD_GLOBAL="" PHD_HOOKS="" PHD_MCP="" PHD_SIGNED_IN="" PHD_ANY=""
if [ -z "$KEEP_DATA" ]; then
  if command -v npm >/dev/null 2>&1; then
    PHD_GLOBAL="$(npm ls -g --depth=0 --parseable the-phd-engineer 2>/dev/null | tail -n 1 || true)"
  fi
  if [ -f "$CLAUDE_HOME/settings.json" ] && grep -q -- '--phd-managed' "$CLAUDE_HOME/settings.json" 2>/dev/null; then PHD_HOOKS=1; fi
  if [ -f "$CLAUDE_JSON" ] && command -v node >/dev/null 2>&1 \
     && node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.exit(j && j.mcpServers && j.mcpServers.phd ? 0 : 1)' "$CLAUDE_JSON" 2>/dev/null; then PHD_MCP=1; fi
  if [ -f "$CONFIG_DIR/config.json" ] && grep -q '"token" *: *"' "$CONFIG_DIR/config.json" 2>/dev/null; then PHD_SIGNED_IN=1; fi
  if [ -n "$PHD_GLOBAL$PHD_HOOKS$PHD_MCP$PHD_SIGNED_IN" ]; then PHD_ANY=1; fi
  [ -d "$CONFIG_DIR" ] && found "$CONFIG_DIR" phd
fi

# the Mac mini kit, when it is installed on this Mac
KIT=""
if [ -d "$KIT_ROOT/opt/phd" ] || ls "$KIT_ROOT/Library/LaunchDaemons/"com.phdengineer.*.plist >/dev/null 2>&1; then
  if [ -z "$KEEP_DATA" ]; then KIT=1; else KEPT+=("the Mac mini kit installed on this Mac (--keep-data)"); fi
fi

# shared downloads: only with --include-shared
NPX_FIREBASE=()
if [ -d "$HOME_DIR/.npm/_npx" ]; then
  for d in "$HOME_DIR/.npm/_npx"/*/; do
    d="${d%/}"
    [ -f "$d/package.json" ] && grep -q '"firebase-tools"' "$d/package.json" 2>/dev/null && NPX_FIREBASE+=("$d")
  done
fi
if [ -n "$SHARED" ]; then
  [ -d "$HOME_DIR/.cache/firebase/emulators" ] && found "$HOME_DIR/.cache/firebase/emulators" shared
  for d in ${NPX_FIREBASE[@]+"${NPX_FIREBASE[@]}"}; do found "$d" shared; done
else
  [ -d "$HOME_DIR/.cache/firebase/emulators" ] && KEPT+=("$HOME_DIR/.cache/firebase/emulators, $(human "$(kb_of "$HOME_DIR/.cache/firebase/emulators")") (the Firestore emulator; other Firebase projects may use it: --include-shared)")
  for d in ${NPX_FIREBASE[@]+"${NPX_FIREBASE[@]}"}; do KEPT+=("$d, $(human "$(kb_of "$d")") (npx's copy of firebase-tools: --include-shared)"); done
fi
[ -d "$HOME_DIR/.npm/_cacache" ] && KEPT+=("npm's download cache, $(human "$(kb_of "$HOME_DIR/.npm/_cacache")") (every npm project shares it: npm cache clean --force)")
[ -d "$HOME_DIR/.claude/skills" ] && KEPT+=("$HOME_DIR/.claude/skills (your skills)")

# what the backup will hold: the data folder, when it is about to be deleted
# >>> WHY only the .sqlite files at the top: that is where the dashboard keeps its database
# (PHD_SQLITE_FILE under the data folder). A .sqlite file deeper down, in objects/, is a file someone
# uploaded, and goes into files.tar.gz with everything else, untouched.
DATA="$DASH/data"
DATA_DBS=() DATA_REST=() NOT_COPIED=() DATA_BACKUP="" DATA_REST_KB=0
i=0
while [ "$i" -lt "${#F_PATH[@]}" ]; do
  if [ "${F_GROUP[$i]}" = data ]; then
    p="${F_PATH[$i]}"
    if [ "$p" != "$DATA" ]; then NOT_COPIED+=("${p##*/}")
    elif [ -L "$p" ]; then KEPT+=("the folder $p points to (only the link is removed, so that folder needs no backup)")
    elif [ -d "$p" ]; then DATA_BACKUP=1
    fi
  fi
  i=$((i + 1))
done
if [ -n "$DATA_BACKUP" ]; then
  for e in "$DATA"/*.sqlite; do [ -f "$e" ] && DATA_DBS+=("${e##*/}"); done
  for e in "$DATA"/* "$DATA"/.[!.]* "$DATA"/..?*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    n="${e##*/}" skip=""
    # a database's -wal, -shm and -journal files are read by sqlite3 into its copy
    for d in ${DATA_DBS[@]+"${DATA_DBS[@]}"}; do
      case "$n" in "$d"|"$d-wal"|"$d-shm"|"$d-journal") skip=1 ;; esac
    done
    [ -n "$skip" ] && continue
    DATA_REST+=("$n"); kb="$(kb_of "$e")"; DATA_REST_KB=$((DATA_REST_KB + ${kb:-0}))
  done
  if [ "${#DATA_DBS[@]}" -eq 0 ] && [ "${#DATA_REST[@]}" -eq 0 ]; then DATA_BACKUP=""; fi   # an empty folder
fi
BACKUP_ON=""
if [ -z "$NO_BACKUP" ] && [ -n "$DATA_BACKUP$KIT" ]; then BACKUP_ON=1; fi
if [ -n "$BACKUP_ON" ] || [ -d "$BACKUP_ROOT" ]; then KEPT+=("$BACKUP_ROOT (your backups: this script never deletes them)"); fi

# The programs this project used but did not bring. Only read: node is asked its version, nothing more.
# >>> RULE: no `brew` call at all, not even `brew --version`: finding it is enough to say it stays.
# PROTECTED is what remove_path refuses outright, as a second lock behind the list of places it cleans.
PROTECTED=() NODE_BIN="" NODE_VER=""
real_file() { # a path with its symlinks followed, as the disk spells it (macOS 12 has no readlink -f)
  local p="$1" t n=0
  while [ -L "$p" ] && [ "$n" -lt 40 ]; do
    t="$(readlink "$p")"
    case "$t" in /*) p="$t" ;; *) p="$(dirname "$p")/$t" ;; esac
    n=$((n + 1))
  done
  printf '%s/%s' "$(cd "$(dirname "$p")" 2>/dev/null && pwd -P || dirname "$p")" "$(basename "$p")"
}
if NODE_ON_PATH="$(command -v node 2>/dev/null)" && [ -n "$NODE_ON_PATH" ]; then
  NODE_BIN="$(real_file "$NODE_ON_PATH")"
  NODE_VER="$(node -e 'process.stdout.write(process.version)' 2>/dev/null || true)"
  PROTECTED+=("$NODE_ON_PATH" "$NODE_BIN")
  case "$NODE_BIN" in
    "$KIT_ROOT/opt/phd/"*) KEPT+=("the Node.js on your PATH ($NODE_BIN) is the Mac mini kit's own copy: the kit's uninstall removes it") ;;
    *) KEPT+=("Node.js ${NODE_VER:-(version not read)} at $NODE_BIN, and its npm (yours: never removed, never changed)") ;;
  esac
fi
BREW=""
for c in "$(command -v brew 2>/dev/null || true)" "$KIT_ROOT/opt/homebrew/bin/brew" "$KIT_ROOT/usr/local/bin/brew"; do
  if [ -n "$c" ] && [ -x "$c" ]; then BREW="$c"; break; fi
done
if [ -n "$BREW" ]; then
  PROTECTED+=("$BREW" "$(real_file "$BREW")")
  KEPT+=("Homebrew ($BREW) and every program it installed (yours: never removed, never changed; this script never runs brew)")
fi
KEPT+=("every other program you had, such as git, Tailscale and Xcode's command line tools (never touched, never downgraded)")

# ── 2. show ─────────────────────────────────────────────────────────────────────────────────────────
say "Clean The PhD Engineer off this Mac"
note "repository: $REPO"
TOTAL=0
title_of() {
  case "$1" in
    built) printf 'Built and downloaded: npm install and npm run build make them again' ;;
    temporary) printf 'Left behind by tests and setup runs' ;;
    data) printf 'Your local data and settings: %sgone for good%s' "$RED" "$Z" ;;
    phd) printf "The phd command's own folder (its sign-in, state and cache)" ;;
    shared) printf 'Downloads in shared caches (--include-shared)' ;;
  esac
}
# Is $1 inside one of the temporary folders? Those entries are shown as one line per folder.
in_temp() { local r; for r in ${TEMP_ROOTS[@]+"${TEMP_ROOTS[@]}"}; do case "$1" in "$r"*) return 0 ;; esac; done; return 1; }
for g in built temporary data phd shared; do
  shown=""
  i=0
  while [ "$i" -lt "${#F_PATH[@]}" ]; do
    if [ "${F_GROUP[$i]}" = "$g" ]; then
      [ -n "$shown" ] || { printf '\n  %s\n' "$(title_of "$g")"; shown=1; }
      in_temp "${F_PATH[$i]}" || printf '    %9s  %s\n' "$(human "${F_KB[$i]}")" "${F_PATH[$i]#"$REPO"/}"
      TOTAL=$((TOTAL + F_KB[i]))
    fi
    i=$((i + 1))
  done
  if [ "$g" = temporary ]; then
    for r in ${TEMP_ROOTS[@]+"${TEMP_ROOTS[@]}"}; do
      n=0 kb=0 i=0
      while [ "$i" -lt "${#F_PATH[@]}" ]; do
        case "${F_PATH[$i]}" in "$r"*) n=$((n + 1)); kb=$((kb + F_KB[i])) ;; esac
        i=$((i + 1))
      done
      [ "$n" -eq 0 ] || printf '    %9s  %s\n' "$(human "$kb")" "$n folder(s) named phd-* in ${r%/phd-}"
    done
  fi
done
if [ -n "$PHD_ANY" ]; then
  printf '\n  The phd command on this Mac\n'
  [ -z "$PHD_SIGNED_IN" ] || printf '    %9s  %s\n' "" "phd logout: its token is revoked on the dashboard (when the dashboard answers)"
  [ -z "$PHD_HOOKS$PHD_MCP" ] || printf '    %9s  %s\n' "" "phd setup --remove: its hooks and its MCP entry come out of Claude Code (your own stay)"
  [ -z "$PHD_GLOBAL" ] || printf '    %9s  %s\n' "" "npm uninstall -g the-phd-engineer   ($PHD_GLOBAL)"
fi
if [ -n "$KIT" ]; then
  if [ -n "$NO_BACKUP" ]; then KIT_ARGS=(uninstall --purge-data --no-backup)
  else KIT_ARGS=(uninstall --purge-data --save-backup-to "$BACKUP_ROOT"); fi
  printf '\n  The Mac mini kit is installed on this Mac\n'
  printf '    %9s  %s\n' "" "bash deploy/macmini/setup.sh ${KIT_ARGS[*]}" \
    "" "(asks for your password and its own confirmation; removes its services, its data and its own" \
    "" "copy of Node in /opt/phd/runtime; the programs it found on this Mac stay as they are)"
fi

# The backup, said before anything is asked: where it goes and what it holds.
# >>> WHY one list per backup: the person should know, before typing "delete", what they can get back.
list_some() { # name… → "a, b, c and 4 more"
  local out="" n=0 x
  for x in "$@"; do
    n=$((n + 1))
    [ "$n" -le 5 ] || continue
    out="${out:+$out, }$x"
  done
  [ "$n" -le 5 ] || out="$out and $((n - 5)) more"
  printf '%s' "$out"
}
if [ -n "$NO_BACKUP" ] && [ -n "$DATA_BACKUP$KIT" ]; then
  printf '\n  %sNo backup (--no-backup): your data is deleted without a copy%s\n' "$RED" "$Z"
elif [ -n "$BACKUP_ON" ]; then
  printf '\n  Backed up first, before anything is deleted, into %s\n' "$BACKUP_ROOT"
  if [ -n "$DATA_BACKUP" ]; then
    printf '    %9s  %s\n' "" "$STAMP-dashboard-data/"
    for d in ${DATA_DBS[@]+"${DATA_DBS[@]}"}; do
      printf '    %9s  %s\n' "" "  $d: sqlite3's own copy (it reads the newest writes too), checked with PRAGMA integrity_check"
    done
    [ "${#DATA_REST[@]}" -eq 0 ] || printf '    %9s  %s\n' "" "  files.tar.gz: $(list_some "${DATA_REST[@]}") ($(human "$DATA_REST_KB") before packing)"
    printf '    %9s  %s\n' "" "  SHA256SUMS: a fingerprint of each file, checked before anything is deleted"
  fi
  [ -z "$KIT" ] || printf '    %9s  %s\n' "" "<time>-macmini/: the Mac mini kit's own last backup, made by its uninstall"
  [ "${#NOT_COPIED[@]}" -eq 0 ] || printf '    %9s  %s\n' "" "not copied: $(list_some "${NOT_COPIED[@]}") (settings that may hold passwords: copy them yourself first if you want them)"
  [ -z "$PHD_SIGNED_IN" ] || printf '    %9s  %s\n' "" "not copied: phd's sign-in in $CONFIG_DIR (a token is a secret; phd logout revokes it)"
fi

NOTHING=""
[ "${#F_PATH[@]}" -gt 0 ] || [ -n "$PHD_ANY" ] || [ -n "$KIT" ] || NOTHING=1
if [ -n "$NOTHING" ]; then
  say "Nothing of The PhD Engineer is on this Mac to clean."
else
  printf '\n  %sTotal: %s%s\n' "$B" "$(human "$TOTAL")" "$Z"
fi
if [ "${#KEPT[@]}" -gt 0 ]; then
  printf '\n  %sKept%s\n' "$DIM" "$Z"
  for k in "${KEPT[@]}"; do note "$k"; done
fi
[ -z "$NOTHING" ] || exit 0

if [ -n "$DRY_RUN" ]; then say "Dry run: nothing was deleted, and no backup was written."; exit 0; fi

# The tools the backup needs, checked before the question, so a Mac without them is told at once.
# >>> WHY /usr/bin/sqlite3 and no other: macOS ships it, and its `.backup` is SQLite's own online copy.
# A plain file copy can miss the newest writes, which live in the -wal file until SQLite moves them.
if [ -n "$BACKUP_ON" ] && [ -n "$DATA_BACKUP" ]; then
  if [ "${#DATA_DBS[@]}" -gt 0 ] && [ ! -x "$SQLITE3" ]; then
    die "$SQLITE3 is not on this Mac, so the database cannot be backed up safely. Nothing was deleted. (Xcode's command line tools bring it back: xcode-select --install. Or add --no-backup to delete without a copy.)"
  fi
  for t in tar shasum; do command -v "$t" >/dev/null 2>&1 || die "$t is not on this Mac, so the backup cannot be made. Nothing was deleted."; done
fi

# ── 3. ask ──────────────────────────────────────────────────────────────────────────────────────────
HAS_DATA=""
for g in ${F_GROUP[@]+"${F_GROUP[@]}"}; do [ "$g" = data ] || [ "$g" = phd ] && HAS_DATA=1; done
[ -n "$KIT" ] && HAS_DATA=1
if [ -z "$YES" ]; then
  [ -t 0 ] || die "there is no terminal to ask in. Run it in a terminal, or add --yes."
  if [ -n "$HAS_DATA" ]; then
    if [ -n "$BACKUP_ON" ]; then printf '\n  Your databases are backed up first (above). '
    else printf '\n  '; fi
    printf 'This deletes data that cannot be made again. Type %sdelete%s to go on: ' "$B" "$Z"
    read -r answer || answer=""
    [ "$answer" = delete ] || die "nothing was deleted"
  else
    printf '\n  Delete all of the above? [y/N] '
    read -r answer || answer=""
    case "$answer" in y|Y|yes|YES) ;; *) die "nothing was deleted" ;; esac
  fi
fi

# ── 4. back up, then delete ─────────────────────────────────────────────────────────────────────────
# The data folder, the house way (deploy/macmini/bin/phd-store-backup.sh): each database through
# sqlite3's `.backup`, checked with PRAGMA integrity_check; the rest of the folder in a tar.gz; a
# SHA256SUMS, checked. All of it is built in "<time>-dashboard-data.partial" and renamed only when
# every check passed, so a folder without ".partial" is always a whole, checked backup.
# >>> WHY the copy is switched out of WAL mode: then it is ONE file that needs no -wal beside it, and
# opening it read-only (the check, or you later) writes nothing next to it, so SHA256SUMS stays true.
# The dashboard turns WAL back on by itself when it opens a restored copy.
backup_failed() {
  [ -z "$PARTIAL_MADE" ] || remove_path "$PARTIAL_MADE"
  PARTIAL_MADE=""
  die "the backup of $DATA failed: $1. Nothing was deleted, and your data is where it was."
}
DATA_BACKUP_DIR="" KIT_BACKUP_DIRS=""
backup_data() {
  local final="$BACKUP_ROOT/$STAMP-dashboard-data" out d check f files=()
  out="$final.partial"
  [ ! -e "$final" ] && [ ! -e "$out" ] || die "$final is already there (another run in the same second?): run this again. Nothing was deleted."
  ( umask 077; mkdir -p -- "$BACKUP_ROOT" ) || die "could not make the backup folder $BACKUP_ROOT. Nothing was deleted."
  ( umask 077; mkdir -- "$out" ) || die "could not make $out. Nothing was deleted."
  PARTIAL_MADE="$out"
  # Ctrl-C or a closed terminal mid-copy: only the unfinished folder THIS run made goes (as the kit's
  # nightly backup does), and nothing else has been deleted yet.
  # (bash 3.2 runs an EXIT trap on a signal only when a signal trap exits, hence the second line)
  trap '[ -z "$PARTIAL_MADE" ] || rm -rf -- "$PARTIAL_MADE"' EXIT
  trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
  chmod 700 "$out" || backup_failed "could not make $out private"
  for d in ${DATA_DBS[@]+"${DATA_DBS[@]}"}; do
    case "$d" in *"'"*|*'"'*|*$'\n'*|*\\*) backup_failed "the database name '$d' has a quote, a backslash or a line break in it" ;; esac
    # -init /dev/null: a ~/.sqliterc of yours must not change what these commands do or print
    printf ".backup '%s'\n.open '%s'\n.filectrl persist_wal 0\nPRAGMA journal_mode=DELETE;\n" "$out/$d" "$out/$d" \
      | ( umask 077; "$SQLITE3" -batch -init /dev/null "$DATA/$d" ) >/dev/null \
      || backup_failed "sqlite3 could not copy $d (is it a database?)"
    [ -s "$out/$d" ] || backup_failed "the copy of $d is empty"
    check="$("$SQLITE3" -batch -init /dev/null -readonly "$out/$d" 'PRAGMA integrity_check' 2>&1)" \
      || backup_failed "the copy of $d could not be checked: $(printf '%s' "$check" | head -n 1)"
    [ "$check" = ok ] || backup_failed "the copy of $d failed PRAGMA integrity_check: $(printf '%s' "$check" | head -n 1)"
    files+=("$d")
  done
  if [ "${#DATA_REST[@]}" -gt 0 ]; then
    local names=()
    for d in "${DATA_REST[@]}"; do names+=("./$d"); done      # "./" so a name that starts with "-" is no option
    # COPYFILE_DISABLE: no macOS "._" side files in the archive; .tmp-* is an upload that never finished
    ( umask 077; COPYFILE_DISABLE=1 tar -C "$DATA" --exclude '.tmp-*' -czf "$out/files.tar.gz" "${names[@]}" ) \
      || backup_failed "tar could not pack the files"
    tar -tzf "$out/files.tar.gz" >/dev/null 2>&1 || backup_failed "files.tar.gz does not read back"
    files+=(files.tar.gz)
  fi
  for f in "${files[@]}"; do chmod 600 "$out/$f" || backup_failed "could not make $f private"; done
  ( cd "$out" && umask 077 && shasum -a 256 -- "${files[@]}" > SHA256SUMS ) || backup_failed "could not write SHA256SUMS"
  chmod 600 "$out/SHA256SUMS"
  ( cd "$out" && shasum -a 256 -c SHA256SUMS >/dev/null ) || backup_failed "SHA256SUMS does not match what was written"
  mv -- "$out" "$final" || backup_failed "could not rename $out"
  PARTIAL_MADE=""
  trap - EXIT INT TERM HUP
  DATA_BACKUP_DIR="$final"
  ok "backed up the data folder: $final"
}
list_kit_backups() { ls -d "$BACKUP_ROOT"/*-macmini 2>/dev/null || true; }

if [ -n "$BACKUP_ON" ]; then
  say "Backing up"
  [ -z "$DATA_BACKUP" ] || backup_data
fi

say "Cleaning"
# The order: phd signs out (with the token in ~/.config/phd, so that folder goes later), then the kit
# uninstalls itself (its own backup first), then the rest of phd, then the files.
# >>> WHY sign out before the kit: the dashboard phd signed in to may be the kit's own. Signed out
# first, the token is revoked while the dashboard still answers, and so it is revoked in the kit's
# last backup too: restoring that backup brings no live token back.
# >>> WHY this repository's own agent and not the installed `phd`: they are the same code (zero
# dependencies, so it runs without npm install), and it still works when the global command is gone.
if [ -n "$PHD_SIGNED_IN" ] && command -v node >/dev/null 2>&1; then
  node "$AGENT/bin/cli.mjs" logout || warn "phd logout did not finish — remove this device under Access on the dashboard"
fi
if [ -n "$KIT" ]; then
  # The kit uninstalls itself: it knows its services, users, secrets and disks. Its own prompts stay.
  # >>> WHY the kit makes its own backup: its database belongs to its service user under /opt/phd, and
  # only the kit knows where (a disk, PostgreSQL). It writes "<time>-macmini" into the folder named
  # here and stops, deleting nothing, if that backup fails. It also leaves alone every program it
  # found on the Mac, and removes only its own copy of Node in /opt/phd/runtime.
  # >>> WHY --no-backup is passed on: without it the kit backs up into its default folder anyway.
  # >>> RULE: when the kit stops (its backup failed, or you said no to it), this run stops too, so
  # nothing else is deleted either. Run it again when the kit's own message is dealt with.
  before="$(list_kit_backups)"
  [ -n "$NO_BACKUP" ] || ( umask 077; mkdir -p -- "$BACKUP_ROOT" ) || die "could not make the backup folder $BACKUP_ROOT. Nothing was deleted."
  if bash "$DASH/deploy/macmini/setup.sh" ${KIT_ARGS[@]+"${KIT_ARGS[@]}"}; then
    ok "the Mac mini kit uninstalled itself"
  else
    die "the Mac mini kit's uninstall stopped (it says why above; when its backup fails it deletes nothing), so nothing else was deleted either${DATA_BACKUP_DIR:+ (the backup of the data folder is kept: $DATA_BACKUP_DIR)}. Deal with what it says, then run this again."
  fi
  # the kit's new backup folder, found by what was not there before (a path may hold spaces)
  while IFS= read -r d; do
    [ -n "$d" ] || continue
    printf '%s\n' "$before" | grep -Fxq -- "$d" || KIT_BACKUP_DIRS="$KIT_BACKUP_DIRS$d
"
  done <<EOF
$(list_kit_backups)
EOF
fi
if [ -n "$PHD_ANY" ]; then
  if command -v node >/dev/null 2>&1; then
    if [ -n "$PHD_HOOKS$PHD_MCP" ]; then
      node "$AGENT/bin/cli.mjs" setup --remove || warn "phd setup --remove did not finish — look in $CLAUDE_HOME/settings.json for hooks that end in --phd-managed"
    fi
  else
    LEFT+=("node is not installed here, so phd could not sign out or take its hooks out: remove the hooks that end in --phd-managed from $CLAUDE_HOME/settings.json, and this device under Access on the dashboard")
  fi
  if [ -n "$PHD_GLOBAL" ]; then
    npm uninstall -g the-phd-engineer >/dev/null 2>&1 && ok "npm uninstall -g the-phd-engineer" || warn "could not uninstall the global phd command: npm uninstall -g the-phd-engineer"
  fi
  LEFT+=("repositories you linked with 'phd link' keep their .phd.json, .phd/ folder and the phd block in CLAUDE.md: delete them in those repositories if you no longer want them")
fi
FREED=0
i=0
while [ "$i" -lt "${#F_PATH[@]}" ]; do
  p="${F_PATH[$i]}"
  if [ -e "$p" ] || [ -L "$p" ]; then
    if remove_path "$p"; then ok "deleted ${p#"$REPO"/}"; FREED=$((FREED + F_KB[i])); fi
  fi
  i=$((i + 1))
done

say "Done: $(human "$FREED") freed."
note "nothing in your clouds was touched, and the source in $REPO is still there"
note "no program was uninstalled, changed or downgraded${NODE_BIN:+: Node.js ${NODE_VER:-} at $NODE_BIN is as it was}"
note "to use it again: npm install in each package (and npm run build in the dashboard)"
if [ -n "$DATA_BACKUP_DIR$KIT_BACKUP_DIRS" ]; then
  printf '\n  %sYour backups (kept: this script never deletes them)%s\n' "$B" "$Z"
  [ -z "$DATA_BACKUP_DIR" ] || printf '    - %s\n' "$DATA_BACKUP_DIR   (check it: cd into it, then shasum -a 256 -c SHA256SUMS)"
  printf '%s' "$KIT_BACKUP_DIRS" | while IFS= read -r d; do [ -z "$d" ] || printf '    - %s\n' "$d   (the Mac mini kit's last backup)"; done
fi
if [ -n "$KIT" ] && [ -z "$NO_BACKUP" ] && [ -z "$KIT_BACKUP_DIRS" ]; then
  LEFT+=("no new Mac mini backup appeared in $BACKUP_ROOT: read the kit's own output above before you trust that its data is saved")
fi
if [ -n "$NO_BACKUP" ] && [ -n "$DATA_BACKUP$KIT" ]; then note "no backup was made (--no-backup)"; fi
if [ "${#LEFT[@]}" -gt 0 ]; then
  printf '\n  %sLeft for you%s\n' "$B" "$Z"
  for l in "${LEFT[@]}"; do printf '    - %s\n' "$l"; done
fi
