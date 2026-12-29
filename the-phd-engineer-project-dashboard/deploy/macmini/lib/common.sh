# shellcheck shell=bash
# deploy/macmini/lib/common.sh — helpers shared by setup.sh and the root helpers in bin/.
#
# >>> RULE: /bin/bash on macOS is 3.2. No associative arrays, no ${v,,}, no mapfile, no coproc,
# no `wait -n`, no printf '%(...)T'. This kit targets macOS's bash 3.2.
# >>> RESTRICTION: no function here ever prints, logs or passes a secret on a command line.
# Secrets move through pipes into lib/secrets.sh, and from there only into a child's environment.
# >>> RULE: never `set -x` in these scripts — an xtrace line would print a secret being exported.

# shellcheck disable=SC2034  # these are used by the scripts that source this file
# ── where things live (PHD_MACMINI_ROOT is the test harness's fake "/") ─────────────────────────────
ROOT="${PHD_MACMINI_ROOT:-}"
PHD_HOME="$ROOT/opt/phd"
LAUNCHD_DIR="$ROOT/Library/LaunchDaemons"
NEWSYSLOG_DIR="$ROOT/etc/newsyslog.d"
LABEL_PREFIX="com.phdengineer"
SERVICE_USER="${PHD_SERVICE_USER:-_phd}"
PROXY_USER="${PHD_PROXY_USER:-_phdproxy}"
# On macOS each service user has a group of the same name; the test harness uses existing macOS accounts.
SERVICE_GROUP="${PHD_SERVICE_GROUP:-$SERVICE_USER}"
PROXY_GROUP="${PHD_PROXY_GROUP:-$PROXY_USER}"

# >>> WHY an explicit PATH: a daemon or a sudo'd helper must never pick up a binary from the admin's
# ~/bin or from Homebrew by accident. Homebrew is added only where a step needs it, by full path.
PATH="/usr/bin:/bin:/usr/sbin:/sbin:/usr/libexec/ApplicationFirewall"
# curl by full path for commands run through `sudo -u` (sudo resets PATH). The test harness swaps in its stub.
CURL=/usr/bin/curl
if [ "${PHD_MACMINI_TEST:-}" = 1 ] && [ -n "${PHD_MACMINI_STUBS:-}" ]; then PATH="$PHD_MACMINI_STUBS:$PATH"; CURL="$PHD_MACMINI_STUBS/curl"; fi
export PATH

if [ -t 1 ]; then B=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GRN=$'\033[32m'; YLW=$'\033[33m'; Z=$'\033[0m'
else B=""; DIM=""; RED=""; GRN=""; YLW=""; Z=""; fi
say()  { printf '\n%s%s%s\n' "$B" "$*" "$Z"; }
ok()   { printf '  %s✓%s %s\n' "$GRN" "$Z" "$*"; }
note() { printf '  %s·%s %s\n' "$DIM" "$Z" "$*"; }
warn() { printf '  %s!%s %s\n' "$YLW" "$Z" "$*" >&2; WARNINGS=$((${WARNINGS:-0} + 1)); }
die()  { printf '\n%sStopped:%s %s\n' "$RED" "$Z" "$*" >&2; exit 1; }

# ── dry run ──────────────────────────────────────────────────────────────────────────────────────────
# Every CHANGE goes through `act`. In --dry-run it prints what it would do and returns success; reads
# (checks) run normally, so the plan printed is the plan a real run would follow.
DRY_RUN="${DRY_RUN:-}"
CHANGES=0
act() { # description, command…
  local what="$1"; shift
  if [ -n "$DRY_RUN" ]; then printf '  %s[dry-run]%s would %s\n' "$YLW" "$Z" "$what"; return 0; fi
  "$@" || die "could not $what"
  CHANGES=$((CHANGES + 1))
  ok "$what"
}

# Root for a step. setup.sh runs as the admin user and asks for the password once (sudo -v); the
# helpers in bin/ already run as root. In the test harness `sudo` is a stub.
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }

# A command as one of the kit's accounts, from a folder that it may enter (sudo keeps the caller's, which may be a home).
# >>> RULE: what lies in a folder of such an account is opened, copied and written by that account, never by root. The account
#     can put a link in the place of any file there. Root would follow it to a file that only root may read or write, and a
#     chown through it gives the folder at its end away (#card2006). Root may ask about such a file (test, stat, ls) and delete it (rm).
as_user() { # account, command…
  local u="$1"; shift
  # shellcheck disable=SC2016  # $@ belongs to the inner shell
  as_root sudo -n -u "$u" /bin/sh -c 'cd / && exec "$@"' _ "$@"
}

