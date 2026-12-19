#!/bin/bash
# clean-mac.sh — remove what The PhD Engineer put on this Mac while you tried it, and nothing else.
#
#   bash clean-mac.sh                    # shows everything it found, with sizes, then asks before deleting
#   bash clean-mac.sh --dry-run          # only shows; deletes nothing
#   bash clean-mac.sh --keep-data        # frees disk space only: what npm install, a build and the tests
#                                        # make again. Your data, your settings, your sign-in and the
#                                        # phd command stay.
#   bash clean-mac.sh --include-shared   # also the two downloads this project made for itself in shared
#                                        # caches: the Firestore emulator and the npx copy of firebase-tools
#   bash clean-mac.sh --yes              # no question (for a script of your own)
#
# What goes, group by group (each is listed with its size before anything is deleted):
#   built       node_modules and the build output, in both packages
#   temporary   the phd-* folders tests and setup runs left in the temporary folders, the Mac mini
#               kit's setup logs (~/Library/Logs/PhDEngineer)
#   your data   the local dashboard's data folder (its database, files and backups), phd.config.json and
#               the .env files you wrote in the dashboard folder — gone for good, so you type "delete"
#   phd         the `phd` command and what it set up: `phd logout` (its token is revoked on the dashboard
#               when the dashboard answers), `phd setup --remove` (its hooks and MCP entry in Claude Code),
#               `npm uninstall -g the-phd-engineer`, and its own folder ~/.config/phd
#   Mac mini    when the kit (deploy/macmini) is installed on THIS Mac: the kit's own
#               `setup.sh uninstall --purge-data`, which asks for your password and its own confirmation
#
# What never goes:
#   - the source in this repository: every path removed inside it must be one git ignores. Delete the
#     folder yourself when you are done (run `git status` first: work you have not pushed would be lost)
#   - ~/.claude/skills: your skills, and the copies `phd setup` made (`phd setup --remove` keeps them too)
#   - anything in your clouds (Cloud Run, Firestore, buckets): this script only looks at this Mac
#   - shared caches other projects use (npm's cache, Homebrew): they are listed with the command that
#     empties them, never deleted
#
# >>> RULE: macOS /bin/bash is 3.2 — no associative arrays, no mapfile, no ${v,,}; an array that may be
# empty is expanded as ${a[@]+"${a[@]}"} (3.2 calls a bare empty "${a[@]}" unbound under set -u).
# >>> RULE: a path is deleted only through remove_path, which refuses an empty path, a path with "..",
# anything outside the places named above, and (inside the repository) anything git does not ignore.
# rm never follows a symlink, so a link is removed, never what it points to.
# >>> RULE: nothing is deleted while a program runs from this folder, or while the Mac mini setup runs.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
REPO="$HERE"
DASH="$REPO/the-phd-engineer-project-dashboard"
AGENT="$REPO/the-phd-engineer"
HOME_DIR="$(cd "${HOME:?HOME is not set}" && pwd -P)"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME_DIR/.config}/phd"       # the phd agent's own folder (lib/paths.mjs)
KIT_ROOT="${PHD_MACMINI_ROOT:-}"                               # the kit's test harness "/" (lib/common.sh)
KIT_LOGS="$HOME_DIR/Library/Logs/PhDEngineer"

DRY_RUN="" YES="" KEEP_DATA="" SHARED=""
for a in "$@"; do
  case "$a" in
    --dry-run|-n) DRY_RUN=1 ;;
    --yes|-y) YES=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --include-shared) SHARED=1 ;;
    -h|--help) sed -n '2,36p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'Unknown option: %s (try --help)\n' "$a" >&2; exit 2 ;;
  esac
done

if [ -t 1 ]; then B=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GRN=$'\033[32m'; YLW=$'\033[33m'; Z=$'\033[0m'
else B=""; DIM=""; RED=""; GRN=""; YLW=""; Z=""; fi
say()  { printf '\n%s%s%s\n' "$B" "$*" "$Z"; }
ok()   { printf '  %s✓%s %s\n' "$GRN" "$Z" "$*"; }
note() { printf '  %s·%s %s\n' "$DIM" "$Z" "$*"; }
warn() { printf '  %s!%s %s\n' "$YLW" "$Z" "$*" >&2; }
die()  { printf '\n%sStopped:%s %s\n' "$RED" "$Z" "$*" >&2; exit 1; }

[ -d "$DASH" ] && [ -d "$AGENT" ] || die "this script cleans the repository it ships in, and $REPO does not hold both packages"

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
remove_path() {
  local p="$1" root allowed=""
  case "$p" in ""|/|*/..|*/../*|../*) die "refused to delete '$p'" ;; esac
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
  printf '\n  The Mac mini kit is installed on this Mac\n'
  printf '    %9s  %s\n' "" "bash deploy/macmini/setup.sh uninstall --purge-data   (asks for your password and its own confirmation)"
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

if [ -n "$DRY_RUN" ]; then say "Dry run: nothing was deleted."; exit 0; fi

# ── 3. ask ──────────────────────────────────────────────────────────────────────────────────────────
HAS_DATA=""
for g in ${F_GROUP[@]+"${F_GROUP[@]}"}; do [ "$g" = data ] || [ "$g" = phd ] && HAS_DATA=1; done
[ -n "$KIT" ] && HAS_DATA=1
if [ -z "$YES" ]; then
  [ -t 0 ] || die "there is no terminal to ask in. Run it in a terminal, or add --yes."
  if [ -n "$HAS_DATA" ]; then
    printf '\n  This deletes data that cannot be made again. Type %sdelete%s to go on: ' "$B" "$Z"
    read -r answer || answer=""
    [ "$answer" = delete ] || die "nothing was deleted"
  else
    printf '\n  Delete all of the above? [y/N] '
    read -r answer || answer=""
    case "$answer" in y|Y|yes|YES) ;; *) die "nothing was deleted" ;; esac
  fi
fi

# ── 4. delete ───────────────────────────────────────────────────────────────────────────────────────
say "Cleaning"
# The phd command first: it signs out with the token in ~/.config/phd, so that goes after it.
# >>> WHY this repository's own agent and not the installed `phd`: they are the same code (zero
# dependencies, so it runs without npm install), and it still works when the global command is gone.
if [ -n "$PHD_ANY" ]; then
  if command -v node >/dev/null 2>&1; then
    if [ -n "$PHD_SIGNED_IN" ]; then
      node "$AGENT/bin/cli.mjs" logout || warn "phd logout did not finish — remove this device under Access on the dashboard"
    fi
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
if [ -n "$KIT" ]; then
  # The kit uninstalls itself: it knows its services, users, secrets and disks. Its own prompts stay.
  bash "$DASH/deploy/macmini/setup.sh" uninstall --purge-data || warn "the Mac mini kit's uninstall stopped — run it again: bash $DASH/deploy/macmini/setup.sh uninstall --purge-data"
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
note "to use it again: npm install in each package (and npm run build in the dashboard)"
if [ "${#LEFT[@]}" -gt 0 ]; then
  printf '\n  %sLeft for you%s\n' "$B" "$Z"
  for l in "${LEFT[@]}"; do printf '    - %s\n' "$l"; done
fi