# ── files ────────────────────────────────────────────────────────────────────────────────────────────
# Write stdin to $1 only if the content differs; owner, group, mode applied. Atomic (temp + mv).
# Returns 0 when written, 1 when already identical (so callers know whether to reload a service).
# A file of another account lies in a folder of that account, which writes it itself (see as_user).
install_content() { # path owner group mode  < content
  local dest="$1" owner="$2" group="$3" mode="$4" tmp as=as_root
  [ "$owner" = root ] || as="as_user $owner"
  tmp="$(mktemp "${TMPDIR:-/tmp}/phd-content.XXXXXX")"
  cat > "$tmp"
  if as_root test -f "$dest" && $as cmp -s - "$dest" < "$tmp"; then rm -f "$tmp"; return 1; fi
  if [ -n "$DRY_RUN" ]; then
    printf '  %s[dry-run]%s would write %s (%s:%s %s)\n' "$YLW" "$Z" "$dest" "$owner" "$group" "$mode"
    rm -f "$tmp"; return 0
  fi
  if [ "$owner" = root ]; then
    as_root mkdir -p "$(dirname "$dest")"
    as_root install -m "$mode" "$tmp" "$dest.phd-new" && as_root chown "$owner:$group" "$dest.phd-new" && as_root mv -f "$dest.phd-new" "$dest"
  else
    # The draft has a name that nobody can know before, and mktemp follows no link.
    # shellcheck disable=SC2016  # the variables belong to the inner shell
    $as /bin/sh -c 'umask 077; d="$(mktemp "$1.XXXXXX")" && cat > "$d" && chmod "$2" "$d" && chown "$3" "$d" && mv -f "$d" "$1"' _ "$dest" "$mode" "$owner:$group" < "$tmp"
  fi || { rm -f "$tmp"; die "could not write $dest"; }
  rm -f "$tmp"
  CHANGES=$((CHANGES + 1)); ok "wrote $dest"
  return 0
}

# A folder with an exact owner and mode (created, or corrected when it drifted).
ensure_dir() { # path owner group mode
  local d="$1" owner="$2" group="$3" mode="$4" have
  if as_root test -d "$d"; then
    have="$(file_meta "$d")"
    [ "$have" = "$owner:$group:$mode" ] && return 0
    act "set $d to $owner:$group $mode (was $have)" as_root sh -c 'chown "$1" "$3" && chmod "$2" "$3"' _ "$owner:$group" "$mode" "$d"
  else
    act "create $d ($owner:$group $mode)" as_root sh -c 'mkdir -p "$3" && chown "$1" "$3" && chmod "$2" "$3"' _ "$owner:$group" "$mode" "$d"
  fi
}

# owner:group:octal-mode of a path. macOS ships BSD stat; its -f format is the supported form.
file_meta() { as_root stat -f '%Su:%Sg:%Lp' "$1"; }

# Fill @@KEY@@ placeholders from variables of the same name. Values are checked: a template is a
# plist or a config file, and a quote, '<' or newline in a value would change its meaning.
render() { # template KEY…
  local tpl="$1"; shift
  local line k v
  for k in "$@"; do
    case "$k" in [A-Z_]*) ;; *) die "bad placeholder name $k";; esac
    case "$k" in *[!A-Z0-9_]*) die "bad placeholder name $k";; esac
    eval "v=\${$k-}"   # 3.2-safe indirect read; $k was checked to be a plain variable name
    case "$v" in *[\<\>\&\"\'$'\n']*) die "the value of $k contains a character that is not allowed in a config file";; esac
  done
  while IFS= read -r line || [ -n "$line" ]; do
    for k in "$@"; do eval "v=\${$k-}"; line="${line//@@$k@@/$v}"; done
    case "$line" in *@@*@@*) die "template $tpl has a placeholder nobody filled: $line";; esac
    printf '%s\n' "$line"
  done < "$tpl"
}

# ── downloads ────────────────────────────────────────────────────────────────────────────────────────
# Fetch a pinned artifact and check its SHA-256 against deploy/macmini/versions.env before anything
# unpacks it. >>> RULE: a mismatch stops the setup; there is no "continue anyway".
fetch_verified() { # url sha256 dest
  local url="$1" want="$2" dest="$3" got
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$dest" "$url" || die "could not download $url"
  got="$(shasum -a 256 "$dest" | awk '{print $1}')"
  [ "$got" = "$want" ] || { rm -f "$dest"; die "checksum mismatch for $url (expected $want, got $got). Nothing was installed."; }
}

# ── versions ─────────────────────────────────────────────────────────────────────────────────────────
# 0 when version A is NEWER than version B. Dotted numbers of any length: Node's 26.15.1, cloudflared's
# 2026.12.2, a PostgreSQL major. Each part is compared as a number (26.15 is newer than 26.9), a missing
# part counts as 0 (26.15 = 26.15.0), anything but digits in a part is ignored (v26 = 26).
# >>> WHY not `sort -V`: macOS's sort has no -V, and bash 3.2 has no arrays of parts to lean on.
# >>> WHY 10#: a part such as 08 would otherwise be read as a (bad) octal number.
version_gt() { # A B
  local a="$1" b="$2" x y
  while [ -n "$a" ] || [ -n "$b" ]; do
    x="${a%%.*}"; y="${b%%.*}"
    case "$a" in *.*) a="${a#*.}" ;; *) a="" ;; esac
    case "$b" in *.*) b="${b#*.}" ;; *) b="" ;; esac
    x="${x//[!0-9]/}"; y="${y//[!0-9]/}"
    x=$((10#${x:-0})); y=$((10#${y:-0}))
    [ "$x" -gt "$y" ] && return 0
    [ "$x" -lt "$y" ] && return 1
  done
  return 1
}

# ── launchd ──────────────────────────────────────────────────────────────────────────────────────────
label_loaded() { as_root launchctl print "system/$1" >/dev/null 2>&1; }

# `launchctl bootout` returns before launchd has finished tearing the job down, and a bootstrap
# straight after can fail with "Bootstrap failed: 5: Input/output error". So: wait (up to 10 s)
# until the label is really gone, and retry the bootstrap a few times. (Critic fix.)
launchd_bootout_wait() { # label
  as_root launchctl bootout "system/$1" 2>/dev/null || true
  local i=0
  while label_loaded "$1"; do i=$((i + 1)); [ "$i" -le 20 ] || return 1; sleep 0.5; done
}
launchd_bootstrap_retry() { # plist
  local i
  for i in 1 2 3 4 5; do
    as_root launchctl bootstrap system "$1" && return 0
    [ "$i" = 5 ] || sleep 1
  done
  return 1
}

# Load (or reload, when its plist just changed) one LaunchDaemon.
launchd_apply() { # label changed(0/1)
  local label="$1" changed="$2" plist="$LAUNCHD_DIR/$1.plist"
  # enable BEFORE bootstrap: a label someone once `launchctl disable`d stays disabled (it survives
  # reboots) and its bootstrap is refused; enabling afterwards came too late. Not in --dry-run.
  if [ -z "$DRY_RUN" ]; then as_root launchctl enable "system/$label" >/dev/null 2>&1 || true; fi
  if label_loaded "$label"; then
    [ "$changed" = 1 ] || { note "$label is loaded and unchanged"; return 0; }
    act "stop $label (to reload it)" launchd_bootout_wait "$label"
  fi
  act "start $label" launchd_bootstrap_retry "$plist"
}

launchd_remove() { # label
  local label="$1" plist="$LAUNCHD_DIR/$1.plist"
  if label_loaded "$label"; then act "stop $label" launchd_bootout_wait "$label"; fi
  if as_root test -f "$plist"; then act "remove $plist" as_root rm -f "$plist"; fi
}

# ── logs ─────────────────────────────────────────────────────────────────────────────────────────────
# One line in, one append out: the file is reopened for every line, so after newsyslog renames it the
# next line goes to a NEW file — no signal, no restart, nothing written into the rotated copy.
# (test/run.sh checks exactly that.)
append_lines() { # logfile  < lines
  local line
  while IFS= read -r line || [ -n "$line" ]; do printf '%s\n' "$line" >> "$1"; done
}

# A terminal we can really open (not just a /dev/tty node: without a controlling terminal opening it fails).
tty_ok() { { : < /dev/tty; } 2>/dev/null; }

# The time that a folder is named after, as this Mac's clock would show it: 20261229T031700Z → 29 Dec 2026, 08:47.
# Nothing when the name holds no time.
local_time() { date -j -f '%Y%m%dT%H%M%S%z' "$(printf '%s' "$1" | sed 's/Z.*$/+0000/')" '+%e %b %Y, %H:%M' 2>/dev/null | sed 's/^ //' || true; }

# ── KEY=VALUE files (phd.env, versions.env) ──────────────────────────────────────────────────────────
# Read without `source`: only lines KEY=VALUE with KEY in [A-Z0-9_] are taken, nothing is executed.
read_kv() { # file KEY → value on stdout (empty when absent)
  local f="$1" key="$2" line
  [ -f "$f" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in "$key="*) printf '%s' "${line#"$key"=}"; return 0;; esac
  done < "$f"
}
